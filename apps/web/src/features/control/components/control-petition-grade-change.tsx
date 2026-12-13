import { ArrowRight } from "lucide-react";
import type { GradeStatus } from "@student-portal/shared";
import type { ControlPetitionItem } from "../types";

const statusLabels: Record<GradeStatus, { ar: string; en: string }> = {
  withdrawn: { ar: "منسحب", en: "Withdrawn" },
  present: { ar: "حاضر", en: "Present" },
  absent: { ar: "غائب", en: "Absent" },
  excused: { ar: "بعذر", en: "Excused" },
  banned: { ar: "محروم", en: "Banned" },
  withheld: { ar: "محجوبة", en: "Withheld" },
  incomplete: { ar: "غير مكتمل", en: "Incomplete" },
};

export function ControlPetitionGradeChange({
  item,
  isAr,
}: {
  item: ControlPetitionItem;
  isAr: boolean;
}) {
  const language = isAr ? "ar" : "en";
  function label(status: GradeStatus | null, score: number | null) {
    if (status && status !== "present") return statusLabels[status][language];
    if (score !== null) return String(score);
    return isAr ? "لم يُرصد" : "Unentered";
  }

  const before = label(item.currentStatus, item.currentScore);
  const after = label(item.proposedStatus, item.proposedScore);
  return (
    <span
      dir={isAr ? "rtl" : "ltr"}
      className="inline-flex items-center gap-1 whitespace-nowrap"
      role="group"
      aria-label={
        isAr ? `من ${before} إلى ${after}` : `From ${before} to ${after}`
      }
    >
      <bdi className="rounded-squircle border border-border/70 bg-card px-1.5 py-0.5">
        {before}
      </bdi>
      <ArrowRight
        aria-hidden="true"
        className="size-3.5 shrink-0 text-primary rtl:rotate-180"
      />
      <bdi className="rounded-squircle border border-primary/40 bg-primary/15 px-1.5 py-0.5 font-bold text-primary">
        {after}
      </bdi>
    </span>
  );
}
