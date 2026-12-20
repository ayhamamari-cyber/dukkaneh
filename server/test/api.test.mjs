// Integration tests against a local Cloudflare runtime (workerd + local D1). No production data.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { start, stop, client, token, forgedToken, idem, PROJECT } from "./env.mjs";

let api, S;
const PLAT = () => token("platform@test.local");
const OWNER_A = () => token("ownera@test.local");
const OWNER_B = () => token("ownerb@test.local");
const STAFF_A = () => token("staffa@test.local");
const A = "/s/dukkaneh-a", B = "/s/makolet-b";
let ipSeq = 1, phSeq = 0; const ph = () => "05" + String(20000000 + phSeq++).padStart(8, "0"); const ip = () => `10.1.${Math.floor(ipSeq / 250)}.${(ipSeq++ % 250) + 1}`;

const CATALOG = [
  { id: "p001", c: "خضار", n: "بندورة (עגבנייה)", u: "كيلو", p: 12, e: "🍅", img: "img/49caef4616.jpg", top: true },
  { id: "p002", c: "خضار", n: "خيار (מלפפון)", u: "كيلو", p: 10, e: "🥒" },
  { id: "p043", c: "حليب", n: "حليب تنوفا 3%", u: "قنينة", p: 7.9, e: "🥛", s: true, op: 9.5 },
  { id: "p125", c: "بمبا", n: "بمبا أوسم 60 غرام", u: "كيس", p: 5, e: "🥜", bq: 3, bp: 10 },
  { id: "last", c: "مشروبات", n: "آخر قنينة", u: "قنينة", p: 20, e: "🍾", stock: 1 },
  { id: "five", c: "مشروبات", n: "خمس علب", u: "علبة", p: 4, e: "🥫", stock: 5 },
  { id: "pz", c: "مونة", n: "منتج بدون سعر", u: "كيس", p: 0, e: "❓" },
  { id: "xss", c: "مونة", n: 'x" src="x" onerror="alert(1)', u: "كيس", p: 3, e: "🧪" },
];
const CFG = { fee: 15, freeOver: 150, minOrder: 30, card: true, hours: "7–22", coupons: { WELCOME10: { pct: 10, min: 50, show: true }, HIDDEN20: { amt: 20 }, SHIPFREE: { ship: true } } };
const cust = (o = {}) => ({ idem: idem(), name: "زبون تجربة", phone: ph(), addr: "شارع 1، بناية 2", ship: { mode: "d" }, pay: "cash", items: [{ id: "p001", q: 3 }], ...o });

before(async () => {
  S = await start({ port: 8791, jwksPort: 9912 });
  api = client(S.base);
  let r = await api("POST", "/platform/stores", { tok: PLAT(), body: { slug: "dukkaneh-a", name: "دكانتنا", ownerEmail: "ownera@test.local", shard: "SHARD_0" } });
  assert.equal(r.status, 201, r.text);
  r = await api("POST", "/platform/stores", { tok: PLAT(), body: { slug: "makolet-b", name: "مكوليت ب", ownerEmail: "ownerb@test.local", shard: "SHARD_1" } });
  assert.equal(r.status, 201, r.text);
  r = await api("POST", "/platform/stores/members", { tok: PLAT(), body: { storeId: "st_dukkaneh_a", email: "staffa@test.local", role: "staff" } });
  assert.equal(r.status, 200, r.text);
  r = await api("PUT", A + "/admin/catalog", { tok: OWNER_A(), body: { baseVersion: 1, items: CATALOG } });
  assert.equal(r.status, 200, r.text);
  r = await api("PUT", A + "/admin/config", { tok: OWNER_A(), body: { cfg: CFG } });
  assert.equal(r.status, 200, r.text);
  // store B uses the SAME product ids on purpose, with different prices
  r = await api("PUT", B + "/admin/catalog", { tok: OWNER_B(), body: { baseVersion: 1, items: [{ id: "p001", c: "خضار", n: "بندورة ب", u: "كيلو", p: 99, e: "🍅" }] } });
  assert.equal(r.status, 200, r.text);
});
after(async () => { await stop(); });

