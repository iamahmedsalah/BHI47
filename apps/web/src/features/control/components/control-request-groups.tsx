import { Button } from "@/components/ui/button";
import type { ControlPetitionGroup as RequestGroup } from "@/features/control/types";

export function ControlRequestGroups({
  groups,
  courseId,
  courseLevel,
  isAr,
  onSelect,
}: {
  groups: RequestGroup[];
  courseId: string;
  courseLevel: string;
  isAr: boolean;
  onSelect: (id: string, level: string) => void;
}) {
  const levels = new Map<string, RequestGroup[]>();
  for (const group of groups) {
    const courses = levels.get(group.courseLevel) ?? [];
    courses.push(group);
    levels.set(group.courseLevel, courses);
  }
  if (!courseId && !levels.size) return null;
  return (
    <div className="space-y-3">
      {courseId && (
        <Button
          type="button"
          variant="ghost"
          onClick={() => {
            onSelect("", "");
          }}
        >
          {isAr ? "عرض كل المقررات" : "Show all courses"}
        </Button>
      )}
      {Array.from(levels).map(([level, groups]) => (
        <section key={level} className="space-y-2 rounded-xl border p-3">
          <h2 className="text-sm font-semibold">
            {level === "unassigned"
              ? isAr
                ? "مستوى غير محدد"
                : "Unspecified level"
              : isAr
                ? `المستوى ${level}`
                : `Level ${level}`}
          </h2>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {groups.map((group) => (
              <Button
                key={group.courseId}
                type="button"
                variant={
                  courseId === group.courseId && courseLevel === level
                    ? "secondary"
                    : "outline"
                }
                aria-pressed={
                  courseId === group.courseId && courseLevel === level
                }
                className="h-auto min-w-0 flex-wrap justify-between gap-2 whitespace-normal text-start"
                onClick={() => {
                  onSelect(group.courseId, level);
                }}
              >
                <span>
                  <bdi>{group.courseCode}</bdi> ·{" "}
                  {(isAr ? group.courseNameAr : group.courseNameEn) ||
                    group.courseName}
                </span>
                <span className="text-xs text-muted-foreground">
                  {isAr
                    ? `${group.total} طلب · ${group.pending} منتظر`
                    : `${group.total} total · ${group.pending} pending`}
                </span>
              </Button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
