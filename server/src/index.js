// HTTP router for /api/*. Mounted as a Cloudflare Pages Function (functions/api/[[path]].js).
import { ApiError, bad, json, errorResponse, readJson, str } from "./util.js";
import { requireRole, requirePlatformAdmin, requireUser } from "./auth.js";
import { getStore, shardOf, requireOpen, ensureSchema, forgetStore } from "./tenant.js";
import { loadProducts, toWire, loadConfig, couponsToWire } from "./catalog.js";
import { createOrder, orderView, orderViews, requestCancel, changeStatus, quoteCart, quoteView, STATUSES } from "./orders.js";
import { saveCatalog, saveConfig, adjustStock, exportStore, importD1Export, importFirestoreBackup, storeCounts } from "./admin.js";

const KB = 1024;
const catalogCache = new Map(); // `${storeId}:${version}:${cfgTime}` -> body

async function rateLimit(env, key, limit, windowMs = 600_000) {
  const win = Math.floor(Date.now() / windowMs);
  const r = await env.CORE.prepare("INSERT INTO rate_limits(key,win,n) VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET n = CASE WHEN rate_limits.win=excluded.win THEN rate_limits.n+1 ELSE 1 END, win=excluded.win RETURNING n").bind(key, win).first();
  if (r.n > limit) throw new ApiError(429, "rate_limited", "طلبات كثير بوقت قصير. استنى شوي وجرّب كمان مرة.");
}
// Cheap per-isolate limiter for read-type endpoints (no database write per request).
// Approximate across Cloudflare's many isolates, which is fine for quotes and status polls;
// order creation uses the database-backed limiter above, which is exact.
const memBuckets = new Map();
function memLimit(key, limit, windowMs = 600_000) {
  const now = Date.now(), win = Math.floor(now / windowMs); const b = memBuckets.get(key);
  if (!b || b.win !== win) { memBuckets.set(key, { win, n: 1 }); if (memBuckets.size > 50_000) memBuckets.clear(); return; }
  if (++b.n > limit) throw new ApiError(429, "rate_limited", "طلبات كثير بوقت قصير. استنى شوي وجرّب كمان مرة.");
}
const ipOf = req => req.headers.get("cf-connecting-ip") || "local";
const lim = (env, k, d) => +env["RL_" + k] || d;

import { metered } from "./meter.js";
export async function handle(request, env) {
  if (env.METER !== "1") return handleInner(request, env);
  const acc = { read: 0, written: 0, queries: 0 }; const env2 = { ...env };
  for (const k of Object.keys(env)) if (k === "CORE" || /^SHARD_\d+$/.test(k)) env2[k] = metered(env[k], acc);
  const t0 = Date.now(); const res = await handleInner(request, env2);
  const out = new Response(res.body, res); out.headers.set("x-d1-rows", `${acc.read}/${acc.written}/${acc.queries}`); out.headers.set("x-ms", String(Date.now() - t0));
  return out;
}
async function handleInner(request, env) {
  try {
    await ensureSchema(env);
    const url = new URL(request.url);
    const parts = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
    const M = request.method;
    if (parts[0] === "health") return json({ ok: true, env: env.ENV_NAME || "unknown" });
    if (parts[0] === "platform") return await platform(request, env, parts.slice(1), M);
    if (parts[0] !== "s" || !parts[1]) throw new ApiError(404, "not_found", "مش موجود");
    const store = await getStore(env, parts[1]);
    const db = shardOf(env, store);
    const [a, b, c] = parts.slice(2);

    // ---------- public ----------
    if (a === "catalog" && M === "GET") {
      const { cfg, catalogVersion } = await loadConfig(db, store.id);
      const ver = await db.prepare("SELECT updated_at, stock_version FROM store_config WHERE store_id=?").bind(store.id).first();
      const key = `${store.id}:${catalogVersion}:${ver.updated_at}:${ver.stock_version}`;
      const etag = `"${key}"`;
      if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: { etag } });
      let body = catalogCache.get(key);
      if (!body) {
        const showAll = cfg.showUnpriced === true;
        const items = (await loadProducts(db, store.id)).filter(p => showAll || p.price > 0).map(p => toWire(p));
        const coupons = couponsToWire((await db.prepare("SELECT * FROM coupons WHERE store_id=? AND active=1").bind(store.id).all()).results, { onlyPublic: true });
        body = JSON.stringify({ store: { slug: store.slug, name: store.name, status: store.status }, items, cfg: { ...cfg, coupons }, catalogVersion });
        if (catalogCache.size > 200) catalogCache.clear();
        catalogCache.set(key, body);
      }
      return new Response(body, { headers: { "content-type": "application/json; charset=utf-8", etag, "cache-control": "no-cache", "x-content-type-options": "nosniff" } });
    }
    if (a === "img" && b && M === "GET") {
      if (!/^[a-f0-9]{32}$/.test(b)) throw new ApiError(404, "not_found", "مش موجود");
      const r = await db.prepare("SELECT mime, data FROM images WHERE store_id=? AND sha=?").bind(store.id, b).first();
      if (!r) throw new ApiError(404, "not_found", "مش موجود");
      return new Response(new Uint8Array(r.data), { headers: { "content-type": r.mime, "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" } });
    }
    if (a === "quote" && M === "POST") {
      memLimit(`q:${store.id}:${ipOf(request)}`, lim(env, "QUOTE", 300));
      const q = await quoteCart(db, store, await readJson(request, 32 * KB));
      return json(quoteView(q));
    }
    if (a === "orders" && !b && M === "POST") {
      requireOpen(store);
      const body = await readJson(request, 32 * KB);
      await rateLimit(env, `o:${store.id}:${ipOf(request)}`, lim(env, "ORDERS_IP", 15));
      const { order, replay } = await createOrder(db, store, body, { phoneLimit: lim(env, "ORDERS_PHONE", 8) });
      return json({ order: await orderView(db, store, order), replay }, replay ? 200 : 201);
    }
    if (a === "orders" && b && !c && M === "GET") {
      memLimit(`g:${store.id}:${ipOf(request)}`, lim(env, "TRACK", 600));
      const o = await db.prepare("SELECT * FROM orders WHERE store_id=? AND id=?").bind(store.id, b).first();
      if (!o) throw new ApiError(404, "order_not_found", "الطلب مش موجود");
      return json({ order: await orderView(db, store, o) });
    }
    if (a === "orders" && b && c === "cancel" && M === "POST") {
      memLimit(`c:${store.id}:${ipOf(request)}`, 30);
      await requestCancel(db, store, b);
      return json({ ok: true });
    }
    if (a === "me" && M === "GET") {
      const u = await requireRole(request, env, store, "staff");
      return json({ email: u.email, role: u.role, platform: u.platform, store: { id: store.id, slug: store.slug, name: store.name } });
    }

    // ---------- store admin (Firebase ID token + store_members role) ----------
    if (a === "admin") return await admin(request, env, store, db, parts.slice(3), M, url);
    throw new ApiError(404, "not_found", "مش موجود");
  } catch (e) { return errorResponse(e); }
}

