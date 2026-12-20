# إعداد بيئة Staging (تنفّذه أنت من لوحة Cloudflare وFirebase)

هالبيئة منفصلة تمامًا عن الموقع الحقيقي: مشروع Cloudflare Pages ثاني، قاعدتين D1 جداد، ومشروع Firebase ثاني لحسابات الاختبار. ما في ولا خطوة بتلمس `dukkaneh` (الإنتاج) أو `dukkaneh-7625a` (Firebase الحالي)، وما في داعي تعطي أي صلاحيات على حسابك.

## 1. مشروع Firebase للاختبار (حسابات منفصلة)
1. https://console.firebase.google.com ← **Add project** ← الاسم `dukkaneh-staging`. Google Analytics: مش لازم.
2. **Build ← Authentication ← Get started ← Sign-in method ← Google ← Enable ← Save.**
3. **Authentication ← Settings ← Authorized domains ← Add domain:** `dukkaneh-staging.pages.dev`
4. **Project settings (⚙️) ← General ← Your apps ← Web (</>)** ← اسم `staging` ← Register. انسخ القيم: `apiKey`، `authDomain`، `projectId`، `appId`.
5. **لا تفعّل Firestore بهالمشروع.** الخادم الجديد ما بيحتاجه.

## 2. قاعدتا D1 للاختبار
Cloudflare Dashboard ← **Storage & Databases ← D1 SQL Database ← Create**:
- `dukkaneh-staging-core`
- `dukkaneh-staging-shard0`

الجداول بتنعمل لحالها أول ما يشتغل الخادم (`AUTO_MIGRATE=1`). إذا بدك تعملها بإيدك: افتح كل قاعدة ← **Console** ← الصق `server/schema/core.sql` بقاعدة core و`server/schema/shard.sql` بقاعدة shard0.

## 3. مشروع Pages للاختبار
**Workers & Pages ← Create ← Pages ← Connect to Git ←** نفس المستودع `ayhamamari-cyber/dukkaneh`:
- Project name: `dukkaneh-staging`
- Production branch: `saas-phase2`
- Framework preset: None
- Build command: `node server/scripts/build-config.mjs`
- Build output directory: `public`

**Settings ← Variables and Secrets** (Production):

| المتغير | القيمة |
| --- | --- |
| `ENV_NAME` | `staging` |
| `AUTO_MIGRATE` | `1` |
| `DK_STORE` | `dukkaneh` |
| `BOOTSTRAP_STORE` | `dukkaneh\|دكانتنا (تجريبي)\|بريدك@gmail.com` |
| `PLATFORM_ADMINS` | بريدك (مالك النظام) |
| `FIREBASE_PROJECT_ID` | projectId من الخطوة 1 |
| `FIREBASE_API_KEY` | apiKey من الخطوة 1 |
| `FIREBASE_AUTH_DOMAIN` | authDomain من الخطوة 1 |
| `FIREBASE_APP_ID` | appId من الخطوة 1 |

**Settings ← Bindings ← Add ← D1 database:**
- اسم المتغير `CORE` ← `dukkaneh-staging-core`
- اسم المتغير `SHARD_0` ← `dukkaneh-staging-shard0`

بعدها **Deployments ← Retry deployment** (أو أي push على `saas-phase2`).

## 4. فحص سريع بعد النشر
1. افتح `https://dukkaneh-staging.pages.dev/api/health` ← لازم يطلع `{"ok":true,"env":"staging"}`.
2. افتح `https://dukkaneh-staging.pages.dev` ← فوق شريط أحمر «بيئة تجريبية».
3. ادخل بحسابك (5 كبسات على الشعار أو «حسابي ← دخول صاحب الدكانة»).
4. ⚙️ ← «🗄️ النسخ الاحتياطي» ← «⬆️ استورد نسخة» ← اختار `test-data/staging-seed.json` من المستودع. فيه كل المنتجات وطلبات وهمية بأسماء وأرقام مش حقيقية.
5. اعمل طلب من تلفون ثاني، وتأكد إنه بيطلع بلوحة الطلبات خلال 10 ثواني.

## 5. حسابات اختبار إضافية
لموظف تجريبي: بعد ما يدخل مرة بحساب Google، مالك النظام بيضيفه:
`POST /api/platform/stores/members` مع `{"storeId":"st_dukkaneh","email":"...","role":"staff"}` (أو اطلب مني أضيف زر بالواجهة).

## ما بيصير بهالبيئة
- ما في أي بيانات زبائن حقيقية. ملف `staging-seed.json` فيه منتجات الدكانة بس، والطلبات وهمية.
- اختبارات الضغط والأمان بتنعمل هون أو محليًا، **أبدًا** على `dukkaneh.pages.dev`.
