# الاختبارات (كلها محلية، ما بتلمس الإنتاج)
- `server/test/api.test.mjs` + `staging.test.mjs`: الخادم على Cloudflare محلي (workerd + D1). `cd server && npm i && node --test --test-concurrency=1 test/`
- `server/test/load.mjs 10,50,100,250`: ضغط وتزامن محلي + قياس صفوف D1 لكل طلب → `server/test/load-report.json`
- `tests/test_phase2_e2e.py`: الموقع بوضع API بالمتصفح. قبله: `node server/test/serve-e2e.mjs` (بيكتب /tmp/e2e.json)
- `tests/test_phase1.py`, `test_backup_fb.py`: وضع Firebase مع قاعدة وهمية (`python3 -m http.server 8080` من public)
- `tests/test_legacy.py`: صفحة legacy-backup.html (نسخ Firestore + الرجوع) مع Firestore وهمي
