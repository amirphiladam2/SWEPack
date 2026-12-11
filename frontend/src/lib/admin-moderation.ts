import type { AdminResourceSummary, BackendResource } from "@/types/backend";

export type ResourceStatus = BackendResource["status"];

export type InFlightModeration = {
  resourceId: string;
  previousResource: BackendResource;
  previousIndex: number;
  nextStatus: ResourceStatus;
};

const SUMMARY_STATUS_KEY: Record<ResourceStatus, keyof AdminResourceSummary> = {
  PENDING: "pending",
  PUBLISHED: "published",
  REJECTED: "rejected",
  ARCHIVED: "archived",
};

export function matchesStatusFilter(
  resourceStatus: ResourceStatus,
  activeStatusFilter: string,
): boolean {
  return !activeStatusFilter || resourceStatus === activeStatusFilter;
}

export function adjustSummaryCounts(
  summary: AdminResourceSummary,
  fromStatus: ResourceStatus,
  toStatus: ResourceStatus,
): AdminResourceSummary {
  if (fromStatus === toStatus) {
    return summary;
  }
  const fromKey = SUMMARY_STATUS_KEY[fromStatus];
  const toKey = SUMMARY_STATUS_KEY[toStatus];
  return {
    ...summary,
    [fromKey]: Math.max(0, summary[fromKey] - 1),
    [toKey]: summary[toKey] + 1,
  };
}

export function applyOptimisticResourceList(
  resources: BackendResource[],
  resourceId: string,
  nextStatus: ResourceStatus,
  activeStatusFilter: string,
): BackendResource[] {
  const index = resources.findIndex((item) => item.id === resourceId);
  if (index === -1) {
    return resources;
  }
  if (matchesStatusFilter(nextStatus, activeStatusFilter)) {
    return resources.map((item, idx) =>
      idx === index ? { ...item, status: nextStatus } : item,
    );
  }
  return resources.filter((_, idx) => idx !== index);
}

export function rollbackOptimisticResourceList(
  resources: BackendResource[],
  entry: InFlightModeration,
  activeStatusFilter: string,
): BackendResource[] {
  const shouldBeInList = matchesStatusFilter(
    entry.previousResource.status,
    activeStatusFilter,
  );
  const existingIndex = resources.findIndex(
    (item) => item.id === entry.resourceId,
  );

  if (!shouldBeInList) {
    return existingIndex === -1
      ? resources
      : resources.filter((_, idx) => idx !== existingIndex);
  }

  if (existingIndex !== -1) {
    return resources.map((item, idx) =>
      idx === existingIndex ? entry.previousResource : item,
    );
  }

  const insertAt = Math.min(Math.max(0, entry.previousIndex), resources.length);
  return [
    ...resources.slice(0, insertAt),
    entry.previousResource,
    ...resources.slice(insertAt),
  ];
}

export type OptimisticStatusResult =
  | { applied: false; resources: BackendResource[]; summary: AdminResourceSummary }
  | {
      applied: true;
      entry: InFlightModeration;
      resources: BackendResource[];
      summary: AdminResourceSummary;
    };

/**
 * Applies an optimistic status transition to the current resource list and summary.
 * Removes the item immediately when the active status filter excludes `nextStatus`
 * (for example, approving or rejecting while filtering by `PENDING`).
 */
export function applyOptimisticStatus(
  resources: BackendResource[],
  summary: AdminResourceSummary,
  resourceId: string,
  nextStatus: ResourceStatus,
  activeStatusFilter: string,
): OptimisticStatusResult {
  const index = resources.findIndex((item) => item.id === resourceId);
  if (index === -1) {
    return { applied: false, resources, summary };
  }

  const previousResource = resources[index];
  return {
    applied: true,
    entry: {
      resourceId,
      previousResource,
      previousIndex: index,
      nextStatus,
    },
    resources: applyOptimisticResourceList(
      resources,
      resourceId,
      nextStatus,
      activeStatusFilter,
    ),
    summary: adjustSummaryCounts(summary, previousResource.status, nextStatus),
  };
}

/**
 * Reverts a single failed optimistic status mutation without disturbing concurrent
 * optimistic changes on other rows.
 */
export function rollbackOptimisticStatus(
  resources: BackendResource[],
  summary: AdminResourceSummary,
  entry: InFlightModeration,
  activeStatusFilter: string,
): { resources: BackendResource[]; summary: AdminResourceSummary } {
  return {
    resources: rollbackOptimisticResourceList(
      resources,
      entry,
      activeStatusFilter,
    ),
    summary: adjustSummaryCounts(
      summary,
      entry.nextStatus,
      entry.previousResource.status,
    ),
  };
}

