// Products, store settings and coupons: wire format <-> database rows.
import { bad, toAgorot, shekels, str, sha256Hex, ApiError } from "./util.js";

const PRODUCT_COLS = "id,name,category,unit,price,old_price,on_sale,week_deal,top,is_new,oos,bundle_qty,bundle_price,stock,emoji,img,imgs,brand,descr,sort,active,version";

export async function loadProducts(db, storeId, { includeInactive = false } = {}) {
  const r = await db.prepare(`SELECT ${PRODUCT_COLS} FROM products WHERE store_id=?${includeInactive ? "" : " AND active=1"} ORDER BY sort, id`).bind(storeId).all();
  return r.results;
}
export async function loadProductsByIds(db, storeId, ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 90) { // stay under 100 bound parameters
    const chunk = ids.slice(i, i + 90);
    const r = await db.prepare(`SELECT ${PRODUCT_COLS} FROM products WHERE store_id=? AND id IN (${chunk.map(() => "?").join(",")})`).bind(storeId, ...chunk).all();
    r.results.forEach(p => out.set(p.id, p));
  }
  return out;
}

// database row -> the product object the shop page already understands
export function toWire(p, { admin = false } = {}) {
  const o = { id: p.id, c: p.category, n: p.name, u: p.unit, p: shekels(p.price), e: p.emoji || "🛒" };
  if (p.img) o.img = p.img;
  if (p.imgs) { try { const a = JSON.parse(p.imgs); if (Array.isArray(a) && a.length) o.imgs = a; } catch {} }
  if (p.on_sale) o.s = true;
  if (p.on_sale && p.old_price) o.op = shekels(p.old_price);
  if (p.week_deal) o.wk = true;
  if (p.top) o.top = true;
  if (p.is_new) o.nw = true;
  if (admin ? p.oos : (p.oos || (p.stock !== null && p.stock <= 0))) o.oos = true;
  if (p.bundle_qty > 1 && p.bundle_price > 0) { o.bq = p.bundle_qty; o.bp = shekels(p.bundle_price); }
  if (p.brand) o.br = p.brand;
  if (p.descr) o.d = p.descr;
  if (admin) { o.v = p.version; if (p.stock !== null) o.stock = p.stock; if (!p.active) o.inactive = true; }
  return o;
}

const ALLOWED_IMG = { "image/jpeg": [0xff, 0xd8, 0xff], "image/png": [0x89, 0x50, 0x4e, 0x47], "image/webp": [0x52, 0x49, 0x46, 0x46] };
export const MAX_IMG_BYTES = 700_000;
// data:image/...;base64 -> stored image row; returns the URL to keep on the product
export async function storeImage(db, store, dataUrl) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) throw bad("invalid_image", "صيغة الصورة مش مدعومة (JPEG أو PNG أو WebP بس)");
  const bin = atob(m[2]); if (bin.length > MAX_IMG_BYTES) throw bad("image_too_large", "الصورة كبيرة (الحد 700KB)");
  const bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const magic = ALLOWED_IMG[m[1]]; if (!magic.every((b, i) => bytes[i] === b)) throw bad("invalid_image", "محتوى الملف مش صورة حقيقية");
  const sha = (await sha256Hex(bytes)).slice(0, 32);
  await db.prepare("INSERT OR IGNORE INTO images(store_id,sha,mime,data) VALUES(?,?,?,?)").bind(store.id, sha, m[1], bytes).run();
  return `/api/s/${store.slug}/img/${sha}`;
}
const okImgRef = s => typeof s === "string" && s.length <= 300 && (/^img\/[a-z0-9]+\.(jpg|jpeg|png|webp)$/i.test(s) || /^\/api\/s\/[a-z0-9-]+\/img\/[a-f0-9]{32}$/.test(s));

// shop-page product object (shekels) -> validated row values (agorot)
export async function fromWire(o, db, store, idx) {
  if (!o || typeof o !== "object") throw bad("invalid_product", "منتج غير صالح", { index: idx });
  const id = typeof o.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(o.id) ? o.id : null;
  if (!id) throw bad("invalid_product", "رقم المنتج غير صالح", { index: idx });
  const f = (v, name, max) => { const x = str(v, name, 1, max); if (/[<>]/.test(x)) throw bad("invalid_chars", `الحقل ${name} فيه رموز مش مسموحة (< >)`, { id: o.id }); return x; };
  const row = {
    id, name: f(o.n, "الاسم", 200), category: f(o.c || "عام", "القسم", 60), unit: f(o.u || "وحدة", "الوحدة", 30),
    price: toAgorot(o.p ?? 0, "السعر", { max: 10_000_000 }),
    old_price: o.s && o.op ? toAgorot(o.op, "السعر قبل الخصم", { max: 10_000_000 }) : null,
    on_sale: o.s ? 1 : 0, week_deal: o.wk ? 1 : 0, top: o.top ? 1 : 0, is_new: o.nw ? 1 : 0, oos: o.oos && !(o.stock > 0) ? 1 : 0,
    bundle_qty: null, bundle_price: null,
    stock: null, emoji: typeof o.e === "string" ? o.e.slice(0, 8) : "🛒",
    img: null, imgs: null,
    brand: o.br ? str(o.br, "الماركة", 0, 60) : null, descr: o.d ? str(o.d, "الوصف", 0, 500) : null,
  };
  if (o.bq > 1 && o.bp > 0) {
    if (!Number.isInteger(o.bq) || o.bq > 50) throw bad("invalid_bundle", "عرض الكمية غير صالح", { id });
    row.bundle_qty = o.bq; row.bundle_price = toAgorot(o.bp, "سعر عرض الكمية", { min: 1 });
  }
  if (o.stock !== undefined && o.stock !== null && o.stock !== "") {
    const s = Number(o.stock); if (!Number.isFinite(s) || s < 0 || s > 1e6) throw bad("invalid_stock", "المخزون لازم يكون رقم موجب", { id });
    row.stock = Math.round(s * 1000) / 1000;
  }
  if (o.img) row.img = o.img.startsWith("data:") ? await storeImage(db, store, o.img) : (okImgRef(o.img) ? o.img : (() => { throw bad("invalid_image", "رابط صورة غير مسموح", { id }); })());
  if (Array.isArray(o.imgs) && o.imgs.length) {
    const list = [];
    for (const u of o.imgs.slice(0, 6)) list.push(u.startsWith("data:") ? await storeImage(db, store, u) : (okImgRef(u) ? u : null));
    row.imgs = JSON.stringify(list.filter(Boolean));
  }
  return row;
}

