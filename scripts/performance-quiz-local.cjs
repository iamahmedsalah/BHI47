// Isolated service benchmark, never use application connection settings.
// Run after building apps/api and starting docker-compose.test.yml.
const mode = process.argv[2];
if (!["sync", "async", "batch"].includes(mode))
  throw Error("Choose sync, async or batch");
const asyncGrading = mode !== "sync";
process.env.NODE_ENV = "test";
process.env.REDIS_URL = "redis://127.0.0.1:63791/13";
process.env.REDIS_QUEUE_DB = "13";
process.env.REDIS_CACHE_DB = "13";
process.env.REDIS_METRICS_ENABLED = String(process.argv.includes("--monitor"));
delete process.env.WORKER_ROLE;
process.env.QUEUE_QUIZ_CONCURRENCY = "4";
process.env.QUIZ_BATCH_ADMISSION = String(mode === "batch");
process.env.QUIZ_ASYNC_GRADING = String(asyncGrading);
const { createRequire } = require("node:module");
const req = createRequire(
  require("node:path").resolve(__dirname, "..") + "/apps/api/package.json",
);
const m = req("mongoose"),
  { ObjectId } = m.Types,
  { randomUUID } = require("node:crypto");
const { QueueService } = req("./dist/core/queues/queue.service");
const { QuizzesService } = req("./dist/modules/quizzes/quizzes.service");
const { setTimeout: wait } = require("node:timers/promises");
async function main() {
  const N = 1500;
  const db = await m
    .createConnection("mongodb://127.0.0.1:27019/student-portal-burst-e2e", {
      autoIndex: false,
      autoCreate: false,
      maxPoolSize: 50,
    })
    .asPromise();
  const prefix = "benchmark-" + randomUUID();
  process.env.QUEUE_TEST_PREFIX = prefix;
  const queue = new QueueService(),
    qid = new ObjectId(),
    cid = new ObjectId(),
    code = "B" + String(cid).slice(-9).toUpperCase();
  const { RedisMonitor } = req("./dist/core/redis/redis-monitor.service");
  const { MetricsService } = req("./dist/core/metrics/metrics.service");
  const metrics = new MetricsService();
  const monitor = new RedisMonitor(metrics, queue);
  monitor.onModuleInit();
  const ids = Array.from({ length: N }, () => new ObjectId()),
    clients = ids.map(() => randomUUID());
  const [Q, S, A, C, R, P] = [
    ["Quiz", "quizzes/quiz"],
    ["QuizSubmission", "quizzes/quiz-submission"],
    ["QuizAttempt", "quizzes/quiz-attempt"],
    ["Course", "courses/course"],
    ["CourseRegistration", "registrations/course-registration"],
    ["StudentProfile", "students/student-profile"],
  ].map(([name, path]) => {
    const [mod, file] = path.split("/");
    return db.model(
      name,
      req("./dist/modules/" + mod + "/schemas/" + file + ".schema")[
        name + "Schema"
      ],
    );
  });
  let tx = 0,
    retry = 0;
  const obs = {
    quizAdmissionTransactions: {
      inc: ({ kind }) => {
        tx++;
        if (kind === "retry") retry++;
      },
    },
    updateActiveQuizAttempts() {},
    recordQuizSubmission() {},
  };
  const service = new QuizzesService(
    Q,
    S,
    A,
    C,
    R,
    P,
    null,
    null,
    null,
    obs,
    null,
    queue,
  );
  const q = String(qid),
    answers = [{ questionId: "q1", selectedOptionIndex: 1 }];
  async function phase(label, secs, fn) {
    const t = performance.now();
    const all = await Promise.allSettled(
      ids.map(async (id, i) => {
        const at = t + (secs * 1000 * i) / N;
        await wait(Math.max(0, at - performance.now()));
        const result = await fn(String(id), clients[i]);
        if (!result) throw Error("unexpected result");
        return performance.now() - at;
      }),
    );
    const good = all
      .filter((a) => a.status === "fulfilled")
      .map((a) => a.value)
      .sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        label,
        n: good.length,
        p95: Math.round(good[Math.ceil(good.length * 0.95) - 1]),
        p99: Math.round(good[Math.ceil(good.length * 0.99) - 1]),
        tx,
        retry,
      }),
    );
    if (good.length !== N)
      throw Error(
        "failure " + all.find((a) => a.status === "rejected").reason.message,
      );
  }
  try {
    await Promise.all(
      [Q, S, A, R, P, C].map(async (M) => {
        await M.createCollection();
        await M.createIndexes();
      }),
    );
    await Q.create({
      _id: qid,
      title: "Synthetic",
      courseId: cid,
      courseCode: code,
      courseName: "Test",
      creatorId: new ObjectId(),
      isPublished: true,
      endsAt: new Date(Date.now() + 300000),
      totalMarks: 1,
      passingMarks: 1,
      questions: [
        {
          id: "q1",
          text: "Select",
          type: "mcq",
          options: ["a", "b"],
          correctOptionIndex: 1,
          points: 1,
        },
      ],
    });
    await C.collection.insertOne({
      _id: cid,
      isActive: true,
      code,
      name: "Test",
    });
    await R.collection.insertMany(
      ids.map((studentId) => ({
        studentId,
        courses: [code],
        status: "approved",
        createdAt: new Date(),
      })),
    );
    service.registerQueueWorker();
    await phase(
      "start",
      30,
      async (id, client) =>
        (await service.startQuizAttempt(q, id, client, undefined, 2)).attemptId,
    );
    await phase(
      "draft",
      5,
      async (id, clientId) =>
        (
          await service.saveDraft(q, id, {
            clientId,
            draftRevision: 1,
            answers,
          })
        ).success,
    );
    await phase("submit", 5, async (id, clientId) => {
      const response = await service.submitQuiz(
        q,
        id,
        { clientId, draftRevision: 1, answers },
        new Date(),
        true,
      );
      return asyncGrading
        ? response.state === "processing"
        : response.submittedAt;
    });
    const end = Date.now();
    while (
      Date.now() - end < 120000 &&
      (await A.countDocuments({ quizId: qid, status: "in_progress" }))
    )
      await wait(500);
    const counts = {
      submissions: await S.countDocuments({ quizId: qid }),
      correct: await S.countDocuments({ quizId: qid, score: 1 }),
      final: await A.countDocuments({ quizId: qid, status: "submitted" }),
    };
    console.log(
      JSON.stringify({
        msAfterLastResponse: Date.now() - end,
        ...counts,
        monitor: monitor.read().state,
        events: queue.eventCounts(),
      }),
    );
    if (Object.values(counts).some((count) => count !== N))
      throw Error("Incomplete or incorrect submissions");
  } finally {
    monitor.onModuleDestroy();
    metrics.onModuleDestroy();
    metrics.getRegistry().clear();
    await queue.onApplicationShutdown();
    const { Redis } = req("ioredis");
    const redis = new Redis("redis://127.0.0.1:63791/13", {
      maxRetriesPerRequest: 0,
    });
    try {
      let cursor = "0";
      do {
        const [next, keys] = await redis.scan(
          cursor,
          "MATCH",
          prefix + ":*",
          "COUNT",
          250,
        );
        if (keys.length) await redis.unlink(...keys);
        cursor = next;
      } while (cursor !== "0");
    } finally {
      redis.disconnect();
    }
    await Promise.all([
      A.deleteMany({ quizId: qid }),
      S.deleteMany({ quizId: qid }),
      Q.deleteOne({ _id: qid }),
      C.deleteOne({ _id: cid }),
      R.deleteMany({ studentId: { $in: ids } }),
    ]);
    await db.close();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