// ---------- catalog ----------
test("public catalog hides unpriced products and hidden coupons; ETag works", async () => {
  const r = await api("GET", A + "/catalog");
  assert.equal(r.status, 200);
  const ids = r.body.items.map(p => p.id);
  assert.ok(!ids.includes("pz"), "unpriced product must not be public");
  assert.deepEqual(Object.keys(r.body.cfg.coupons), ["WELCOME10"]);
  assert.equal(r.body.items.find(p => p.id === "p043").op, 9.5);
  const r2 = await api("GET", A + "/catalog", { headers: { "if-none-match": r.headers.get("etag") } });
  assert.equal(r2.status, 304);
});

// ---------- server-side pricing ----------
test("quote: sale price, bundle, buy-for-amount, free delivery threshold", async () => {
  const r = await api("POST", A + "/quote", { body: { items: [{ id: "p043", q: 2 }, { id: "p125", q: 4 }, { id: "p001", amt: 10 }], ship: { mode: "d" } } });
  assert.equal(r.status, 200, r.text);
  const s = r.body.sums;
  assert.equal(s.paid, 7.9 * 2 + (10 + 5) + 10);          // 40.8
  assert.equal(s.sub, 9.5 * 2 + 5 * 4 + 10);              // regular 49
  assert.equal(s.del, 15);
  assert.equal(s.grand, 55.8);
  const big = await api("POST", A + "/quote", { body: { items: [{ id: "p001", q: 13 }], ship: { mode: "d" } } });
  assert.equal(big.body.sums.del, 0, "free delivery over ₪150");
});
test("prices, totals and discounts sent by the browser are ignored", async () => {
  const r = await api("POST", A + "/orders", { ip: ip(), body: cust({ items: [{ id: "p001", q: 3, p: 0.01, price: 0.01 }], total: 1, sums: { grand: 1 }, discount: 999, delivery: 0 }) });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.body.order.total, 12 * 3 + 15);
  assert.equal(r.body.order.lines[0].c, 36);
});
test("expectedTotal mismatch -> 409 price_changed with the server quote", async () => {
  const r = await api("POST", A + "/orders", { ip: ip(), body: cust({ expectedTotal: 40 }) });
  assert.equal(r.status, 409); assert.equal(r.body.error, "price_changed");
  assert.equal(r.body.details.quote.sums.grand, 51);
});
test("coupons: public, hidden-by-code, minimum, free shipping, invalid", async () => {
  const q = (coupon, items = [{ id: "p001", q: 5 }]) => api("POST", A + "/quote", { body: { items, ship: { mode: "d" }, coupon } });
  assert.equal((await q("WELCOME10")).body.sums.cp, 6);
  assert.equal((await q("HIDDEN20")).body.sums.cp, 20);
  assert.equal((await q("SHIPFREE")).body.sums.del, 0);
  const low = await q("WELCOME10", [{ id: "p001", q: 3 }]);
  assert.equal(low.body.coupon.ok, false); assert.equal(low.body.coupon.reason, "min");
  const r = await api("POST", A + "/orders", { ip: ip(), body: cust({ coupon: "NOPE" }) });
  assert.equal(r.status, 409); assert.equal(r.body.error, "coupon_invalid");
});
test("minimum order is enforced on the server", async () => {
  const r = await api("POST", A + "/orders", { ip: ip(), body: cust({ items: [{ id: "p002", q: 1 }] }) });
  assert.equal(r.status, 409); assert.equal(r.body.error, "min_order");
});

