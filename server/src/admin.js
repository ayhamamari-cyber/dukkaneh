// Store administration: catalog save (optimistic lock), settings, stock, export/import, audit.
import { ApiError, bad, str, shekels, sha256Hex, normPhone } from "./util.js";
import { fromWire, toWire, loadProducts, validateCfg, validateCoupons, couponsToWire, loadConfig, storeImage } from "./catalog.js";

const audit = (db, sid, actor, action, entity, detail) =>
  db.prepare("INSERT INTO audit_log(store_id,at,actor,action,entity,detail) VALUES(?,?,?,?,?,?)").bind(sid, Date.now(), actor, action, entity, detail ? JSON.stringify(detail).slice(0, 2000) : null);

const SAME = ["name", "category", "unit", "price", "old_price", "on_sale", "week_deal", "top", "is_new", "oos", "bundle_qty", "bundle_price", "stock", "emoji", "img", "imgs", "brand", "descr"];

// Full-catalog save as the admin panel does today. base_version must match the store's
// catalog_version, so two people saving at once can't silently overwrite each other.
export async function saveCatalog(db, store, body, user) {
  if (!body || !Array.isArray(body.items)) throw bad("bad_body", "قائمة المنتجات ناقصة");
  if (body.items.length > 5000) throw bad("too_many", "منتجات كثير");
  const { catalogVersion } = await loadConfig(db, store.id);
  if (body.baseVersion !== catalogVersion) throw new ApiError(409, "catalog_conflict", "حدا ثاني حفظ تعديلات على المنتجات. حدّث الصفحة وجرّب كمان مرة.", { current: catalogVersion });
  const rows = []; const ids = new Set();
  for (let i = 0; i < body.items.length; i++) {
    const r = await fromWire(body.items[i], db, store, i);
    if (ids.has(r.id)) throw bad("duplicate_id", "رقم منتج مكرر", { id: r.id });
    ids.add(r.id); r.sort = i; rows.push(r);
  }
  const existing = new Map((await loadProducts(db, store.id, { includeInactive: true })).map(p => [p.id, p]));
  const sid = store.id, now = Date.now(), actor = user.email;
  const stmts = [
    db.prepare("INSERT INTO guard(ok) VALUES ((SELECT 1 FROM store_config WHERE store_id=? AND catalog_version=?))").bind(sid, catalogVersion),
    db.prepare("UPDATE store_config SET catalog_version=catalog_version+1, updated_at=? WHERE store_id=?").bind(now, sid),
  ];
  let changed = 0, added = 0, removed = 0;
  for (const r of rows) {
    const old = existing.get(r.id);
    if (old && old.active && SAME.every(k => (old[k] ?? null) === (r[k] ?? null)) && old.sort === r.sort) continue;
    if (old) {
      changed++;
      stmts.push(db.prepare(`UPDATE products SET name=?,category=?,unit=?,price=?,old_price=?,on_sale=?,week_deal=?,top=?,is_new=?,oos=?,bundle_qty=?,bundle_price=?,stock=?,emoji=?,img=?,imgs=?,brand=?,descr=?,sort=?,active=1,version=version+1,updated_at=? WHERE store_id=? AND id=?`)
        .bind(r.name, r.category, r.unit, r.price, r.old_price, r.on_sale, r.week_deal, r.top, r.is_new, r.oos, r.bundle_qty, r.bundle_price, r.stock, r.emoji, r.img, r.imgs, r.brand, r.descr, r.sort, now, sid, r.id));
      if (old.price !== r.price || old.stock !== r.stock) stmts.push(audit(db, sid, actor, "product.update", r.id, { price: [shekels(old.price), shekels(r.price)], stock: [old.stock, r.stock] }));
    } else {
      added++;
      stmts.push(db.prepare(`INSERT INTO products(store_id,id,name,category,unit,price,old_price,on_sale,week_deal,top,is_new,oos,bundle_qty,bundle_price,stock,emoji,img,imgs,brand,descr,sort,active,version,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,1,?)`)
        .bind(sid, r.id, r.name, r.category, r.unit, r.price, r.old_price, r.on_sale, r.week_deal, r.top, r.is_new, r.oos, r.bundle_qty, r.bundle_price, r.stock, r.emoji, r.img, r.imgs, r.brand, r.descr, r.sort, now));
      stmts.push(audit(db, sid, actor, "product.create", r.id, { name: r.name, price: shekels(r.price) }));
    }
  }
  for (const [id, old] of existing) if (old.active && !ids.has(id)) { // soft delete: old orders still point at it
    removed++;
    stmts.push(db.prepare("UPDATE products SET active=0, version=version+1, updated_at=? WHERE store_id=? AND id=?").bind(now, sid, id));
    stmts.push(audit(db, sid, actor, "product.delete", id, { name: old.name }));
  }
  stmts.push(db.prepare("DELETE FROM guard"));
  try { await db.batch(stmts); }
  catch (e) { if (/not null/i.test(String(e.message))) throw new ApiError(409, "catalog_conflict", "حدا ثاني حفظ تعديلات على المنتجات. حدّث الصفحة."); throw e; }
  return { catalogVersion: catalogVersion + 1, changed, added, removed };
}

