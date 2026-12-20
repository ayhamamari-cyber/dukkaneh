import sys; sys.path.insert(0, "/home/claude/tests")
from harness import *

EXTRA = r"""
window.__waWins = [];
window.open = (u) => { const w = { href: u, closed: false, close() { this.closed = true }, location: {} };
  Object.defineProperty(w.location, 'href', { set(v) { w.href = v }, get() { return w.href } });
  window.__waWins.push(w); return w; };
"""
results = []
def check(name, ok, detail=""):
    results.append((name, bool(ok), detail)); print(("PASS " if ok else "FAIL ") + name + (f"  [{detail}]" if detail else ""))

def fill_cart(page, n=2):
    page.evaluate(f"""(()=>{{const ids=PRODUCTS.map((p,i)=>i).filter(i=>PRODUCTS[i].p>0&&!PRODUCTS[i].oos).slice(0,{n});ids.forEach(i=>cart[i]=2);upd();
      document.getElementById('open').click();$('name').value='زبون تجربة';$('phone').value='0501234567';$('addr').value='شارع التجربة 1';link();}})()""")

with sync_playwright() as p:
    b, ctx, page, errs = open_app(p, init_extra=EXTRA)
    S = "/home/claude/tests/"
    # 1 empty cart
    page.evaluate("document.getElementById('open').click()"); page.wait_for_timeout(300)
    check("empty cart hides form and send", not page.is_visible("#send") and not page.is_visible("#name") and page.is_visible(".cempty"))
    page.screenshot(path=S+"after_empty_cart.png")
    page.evaluate("document.getElementById('sheet').classList.remove('open')")
    # 2 search
    for q, want in [("طماطم", "بندورة"), ("بطاطس", "بطاطا"), ("עגבנייה", "بندورة"), ("بندرة", "بندورة"), ("شوكلاته", "شوكولاتة")]:
        page.fill("#q", q); page.wait_for_timeout(150)
        names = page.evaluate("[...document.querySelectorAll('#grid [data-pi]')].map(e=>PRODUCTS[+e.dataset.pi].n)")
        check(f"search «{q}» finds «{want}»", any(want in n for n in names), f"{len(names)} results")
    check("search «ايس كريم» matches ice cream (matcher)", page.evaluate("PRODUCTS.filter(p=>/بوظة/.test(p.n)).every(p=>matchQ(p,'ايس كريم'))"))
    page.fill("#q", "زززز"); page.wait_for_timeout(150)
    check("nonsense search shows empty state", page.evaluate("!!document.querySelector('#grid .nores')"))
    page.fill("#q", ""); page.wait_for_timeout(150)
    # 3 paging + unpriced hidden
    n_grid = page.evaluate("document.querySelectorAll('#grid [data-pi]').length")
    total_vis = page.evaluate("PRODUCTS.filter(p=>p.p>0).length")
    check("grid renders first page only", n_grid <= 24, f"{n_grid} of {total_vis} priced")
    check("unpriced hidden from customers", page.evaluate("document.querySelectorAll('.p.nop').length") == 0)
    page.evaluate("document.querySelector('[data-more]').scrollIntoView()"); page.wait_for_timeout(500)
    n2 = page.evaluate("document.querySelectorAll('#grid [data-pi]').length")
    check("scrolling loads the next page", n2 > n_grid, f"{n_grid} -> {n2}")
    for _ in range(20):
        if not page.evaluate("!!document.querySelector('[data-more]')"): break
        page.evaluate("document.querySelector('[data-more]').click()"); page.wait_for_timeout(60)
    check("all priced products reachable", page.evaluate("document.querySelectorAll('#grid [data-pi]').length") == total_vis)
    # 4 successful order
    fill_cart(page)
    page.screenshot(path=S+"after_cart_filled.png", full_page=False)
    page.click("#send"); page.wait_for_timeout(600)
    st = page.evaluate("({orders:Object.keys(__mock.orders).length,conf:!!document.querySelector('.okbig'),cart:Object.keys(cart).length,local:JSON.parse(localStorage.dk_orders||'[]').length,wa:__waWins.map(w=>w.href.slice(0,30))})")
    check("order saved to DB before success page", st["orders"] == 1 and st["conf"] and st["cart"] == 0 and st["local"] == 1, str(st))
    check("WhatsApp copy opened after save", any(h.startswith("https://wa.me/972502486206") for h in st["wa"]), str(st["wa"]))
    oid = page.evaluate("Object.keys(__mock.orders)[0]")
    check("order id has 12-char crypto suffix", len(oid.split("-")[-1]) == 12 and "Math.random" not in page.evaluate("newOrderId.toString()"), oid)
    page.screenshot(path=S+"after_confirm.png")
    page.evaluate("pgClose()")
    # 5 failed save keeps cart, no success page
    page.evaluate("__mock.failCreate=99; __waWins.length=0")
    fill_cart(page); page.click("#send"); page.wait_for_timeout(600)
    st = page.evaluate("({orders:Object.keys(__mock.orders).length,conf:document.getElementById('pg').style.display==='flex',cart:Object.keys(cart).length,err:$('err').textContent,waClosed:__waWins.every(w=>w.closed)})")
    check("failed save: no success, cart kept, error shown, WA tab closed", st["orders"] == 1 and not st["conf"] and st["cart"] > 0 and "ما انبعت" in st["err"] and st["waClosed"], str(st))
    # 6 retry after failure succeeds once
    page.evaluate("__mock.failCreate=0"); page.click("#send"); page.wait_for_timeout(600)
    check("retry after failure creates exactly one more order", page.evaluate("Object.keys(__mock.orders).length") == 2)
    page.evaluate("pgClose()")
    # 7 write landed but ack lost -> no duplicate
    page.evaluate("""(()=>{const orig=__FBMOCK.createOrder;let first=true;__FBMOCK.createOrder=async o=>{if(first){first=false;__mock.orders[o.id]=JSON.parse(JSON.stringify(o));throw Object.assign(new Error('timeout'),{code:'timeout'})}return orig(o)};})()""")
    fill_cart(page); page.click("#send"); page.wait_for_timeout(600)
    check("lost acknowledgement is detected, no duplicate", page.evaluate("Object.keys(__mock.orders).length") == 3 and page.evaluate("!!document.querySelector('.okbig')"))
    page.evaluate("pgClose()")
    # 8 double click
    page.evaluate("__mock.slowCreate=800; __mock.createCalls=0")
    fill_cart(page); page.evaluate("$('send').click();$('send').click();$('send').click()"); page.wait_for_timeout(1300)
    check("triple click sends one order", page.evaluate("__mock.createCalls") == 1 and page.evaluate("Object.keys(__mock.orders).length") == 4, f"calls={page.evaluate('__mock.createCalls')}")
    page.evaluate("pgClose(); __mock.slowCreate=0")
    # 9 offline
    fill_cart(page); ctx.set_offline(True); page.evaluate("__mock.createCalls=0"); page.click("#send"); page.wait_for_timeout(300)
    check("offline: clear message, nothing sent, cart kept", page.evaluate("__mock.createCalls") == 0 and "إنترنت" in page.evaluate("$('err').textContent") and page.evaluate("Object.keys(cart).length") > 0)
    ctx.set_offline(False)
    page.evaluate("document.getElementById('sheet').classList.remove('open')")
    # 10 privacy wording
    check("privacy text no longer claims phone-only storage", not page.evaluate("INFO.some(([t,f])=>/على تلفونك انت بس/.test(f()))") and page.evaluate("INFO.some(([t,f])=>/قاعدة بيانات الدكانة/.test(f()))"))
    # 11 owner panel with a malformed order
    page.evaluate("""__mock.orders['bad-order-xxxxxxxxxxxxxxxxx']={id:'bad-order-xxxxxxxxxxxxxxxxx',no:{x:1},ts:'?',st:'zz',name:'<img src=x onerror=alert(1)>',phone:5,msg:'m',total:'abc',lines:'oops'}""")
    errs.clear(); login_owner(page); page.evaluate("openAdm()"); page.wait_for_timeout(400)
    check("owner panel survives malformed order", not errs and page.evaluate("document.querySelectorAll('#ordList [data-oid]').length") >= 4, str(errs[:2]))
    check("malformed order name is escaped", page.evaluate("!document.querySelector('#ordList img[src=\"x\"]')"))
    check("owner sees unpriced products in admin", page.evaluate("draft.filter(p=>!(p.p>0)).length") > 0)
    check("owner launch checklist shown", page.is_visible("#readyBox"), page.evaluate("($('readyBox')||{}).innerText||''")[:120])
    page.screenshot(path=S+"after_admin_ready.png")
    check("no page errors overall", not errs, str(errs[:3]))
    b.close()
fails = [r for r in results if not r[1]]
print(f"\n{len(results)-len(fails)}/{len(results)} passed")
json.dump(results, open("/home/claude/tests/phase1_results.json", "w"), ensure_ascii=False, indent=1)
