// Orders: creation (atomic, idempotent, server-priced), customer tracking, status changes.
import { ApiError, bad, str, normPhone, phoneOk, randomId, shekels } from "./util.js";
import { priceLines, totals } from "./pricing.js";
import { loadProductsByIds, loadConfig, cfgForPricing } from "./catalog.js";

export const STATUSES = ["new", "accepted", "preparing", "ready", "out", "completed", "cancelled"];
const FINAL = new Set(["completed", "cancelled"]);
const ORDER_RANK = { new: 0, accepted: 1, preparing: 2, ready: 3, out: 4, completed: 5 };
export function canMove(from, to, shipMode) {
  if (FINAL.has(from) || from === to || !STATUSES.includes(to)) return false;
  if (to === "cancelled") return true;
  if (shipMode === "p" && to === "out") return false;
  return ORDER_RANK[to] > ORDER_RANK[from];
}
// index used by the shop page's timeline (0 received … 5 done, -1 cancelled)
export const legacySt = s => ({ new: 0, accepted: 0, preparing: 1, ready: 2, out: 3, completed: 5, cancelled: -1 })[s] ?? 0;

const SUBS = new Set(["same", "call", "none"]);
function parseOrderInput(b, cfg) {
  if (!b || typeof b !== "object") throw bad("bad_body", "طلب غير صالح");
  const idem = typeof b.idem === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(b.idem) ? b.idem : null;
  if (!idem) throw bad("invalid_idem", "مفتاح الطلب ناقص");
  const shipMode = b.ship && b.ship.mode === "p" ? "p" : b.ship && b.ship.mode === "d" ? "d" : null;
  if (!shipMode) throw bad("invalid_field", "طريقة الاستلام ناقصة", { field: "ship" });
  const name = str(b.name, "الاسم", 2, 60);
  const phone = normPhone(str(b.phone, "الهاتف", 1, 20));
  if (!phoneOk(phone)) throw bad("invalid_phone", "رقم الهاتف مش صحيح. اكتبه هيك: 05XXXXXXXX", { field: "phone" });
  const addr = shipMode === "d" ? str(b.addr, "العنوان", 4, 200) : null;
  const notes = str(b.notes, "الملاحظات", 0, 500, { optional: true });
  const pay = b.pay === "card" && cfg.card !== false ? "card" : "cash";
  let slot = null;
  if (shipMode === "d" && b.ship.slot !== undefined && b.ship.slot !== null && b.ship.slot !== -1) {
    const slots = Array.isArray(cfg.slots) ? cfg.slots : [[10, 12], [12, 14], [16, 18], [18, 20]];
    const day = b.ship.day === 1 ? 1 : 0; const s = slots[b.ship.slot];
    if (!s) throw bad("invalid_field", "موعد التوصيل غير صالح", { field: "slot" });
    slot = `${day ? "بكرا" : "اليوم"} ${String(s[0]).padStart(2, "0")}:00–${String(s[1]).padStart(2, "0")}:00`;
  }
  const ex = b.extras && typeof b.extras === "object" ? b.extras : {};
  const extras = { bags: ex.bags === "yes" || ex.bags === "no" ? ex.bags : "", callBefore: !!ex.callBefore, leaveDoor: !!ex.leaveDoor, subPref: SUBS.has(ex.subPref) ? ex.subPref : "call", mkt: !!ex.mkt };
  const coupon = b.coupon ? String(b.coupon).trim().toUpperCase().slice(0, 30) : "";
  const expected = b.expectedTotal === undefined || b.expectedTotal === null ? null : Math.round(Number(b.expectedTotal) * 100);
  return { idem, shipMode, name, phone, addr, notes, pay, slot, extras, coupon, expected, items: b.items };
}

async function loadCoupon(db, storeId, code) {
  if (!code) return undefined;
  return (await db.prepare("SELECT * FROM coupons WHERE store_id=? AND code=?").bind(storeId, code).first()) || null;
}