// ---------- input validation ----------
test("invalid input is rejected", async () => {
  const cases = [
    [{ items: [] }, "empty_cart"], [{ items: [{ id: "p001", q: -2 }] }, "invalid_qty"], [{ items: [{ id: "p001", q: 1.5 }] }, "invalid_qty"],
    [{ items: [{ id: "p001", q: 1000 }] }, "invalid_qty"], [{ items: [{ id: "p001", q: 3 }, { id: "p001", q: 2 }] }, "duplicate_item"],
    [{ phone: "12345" }, "invalid_phone"], [{ addr: "" }, "invalid_field"], [{ name: "x".repeat(200) }, "invalid_field"],
    [{ notes: "y".repeat(2000) }, "invalid_field"], [{ items: [{ id: "p043", amt: 10 }] }, "amount_not_allowed"],
    [{ items: [{ id: "p001", amt: 0.2 }] }, "invalid_amount"], [{ idem: "short" }, "invalid_idem"],
  ];
  for (const [over, code] of cases) {
    const r = await api("POST", A + "/orders", { ip: ip(), body: cust(over) });
    assert.equal(r.status, 400, `${code}: ${r.text}`); assert.equal(r.body.error, code);
  }
  const un = await api("POST", A + "/orders", { ip: ip(), body: cust({ items: [{ id: "pz", q: 5 }, { id: "p001", q: 3 }] }) });
  assert.equal(un.status, 409); assert.equal(un.body.details.unavailable[0].reason, "unpriced");
  const nf = await api("POST", A + "/orders", { ip: ip(), body: cust({ items: [{ id: "does-not-exist", q: 1 }, { id: "p001", q: 3 }] }) });
  assert.equal(nf.status, 409); assert.equal(nf.body.details.unavailable[0].reason, "not_found");
  const notJson = await api("POST", A + "/orders", { ip: ip(), body: "name=x", raw: true, headers: { "content-type": "application/x-www-form-urlencoded" } });
  assert.equal(notJson.status, 415);
  const huge = await api("POST", A + "/orders", { ip: ip(), body: cust({ notes: "z".repeat(40000) }) });
  assert.equal(huge.status, 413);
});

// ---------- idempotency & duplicates ----------
test("same idempotency key: sequential retry returns the same order", async () => {
  const body = cust();
  const r1 = await api("POST", A + "/orders", { ip: ip(), body });
  const r2 = await api("POST", A + "/orders", { ip: ip(), body });
  assert.equal(r1.status, 201); assert.equal(r2.status, 200);
  assert.equal(r2.body.replay, true); assert.equal(r1.body.order.id, r2.body.order.id);
});
test("same idempotency key sent 20 times in parallel creates exactly one order", async () => {
  const body = cust({ phone: "0521111111" });
  const rs = await Promise.all(Array.from({ length: 20 }, () => api("POST", A + "/orders", { ip: ip(), body })));
  const ids = new Set(rs.filter(r => r.status < 300).map(r => r.body.order.id));
  assert.equal(ids.size, 1, JSON.stringify(rs.map(r => r.status)));
  assert.ok(rs.every(r => r.status === 201 || r.status === 200), JSON.stringify(rs.map(r => [r.status, r.body && r.body.error])));
  assert.equal(rs.filter(r => r.status === 201).length, 1);
});

