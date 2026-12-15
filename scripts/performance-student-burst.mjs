import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { setTimeout as wait } from "node:timers/promises";

const { PERF_ENVIRONMENT, PERF_BASE_URL, PERF_FIXTURE, PERF_SCENARIO } = process.env;
if (PERF_ENVIRONMENT !== "isolated-staging" || !PERF_FIXTURE || !PERF_BASE_URL) {
  throw new Error("Set PERF_ENVIRONMENT=isolated-staging, PERF_BASE_URL and PERF_FIXTURE.");
}
const base = new URL(PERF_BASE_URL);
if (
  !["http:", "https:"].includes(base.protocol) ||
  base.username || base.password || base.search || base.hash ||
  ["bhi47.app", "www.bhi47.app"].includes(base.hostname.toLowerCase().replace(/\.$/, "")) ||
  base.pathname.replace(/\/$/, "") !== "/api"
) throw new Error("Use the isolated staging API base, ending in /api.");

const quiz = PERF_SCENARIO === "quiz";
const login = PERF_SCENARIO === "login";
const coldCount = quiz ? Number(process.env.PERF_QUIZ_COLD_LOGINS ?? 0) : 0;
const receipts = quiz && process.env.PERF_QUIZ_RECEIPTS === "1";
const baseline = process.env.PERF_BASELINE === "1";
if (!quiz && !login && PERF_SCENARIO !== "results") throw new Error("Choose login, quiz or results.");
const expected = login ? [50, 1500] : quiz ? [1500] : [5000, 6000];
const count = Number(process.env.PERF_STUDENTS ?? expected[0]);
const windowSeconds = Number(process.env.PERF_BURST_SECONDS ?? (quiz || login ? 30 : 5));
if (!expected.includes(count) || ![5, 30].includes(windowSeconds)) {
  throw new Error("Choose 50/1500 login accounts, 1500 quiz students, or 5000/6000 results students, and a 5s or 30s burst.");
}
const fixture = JSON.parse(await readFile(PERF_FIXTURE, "utf8"));
if (fixture.kind !== "synthetic-student-sessions" || fixture.origin !== base.origin) {
  throw new Error("The fixture must identify this isolated staging origin and synthetic sessions.");
}
const students = fixture.students?.slice(0, count);
if (
  students?.length !== count ||
  students.some((student) => typeof student.id !== "string" || !student.id) ||
  new Set(students.map(({ id }) => id)).size !== count
) throw new Error("Supply a distinct synthetic account per student.");
if (!Number.isInteger(coldCount) || coldCount < 0 || coldCount > count)
  throw new Error("Invalid cold-login sample size.");
const cold = students.slice(0, login ? count : coldCount);
const warm = students.slice(cold.length);
if (cold.some(({ coldLogin }) => typeof coldLogin?.studentCode !== "string" || !coldLogin.studentCode ||
    typeof coldLogin.password !== "string" || !coldLogin.password) ||
    new Set(cold.map(({ coldLogin }) => coldLogin.studentCode)).size !== cold.length) {
  throw new Error("Each synthetic login account needs its own student code and password.");
} else if (
  warm.some(({ cookie, csrfToken, resultKey, blockedReason }) =>
    typeof cookie !== "string" || !cookie || (quiz ? !csrfToken : !resultKey && !blockedReason)) ||
  new Set(warm.map(({ cookie }) => cookie)).size !== warm.length
) throw new Error("Supply a distinct authenticated session per student.");

const root = base.href.replace(/\/$/, "");
async function request(student, path, body, signal) {
  const headers = { origin: base.origin };
  if (student.cookie) headers.cookie = student.cookie;
  if (student.csrfToken) headers["x-csrf-token"] = student.csrfToken;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(root + path, {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
  });
  const payload = await response.json().catch(() => null);
  return {
    status: response.status,
    data: payload?.data ?? payload,
    cachePolicy: response.headers.get("cache-control"),
    cookies: response.headers.getSetCookie(),
  };
}

function percentile(sorted, value) {
  return Math.round(sorted[Math.ceil(sorted.length * value) - 1] ?? 0);
}

