// Test environment: a local JWKS server + RS256 token signer standing in for Firebase Auth,
// and a local Cloudflare Pages dev server (workerd + local D1) with fresh databases.
import { generateKeyPairSync, createSign, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";

export const PROJECT = "dukkaneh-local";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 }); // an attacker's key
const KID = "test-key-1";
const jwk = { ...publicKey.export({ format: "jwk" }), kid: KID, alg: "RS256", use: "sig" };
const b64u = o => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");

export function token(email, { verified = true, aud = PROJECT, expIn = 3600, key = privateKey, kid = KID } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", kid, typ: "JWT" });
  const p = b64u({ iss: `https://securetoken.google.com/${aud}`, aud, sub: "uid-" + email, email, email_verified: verified, iat: now - 10, auth_time: now - 10, exp: now + expIn });
  const s = createSign("RSA-SHA256").update(h + "." + p).sign(key).toString("base64url");
  return `${h}.${p}.${s}`;
}
export const forgedToken = email => token(email, { key: other.privateKey });

let jwksSrv, dev;
export async function start({ port = 8790, jwksPort = 9911, extraVars = {} } = {}) {
  jwksSrv = createServer((req, res) => { res.writeHead(200, { "content-type": "application/json", "cache-control": "max-age=3600" }); res.end(JSON.stringify({ keys: [jwk] })); });
  await new Promise(r => jwksSrv.listen(jwksPort, "127.0.0.1", r));
  const persist = mkdtempSync("/tmp/dk-d1-");
  const vars = { AUTO_MIGRATE: "1", FIREBASE_PROJECT_ID: PROJECT, AUTH_JWKS_URL: `http://127.0.0.1:${jwksPort}/jwks`, PLATFORM_ADMINS: "platform@test.local", ENV_NAME: "local-test", ...extraVars };
  const args = ["pages", "dev", "public", "--port", String(port), "--persist-to", persist, "--d1", "CORE=core-local", "--d1", "SHARD_0=shard0-local", "--d1", "SHARD_1=shard1-local", ...Object.entries(vars).flatMap(([k, v]) => ["--binding", `${k}=${v}`])];
  dev = spawn(new URL("../node_modules/.bin/wrangler", import.meta.url).pathname, args, { cwd: new URL("../..", import.meta.url).pathname, env: { ...process.env, WRANGLER_SEND_METRICS: "false", NO_PROXY: "127.0.0.1,localhost" }, stdio: ["ignore", "pipe", "pipe"] });
  let log = ""; dev.stdout.on("data", d => log += d); dev.stderr.on("data", d => log += d);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i++) { try { const r = await fetch(base + "/api/health"); if (r.ok) return { base, log: () => log, persist }; } catch {} await new Promise(r => setTimeout(r, 500)); }
  throw new Error("dev server did not start:\n" + log.slice(-3000));
}
export async function stop() { if (dev) dev.kill("SIGTERM"); if (jwksSrv) jwksSrv.close(); await new Promise(r => setTimeout(r, 500)); }

export function client(base) {
  return async function api(method, path, { body, tok, ip, headers = {}, raw } = {}) {
    const h = { ...headers };
    if (body !== undefined && !raw) h["content-type"] = "application/json";
    if (tok) h.authorization = "Bearer " + tok;
    if (ip) h["cf-connecting-ip"] = ip;
    const r = await fetch(base + "/api" + path, { method, headers: h, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {}
    return { status: r.status, body: j, text, headers: r.headers };
  };
}
export const idem = () => randomUUID().replace(/-/g, "");
