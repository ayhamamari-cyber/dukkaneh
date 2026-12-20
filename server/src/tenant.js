// Store resolution and tenant routing.
// stores (control plane, CORE) -> store.shard names the D1 binding that holds the store's rows.
// Moving a store to another shard later = copy its rows (export/import) and change stores.shard.
import { ApiError } from "./util.js";
import { CORE_SQL, SHARD_SQL } from "./schema.js";

const storeCache = new Map(); // slug -> {store, exp}
export function forgetStore(slug) { storeCache.delete(slug); }

export async function getStore(env, slug) {
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(slug || "")) throw new ApiError(404, "store_not_found", "الدكانة مش موجودة");
  const c = storeCache.get(slug);
  if (c && c.exp > Date.now()) return c.store;
  const store = await env.CORE.prepare("SELECT id, slug, name, status, shard, plan FROM stores WHERE slug=?").bind(slug).first();
  if (!store) throw new ApiError(404, "store_not_found", "الدكانة مش موجودة");
  storeCache.set(slug, { store, exp: Date.now() + 30_000 });
  return store;
}

export function shardOf(env, store) {
  if (!/^SHARD_\d+$/.test(store.shard) || !env[store.shard]) throw new ApiError(500, "shard_missing", "قاعدة بيانات الدكانة مش متاحة");
  return env[store.shard];
}

export function requireOpen(store) {
  if (store.status !== "active") throw new ApiError(403, "store_suspended", "الدكانة موقّفة مؤقتًا عن استقبال الطلبات");
}

// ---- schema bootstrap (local/staging only, when AUTO_MIGRATE=1) ----
function statements(sql) {
  return sql.replace(/--[^\n]*/g, "").split(/;\s*(?:\n|$)/).map(s => s.trim()).filter(Boolean);
}
let migrated = false;
export async function ensureSchema(env) {
  if (migrated || env.AUTO_MIGRATE !== "1") return;
  await env.CORE.batch(statements(CORE_SQL).map(s => env.CORE.prepare(s)));
  for (const k of Object.keys(env).filter(k => /^SHARD_\d+$/.test(k))) await env[k].batch(statements(SHARD_SQL).map(s => env[k].prepare(s)));
  migrated = true;
  // Staging convenience: BOOTSTRAP_STORE="slug|Name|owner@email" creates the first store once.
  if (env.BOOTSTRAP_STORE) {
    const [slug, name, owner] = String(env.BOOTSTRAP_STORE).split("|").map(x => (x || "").trim());
    const n = (await env.CORE.prepare("SELECT COUNT(*) n FROM stores").first()).n;
    if (!n && /^[a-z0-9][a-z0-9-]{1,40}$/.test(slug) && owner) {
      const id = "st_" + slug.replace(/-/g, "_"), now = Date.now();
      await env.CORE.batch([
        env.CORE.prepare("INSERT INTO stores(id,slug,name,status,shard,plan,created_at) VALUES(?,?,?,'active','SHARD_0','trial',?)").bind(id, slug, name || slug, now),
        env.CORE.prepare("INSERT INTO store_members(store_id,email,role,added_at) VALUES(?,?,'owner',?)").bind(id, owner.toLowerCase(), now),
      ]);
      await env.SHARD_0.prepare("INSERT OR IGNORE INTO store_config(store_id,cfg,catalog_version,updated_at) VALUES(?,'{}',1,?)").bind(id, now).run();
    }
  }
}
