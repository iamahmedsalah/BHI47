"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { getApiErrorMessage } from "@/lib/api";
import { controlKeys, type ControlPetitionFilters } from "../api";
import {
  loadPendingPetitionDecisions,
  savePetitionDecisions,
  type PetitionDecision,
} from "../petition-decisions";
import type { ControlPetition } from "../types";

type Batch = {
  course: string;
  decision: PetitionDecision;
  petitions: ControlPetition[];
  skipped: number;
};

export function ControlPetitionBulkDecisions({
  isAr,
  course,
  filters,
  selectedIds,
  eligible,
  clearSelection,
}: {
  isAr: boolean;
  course: string;
  filters: ControlPetitionFilters & { courseId: string };
  selectedIds: readonly string[];
  eligible: (petition: ControlPetition) => boolean;
  clearSelection: () => void;
}) {
  const queryClient = useQueryClient();
  const [batch, setBatch] = useState<Batch | null>(null);
  const prepare = useMutation({
    mutationFn: async ({
      decision,
      selected,
    }: {
      decision: PetitionDecision;
      selected?: readonly string[];
    }) => {
      const petitions = await loadPendingPetitionDecisions(
        filters,
        eligible,
        selected,
      );
      return {
        course,
        decision,
        petitions,
        skipped: selected ? selected.length - petitions.length : 0,
      };
    },
    onSuccess: (snapshot) => setBatch(snapshot),
    onError: (error) => toast.error(getApiErrorMessage(error)),
  });
  const save = useMutation({
    mutationFn: (snapshot: Batch) =>
      savePetitionDecisions(snapshot.petitions, snapshot.decision),
    onSuccess: () => {
      clearSelection();
      void queryClient.invalidateQueries({ queryKey: controlKeys.all });
    },
  });

  const busy = prepare.isPending || save.isPending;
  const selectionCount = selectedIds.length;
  const changes =
    batch?.petitions.reduce(
      (sum, petition) => sum + petition.items.length,
      0,
    ) ?? 0;
  const approving = batch?.decision === "APPROVED";
  const close = () => {
    if (save.isPending) return;
    setBatch(null);
    save.reset();
  };

  return (
    <>
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/5 p-3">
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-semibold">{course}</p>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {selectionCount > 0
              ? isAr
                ? `${selectionCount} طلب محدد`
                : `${selectionCount} petitions selected`
              : isAr
                ? "كل الطلبات المنتظرة المطابقة للفلاتر"
                : "All pending petitions matching the filters"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {prepare.isPending && (
            <Loader2
              aria-hidden="true"
              className="size-4 animate-spin text-primary"
            />
          )}
          <Button
            size="sm"
            disabled={busy}
            onClick={() => prepare.mutate({ decision: "APPROVED" })}
          >
            <CheckCircle2 aria-hidden="true" />
            {isAr ? "موافقة على الكل" : "Approve all"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="text-destructive"
            disabled={busy}
            onClick={() => prepare.mutate({ decision: "REJECTED" })}
          >
            <XCircle aria-hidden="true" />
            {isAr ? "رفض الكل" : "Reject all"}
          </Button>
          {selectionCount > 0 && (
            <>
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  prepare.mutate({
                    decision: "APPROVED",
                    selected: selectedIds,
                  })
                }
              >
                <CheckCircle2 aria-hidden="true" />
                {isAr ? "موافقة على المحدد" : "Approve selected"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="text-destructive"
                disabled={busy}
                onClick={() =>
                  prepare.mutate({
                    decision: "REJECTED",
                    selected: selectedIds,
                  })
                }
              >
                <XCircle aria-hidden="true" />
                {isAr ? "رفض المحدد" : "Reject selected"}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={clearSelection}
              >
                {isAr ? "إلغاء التحديد" : "Clear selection"}
              </Button>
            </>
          )}
        </div>
      </section>
      {batch && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) close();
          }}
        >
          <DialogContent
            flush
            dir={isAr ? "rtl" : "ltr"}
            closeButtonClassName={save.isPending ? "hidden" : undefined}
            className="max-w-lg"
          >
            <DialogHeader>
              <DialogTitle>
                {save.data
                  ? isAr
                    ? "نتيجة البت في الالتماسات"
                    : "Petition decision results"
                  : approving
                    ? isAr
                      ? "تأكيد الموافقة"
                      : "Confirm approval"
                    : isAr
                      ? "تأكيد الرفض"
                      : "Confirm rejection"}
              </DialogTitle>
              <DialogDescription>{batch.course}</DialogDescription>
            </DialogHeader>
            <DialogBody>
              {save.data ? (
                <>
                  <p role="status" className="text-sm font-medium">
                    {isAr
                      ? `تم حفظ ${save.data.saved} من ${batch.petitions.length} طلب. تعديلات الطلاب: ${save.data.approved} موافقة، ${save.data.rejected} رفض.`
                      : `Saved ${save.data.saved} of ${batch.petitions.length} petitions. Student changes: ${save.data.approved} approved, ${save.data.rejected} rejected.`}
                  </p>
                  {save.data.failures.length > 0 && (
                    <ul className="space-y-2 text-sm">
                      {save.data.failures.map(({ petition, message }) => (
                        <li
                          key={petition.id}
                          className="rounded-xl border border-destructive/35 p-2"
                        >
                          <p className="font-semibold">{petition.reason}</p>
                          <p className="flex flex-wrap gap-2 text-xs text-muted-foreground">
                            {petition.items.map(
                              ({ studentId, studentCode }) => (
                                <bdi key={studentId}>{studentCode}</bdi>
                              ),
                            )}
                          </p>
                          <p className="text-muted-foreground">{message}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              ) : (
                <p className="text-sm font-medium">
                  {batch.petitions.length === 0
                    ? isAr
                      ? "لا توجد طلبات منتظرة يمكنك البت فيها ضمن التحديد الحالي."
                      : "There are no pending petitions you can decide in this selection."
                    : isAr
                      ? `${approving ? "الموافقة على" : "رفض"} ${batch.petitions.length} طلب، تشمل ${changes} تعديل درجات للطلاب.`
                      : `${approving ? "Approve" : "Reject"} ${batch.petitions.length} ${batch.petitions.length === 1 ? "petition" : "petitions"} covering ${changes} student grade ${changes === 1 ? "change" : "changes"}.`}
                </p>
              )}
              {batch.skipped > 0 && (
                <p className="text-xs text-muted-foreground">
                  {isAr
                    ? `${batch.skipped} من الطلبات المحددة خرجت من النطاق أو لم تعد متاحة للبت.`
                    : `${batch.skipped} selected petitions are outside the current scope or can no longer be decided.`}
                </p>
              )}
            </DialogBody>
            <DialogFooter>
              {!save.data && batch.petitions.length > 0 && (
                <Button
                  variant={approving ? "default" : "destructive"}
                  disabled={save.isPending}
                  onClick={() => save.mutate(batch)}
                >
                  {save.isPending && (
                    <Loader2 aria-hidden="true" className="animate-spin" />
                  )}
                  {approving
                    ? isAr
                      ? "تأكيد الموافقة"
                      : "Confirm approval"
                    : isAr
                      ? "تأكيد الرفض"
                      : "Confirm rejection"}
                </Button>
              )}
              <Button
                variant="outline"
                disabled={save.isPending}
                onClick={close}
              >
                {save.data || batch.petitions.length === 0
                  ? isAr
                    ? "إغلاق"
                    : "Close"
                  : isAr
                    ? "إلغاء"
                    : "Cancel"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