// ---- store settings ----
export const DEFAULT_CFG = {};
export function cfgForPricing(cfg) {
  const a = v => (v === null || v === undefined || v === "" || !Number.isFinite(+v)) ? null : Math.round(+v * 100);
  return { fee: a(cfg.fee), freeOver: a(cfg.freeOver), minOrder: a(cfg.minOrder) };
}
export function validateCfg(c) {
  if (!c || typeof c !== "object") throw bad("invalid_config", "إعدادات غير صالحة");
  const out = {};
  const num = (k, label) => { if (c[k] === null || c[k] === undefined || c[k] === "") return; out[k] = toAgorot(c[k], label, { max: 10_000_000 }) / 100; };
  num("fee", "سعر التوصيل"); num("freeOver", "التوصيل المجاني"); num("minOrder", "الحد الأدنى");
  for (const [k, max] of [["eta", 100], ["pickEta", 100], ["areas", 300], ["hours", 200], ["loc", 200]]) if (c[k]) out[k] = str(c[k], k, 1, max);
  if (c.maps) { const u = str(c.maps, "رابط الخريطة", 8, 400); if (!/^https:\/\//.test(u)) throw bad("invalid_field", "رابط الخريطة لازم يبلش بـ https://", { field: "maps" }); out.maps = u; }
  if (c.card === false) out.card = false;
  if (c.slots !== undefined) {
    if (!Array.isArray(c.slots) || c.slots.length > 12 || !c.slots.every(s => Array.isArray(s) && s.length === 2 && Number.isInteger(s[0]) && Number.isInteger(s[1]) && s[0] >= 0 && s[1] <= 24 && s[0] < s[1])) throw bad("invalid_field", "مواعيد التوصيل غير صالحة", { field: "slots" });
    out.slots = c.slots;
  }
  if (c.paused === true) out.paused = true;
  if (c.showUnpriced === true) out.showUnpriced = true;
  return out;
}
export function validateCoupons(map) {
  if (map === undefined) return null;
  if (!map || typeof map !== "object" || Array.isArray(map)) throw bad("invalid_coupons", "كوبونات غير صالحة");
  const rows = [];
  for (const [rawCode, v] of Object.entries(map)) {
    const code = String(rawCode).trim().toUpperCase();
    if (!/^[A-Z0-9]{2,30}$/.test(code)) throw bad("invalid_coupon", `كود الكوبون ${code} غير صالح`);
    let kind, value = 0;
    if (v.ship) kind = "ship";
    else if (v.pct !== undefined) { kind = "pct"; value = Number(v.pct); if (!Number.isInteger(value) || value < 1 || value > 100) throw bad("invalid_coupon", `نسبة الكوبون ${code} غير صالحة`); }
    else { kind = "amt"; value = toAgorot(v.amt, `قيمة الكوبون ${code}`, { min: 1 }); }
    rows.push({ code, kind, value, min_total: v.min ? toAgorot(v.min, "الحد الأدنى للكوبون") : null, max_disc: v.max ? toAgorot(v.max, "الحد الأعلى للخصم") : null, public: v.show ? 1 : 0, descr: v.desc ? String(v.desc).slice(0, 120) : null });
  }
  if (rows.length > 100) throw bad("invalid_coupons", "كوبونات كثير");
  return rows;
}
export function couponsToWire(rows, { onlyPublic }) {
  const o = {};
  for (const c of rows) {
    if (onlyPublic && !c.public) continue;
    const w = c.kind === "pct" ? { pct: c.value } : c.kind === "amt" ? { amt: shekels(c.value) } : { ship: true };
    if (c.min_total) w.min = shekels(c.min_total); if (c.max_disc) w.max = shekels(c.max_disc);
    if (c.public) w.show = true; if (c.descr) w.desc = c.descr;
    o[c.code] = w;
  }
  return o;
}
export async function loadConfig(db, storeId) {
  const r = await db.prepare("SELECT cfg, catalog_version FROM store_config WHERE store_id=?").bind(storeId).first();
  if (!r) throw new ApiError(500, "store_not_initialised", "الدكانة مش مهيأة");
  return { cfg: JSON.parse(r.cfg || "{}"), catalogVersion: r.catalog_version };
}
