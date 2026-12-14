"use client";

import { useCallback, useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import api from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import { useRealtime } from "@/hooks/use-realtime";

export interface PresenceSummary {
  totalActive: number;
  onlineNow: number;
  onlineStudents: number;
  totalStudents: number;
  onlineStaff: number;
  totalStaff: number;
}

const summaryParams = { summaryOnly: true };
const summaryKey = queryKeys.students.activeSessions(summaryParams);

export function usePresenceSummary(enabled: boolean) {
  const queryClient = useQueryClient();
  useRealtime(enabled ? "presence" : null, () => {
    void queryClient.invalidateQueries({ queryKey: summaryKey, exact: true });
  });
  return useQuery({
    queryKey: summaryKey,
    enabled,
    queryFn: async ({ signal }) =>
      (
        await api.get<{ summary: PresenceSummary }>(
          "/admin/students/active-sessions",
          { params: summaryParams, signal },
        )
      ).data.summary,
    // Reconcile leases that expire without a logout event.
    refetchInterval: 15_000,
  });
}

const PRESENCE_INTERVAL_MS = 30_000;

export function usePortalPresence(
  userId: string | undefined,
  enabled: boolean,
  sessionExpiresAt: string | undefined,
) {
  // Share confirmations only for the current account and cookie lifetime.
  const storageKey = enabled && userId ? `portal-presence-v2:${userId}` : undefined;
  const identity = storageKey ? `${storageKey}:${sessionExpiresAt ?? ''}` : undefined;
  const readSharedConfirmation = useCallback(() => {
    if (!storageKey || !sessionExpiresAt) return 0;
    try {
      const stored = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      return stored?.expiresAt === sessionExpiresAt &&
        typeof stored.at === 'number' && Number.isFinite(stored.at) && stored.at <= Date.now()
        ? stored.at
        : 0;
    } catch {
      return 0;
    }
  }, [storageKey, sessionExpiresAt]);
  const lastConfirmed = useRef<{ identity: string; at: number } | undefined>(undefined);
  const confirmPresence = useCallback((sentAt: number) => {
    if (!identity) return;
    const previous = lastConfirmed.current;
    if (previous?.identity === identity && previous.at >= sentAt && previous.at <= Date.now()) return;
    lastConfirmed.current = { identity, at: sentAt };
    if (storageKey && sessionExpiresAt) {
      try {
        if (readSharedConfirmation() < sentAt)
          localStorage.setItem(storageKey, JSON.stringify({ expiresAt: sessionExpiresAt, at: sentAt }));
      } catch {
        // Use the in-memory confirmation when storage is unavailable.
      }
    }
  }, [identity, readSharedConfirmation, sessionExpiresAt, storageKey]);

  useEffect(() => {
    if (!identity) return;
    const lockName = identity;
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    const visible = () => document.visibilityState === 'visible' && navigator.onLine;
    const timeUntilDue = () => {
      const now = Date.now();
      const local = lastConfirmed.current?.identity === identity ? lastConfirmed.current.at : 0;
      const confirmed = Math.max(local, readSharedConfirmation());
      return confirmed > now ? 0 : Math.max(0, confirmed + PRESENCE_INTERVAL_MS - now);
    };
    const schedule = (ms: number) => {
      if (request.signal.aborted) return;
      clearTimeout(timer);
      if (visible()) timer = setTimeout(ping, ms);
    };
    async function sendIfDue() {
      if (request.signal.aborted || !visible() || timeUntilDue() > 0) return;
      const sentAt = Date.now();
      await api.post('/auth/presence', {}, { timeout: 10_000, signal: request.signal });
      if (!request.signal.aborted) confirmPresence(sentAt);
    }
    function ping() {
      clearTimeout(timer);
      if (!visible() || inFlight || request.signal.aborted) return;
      const delay = timeUntilDue();
      if (delay > 0) {
        schedule(delay);
        return;
      }
      inFlight = true;
      const send = navigator.locks && sessionExpiresAt
        ? navigator.locks.request(lockName, { ifAvailable: true }, (lock) =>
            lock ? sendIfDue() : undefined,
          )
        : sendIfDue();
      void send.catch(() => undefined).finally(() => {
        inFlight = false;
        schedule(timeUntilDue() || 20_000 + Math.random() * 5_000);
      });
    }
    ping();
    document.addEventListener('visibilitychange', ping);
    window.addEventListener('online', ping);
    return () => {
      request.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', ping);
      window.removeEventListener('online', ping);
    };
  }, [confirmPresence, identity, readSharedConfirmation, sessionExpiresAt]);

  return identity ? confirmPresence : undefined;
}
