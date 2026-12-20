// Local load / concurrency test (NOT production capacity: one workerd process on this machine).
// Each virtual user: opens the catalog, asks for 3 quotes, places 1 order, retries it once with
// the same idempotency key (must not duplicate), and polls its status twice. Two stores share
// the load so cross-store effects are visible. Usage: node test/load.mjs 10,50,100,250
import { readFileSync, writeFileSync } from "node:fs";
import { start, stop, client, token, idem } from "./env.mjs";

const levels = (process.argv[2] || "10,50,100").split(",").map(Number);
const s = await start({ port: 8797, jwksPort: 9917, extraVars: { METER: "1", RL_QUOTE: "1000000", RL_ORDERS_IP: "1000000", RL_TRACK: "1000000" } });
const api = client(s.base);
const P = token("platform@test.local");
const items = JSON.parse(readFileSync(new URL("../../public/products.json", import.meta.url), "utf8")).map(p => ({ ...p, p: p.p > 0 ? p.p : 0 }));
for (const [slug, shard] of [["load-a", "SHARD_0"], ["load-b", "SHARD_1"]]) {
  await api("POST", "/platform/stores", { tok: P, body: { slug, name: slug, ownerEmail: "o@test.local", shard } });
  await api("PUT", `/s/${slug}/admin/catalog`, { tok: token("o@test.local"), body: { baseVersion: 1, items } });
  await api("PUT", `/s/${slug}/admin/config`, { tok: token("o@test.local"), body: { cfg: { fee: 15, freeOver: 150 } } });
}
const priced = items.filter(p => p.p > 0).map(p => p.id);
const pick = n => Array.from({ length: n }, () => priced[Math.floor(Math.random() * priced.length)]).filter((v, i, a) => a.indexOf(v) === i);

const stats = {};
function rec(name, r, ms) {
  const st = stats[name] ||= { lat: [], err: 0, n: 0, read: 0, written: 0, codes: {} };
  st.n++; st.lat.push(ms); st.codes[r.status] = (st.codes[r.status] || 0) + 1;
  if (r.status >= 500 || r.status === 0) st.err++;
  const m = (r.headers && r.headers.get("x-d1-rows") || "0/0/0").split("/").map(Number); st.read += m[0]; st.written += m[1];
}
async function timed(name, ...a) { const t = performance.now(); let r; try { r = await api(...a); } catch (e) { r = { status: 0, headers: null }; } rec(name, r, performance.now() - t); return r; }
const q = (a, p) => a.length ? a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] : 0;

let vuSeq = 0;
async function vu(slug, created) {
  const n = vuSeq++; const ip = `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`; const phone = "05" + String(10000000 + n).padStart(8, "0");
  const c1 = await timed("catalog", "GET", `/s/${slug}/catalog`, { ip });
  const lines = pick(3).map(id => ({ id, q: 1 + Math.floor(Math.random() * 3) }));
  for (let i = 0; i < 3; i++) await timed("quote", "POST", `/s/${slug}/quote`, { ip, body: { items: lines, ship: { mode: "d" } } });
  const body = { idem: idem(), name: "حمل " + n, phone, addr: "عنوان تجريبي", ship: { mode: "d" }, items: lines };
  const o = await timed("order", "POST", `/s/${slug}/orders`, { ip, body });
  if (o.status === 201) created[slug].push(o.body.order.id);
  const again = await timed("order-retry", "POST", `/s/${slug}/orders`, { ip, body });
  if (o.status === 201 && (again.status !== 200 || again.body.order.id !== o.body.order.id)) created.dupes++;
  if (o.status === 201) for (let i = 0; i < 2; i++) await timed("track", "GET", `/s/${slug}/orders/${o.body.order.id}`, { ip });
}

const report = [];
for (const L of levels) {
  for (const k of Object.keys(stats)) delete stats[k];
  const created = { "load-a": [], "load-b": [], dupes: 0 };
  const before = { a: (await api("GET", "/s/load-a/admin/counts", { tok: token("o@test.local") })).body.orders, b: (await api("GET", "/s/load-b/admin/counts", { tok: token("o@test.local") })).body.orders };
  const t0 = performance.now();
  // the shop owner's orders panel stays open on both stores and polls every second (real panel: 10 s)
  let polling = true; const since = { "load-a": Date.now(), "load-b": Date.now() };
  const pollers = ["load-a", "load-b"].map(async slug => { while (polling) { const r = await timed("admin-poll", "GET", `/s/${slug}/admin/orders?limit=150&since=${since[slug]}`, { tok: token("o@test.local") }); if (r.body && r.body.now) since[slug] = r.body.now - 2000; await new Promise(z => setTimeout(z, 1000)); } });
  await Promise.all(Array.from({ length: L }, (_, i) => vu(i % 4 === 3 ? "load-b" : "load-a", created)));
  polling = false; await Promise.all(pollers);
  const secs = (performance.now() - t0) / 1000;
  const after = { a: (await api("GET", "/s/load-a/admin/counts", { tok: token("o@test.local") })).body.orders, b: (await api("GET", "/s/load-b/admin/counts", { tok: token("o@test.local") })).body.orders };
  const totalReq = Object.values(stats).reduce((s, x) => s + x.n, 0);
  const row = { vus: L, seconds: +secs.toFixed(2), rps: +(totalReq / secs).toFixed(1), ordersOk: created["load-a"].length + created["load-b"].length,
    ordersInDb: (after.a - before.a) + (after.b - before.b), duplicates: created.dupes, endpoints: {} };
  for (const [k, v] of Object.entries(stats)) row.endpoints[k] = { n: v.n, p50: Math.round(q(v.lat, .5)), p95: Math.round(q(v.lat, .95)), p99: Math.round(q(v.lat, .99)), errors5xx: v.err, codes: v.codes, rowsReadPerReq: +(v.read / v.n).toFixed(1), rowsWrittenPerReq: +(v.written / v.n).toFixed(1) };
  report.push(row);
  console.log(JSON.stringify(row));
  if (Object.values(row.endpoints).some(e => e.errors5xx / e.n > 0.05)) { console.log("stopping: >5% server errors"); break; }
}
writeFileSync(new URL("./load-report.json", import.meta.url), JSON.stringify({ note: "local workerd + local D1 on a 2-core sandbox; indicates correctness under concurrency, not Cloudflare capacity", report }, null, 1));
await stop();