export async function saveConfig(db, store, body, user) {
  const cfg = validateCfg(body.cfg || {});
  const coupons = validateCoupons(body.cfg ? body.cfg.coupons : undefined);
  const sid = store.id, now = Date.now();
  const stmts = [db.prepare("UPDATE store_config SET cfg=?, updated_at=? WHERE store_id=?").bind(JSON.stringify(cfg), now, sid)];
  if (coupons) {
    stmts.push(db.prepare("DELETE FROM coupons WHERE store_id=?").bind(sid));
    for (const c of coupons) stmts.push(db.prepare("INSERT INTO coupons(store_id,code,kind,value,min_total,max_disc,public,descr,active) VALUES(?,?,?,?,?,?,?,?,1)").bind(sid, c.code, c.kind, c.value, c.min_total, c.max_disc, c.public, c.descr));
  }
  stmts.push(audit(db, sid, user.email, "config.update", null, { cfg, coupons: coupons ? coupons.map(c => c.code) : undefined }));
  await db.batch(stmts);
  return { cfg };
}

// Atomic stock change: two staff adding/subtracting at once both count; never below zero.
export async function adjustStock(db, store, productId, body, user) {
  const delta = Number(body && body.delta);
  if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 1e5) throw bad("invalid_delta", "كمية التعديل غير صالحة");
  try {
    await db.batch([
      db.prepare("INSERT INTO guard(ok) VALUES ((SELECT 1 FROM products WHERE store_id=? AND id=? AND stock IS NOT NULL))").bind(store.id, productId),
      db.prepare("UPDATE products SET stock = stock + ?, updated_at=? WHERE store_id=? AND id=?").bind(delta, Date.now(), store.id, productId),
      audit(db, store.id, user.email, "stock.adjust", productId, { delta }),
      db.prepare("UPDATE store_config SET stock_version=stock_version+1 WHERE store_id=?").bind(store.id),
      db.prepare("DELETE FROM guard"),
    ]);
  } catch (e) {
    const m = String(e.message);
    if (/check constraint/i.test(m)) throw new ApiError(409, "negative_stock", "المخزون ما بنزل تحت الصفر");
    if (/not null/i.test(m)) throw new ApiError(404, "stock_not_tracked", "المنتج مش موجود أو مخزونه مش متتبَّع");
    throw e;
  }
  return db.prepare("SELECT id, stock FROM products WHERE store_id=? AND id=?").bind(store.id, productId).first();
}

// ---------- export / import ----------
async function digest(section) { return sha256Hex(JSON.stringify(section)); }
const b64 = bytes => { let s = ""; const a = new Uint8Array(bytes); for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000)); return btoa(s); };

