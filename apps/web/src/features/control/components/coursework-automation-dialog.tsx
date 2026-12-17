"use client";

import { RetryState } from "@/components/ui/retry-state";
import { useMemo, useState } from "react";
import * as Select from "@radix-ui/react-select";
import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  BadgeCheck,
  Calculator,
  ChartNoAxesCombined,
  ChevronDown,
  ListChecks,
  RotateCcw,
  Search,
  Sparkles,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { StatCard, StatCardRow } from "@/components/ui/stat-card";
import { useDebouncedSearch } from "@/hooks/use-debounced-search";
import { getApiErrorMessage } from "@/lib/api";
import { CourseworkRulesDiagram } from "./coursework-rules-diagram";
import { CourseworkGradeCell } from "./coursework-grade-cell";
import {
  applyCoursework,
  getCourseworkRun,
  getCourseworkSettings,
  previewCoursework,
} from "../api";
import type { ControlSheetDetails, CourseworkRun } from "../types";

type PreviewRow = CourseworkRun["rows"][number] & { _id?: string };

const filters = [
  "change",
  "saved",
  "stale",
  "unchanged",
  "protected",
  "withdrawal",
  "ineligible",
  "unentered",
  "invalid_source",
  "ic_review",
  "special_state",
  "scheme",
];
const statusColors: Record<string, string> = {
  change: "border-sky-500/35 bg-sky-500/10 text-sky-200",
  saved: "border-lime-500/35 bg-lime-500/10 text-lime-200",
  stale: "border-orange-500/35 bg-orange-500/10 text-orange-200",
  unentered: "border-amber-500/35 bg-amber-500/10 text-amber-200",
  ineligible: "border-red-500/35 bg-red-500/10 text-red-200",
  withdrawal: "border-red-500/35 bg-red-500/10 text-red-200",
  ic_review: "border-violet-500/35 bg-violet-500/10 text-violet-200",
};
const active = (state?: CourseworkRun["state"]) =>
  state === "queued" || state === "applying";
const runKey = (
  sheetId: string,
  id: string,
  page: number,
  search = "",
  filter = "all",
) => ["control", "coursework-run", sheetId, id, page, search, filter] as const;