// Prices a cart from the database. Used by /quote and by order creation.
export async function quoteCart(db, store, body) {
  const { cfg } = await loadConfig(db, store.id);
  const items = Array.isArray(body.items) ? body.items : [];
  const products = await loadProductsByIds(db, store.id, items.map(i => i && i.id).filter(x => typeof x === "string").slice(0, 100));
  const { lines, unavailable } = priceLines(items, products);
  for (const l of lines) if (l.p.stock !== null && l.qty > l.p.stock) unavailable.push({ id: l.p.id, name: l.p.name, reason: "insufficient_stock", available: l.p.stock });
  const shipMode = body.ship && body.ship.mode === "p" ? "p" : "d";
  const coupon = await loadCoupon(db, store.id, body.coupon ? String(body.coupon).trim().toUpperCase().slice(0, 30) : "");
  const t = totals(lines, cfgForPricing(cfg), shipMode, coupon);
  return { cfg, lines, unavailable, t, coupon };
}
export function quoteView(q) {
  const t = q.t;
  return {
    lines: q.lines.map(l => ({ id: l.p.id, n: l.p.name, kind: l.kind, q: l.qty, amt: shekels(l.amount), unit: shekels(l.unit_price), c: shekels(l.cost), reg: shekels(l.regular) })),
    sums: { sub: shekels(t.sub), disc: shekels(t.disc), paid: shekels(t.paid), cp: shekels(t.cp), del: shekels(t.del), grand: shekels(t.grand) },
    minOk: t.minOk, minOrder: shekels(cfgForPricing(q.cfg).minOrder),
    coupon: t.couponState ? { ok: t.couponState.ok, reason: t.couponState.reason || null, min: shekels(t.couponState.min), freeShip: !!t.couponState.freeShip, detail: q.coupon && t.couponState.ok ? couponDetail(q.coupon) : null } : null,
    unavailable: q.unavailable,
  };
}
const couponDetail = c => c.kind === "pct" ? { pct: c.value, max: shekels(c.max_disc), min: shekels(c.min_total) } : c.kind === "amt" ? { amt: shekels(c.value), min: shekels(c.min_total) } : { ship: true, min: shekels(c.min_total) };

const classify = e => {
  const m = String(e && (e.message || e)).toLowerCase();
  if (m.includes("idem_key")) return "duplicate";
  if (m.includes("unit_price") || m.includes("not null")) return "changed";
  if (m.includes("check constraint")) return "stock";
  return "other";
};

export async function findByIdem(db, storeId, idem) {
  return db.prepare("SELECT * FROM orders WHERE store_id=? AND idem_key=?").bind(storeId, idem).first();
}