export async function exportStore(db, store) {
  const sid = store.id;
  // rows are exported without store_id so the file can be restored into any store/shard
  const all = async (sql) => (await db.prepare(sql).bind(sid).all()).results.map(({ store_id, ...r }) => r);
  const data = {
    products: await all("SELECT * FROM products WHERE store_id=? ORDER BY id"),
    config: await all("SELECT * FROM store_config WHERE store_id=?"),
    coupons: await all("SELECT * FROM coupons WHERE store_id=? ORDER BY code"),
    counters: await all("SELECT * FROM order_counters WHERE store_id=?"),
    orders: await all("SELECT * FROM orders WHERE store_id=? ORDER BY created_at, id"),
    order_items: await all("SELECT * FROM order_items WHERE store_id=? ORDER BY order_id, line"),
    order_events: await all("SELECT * FROM order_events WHERE store_id=? ORDER BY order_id, at, rowid"),
    images: (await all("SELECT sha, mime, data FROM images WHERE store_id=? ORDER BY sha")).map(r => ({ sha: r.sha, mime: r.mime, data: b64(r.data) })),
    audit_log: await all("SELECT * FROM audit_log WHERE store_id=? ORDER BY at, rowid"),
  };
  const counts = {}, sha256 = {};
  for (const [k, v] of Object.entries(data)) { counts[k] = v.length; sha256[k] = await digest(v); }
  return { format: "dukkaneh-d1-export", version: 1, store: { id: store.id, slug: store.slug, name: store.name }, exportedAt: Date.now(), counts, sha256, data };
}

const TABLE_COLS = {
  products: ["id", "name", "category", "unit", "price", "old_price", "on_sale", "week_deal", "top", "is_new", "oos", "bundle_qty", "bundle_price", "stock", "emoji", "img", "imgs", "brand", "descr", "sort", "active", "version", "updated_at"],
  coupons: ["code", "kind", "value", "min_total", "max_disc", "public", "descr", "active", "expires_at"],
  orders: ["id", "no", "idem_key", "source", "status", "ship_mode", "slot", "eta", "pay", "name", "phone", "addr", "notes", "extras", "subtotal", "discount", "coupon_code", "coupon_disc", "delivery", "total", "cancel_req", "note", "created_at", "updated_at", "version", "legacy_no"],
  order_items: ["order_id", "line", "product_id", "name", "unit", "kind", "qty", "amount", "unit_price", "line_total", "regular", "sub_pref", "stock_taken"],
  order_events: ["order_id", "at", "from_st", "to_st", "actor", "note", "eta"],
  audit_log: ["at", "actor", "action", "entity", "detail"],
};

// Restores a dukkaneh-d1-export into a store (empty, or a different shard when re-sharding).
export async function importD1Export(db, store, exp) {
  if (!exp || exp.format !== "dukkaneh-d1-export") throw bad("bad_format", "ملف مش نسخة دكانتنا");
  for (const [k, v] of Object.entries(exp.data)) if ((await digest(v)) !== exp.sha256[k]) throw bad("checksum_mismatch", `الملف تالف بقسم ${k}`);
  const has = await db.prepare("SELECT (SELECT COUNT(*) FROM products WHERE store_id=?) + (SELECT COUNT(*) FROM orders WHERE store_id=?) AS n").bind(store.id, store.id).first();
  if (has.n > 0) throw new ApiError(409, "store_not_empty", "الاسترجاع الكامل بيحتاج دكانة فاضية");
  const sid = store.id; const stmts = [];
  const ins = (table, cols, row) => db.prepare(`INSERT INTO ${table}(store_id,${cols.join(",")}) VALUES(?,${cols.map(() => "?").join(",")})`).bind(sid, ...cols.map(c => row[c] ?? null));
  for (const t of ["products", "coupons", "orders", "order_items", "order_events", "audit_log"]) for (const r of exp.data[t]) stmts.push(ins(t, TABLE_COLS[t], r));
  for (const c of exp.data.config) stmts.push(db.prepare("INSERT OR REPLACE INTO store_config(store_id,cfg,catalog_version,updated_at) VALUES(?,?,?,?)").bind(sid, c.cfg, c.catalog_version, c.updated_at));
  for (const c of exp.data.counters) stmts.push(db.prepare("INSERT OR REPLACE INTO order_counters(store_id,last_no) VALUES(?,?)").bind(sid, c.last_no));
  for (const im of exp.data.images) { const bin = atob(im.data); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); stmts.push(db.prepare("INSERT OR IGNORE INTO images(store_id,sha,mime,data) VALUES(?,?,?,?)").bind(sid, im.sha, im.mime, u)); }
  for (let i = 0; i < stmts.length; i += 500) await db.batch(stmts.slice(i, i + 500)); // large stores restore in chunks
  return { restored: Object.fromEntries(Object.entries(exp.data).map(([k, v]) => [k, v.length])) };
}

