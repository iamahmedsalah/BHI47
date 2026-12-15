# Quiz admission and submission rollout

## Run locally

Build the API and start the isolated test services with `pnpm --filter @student-portal/api run build` and `pnpm run test:services`. Run the following commands one at a time.

```sh
node scripts/performance-quiz-local.cjs sync
node scripts/performance-quiz-local.cjs async
node scripts/performance-quiz-local.cjs batch
```

Each run uses the local replica set on port 27019 and the local test Redis database 13 on port 63791. It creates a new single-question quiz and 1,500 synthetic registrations, then removes the generated MongoDB data. Every run uses a unique BullMQ prefix and removes its own keys on completion. Append `--monitor` to enable the Redis sampler for comparison. The producer and one worker with concurrency four share a process. Starts span 30 seconds, drafts and submissions span five seconds each. Latency includes scheduling delay. The final counts must all equal 1,500. Only the last mode enables admission batching. This microbenchmark excludes HTTP, login, middleware, the browser, background polling, and external service latency.

## Staging and rollout

1. Check that the API and workers use the same database and Redis configuration. The production Compose file also defines a Redis service. Verify the effective URLs without printing credentials. Run `node scripts/performance-dependency-latency.mjs` from the API host using explicit environment variables. Check the provider regions, connection quotas and operation limits in their consoles.
2. Run `node scripts/performance-query-plans.mjs` with `MONGODB_URI`, a representative `PERF_STUDENT_ID` and comma-separated `PERF_QUIZ_IDS`. Check the returned index keys and options against the deployment logs for errors 85 and 86. Verify unique quiz/student indexes on attempts and submissions, and compare documents examined to returned rows. No automatic index replacement is included.
3. Deploy the compatible API, web client and worker together with the new flags off. The production manifest runs both `worker` and `quiz-worker` with local Redis. Follow [Redis rollout](REDIS.md) before changing databases. Ensure both stay healthy. The quiz role owns grading, timeout handling and recovery. Other work stays with the general role. Verify combined database pool sizes before increasing concurrency.
4. Enable `QUIZ_ASYNC_GRADING=true` on the API only after a synthetic submission is processed by the worker. Clients request `?receipt=1` on submit and receipt reads. HTTP 202 acknowledges a majority-confirmed write. The processing response carries the attempt ID and submission time. Refresh the receipt on a student event or staggered retry until processing ends. The normal response still enforces result and review release rules. Older clients grade synchronously.
5. Test `QUIZ_BATCH_ADMISSION=true` separately. This adds a collection window of up to 20 ms before the first transaction. Enable it only if start latency and retry counts justify the tradeoff. Test `QUIZ_EXPORT_WORKER=true` independently for XLSX generation on a separate thread in the compiled API.
6. Roll back by disabling the flags. Keep a compatible worker running until pending submissions reach zero. No schema migration is required.

## Acceptance

Use an isolated staging environment and a fresh synthetic quiz per run. Follow the existing student burst fixture format. Set `PERF_ENVIRONMENT=isolated-staging`, `PERF_BASE_URL` ending in `/api`, `PERF_FIXTURE`, `PERF_SCENARIO=quiz`, `PERF_STUDENTS=1500` and `PERF_BURST_SECONDS=5`, then run `node scripts/performance-student-burst.mjs`. Keep credentials out of the repository. Use identical load settings for both builds.

- Use `PERF_QUIZ_RECEIPTS=1` to require HTTP 202 and verify that every receipt becomes final with the same submission time within 120 seconds. With this option off the script expects synchronous grading.
- Use `PERF_QUIZ_COLD_LOGINS=0` for warm sessions and repeat with 300 cold logins. The first 300 entries need distinct synthetic `coldLogin.studentCode` and `coldLogin.password` values. The other entries need authenticated cookies and CSRF tokens. Verify login P95 separately. The mixed start phase includes login time.
- Repeat with `PERF_QUIZ_DISCONNECT=1` for 5% disconnected clients. Repeat a worker restart and a temporary queue outage on isolated services. Check that captured answers survive and no additional submission is created on retry.
- Target P95 below 1,500 ms for login, 2,000 ms for start, 500 ms for draft and 750 ms for durable receipt. Verify zero lost and duplicate submissions against MongoDB. Compare P99, generator lag, failures, queue age, pending grading age, pool wait and `student_portal_quiz_admission_transactions_total` by kind.
- If Redis is unavailable the worker can finish stale captures from MongoDB directly. It scans every 15 seconds, handling captures at least 30 seconds old and expired attempts after the existing grace period. Investigate a growing queue, pending age above 120 seconds or repeated recovery errors before increasing load.
