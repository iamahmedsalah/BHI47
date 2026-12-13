"use client";

import { useEffect } from "react";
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

export function usePortalPresence(
  userId: string | undefined,
  enabled: boolean,
  sessionExpiresAt: string | undefined,
) {
  useEffect(() => {
    if (!userId || !enabled) return;
    const storageKey = `portal-presence:${userId}`;
    const request = new AbortController();
    let lastSent = 0;
    const ping = () => {
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      const now = Date.now();
      try {
        const shared = JSON.parse(
          localStorage.getItem(storageKey) ?? "null",
        ) as { sessionExpiresAt?: string; at: number } | null;
        if (
          shared &&
          shared.sessionExpiresAt === sessionExpiresAt &&
          shared.at <= now
        ) {
          lastSent = Math.max(lastSent, shared.at);
        }
        if (now - lastSent < 27_000) return;
        localStorage.setItem(
          storageKey,
          JSON.stringify({ sessionExpiresAt, at: now }),
        );
      } catch {
        if (now - lastSent < 27_000) return;
      }
      lastSent = now;
      void api
        .post("/auth/presence", {}, { signal: request.signal })
        .catch(() => undefined);
    };
    ping();
    const timer = window.setInterval(ping, 30_000);
    document.addEventListener("visibilitychange", ping);
    window.addEventListener("online", ping);
    return () => {
      request.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", ping);
      window.removeEventListener("online", ping);
    };
  }, [enabled, sessionExpiresAt, userId]);
}
