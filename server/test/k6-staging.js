// k6 load test for the STAGING environment only. Never point it at dukkaneh.pages.dev.
// Install k6 (https://k6.io) on your computer, then:
//   k6 run -e BASE=https://dukkaneh-staging.pages.dev -e STORE=dukkaneh server/test/k6-staging.js
// Before the run, in the staging Pages project set RL_ORDERS_IP=100000 (all k6 users share your IP),
// and remove it afterwards. Stages climb 10 → 50 → 100 → 250 → 500 → 1000 virtual users; k6 stops early if a threshold fails.
import http from "k6/http";
import { check, sleep } from "k6";
import { Trend, Counter } from "k6/metrics";

const BASE = __ENV.BASE, STORE = __ENV.STORE || "dukkaneh";
if (!BASE || BASE.includes("//dukkaneh.pages.dev")) throw new Error("BASE must be the staging URL, never production");
const S = `${BASE}/api/s/${STORE}`;
const orderLatency = new Trend("order_latency", true);
const ordersCreated = new Counter("orders_created");
const ordersReplayMismatch = new Counter("orders_replay_mismatch");

export const options = {
  scenarios: {
    climb: { executor: "ramping-vus", startVUs: 0, stages: [
      { duration: "1m", target: 10 }, { duration: "2m", target: 50 }, { duration: "2m", target: 100 },
      { duration: "2m", target: 250 }, { duration: "2m", target: 500 }, { duration: "2m", target: 1000 }, { duration: "1m", target: 0 } ] },
  },
  thresholds: {
    "http_req_duration{kind:api}": [{ threshold: "p(95)<500", abortOnFail: true, delayAbortEval: "30s" }],
    "http_req_failed{kind:api}": [{ threshold: "rate<0.01", abortOnFail: true, delayAbortEval: "30s" }],
    orders_replay_mismatch: ["count==0"],
  },
};

let products = null;
export function setup() {
  const r = http.get(`${S}/catalog`);
  const items = r.json("items").filter(p => p.p > 0 && !p.oos && !p.stock).map(p => p.id);
  if (items.length < 5) throw new Error("staging store needs priced products (import test-data/staging-seed.json)");
  return { items };
}
const pick = (a, n) => Array.from({ length: n }, () => a[Math.floor(Math.random() * a.length)]).filter((v, i, x) => x.indexOf(v) === i);
const tag = { tags: { kind: "api" } }, json = { headers: { "content-type": "application/json" }, tags: { kind: "api" } };

export default function (data) {
  check(http.get(`${S}/catalog`, tag), { "catalog 200/304": r => r.status === 200 || r.status === 304 });
  sleep(1 + Math.random() * 2);
  const items = pick(data.items, 3).map(id => ({ id, q: 1 + Math.floor(Math.random() * 3) }));
  for (let i = 0; i < 2; i++) { check(http.post(`${S}/quote`, JSON.stringify({ items, ship: { mode: "p" } }), json), { "quote 200": r => r.status === 200 }); sleep(1); }
  if (Math.random() < 0.3) { // about 30% of visitors order
    const idem = `k6${__VU}x${__ITER}x${Date.now()}`.padEnd(20, "0");
    const body = JSON.stringify({ idem, name: "k6 حمل", phone: "05" + String(10000000 + ((__VU * 1000 + __ITER) % 89999999)), ship: { mode: "p" }, items });
    const t = Date.now(); const r = http.post(`${S}/orders`, body, json); orderLatency.add(Date.now() - t);
    if (r.status === 201) {
      ordersCreated.add(1);
      const again = http.post(`${S}/orders`, body, json); // retry must return the same order
      if (again.status !== 200 || again.json("order.id") !== r.json("order.id")) ordersReplayMismatch.add(1);
      for (let i = 0; i < 2; i++) { sleep(3); http.get(`${S}/orders/${r.json("order.id")}`, tag); }
    }
  }
  sleep(2);
}
// After the run: compare k6's orders_created with /api/s/<store>/admin/counts (orders) in the
// staging admin panel. They must be equal: equal = nothing lost, nothing duplicated.