// ---------- stock & concurrency ----------
test("30 customers race for the last item: exactly one wins, stock never negative", async () => {
  const rs = await Promise.all(Array.from({ length: 30 }, (_, i) => api("POST", A + "/orders", { ip: ip(), body: cust({ phone: "05" + String(30000000 + i).padStart(8, "0"), items: [{ id: "last", q: 1 }, { id: "p001", q: 1 }] }) })));
  const ok = rs.filter(r => r.status === 201), lost = rs.filter(r => r.status === 409);
  assert.equal(ok.length, 1, JSON.stringify(rs.map(r => [r.status, r.body && r.body.error])));
  assert.equal(lost.length, 29);
  assert.ok(lost.every(r => r.body.error === "unavailable"));
  const cat = await api("GET", A + "/admin/catalog", { tok: OWNER_A() });
  assert.equal(cat.body.items.find(p => p.id === "last").stock, 0);
  const pub = await api("GET", A + "/catalog");
  assert.equal(pub.body.items.find(p => p.id === "last").oos, true, "public catalog must show the sold-out item right away");
});
test("stock 5, 30 parallel orders of 1: exactly 5 succeed", async () => {
  const rs = await Promise.all(Array.from({ length: 30 }, (_, i) => api("POST", A + "/orders", { ip: ip(), body: cust({ phone: "05" + String(40000000 + i).padStart(8, "0"), items: [{ id: "five", q: 1 }, { id: "p001", q: 3 }] }) })));
  assert.equal(rs.filter(r => r.status === 201).length, 5, JSON.stringify(rs.map(r => r.status)));
  const cat = await api("GET", A + "/admin/catalog", { tok: OWNER_A() });
  assert.equal(cat.body.items.find(p => p.id === "five").stock, 0);
});
test("one unavailable line rejects the whole order and touches no stock", async () => {
  await api("POST", A + "/admin/products/five/stock", { tok: OWNER_A(), body: { delta: 3 } });
  const before = (await api("GET", A + "/admin/catalog", { tok: OWNER_A() })).body.items.find(p => p.id === "five").stock;
  const r = await api("POST", A + "/orders", { ip: ip(), body: cust({ items: [{ id: "five", q: 2 }, { id: "last", q: 1 }] }) });
  assert.equal(r.status, 409);
  const after2 = (await api("GET", A + "/admin/catalog", { tok: OWNER_A() })).body.items.find(p => p.id === "five").stock;
  assert.equal(after2, before);
});
test("20 staff stock adjustments in parallel all count; never below zero", async () => {
  await api("POST", A + "/admin/products/five/stock", { tok: OWNER_A(), body: { delta: -3 } });
  await Promise.all(Array.from({ length: 20 }, () => api("POST", A + "/admin/products/five/stock", { tok: STAFF_A(), body: { delta: 1 } })));
  const st = (await api("GET", A + "/admin/catalog", { tok: OWNER_A() })).body.items.find(p => p.id === "five").stock;
  assert.equal(st, 20);
  const neg = await api("POST", A + "/admin/products/five/stock", { tok: STAFF_A(), body: { delta: -21 } });
  assert.equal(neg.status, 409); assert.equal(neg.body.error, "negative_stock");
});
test("price changed while the product sat in a cart", async () => {
  const q1 = await api("POST", A + "/quote", { body: { items: [{ id: "p002", q: 4 }], ship: { mode: "p" } } });
  const cat = await api("GET", A + "/admin/catalog", { tok: OWNER_A() });
  const items = cat.body.items.map(p => p.id === "p002" ? { ...p, p: 11 } : p);
  assert.equal((await api("PUT", A + "/admin/catalog", { tok: OWNER_A(), body: { baseVersion: cat.body.catalogVersion, items } })).status, 200);
  const r = await api("POST", A + "/orders", { ip: ip(), body: cust({ ship: { mode: "p" }, addr: undefined, items: [{ id: "p002", q: 4 }], expectedTotal: q1.body.sums.grand }) });
  assert.equal(r.status, 409); assert.equal(r.body.error, "price_changed"); assert.equal(r.body.details.quote.sums.grand, 44);
  const ok = await api("POST", A + "/orders", { ip: ip(), body: cust({ ship: { mode: "p" }, addr: undefined, items: [{ id: "p002", q: 4 }], expectedTotal: 44 }) });
  assert.equal(ok.status, 201); assert.equal(ok.body.order.total, 44);
});
test("two managers saving the catalog from the same version: second gets 409", async () => {
  const cat = await api("GET", A + "/admin/catalog", { tok: OWNER_A() });
  const v = cat.body.catalogVersion;
  const [r1, r2] = await Promise.all([
    api("PUT", A + "/admin/catalog", { tok: OWNER_A(), body: { baseVersion: v, items: cat.body.items.map(p => p.id === "p001" ? { ...p, p: 13 } : p) } }),
    api("PUT", A + "/admin/catalog", { tok: OWNER_A(), body: { baseVersion: v, items: cat.body.items.map(p => p.id === "p001" ? { ...p, p: 14 } : p) } }),
  ]);
  assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
  const restore = await api("GET", A + "/admin/catalog", { tok: OWNER_A() });
  await api("PUT", A + "/admin/catalog", { tok: OWNER_A(), body: { baseVersion: restore.body.catalogVersion, items: restore.body.items.map(p => p.id === "p001" ? { ...p, p: 12 } : p) } });
});

