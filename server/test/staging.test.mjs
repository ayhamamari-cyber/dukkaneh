// Staging bootstrap: first store created from BOOTSTRAP_STORE, seed file (fake customers) imports cleanly.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { start, stop, client, token } from "./env.mjs";
let api;
before(async () => { const s = await start({ port: 8798, jwksPort: 9918, extraVars: { BOOTSTRAP_STORE: "dukkaneh|دكانتنا (تجريبي)|owner@staging.test" } }); api = client(s.base); });
after(stop);
test("bootstrap store exists and its owner can sign in", async () => {
  const me = await api("GET", "/s/dukkaneh/me", { tok: token("owner@staging.test") });
  assert.equal(me.status, 200, me.text); assert.equal(me.body.role, "owner");
  assert.equal((await api("GET", "/s/dukkaneh/me", { tok: token("someone@else.test") })).status, 403);
});
test("staging seed file imports (checksums made in Python match the server)", async () => {
  const seed = JSON.parse(readFileSync(new URL("../../test-data/staging-seed.json", import.meta.url), "utf8"));
  const r = await api("POST", "/s/dukkaneh/admin/import", { tok: token("owner@staging.test"), body: { kind: "firestore", data: seed } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.orders, 6);
  const c = (await api("GET", "/s/dukkaneh/admin/counts", { tok: token("owner@staging.test") })).body;
  assert.equal(c.products, seed.catalog.items.length); assert.equal(c.orders, 6);
  const pub = (await api("GET", "/s/dukkaneh/catalog")).body;
  assert.ok(pub.items.every(p => p.p > 0));
});