async function admin(request, env, store, db, [x, y, z], M, url) {
  if (x === "catalog" && M === "GET") {
    await requireRole(request, env, store, "staff");
    const { cfg, catalogVersion } = await loadConfig(db, store.id);
    const items = (await loadProducts(db, store.id)).map(p => toWire(p, { admin: true }));
    const coupons = couponsToWire((await db.prepare("SELECT * FROM coupons WHERE store_id=?").bind(store.id).all()).results, { onlyPublic: false });
    return json({ items, cfg: { ...cfg, coupons }, catalogVersion });
  }
  if (x === "catalog" && M === "PUT") {
    const u = await requireRole(request, env, store, "manager");
    return json(await saveCatalog(db, store, await readJson(request, 12 * 1024 * KB), u));
  }
  if (x === "config" && M === "PUT") {
    const u = await requireRole(request, env, store, "manager");
    return json(await saveConfig(db, store, await readJson(request, 64 * KB), u));
  }
  if (x === "orders" && !y && M === "GET") {
    await requireRole(request, env, store, "staff");
    const filter = url.searchParams.get("filter") || "all";
    const limit = Math.min(300, Math.max(1, +url.searchParams.get("limit") || 100));
    const since = +url.searchParams.get("since") || 0;
    const now = Date.now();
    const rows = since
      ? (await db.prepare("SELECT * FROM orders WHERE store_id=? AND updated_at>=? ORDER BY updated_at DESC LIMIT ?").bind(store.id, since, limit).all()).results
      : (await db.prepare(`SELECT * FROM orders WHERE store_id=? ${filter === "open" ? "AND status NOT IN ('completed','cancelled')" : ""} ORDER BY created_at DESC LIMIT ?`).bind(store.id, limit).all()).results;
    return json({ orders: await orderViews(db, store, rows, { admin: true }), now, incremental: !!since });
  }
  if (x === "orders" && y && z === "status" && M === "POST") {
    const u = await requireRole(request, env, store, "staff");
    const b = await readJson(request, 8 * KB);
    if (b.to !== undefined && !STATUSES.includes(b.to)) throw bad("invalid_status", "حالة غير صالحة");
    const o = await changeStatus(db, store, y, b, u.email);
    return json({ order: await orderView(db, store, o, { admin: true }) });
  }
  if (x === "manual-orders" && M === "POST") {
    const u = await requireRole(request, env, store, "staff");
    const { order, replay } = await createOrder(db, store, await readJson(request, 32 * KB), { source: "manual", actor: u.email });
    return json({ order: await orderView(db, store, order, { admin: true }), replay }, replay ? 200 : 201);
  }
  if (x === "products" && y && z === "stock" && M === "POST") {
    const u = await requireRole(request, env, store, "staff");
    return json(await adjustStock(db, store, y, await readJson(request, 4 * KB), u));
  }
  if (x === "counts" && M === "GET") { await requireRole(request, env, store, "staff"); return json(await storeCounts(db, store)); }
  if (x === "audit" && M === "GET") {
    await requireRole(request, env, store, "manager");
    return json({ audit: (await db.prepare("SELECT at,actor,action,entity,detail FROM audit_log WHERE store_id=? ORDER BY at DESC LIMIT 200").bind(store.id).all()).results });
  }
  if (x === "export" && M === "GET") {
    await requireRole(request, env, store, "owner");
    return json(await exportStore(db, store), 200, { "content-disposition": `attachment; filename="${store.slug}-${new Date().toISOString().slice(0, 10)}.json"` });
  }
  if (x === "import" && M === "POST") {
    const u = await requireRole(request, env, store, "owner");
    const body = await readJson(request, 40 * 1024 * KB);
    if (body.kind === "firestore") return json(await importFirestoreBackup(db, store, body.data, u));
    if (body.kind === "d1") return json(await importD1Export(db, store, body.data));
    throw bad("bad_kind", "نوع الاستيراد غير معروف");
  }
  throw new ApiError(404, "not_found", "مش موجود");
}