// ---------- order lifecycle ----------
test("status flow, history, conflict detection, cancel returns stock", async () => {
  const before = (await api("GET", A + "/admin/catalog", { tok: OWNER_A() })).body.items.find(p => p.id === "five").stock;
  const o = (await api("POST", A + "/orders", { ip: ip(), body: cust({ items: [{ id: "five", q: 4 }, { id: "p001", q: 2 }] }) })).body.order;
  const mid = (await api("GET", A + "/admin/catalog", { tok: OWNER_A() })).body.items.find(p => p.id === "five").stock;
  assert.equal(mid, before - 4);
  let r = await api("POST", `${A}/admin/orders/${o.id}/status`, { tok: STAFF_A(), body: { from: "new", to: "accepted" } });
  assert.equal(r.status, 200, r.text);
  r = await api("POST", `${A}/admin/orders/${o.id}/status`, { tok: STAFF_A(), body: { from: "new", to: "preparing" } });
  assert.equal(r.status, 409); assert.equal(r.body.error, "status_conflict");
  r = await api("POST", `${A}/admin/orders/${o.id}/status`, { tok: STAFF_A(), body: { from: "accepted", to: "new" } });
  assert.equal(r.status, 400); assert.equal(r.body.error, "invalid_transition");
  r = await api("POST", `${A}/admin/orders/${o.id}/status`, { tok: OWNER_A(), body: { from: "accepted", to: "cancelled", note: "خلص" } });
  assert.equal(r.status, 200);
  const after2 = (await api("GET", A + "/admin/catalog", { tok: OWNER_A() })).body.items.find(p => p.id === "five").stock;
  assert.equal(after2, before);
  const pub = await api("GET", `${A}/orders/${o.id}`, { ip: ip() });
  assert.deepEqual(pub.body.order.events.map(e => e.to), ["new", "accepted", "cancelled"]);
  assert.equal(pub.body.order.st, -1);
  assert.equal(pub.body.order.phone, undefined, "public tracking must not expose phone");
  r = await api("POST", `${A}/admin/orders/${o.id}/status`, { tok: OWNER_A(), body: { from: "cancelled", to: "accepted" } });
  assert.equal(r.status, 400);
});
test("customer cancel request only while new", async () => {
  const o = (await api("POST", A + "/orders", { ip: ip(), body: cust() })).body.order;
  assert.equal((await api("POST", `${A}/orders/${o.id}/cancel`, { ip: ip() })).status, 200);
  const adm = await api("GET", A + "/admin/orders?filter=open", { tok: STAFF_A() });
  assert.equal(adm.body.orders.find(x => x.id === o.id).cancelReq, true);
  await api("POST", `${A}/admin/orders/${o.id}/status`, { tok: STAFF_A(), body: { from: "new", to: "accepted" } });
  assert.equal((await api("POST", `${A}/orders/${o.id}/cancel`, { ip: ip() })).status, 409);
});
test("order numbers are unique and sequential per store", async () => {
  const adm = await api("GET", A + "/admin/orders?limit=300", { tok: OWNER_A() });
  const nos = adm.body.orders.map(o => +o.no.replace("DK-", ""));
  assert.equal(new Set(nos).size, nos.length);
  const sorted = [...nos].sort((a, b) => a - b);
  assert.equal(sorted[0], 1001); assert.equal(sorted.at(-1), 1001 + nos.length - 1);
});
test("manual WhatsApp/phone orders are recorded separately (source=manual)", async () => {
  const r = await api("POST", A + "/admin/manual-orders", { tok: STAFF_A(), body: cust() });
  assert.equal(r.status, 201); assert.equal(r.body.order.source, "manual");
  const r2 = await api("POST", A + "/admin/manual-orders", { body: cust() });
  assert.equal(r2.status, 401);
});

