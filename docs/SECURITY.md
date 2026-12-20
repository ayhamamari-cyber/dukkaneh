# الأسرار والمفاتيح: شو انفحص وشو لازم تعمل

## نتيجة الفحص (20 ديسمبر 2026)
- **تاريخ Git كامل (13 commit، كل الفروع):** ما في مفاتيح خاصة، ولا ملف service account، ولا توكنات GitHub/Cloudflare، ولا كلمات سر. انفحص بالبحث عن `private_key`، `BEGIN … PRIVATE`، `client_secret`، `ghp_`، `sk_live`، `password=`، `SHOP_PASS`.
- **مفتاح Firebase بـ `public/config.js`:** هاد مفتاح ويب عام حسب تصميم Firebase، ومش سر. الحماية الحقيقية بقواعد Firestore، وبالنظام الجديد بالخادم. بس منيح نقيّده (خطوة 1 تحت).
- **النسخة القديمة على claude.ai:** فيها كلمة سر للإدارة مكتوبة بالكود (رقم تلفون الدكانة). الصفحة خاصة بحسابك بس، والكلمة ما بتفتح اشي ثاني، بس الأفضل نحذف الصفحة القديمة بعد الانتقال (خطوة 3).
- **النظام الجديد:** ما في ولا سر بالمستودع. الخادم بيتحقق من هوية Firebase بمفاتيح Google العامة، فما بيحتاج service account أصلًا. الإعدادات (مثل `PLATFORM_ADMINS`) بمتغيرات Cloudflare، مش بالكود.

## المطلوب منك (خطوات يدوية، بدون أي صلاحيات لإلي)
1. **تقييد مفتاح Firebase:** https://console.cloud.google.com ← اختار المشروع `dukkaneh-7625a` ← **APIs & Services ← Credentials** ← المفتاح «Browser key (auto created by Firebase)» ←
   - **Application restrictions:** Websites ← أضف `https://dukkaneh.pages.dev/*` و`https://dukkaneh-7625a.firebaseapp.com/*`
   - **Save**، وبعدين جرّب الدخول كصاحب الدكانة. إذا ما زبط، شيل التقييد ورجّع أخبرني.
2. **مفاتيح service account:** **IAM & Admin ← Service Accounts** ← `firebase-adminsdk-…` ← تبويب **Keys**. إذا في أي مفتاح (انعمل وقت الإعداد الأول)، احذفه، لأنه ما في اشي بيستعمله. إذا القائمة فاضية، ما في اشي تعمله.
3. **الصفحة القديمة على claude.ai:** بعد ما ينجح الانتقال، احكيلي «احذف النسخة القديمة» وبحذفها.
4. **Staging:** حسابات الاختبار بمشروع Firebase منفصل (`dukkaneh-staging`). لا تستعمل نفس الحسابات للإنتاج والتجربة كمدراء منصة.