async function platform(request, env, [x, y], M) {
  if (x === "stores" && !y && M === "POST") {
    const u = await requirePlatformAdmin(request, env);
    const b = await readJson(request, 8 * KB);
    const slug = str(b.slug, "slug", 2, 41).toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(slug)) throw bad("invalid_slug", "اسم الرابط لازم يكون أحرف إنجليزية صغيرة وأرقام وشرطات");
    const id = "st_" + slug.replace(/-/g, "_");
    const shard = b.shard || "SHARD_0";
    if (!/^SHARD_\d+$/.test(shard) || !env[shard]) throw bad("invalid_shard", "قاعدة البيانات المطلوبة مش موجودة");
    const owner = str(b.ownerEmail, "بريد المالك", 5, 120).toLowerCase();
    const now = Date.now();
    try {
      await env.CORE.batch([
        env.CORE.prepare("INSERT INTO stores(id,slug,name,status,shard,plan,created_at) VALUES(?,?,?,'active',?,?,?)").bind(id, slug, str(b.name, "الاسم", 2, 80), shard, b.plan || "trial", now),
        env.CORE.prepare("INSERT INTO store_members(store_id,email,role,added_at) VALUES(?,?,'owner',?)").bind(id, owner, now),
        env.CORE.prepare("INSERT INTO platform_audit(at,actor,action,detail) VALUES(?,?,?,?)").bind(now, u.email, "store.create", JSON.stringify({ id, slug, shard, owner })),
      ]);
    } catch (e) { if (/unique/i.test(String(e.message))) throw new ApiError(409, "store_exists", "في دكانة بنفس الرابط"); throw e; }
    await env[shard].prepare("INSERT OR IGNORE INTO store_config(store_id,cfg,catalog_version,updated_at) VALUES(?,?,1,?)").bind(id, JSON.stringify(b.cfg || {}), now).run();
    return json({ id, slug, shard }, 201);
  }
  if (x === "stores" && y === "members" && M === "POST") {
    const u = await requirePlatformAdmin(request, env);
    const b = await readJson(request, 4 * KB);
    if (!["owner", "manager", "staff"].includes(b.role)) throw bad("invalid_role", "دور غير صالح");
    await env.CORE.prepare("INSERT OR REPLACE INTO store_members(store_id,email,role,added_at) VALUES(?,?,?,?)").bind(str(b.storeId, "store", 3, 60), str(b.email, "email", 5, 120).toLowerCase(), b.role, Date.now()).run();
    return json({ ok: true });
  }
  if (x === "stores" && y === "status" && M === "POST") {
    const u = await requirePlatformAdmin(request, env);
    const b = await readJson(request, 4 * KB);
    if (!["active", "suspended"].includes(b.status)) throw bad("invalid_status", "حالة غير صالحة");
    const s = await env.CORE.prepare("UPDATE stores SET status=? WHERE id=? RETURNING slug").bind(b.status, str(b.storeId, "store", 3, 60)).first();
    if (s) forgetStore(s.slug);
    await env.CORE.prepare("INSERT INTO platform_audit(at,actor,action,detail) VALUES(?,?,?,?)").bind(Date.now(), u.email, "store.status", JSON.stringify(b)).run();
    return json({ ok: !!s });
  }
  if (x === "stores" && !y && M === "GET") {
    await requirePlatformAdmin(request, env);
    return json({ stores: (await env.CORE.prepare("SELECT id,slug,name,status,shard,plan,created_at FROM stores ORDER BY created_at").all()).results });
  }
  throw new ApiError(404, "not_found", "مش موجود");
}
