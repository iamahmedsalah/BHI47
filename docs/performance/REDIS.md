# تشغيل Redis المحلي على الـVPS

## المرحلة الأولى للموقع الحالي

الحاويات api وworker وquiz-worker بتستخدم نفس Redis الداخلي. الكاش له مساحة مفاتيح خاصة `portal:cache:`، ومسح الكاش يسيب طوابير BullMQ وباقي المفاتيح. أول نشر هيبدأ بكاش جديد. المفاتيح القديمة تفضل لحد انتهاء صلاحيتها. راجع المفاتيح القديمة الدائمة قبل أي حذف. ما تستخدمش FLUSHDB أو FLUSHALL.

احتفظ بـ REDIS_PASSWORD وREDIS_URL الحاليين. اسم المضيف جوه Compose هو redis. لو الباسورد فيه رموز خاصة استخدم ترميز URL في الرابط. الإعدادات المقترحة لأول نشر على السيرفر الحالي في .env.prod هي

```dotenv
CACHE_DRIVER=hybrid
REDIS_ALLOW_EXTERNAL=false
REDIS_CACHE_DB=0
REDIS_QUEUE_DB=0
REDIS_METRICS_ENABLED=true
REDIS_METRICS_INTERVAL_SECONDS=15
QUEUE_QUIZ_CONCURRENCY=4
QUEUE_EMAIL_CONCURRENCY=2
QUEUE_NOTIFICATION_CONCURRENCY=1
QUEUE_RAG_CONCURRENCY=1
```

ملف .env.prod.example مخصص للتثبيت الجديد وبيبدأ بـ DB1 للطوابير. لو المتغيرات الخاصة بالقواعد غايبة، التطبيق بيحترم رقم القاعدة في REDIS_URL. في الإنتاج Compose بيفرض REDIS_ALLOW_EXTERNAL=false والـworkers محتاجين Redis. لو المحلي وقع التطبيق مش هيبعت أوامر للخارجي. خارج Compose تفعيل الخارجي محتاج موافقة صريحة بـ REDIS_ALLOW_EXTERNAL=true واختيار العنوان وقت التشغيل، مع أولوية REDIS_URL. الرصد التفصيلي مخصص للمحلي فقط. لو فيه بيئة تانية بتستخدم عنوان خارجي راجعها قبل نشر نفس الكود.

شغّل النشر المعتاد بالكود الجديد الأول. تأكد من صحة العاملين ومن وصول نبضاتهم، وجرب تسليم تجريبي واستلام نتيجته قبل تفعيل QUIZ_ASYNC_GRADING. راجع [خطة تشغيل الامتحانات](QUIZ_BURST.md). الحد الأقصى لكل عامل 1GB و8 اتصالات MongoDB لكل pool افتراضيًا، راجع سعة Atlas المجمعة. Redis يحتفظ بنفس حد 384MB مع noeviction وAOF. القواعد بتشارك الرام ونفس نقطة التعطل. قنوات Pub/Sub بتتفصل باسم البيئة.

## نقل الطوابير خارج وقت الامتحانات

الأوامر دي على الـVPS من جذر المشروع بعد نجاح نشر الإصدار الجديد، في جلسة Bash واحدة. امنع أي نشر متزامن. استخدم وسم الصورة المنشورة فعليًا. أول أمر للجرد فقط.

```bash
export RELEASE_TAG="$(cat .deploy/current-release)"
dc() { docker compose --env-file .env.prod -f docker-compose.prod.yml "$@"; }
queues() { dc run --rm --no-deps -T api node dist/core/redis/queue-migration.js "$@"; }
dc ps
queues inventory
```

1. اقفل دخول الطلبات في نافذة صيانة. أوقف المنتجين، استنى الشغل النشط يخلص، وبعدها أوقف العاملين بشكل منظم. راجع الجرد وتأكد إن DB1 فاضية وإن active يساوي صفر. لو فيه مهام نشطة رجّع العاملين على القاعدة القديمة لحد ما تخلص.
2. خُد نسخة كاملة من Redis في مسار خاص. الملف ممكن يحتوي على بيانات شخصية. احتفظ بنسخة آمنة خارج السيرفر. اختبر استعادة النسخة على Redis معزول قبل النقل. أمر redis-check-rdb يفحص سلامة الملف فقط.

```bash
dc stop api
queues inventory
dc stop worker quiz-worker
queues inventory
umask 077
backup=".deploy/redis-$(date +%Y%m%d-%H%M%S).rdb"
dc exec -T redis redis-cli --rdb /tmp/portal-snapshot.rdb
dc exec -T redis redis-check-rdb /tmp/portal-snapshot.rdb
dc cp redis:/tmp/portal-snapshot.rdb "$backup"
chmod 600 "$backup"
dc exec -T redis rm /tmp/portal-snapshot.rdb
```

