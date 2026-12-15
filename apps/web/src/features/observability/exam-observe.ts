'use client';

import type { Observe, ObserveOptions } from '@nestjs/observe-browser';
import { OBSERVE_EXAM_ROUTES, observeExamRoute, observeStagingOrigin } from '@student-portal/shared';

const spanNames = ['student.login', 'quiz.start', 'quiz.submit'] as const;
type ExamSpanName = (typeof spanNames)[number];
export type ExamSpanOutcome = 'ready' | 'rejected' | 'confirmed' | 'recovered' | 'unconfirmed' | 'cancelled';

let observer: Observe | undefined;

function examPage(path: string) {
  const route = path.split(/[?#]/, 1)[0].replace(/^\/(?:ar|en|:locale)(?=\/)/, '');
  if (route === '/login/student' || route === '/dashboard/quizzes') return route;
}

function escapeRegex(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isExamObservePageEnabled() {
  const origin = observeStagingOrigin(process.env.NEXT_PUBLIC_PORTAL_OBSERVE_ORIGIN);
  return typeof window !== 'undefined' && Boolean(
    origin && window.location.origin === origin && process.env.NEXT_PUBLIC_PORTAL_OBSERVE_KEY?.startsWith('pk_'),
  );
}

export function examObserveOptions(): ObserveOptions | undefined {
  const publicKey = process.env.NEXT_PUBLIC_PORTAL_OBSERVE_KEY;
  const release = process.env.NEXT_PUBLIC_PORTAL_OBSERVE_RELEASE;
  const sampleRate = Number(process.env.NEXT_PUBLIC_PORTAL_OBSERVE_SAMPLE_RATE ?? '1');
  if (!isExamObservePageEnabled() || !publicKey || !release || !/^[a-f0-9]{7,64}$/i.test(release) ||
      !(sampleRate > 0 && sampleRate <= 1)) return;

  const paths = OBSERVE_EXAM_ROUTES.map((route) =>
    escapeRegex(route.split(' ')[1]).replaceAll(':id', '[a-fA-F0-9]{24}'),
  ).join('|');
  const origin = escapeRegex(window.location.origin);
  return {
    publicKey,
    release,
    environment: 'staging',
    sampleRate,
    viewSampleRate: ({ route }) => examPage(route) ? 1 : 0,
    viewOnReturn: false,
    ignoreUrls: [new RegExp(`^(?!(?:${origin})?(?:${paths})(?:[?#]|$))`)],
    errorSampleRate: 0,
    breadcrumbs: false,
    attribution: false,
    assets: false,
    integrations: [],
    openTelemetry: 'off',
    beforeSend(event) {
      if (event.type !== 'view') return null;
      const route = examPage(event.view.route);
      if (!route) return null;
      const { id, startedAt, navigation, vitals, loadTime, requestTime, requests } = event.view;
      return {
        type: 'view',
        view: {
          id, route, url: route, startedAt, navigation, vitals, loadTime, requestTime,
          requests: requests?.flatMap(({ name, spanId, startOffset, duration, status, propagated, traceId }) => {
            const separator = name.indexOf(' ');
            if (separator < 0) return [];
            const method = name.slice(0, separator);
            const safeName = observeExamRoute(method, name.slice(separator + 1));
            return safeName ? [{ name: safeName, method, spanId, startOffset, duration, status, propagated, traceId }] : [];
          }),
        },
      };
    },
    beforeSendSpan(span) {
      const route = examPage(span.route);
      return route && spanNames.some((name) => name === span.name) ? { ...span, route } : null;
    },
  };
}

export function registerExamObserver(sdk: Observe) {
  observer = sdk;
}

export function beginExamSpan(name: ExamSpanName) {
  try {
    const span = observer?.startSpan(name, { op: 'exam.flow' });
    if (span) return (outcome: ExamSpanOutcome) => {
      try {
        span.setTag('outcome', outcome);
        if (outcome === 'unconfirmed') span.fail();
        span.end();
      } catch {
        // A diagnostic span has no effect on authentication or submission.
      }
    };
  } catch {
    // The application continues when the SDK cannot start a span.
  }
  return undefined;
}