/**
 * Reconciles fetched server rows with any mutations that are still in flight so a
 * background refresh never overwrites an ongoing optimistic update.
 */
export function reconcileResourcesWithInFlight(
  serverResources: BackendResource[],
  inFlight: ReadonlyMap<string, InFlightModeration>,
  activeStatusFilter: string,
): BackendResource[] {
  if (inFlight.size === 0 && !activeStatusFilter) {
    return serverResources;
  }

  const nextResources: BackendResource[] = [];
  for (const item of serverResources) {
    const active = inFlight.get(item.id);
    const effectiveStatus = active ? active.nextStatus : item.status;
    if (!matchesStatusFilter(effectiveStatus, activeStatusFilter)) {
      continue;
    }
    nextResources.push(active ? { ...item, status: active.nextStatus } : item);
  }
  return nextResources;
}

export function reconcileSummaryWithInFlight(
  serverSummary: AdminResourceSummary,
  inFlight: ReadonlyMap<string, InFlightModeration>,
): AdminResourceSummary {
  let nextSummary = serverSummary;
  for (const active of inFlight.values()) {
    nextSummary = adjustSummaryCounts(
      nextSummary,
      active.previousResource.status,
      active.nextStatus,
    );
  }
  return nextSummary;
}

export function formatModerationSuccessMessage(
  resourceTitle: string,
  nextStatus: ResourceStatus,
): string {
  if (nextStatus === "PUBLISHED") {
    return `Approved "${resourceTitle}".`;
  }
  if (nextStatus === "REJECTED") {
    return `Rejected "${resourceTitle}".`;
  }
  return `Updated "${resourceTitle}" to ${nextStatus.toLowerCase()}.`;
}

export function formatModerationErrorMessage(
  resourceTitle: string,
  nextStatus: ResourceStatus,
  reason: string,
): string {
  const verb =
    nextStatus === "PUBLISHED"
      ? "approve"
      : nextStatus === "REJECTED"
        ? "reject"
        : "update";
  return `Could not ${verb} "${resourceTitle}": ${reason} Changes were reverted.`;
}

export type ModerationControllerCallbacks = {
  resource: BackendResource;
  previousIndex: number;
  nextStatus: ResourceStatus;
  inFlight: Map<string, InFlightModeration>;
  applyOptimistic: (entry: InFlightModeration) => void;
  rollbackOptimistic: (entry: InFlightModeration) => void;
  setProcessing: (resourceId: string, status: ResourceStatus | null) => void;
  clearFeedback: () => void;
  showSuccess: (message: string) => void;
  showError: (error: unknown) => void;
  mutateStatus: (id: string, nextStatus: ResourceStatus) => Promise<unknown>;
  invalidatePublicResources: () => Promise<void>;
  reconcileServerData: () => Promise<void>;
};

/**
 * Coordinates an optimistic moderation action with duplicate-submission locking,
 * isolated per-resource loading state, post-confirmation toast, rollback on error,
 * and non-disruptive background reconciliation.
 */
export async function executeResourceStatusModeration({
  resource,
  previousIndex,
  nextStatus,
  inFlight,
  applyOptimistic,
  rollbackOptimistic,
  setProcessing,
  clearFeedback,
  showSuccess,
  showError,
  mutateStatus,
  invalidatePublicResources,
  reconcileServerData,
}: ModerationControllerCallbacks): Promise<boolean> {
  if (inFlight.has(resource.id)) {
    return false;
  }

  const entry: InFlightModeration = {
    resourceId: resource.id,
    previousResource: resource,
    previousIndex,
    nextStatus,
  };

  inFlight.set(resource.id, entry);
  setProcessing(resource.id, nextStatus);
  clearFeedback();
  applyOptimistic(entry);

  try {
    await mutateStatus(resource.id, nextStatus);
    inFlight.delete(resource.id);
    setProcessing(resource.id, null);
    showSuccess(formatModerationSuccessMessage(resource.title, nextStatus));
    await invalidatePublicResources();
    await reconcileServerData();
    return true;
  } catch (error) {
    inFlight.delete(resource.id);
    setProcessing(resource.id, null);
    rollbackOptimistic(entry);
    showError(error);
    return false;
  }
}
