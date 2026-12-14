"use client";

import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import { apiBaseUrl } from "@/lib/api";

type Scope =
  | "presence"
  | "student-quizzes"
  | `${"attendance" | "quiz" | "control-sheet"}:${string}`;
type Listener = () => void;

const listeners = new Map<Scope, Set<Listener>>();
const connectionListeners = new Set<Listener>();
let source: EventSource | undefined;
let activeScopes = "";
let connected = false;
let retry: ReturnType<typeof setTimeout> | undefined;
let retryDelay = 2_000;

function setConnected(value: boolean) {
  if (connected === value) return;
  connected = value;
  for (const listener of connectionListeners) listener();
}

function notify(scopes: Iterable<Scope>) {
  for (const scope of scopes) {
    for (const listener of listeners.get(scope) ?? []) listener();
  }
}

function syncSource(reconnecting = false) {
  const scopes = [...listeners.keys()].sort().join(",");
  if (scopes === activeScopes && (source || retry)) return;
  activeScopes = scopes;
  clearTimeout(retry);
  retry = undefined;
  source?.close();
  source = undefined;
  setConnected(false);
  if (!scopes || typeof EventSource === "undefined") return;

  const url = `${apiBaseUrl}/realtime/events?${new URLSearchParams(reconnecting ? { scopes, reconnect: "1" } : { scopes })}`;
  const next = new EventSource(url, { withCredentials: true });
  source = next;
  next.addEventListener("ready", () => {
    if (source !== next) return;
    setConnected(true);
    retryDelay = 2_000;
    notify(listeners.keys());
  });
  next.addEventListener("change", (event: MessageEvent<string>) => {
    if (source !== next) return;
    const { scopes: changed } = JSON.parse(event.data) as { scopes: Scope[] };
    if (Array.isArray(changed)) notify(changed);
  });
  next.onerror = () => {
    if (source !== next) return;
    setConnected(false);
    next.close();
    source = undefined;
    retry = setTimeout(
      () => {
        retry = undefined;
        syncSource(true);
      },
      retryDelay + Math.random() * 1_000,
    );
    retryDelay = Math.min(retryDelay * 2, 30_000);
  };
}

function subscribeConnection(listener: Listener) {
  connectionListeners.add(listener);
  return () => {
    connectionListeners.delete(listener);
  };
}

export function useRealtime(
  scope: Scope | null,
  onChange: Listener,
  jitterMs = 0,
) {
  const refresh = useEffectEvent(onChange);
  const isConnected = useSyncExternalStore(
    subscribeConnection,
    () => connected,
    () => false,
  );

  useEffect(() => {
    if (!scope) return;
    let scheduled: ReturnType<typeof setTimeout> | undefined;
    const receive = () => {
      if (scheduled !== undefined || document.visibilityState === "hidden")
        return;
      scheduled = setTimeout(() => {
        scheduled = undefined;
        if (document.visibilityState !== "hidden") refresh();
      }, Math.random() * jitterMs);
    };
    const subscriptions = listeners.get(scope) ?? new Set<Listener>();
    subscriptions.add(receive);
    listeners.set(scope, subscriptions);
    document.addEventListener("visibilitychange", receive);
    queueMicrotask(syncSource);

    return () => {
      clearTimeout(scheduled);
      document.removeEventListener("visibilitychange", receive);
      subscriptions.delete(receive);
      if (!subscriptions.size) listeners.delete(scope);
      queueMicrotask(syncSource);
    };
  }, [scope, jitterMs]);

  return Boolean(scope && isConnected);
}