// ---------- migration from the current Firestore system ----------
const LEGACY_ST = { 0: "new", 1: "preparing", 2: "ready", 3: "out", 4: "out", 5: "completed", "-1": "cancelled" };
const ag = v => Number.isFinite(+v) ? Math.round(+v * 100) : 0;
// Imports a backup made by the admin panel's "full backup" button. Safe to run again:
// products are upserted by id, orders already imported (same Firestore id) are skipped.
export async function importFirestoreBackup(db, store, bk, user) {
  if (!bk || bk.format !== "dukkaneh-firestore-backup") throw bad("bad_format", "ملف مش نسخة Firestore من دكانتنا");
  for (const k of ["catalog", "config", "images", "orders"]) if (bk.sha256 && (await sha256Hex(JSON.stringify(bk[k]))) !== bk.sha256[k]) throw bad("checksum_mismatch", `ملف النسخة تالف بقسم ${k}`);
  const sid = store.id, now = Date.now(); const report = { products: 0, imagesResolved: 0, imagesMissing: [], orders: 0, ordersSkipped: 0, config: false };
  const imgs = bk.images || {};
  const items = (bk.catalog && bk.catalog.items) || [];
  const wire = [];
  for (const p of items) {
    const q = { ...p };
    const fix = u => { if (typeof u === "string" && u.startsWith("fs:")) { const d = imgs[u.slice(3)]; if (d) { report.imagesResolved++; return d; } report.imagesMissing.push(p.id); return null; } return u; };
    q.img = fix(q.img); if (Array.isArray(q.imgs)) q.imgs = q.imgs.map(fix).filter(Boolean);
    if (!q.img) delete q.img;
    wire.push(q);
  }
  if (wire.length) {
    const { catalogVersion } = await loadConfig(db, sid);
    const r = await saveCatalog(db, store, { baseVersion: catalogVersion, items: wire }, user);
    report.products = r.added + r.changed;
  }
  if (bk.config && bk.config.cfg) { await saveConfig(db, store, { cfg: bk.config.cfg }, user); report.config = true; }
  const nameToId = new Map((await loadProducts(db, sid, { includeInactive: true })).map(p => [p.name, p.id]));
  const orders = Array.isArray(bk.orders) ? bk.orders : [];
  const existing = new Set();
  for (let i = 0; i < orders.length; i += 90) {
    const chunk = orders.slice(i, i + 90).map(o => String(o.id || ""));
    (await db.prepare(`SELECT id FROM orders WHERE store_id=? AND id IN (${chunk.map(() => "?").join(",")})`).bind(sid, ...chunk).all()).results.forEach(r => existing.add(r.id));
  }
  const stmts = [];
  for (const o of orders) {
    const id = String(o.id || ""); if (!/^[A-Za-z0-9_-]{8,80}$/.test(id)) continue;
    if (existing.has(id)) { report.ordersSkipped++; continue; }
    const S = o.sums || {}; const st = LEGACY_ST[String(o.st ?? 0)] || "new"; const ts = +o.ts || now;
    const shipMode = String(o.ship || "").startsWith("استلام") ? "p" : "d";
    stmts.push(db.prepare("INSERT INTO order_counters(store_id,last_no) VALUES(?,1001) ON CONFLICT(store_id) DO UPDATE SET last_no=last_no+1").bind(sid));
    stmts.push(db.prepare(`INSERT INTO orders(store_id,id,no,idem_key,source,status,ship_mode,slot,eta,pay,name,phone,addr,notes,extras,subtotal,discount,coupon_code,coupon_disc,delivery,total,cancel_req,note,created_at,updated_at,legacy_no)
      VALUES(?,?,(SELECT last_no FROM order_counters WHERE store_id=?),?,'import',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
      sid, id, sid, "legacy:" + id, st, shipMode, String(o.ship || "").slice(0, 120), String(o.eta || "").slice(0, 100), String(o.pay || "").slice(0, 80),
      String(o.name || "").slice(0, 80), normPhone(o.phone).slice(0, 20), String(o.addr || "").slice(0, 300), String(o.notes || "").slice(0, 600), JSON.stringify({ mkt: !!o.mk }),
      ag(S.sub ?? o.total), ag(S.disc), o.coupon ? String(o.coupon).slice(0, 30) : null, ag(S.cp), S.del === null || S.del === undefined ? null : ag(S.del), ag(o.total), o.cancelReq ? 1 : 0, String(o.note || "").slice(0, 300), ts, +o.t || ts, String(o.no || "").slice(0, 40)));
    const lines = Array.isArray(o.lines) ? o.lines : Object.entries(o.items || {}).map(([n, q]) => ({ n, q }));
    lines.slice(0, 200).forEach((l, i) => {
      const isAmt = typeof l.q === "string" && l.q.startsWith("₪");
      stmts.push(db.prepare(`INSERT INTO order_items(store_id,order_id,line,product_id,name,unit,kind,qty,amount,unit_price,line_total,regular,stock_taken) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0)`).bind(
        sid, id, i, nameToId.get(l.n) || "legacy", String(l.n || "?").slice(0, 200), "", isAmt ? "amount" : "qty", isAmt ? 1 : Math.max(0.001, +l.q || 1), isAmt ? ag(l.q.slice(1)) : null, 0, ag(l.c), ag(l.c)));
    });
    stmts.push(db.prepare("INSERT INTO order_events(store_id,order_id,at,from_st,to_st,actor,note) VALUES(?,?,?,NULL,?,'import',?)").bind(sid, id, ts, st, "منقول من النظام القديم"));
    report.orders++;
  }
  for (let i = 0; i < stmts.length; i += 400) await db.batch(stmts.slice(i, i + 400));
  await db.prepare("INSERT INTO audit_log(store_id,at,actor,action,detail) VALUES(?,?,?,?,?)").bind(sid, now, user.email, "import.firestore", JSON.stringify({ ...report, imagesMissing: report.imagesMissing.length })).run();
  return report;
}

export async function storeCounts(db, store) {
  const one = async sql => (await db.prepare(sql).bind(store.id).first()).n;
  return {
    products: await one("SELECT COUNT(*) n FROM products WHERE store_id=? AND active=1"),
    orders: await one("SELECT COUNT(*) n FROM orders WHERE store_id=?"),
    order_items: await one("SELECT COUNT(*) n FROM order_items WHERE store_id=?"),
    images: await one("SELECT COUNT(*) n FROM images WHERE store_id=?"),
    coupons: await one("SELECT COUNT(*) n FROM coupons WHERE store_id=?"),
    ordersTotalAgorot: await one("SELECT COALESCE(SUM(total),0) n FROM orders WHERE store_id=?"),
  };
}
