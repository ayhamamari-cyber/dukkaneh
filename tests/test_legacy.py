# legacy-backup.html with a fake Firestore: backup, verify, and the emergency "orders back to Firestore" path.
from playwright.sync_api import sync_playwright
import json, urllib.request
E = json.load(open("/tmp/e2e.json"))
req = urllib.request.Request(E["base"] + "/api/s/dukkaneh/admin/export", headers={"authorization": "Bearer " + E["owner"]})
exp = json.loads(urllib.request.urlopen(req).read()); open("/tmp/d1export.json", "w").write(json.dumps(exp))
FAKE = r"""
const db={catalog:{main:{items:[{id:"p1",n:"بندورة",c:"خضار",u:"كيلو",p:12,img:"fs:h1"}]}},config:{main:{cfg:{fee:15}}},images:{h1:{d:"data:image/jpeg;base64,AAAA"}},
 orders:{"DK-0101-1111-aaaaaaaaaaaa":{no:"DK-0101-1111",ts:5,st:5,name:"ز",phone:"0501234567",msg:"m",total:12}}};
window.__writes=[];
window.__LEGACY={projectId:"fake",onAuth:cb=>{window.__cb=cb;cb(null)},login:async()=>window.__cb({email:"owner@x"}),
 getDoc:async(c,id)=>db[c]&&db[c][id]?JSON.parse(JSON.stringify(db[c][id])):null,
 list:async c=>Object.entries(db[c]||{}).map(([id,data])=>({id,data:JSON.parse(JSON.stringify(data))})),
 create:async(c,id,v)=>{if(db[c][id])throw new Error("exists");const keys=["no","ts","items","total","delUnknown","ship","addr","pay","eta","lines","sums","coupon","notes","name","phone","msg","id","st","mk"];
   if(!Object.keys(v).every(k=>keys.includes(k))||v.st!==0||id.length<20||id.length>60)throw new Error("rules would reject "+id);db[c][id]=v;window.__writes.push(["create",id])},
 update:async(c,id,v)=>{Object.assign(db[c][id],v);window.__writes.push(["update",id,v.st])}};
window.__db=db;
"""
R = []
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(accept_downloads=True); ctx.add_init_script(FAKE)
    page = ctx.new_page(); errs = []; page.on("pageerror", lambda e: errs.append(str(e)))
    page.goto(E["base"] + "/legacy-backup.html"); page.wait_for_timeout(500)
    page.click("#login"); page.wait_for_timeout(200)
    with page.expect_download() as dl: page.click("#go")
    bk = json.load(open(dl.value.path()))
    R.append(("legacy backup contains catalog, settings, images and orders", bk["counts"] == {"products": 1, "images": 1, "orders": 1} and len(bk["sha256"]) == 4))
    page.set_input_files("#f1", dl.value.path()); page.wait_for_timeout(400)
    R.append(("verify: file intact, no newer orders", "سليم" in page.inner_text("#log") and "ما في طلبات جديدة" in page.inner_text("#log")))
    page.evaluate("__db.orders['DK-0101-2222-bbbbbbbbbbbb']={no:'DK-0101-2222',ts:9,st:0,name:'ج',phone:'0501234567',msg:'m',total:5}")
    page.set_input_files("#f1", dl.value.path()); page.wait_for_timeout(400)
    R.append(("verify: warns about orders placed after the backup", "1 طلب جديد بعد النسخة" in page.inner_text("#log")))
    n_web = sum(1 for o in exp["data"]["orders"] if o["source"] != "import")
    page.set_input_files("#f2", "/tmp/d1export.json"); page.wait_for_timeout(1500)
    creates = page.evaluate("__writes.filter(w=>w[0]==='create').length")
    R.append((f"rollback: all {n_web} new-system orders written back in a form the Firestore rules accept", creates == n_web, ))
    page.set_input_files("#f2", "/tmp/d1export.json"); page.wait_for_timeout(1500)
    R.append(("rollback is idempotent (second run adds nothing)", page.evaluate("__writes.filter(w=>w[0]==='create').length") == creates))
    R.append(("statuses carried over", page.evaluate("__writes.some(w=>w[0]==='update'&&w[2]===3)")))
    R.append(("no page errors", not errs))
    b.close()
for n, ok in R: print(("PASS " if ok else "FAIL ") + n)
print(f"{sum(ok for _, ok in R)}/{len(R)} passed")