// ---------- authentication & tenant isolation ----------
test("auth: missing, forged, expired, wrong project, unverified email", async () => {
  assert.equal((await api("GET", A + "/admin/orders")).status, 401);
  assert.equal((await api("GET", A + "/admin/orders", { tok: forgedToken("ownera@test.local") })).status, 401);
  assert.equal((await api("GET", A + "/admin/orders", { tok: token("ownera@test.local", { expIn: -60 }) })).status, 401);
  assert.equal((await api("GET", A + "/admin/orders", { tok: token("ownera@test.local", { aud: "another-project" }) })).status, 401);
  assert.equal((await api("GET", A + "/admin/orders", { tok: token("ownera@test.local", { verified: false }) })).status, 403);
  assert.equal((await api("GET", A + "/admin/orders", { tok: token("stranger@test.local") })).status, 403);
  assert.equal((await api("POST", "/platform/stores", { tok: OWNER_A(), body: { slug: "evil", name: "x", ownerEmail: "e@x.y" } })).status, 403);
});
test("roles: staff can't change catalog, settings or export", async () => {
  const cat = await api("GET", A + "/admin/catalog", { tok: STAFF_A() });
  assert.equal(cat.status, 200);
  assert.equal((await api("PUT", A + "/admin/catalog", { tok: STAFF_A(), body: { baseVersion: cat.body.catalogVersion, items: [] } })).status, 403);
  assert.equal((await api("PUT", A + "/admin/config", { tok: STAFF_A(), body: { cfg: {} } })).status, 403);
  assert.equal((await api("GET", A + "/admin/export", { tok: STAFF_A() })).status, 403);
});
test("isolation: store A's owner can't read, change or delete store B data", async () => {
  const bOrder = (await api("POST", B + "/orders", { ip: ip(), body: cust({ items: [{ id: "p001", q: 1 }] }) })).body.order;
  assert.equal(bOrder.total, 99 + 0 /* B has no delivery fee set */);
  const tries = [
    ["GET", B + "/admin/orders"], ["GET", B + "/admin/catalog"], ["PUT", B + "/admin/catalog", { baseVersion: 2, items: [] }],
    ["PUT", B + "/admin/config", { cfg: { fee: 1 } }], ["GET", B + "/admin/export"], ["POST", B + "/admin/import", { kind: "d1", data: {} }],
    ["POST", `${B}/admin/orders/${bOrder.id}/status`, { from: "new", to: "cancelled" }], ["POST", B + "/admin/products/p001/stock", { delta: 5 }],
    ["GET", B + "/admin/audit"], ["POST", B + "/admin/manual-orders", cust()],
  ];
  for (const [m, path, body] of tries) {
    const r = await api(m, path, { tok: OWNER_A(), body });
    assert.equal(r.status, 403, `${m} ${path} -> ${r.status} ${r.text}`);
  }
  // B's order id used through A's URL: not found (queries are bound to A's store_id)
  assert.equal((await api("GET", `${A}/orders/${bOrder.id}`, { ip: ip() })).status, 404);
  assert.equal((await api("POST", `${A}/admin/orders/${bOrder.id}/status`, { tok: OWNER_A(), body: { to: "cancelled" } })).status, 404);
  // same product id in both stores keeps its own price
  assert.equal((await api("GET", B + "/catalog")).body.items[0].p, 99);
  assert.equal((await api("GET", A + "/catalog")).body.items.find(p => p.id === "p001").p, 12);
  // B's order still intact
  assert.equal((await api("GET", `${B}/orders/${bOrder.id}`, { ip: ip() })).body.order.status, "new");
  // A's admin order list contains no B orders
  const listA = await api("GET", A + "/admin/orders?limit=300", { tok: OWNER_A() });
  assert.ok(!listA.body.orders.some(o => o.id === bOrder.id));
});

// ---------- abuse ----------
test("rate limit: one phone number can't flood orders", async () => {
  const phone = "0549999999"; let last;
  for (let i = 0; i < 9; i++) last = await api("POST", A + "/orders", { ip: ip(), body: cust({ phone }) });
  assert.equal(last.status, 429);
});
test("suspended store stops taking orders, owner can still export", async () => {
  await api("POST", "/platform/stores/status", { tok: PLAT(), body: { storeId: "st_makolet_b", status: "suspended" } });
  const r = await api("POST", B + "/orders", { ip: ip(), body: cust({ items: [{ id: "p001", q: 1 }] }) });
  assert.equal(r.status, 403); assert.equal(r.body.error, "store_suspended");
  assert.equal((await api("GET", B + "/admin/export", { tok: OWNER_B() })).status, 200);
  await api("POST", "/platform/stores/status", { tok: PLAT(), body: { storeId: "st_makolet_b", status: "active" } });
});

