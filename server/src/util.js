// Small helpers shared by the API handlers.
export class ApiError extends Error {
  constructor(status, code, message, details) { super(message || code); this.status = status; this.code = code; this.details = details; }
}
export const bad = (code, message, details) => new ApiError(400, code, message, details);

const SEC = { "x-content-type-options": "nosniff", "cache-control": "no-store", "referrer-policy": "no-referrer" };
export function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...SEC, ...extra } });
}
export function errorResponse(e) {
  if (e instanceof ApiError) return json({ error: e.code, message: e.message, details: e.details ?? null }, e.status);
  console.error("unhandled", e && (e.stack || e.message || e));
  return json({ error: "internal", message: "خطأ داخلي بالخادم" }, 500);
}

export async function readJson(request, maxBytes) {
  const ct = request.headers.get("content-type") || "";
  if (!ct.toLowerCase().startsWith("application/json")) throw new ApiError(415, "bad_content_type", "لازم يكون الطلب JSON");
  const len = +request.headers.get("content-length") || 0;
  if (len > maxBytes) throw new ApiError(413, "too_large", "الطلب كبير كتير");
  const text = await request.text();
  if (text.length > maxBytes) throw new ApiError(413, "too_large", "الطلب كبير كتير");
  try { return JSON.parse(text); } catch { throw bad("bad_json", "JSON غير صالح"); }
}

export function randomId(len = 16) {
  const a = new Uint8Array(len); crypto.getRandomValues(a);
  const abc = "abcdefghijklmnopqrstuvwxyz0123456789";
  return [...a].map(x => abc[x % 36]).join("");
}
export async function sha256Hex(bufOrString) {
  const data = typeof bufOrString === "string" ? new TextEncoder().encode(bufOrString) : bufOrString;
  const h = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, "0")).join("");
}

// ---- input validation ----
export const isStr = (v, min, max) => typeof v === "string" && v.trim().length >= min && v.length <= max;
export function str(v, field, min, max, { optional = false } = {}) {
  if (v === undefined || v === null || v === "") { if (optional) return null; throw bad("invalid_field", `الحقل ${field} مطلوب`, { field }); }
  if (typeof v !== "string") throw bad("invalid_field", `الحقل ${field} لازم يكون نص`, { field });
  const s = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  if (s.length < min || s.length > max) throw bad("invalid_field", `طول ${field} لازم يكون بين ${min} و${max}`, { field });
  return s;
}
export function normPhone(s) {
  let x = String(s || "").replace(/[^\d+]/g, "");
  if (x.startsWith("+972")) x = "0" + x.slice(4); else if (x.startsWith("972")) x = "0" + x.slice(3);
  return x;
}
export const phoneOk = s => /^0(5\d{8}|[2-489]\d{7}|7\d{8})$/.test(normPhone(s));
// shekels (number from a form) -> agorot integer, or throws
export function toAgorot(v, field, { min = 0, max = 10_000_000, optional = false } = {}) {
  if (v === undefined || v === null || v === "") { if (optional) return null; throw bad("invalid_field", `${field} مطلوب`, { field }); }
  const n = typeof v === "string" ? Number(v.replace(",", ".")) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) throw bad("invalid_field", `${field} لازم يكون رقم`, { field });
  const a = Math.round(n * 100);
  if (a < min || a > max) throw bad("invalid_field", `${field} خارج المجال المسموح`, { field });
  return a;
}
export const shekels = a => a === null || a === undefined ? null : Math.round(a) / 100;