export function CourseworkAutomationDialog({
  detail,
  rtl,
  onClose,
  onRefresh,
}: {
  detail: ControlSheetDetails;
  rtl: boolean;
  onClose: () => void;
  onRefresh: () => Promise<unknown>;
}) {
  const t = useTranslations("control.courseworkAutomation");
  const states = useTranslations("control.states");
  const format = useFormatter();
  const dir = rtl ? "rtl" : "ltr";
  const sheetId = detail.sheet.id;
  const caps = detail.capabilities;
  const client = useQueryClient();
  const [runId, setRunId] = useState<string>();
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [error, setError] = useState("");
  const [searchInput, setSearchInput] = useDebouncedSearch(search, (value) => {
    setSearch(value.trim());
    setPage(0);
  });

  const settings = useQuery({
    queryKey: ["control", "coursework-settings", sheetId],
    queryFn: () => getCourseworkSettings(sheetId),
  });
  const rules = settings.data;
  const id = runId ?? rules?.activeRunId ?? rules?.previewRunId;
  const run = useQuery({
    queryKey: runKey(sheetId, id ?? "", page, search, filter),
    queryFn: ({ signal }) =>
      getCourseworkRun(
        sheetId,
        id!,
        {
          page,
          search: search || undefined,
          status: filter === "all" ? undefined : filter,
        },
        signal,
      ),
    enabled: Boolean(id),
    placeholderData: keepPreviousData,
    refetchInterval: ({ state }) => (active(state.data?.state) ? 2000 : false),
  });
  const result = run.data;
  const busy = active(result?.state) || Boolean(rules?.activeRunId && !result);
  const schemeBlocked = rules?.eligible === false;
  const disabledComponents = rules?.disabledComponents ?? [];
  const studentCount =
    result?.total ??
    Object.values(result?.counts ?? {}).reduce(
      (total, count) => total + count,
      0,
    );
  const totalBatches = result?.totalBatches ?? result?.pages ?? 0;
  const outdated =
    result?.state === "preview" &&
    result.settingsVersion !== undefined &&
    result.settingsVersion !== rules?.version;
  const showError = (cause: unknown) => {
    const message = getApiErrorMessage(cause);
    setError(t.has(`errors.${message}`) ? t(`errors.${message}`) : message);
  };
  const resetFilters = () => {
    setSearchInput("", true);
    setFilter("all");
    setPage(0);
  };
  const preview = useMutation({
    mutationFn: () => previewCoursework(sheetId),
    onSuccess: (value) => {
      client.setQueryData(runKey(sheetId, value.runId, 0), value);
      resetFilters();
      setRunId(value.runId);
    },
    onError: showError,
  });
  const apply = useMutation({
    mutationFn: (id: string) => applyCoursework(sheetId, id),
    onSuccess: (value) => {
      client.setQueryData(runKey(sheetId, value.runId, 0), value);
      resetFilters();
      setRunId(value.runId);
      void client.invalidateQueries({
        queryKey: ["control", "coursework-run", sheetId, value.runId],
      });
    },
    onError: showError,
  });
  const pending = busy || preview.isPending || apply.isPending;
  const proposed = Math.max(
    0,
    (result?.counts.change ?? 0) -
      (result?.applied ?? 0) -
      (result?.stale ?? 0),
  );

  const columns = useMemo<DataTableColumn<PreviewRow>[]>(() => {
    const number = (value?: number | null) =>
      value == null ? "—" : format.number(value);
    const mark = (value: PreviewRow["midterm"]) =>
      value?.status === "present"
        ? number(value.grade)
        : value && states.has(value.status)
          ? states(value.status)
          : "—";
    return [
      {
        key: "student",
        header: t("student"),
        className: "sm:min-w-36",
        cell: (row) => (
          <div>
            <div className="break-words font-semibold" dir="auto">
              {rtl ? row.nameAr || row.name : row.name}
            </div>
            <bdi className="text-xs tabular-nums text-muted-foreground">
              {row.studentCode}
            </bdi>
          </div>
        ),
      },
      {
        key: "midterm",
        header: t("midterm"),
        cell: (row) => mark(row.midterm),
      },
      { key: "final", header: t("final"), cell: (row) => mark(row.final) },
      {
        key: "coursework",
        header: t("coursework"),
        className: "sm:min-w-36",
        cell: (row) => <CourseworkGradeCell row={row} rtl={rtl} />,
      },
      {
        key: "total",
        header: t("total"),
        cell: ({ calculation }) => (
          <bdi className="whitespace-nowrap tabular-nums">
            {[
              calculation?.total == null
                ? undefined
                : number(calculation.total),
              calculation?.letterGrade,
            ]
              .filter(Boolean)
              .join(" · ") || "—"}
          </bdi>
        ),
      },
      {
        key: "reason",
        header: t("reason"),
        cell: (row) => {
          const status = row.displayStatus ?? row.result;
          const missing =
            status === "unentered" &&
            Boolean(row.midterm) !== Boolean(row.final)
              ? row.midterm
                ? "missingFinal"
                : "missingMidterm"
              : undefined;
          return (
            <span
              className={`inline-flex rounded-squircle border px-2 py-1 text-xs font-medium ${statusColors[status] ?? "border-border bg-muted text-muted-foreground"}`}
            >
              {missing ? t(missing) : t(`reasons.${status}`)}
            </span>
          );
        },
      },
    ];
  }, [format, rtl, states, t]);

  const metrics = result
    ? [
        {
          label: t("proposed"),
          value: format.number(proposed),
          icon: Sparkles,
          color: "#38bdf8",
        },
        {
          label: t("saved"),
          value: format.number(result.applied),
          icon: BadgeCheck,
          color: "#60a5fa",
        },
        {
          label: t("recheck"),
          value: format.number(result.stale),
          icon: RotateCcw,
          color: "#fbbf24",
        },
        {
          label: t("batchProgress"),
          value: t("batchCount", {
            done: result.processedBatches,
            total: totalBatches,
          }),
          icon: ListChecks,
          color: "#a78bfa",
          progress: true,
        },
      ]
    : [];

  function close() {
    void onRefresh();
    onClose();
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent dir={dir} flush className="max-w-6xl">
        <DialogHeader className="text-start">
          <div className="flex items-center gap-3 pe-8">
            <span className="grid size-10 shrink-0 place-items-center rounded-squircle bg-primary/10 text-primary">
              <Calculator className="size-5" aria-hidden="true" />
            </span>
            <div className="space-y-1">
              <DialogTitle>{t("title")}</DialogTitle>
              <DialogDescription>
                {rtl
                  ? detail.course.nameAr || detail.course.name
                  : detail.course.name}{" "}
                ·{" "}
                <bdi>
                  {detail.course.code} · {detail.sheet.academicYear}
                </bdi>
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <DialogBody className="space-y-4">
          <div className="flex flex-wrap gap-2 text-xs font-medium text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 rounded-squircle border px-2.5 py-1.5">
              <ChartNoAxesCombined className="size-4" aria-hidden="true" />
              {t("systemScale")}
            </span>
            <span className="rounded-squircle border px-2.5 py-1.5">
              {t("maxMark", { max: detail.rules.max, step: detail.rules.step })}
            </span>
          </div>
          <CourseworkRulesDiagram
            maximum={detail.rules.max}
            lowIc={rules?.lowIc}
            lowIcRange={rules?.lowIcRange}
            midtermReviewBelow={rules?.midtermReviewBelow}
            passPercentage={rules?.passPercentage}
            finalMinimumPercentage={rules?.finalMinimumPercentage}
          />
          {settings.isPending && (
            <Skeleton className="h-16 w-full rounded-xl" />
          )}
          {rules && (!rules.enabled || schemeBlocked) && (
            <p
              role="status"
              className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-sm"
            >
              {!rules.enabled
                ? t("disabled")
                : disabledComponents.length
                  ? t("disabledComponents", {
                      components: format.list(
                        disabledComponents.map((component) => t(component)),
                      ),
                    })
                  : t("ineligibleScheme")}
            </p>
          )}
          {(error || settings.error || run.error) && (
            <RetryState
              compact
              message={error || getApiErrorMessage(settings.error ?? run.error)}
              error={settings.error ?? run.error}
              retrying={settings.isFetching || run.isFetching}
              onRetry={
                settings.isError
                  ? () => settings.refetch()
                  : run.isError
                    ? () => run.refetch()
                    : undefined
              }
            />
          )}
          {rules?.enabled && !schemeBlocked && !id && !preview.isPending && (
            <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
              {t("startPreview")}
            </p>
          )}
          {(preview.isPending || (id && run.isPending)) && (
            <Skeleton className="h-24 w-full rounded-xl" />
          )}
          {result && (
            <section aria-label={t("states.preview")} className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">
                  <span role="status">{t(`states.${result.state}`)}</span>
                </h3>
                <span className="text-xs text-muted-foreground">
                  {t("students", { count: studentCount })}
                </span>
              </div>
              <StatCardRow className="grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
                {metrics.map(
                  ({ label, value, icon: Icon, color, progress }) => (
                    <StatCard
                      key={label}
                      compact
                      className="min-w-0 [border-radius:var(--radius-squircle)]!"
                      title={label}
                      value={value}
                      color={color}
                      icon={<Icon className="size-4" aria-hidden="true" />}
                      footer={
                        progress &&
                        totalBatches > 0 && (
                          <progress
                            aria-label={label}
                            className="block h-1.5 w-full overflow-hidden rounded-squircle accent-violet-400"
                            max={totalBatches}
                            value={result.processedBatches}
                          />
                        )
                      }
                    />
                  ),
                )}
              </StatCardRow>
              {(result.failure || outdated) && (
                <p role="alert" className="text-sm text-destructive">
                  {t("refresh")}
                </p>
              )}
              <div className="flex flex-col gap-2 sm:flex-row">
                <div className="relative flex-1">
                  <Search
                    className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <Input
                    type="search"
                    dir="auto"
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                    aria-label={t("search")}
                    placeholder={t("search")}
                    maxLength={100}
                    className="rounded-squircle ps-9"
                  />
                </div>
                <Select.Root
                  dir={dir}
                  value={filter}
                  onValueChange={(value) => {
                    setFilter(value);
                    setPage(0);
                  }}
                >
                  <Select.Trigger
                    aria-label={t("statusFilter")}
                    className="flex h-10 w-full items-center justify-between gap-2 rounded-squircle border bg-background px-3 text-start text-sm sm:w-56"
                  >
                    <Select.Value />
                    <Select.Icon asChild>
                      <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
                    </Select.Icon>
                  </Select.Trigger>
                  <Select.Portal>
                    <Select.Content
                      dir={dir}
                      position="popper"
                      sideOffset={4}
                      className="z-[60] max-h-[var(--radix-select-content-available-height)] min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg"
                    >
                      <Select.Viewport className="p-1">
                        {["all", ...filters].map((value) => (
                          <Select.Item
                            key={value}
                            value={value}
                            className="cursor-pointer select-none rounded-squircle px-3 py-2 text-sm outline-none data-[highlighted]:bg-muted data-[state=checked]:font-semibold"
                          >
                            <Select.ItemText>
                              {t(
                                value === "all"
                                  ? "allStatuses"
                                  : `reasons.${value}`,
                              )}
                            </Select.ItemText>
                          </Select.Item>
                        ))}
                      </Select.Viewport>
                    </Select.Content>
                  </Select.Portal>
                </Select.Root>
              </div>
              <div
                aria-busy={run.isPlaceholderData}
                className={run.isPlaceholderData ? "opacity-60" : undefined}
              >
                {result.rows.length ? (
                  <div className="overflow-hidden rounded-xl border [&_th]:text-muted-foreground sm:[&>div]:max-h-[42dvh] sm:[&_thead]:sticky sm:[&_thead]:top-0 sm:[&_thead]:bg-card sm:[&_thead]:shadow-xs">
                    <DataTable
                      rows={result.rows}
                      columns={columns}
                      getRowKey={(row) => row.studentId}
                      rowClassName={(row) =>
                        (row.displayStatus ?? row.result) === "ineligible"
                          ? "bg-red-500/[0.055]"
                          : undefined
                      }
                      mobileCards
                    />
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
                    {t(search || filter !== "all" ? "noMatches" : "noStudents")}
                    {(search || filter !== "all") && (
                      <Button variant="ghost" size="sm" onClick={resetFilters}>
                        {t("clearFilters")}
                      </Button>
                    )}
                  </div>
                )}
              </div>
              {result.pages > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">
                    {t("pageInfo", {
                      page: page + 1,
                      pages: result.pages,
                      count: result.filteredCount ?? studentCount,
                    })}
                  </span>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={page <= 0 || run.isPlaceholderData}
                      onClick={() => setPage(page - 1)}
                    >
                      {t("previousPage")}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={
                        page + 1 >= result.pages || run.isPlaceholderData
                      }
                      onClick={() => setPage(page + 1)}
                    >
                      {t("nextPage")}
                    </Button>
                  </div>
                </div>
              )}
            </section>
          )}
        </DialogBody>
        <DialogFooter className="rtl:sm:justify-start">
          {caps.canApplyCoursework &&
            result?.state === "preview" &&
            proposed > 0 && (
              <Button
                disabled={
                  pending || outdated || !rules?.enabled || schemeBlocked
                }
                onClick={() => {
                  setError("");
                  apply.mutate(result.runId);
                }}
              >
                {t("apply", { count: proposed })}
              </Button>
            )}
          {caps.canPreviewCoursework && (
            <Button
              variant="outline"
              disabled={!rules?.enabled || pending}
              onClick={() => {
                setError("");
                preview.mutate();
              }}
            >
              {preview.isPending ? t("loading") : t("preview")}
            </Button>
          )}
          <Button variant="ghost" onClick={close}>
            {t("close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
