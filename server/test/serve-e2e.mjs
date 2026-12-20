// Starts the local API with a seeded test store and writes connection details for the browser E2E tests.
import { writeFileSync, readFileSync } from "node:fs";
import { start, client, token } from "./env.mjs";
const s = await start({ port: 8795, jwksPort: 9915 });
const api = client(s.base);
const own = token("owner@test.local", { expIn: 6 * 3600 });
let r = await api("POST", "/platform/stores", { tok: token("platform@test.local"), body: { slug: "dukkaneh", name: "دكانتنا", ownerEmail: "owner@test.local" } });
if (r.status !== 201) throw new Error(r.text);
const items = JSON.parse(readFileSync(new URL("../../public/products.json", import.meta.url), "utf8"));
items.find(p => p.id === "p021").stock = 1;           // موز: last unit, for the stock race
items.find(p => p.id === "p022").stock = 50;
items.unshift({ id: "xss1", c: "مونة", n: 'x" onload="window.__xss=1', u: "كيس", p: 3, e: "🧪", img: "img/49caef4616.jpg", top: true });
r = await api("PUT", "/s/dukkaneh/admin/catalog", { tok: own, body: { baseVersion: 1, items } });
if (r.status !== 200) throw new Error(r.text);
r = await api("PUT", "/s/dukkaneh/admin/config", { tok: own, body: { cfg: { fee: 15, freeOver: 150, minOrder: 30, hours: "كل يوم 7–22", loc: "الشارع الرئيسي", areas: "القدس", coupons: { WELCOME10: { pct: 10, min: 50, show: true }, HIDDEN20: { amt: 20 }, SHIPFREE: { ship: true } } } } });
if (r.status !== 200) throw new Error(r.text);
writeFileSync("/tmp/e2e.json", JSON.stringify({ base: s.base, owner: own, stranger: token("stranger@test.local", { expIn: 6 * 3600 }) }));
console.log("E2E READY", s.base);
setInterval(() => {}, 1 << 30);
