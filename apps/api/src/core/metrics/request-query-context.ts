import { AsyncLocalStorage } from 'node:async_hooks';

export type DatabaseStage =
  | 'enrollment.prefetch'
  | 'enrollment.rules'
  | 'enrollment.bulkWrite'
  | 'auth.session'
  | 'auth.user'
  | 'authorization.roles'
  | 'authorization.permissions'
  | 'response.serialization'
  | 'complaints.transformation'
  | 'complaints.page'
  | 'complaints.count'
  | 'complaints.enrichment'
  | 'registration.profile'
  | 'registration.period'
  | 'registration.rule'
  | 'registration.policy'
  | 'registration.term'
  | 'registration.existing'
  | 'registration.advising'
  | 'results.handler'
  | 'results.settings'
  | 'results.profile'
  | 'results.legacy'
  | 'results.releases'
  | 'results.managedScopes'
  | 'results.courses'
  | 'results.visibility'
  | 'syllabi.handler'
  | 'syllabi.profile'
  | 'syllabi.period'
  | 'syllabi.registration'
  | 'syllabi.courses'
  | 'syllabi.hydration'
  | 'auth.login'
  | 'auth.login.settings'
  | 'auth.login.password.queue'
  | 'auth.login.password.compare'
  | 'auth.login.rateLimit'
  | 'auth.login.session.reuse'
  | 'auth.login.session.metadata'
  | 'auth.login.session.geoLookup'
  | 'auth.login.session.upsert'
  | 'auth.login.session.verify'
  | 'auth.login.session.refresh'
  | 'quiz.list.submissions'
  | 'quiz.start.enrollment'
  | 'quiz.start.admission'
  | 'quiz.draft.availability'
  | 'quiz.draft.persist'
  | 'quiz.submit.claim'
  | 'quiz.submit.persist'
  | 'quiz.submit.confirm'
  | 'auth.login.password'
  | 'auth.login.storeSession'
  | 'auth.heartbeat'
  | 'auth.heartbeat.activity'
  | 'auth.heartbeat.touch';

type RequestMarker = 'request.arrival' | 'response.ready' | 'response.finish';

interface RequestSpan {
  id: number;
  parentId?: number;
  stage: DatabaseStage | RequestMarker;
  startMs: number;
  endMs?: number;
}

export interface RequestQueryMetrics {
  requestId: string;
  receivedAt: Date;
  method?: string;
  route?: string;
  count: number;
  durationSeconds: number;
  stages: Map<
    DatabaseStage,
    {
      count: number;
      durationSeconds: number;
      databaseOperations?: number;
      maxOperationsPerInvocation?: number;
    }
  >;
  operations: Map<string, number>;
  fingerprints: Map<string, number>;
  reads: Map<string, Promise<unknown>>;
  timeline?: { start: number; spans: RequestSpan[] };
}

const storage = new AsyncLocalStorage<{
  request: RequestQueryMetrics;
  stage?: DatabaseStage;
  stageQueries?: { count: number };
  spanId?: number;
}>();

export function getRequestQueryContext() {
  return storage.getStore();
}

export function markRequestTiming(
  request: RequestQueryMetrics,
  stage: RequestMarker,
) {
  const trace = request.timeline;
  if (!trace || trace.spans.length >= 52) return;
  trace.spans.push({
    id: trace.spans.length,
    stage,
    startMs: performance.now() - trace.start,
  });
}

function startSpan(
  context: NonNullable<ReturnType<typeof getRequestQueryContext>>,
  stage: DatabaseStage,
) {
  const trace = context.request.timeline;
  if (!trace || trace.spans.length >= 48) return;
  const span: RequestSpan = {
    id: trace.spans.length,
    parentId: context.spanId,
    stage,
    startMs: performance.now() - trace.start,
  };
  trace.spans.push(span);
  return span;
}

export function runWithRequestQueryMetrics<T>(
  requestId: string,
  action: () => T,
): T {
  return storage.run(
    {
      request: {
        requestId,
        receivedAt: new Date(),
        count: 0,
        durationSeconds: 0,
        stages: new Map(),
        operations: new Map(),
        fingerprints: new Map(),
        reads: new Map(),
      },
    },
    action,
  );
}

/** Only immutable reads within this HTTP request. Never a cross-request policy cache. */
export function reuseRequestRead<T>(
  key: string,
  load: () => Promise<T>,
): Promise<T> {
  const reads = storage.getStore()?.request.reads;
  if (!reads) return load();
  const existing = reads.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const pending = load();
  reads.set(key, pending);
  return pending;
}

/** A write in this request must not leave subsequent reads with old auth data. */
export function invalidateRequestRead(key: string) {
  storage.getStore()?.request.reads.delete(key);
}

/** Raw driver operations bypass the Mongoose query hooks. */
export async function measureRawDatabaseOperation<T>(
  operation: string,
  action: () => Promise<T>,
): Promise<T> {
  const context = storage.getStore();
  if (!context) return action();
  const started = performance.now();
  try {
    return await action();
  } finally {
    const { request, stageQueries } = context;
    request.count++;
    request.durationSeconds += (performance.now() - started) / 1000;
    if (stageQueries) stageQueries.count++;
    if (request.operations.has(operation) || request.operations.size < 64) {
      request.operations.set(
        operation,
        (request.operations.get(operation) ?? 0) + 1,
      );
    }
  }
}

export function measureSynchronousStage<T>(
  stage: DatabaseStage,
  action: () => T,
): T {
  const context = storage.getStore();
  if (!context) return action();
  const start = process.hrtime.bigint();
  const span = startSpan(context, stage);
  try {
    return storage.run(
      { ...context, stage, spanId: span?.id ?? context.spanId },
      action,
    );
  } finally {
    if (span) span.endMs = performance.now() - context.request.timeline!.start;
    const previous = context.request.stages.get(stage);
    context.request.stages.set(stage, {
      count: (previous?.count ?? 0) + 1,
      durationSeconds:
        (previous?.durationSeconds ?? 0) +
        Number(process.hrtime.bigint() - start) / 1e9,
    });
  }
}

export async function measureDatabaseStage<T>(
  stage: DatabaseStage,
  action: () => PromiseLike<T>,
): Promise<T> {
  const context = storage.getStore();
  if (!context) return action();
  const start = process.hrtime.bigint();
  const span = startSpan(context, stage);
  const stageQueries = { count: 0 };
  try {
    // Mongoose queries are lazy thenables: execute/await them inside the stage,
    // rather than returning them and letting the caller's context execute them.
    return await storage.run(
      { ...context, stage, stageQueries, spanId: span?.id ?? context.spanId },
      async () => await action(),
    );
  } finally {
    if (span) span.endMs = performance.now() - context.request.timeline!.start;
    const previous = context.request.stages.get(stage);
    context.request.stages.set(stage, {
      count: (previous?.count ?? 0) + 1,
      databaseOperations:
        (previous?.databaseOperations ?? 0) + stageQueries.count,
      maxOperationsPerInvocation: Math.max(
        previous?.maxOperationsPerInvocation ?? 0,
        stageQueries.count,
      ),
      durationSeconds:
        (previous?.durationSeconds ?? 0) +
        Number(process.hrtime.bigint() - start) / 1e9,
    });
  }
}