3. بعد اختبار النسخة نفّذ النقل مرة واحدة. الأداة مخصصة لـRedis مستقل على نفس المضيف. بترفض النقل مع عملاء تانيين أو أقفال أو وجهة مش فاضية أو أكتر من ١٠ آلاف مفتاح مملوك. بتنقل مفاتيح الطوابير الأربع فقط باستخدام MOVE وبتراجع المفاتيح وأعداد الحالات بعد النقل. لو حصل خطأ وقف وخد جرد للقاعدتين قبل إعادة التشغيل. ما تفترضش إن أي خطأ بيرجع كل الكتابات تلقائيًا.

```bash
queues forward --offline-backup-verified
queues inventory
```

4. اتأكد إن owned في DB0 بقى صفر وطابق المهام المنتظرة والمؤجلة وغيرها مع الجرد السابق. غيّر REDIS_QUEUE_DB في .env.prod إلى 1. سيب REDIS_CACHE_DB=0 وREDIS_URL زي ما هما. طبّق الإعدادات على الثلاث حاويات مع بعض.

```bash
dc up -d --no-build --wait worker quiz-worker api
dc ps
queues inventory
```

5. تأكد من ظهور DB1 للطوابير وDB0 للكاش ومن نبض العاملين في لوحة المدير، وجرب امتحان تجريبي قبل فتح الموقع.
6. للرجوع اقفل استقبال الشغل وكرر خطوات وقف المنتجين والتفريغ والنسخ الاحتياطي على الحالة الحالية. راجع المهام اللي اتنفذت بعد النقل. استخدم `queues reverse --offline-backup-verified` لنقل الحالة الحالية من DB1 إلى DB0 لو مفيش طوابير هناك. راجع الجرد، وارجع REDIS_QUEUE_DB=0 على الكل قبل التشغيل أو الرجوع لإصدار قديم. استعادة نسخة قديمة فوق كتابات جديدة ممكن تكرر إيميلات أو تضيع مهام. عند وجود طوابير في الناحيتين راجع الحالة مع MongoDB قبل أي دمج.

## المتابعة

صفحة Metrics بتعرض بيانات مجمعة للمدير فقط. العينة كل 15 ثانية افتراضيًا، والذاكرة لكل فئة عينة حتى 64 مفتاح في القاعدة كل خمس دقايق وقت الهدوء. استهلاك Redis الكلي من INFO. ذاكرة الاتصالات تشمل مخازن العميل. أزمنة العمليات لآخر 256 قراءة ناجحة لكل عملية في الـAPI. وقت الانتظار محسوب من تاريخ إنشاء المهمة بعد خصم التأخير المعلن. عدادات العامل من بدء العملية. النبضة كل 15 ثانية، متأخرة عند 30 ثانية ومنقطعة عند 60. راقب عمر التسليمات المعلقة قبل زيادة التوازي. زيادة rejected أو evicted تستدعي مراجعة فورية.

التاريخ المحلي في ذاكرة عملية API لآخر 720 عينة لكل مؤشر. الفترات الناقصة ظاهرة في الرسم. واجهات المدير تحت /api/admin/metrics وتشمل redis وredis/history وredis/connections وredis/memory وqueues وworkers. الـscrape من /api/metrics باستخدام METRICS_SCRAPE_SECRET.

## Prometheus وGrafana اختياريين

للتاريخ الطويل ضيف PROMETHEUS_URL=http://prometheus:9090 وPROMETHEUS_JOB=portal في .env.prod وأعد إنشاء api. استخدم METRICS_SCRAPE_SECRET قوي ومتطابق بين API وPrometheus. عيّن GRAFANA_ADMIN_PASSWORD خارج ملف البيئة المشترك بالحاويات. شغّل الخدمات الاختيارية بنفس مشروع Compose. تجنب نشر أي منفذ Redis أو Prometheus.

```bash
read -rsp 'Grafana password ' GRAFANA_ADMIN_PASSWORD
export GRAFANA_ADMIN_PASSWORD
bash deploy/monitoring/container-stats.sh
docker compose --env-file .env.prod -f docker-compose.prod.yml -f deploy/compose.observability.yml up -d prometheus grafana container-stats
unset GRAFANA_ADMIN_PASSWORD
```

شغّل سكريبت container-stats.sh من مؤقت على المضيف كل دقيقة لو محتاج استهلاك الحاويات، وراقب عمر portal_container_sample_seconds. السكريبت بيكتب أرقام مجمعة فقط من docker stats. افتح Grafana من خلال SSH tunnel على 127.0.0.1:3300. تأكد من ظهور up{job="portal"} بقيمة 1، ومراجعة المساحة والذاكرة بعد التشغيل. الاحتفاظ بالسجل محدود بثمان أيام أو 1GB، أيهما يسبق. لوحة الإدارة بتشتغل بدون الخدمات الاختيارية.