// The single place where an order is written. One D1 batch = one SQL transaction:
// counter, order row, every line (guarded on price+version), stock decrements (CHECK stock>=0)
// and the first status event either all commit or none do.
export async function createOrder(db, store, body, { source = "web", actor = "customer", phoneLimit = 0 } = {}) {
  const { cfg } = await loadConfig(db, store.id);
  if (cfg.paused && source === "web") throw new ApiError(409, "store_paused", "الدكانة موقّفة الطلبات مؤقتًا");
  const inp = parseOrderInput(body, cfg);
  const prior = await findByIdem(db, store.id, inp.idem);
  if (prior) return { order: prior, replay: true };
  if (phoneLimit) { // flood protection per phone number: real orders in the last 10 minutes
    const n = (await db.prepare("SELECT COUNT(*) n FROM orders WHERE store_id=? AND phone=? AND created_at>?").bind(store.id, inp.phone, Date.now() - 600_000).first()).n;
    if (n >= phoneLimit) throw new ApiError(429, "rate_limited", "طلبات كثير من نفس الرقم بوقت قصير. استنى شوي أو احكي مع الدكانة.");
  }
  const q = await quoteCart(db, store, { items: inp.items, ship: { mode: inp.shipMode }, coupon: inp.coupon });
  if (q.unavailable.length) throw new ApiError(409, "unavailable", "في منتجات مش متوفرة بالكمية المطلوبة", { unavailable: q.unavailable, quote: quoteView(q) });
  if (inp.coupon && q.t.couponState && !q.t.couponState.ok) throw new ApiError(409, "coupon_invalid", q.t.couponState.reason === "min" ? `الكوبون بيشتغل على طلبات فوق ₪${shekels(q.t.couponState.min)}` : "الكوبون مش صالح", { quote: quoteView(q) });
  if (!q.t.minOk) throw new ApiError(409, "min_order", `الحد الأدنى للطلب ₪${shekels(cfgForPricing(cfg).minOrder)}`, { quote: quoteView(q) });
  if (inp.expected !== null && inp.expected !== q.t.grand) throw new ApiError(409, "price_changed", "الأسعار تغيّرت من وقت ما ضفت للسلة. راجع المجموع الجديد وأكّد.", { quote: quoteView(q) });

  const now = Date.now(); const id = randomId(20); const sid = store.id; const t = q.t;
  const stmts = [
    db.prepare("INSERT INTO order_counters(store_id,last_no) VALUES(?,1001) ON CONFLICT(store_id) DO UPDATE SET last_no=last_no+1").bind(sid),
    db.prepare(`INSERT INTO orders(store_id,id,no,idem_key,source,status,ship_mode,slot,eta,pay,name,phone,addr,notes,extras,subtotal,discount,coupon_code,coupon_disc,delivery,total,created_at,updated_at)
      VALUES(?,?,(SELECT last_no FROM order_counters WHERE store_id=?),?,?,'new',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(sid, id, sid, inp.idem, source, inp.shipMode, inp.slot, cfg.eta || null, inp.pay, inp.name, inp.phone, inp.addr, inp.notes, JSON.stringify(inp.extras),
        t.sub, t.disc, t.couponState && t.couponState.ok ? inp.coupon : null, t.cp, t.del, t.grand, now, now),
  ];
  q.lines.forEach((l, i) => {
    const take = l.p.stock !== null ? l.qty : 0;
    stmts.push(db.prepare(`INSERT INTO order_items(store_id,order_id,line,product_id,name,unit,kind,qty,amount,unit_price,line_total,regular,sub_pref,stock_taken)
      VALUES(?,?,?,?,?,?,?,?,?,(SELECT price FROM products WHERE store_id=? AND id=? AND version=? AND active=1 AND oos=0 AND price=?),?,?,?,?)`)
      .bind(sid, id, i, l.p.id, l.p.name, l.p.unit, l.kind, l.qty, l.amount, sid, l.p.id, l.p.version, l.unit_price, l.cost, l.regular, l.sub, take));
    if (take > 0) stmts.push(db.prepare("UPDATE products SET stock = stock - ? WHERE store_id=? AND id=?").bind(take, sid, l.p.id));
  });
  stmts.push(db.prepare("INSERT INTO order_events(store_id,order_id,at,from_st,to_st,actor) VALUES(?,?,?,NULL,'new',?)").bind(sid, id, now, actor));
  if (q.lines.some(l => l.p.stock !== null)) stmts.push(db.prepare("UPDATE store_config SET stock_version=stock_version+1 WHERE store_id=?").bind(sid));
  try {
    await db.batch(stmts);
  } catch (e) {
    const k = classify(e);
    if (k === "duplicate") { const o = await findByIdem(db, sid, inp.idem); if (o) return { order: o, replay: true }; }
    if (k === "changed") { const q2 = await quoteCart(db, store, { items: inp.items, ship: { mode: inp.shipMode }, coupon: inp.coupon }); throw new ApiError(409, q2.unavailable.length ? "unavailable" : "price_changed", "تغيّر سعر أو توفر منتج وإنت عم تطلب. راجع السلة وأكّد.", { quote: quoteView(q2), unavailable: q2.unavailable }); }
    if (k === "stock") { const q2 = await quoteCart(db, store, { items: inp.items, ship: { mode: inp.shipMode }, coupon: inp.coupon }); throw new ApiError(409, "unavailable", "خلصت الكمية من منتج وإنت عم تطلب", { unavailable: q2.unavailable, quote: quoteView(q2) }); }
    throw e;
  }
  return { order: await db.prepare("SELECT * FROM orders WHERE store_id=? AND id=?").bind(sid, id).first(), replay: false };
}

export async function orderView(db, store, o, opts = {}) { return (await orderViews(db, store, [o], opts))[0]; }
// Builds views for many orders with one items query and one events query per 90 orders.
export async function orderViews(db, store, rows, { admin = false } = {}) {
  const items = new Map(), events = new Map();
  for (let i = 0; i < rows.length; i += 90) {
    const ids = rows.slice(i, i + 90).map(o => o.id); const ph = ids.map(() => "?").join(",");
    (await db.prepare(`SELECT order_id,line,product_id,name,unit,kind,qty,amount,unit_price,line_total,regular,sub_pref FROM order_items WHERE store_id=? AND order_id IN (${ph}) ORDER BY order_id,line`).bind(store.id, ...ids).all()).results.forEach(r => { if (!items.has(r.order_id)) items.set(r.order_id, []); items.get(r.order_id).push(r); });
    (await db.prepare(`SELECT order_id,at,from_st,to_st,actor,note,eta FROM order_events WHERE store_id=? AND order_id IN (${ph}) ORDER BY order_id,at,rowid`).bind(store.id, ...ids).all()).results.forEach(r => { if (!events.has(r.order_id)) events.set(r.order_id, []); events.get(r.order_id).push(r); });
  }
  return rows.map(o => viewOf(o, items.get(o.id) || [], events.get(o.id) || [], admin));
}
function viewOf(o, items, events, admin) {
  const v = {
    id: o.id, no: o.legacy_no || ("DK-" + o.no), status: o.status, st: legacySt(o.status), ts: o.created_at, t: o.updated_at, version: o.version, source: o.source,
    ship: o.ship_mode === "p" ? "استلام من الدكانة" : "توصيل للبيت" + (o.slot ? " • " + o.slot : " • بأسرع وقت"), shipMode: o.ship_mode,
    eta: o.eta || "", note: o.note || "", pay: o.pay === "card" ? "بطاقة عند الاستلام" : "نقدًا عند الاستلام", cancelReq: !!o.cancel_req,
    lines: items.map(i => ({ id: i.product_id, n: i.name, q: i.kind === "amount" ? "₪" + shekels(i.amount) : i.qty, c: shekels(i.line_total), unit: i.unit, sub: i.sub_pref })),
    sums: { sub: shekels(o.subtotal), disc: shekels(o.discount), cp: shekels(o.coupon_disc), del: shekels(o.delivery), grand: shekels(o.total) },
    total: shekels(o.total), delUnknown: o.delivery === null && o.ship_mode === "d", coupon: o.coupon_code || "",
    events: events.map(e => ({ to: e.to_st, st: legacySt(e.to_st), at: e.at, note: e.note || "", eta: e.eta || "", ...(admin ? { actor: e.actor, from: e.from_st } : {}) })),
  };
  if (admin) Object.assign(v, { name: o.name, phone: o.phone, addr: o.addr || "", notes: o.notes || "", extras: JSON.parse(o.extras || "{}") });
  return v;
}

export async function requestCancel(db, store, id) {
  const o = await db.prepare("SELECT * FROM orders WHERE store_id=? AND id=?").bind(store.id, id).first();
  if (!o) throw new ApiError(404, "order_not_found", "الطلب مش موجود");
  if (o.status !== "new" || Date.now() - o.created_at > 15 * 60_000) throw new ApiError(409, "cancel_window_closed", "الإلغاء متاح أول 15 دقيقة وقبل ما يبلش التجهيز");
  await db.batch([
    db.prepare("UPDATE orders SET cancel_req=1, updated_at=? WHERE store_id=? AND id=? AND status='new'").bind(Date.now(), store.id, id),
    db.prepare("INSERT INTO order_events(store_id,order_id,at,from_st,to_st,actor,note) VALUES(?,?,?,?,?,?,?)").bind(store.id, id, Date.now(), "new", "new", "customer", "طلب إلغاء من الزبون"),
  ]);
  return true;
}

// Status change with optimistic concurrency (expected current status) and stock return on cancel.
export async function changeStatus(db, store, id, { from, to, note, eta }, actor) {
  const o = await db.prepare("SELECT * FROM orders WHERE store_id=? AND id=?").bind(store.id, id).first();
  if (!o) throw new ApiError(404, "order_not_found", "الطلب مش موجود");
  if (from && from !== o.status) throw new ApiError(409, "status_conflict", "حدا ثاني غيّر حالة الطلب. حدّث الصفحة.", { current: o.status });
  note = note ? str(note, "الملاحظة", 0, 300) : null; eta = eta ? str(eta, "الوقت المتوقع", 0, 100) : null;
  const sid = store.id, now = Date.now();
  const stmts = [db.prepare("INSERT INTO guard(ok) VALUES ((SELECT 1 FROM orders WHERE store_id=? AND id=? AND status=?))").bind(sid, id, o.status)];
  if (to && to !== o.status) {
    if (!canMove(o.status, to, o.ship_mode)) throw bad("invalid_transition", `ما بنفع ننقل الطلب من «${o.status}» لـ«${to}»`);
    stmts.push(db.prepare("UPDATE orders SET status=?, note=COALESCE(?,note), eta=COALESCE(?,eta), cancel_req=0, updated_at=?, version=version+1 WHERE store_id=? AND id=?").bind(to, note, eta, now, sid, id));
    if (to === "cancelled") {
      const items = (await db.prepare("SELECT product_id, stock_taken FROM order_items WHERE store_id=? AND order_id=? AND stock_taken>0").bind(sid, id).all()).results;
      for (const it of items) stmts.push(db.prepare("UPDATE products SET stock = CASE WHEN stock IS NULL THEN NULL ELSE stock + ? END WHERE store_id=? AND id=?").bind(it.stock_taken, sid, it.product_id));
      if (items.length) stmts.push(db.prepare("UPDATE store_config SET stock_version=stock_version+1 WHERE store_id=?").bind(sid));
    }
    stmts.push(db.prepare("INSERT INTO order_events(store_id,order_id,at,from_st,to_st,actor,note,eta) VALUES(?,?,?,?,?,?,?,?)").bind(sid, id, now, o.status, to, actor, note, eta));
  } else {
    stmts.push(db.prepare("UPDATE orders SET note=?, eta=?, updated_at=?, version=version+1 WHERE store_id=? AND id=?").bind(note, eta, now, sid, id));
    stmts.push(db.prepare("INSERT INTO order_events(store_id,order_id,at,from_st,to_st,actor,note,eta) VALUES(?,?,?,?,?,?,?,?)").bind(sid, id, now, o.status, o.status, actor, note, eta));
  }
  stmts.push(db.prepare("DELETE FROM guard"));
  try { await db.batch(stmts); }
  catch (e) { if (/not null/i.test(String(e.message))) throw new ApiError(409, "status_conflict", "حدا ثاني غيّر حالة الطلب. حدّث الصفحة."); throw e; }
  return db.prepare("SELECT * FROM orders WHERE store_id=? AND id=?").bind(sid, id).first();
}
