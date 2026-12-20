import sys; sys.path.insert(0, "/home/claude/tests")
from harness import *

R = {}
with sync_playwright() as p:
    b, ctx, page, errs = open_app(p)
    # 4) empty cart: is the order form + WhatsApp link visible?
    page.evaluate("document.getElementById('open').click()")
    page.wait_for_timeout(300)
    R["empty_cart_send_visible"] = page.is_visible("#send")
    R["empty_cart_name_visible"] = page.is_visible("#name")
    page.screenshot(path="/home/claude/tests/before_empty_cart.png")
    page.evaluate("document.getElementById('sheet').classList.remove('open')")
    # 6) search
    page.fill("#q", "طماطم"); page.wait_for_timeout(200)
    R["search_tamatem_results"] = page.evaluate("document.querySelectorAll('#grid [data-pi]').length")
    page.fill("#q", "بندورة"); page.wait_for_timeout(200)
    R["search_bandora_results"] = page.evaluate("document.querySelectorAll('#grid [data-pi]').length")
    page.fill("#q", ""); page.wait_for_timeout(200)
    # 8) cards rendered at once
    R["cards_in_dom_home"] = page.evaluate("document.querySelectorAll('[data-pi]').length")
    R["unpriced_cards_in_grid"] = page.evaluate("document.querySelectorAll('#grid .p.nop').length")
    # 2) success shown even when DB save fails?
    page.evaluate("window.__mock.failCreate = 99")
    page.evaluate("""(()=>{const i=PRODUCTS.findIndex(p=>p.p>0&&!p.oos);cart[i]=2;upd();document.getElementById('open').click();
      $('name').value='اختبار';$('phone').value='0501234567';$('addr').value='شارع 1';link();})()""")
    page.evaluate("window.open=()=>null")
    page.evaluate("document.getElementById('send').click()")
    page.wait_for_timeout(1200)
    R["db_save_failed_but_success_page"] = page.evaluate("!!document.querySelector('.okbig') && document.getElementById('pg').style.display==='flex'")
    R["orders_in_db_after_failed_save"] = page.evaluate("Object.keys(window.__mock.orders).length")
    R["cart_cleared_after_failed_save"] = page.evaluate("Object.keys(cart).length===0")
    # 3) privacy text
    R["privacy_says_phone_only"] = page.evaluate("INFO.some(([t,f])=>/على تلفونك انت بس/.test(typeof f==='function'?f():f))")
    # Owner panel with a malformed order (total as string)
    page.evaluate("""window.__mock.orders['bad-order-xxxxxxxxxxxxxxxxx']={id:'bad-order-xxxxxxxxxxxxxxxxx',no:'X',ts:Date.now(),st:0,name:'a',phone:'1',msg:'m',total:'abc',lines:'oops'};
                     window.__mock.orders['good-order-yyyyyyyyyyyyyyyy']={id:'good-order-yyyyyyyyyyyyyyyy',no:'DK-1',ts:Date.now()-1000,st:0,name:'زبون',phone:'0501234567',msg:'m',total:20,lines:[{n:'بندورة',q:1,c:12}]}""")
    errs.clear()
    try:
        login_owner(page)
    except Exception as e:
        errs.append(str(e).split("\n")[0])
    page.wait_for_timeout(400)
    R["owner_panel_errors"] = errs[:3]
    R["owner_panel_good_order_shown"] = page.evaluate("!!document.querySelector('[data-oid=\"good-order-yyyyyyyyyyyyyyyy\"]')")
    # order id randomness source
    R["order_id_uses_math_random"] = page.evaluate("recordOrder.toString().includes('Math.random')")
    b.close()
print(json.dumps(R, ensure_ascii=False, indent=1))
