// ===== تشغيل التطبيق: Firebase + تحميل المنتجات والإعدادات، وبعدين app.js =====
const V="10.12.2",G="https://www.gstatic.com/firebasejs/"+V+"/";
const cfg=window.FIREBASE_CONFIG||{};
const LSget=(k,d)=>{try{const v=JSON.parse(localStorage.getItem(k));return v==null?d:v}catch(e){return d}};
const LSput=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}};
const timeout=(p,ms)=>Promise.race([p,new Promise((_,r)=>setTimeout(()=>r(new Error("timeout")),ms))]);
async function sha(s){const b=await crypto.subtle.digest("SHA-1",new TextEncoder().encode(s));return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("").slice(0,20)}
const clean=o=>JSON.parse(JSON.stringify(o));

let FB=null;
async function initFirebase(){
 if(window.__FBMOCK)return window.__FBMOCK;               // للتجارب
 if(!cfg.projectId||String(cfg.apiKey||"").startsWith("PASTE"))return null;
 const [A,F,U]=await timeout(Promise.all([import(G+"firebase-app.js"),import(G+"firebase-firestore.js"),import(G+"firebase-auth.js")]),8000);
 const app=A.initializeApp(cfg),db=F.getFirestore(app),auth=U.getAuth(app);
 const {doc,getDoc,setDoc,updateDoc,onSnapshot,collection,query,orderBy,limit}=F;
 const upImg=new Set();
 async function packImg(u){if(!u||!u.startsWith("data:"))return u;const h=await sha(u);if(!upImg.has(h)){await setDoc(doc(db,"images",h),{d:u});upImg.add(h);LSput("dk_img_"+h,u)}return "fs:"+h}
 return {
  live:true,
  async loadCatalog(){const s=await getDoc(doc(db,"catalog","main"));return s.exists()?s.data().items:null},
  async loadConfig(){const s=await getDoc(doc(db,"config","main"));return s.exists()?(s.data().cfg||{}):null},
  async saveConfig(c){await setDoc(doc(db,"config","main"),clean({cfg:c,t:Date.now()}));LSput("dk_cfg",c)},
  async loadImage(h){const s=await getDoc(doc(db,"images",h));return s.exists()?s.data().d:""},
  async saveCatalog(list){const out=[];for(const p of list){const q={...p};q.img=await packImg(q.img);if(Array.isArray(q.imgs))q.imgs=await Promise.all(q.imgs.map(packImg));out.push(q)}
   const size=new Blob([JSON.stringify(out)]).size;if(size>950000)throw new Error("الكتالوج كبير كتير ("+Math.round(size/1024)+"KB)");
   await setDoc(doc(db,"catalog","main"),clean({items:out,t:Date.now()}));LSput("dk_catalog",out);return out},
  async createOrder(o){await setDoc(doc(db,"orders",o.id),clean(o))},
  async getOrder(id){const s=await getDoc(doc(db,"orders",id));return s.exists()?s.data():null},
  async backupAll(){const {getDocs}=F;const c=await getDoc(doc(db,"catalog","main")),g=await getDoc(doc(db,"config","main"));
   const im=await getDocs(collection(db,"images")),od=await getDocs(collection(db,"orders"));const images={};im.forEach(d=>{images[d.id]=d.data().d});
   const orders=[];od.forEach(d=>orders.push({...d.data(),id:d.id}));orders.sort((a,b)=>(a.ts||0)-(b.ts||0));
   const catalog=c.exists()?c.data():{items:[]},config=g.exists()?g.data():{cfg:{}};
   return {format:"dukkaneh-firestore-backup",version:1,project:cfg.projectId,exportedAt:Date.now(),catalog,config,images,orders,counts:{products:(catalog.items||[]).length,images:Object.keys(images).length,orders:orders.length}}},
  watchOrder(id,cb){return onSnapshot(doc(db,"orders",id),s=>{if(s.exists())cb(s.data())},()=>{})},
  watchAllOrders(cb,err){return onSnapshot(query(collection(db,"orders"),orderBy("ts","desc"),limit(80)),s=>cb(s.docs.map(d=>({...d.data(),id:d.id}))),e=>err&&err(e))},
  async setStatus(id,v){await updateDoc(doc(db,"orders",id),clean({...v,t:Date.now()}))},
  async requestCancel(id){await updateDoc(doc(db,"orders",id),{cancelReq:true})},
  onAuth(cb){U.onAuthStateChanged(auth,cb)},
  async signInGoogle(){const pr=new U.GoogleAuthProvider();try{return await U.signInWithPopup(auth,pr)}catch(e){if(/popup/.test(e.code||""))return U.signInWithRedirect(auth,pr);throw e}},
  signOut(){return U.signOut(auth)}
 };
}
// ===== وضع الخادم الجديد (Cloudflare API). بيشتغل بس إذا config.js حط window.DK_API =====
// بهالوضع الموقع ما بيحكي مع Firestore أبدًا: كل قراءة وكتابة بتمر عبر الخادم اللي بيتحقق من كل اشي.
const LEGACY_TO_STATUS={0:"accepted",1:"preparing",2:"ready",3:"out",4:"out",5:"completed","-1":"cancelled"};
class ApiErr extends Error{constructor(status,body){super((body&&body.message)||("HTTP "+status));this.status=status;this.code=(body&&body.error)||"http_"+status;this.details=(body&&body.details)||null}}
async function initApi(){
 const A=window.DK_API,base=(A.base||"/api")+"/s/"+encodeURIComponent(A.store);
 let auth=null,U=null,user=null,catVer=null,catalogP=null;const status={};
 if(window.__AUTHMOCK){auth=window.__AUTHMOCK}
 else if(cfg.apiKey){const [Am,Um]=await timeout(Promise.all([import(G+"firebase-app.js"),import(G+"firebase-auth.js")]),8000);const app=Am.initializeApp(cfg);U=Um;auth=Um.getAuth(app)}
 const tok=async()=>{if(window.__AUTHMOCK)return window.__AUTHMOCK.token();const u=auth&&auth.currentUser;if(!u)throw new ApiErr(401,{error:"login_required",message:"لازم تسجّل دخول"});return u.getIdToken()};
 async function call(method,path,body,{admin=false,retries=0}={}){
  const h={};if(body!==undefined)h["content-type"]="application/json";if(admin)h.authorization="Bearer "+await tok();
  let r;try{r=await fetch(base+path,{method,headers:h,body:body===undefined?undefined:JSON.stringify(body),cache:"no-store"})}catch(e){throw Object.assign(new ApiErr(0,{error:"network",message:"ما في اتصال بالخادم"}),{offline:true})}
  const t=await r.text();let j=null;try{j=t?JSON.parse(t):null}catch(e){}
  if(!r.ok)throw new ApiErr(r.status,j);return j}
 const getCatalog=()=>catalogP||(catalogP=call("GET","/catalog"));
 const toApp=o=>({...o,st:o.st,ts:o.ts,t:o.t});
 const polls=[];
 function poll(fn,ms){let stop=false,timer=null;const run=async()=>{if(stop)return;try{await fn()}catch(e){}if(!stop)timer=setTimeout(run,document.hidden?ms*3:ms)};run();const vis=()=>{if(!document.hidden&&!stop){clearTimeout(timer);run()}};document.addEventListener("visibilitychange",vis);const h=()=>{stop=true;clearTimeout(timer);document.removeEventListener("visibilitychange",vis)};polls.push(h);return h}
 return {
  live:true,api:true,
  async loadCatalog(){return (await getCatalog()).items},
  async loadConfig(){return (await getCatalog()).cfg||{}},
  async adminCatalog(){const j=await call("GET","/admin/catalog",undefined,{admin:true});catVer=j.catalogVersion;return j},
  async saveCatalog(list){if(catVer===null)await this.adminCatalog();const j=await call("PUT","/admin/catalog",{baseVersion:catVer,items:list},{admin:true});catVer=j.catalogVersion;const fresh=await this.adminCatalog();return fresh.items},
  async saveConfig(c){await call("PUT","/admin/config",{cfg:c},{admin:true})},
  async loadImage(){return ""},
  async quote(body){return call("POST","/quote",body)},
  async createOrder(o,x){const j=await call("POST","/orders",{...x,idem:o.id,name:o.name,phone:o.phone,addr:o.addr,notes:o.notes});return j.order},
  async getOrder(){return null},
  watchOrder(id,cb){return poll(async()=>{const j=await call("GET","/orders/"+encodeURIComponent(id));cb(j.order)},20000)},
  watchAllOrders(cb,err){let first=true,since=0;const all=new Map();
   // first call loads the latest 150 orders; later calls only fetch orders changed since the last answer
   return poll(async()=>{try{const j=await call("GET","/admin/orders?limit=150"+(since?"&since="+since:""),undefined,{admin:true});since=j.now-2000;
    j.orders.forEach(o=>{status[o.id]=o.status;all.set(o.id,toApp(o))});if(first||j.orders.length)cb([...all.values()].sort((a,b)=>b.ts-a.ts));first=false}catch(e){if(first&&err)err(e);throw e}},10000)},
  async setStatus(id,v){const cur=status[id];let to=v.st===undefined?undefined:LEGACY_TO_STATUS[String(v.st)];if(to===cur||(cur==="out"&&String(v.st)==="4"))to=undefined;if(String(v.st)==="4"&&!v.note)v.note="📍 السائق وصل";const j=await call("POST","/admin/orders/"+encodeURIComponent(id)+"/status",{from:cur,to,note:v.note||"",eta:v.eta||""},{admin:true});status[id]=j.order.status;return j.order},
  async requestCancel(id){await call("POST","/orders/"+encodeURIComponent(id)+"/cancel")},
  async exportStore(){return call("GET","/admin/export",undefined,{admin:true})},
  async me(){return call("GET","/me",undefined,{admin:true})},
  async manualOrder(body){const j=await call("POST","/admin/manual-orders",body,{admin:true});return j.order},
  async reloadCatalog(){catalogP=null;return (await getCatalog()).items},
  async importStore(kind,data){return call("POST","/admin/import",{kind,data},{admin:true})},
  onAuth(cb){if(window.__AUTHMOCK)return window.__AUTHMOCK.onAuth(cb);U.onAuthStateChanged(auth,cb)},
  async signInGoogle(){if(window.__AUTHMOCK)return window.__AUTHMOCK.signIn();const pr=new U.GoogleAuthProvider();try{return await U.signInWithPopup(auth,pr)}catch(e){if(/popup/.test(e.code||""))return U.signInWithRedirect(auth,pr);throw e}},
  signOut(){polls.forEach(h=>h());if(window.__AUTHMOCK)return;return U.signOut(auth)}
 };
}
const offline={live:false,onAuth(cb){cb(null)},watchOrder(){},watchAllOrders(){},async createOrder(){},async requestCancel(){},async setStatus(){throw new Error("قاعدة البيانات مش موصولة")},async saveCatalog(){throw new Error("قاعدة البيانات مش موصولة لسا")},async saveConfig(){throw new Error("قاعدة البيانات مش موصولة لسا")},signInGoogle:async()=>{throw new Error("قاعدة البيانات مش موصولة لسا")},signOut(){}};

