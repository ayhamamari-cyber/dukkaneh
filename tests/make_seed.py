# Staging seed: real catalog structure, fake customers/orders only.
import json, hashlib, time
items=json.load(open('/home/claude/dukkaneh/public/products.json'))
now=int(time.time()*1000); orders=[]
priced=[x for x in items if x['p']>0]
for i in range(6):
    p=priced[i*3]
    orders.append({"id":f"DK-TEST-{1000+i}-{i:016d}","no":f"DK-TEST-{1000+i}","ts":now-i*3600000,"st":[0,1,2,3,5,-1][i],"name":f"زبون تجريبي {i+1}","phone":f"05000000{i:02d}","addr":"عنوان وهمي "+str(i+1),"ship":"توصيل للبيت • بأسرع وقت" if i%2==0 else "استلام من الدكانة","pay":"نقدًا عند الاستلام","total":p['p']*2,"sums":{"sub":p['p']*2,"disc":0,"cp":0,"del":0,"grand":p['p']*2},"lines":[{"n":p['n'],"q":2,"c":p['p']*2}]})
bk={"format":"dukkaneh-firestore-backup","version":1,"project":"staging-test-data","exportedAt":now,
    "catalog":{"items":items},"config":{"cfg":{"fee":15,"freeOver":150,"minOrder":30,"hours":"بيانات تجريبية","loc":"عنوان تجريبي","areas":"منطقة تجريبية","coupons":{"TEST10":{"pct":10,"min":50,"show":True},"TESTSHIP":{"ship":True}}}},
    "images":{},"orders":orders}
bk["sha256"]={k:hashlib.sha256(json.dumps(bk[k],ensure_ascii=False,separators=(',',':')).encode()).hexdigest() for k in ["catalog","config","images","orders"]}
bk["counts"]={"products":len(items),"images":0,"orders":len(orders)}
import os; os.makedirs('/home/claude/dukkaneh/test-data',exist_ok=True)
json.dump(bk,open('/home/claude/dukkaneh/test-data/staging-seed.json','w'),ensure_ascii=False,separators=(',',':'))
print(len(items),"products,",len(orders),"fake orders")
