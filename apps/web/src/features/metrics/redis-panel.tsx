"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { redisSeries, type RedisSnapshot } from "./api";

type Sample = NonNullable<RedisSnapshot["sample"]>;
const mb = (n: number) => (n / 1048576).toFixed(2) + " MB";
const fmt = (n?: number | null) =>
  n == null ? "—" : Number(n.toFixed(2)).toLocaleString("en-US");
const clock = (n: number) => new Date(n).toLocaleString();
const fields = {
  usedBytes: "RAM · MB",
  clients: "Clients",
  ops: "Ops/s",
  cpuPercent: "CPU · %",
  inKbps: "IN · KB/s",
  outKbps: "OUT · KB/s",
  hitPercent: "Cache hit %",
  p50: "PING P50 · ms",
  p95: "PING P95 · ms",
  p99: "PING P99 · ms",
  avgTtlMs: "Cache DB TTL · ms",
  wait: "Quiz waiting",
  oldestWaitingMs: "Quiz wait · ms",
  completed: "Quiz jobs/s",
};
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
    <div className="space-y-2 rounded-xl border p-3">
      <div className="flex flex-wrap items-center gap-3">
        <select
          aria-label={isAr ? "المؤشر" : "Metric"}
          className="rounded-lg border bg-background p-2"
          value={field}
          onChange={(e) => setField(e.target.value)}
        >
          {Object.entries(fields).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <select
          aria-label={isAr ? "الفترة" : "Window"}
          className="rounded-lg border bg-background p-2"
          value={range}
          onChange={(e) => setRange(e.target.value)}
        >
          {["5m", "15m", "1h", "6h", "24h", "7d"].map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
        <span>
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
      {points.length > 1 ? (
        <div dir="ltr">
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
          <div className="flex justify-between text-muted-foreground">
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
    </div>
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
    <div className="overflow-x-auto">
      <table className="w-full whitespace-nowrap text-start">
        <thead>
          <tr>
            {cols.map((col) => (
              <th
                key={col}
                className="p-2 text-start font-medium text-muted-foreground"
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
                <td key={j} className="p-2 font-mono">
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
  const db = (n: number) => "DB " + n;
  const dashboard = [
    [
      t("الذاكرة", "Memory"),
      mb(m.usedBytes) + " / " + (m.maxBytes ? mb(m.maxBytes) : "∞"),
    ],
    [t("الاتصالات", "Clients"), fmt(m.clients) + " / " + fmt(m.maxClients)],
    ["Ops/s", fmt(m.ops)],
    ["PING P95", fmt(s.latency.ping.p95) + " ms"],
    ["CPU · 1 core", fmt(s.cpuPercent) + " %"],
    ["IN / OUT", fmt(m.inKbps) + " / " + fmt(m.outKbps) + " KB/s"],
    ["AOF · " + s.policy, !s.aof ? "OFF" : s.aofOk ? "OK" : "ERROR"],
    [
      t("رفض / طرد", "Rejected / evicted"),
      fmt(m.rejected) + " / " + fmt(m.evicted),
    ],
  ];
  return (
    <Card className="min-w-0 gap-4 p-4 text-xs sm:p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-base font-semibold">
          {t("Redis المحلي", "Local Redis")}
        </h2>
        <span
          className={
            snapshot.state === "online" ? "text-emerald-500" : "text-amber-500"
          }
        >
          {states[snapshot.state]}
        </span>
        <span className="text-muted-foreground">
          {t("آخر عينة", "Last sample")} <bdi>{clock(s.at)}</bdi> ·{" "}
          {snapshot.intervalMs / 1000}s
        </span>
        <div className="ms-auto flex gap-2">
          {(["csv", "json"] as const).map((f) => (
            <button
              className="rounded-lg border px-3 py-2 uppercase hover:bg-muted"
              key={f}
              onClick={() => download(s, f)}
            >
              {f}
            </button>
          ))}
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
        <div className="flex flex-wrap gap-2">
          {s.alerts.map((a) => (
            <span
              key={a.id}
              className={
                a.level === "critical" ? "text-rose-500" : "text-amber-500"
              }
            >
              {a.level === "critical"
                ? t("حرج", "Critical")
                : t("تنبيه", "Warning")}{" "}
              · {a.id}
            </span>
          ))}
        </div>
      )}
      <nav
        aria-label={t("مكونات Redis", "Redis components")}
        className="flex flex-wrap gap-2"
      >
        {tabs.map((name, i) => (
          <button
            key={name}
            aria-pressed={i === tab}
            className="rounded-xl border px-3 py-2 hover:bg-muted aria-pressed:border-cyan-500 aria-pressed:bg-cyan-500/10"
            onClick={() => setTab(i)}
          >
            {name}
          </button>
        ))}
      </nav>
      {tab === 0 && (
        <>
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {dashboard.map(([title, v]) => (
              <div key={title} className="rounded-xl bg-muted/50 p-3">
                <span className="text-muted-foreground">{title}</span>
                <bdi
                  dir="ltr"
                  className="mt-1 block font-mono text-sm font-semibold"
                >
                  {v}
                </bdi>
              </div>
            ))}
          </div>
          <details className="rounded-xl border p-3">
            <summary className="cursor-pointer font-semibold">
              {t(
                "مسار طلبات الامتحان على الخادم",
                "Exam request flow on the VPS",
              )}
            </summary>
            <div
              dir="ltr"
              className="mt-4 grid justify-items-center gap-1 text-center"
            >
              <span>Next.js ← Nginx</span>
              <span>↓ NestJS API ↔ MongoDB Atlas</span>
              <div className="grid w-full grid-cols-3 gap-2">
                {[1, 2, 4].map((i) => (
                  <button
                    className="rounded-xl border border-cyan-500/40 bg-cyan-500/5 p-2 hover:bg-cyan-500/15"
                    onClick={() => setTab(i)}
                    key={i}
                  >
                    ↓<br />
                    {tabs[i]}
                  </button>
                ))}
              </div>
              <span>↓</span>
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
          <Table
            cols={[
              t("العملية", "Operation"),
              "N",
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
              "آخر ٢٥٦ عينة ناجحة لكل عملية في الـAPI. قياسات الخادم تشمل كل القواعد.",
              "Last 256 successful API samples per operation. Server totals cover all DBs.",
            )}
          </p>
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
