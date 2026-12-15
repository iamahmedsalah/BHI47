"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import * as Select from "@radix-ui/react-select";
import {
  Activity,
  ArrowDown,
  ArrowDownUp,
  ChartLine,
  Check,
  ChevronDown,
  CircleAlert,
  Clock3,
  Cpu,
  Database,
  FileJson,
  FileSpreadsheet,
  Gauge,
  HardDrive,
  History,
  Layers,
  LayoutGrid,
  ListOrdered,
  MemoryStick,
  Network,
  Radio,
  Server,
  ShieldCheck,
  Timer,
  TriangleAlert,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { redisSeries, type RedisSnapshot } from "./api";

type Sample = NonNullable<RedisSnapshot["sample"]>;
const mb = (n: number) => (n / 1048576).toFixed(2) + " MB";
const fmt = (n?: number | null) =>
  n == null ? "—" : Number(n.toFixed(2)).toLocaleString("en-US");
const clock = (n: number) => new Date(n).toLocaleString("en-US");

const fields = [
  ["usedBytes", "الذاكرة", "Memory", "MB", MemoryStick],
  ["clients", "الاتصالات", "Clients", "", Network],
  ["ops", "العمليات", "Operations", "ops/s", Activity],
  ["cpuPercent", "المعالج", "CPU", "%", Cpu],
  ["inKbps", "البيانات الواردة", "Network in", "KB/s", ArrowDownUp],
  ["outKbps", "البيانات الصادرة", "Network out", "KB/s", ArrowDownUp],
  ["hitPercent", "نجاح الكاش", "Cache hits", "%", Layers],
  ["p50", "PING P50", "PING P50", "ms", Timer],
  ["p95", "PING P95", "PING P95", "ms", Timer],
  ["p99", "PING P99", "PING P99", "ms", Timer],
  ["avgTtlMs", "متوسط صلاحية الكاش", "Cache DB TTL", "ms", Clock3],
  ["wait", "مهام الاختبارات المنتظرة", "Waiting quiz jobs", "", ListOrdered],
  ["oldestWaitingMs", "أقدم مهمة اختبار", "Oldest quiz wait", "ms", History],
  ["completed", "المهام المكتملة", "Completed quiz jobs", "jobs/s", Check],
] as const;

type Option = { value: string; label: string; icon: LucideIcon; unit?: string };

function PanelSelect({
  isAr,
  label,
  value,
  options,
  onChange,
}: {
  isAr: boolean;
  label: string;
  value: string;
  options: Option[];
  onChange: (value: string) => void;
}) {
  const current = options.find((option) => option.value === value)!;
  return (
    <Select.Root
      dir={isAr ? "rtl" : "ltr"}
      value={value}
      onValueChange={onChange}
    >
      <Select.Trigger
        aria-label={label}
        className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-xl border border-border bg-background/70 px-3 py-2 text-start text-sm hover:border-primary/50 focus-visible:ring-2 focus-visible:ring-primary data-[state=open]:border-primary"
      >
        <current.icon aria-hidden className="size-4 shrink-0 text-primary" />
        <span className="min-w-0 flex-1 truncate">
          <Select.Value />
        </span>
        {current.unit && (
          <bdi dir="ltr" className="font-mono text-xs text-muted-foreground">
            {current.unit}
          </bdi>
        )}
        <Select.Icon>
          <ChevronDown aria-hidden className="size-4 text-muted-foreground" />
        </Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content
          position="popper"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className="z-[100] w-[var(--radix-select-trigger-width)] max-w-[calc(100vw-24px)] overflow-hidden rounded-xl border bg-card text-card-foreground shadow-xl"
        >
          <Select.Viewport className="custom-scroll max-h-[min(19rem,var(--radix-select-content-available-height))] p-1.5">
            {options.map(({ value, label, icon: Icon, unit }) => (
              <Select.Item
                key={value}
                value={value}
                textValue={label}
                className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm outline-none data-[highlighted]:bg-muted data-[state=checked]:bg-primary/10 data-[state=checked]:text-primary"
              >
                <Icon aria-hidden className="size-4 shrink-0" />
                <Select.ItemText>
                  <bdi>{label}</bdi>
                </Select.ItemText>
                <span className="ms-auto flex items-center gap-2 font-mono text-xs">
                  {unit && <bdi dir="ltr">{unit}</bdi>}
                  <Select.ItemIndicator>
                    <Check aria-hidden className="size-4" />
                  </Select.ItemIndicator>
                </span>
              </Select.Item>
            ))}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  );
}

function Trend({ refresh, isAr }: { refresh: number; isAr: boolean }) {
  const [field, setField] = useState("usedBytes");
  const [range, setRange] = useState("5m");
  const { data, isLoading } = useQuery({
    queryKey: ["redis-history", field, range],
    queryFn: () => redisSeries(field, range),
    refetchInterval: refresh ? Math.max(refresh, 15000) : false,
    retry: false,
  });
  const points = data?.points ?? [];
  const ys = points.map(([, v]) => (field === "usedBytes" ? v / 1048576 : v));
  const max = Math.max(...ys, 0.001);
  const first = points[0]?.[0] ?? 0;
  const duration = Math.max(1, (points.at(-1)?.[0] ?? 0) - first);
  return (
    <section className="min-w-0 space-y-5 rounded-xl border bg-secondary/10 p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <ChartLine aria-hidden className="size-4 text-primary" />
          {isAr ? "تغيّر المؤشر بمرور الوقت" : "Metric history"}
        </h3>
        <span className="text-muted-foreground">
          {data?.source === "prometheus"
            ? "Prometheus"
            : isAr
              ? "العملية الحالية"
              : "Current process"}{" "}
          ·{" "}
          {data?.covered
            ? isAr
              ? "تغطية كاملة"
              : "Covered"
            : isAr
              ? "البيانات المتاحة فقط"
              : "Partial history"}
        </span>
      </div>
      <div className="grid gap-3 @xl:grid-cols-[minmax(0,21rem)_10rem]">
        <div className="min-w-0 space-y-2">
          <div className="text-muted-foreground">
            {isAr ? "المؤشر" : "Metric"}
          </div>
          <PanelSelect
            isAr={isAr}
            label={isAr ? "المؤشر" : "Metric"}
            value={field}
            onChange={setField}
            options={fields.map(([value, ar, en, unit, icon]) => ({
              value,
              label: isAr ? ar : en,
              unit,
              icon,
            }))}
          />
        </div>
        <div className="min-w-0 space-y-2">
          <div className="text-muted-foreground">
            {isAr ? "الفترة" : "Window"}
          </div>
          <PanelSelect
            isAr={isAr}
            label={isAr ? "الفترة" : "Window"}
            value={range}
            onChange={setRange}
            options={["5m", "15m", "1h", "6h", "24h", "7d"].map((value) => ({
              value,
              label: value,
              icon: Clock3,
            }))}
          />
        </div>
      </div>
      {points.length > 1 ? (
        <div dir="ltr" className="space-y-3 border-t pt-4">
          <div className="flex justify-between font-mono">
            <span>MAX {fmt(max)}</span>
            <b>{fmt(ys.at(-1))}</b>
          </div>
          <svg
            viewBox="0 0 800 90"
            className="h-24 w-full text-cyan-500"
            preserveAspectRatio="none"
            role="img"
            aria-label={field}
          >
            <path
              d="M0 45H800 M0 87H800"
              stroke="currentColor"
              opacity=".2"
              strokeDasharray="4 4"
            />
            <polyline
              vectorEffect="non-scaling-stroke"
              points={points
                .map(([time], i) =>
                  [
                    ((time - first) * 800) / duration,
                    87 - (ys[i] * 82) / max,
                  ].join(","),
                )
                .join(" ")}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            />
          </svg>
          <div className="flex flex-wrap justify-between gap-2 text-[11px] tabular-nums text-muted-foreground">
            <span>{clock(first * 1000)}</span>
            <span>{clock(points.at(-1)![0] * 1000)}</span>
          </div>
        </div>
      ) : (
        <p>
          {isLoading
            ? "…"
            : isAr
              ? "محتاجين عينتين على الأقل لرسم المؤشر."
              : "At least two observations are needed."}
        </p>
      )}
    </section>
  );
}

function download(s: Sample, format: "csv" | "json") {
  const rows: string[] = ["metric,value"];
  function flatten(path: string, value: unknown) {
    if (value && typeof value === "object")
      for (const [k, v] of Object.entries(value)) flatten(path + "." + k, v);
    else if (value != null)
      rows.push(path + ',"' + String(value).replaceAll('"', '""') + '"');
  }
  flatten("redis", s);
  const blob = new Blob(
    [
      format === "csv"
        ? "\uFEFF" + rows.join("\r\n")
        : JSON.stringify(s, null, 2),
    ],
    { type: format === "csv" ? "text/csv;charset=utf-8" : "application/json" },
  );
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "redis-" + s.at + "." + format;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function Table({
  cols,
  rows,
}: {
  cols: string[];
  rows: (string | number)[][];
}) {
  return (
    <div className="min-w-0 overflow-x-auto rounded-xl border">
      <table className="w-full whitespace-nowrap text-start">
        <thead className="bg-secondary/25">
          <tr>
            {cols.map((col) => (
              <th
                key={col}
                className="px-4 py-3 text-start font-medium text-muted-foreground"
              >
                {col}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr className="border-t" key={i}>
              {row.map((v, j) => (
                <td key={j} className="px-4 py-3 font-mono tabular-nums">
                  <bdi>{v}</bdi>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RedisPanel({
  snapshot,
  isAr,
  refresh,
}: {
  snapshot?: RedisSnapshot;
  isAr: boolean;
  refresh: number;
}) {
  const [tab, setTab] = useState(0);
  const t = (ar: string, en: string) => (isAr ? ar : en);
  if (!snapshot) return null;
  const s = snapshot.sample;
  const states = {
    online: t("متصل", "Online"),
    stale: t("القراءة قديمة", "Stale"),
    starting: t("جاري الاتصال", "Starting"),
    unavailable: t("غير متاح", "Unavailable"),
    disabled: t("الرصد متوقف", "Monitoring disabled"),
  };
  if (!s)
    return (
      <Card className="p-4 text-sm">Redis · {states[snapshot.state]}</Card>
    );
  const m = s.stats;
  const tabs = [
    t("نظرة عامة", "Overview"),
    "L1 → Redis · DB " + s.cacheDb,
    "BullMQ · DB " + s.queueDb,
    t("العمال", "Workers"),
    "Pub/Sub",
    t("الاتصالات", "Connections"),
    t("الذاكرة", "Memory"),
  ];
  const tabIcons = [
    LayoutGrid,
    Layers,
    ListOrdered,
    Server,
    Radio,
    Network,
    MemoryStick,
  ];
  const db = (n: number) => "DB " + n;
  const dashboard = [
    [
      MemoryStick,
      t("الذاكرة", "Memory"),
      mb(m.usedBytes) + " / " + (m.maxBytes ? mb(m.maxBytes) : "∞"),
    ],
    [
      Network,
      t("الاتصالات", "Clients"),
      fmt(m.clients) + " / " + fmt(m.maxClients),
    ],
    [Activity, t("العمليات في الثانية", "Operations per second"), fmt(m.ops)],
    [Timer, "PING P95", fmt(s.latency.ping.p95) + " ms"],
    [Cpu, t("المعالج · نواة واحدة", "CPU · 1 core"), fmt(s.cpuPercent) + " %"],
    [
      ArrowDownUp,
      t("وارد / صادر", "In / Out"),
      fmt(m.inKbps) + " / " + fmt(m.outKbps) + " KB/s",
    ],
    [HardDrive, "AOF · " + s.policy, !s.aof ? "OFF" : s.aofOk ? "OK" : "ERROR"],
    [
      ShieldCheck,
      t("رفض / طرد", "Rejected / evicted"),
      fmt(m.rejected) + " / " + fmt(m.evicted),
    ],
  ] as const;
  return (
    <Card
      dir={isAr ? "rtl" : "ltr"}
      aria-labelledby="redis-panel-title"
      role="region"
      className="@container grid min-w-0 grid-cols-1 gap-5 rounded-2xl p-4 text-xs sm:gap-6 sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border/60 pb-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <h2
              id="redis-panel-title"
              className="flex items-center gap-2 text-base font-bold"
            >
              <Database aria-hidden className="size-5 text-primary" />
              {t("Redis المحلي", "Local Redis")}
            </h2>
            <span
              className={
                "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-semibold " +
                (snapshot.state === "online"
                  ? "bg-primary/10 text-primary-light"
                  : "bg-amber-500/10 text-amber-300")
              }
            >
              <span className="size-1.5 rounded-full bg-current" />
              {states[snapshot.state]}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
            <Clock3 aria-hidden className="size-3.5" />
            {t("آخر عينة", "Last sample")} <bdi dir="ltr">{clock(s.at)}</bdi> ·{" "}
            <bdi dir="ltr">{snapshot.intervalMs / 1000}s</bdi>
          </div>
        </div>
        <div className="flex gap-2">
          {(["csv", "json"] as const).map((f) => {
            const Icon = f === "csv" ? FileSpreadsheet : FileJson;
            return (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-11 text-xs"
                key={f}
                onClick={() => download(s, f)}
              >
                <Icon aria-hidden />
                {f.toUpperCase()}
              </Button>
            );
          })}
        </div>
      </div>
      {snapshot.state !== "online" && (
        <p role="alert" className="text-amber-500">
          {t(
            "الأرقام التالية من آخر قراءة ناجحة.",
            "Showing the last successful sample.",
          )}
        </p>
      )}
      {s.cacheDb === s.queueDb && (
        <p className="text-amber-500">
          {t(
            "الكاش والطوابير على نفس القاعدة. انقل المهام قبل تغيير رقم القاعدة.",
            "Shared DB. Migrate jobs before switching DBs.",
          )}
        </p>
      )}
      {!!s.alerts.length && (
        <div className="flex flex-wrap items-center gap-2.5">
          {s.alerts.map((a) => {
            const critical = a.level === "critical";
            const Icon = critical ? CircleAlert : TriangleAlert;
            return (
              <span
                key={a.id}
                className={
                  "inline-flex items-center gap-2 rounded-lg border px-3 py-2 font-semibold " +
                  (critical
                    ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
                    : "border-amber-500/30 bg-amber-500/10 text-amber-300")
                }
              >
                <Icon aria-hidden className="size-4" />
                {critical ? t("حرج", "Critical") : t("تنبيه", "Warning")}{" "}
                <bdi dir="ltr" className="font-mono">
                  {a.id}
                </bdi>
              </span>
            );
          })}
        </div>
      )}
      <nav
        aria-label={t("مكونات Redis", "Redis components")}
        className="hidden flex-wrap gap-2.5 @5xl:flex"
      >
        {tabs.map((name, i) => {
          const Icon = tabIcons[i];
          return (
            <Button
              type="button"
              variant="outline"
              size="sm"
              key={name}
              aria-pressed={i === tab}
              className="min-h-11 text-xs aria-pressed:border-primary/60 aria-pressed:bg-primary/10 aria-pressed:text-primary"
              onClick={() => setTab(i)}
            >
              <Icon aria-hidden />
              <bdi>{name}</bdi>
            </Button>
          );
        })}
      </nav>
      <div className="min-w-0 @5xl:hidden">
        <PanelSelect
          isAr={isAr}
          label={t("مكونات Redis", "Redis components")}
          value={String(tab)}
          onChange={(value) => setTab(Number(value))}
          options={tabs.map((label, i) => ({
            label,
            value: String(i),
            icon: tabIcons[i],
          }))}
        />
      </div>
      {tab === 0 && (
        <>
          <div className="grid gap-3 @md:grid-cols-2 @5xl:grid-cols-4 @5xl:gap-4">
            {dashboard.map(([Icon, title, v]) => (
              <div
                key={title}
                className="min-w-0 space-y-3 rounded-xl border border-border/60 bg-secondary/30 p-4"
              >
                <span className="flex items-center gap-2 text-muted-foreground">
                  <Icon aria-hidden className="size-4 shrink-0 text-primary" />
                  <bdi>{title}</bdi>
                </span>
                <bdi
                  dir="ltr"
                  className="block font-mono text-sm font-semibold tabular-nums"
                >
                  {v}
                </bdi>
              </div>
            ))}
          </div>
          <details className="group rounded-xl border bg-secondary/10 px-4">
            <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 py-3 text-sm font-semibold [&::-webkit-details-marker]:hidden">
              <Workflow aria-hidden className="size-4 text-primary" />
              {t(
                "مسار طلبات الامتحان على الخادم",
                "Exam request flow on the VPS",
              )}
              <ChevronDown
                aria-hidden
                className="ms-auto size-4 shrink-0 transition-transform group-open:rotate-180"
              />
            </summary>
            <div
              dir="ltr"
              className="grid justify-items-center gap-3 border-t py-5 text-center"
            >
              <span>Next.js ← Nginx</span>
              <span>↓ NestJS API ↔ MongoDB Atlas</span>
              <div className="grid w-full gap-3 @lg:grid-cols-3">
                {[1, 2, 4].map((i) => (
                  <button
                    className="rounded-xl border border-cyan-500/40 bg-cyan-500/5 p-2 hover:bg-cyan-500/15"
                    onClick={() => setTab(i)}
                    key={i}
                  >
                    <ArrowDown
                      aria-hidden
                      className="mx-auto mb-1.5 size-4 text-primary"
                    />
                    {tabs[i]}
                  </button>
                ))}
              </div>
              <ArrowDown aria-hidden className="size-4 text-muted-foreground" />
              <div className="flex flex-wrap justify-center gap-2">
                {s.workers.map((w) => (
                  <button
                    key={w.role}
                    onClick={() => setTab(3)}
                    className="rounded-xl border p-2"
                  >
                    {w.role} worker ·{" "}
                    <span
                      className={
                        w.healthy ? "text-emerald-500" : "text-amber-500"
                      }
                    >
                      {w.healthy ? states.online : states.unavailable}
                    </span>
                  </button>
                ))}
              </div>
              <span>↓ MongoDB Atlas</span>
            </div>
          </details>
          <Trend refresh={refresh} isAr={isAr} />
          <section className="min-w-0 space-y-3">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <Gauge aria-hidden className="size-4 text-primary" />
              {t("زمن استجابة العمليات", "Operation latency")}
            </h3>
            <Table
              cols={[
                t("العملية", "Operation"),
                t("العينات", "Samples"),
                "P50 ms",
                "P95 ms",
                "P99 ms",
              ]}
              rows={Object.entries(s.latency).map(([k, v]) => [
                k,
                v.samples,
                fmt(v.p50),
                fmt(v.p95),
                fmt(v.p99),
              ])}
            />
            <p className="text-muted-foreground">
              {t(
                "آخر 256 عينة ناجحة لكل عملية في الـAPI. قياسات الخادم تشمل كل القواعد.",
                "Last 256 successful API samples per operation. Server totals cover all DBs.",
              )}
            </p>
          </section>
        </>
      )}
      {tab === 1 && (
        <>
          <p>
            {t("من بدء التشغيل", "Since startup")} · {fmt(s.hitPercent)}%
          </p>
          <Table
            cols={["Cache", "Hits", "Misses"]}
            rows={["l1", "l2"].map((k) => [
              k.toUpperCase(),
              fmt(s.cache?.[k + "Hits"]),
              fmt(s.cache?.[k + "Misses"]),
            ])}
          />
        </>
      )}
      {tab === 2 && (
        <Table
          cols={[
            "Queue",
            t("انتظار", "Waiting"),
            t("نشط", "Active"),
            t("مؤجل", "Delayed"),
            t("فشل", "Failed"),
            t("أقدم انتظار بالثواني", "Oldest wait (s)"),
          ]}
          rows={s.backlogs.map(({ name, backlog: b }) => [
            name,
            ...["wait", "active", "delayed", "failed"].map((k) =>
              fmt(b?.counts[k]),
            ),
            b ? fmt(b.oldestWaitingMs / 1000) : "—",
          ])}
        />
      )}
      {tab === 3 && (
        <Table
          cols={[
            "Worker",
            t("الحالة", "Status"),
            t("عمر الإشارة", "Heartbeat age"),
            "Queue",
            t("مكتمل", "Completed"),
            t("محاولات", "Retries"),
            t("فشل", "Failed"),
          ]}
          rows={s.workers.flatMap((w) =>
            w.counters
              .filter(
                (q) =>
                  w.role === "all" ||
                  (q.name === "quiz-queue") === (w.role === "quiz"),
              )
              .map((q) => [
                w.role,
                w.healthy ? states.online : states.unavailable,
                w.age == null ? "—" : fmt(w.age / 1000) + " s",
                q.name,
                ...[q.completed, q.retried, q.failed].map((v) =>
                  w.age == null ? "—" : v,
                ),
              ]),
          )}
        />
      )}
      {tab === 4 && (
        <p dir="ltr">
          API publisher · {s.realtime?.publisher ?? "—"}　 API subscriber ·{" "}
          {s.realtime?.subscriber ?? "—"}　 Redis channels · {m.channels}
        </p>
      )}
      {tab === 5 &&
        (s.connections ? (
          <Table
            cols={[
              t("الخدمة", "Service"),
              "DB",
              t("الاتصالات", "Clients"),
              t("ذاكرة العملاء", "Client memory"),
            ]}
            rows={s.connections.map((c) => [
              c.name,
              c.db,
              c.count,
              fmt(c.bufferBytes / 1024) + " KB",
            ])}
          />
        ) : (
          <p>{states.unavailable}</p>
        ))}
      {tab === 6 && (
        <>
          <p dir="ltr">
            Peak {mb(m.peakBytes)} · RSS {mb(m.rssBytes)} · Fragmentation{" "}
            {fmt(m.fragmentation)}
          </p>
          <Table
            cols={[
              "DB",
              t("المفاتيح", "Keys"),
              t("بانتهاء صلاحية", "Expiring"),
              "Avg TTL (s)",
            ]}
            rows={s.databases.map((d) => [
              db(d.db),
              d.keys,
              d.expiring,
              fmt(d.avgTtlMs / 1000),
            ])}
          />
          <p>
            {t(
              "عينة محدودة من المفاتيح، الأرقام تخص العينة فقط",
              "Sampled keys only, not database totals",
            )}{" "}
            · {s.memory ? clock(s.memory.at) : "—"}
          </p>
          {s.memory && (
            <Table
              cols={["DB", t("الفئة", "Family"), t("العينة", "Samples"), "KB"]}
              rows={s.memory.databases.flatMap((d) =>
                d.groups.map((g) => [
                  db(d.db),
                  g.family,
                  g.keys,
                  fmt(g.bytes / 1024),
                ]),
              )}
            />
          )}
        </>
      )}
    </Card>
  );
}
