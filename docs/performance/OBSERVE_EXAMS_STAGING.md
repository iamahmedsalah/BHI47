# Login and quiz monitoring

The admin Metrics summary shows request samples, outcomes, p95/p99, and stage timings for sign-in and quiz routes in the selected traffic window. The quiz queue snapshot is live and cached for 30 seconds. Production uses these local metrics. Observe traces use a dedicated staging origin and synthetic accounts.

## Isolated staging setup

1. Create a Nest application and a Browser application in the same Observe staging project. Add the exact staging HTTPS origin to the Browser application's allowed origins. Use a staging checkout, database, Redis, and `.env.prod` with staging-only configuration.
2. Set `CLIENT_URL` to the exact staging origin without a trailing slash. Supply these values through the protected staging environment. Keep the API key pair out of source control and web build arguments.

   ```dotenv
   PORTAL_OBSERVE_ORIGIN=https://exam-staging.example.test
   PORTAL_OBSERVE_RELEASE=<git-commit-sha>
   OBSERVE_APP_KEY=<staging-api-key>
   OBSERVE_APP_SECRET=<staging-api-secret>
   NEXT_PUBLIC_PORTAL_OBSERVE_KEY=<staging-browser-public-key>
   PORTAL_OBSERVE_TRACE_SAMPLE_RATE=1
   NEXT_PUBLIC_PORTAL_OBSERVE_SAMPLE_RATE=1
   ```

3. From the staging checkout, build and run the stack with the overlay.

   ```bash
   docker compose --env-file .env.prod -f docker-compose.prod.yml -f deploy/compose.observe-staging.yml up -d --build
   ```

   The browser sends directly to the Observe collector. A staging `connect-src` directive must allow `https://observe-api.nestjs.com`. Serve Web and `/api` under the same staging origin. Use full sampling for the browser smoke checks, then set both sample rates to `0.05` and rebuild the web image before the instrumented load run.

4. Open **Frontend** and **Traces** in the staging project. Check student sign-in, quiz start, draft save, submit, and a recovered receipt. Inspect the actual joined trace for fixture credentials, answers, raw quiz IDs in browser URLs, and request payloads. The acceptance result requires these values to be absent. Repeat both flows with the collector blocked.

## Compare and roll back

- Compare equal traffic on the same staging data, accounts, hardware, and measurement window with Observe off and on. Omit the overlay, rebuild Web with the default empty Observe arguments, and recreate the API without Observe settings for the baseline or rollback.
- Run `scripts/performance-student-burst.mjs` with its isolated staging settings. Use `PERF_SCENARIO=login` with `PERF_STUDENTS=50` or `1500`. Its synthetic students require `id` and `coldLogin` credentials. Use `PERF_SCENARIO=quiz` with 1,500 fresh attempts and bursts of 30 and 5 seconds. Use a fresh cohort with `PERF_QUIZ_DISCONNECT=1` to verify recovery. Store the fixture outside tracked files.
- Record the generator's schedule lag, API p95/p99, 429/5xx, CPU, and event-loop delay. Require one final submission per eligible attempt and zero missing acknowledged answers. The initial p95 overhead budget is the larger of 5% or 25 ms. Record the 1,500-student gate as pending until there is an actual staging comparison.