async function resolveImgs(items){
 const need=new Set();items.forEach(p=>[p.img,...(p.imgs||[])].forEach(u=>{if(u&&u.startsWith("fs:"))need.add(u.slice(3))}));
 const map={};await Promise.all([...need].map(async h=>{let d=LSget("dk_img_"+h,null);if(!d&&FB&&FB.loadImage){try{d=await FB.loadImage(h);if(d)LSput("dk_img_"+h,d)}catch(e){}}map[h]=d||""}));
 items.forEach(p=>{if(p.img&&p.img.startsWith("fs:"))p.img=map[p.img.slice(3)];if(p.imgs)p.imgs=p.imgs.map(u=>u.startsWith("fs:")?map[u.slice(3)]:u).filter(Boolean)});
 return items}

(async()=>{
 try{FB=window.DK_API?await initApi():await initFirebase()}catch(e){console.warn("backend",e);FB=null}
 window.FB=FB||offline;
 let items=null,conf=null,src="";
 if(FB&&FB.live){
  try{[items,conf]=await timeout(Promise.all([FB.loadCatalog(),FB.loadConfig()]),6000);if(items){src="db";LSput("dk_catalog",items)}if(conf)LSput("dk_cfg",conf)}catch(e){console.warn("load",e)}
 }
 if(!items){items=LSget("dk_catalog",null);if(items)src="cache"}
 if(!items){try{items=await (await fetch("products.json",{cache:"no-cache"})).json();src="file"}catch(e){items=[]}}
 if(!conf)conf=LSget("dk_cfg",null);
 if(!conf){try{conf=await (await fetch("settings.json",{cache:"no-cache"})).json()}catch(e){conf={}}}
 window.__CFG=conf||{};
 // منتجات جديدة جهّزها Claude (public/import.json): قبل أول حفظ بتنضاف لحالها، وبعدها صاحب الدكانة بيضيفها بكبسة
 let imp=[];if(!(FB&&FB.api)){try{imp=await (await fetch("import.json",{cache:"no-cache"})).json()}catch(e){imp=[]}}
 if(!Array.isArray(imp))imp=[];
 if(src!=="db"){const have=new Set(items.map(p=>p.id));imp.forEach(p=>{if(p&&p.id&&!have.has(p.id))items.push(p)});imp=[]}
 window.__IMPORT=imp;
 window.__DATA=await resolveImgs(items.map(p=>({...p})));window.__SRC=src;
 const s=document.createElement("script");s.src="app.js?v="+(window.APP_V||"1");s.onload=()=>{const sp=document.getElementById("splash");if(sp)sp.remove()};document.body.appendChild(s);
})();
if("serviceWorker" in navigator&&location.protocol==="https:")navigator.serviceWorker.register("sw.js").catch(()=>{});
