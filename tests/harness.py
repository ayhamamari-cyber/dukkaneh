# Test harness: serves the app with a mock Firebase (window.__FBMOCK) so nothing touches the real database.
from playwright.sync_api import sync_playwright
import json, sys

BASE = "http://localhost:8080/"

MOCK = r"""
(() => {
  const st = { orders: {}, createCalls: 0, failCreate: 0, slowCreate: 0, catalog: null, cfg: null, allCb: null, authCb: null };
  window.__mock = st;
  window.__FBMOCK = {
    live: false,
    onAuth(cb) { st.authCb = cb; cb(null); },
    watchOrder(id, cb) { st.watch = st.watch || {}; st.watch[id] = cb; return () => {}; },
    watchAllOrders(cb, err) { st.allCb = cb; cb(Object.values(st.orders)); return () => {}; },
    async createOrder(o) {
      st.createCalls++;
      if (st.slowCreate) await new Promise(r => setTimeout(r, st.slowCreate));
      if (st.failCreate > 0) { st.failCreate--; throw Object.assign(new Error("unavailable"), { code: "unavailable" }); }
      if (st.orders[o.id]) throw Object.assign(new Error("Missing or insufficient permissions."), { code: "permission-denied" });
      st.orders[o.id] = JSON.parse(JSON.stringify(o));
    },
    async getOrder(id) { return st.orders[id] || null; },
    async requestCancel(id) { if (st.orders[id]) st.orders[id].cancelReq = true; },
    async setStatus(id, v) { Object.assign(st.orders[id], v); st.allCb && st.allCb(Object.values(st.orders)); },
    async saveCatalog(list) { st.catalog = list; return list; },
    async saveConfig(c) { st.cfg = c; },
    async signInGoogle() {},
    signOut() {},
  };
})();
"""

def open_app(p, mobile=True, init_extra="", offline_cfg=None):
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 390, "height": 844} if mobile else {"width": 1280, "height": 900},
                        device_scale_factor=2 if mobile else 1, locale="ar")
    ctx.add_init_script(MOCK + init_extra)
    page = ctx.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    page.goto(BASE)
    page.wait_for_function("typeof drawGrid==='function' && !document.getElementById('splash')", timeout=15000)
    return b, ctx, page, errs

def login_owner(page):
    page.evaluate("window.__mock.authCb({email: SHOP_EMAIL, emailVerified: true})")
    page.wait_for_timeout(200)
