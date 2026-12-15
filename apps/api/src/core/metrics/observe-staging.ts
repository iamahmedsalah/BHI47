import { Logger, Module, type Type } from '@nestjs/common';
import { observeExamRoute, observeStagingOrigin } from '@student-portal/shared';

export async function loadStagingObserve(rootModule: Type<unknown>) {
  const origin = observeStagingOrigin(process.env.PORTAL_OBSERVE_ORIGIN);
  const appKey = process.env.OBSERVE_APP_KEY;
  const appSecret = process.env.OBSERVE_APP_SECRET;
  const release = process.env.PORTAL_OBSERVE_RELEASE;
  const sampleRate = Number(
    process.env.PORTAL_OBSERVE_TRACE_SAMPLE_RATE ?? '1',
  );

  if (
    process.env.NODE_ENV === 'test' ||
    !origin ||
    process.env.CLIENT_URL !== origin ||
    !appKey ||
    !appSecret ||
    !release ||
    !/^[a-f0-9]{7,64}$/i.test(release) ||
    !(sampleRate > 0 && sampleRate <= 1)
  )
    return;

  try {
    const { createObserveModule } = await import('@nestjs/observe');
    const { ObserveModule, ObserveInstrument } = createObserveModule({
      sourceContext: false,
      attachTraceIdToLogs: false,
    });

    @Module({
      imports: [
        ObserveModule.forRoot({
          appKey,
          appSecret,
          serviceId: 'exam-api-staging',
          serviceVersion: release,
          tracesSampleRate: sampleRate,
          runtimeMetrics: false,
          forwardLogs: false,
          outgoing: { http: false, llm: false, database: true },
          http: {
            capture: false,
            queryParamsObfuscateRegex: /.*/,
            ignore: (req: {
              method?: string;
              originalUrl?: string;
              url?: string;
            }) =>
              !observeExamRoute(
                req.method ?? '',
                req.originalUrl ?? req.url ?? '',
              ),
          },
        }),
        rootModule,
      ],
    })
    class StagingObservationModule {}

    return { module: StagingObservationModule, instrument: ObserveInstrument };
  } catch {
    new Logger('ObserveStaging').warn(
      'Observe setup unavailable; starting with local metrics',
    );
  }
}