async function phase(label, entries, spanMs, run) {
  const beginning = performance.now() + 1000;
  const samples = await Promise.all(entries.map(async (item, index) => {
    const scheduled = beginning + (index * spanMs) / entries.length;
    await wait(Math.max(0, scheduled - performance.now()));
    const started = performance.now();
    let status = "network";
    let ok = false;
    try {
      ({ status, ok } = await run(item));
    } catch {
      // A transport error stays in the latency and failure counts.
    }
    return { status, ok, duration: performance.now() - scheduled, injectionLag: started - scheduled };
  }));
  const latencies = samples.map(({ duration }) => duration).sort((a, b) => a - b);
  const lags = samples.map(({ injectionLag }) => injectionLag).sort((a, b) => a - b);
  console.log(JSON.stringify({
    phase: label,
    attempts: samples.length,
    failures: samples.filter(({ ok }) => !ok).length,
    statuses: Object.fromEntries([...new Set(samples.map(({ status }) => status))]
      .map((status) => [status, samples.filter((sample) => sample.status === status).length])),
    p50Ms: percentile(latencies, 0.50),
    p95Ms: percentile(latencies, 0.95),
    p99Ms: percentile(latencies, 0.99),
    generatorLagP99Ms: percentile(lags, 0.99),
  }));
  if (samples.some(({ ok }) => !ok)) process.exitCode = 1;
}

