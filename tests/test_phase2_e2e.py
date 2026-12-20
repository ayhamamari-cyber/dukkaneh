# Browser end-to-end tests of the shop page in API mode against the local Cloudflare runtime.
from playwright.sync_api import sync_playwright
import json, urllib.request, time

E = json.load(open("/tmp/e2e.json")); BASE = E["base"]; OWNER = E["owner"]
ST = "/api/s/dukkaneh"
results = []
def check(name, ok, detail=""):
    results.append((name, bool(ok), detail)); print(("PASS " if ok else "FAIL ") + name + (f"  [{detail}]" if detail else ""))

def api(method, path, body=None, tok=None):
    req = urllib.request.Request(BASE + path, method=method, data=None if body is None else json.dumps(body).encode(), headers={"content-type": "application/json", **({"authorization": "Bearer " + tok} if tok else {})})
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e: return e.code, json.loads(e.read() or b"null")

CONFIG_JS = 'window.DK_API={base:"/api",store:"dukkaneh"};window.FIREBASE_CONFIG={};'
AUTH = r"""window.__tok=null;window.__AUTHMOCK={token:async()=>window.__tok,onAuth(cb){window.__authCb=cb;cb(null)},signIn:async()=>{}};
window.__waWins=[];window.open=(u)=>{const w={href:u,closed:false,close(){this.closed=true},location:{}};Object.defineProperty(w.location,'href',{set(v){w.href=v},get(){return w.href}});window.__waWins.push(w);return w};"""

def open_page(p, ctx_kw={}):
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, locale="ar", accept_downloads=True, **ctx_kw)
    ctx.add_init_script(AUTH)
    ctx.route("**/config.js*", lambda r: r.fulfill(status=200, content_type="application/javascript", body=CONFIG_JS))
    ctx.route("**/fonts.googleapis.com/**", lambda r: r.abort())
    page = ctx.new_page(); errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    page.goto(BASE + "/")
    page.wait_for_function("typeof drawGrid==='function' && !document.getElementById('splash')", timeout=20000)
    return b, ctx, page, errs

def fill(page, items):
    page.evaluate("""(items)=>{for(const k in cart)delete cart[k];items.forEach(([id,q])=>{const i=PRODUCTS.findIndex(p=>p.id===id);cart[i]=q});upd();
      document.getElementById('open').click();$('name').value='زبون متصفح';$('phone').value='05'+String(Math.floor(1e7+Math.random()*8e7));$('addr').value='شارع التجربة 5';link();}""", items)

def orders_count():
    return len(api("GET", ST + "/admin/orders?limit=300", tok=OWNER)[1]["orders"])

