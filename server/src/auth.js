// Verifies Firebase Authentication ID tokens on the server (RS256, Google public keys).
// The browser keeps signing in with Firebase Auth; every admin API call sends the ID token
// and the server decides what that user may do from store_members, never from the browser.
import { ApiError } from "./util.js";

const GOOGLE_JWKS = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
let cache = { url: "", keys: null, exp: 0 };

function b64urlToBytes(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "=";
  const bin = atob(s); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const b64urlJson = s => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

async function getKeys(env) {
  const url = env.AUTH_JWKS_URL || GOOGLE_JWKS;
  if (cache.url === url && cache.keys && cache.exp > Date.now()) return cache.keys;
  const r = await fetch(url);
  if (!r.ok) throw new ApiError(503, "auth_keys_unavailable", "ما قدرنا نتحقق من الدخول هلأ");
  const j = await r.json();
  const m = /max-age=(\d+)/.exec(r.headers.get("cache-control") || "");
  cache = { url, keys: j.keys || [], exp: Date.now() + Math.min(+(m?.[1] || 3600), 21600) * 1000 };
  return cache.keys;
}

export async function verifyIdToken(token, env) {
  const project = env.FIREBASE_PROJECT_ID;
  if (!project) throw new ApiError(500, "auth_not_configured", "FIREBASE_PROJECT_ID ناقص");
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new ApiError(401, "bad_token", "جلسة الدخول غير صالحة");
  let header, payload;
  try { header = b64urlJson(parts[0]); payload = b64urlJson(parts[1]); } catch { throw new ApiError(401, "bad_token", "جلسة الدخول غير صالحة"); }
  if (header.alg !== "RS256" || !header.kid) throw new ApiError(401, "bad_token", "جلسة الدخول غير صالحة");
  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== project || payload.iss !== `https://securetoken.google.com/${project}`) throw new ApiError(401, "bad_token", "جلسة دخول لمشروع ثاني");
  if (!(payload.exp > now) || !(payload.iat <= now + 300) || !(payload.auth_time <= now + 300) || !payload.sub) throw new ApiError(401, "token_expired", "انتهت جلسة الدخول، ادخل كمان مرة");
  const jwk = (await getKeys(env)).find(k => k.kid === header.kid);
  if (!jwk) { cache.exp = 0; throw new ApiError(401, "bad_token", "جلسة الدخول غير صالحة"); }
  const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlToBytes(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
  if (!ok) throw new ApiError(401, "bad_token", "جلسة الدخول غير صالحة");
  return { uid: payload.sub, email: String(payload.email || "").toLowerCase(), emailVerified: payload.email_verified === true };
}

export async function requireUser(request, env) {
  const h = request.headers.get("authorization") || "";
  const m = /^Bearer (.+)$/.exec(h);
  if (!m) throw new ApiError(401, "login_required", "لازم تسجّل دخول");
  const u = await verifyIdToken(m[1], env);
  if (!u.email || !u.emailVerified) throw new ApiError(403, "email_not_verified", "البريد الإلكتروني مش موثّق");
  return u;
}

const RANK = { staff: 1, manager: 2, owner: 3 };
// Looks the user up in store_members for THIS store. Platform admins (env) may act on any store.
export async function requireRole(request, env, store, minRole) {
  const u = await requireUser(request, env);
  const admins = String(env.PLATFORM_ADMINS || "").toLowerCase().split(",").map(s => s.trim()).filter(Boolean);
  if (admins.includes(u.email)) return { ...u, role: "owner", platform: true };
  const row = await env.CORE.prepare("SELECT role FROM store_members WHERE store_id=? AND email=?").bind(store.id, u.email).first();
  if (!row) throw new ApiError(403, "forbidden", "ما عندك صلاحية على هالدكانة");
  if (RANK[row.role] < RANK[minRole]) throw new ApiError(403, "forbidden_role", "صلاحيتك ما بتسمح بهالعملية");
  return { ...u, role: row.role, platform: false };
}
export async function requirePlatformAdmin(request, env) {
  const u = await requireUser(request, env);
  const admins = String(env.PLATFORM_ADMINS || "").toLowerCase().split(",").map(s => s.trim()).filter(Boolean);
  if (!admins.includes(u.email)) throw new ApiError(403, "forbidden", "هاي العملية لمالك النظام بس");
  return u;
}
