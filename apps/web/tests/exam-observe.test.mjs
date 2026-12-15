import assert from 'node:assert/strict';
import { test } from 'node:test';
import { beginExamSpan, examObserveOptions, registerExamObserver } from '../src/features/observability/exam-observe.ts';

function staging(t, { origin = 'https://exam-staging.example.test', pageOrigin = origin } = {}) {
  const env = {
    NEXT_PUBLIC_PORTAL_OBSERVE_ORIGIN: origin,
    NEXT_PUBLIC_PORTAL_OBSERVE_KEY: 'pk_fixture',
    NEXT_PUBLIC_PORTAL_OBSERVE_RELEASE: 'abcdef1',
  };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { origin: pageOrigin } } });
  t.after(() => { delete globalThis.window; });
}

test('rejects the portal production origin and an unexpected host', (t) => {
  staging(t, { origin: 'https://www.bhi47.app' });
  assert.equal(examObserveOptions(), undefined);
  process.env.NEXT_PUBLIC_PORTAL_OBSERVE_ORIGIN = 'https://exam-staging.example.test';
  assert.equal(examObserveOptions(), undefined);
});

test('keeps only the allowed route, timings and trace fields', (t) => {
  staging(t);
  const options = examObserveOptions();
  assert.ok(options);
  const quizId = '600000000000000000000001';
  const submit = `/api/students/me/quizzes/${quizId}/submit`;
  assert.ok(!options.ignoreUrls[0].test(`https://exam-staging.example.test${submit}`));
  assert.ok(options.ignoreUrls[0].test(`https://elsewhere.example.test${submit}`));
  assert.ok(options.ignoreUrls[0].test(submit.replace('submit', 'activity')));
  const event = options.beforeSend({
    type: 'view',
    view: {
      route: '/:locale/dashboard/quizzes',
      url: '/ar/dashboard/quizzes?studentCode=fixture-secret',
      id: 'trace-1',
      navigation: 'load',
      requests: [
        {
          name: `POST ${submit}`, spanId: 'cross-service-span', duration: 12,
          startOffset: 5, status: 200, propagated: 1, element: 'fixture-secret',
        },
        { name: `POST ${submit.replace('submit', 'activity')}` },
      ],
    },
  });
  assert.equal(event.view.route, '/dashboard/quizzes');
  assert.equal(event.view.url, '/dashboard/quizzes');
  assert.equal(event.view.requests.length, 1);
  assert.equal(event.view.requests[0].name, 'POST /api/students/me/quizzes/:id/submit');
  assert.equal(event.view.requests[0].spanId, 'cross-service-span');
  assert.doesNotMatch(JSON.stringify(event), /fixture-secret|600000000000000000000001/);
  assert.equal(options.beforeSend({ type: 'error', error: { message: 'fixture-secret' } }), null);
  assert.equal(options.viewSampleRate({ route: '/ar/dashboard/results' }), 0);
});

test('a missing or throwing observer leaves the flow callable', () => {
  assert.equal(beginExamSpan('student.login'), undefined);
  registerExamObserver({ startSpan: () => { throw new Error('collector offline'); } });
  assert.equal(beginExamSpan('quiz.start'), undefined);
  registerExamObserver({ startSpan: () => ({
    setTag: () => { throw new Error('transport went away'); },
  }) });
  assert.doesNotThrow(() => beginExamSpan('quiz.submit')?.('confirmed'));
});
