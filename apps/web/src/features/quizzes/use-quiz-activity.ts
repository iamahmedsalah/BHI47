'use client';

import { useCallback, useEffect, useRef } from 'react';
import {
  QUIZ_ACTIVITY_BATCH_SIZE,
  QUIZ_ACTIVITY_KINDS,
  QUIZ_ACTIVITY_MAX_EVENTS,
  type QuizActivityEvent,
  type QuizActivityKind,
} from '@student-portal/shared';
import { sendQuizActivity } from './api';

const storagePrefix = 'quiz-activity:';
const storageLifetimeMs = 24 * 60 * 60_000;
const eventIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const objectIdPattern = /^[a-f\d]{24}$/i;

function readSavedActivity(studentId: string, onlyAttemptId?: string) {
  const batches = new Map<string, { quizId: string; attemptId: string; events: QuizActivityEvent[] }>();
  const prefix = `${storagePrefix}${studentId}:`;
  const expiredBefore = Date.now() - storageLifetimeMs;
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (!key?.startsWith(storagePrefix)) continue;
      const [time, value] = (localStorage.getItem(key) ?? '').split(':');
      if (!(Number(time) > expiredBefore)) {
        localStorage.removeItem(key);
        continue;
      }
      if (!key.startsWith(prefix)) continue;
      const [quizId, attemptId, id] = key.slice(prefix.length).split(':');
      const kind = QUIZ_ACTIVITY_KINDS.find((candidate) => candidate === value);
      if (!kind || !eventIdPattern.test(id) || !objectIdPattern.test(quizId) ||
          !objectIdPattern.test(attemptId) || (onlyAttemptId && onlyAttemptId !== attemptId)) continue;
      const batch = batches.get(attemptId) ?? { quizId, attemptId, events: [] };
      if (batch.events.length < QUIZ_ACTIVITY_MAX_EVENTS) batch.events.push({ id, kind });
      batches.set(attemptId, batch);
    }
  } catch {
    // Storage can be unavailable in private browsing.
  }
  return batches;
}

function forgetSavedActivity(prefix: string, ids: string[]) {
  try {
    for (const id of ids) localStorage.removeItem(prefix + id);
  } catch {
    // The server deduplicates any saved signal replayed later.
  }
}

// The student may return after an automatic submission and be unable to open
// the attempt again. Replay saved observations from the quiz list as well.
export function useQuizActivityRecovery(studentId: string | undefined, takingQuiz: boolean) {
  useEffect(() => {
    if (!studentId || takingQuiz) return;
    const currentStudentId = studentId;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sending = false;
    async function replay() {
      timer = undefined;
      sending = true;
      try {
        let requests = 0;
        for (const { quizId, attemptId, events } of readSavedActivity(currentStudentId).values()) {
          for (let start = 0; start < events.length; start += QUIZ_ACTIVITY_BATCH_SIZE) {
            if (disposed || !navigator.onLine) return;
            if (requests >= 8) {
              timer = setTimeout(replay, 60_000);
              return;
            }
            const batch = events.slice(start, start + QUIZ_ACTIVITY_BATCH_SIZE);
            if (!await sendQuizActivity(quizId, attemptId, batch, false)) return;
            forgetSavedActivity(`${storagePrefix}${currentStudentId}:${quizId}:${attemptId}:`, batch.map(({ id }) => id));
            requests++;
          }
        }
      } catch {
        // A later visit or reconnect can retry without affecting the quiz.
      } finally {
        sending = false;
      }
    }
    const schedule = () => {
      if (!sending && timer === undefined && navigator.onLine) {
        timer = setTimeout(replay, 8_000 + Math.random() * 4_000);
      }
    };
    schedule();
    window.addEventListener('online', schedule);
    return () => {
      disposed = true;
      clearTimeout(timer);
      window.removeEventListener('online', schedule);
    };
  }, [studentId, takingQuiz]);
}

export function useQuizActivity(
  studentId?: string,
  quizId?: string | null,
  attemptId?: string,
  enabled = false,
) {
  const recordCurrent = useRef<((kind: QuizActivityKind) => void) | undefined>(undefined);
  useEffect(() => {
    if (!studentId || !quizId || !attemptId || !enabled) return;
    const currentQuizId = quizId;
    const currentAttemptId = attemptId;
    const prefix = `${storagePrefix}${studentId}:${quizId}:${attemptId}:`;
    const saved = readSavedActivity(studentId, attemptId).get(attemptId)?.events ?? [];
    const pending = new Map(saved.map(({ id, kind }) => [id, kind]));
    let eventCount = 0;
    let disposed = false;
    let sending = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let visibility = document.visibilityState;

    function schedule(delay = 8_000 + Math.random() * 4_000) {
      if (disposed || timer !== undefined || !pending.size || !navigator.onLine) return;
      timer = setTimeout(() => {
        timer = undefined;
        void flush();
      }, delay);
    }

    async function flush(keepalive = false) {
      if ((!keepalive && sending) || !navigator.onLine || !pending.size) return;
      clearTimeout(timer);
      timer = undefined;
      const entries = keepalive
        ? [...pending].slice(-QUIZ_ACTIVITY_BATCH_SIZE)
        : [...pending].slice(0, QUIZ_ACTIVITY_BATCH_SIZE);
      if (!keepalive) sending = true;
      try {
        const accepted = await sendQuizActivity(
          currentQuizId, currentAttemptId, entries.map(([id, kind]) => ({ id, kind })), keepalive,
        );
        if (!accepted) throw new Error('Quiz activity was not accepted');
        failures = 0;
        const ids = entries.map(([id]) => id);
        for (const id of ids) pending.delete(id);
        forgetSavedActivity(prefix, ids);
      } catch {
        failures++;
      } finally {
        if (!keepalive) sending = false;
        if (failures < 3) schedule(failures ? 20_000 + Math.random() * 10_000 : undefined);
      }
    }

    function record(kind: QuizActivityKind) {
      if (pending.size >= QUIZ_ACTIVITY_MAX_EVENTS || eventCount >= QUIZ_ACTIVITY_MAX_EVENTS) return;
      const id = crypto.randomUUID();
      eventCount++;
      pending.set(id, kind);
      try {
        localStorage.setItem(prefix + id, `${Date.now()}:${kind}`);
      } catch {
        // The current page keeps a copy until it can send the event.
      }
      failures = 0;
      schedule();
    }

    const onVisibility = () => {
      const next = document.visibilityState;
      if (next === visibility) return;
      visibility = next;
      if (next === 'hidden') record(navigator.onLine ? 'hidden' : 'hidden_offline');
      else if (next === 'visible') record('visible');
    };
    const onPageHide = (event: PageTransitionEvent) => {
      if (!event.persisted) record(navigator.onLine ? 'pagehide' : 'pagehide_offline');
      void flush(true);
    };
    const onOffline = () => record('offline');
    const onOnline = () => record('online');
    const onKey = (event: KeyboardEvent) => {
      if (event.isTrusted && event.key === 'PrintScreen' && document.visibilityState === 'visible') {
        record('print_screen');
      }
    };
    recordCurrent.current = record;
    schedule();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    window.addEventListener('keyup', onKey);
    return () => {
      recordCurrent.current = undefined;
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('keyup', onKey);
      if (!sending) void flush(true);
    };
  }, [attemptId, enabled, quizId, studentId]);

  return useCallback(() => {
    recordCurrent.current?.(navigator.onLine ? 'dialog_close' : 'dialog_close_offline');
  }, []);
}