with sync_playwright() as p:
    b, ctx, page, errs = open_page(p)
    S = "/home/claude/tests/"
    n_api = len([x for x in api("GET", ST + "/catalog")[1]["items"]])
    check("catalog comes from the API (only priced products)", page.evaluate("PRODUCTS.length") == n_api and page.evaluate("PRODUCTS.every(p=>p.p>0)"), f"{n_api} products")
    check("no Firestore SDK loaded in API mode", not page.evaluate("[...performance.getEntriesByType('resource')].some(r=>/firestore/.test(r.name))"))
    page.fill("#q", "onload"); page.wait_for_timeout(300)
    page.evaluate("openProduct(PRODUCTS.findIndex(p=>p.id==='xss1'))"); page.wait_for_timeout(500)
    shown = page.evaluate("document.querySelectorAll('#grid [data-pi]').length")
    check("product name with quotes/HTML is shown as text (grid + product page)", shown >= 1 and page.evaluate("!window.__xss") and not page.evaluate("!!document.querySelector('img[src=\"x\"]')"), f"{shown} rendered")
    page.evaluate("pgClose()"); page.fill("#q", ""); page.wait_for_timeout(200)

    # 1. normal order
    n0 = orders_count()
    fill(page, [["p001", 3]])
    page.click("#send"); page.wait_for_selector(".okbig", timeout=8000)
    o = page.evaluate("JSON.parse(localStorage.dk_orders)[0]")
    srv = api("GET", f"{ST}/orders/{o['id']}")[1]["order"]
    check("order saved by the server; page shows the server's number and total", o["no"] == srv["no"] and o["total"] == srv["total"] == 51 and orders_count() == n0 + 1, f"{o['no']} ₪{o['total']}")
    check("WhatsApp copy carries the server order number", any(srv["no"] in w for w in page.evaluate("__waWins.map(w=>decodeURIComponent(w.href))")))
    page.screenshot(path=S + "p2_confirm.png"); page.evaluate("pgClose()")

    # 2. price changed while in the cart
    fill(page, [["p002", 4]])
    st, cat = api("GET", ST + "/admin/catalog", tok=OWNER)
    items = [dict(x, p=11) if x["id"] == "p002" else x for x in cat["items"]]
    api("PUT", ST + "/admin/catalog", {"baseVersion": cat["catalogVersion"], "items": items}, OWNER)
    n1 = orders_count()
    page.click("#send"); page.wait_for_timeout(1500)
    err = page.evaluate("$('err').textContent")
    check("price change is caught: no order, clear message, cart repriced", orders_count() == n1 and "تغيّرت" in err and page.evaluate("PRODUCTS.find(p=>p.id==='p002').p") == 11, err[:60])
    page.click("#send"); page.wait_for_selector(".okbig", timeout=8000)
    o = page.evaluate("JSON.parse(localStorage.dk_orders)[0]")
    check("after confirming the new total the order goes through", o["total"] == 44 + 15 and orders_count() == n1 + 1, f"₪{o['total']}")
    page.evaluate("pgClose()")

    # 3. last unit bought by someone else first
    fill(page, [["p021", 1], ["p001", 3]])
    api("POST", ST + "/orders", {"idem": "x" * 20 + str(time.time_ns()), "name": "زبون ثاني", "phone": "0527777777", "addr": "عنوان", "ship": {"mode": "d"}, "items": [{"id": "p021", "q": 1}, {"id": "p001", "q": 3}]})
    n2 = orders_count()
    page.click("#send"); page.wait_for_timeout(1500)
    err = page.evaluate("$('err').textContent")
    check("sold-out item blocks the whole order and is named", orders_count() == n2 and "موز" in err, err[:80])
    check("cart refreshed: sold-out item removed", page.evaluate("!Object.keys(cart).some(i=>PRODUCTS[i].id==='p021')"))
    page.evaluate("document.getElementById('sheet').classList.remove('open')")

    # 4. hidden coupon checked by the server, free-shipping coupon
    fill(page, [["p001", 5]])
    page.fill("#coupIn", "HIDDEN20"); page.click("#coupBtn"); page.wait_for_timeout(800)
    check("hidden coupon validated through the server", "تفعّل" in page.evaluate("document.querySelector('.cpmsg')?.textContent||''") and page.evaluate("cartSums().cp") == 20)
    page.click("#send"); page.wait_for_selector(".okbig", timeout=8000)
    check("order with the coupon matches the server total", page.evaluate("JSON.parse(localStorage.dk_orders)[0].total") == 60 - 20 + 15)
    page.evaluate("pgClose()")
    fill(page, [["p001", 3]]); page.fill("#coupIn", "SHIPFREE"); page.click("#coupBtn"); page.wait_for_timeout(800)
    page.click("#send"); page.wait_for_selector(".okbig", timeout=8000)
    check("free-delivery coupon", page.evaluate("JSON.parse(localStorage.dk_orders)[0].total") == 36)
    page.evaluate("pgClose()")

    # 5. network failure then retry -> exactly one order
    fill(page, [["p001", 3]])
    page.route("**/api/s/dukkaneh/orders", lambda r: r.abort() if r.request.method == "POST" else r.continue_())
    n3 = orders_count(); page.click("#send"); page.wait_for_timeout(1200)
    check("server unreachable: no success page, cart kept, error shown", orders_count() == n3 and page.evaluate("Object.keys(cart).length") == 1 and not page.evaluate("document.getElementById('pg').style.display==='flex'"), page.evaluate("$('err').textContent")[:60])
    page.unroute("**/api/s/dukkaneh/orders")
    # response lost after the server saved it
    def lose(r):
        if r.request.method == "POST":
            r.fetch(); r.abort()
        else: r.continue_()
    page.route("**/api/s/dukkaneh/orders", lose)
    page.click("#send"); page.wait_for_timeout(1500)
    page.unroute("**/api/s/dukkaneh/orders")
    page.click("#send"); page.wait_for_selector(".okbig", timeout=8000)
    check("lost response + retry = one order (server replays it)", orders_count() == n3 + 1, f"{orders_count() - n3} new")
    page.evaluate("pgClose()")

    # 6. customer sees status changes made by the shop
    oid = page.evaluate("JSON.parse(localStorage.dk_orders)[0].id")
    api("POST", f"{ST}/admin/orders/{oid}/status", {"from": "new", "to": "preparing", "note": "بلّشنا"}, OWNER)
    page.reload(); page.wait_for_function("typeof pageOrder==='function'"); page.wait_for_timeout(800)
    page.evaluate("pageOrder(0)"); page.wait_for_timeout(300)
    txt = page.evaluate("document.getElementById('pgBody').innerText")
    check("customer tracking shows the shop's status and note", "جاري التجهيز" in txt and "بلّشنا" in txt)
    page.screenshot(path=S + "p2_tracking.png"); page.evaluate("pgClose()")

    # 7. owner signs in: role from the server, sees all products and live orders
    errs.clear()
    page.evaluate(f"window.__tok={json.dumps(OWNER)}; window.__authCb({{email:'owner@test.local'}})"); page.wait_for_timeout(1500)
    check("owner recognised by the server (/me)", page.evaluate("isOwner && ownerRole==='owner'") and page.is_visible("#gear"))
    check("owner gets the full catalog incl. unpriced", page.evaluate("PRODUCTS.some(p=>!(p.p>0))"))
    page.evaluate("openAdm()"); page.wait_for_timeout(1200)
    check("orders panel lists server orders", page.evaluate("document.querySelectorAll('#ordList [data-oid]').length") >= 5)
    page.evaluate(f"document.querySelector('#ordList [data-oid=\"{oid}\"] [data-os=\"3\"]').click()"); page.wait_for_timeout(800)
    check("status button updates the server", api("GET", f"{ST}/orders/{oid}")[1]["order"]["status"] == "out")
    page.screenshot(path=S + "p2_admin.png")
    # owner edits a price and saves
    page.evaluate("(()=>{const i=draft.findIndex(p=>p.id==='p001');draft[i].p=13;draft[i]._d=1;})()")
    page.evaluate("document.getElementById('asave').click()"); page.wait_for_timeout(1500)
    check("owner price edit saved to the server", next(x for x in api("GET", ST + "/catalog")[1]["items"] if x["id"] == "p001")["p"] == 13, page.evaluate("$('am').textContent")[:60])
    # backup download in API mode
    page.evaluate("$('bkBox').open=true")
    with page.expect_download() as dl: page.click("#bkGo")
    path = dl.value.path(); exp = json.load(open(path))
    check("backup button downloads a full verified export", exp["format"] == "dukkaneh-d1-export" and exp["counts"]["orders"] == orders_count(), str(exp["counts"]))
    page.set_input_files("#bkFile", path); page.wait_for_timeout(800)
    check("backup file check passes", "سليم" in page.evaluate("$('bkMsg').textContent"))
    page.evaluate("document.getElementById('adm').style.display='none'")
    # manual WhatsApp order recorded separately
    fill(page, [["p001", 3]]); page.wait_for_timeout(1700)
    check("manual-order button visible only to the owner", page.is_visible("#manualOrd"))
    page.click("#manualOrd"); page.wait_for_timeout(1000)
    srcs = [o["source"] for o in api("GET", ST + "/admin/orders?limit=5", tok=OWNER)[1]["orders"]]
    check("manual order stored with source=manual", srcs[0] == "manual", str(srcs[:3]))
    check("no page errors", not errs, str(errs[:3]))
    b.close()

    # 8. a signed-in stranger is refused by the server
    b, ctx, page, errs = open_page(p)
    page.on("dialog", lambda d: d.accept())
    page.evaluate(f"window.__tok={json.dumps(E['stranger'])}; window.__authCb({{email:'stranger@test.local'}})"); page.wait_for_timeout(1200)
    check("non-member account gets no admin access", not page.evaluate("isOwner") and not page.is_visible("#gear"))
    b.close()

fails = [r for r in results if not r[1]]
print(f"\n{len(results)-len(fails)}/{len(results)} passed")
json.dump(results, open("/home/claude/tests/phase2_e2e_results.json", "w"), ensure_ascii=False, indent=1)
