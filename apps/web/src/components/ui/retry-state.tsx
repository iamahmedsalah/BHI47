"use client";

import { useState, useEffect } from "react";
import { useLocale } from "next-intl";
import {
  CircleAlert,
  LoaderCircle,
  RefreshCw,
  ShieldAlert,
  WifiOff,
  type LucideIcon,
} from "lucide-react";
import { queryErrorStatus, isQueryTimeout } from "@/lib/query-retry-policy";
import { cn } from "@/lib/utils";
import { Button } from "./button";

type RetryStateProps = {
  title?: string;
  message?: string;
  error?: unknown;
  code?: string;
  reason?: string;
  isAr?: boolean;
  onRetry?: () => unknown;
  retryLabel?: string;
  retrying?: boolean;
  compact?: boolean;
  icon?: LucideIcon;
};

export function RetryState({
  isAr,
  title,
  message,
  error,
  code,
  reason,
  onRetry,
  retryLabel,
  retrying = false,
  compact = false,
  icon,
}: RetryStateProps) {
  const locale = useLocale();
  const ar = isAr ?? locale === "ar";
  const t = (a: string, e: string) => (ar ? a : e);
  const [working, setWorking] = useState(false);
  const busy = retrying || working;
  const status = queryErrorStatus(error);
  const denied = status === 401 || status === 403;
  const network = (error as { code?: string } | null)?.code === "ERR_NETWORK";
  const Icon = icon ?? (denied ? ShieldAlert : network ? WifiOff : CircleAlert);
  const deadline = (error as { retryAfterAt?: number } | null)?.retryAfterAt;
  const [expired, setExpired] = useState<number>();
  const cooling =
    status === 429 && typeof deadline === "number" && deadline !== expired;
  useEffect(() => {
    if (!cooling) return;
    const timer = setTimeout(
      () => setExpired(deadline),
      Math.max(0, deadline - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [cooling, deadline]);
  const explanation =
    status === 403
      ? t(
          "ليس لديك صلاحية لعرض هذه البيانات.",
          "You don’t have permission to view this information.",
        )
      : status === 401
        ? t(
            "انتهت الجلسة. سجّل الدخول من جديد.",
            "Your session expired. Please sign in again.",
          )
        : cooling
          ? t(
              "طلبات كثيرة خلال وقت قصير. انتظر قليلًا قبل المحاولة.",
              "Too many requests. Please wait before retrying.",
            )
          : network
            ? t(
                "تحقّق من اتصالك بالإنترنت ثم أعد المحاولة.",
                "Check your internet connection and try again.",
              )
            : isQueryTimeout(error)
              ? t(
                  "انتهت مهلة الاتصال. حاول مرة أخرى.",
                  "The connection timed out. Please try again.",
                )
              : undefined;
  const heading =
    title || message || t("تعذّر تحميل البيانات", "Unable to load data");
  const description =
    explanation || (title && message !== title ? message : undefined);
  const RetryIcon = busy ? LoaderCircle : RefreshCw;
  async function retry() {
    if (!onRetry || busy || cooling) return;
    setWorking(true);
    try {
      await onRetry();
    } catch {
      // The owning query supplies the latest error for the next render.
    } finally {
      setWorking(false);
    }
  }
  return (
    <div
      dir={ar ? "rtl" : "ltr"}
      aria-busy={busy}
      className={cn(
        "mx-auto flex w-full min-w-0 max-w-lg flex-col items-center justify-center text-center",
        compact ? "gap-2 px-2 py-3" : "min-h-56 gap-4 px-4 py-8",
      )}
    >
      <div
        className={cn(
          "grid shrink-0 place-items-center rounded-2xl border border-danger/20 bg-danger/10 text-danger",
          compact ? "size-9 rounded-xl" : "size-14",
        )}
      >
        <Icon aria-hidden="true" className={compact ? "size-4" : "size-7"} />
      </div>
      <div
        role="alert"
        className="max-w-full space-y-1 [overflow-wrap:anywhere]"
      >
        <p
          className={cn(
            "font-semibold leading-relaxed text-foreground",
            compact ? "text-sm" : "text-base",
          )}
        >
          {heading}
        </p>
        {description && (
          <p className="text-sm leading-relaxed text-muted-foreground">
            {description}
          </p>
        )}
      </div>
      {(code || reason) && (
        <details className="max-w-full text-xs text-muted-foreground [overflow-wrap:anywhere]">
          <summary className="cursor-pointer">
            {t("تفاصيل الخطأ", "Error details")}
          </summary>
          {code && (
            <p>
              <bdi>{code}</bdi>
            </p>
          )}
          {reason && <p>{reason}</p>}
        </details>
      )}
      {onRetry && !denied && (
        <Button
          type="button"
          variant="outline"
          size={compact ? "sm" : "default"}
          disabled={busy || cooling}
          onClick={retry}
          className={cn(
            "h-auto max-w-full flex-wrap gap-2 whitespace-normal rounded-squircle border-primary/30 bg-primary/5 px-4 py-2 text-primary hover:bg-primary/10",
            compact ? "min-h-9" : "min-h-11",
          )}
        >
          <RetryIcon
            aria-hidden="true"
            className={cn(
              "size-4 shrink-0",
              busy && "motion-safe:animate-spin",
            )}
          />
          <span aria-live="polite">
            {busy
              ? t("جارٍ إعادة المحاولة…", "Retrying…")
              : retryLabel || t("إعادة المحاولة", "Retry")}
          </span>
        </Button>
      )}
    </div>
  );
}
