import {
  decideControlPetition,
  listControlPetitions,
  type ControlPetitionFilters,
} from "./api";
import type { ControlPetition } from "./types";
import { getApiErrorMessage } from "@/lib/api";

export type PetitionDecision = "APPROVED" | "REJECTED";

export function canDecidePetition(
  petition: ControlPetition,
  userId: string,
  isAdmin: boolean,
) {
  return (
    petition.status === "PENDING" &&
    (isAdmin || petition.requestedBy.id !== userId)
  );
}

export async function loadPendingPetitionDecisions(
  filters: ControlPetitionFilters & { courseId: string },
  eligible: (petition: ControlPetition) => boolean,
  selectedIds?: readonly string[],
) {
  const pending = new Map<string, ControlPetition>();
  const selected = selectedIds ? new Set(selectedIds) : null;
  const first = await listControlPetitions({
    ...filters,
    status: "PENDING",
    page: 1,
    limit: 100,
  });
  for (let page = 1; page <= Math.max(1, first.totalPages); page++) {
    const { items } =
      page === 1
        ? first
        : await listControlPetitions({
            ...filters,
            status: "PENDING",
            page,
            limit: 100,
          });
    for (const petition of items) {
      if (
        petition.courseId === filters.courseId &&
        eligible(petition) &&
        (!selected || selected.has(petition.id))
      ) {
        pending.set(petition.id, petition);
      }
    }
    if (selected && pending.size === selected.size) break;
  }
  return [...pending.values()];
}

export async function savePetitionDecisions(
  petitions: readonly ControlPetition[],
  decision: PetitionDecision,
) {
  let saved = 0;
  let approved = 0;
  let rejected = 0;
  const failures: { petition: ControlPetition; message: string }[] = [];
  for (const petition of petitions) {
    try {
      const updated = await decideControlPetition(petition.id, {
        items: petition.items.map(({ studentId }) => ({ studentId, decision })),
      });
      saved++;
      approved += updated.counts.approved;
      rejected += updated.counts.rejected;
    } catch (error) {
      failures.push({ petition, message: getApiErrorMessage(error) });
    }
  }
  return { saved, approved, rejected, failures };
}
