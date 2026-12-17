"use client";

import { RetryState } from "@/components/ui/retry-state";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Calculator } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import {
  configureCoursework,
  getCourseworkAdminSettings,
} from "@/features/control/api";
import type { CourseworkAdminSettings } from "@/features/control/types";
import { getApiErrorMessage } from "@/lib/api";

const settingsKey = ["control", "coursework-admin-settings"] as const;

export function CourseworkSettingsPanel() {
  const t = useTranslations("control.courseworkAutomation");
  const client = useQueryClient();
  const [draft, setDraft] = useState<CourseworkAdminSettings>();
  const query = useQuery({
    queryKey: settingsKey,
    queryFn: getCourseworkAdminSettings,
  });
  const save = useMutation({
    mutationFn: configureCoursework,
    onSuccess: (value) => {
      client.setQueryData(settingsKey, value);
      setDraft(undefined);
      void client.invalidateQueries({
        queryKey: ["control", "coursework-settings"],
      });
      toast.success(t("admin.saved"));
    },
    onError: (error) => {
      const message = getApiErrorMessage(error);
      if (message === "COURSEWORK_SETTINGS_CHANGED") {
        setDraft(undefined);
        void query.refetch();
        toast.error(t("admin.changed"));
      } else {
        toast.error(message);
      }
    },
  });
  const values = draft ?? query.data;
  const changed =
    draft &&
    (draft.enabled !== query.data?.enabled ||
      draft.lowIc !== query.data?.lowIc);

  return (
    <Card className="gap-4 rounded-xl border-border/70 bg-secondary/10 p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-squircle bg-primary/10 text-primary">
          <Calculator className="size-5" aria-hidden="true" />
        </span>
        <div className="space-y-1">
          <h3 className="text-sm font-semibold">{t("admin.title")}</h3>
          <p className="text-xs text-muted-foreground">
            {t("admin.description")}
          </p>
        </div>
      </div>
      {query.isPending && <Skeleton className="h-24 rounded-xl" />}
      {query.isError && (
        <RetryState
          compact
          message={getApiErrorMessage(query.error)}
          error={query.error}
          retrying={query.isFetching}
          onRetry={() => query.refetch()}
        />
      )}
      {values && (
        <>
          <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-sm">
            <Checkbox
              checked={values.enabled}
              disabled={save.isPending}
              onCheckedChange={(enabled) =>
                setDraft({ ...values, enabled: enabled === true })
              }
            />
            <span>
              <span className="block font-medium">{t("admin.enabled")}</span>
              <span className="mt-1 block text-xs text-muted-foreground">
                {t("admin.enabledHint")}
              </span>
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-sm">
            <Checkbox
              checked={values.lowIc}
              disabled={save.isPending}
              onCheckedChange={(lowIc) =>
                setDraft({ ...values, lowIc: lowIc === true })
              }
            />
            <span>
              <span className="block font-medium">{t("admin.lowIc")}</span>
              <span className="mt-1 block text-xs text-muted-foreground">
                {t("admin.lowIcHint")}
              </span>
            </span>
          </label>
          <Button
            size="sm"
            className="self-start"
            disabled={!changed || save.isPending}
            onClick={() => save.mutate(values)}
          >
            {save.isPending ? t("loading") : t("admin.save")}
          </Button>
        </>
      )}
    </Card>
  );
}