// ---------- images ----------
test("images: real JPEG stored and served; disguised content rejected", async () => {
  const jpg = readFileSync(new URL("../../public/img/49caef4616.jpg", import.meta.url));
  const cat = await api("GET", A + "/admin/catalog", { tok: OWNER_A() });
  const items = cat.body.items.concat([{ id: "photo1", c: "خضار", n: "منتج بصورة", u: "كيلو", p: 5, img: "data:image/jpeg;base64," + jpg.toString("base64") }]);
  const r = await api("PUT", A + "/admin/catalog", { tok: OWNER_A(), body: { baseVersion: cat.body.catalogVersion, items } });
  assert.equal(r.status, 200, r.text);
  const url = (await api("GET", A + "/catalog")).body.items.find(p => p.id === "photo1").img;
  assert.match(url, /^\/api\/s\/dukkaneh-a\/img\/[a-f0-9]{32}$/);
  const img = await fetch(S.base + url);
  assert.equal(img.headers.get("content-type"), "image/jpeg"); assert.equal(Buffer.from(await img.arrayBuffer()).length, jpg.length);
  const cat2 = await api("GET", A + "/admin/catalog", { tok: OWNER_A() });
  const evil = cat2.body.items.concat([{ id: "evil", c: "x", n: "x", u: "x", p: 1, img: "data:image/jpeg;base64," + Buffer.from("<svg onload=alert(1)>").toString("base64") }]);
  const bad = await api("PUT", A + "/admin/catalog", { tok: OWNER_A(), body: { baseVersion: cat2.body.catalogVersion, items: evil } });
  assert.equal(bad.status, 400); assert.equal(bad.body.error, "invalid_image");
  const tag = await api("PUT", A + "/admin/catalog", { tok: OWNER_A(), body: { baseVersion: cat2.body.catalogVersion, items: cat2.body.items.concat([{ id: "tag", c: "x", n: "<script>alert(1)</script>", u: "x", p: 1 }]) } });
  assert.equal(tag.status, 400); assert.equal(tag.body.error, "invalid_chars");
  const ext = await api("PUT", A + "/admin/catalog", { tok: OWNER_A(), body: { baseVersion: cat2.body.catalogVersion, items: cat2.body.items.concat([{ id: "ext", c: "x", n: "x", u: "x", p: 1, img: "https://evil.example/x.png" }]) } });
  assert.equal(ext.status, 400);
});

