// Authoritative price calculation. Mirrors the rules the shop page shows the customer
// (sale price, "buy N for X" bundles, buy-for-an-amount, coupons, delivery fee, minimum
// order), but uses only data from the database. Nothing the browser sends about prices,
// discounts or totals is used. All money in agorot.
import { bad } from "./util.js";

export const MAX_LINES = 60;
export const MAX_QTY = 99;
export const MAX_AMOUNT = 100000; // ₪1000 per "buy for an amount" line

const AMOUNT_UNITS = ["كيلو"];
const AMOUNT_CATS = ["خضار", "فواكه", "خضار وفواكه"];
export const amountAllowed = p => AMOUNT_UNITS.includes(p.unit) || AMOUNT_CATS.includes(p.category);

// lineInput: {id, q} (whole units) or {id, amt} (shekels)
export function priceLines(items, productsById) {
  if (!Array.isArray(items) || items.length === 0) throw bad("empty_cart", "السلة فاضية");
  if (items.length > MAX_LINES) throw bad("too_many_lines", `أكثر من ${MAX_LINES} منتج بطلب واحد`);
  const seen = new Set(); const lines = []; const unavailable = [];
  items.forEach((it, idx) => {
    if (!it || typeof it.id !== "string" || it.id.length > 64) throw bad("invalid_item", "منتج غير صالح", { line: idx });
    if (seen.has(it.id)) throw bad("duplicate_item", "نفس المنتج مكرر بالطلب", { id: it.id });
    seen.add(it.id);
    const p = productsById.get(it.id);
    if (!p || !p.active) { unavailable.push({ id: it.id, reason: "not_found" }); return; }
    if (!(p.price > 0)) { unavailable.push({ id: it.id, name: p.name, reason: "unpriced" }); return; }
    if (p.oos) { unavailable.push({ id: it.id, name: p.name, reason: "out_of_stock" }); return; }
    const sub = ["same", "call", "none"].includes(it.sub) ? it.sub : null;
    const base = p.on_sale && p.old_price > p.price ? p.old_price : p.price;
    if (it.amt !== undefined) {
      if (!amountAllowed(p)) throw bad("amount_not_allowed", "هالمنتج ما بينباع بمبلغ", { id: p.id });
      const amount = Math.round(Number(it.amt) * 100);
      if (!Number.isFinite(amount) || amount < 100 || amount > MAX_AMOUNT) throw bad("invalid_amount", "المبلغ لازم يكون بين ₪1 و₪1000", { id: p.id });
      const qty = Math.round(amount / p.price * 1000) / 1000;
      lines.push({ p, kind: "amount", qty, amount, unit_price: p.price, cost: amount, regular: Math.round(amount / p.price * base), sub });
    } else {
      const q = it.q;
      if (!Number.isInteger(q) || q < 1 || q > MAX_QTY) throw bad("invalid_qty", `الكمية لازم تكون رقم صحيح من 1 لـ${MAX_QTY}`, { id: p.id });
      let cost = p.price * q;
      if (p.bundle_qty > 1 && p.bundle_price > 0) cost = Math.floor(q / p.bundle_qty) * p.bundle_price + (q % p.bundle_qty) * p.price;
      lines.push({ p, kind: "qty", qty: q, amount: null, unit_price: p.price, cost, regular: base * q, sub });
    }
  });
  return { lines, unavailable };
}

export function couponValue(coupon, paid, now = Date.now()) {
  if (!coupon || !coupon.active) return { ok: false, reason: "invalid" };
  if (coupon.expires_at && coupon.expires_at < now) return { ok: false, reason: "expired" };
  if (coupon.min_total && paid < coupon.min_total) return { ok: false, reason: "min", min: coupon.min_total };
  if (coupon.kind === "ship") return { ok: true, disc: 0, freeShip: true };
  let d = coupon.kind === "pct" ? Math.round(paid * coupon.value / 100) : coupon.value;
  if (coupon.max_disc) d = Math.min(d, coupon.max_disc);
  return { ok: true, disc: Math.min(paid, Math.max(0, d)), freeShip: false };
}

// cfg uses agorot internally: fee, freeOver, minOrder (null = not set)
export function totals(lines, cfg, shipMode, coupon) {
  const sub = lines.reduce((s, l) => s + l.regular, 0);
  const paid = lines.reduce((s, l) => s + l.cost, 0);
  const disc = Math.max(0, sub - paid);
  let del = null;
  if (shipMode === "p") del = 0;
  else if (cfg.fee !== null && cfg.fee !== undefined) del = (cfg.freeOver !== null && cfg.freeOver !== undefined && paid >= cfg.freeOver) ? 0 : cfg.fee;
  let cp = 0, couponState = null;
  if (coupon !== undefined) {
    const c = couponValue(coupon, paid);
    couponState = c;
    if (c.ok) { cp = c.disc; if (c.freeShip && shipMode === "d") del = 0; }
  }
  const minOk = !(cfg.minOrder > 0) || paid >= cfg.minOrder;
  return { sub, disc, paid, del, cp, grand: paid - cp + (del || 0), minOk, couponState };
}
