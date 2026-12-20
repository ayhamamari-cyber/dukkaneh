# Firestore-mode backup button: downloads a full backup with checksums; the checker detects tampering.
import sys, json; sys.path.insert(0, "/home/claude/tests")
from harness import *
EXTRA = r"""
window.__FBMOCK.backupAll = async () => ({ format: "dukkaneh-firestore-backup", version: 1, project: "mock", exportedAt: Date.now(),
  catalog: { items: (window.__DATA||[]).slice(0,5).map(p=>({...p})).concat([{id:"pimg",c:"خضار",n:"صورة",u:"كيلو",p:3,e:"x",img:"fs:abc"}]) },
  config: { cfg: { fee: 15 } }, images: { abc: "data:image/jpeg;base64,AAAA" },
  orders: [{ id: "DK-1-abcdefabcdefabcd", no: "DK-1", ts: 1, st: 0, name: "ز", phone: "0501234567", total: 20 }],
  counts: { products: 6, images: 1, orders: 1 } });
"""
R = []
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(accept_downloads=True, viewport={"width": 390, "height": 844})
    ctx.add_init_script(MOCK + EXTRA); page = ctx.new_page(); errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    page.goto(BASE); page.wait_for_function("typeof drawGrid==='function' && !document.getElementById('splash')", timeout=15000)
    login_owner(page); page.evaluate("openAdm(); $('bkBox').open=true"); page.wait_for_timeout(300)
    with page.expect_download() as dl: page.click("#bkGo")
    path = dl.value.path(); bk = json.load(open(path))
    R.append(("backup has all four sections with sha256", bk["format"] == "dukkaneh-firestore-backup" and set(bk["sha256"]) == {"catalog", "config", "images", "orders"}))
    page.set_input_files("#bkFile", path); page.wait_for_timeout(500)
    msg = page.evaluate("$('bkMsg').textContent")
    R.append(("checker accepts the untouched file and compares with the live counts", "سليم" in msg and "قاعدة البيانات هلأ" in msg))
    bk["orders"][0]["total"] = 1; open("/tmp/tampered.json", "w").write(json.dumps(bk))
    page.set_input_files("#bkFile", "/tmp/tampered.json"); page.wait_for_timeout(500)
    R.append(("checker rejects a modified file", "تالف" in page.evaluate("$('bkMsg').textContent")))
    R.append(("no page errors", not errs))
    b.close()
for n, ok in R: print(("PASS " if ok else "FAIL ") + n)
print(f"{sum(ok for _, ok in R)}/{len(R)} passed")