// ---------- backup, restore, re-sharding, migration ----------
test("export -> restore into an empty store on another shard: identical data", async () => {
  const exp = (await api("GET", A + "/admin/export", { tok: OWNER_A() })).body;
  assert.ok(exp.counts.orders > 20 && exp.counts.products >= 8);
  await api("POST", "/platform/stores", { tok: PLAT(), body: { slug: "restore-a", name: "استرجاع", ownerEmail: "ownera@test.local", shard: "SHARD_1" } });
  const r = await api("POST", "/s/restore-a/admin/import", { tok: OWNER_A(), body: { kind: "d1", data: exp } });
  assert.equal(r.status, 200, r.text);
  const exp2 = (await api("GET", "/s/restore-a/admin/export", { tok: OWNER_A() })).body;
  assert.deepEqual(exp2.counts, exp.counts);
  for (const k of ["products", "coupons", "orders", "order_items", "order_events", "images", "counters"]) assert.equal(exp2.sha256[k], exp.sha256[k], k);
  const tampered = structuredClone(exp); tampered.data.orders[0].total = 1;
  const t = await api("POST", "/s/restore-a/admin/import", { tok: OWNER_A(), body: { kind: "d1", data: tampered } });
  assert.equal(t.status, 400); assert.equal(t.body.error, "checksum_mismatch");
});
test("Firestore backup import: catalog, settings, images, orders; re-run imports nothing twice", async () => {
  const { createHash } = await import("node:crypto");
  const sha = v => createHash("sha256").update(JSON.stringify(v)).digest("hex");
  const items = JSON.parse(readFileSync(new URL("../../public/products.json", import.meta.url), "utf8")).slice(0, 40);
  items[0] = { ...items[0], img: "fs:abc123" };
  const images = { abc123: "data:image/jpeg;base64," + readFileSync(new URL("../../public/img/49caef4616.jpg", import.meta.url)).toString("base64") };
  const orders = [
    { id: "DK-1220-1111-aaaabbbbccccdddd", no: "DK-1220-1111", ts: Date.now() - 86400000, st: 5, name: "زبون قديم", phone: "0501112233", addr: "عنوان", ship: "توصيل للبيت • بأسرع وقت", pay: "نقدًا", total: 44, sums: { sub: 44, disc: 0, cp: 0, del: 20, grand: 44 }, lines: [{ n: items[0].n, q: 2, c: 24 }] },
    { id: "DK-1220-2222-eeeeffffgggghhhh", no: "DK-1220-2222", ts: Date.now() - 3600000, st: 0, name: "زبون ثاني", phone: "0502223344", ship: "استلام من الدكانة", pay: "نقدًا", total: 10, sums: { sub: 10, del: 0 }, items: { [items[1].n]: "₪10" } },
  ];
  const bk = { format: "dukkaneh-firestore-backup", version: 1, catalog: { items }, config: { cfg: { fee: 20, hours: "8-20", coupons: { OLD5: { amt: 5, show: true } } } }, images, orders };
  bk.sha256 = Object.fromEntries(["catalog", "config", "images", "orders"].map(k => [k, sha(bk[k])]));
  await api("POST", "/platform/stores", { tok: PLAT(), body: { slug: "migrated", name: "منقولة", ownerEmail: "ownera@test.local", shard: "SHARD_0" } });
  let r = await api("POST", "/s/migrated/admin/import", { tok: OWNER_A(), body: { kind: "firestore", data: bk } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.orders, 2); assert.equal(r.body.imagesResolved, 1); assert.equal(r.body.config, true);
  const counts = (await api("GET", "/s/migrated/admin/counts", { tok: OWNER_A() })).body;
  assert.equal(counts.products, 40); assert.equal(counts.orders, 2); assert.equal(counts.ordersTotalAgorot, 5400);
  // an order placed in the old system during the migration window arrives in a delta backup
  bk.orders = [...orders, { id: "DK-1220-3333-iiiijjjjkkkkllll", no: "DK-1220-3333", ts: Date.now(), st: 0, name: "أثناء النقل", phone: "0503334455", addr: "x", ship: "توصيل للبيت", pay: "نقدًا", total: 30, sums: { sub: 30, del: 20 }, lines: [{ n: items[2].n, q: 1, c: 10 }] }];
  bk.sha256.orders = sha(bk.orders);
  r = await api("POST", "/s/migrated/admin/import", { tok: OWNER_A(), body: { kind: "firestore", data: bk } });
  assert.equal(r.body.orders, 1); assert.equal(r.body.ordersSkipped, 2);
  // old tracking links keep working with the same id
  const t = await api("GET", "/s/migrated/orders/DK-1220-1111-aaaabbbbccccdddd", { ip: ip() });
  assert.equal(t.status, 200); assert.equal(t.body.order.status, "completed"); assert.equal(t.body.order.no, "DK-1220-1111");
  const cat = await api("GET", "/s/migrated/catalog");
  assert.match(cat.body.items.find(p => p.id === items[0].id).img, /^\/api\/s\/migrated\/img\//);
  const badBk = { ...bk, orders: [...bk.orders, { id: "x-evil-order-1234" }] };
  assert.equal((await api("POST", "/s/migrated/admin/import", { tok: OWNER_A(), body: { kind: "firestore", data: badBk } })).body.error, "checksum_mismatch");
});
