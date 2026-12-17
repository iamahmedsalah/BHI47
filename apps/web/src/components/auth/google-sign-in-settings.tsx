"use client";

import { RetryState } from "@/components/ui/retry-state";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, EyeOff, Loader2, LogIn } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  getGoogleSignInSettings,
  googleSignInKeys,
  updateGoogleSignInSettings,
} from "@/features/auth/google-sign-in";
import { isGoogleClientConfigured } from "@/hooks/use-google-signin";
import { useAuth } from "@/providers/auth-provider";

export function GoogleSignInSettings() {
  const t = useTranslations("googleSignInSettings");
  const { user } = useAuth();
  const client = useQueryClient();
  const isAdmin = user?.role === "admin";
  const settings = useQuery({
    queryKey: googleSignInKeys.settings,
    queryFn: getGoogleSignInSettings,
    enabled: isAdmin,
  });
  const mutation = useMutation({
    mutationFn: updateGoogleSignInSettings,
    onSuccess: async (savedSettings) => {
      client.setQueryData(googleSignInKeys.settings, savedSettings);
      await client.invalidateQueries({ queryKey: googleSignInKeys.capabilities });
    },
  });

  if (!isAdmin) return null;

  const current = settings.data;

  return (
    <Card className="flex min-w-0 flex-col justify-between gap-4 rounded-2xl border border-border/70 bg-secondary/10 p-4 shadow-sm sm:p-5">
      <div className="space-y-3">
        <div className="flex items-start gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-squircle border border-primary/20 bg-primary/10 text-primary">
            <LogIn className="size-5" aria-hidden="true" />
          </span>
          <h3 className="min-w-0 self-center break-words text-sm font-bold leading-snug">
            {t("title")}
          </h3>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("description")}
        </p>
      </div>
      {settings.isPending && <p role="status">{t("loading")}</p>}
      {settings.isError && (
        <RetryState
          compact
          message={t("loadError")}
          error={settings.error}
          retrying={settings.isFetching}
          onRetry={() => settings.refetch()}
        />
      )}
      {current && (
        <div className="space-y-2.5 border-t border-border/60 pt-3.5">
          <p className="text-xs font-medium">
            {t(current.studentLoginEnabled ? "enabled" : "disabled")}
          </p>
          {(!current.configured || !isGoogleClientConfigured) && (
            <p className="text-sm text-muted-foreground">{t("unconfigured")}</p>
          )}
          <Button
            type="button"
            variant={current.studentLoginEnabled ? "outline" : "default"}
            className="h-auto min-h-11 w-full gap-2 whitespace-normal rounded-squircle px-3 py-2.5 text-xs"
            disabled={mutation.isPending || settings.isFetching || settings.isError}
            onClick={() => mutation.mutate(!current.studentLoginEnabled)}
          >
            {mutation.isPending ? (
              <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />
            ) : current.studentLoginEnabled ? (
              <EyeOff className="size-4 shrink-0" aria-hidden="true" />
            ) : (
              <Eye className="size-4 shrink-0" aria-hidden="true" />
            )}
            <span className="min-w-0 break-words leading-relaxed">
              {t(mutation.isPending ? "saving" : current.studentLoginEnabled ? "turnOff" : "turnOn")}
            </span>
          </Button>
        </div>
      )}
      {mutation.isError && <p role="alert">{t("saveError")}</p>}
      {mutation.isSuccess && <p role="status">{t("saved")}</p>}
    </Card>
  );
}