const burst = windowSeconds * 1000;
if (login) {
  await phase("student-login", students, burst, async (student) => {
    const { studentCode, password } = student.coldLogin;
    const { status, data, cookies } = await request({}, "/auth/student/login", { studentCode, password });
    return {
      status,
      ok: status === 200 && String(data?.user?._id) === student.id &&
        cookies.some((cookie) => cookie.startsWith("access_token=")),
    };
  });
} else if (!quiz) {
  const published = students.filter(({ blockedReason }) => !blockedReason);
  const blocked = students.filter(({ blockedReason }) => blockedReason);
  const resultIds = published.flatMap(({ resultKey, resultKeys }) => [...new Set([resultKey, ...(resultKeys ?? [])])]);
  if (!published.length || new Set(resultIds).size !== resultIds.length || !blocked.length ||
      blocked.some(({ blockedReason }) => !["tuition_blocked", "student_blocked"].includes(blockedReason))) {
    throw new Error("Supply distinct owned result IDs and a sample of blocked accounts.");
  }
  const cold = students.filter(({ coldLogin }) => coldLogin);
  if (!cold.length || cold.some(({ coldLogin }) => !coldLogin.studentCode || !coldLogin.password)) {
    throw new Error("Supply credentials only for the synthetic cold-login sample.");
  }
  async function checkResult(student) {
    const { status, data, cachePolicy } = await request(student, "/students/me/results-page");
    const policy = cachePolicy?.toLowerCase().split(",").map((value) => value.trim());
    const rowIds = Array.isArray(data?.results) ? data.results.map((row) => String(row._id)) : [];
    const allowed = [student.resultKey, ...(student.resultKeys ?? [])];
    const contentOK = student.blockedReason
      ? data?.status?.isOpen === false && data.status.reason === student.blockedReason &&
        Array.isArray(data.results) && !rowIds.length && data.academic === null
      : data?.status?.isOpen === true && rowIds.includes(student.resultKey) &&
        rowIds.every((rowId) => allowed.includes(rowId));
    return { status, ok: status === 200 && policy?.includes("private") && policy.includes("no-store") && contentOK };
  }
  await Promise.all([
    phase("all-level-results", published, burst, checkResult),
    phase("blocked-results", blocked, burst, checkResult),
    phase("cold-login-and-result", cold, burst, async (student) => {
      const { status, data, cookies } = await request({}, "/auth/student/login", student.coldLogin);
      const cookie = cookies.map((value) => value.split(";")[0]).join("; ");
      if (status !== 200 || String(data?.user?._id) !== student.id || !cookie) return { status, ok: false };
      return checkResult({ ...student, cookie });
    }),
  ]);
  await wait(45_000);
  await phase("staggered-result-status", students, 15_000, async (student) => {
    const { status, data } = await request(student, "/students/me/results-window");
    const visible = student.blockedReason
      ? data?.isOpen === false && data.reason === student.blockedReason
      : data?.isOpen === true;
    return { status, ok: status === 200 && visible && Boolean(data.visibilityVersion) };
  });
} else {
  if (!/^[a-f\d]{24}$/i.test(fixture.quizId)) throw new Error("Supply the synthetic quiz ID.");
  const route = "/students/me/quizzes/" + fixture.quizId;
  const disconnect = process.env.PERF_QUIZ_DISCONNECT === "1";
  const attempts = new Map();
  const coldSet = new Set(cold);
  const signIns = [];
  await phase("quiz-start", students, 30_000, async (student) => {
    if (coldSet.has(student)) {
      const started = performance.now();
      const { studentCode, password } = student.coldLogin;
      const auth = await request({}, "/auth/student/login", { studentCode, password });
      signIns.push(performance.now() - started);
      const tokens = auth.cookies.map((cookie) => cookie.split(";")[0]);
      student.cookie = tokens.join("; ");
      student.csrfToken = tokens.find((token) => token.startsWith("csrf_token="))?.slice(11);
      if (auth.status !== 200 || String(auth.data?.user?._id) !== student.id ||
          !student.csrfToken || !tokens.some((token) => token.startsWith("access_token=")))
        return { status: auth.status, ok: false };
    }
    const clientId = randomUUID();
    const { status, data } = await request(student, route + "/start", { clientId, attemptProtocol: 2 });
    if (status < 200 || status >= 300 || !data?.quiz?.questions?.length) return { status, ok: false };
    const answers = data.quiz.questions.map(({ id, options }, index) => ({
      questionId: id,
      selectedOptionIndex: (index + Number(student.answerOffset ?? 0)) % Math.max(1, options.length),
    }));
    attempts.set(student.id, {
      answers,
      attemptId: data.attemptId,
      startedAt: data.startedAt,
      expiresAt: Date.parse(data.expiresAt),
      revision: data.draftRevision ?? 0,
      clientId,
    });
    return { status, ok: !data.isResumed };
  });
  if (signIns.length) console.log(JSON.stringify({
    phase: "quiz-cold-login", attempts: signIns.length, p95Ms: percentile(signIns.sort((a,b) => a-b), 0.95),
  }));
  if (attempts.size !== count || process.exitCode) throw new Error("Use a fresh quiz attempt for every student.");

  const disconnected = disconnect ? students.filter((_, index) => index % 20 === 0) : [];
  const online = disconnect ? students.filter((_, index) => index % 20 !== 0) : students;
  const expiryTimes = Array.from(attempts.values(), ({ expiresAt }) => expiresAt);
  const earliest = Math.min(...expiryTimes);
  if (!Number.isFinite(earliest) || earliest < Date.now() + burst + 25_000) {
    throw new Error("The synthetic quiz needs a longer duration for draft and submit bursts.");
  }

  const submitted = new Map();
  let gradingDeadline;
  const stopBackground = new AbortController();
  const backgroundStats = new Map();
  async function repeat(label, milliseconds, entries, action) {
    const stats = { attempts: 0, failures: 0, maxLagMs: 0 };
    backgroundStats.set(label, stats);
    await Promise.all(entries.map(async (student, index) => {
      let next = performance.now() + index * milliseconds(student) / entries.length;
      while (!stopBackground.signal.aborted) {
        try {
          await wait(Math.max(0, next - performance.now()), undefined, { signal: stopBackground.signal });
        } catch {
          break;
        }
        const lag = performance.now() - next;
        stats.maxLagMs = Math.max(stats.maxLagMs, Math.round(lag));
        try {
          const ok = await action(student, stopBackground.signal);
          if (ok !== null) stats.attempts++;
          if (ok === false) stats.failures++;
        } catch {
          if (!stopBackground.signal.aborted) {
            stats.attempts++;
            stats.failures++;
          }
        }
        next = Math.max(next + milliseconds(student), performance.now());
      }
    }));
  }

  // Stable mix of visible/hidden tabs and fixed intervals for repeatable A/B runs.
  const hidden = new Set(students.filter((_, index) => index % 5 === 1));
  const visible = online.filter((student) => !hidden.has(student));
  const intervalById = new Map(students.map(({ id }, i) => [id, baseline ? 5000 : 15_000 + i % 6 * 1000]));
  const presenceConfirmed = new Map();
  const background = [
    repeat('attempt-status', (student) => intervalById.get(student.id), baseline ? online : visible, async (student, signal) => {
      const query = new URLSearchParams({ clientId: attempts.get(student.id).clientId });
      const { status } = await request(student, route + "/attempt-status?" + query, undefined, signal);
      return status === 200;
    }),
    repeat('heartbeat', () => 120_000, visible, async (student, signal) => {
      const sentAt = performance.now();
      const body = { route: "/dashboard/quizzes", ...(baseline ? {} : { visible: true }) };
      const { status, data } = await request(student, "/auth/heartbeat", body, signal);
      if (status === 200 && data?.presenceRecordedAt) presenceConfirmed.set(student.id, sentAt);
      return status === 200 && Boolean(data?.session?.idleExpiresAt);
    }),
    repeat('presence-fallback', () => 30_000, visible, async (student, signal) => {
      if (performance.now() - (presenceConfirmed.get(student.id) ?? -Infinity) < 30_000) return null;
      return (await request(student, "/auth/presence", {}, signal)).status === 204;
    }),
  ];
  try {
    for (let round = 0; round < 3; round++) {
      await phase("quiz-draft-" + (round + 1), students, 5_000, async (student) => {
        const attempt = attempts.get(student.id);
        const body = {
          answers: attempt.answers.slice(0, round === 2 ? attempt.answers.length : round + 1),
          clientId: attempt.clientId,
          draftRevision: ++attempt.revision,
        };
        const { status, data } = await request(student, route + "/save-draft", body);
        return { status, ok: status >= 200 && status < 300 && data?.success === true };
      });
    }
    if (process.exitCode) throw new Error("The synthetic draft phase failed.");
    await wait(Math.max(0, earliest - Date.now() - burst - 3000));
    await phase("quiz-submit", online, burst, async (student) => {
      const { answers, startedAt, revision, clientId } = attempts.get(student.id);
      const { status, data } = await request(student, route + (receipts ? "/submit?receipt=1" : "/submit"), {
        answers, startedAt, clientId, draftRevision: revision,
      });
      const ok = Boolean(data?.submittedAt) && (receipts
        ? status === 202 && data.state === "processing" && data.attemptId === attempts.get(student.id).attemptId &&
          data.score === undefined && data.answers === undefined
        : status >= 200 && status < 300 && status !== 202);
      if (ok) submitted.set(student.id, data.submittedAt);
      return { status, ok };
    });
    gradingDeadline = Date.now() + 120_000;
  } finally {
    stopBackground.abort();
    await Promise.all(background);
    for (const [phase, stats] of backgroundStats) {
      console.log(JSON.stringify({ phase, ...stats }));
      if (stats.failures > 0) process.exitCode = 1;
    }
  }

  if (receipts && submitted.size) {
    let pending = online.filter((student) => submitted.has(student.id));
    while (pending.length && Date.now() + 10_000 < gradingDeadline) {
      const round = pending;
      pending = [];
      await Promise.all(round.map(async (student, index) => {
        await wait(index * 8_000 / round.length);
        try {
          const { status, data } = await request(student, route + "/submission?receipt=1", undefined,
            AbortSignal.timeout(Math.max(1, gradingDeadline - Date.now())));
          if (status === 200 && data?.state !== "processing" && data?.submittedAt === submitted.get(student.id)) return;
        } catch { /* Verify unresolved receipts again before the deadline. */ }
        pending.push(student);
      }));
      if (pending.length) await wait(2_000);
    }
    console.log(JSON.stringify({ phase: "quiz-grading", pending: pending.length, elapsedMs: Date.now() - gradingDeadline + 120_000 }));
    if (pending.length) process.exitCode = 1;
  }
  if (disconnect) {
    const lastExpiry = Math.max(...expiryTimes);
    await wait(Math.max(0, lastExpiry + 60_000 - Date.now()));
    await phase("quiz-disconnected-receipt", disconnected, 8_000, async (student) => {
      const { status, data } = await request(student, route + "/submission");
      return { status, ok: status === 200 && Boolean(data?.submittedAt) };
    });
  }
}
