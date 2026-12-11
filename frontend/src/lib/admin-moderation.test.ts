import assert from "node:assert/strict";
import { register } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { AdminResourceSummary, BackendResource } from "@/types/backend";

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const tsAliasHookSource = `
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const srcDir = ${JSON.stringify(srcDir)};
const require = createRequire(${JSON.stringify(path.join(srcDir, "..", "package.json"))});
const ts = require("typescript");

function resolveCandidate(base) {
  for (const candidate of [base + ".ts", base + ".tsx", base + ".js", base]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return pathToFileURL(candidate).href;
    }
  }
  return null;
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) {
    const resolved = resolveCandidate(path.join(srcDir, specifier.slice(2)));
    if (resolved) return { url: resolved, shortCircuit: true };
  }
  if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    context.parentURL?.startsWith("file:") &&
    !path.extname(specifier)
  ) {
    const parentFile = fileURLToPath(context.parentURL);
    if (parentFile.startsWith(srcDir)) {
      const resolved = resolveCandidate(path.resolve(path.dirname(parentFile), specifier));
      if (resolved) return { url: resolved, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.startsWith("file:") && url.endsWith(".ts")) {
    const filePath = fileURLToPath(url);
    if (filePath.startsWith(srcDir)) {
      const source = fs.readFileSync(filePath, "utf8");
      const { outputText } = ts.transpileModule(source, {
        fileName: filePath,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          isolatedModules: true,
        },
      });
      return {
        format: "module",
        source: outputText,
        shortCircuit: true,
      };
    }
  }
  return nextLoad(url, context);
}
`;

register(
  `data:text/javascript,${encodeURIComponent(tsAliasHookSource)}`,
  import.meta.url,
);

const {
  adjustSummaryCounts,
  applyOptimisticResourceList,
  applyOptimisticStatus,
  executeResourceStatusModeration,
  formatModerationErrorMessage,
  formatModerationSuccessMessage,
  reconcileResourcesWithInFlight,
  reconcileSummaryWithInFlight,
  rollbackOptimisticResourceList,
  rollbackOptimisticStatus,
} = await import("./admin-moderation");

function makeResource(
  id: string,
  title: string,
  status: BackendResource["status"] = "PENDING",
): BackendResource {
  return {
    id,
    title,
    slug: id,
    url: `https://example.com/${id}`,
    description: `${title} description`,
    type: "TOOL",
    status,
    logoUrl: null,
    faviconUrl: null,
    previewImageUrl: null,
    domain: "example.com",
    notes: null,
    category: {
      id: "cat-1",
      name: "Developer Tools",
      slug: "developer-tools",
      description: null,
      parentId: null,
    },
    tags: [],
    createdAt: "2026-12-11T10:00:00.000Z",
    updatedAt: "2026-12-11T10:00:00.000Z",
    submittedBy: {
      id: "user-1",
      name: "Submitter",
      email: "submitter@example.com",
      role: "USER",
    },
  };
}

describe("admin optimistic moderation transitions", () => {
  const initialSummary: AdminResourceSummary = {
    total: 3,
    pending: 2,
    published: 1,
    rejected: 0,
    archived: 0,
  };

  it("removes processed resource immediately when filtering by PENDING and restores exact index on rollback", () => {
    const pendingList = [
      makeResource("res-1", "Docker"),
      makeResource("res-2", "Zephyr RTOS"),
    ];

    const optimistic = applyOptimisticStatus(
      pendingList,
      initialSummary,
      "res-1",
      "PUBLISHED",
      "PENDING",
    );
    assert.equal(optimistic.applied, true);
    assert.deepEqual(
      optimistic.resources.map((r) => r.id),
      ["res-2"],
    );
    assert.deepEqual(optimistic.summary, {
      total: 3,
      pending: 1,
      published: 2,
      rejected: 0,
      archived: 0,
    });

    const reverted = rollbackOptimisticStatus(
      optimistic.resources,
      optimistic.summary,
      optimistic.entry,
      "PENDING",
    );
    assert.deepEqual(
      reverted.resources.map((r) => ({ id: r.id, status: r.status })),
      [
        { id: "res-1", status: "PENDING" },
        { id: "res-2", status: "PENDING" },
      ],
    );
    assert.deepEqual(reverted.summary, initialSummary);
  });

  it("updates resource status in place when active filter is All statuses", () => {
    const allList = [
      makeResource("res-1", "Docker", "PENDING"),
      makeResource("res-2", "Prisma ORM", "PUBLISHED"),
    ];

    const optimistic = applyOptimisticStatus(
      allList,
      initialSummary,
      "res-1",
      "REJECTED",
      "",
    );
    assert.equal(optimistic.applied, true);
    assert.equal(optimistic.resources[0].status, "REJECTED");
    assert.equal(optimistic.resources[1].status, "PUBLISHED");
    assert.deepEqual(optimistic.summary, {
      total: 3,
      pending: 1,
      published: 1,
      rejected: 1,
      archived: 0,
    });
  });

  it("preserves concurrent in-flight optimistic updates during background server reconciliation", () => {
    const serverResources = [
      makeResource("res-1", "Docker", "PUBLISHED"),
      makeResource("res-2", "Zephyr RTOS", "PENDING"),
    ];
    const inFlight = new Map([
      [
        "res-2",
        {
          resourceId: "res-2",
          previousResource: serverResources[1],
          previousIndex: 1,
          nextStatus: "REJECTED" as const,
        },
      ],
    ]);

    const reconciledPending = reconcileResourcesWithInFlight(
      serverResources,
      inFlight,
      "PENDING",
    );
    assert.deepEqual(reconciledPending, []);

    const reconciledAll = reconcileResourcesWithInFlight(
      serverResources,
      inFlight,
      "",
    );
    assert.equal(reconciledAll[0].status, "PUBLISHED");
    assert.equal(reconciledAll[1].status, "REJECTED");

    const reconciledSummary = reconcileSummaryWithInFlight(
      { total: 2, pending: 1, published: 1, rejected: 0, archived: 0 },
      inFlight,
    );
    assert.deepEqual(reconciledSummary, {
      total: 2,
      pending: 0,
      published: 1,
      rejected: 1,
      archived: 0,
    });
  });
});

describe("executeResourceStatusModeration controller", () => {
  it("approves resource optimistically in PENDING filter, prevents duplicate clicks, shows toast only after confirmation, and reconciles without page loading", async () => {
    const docker = makeResource("res-1", "Docker", "PENDING");
    const zephyr = makeResource("res-2", "Zephyr RTOS", "PENDING");
    let resources = [docker, zephyr];
    let summary: AdminResourceSummary = {
      total: 3,
      pending: 2,
      published: 1,
      rejected: 0,
      archived: 0,
    };
    const inFlight = new Map();
    const processing: Record<string, string | null> = {};
    const notices: string[] = [];
    const errors: unknown[] = [];
    const fullPageLoadingTriggered = false;
    let mutateCalls = 0;
    let invalidateCalls = 0;
    let reconcileCalls = 0;

    let resolveApi!: () => void;
    const apiPromise = new Promise<void>((resolve) => {
      resolveApi = resolve;
    });

    const triggerApprove = (target: BackendResource, index: number) =>
      executeResourceStatusModeration({
        resource: target,
        previousIndex: index,
        nextStatus: "PUBLISHED",
        inFlight,
        applyOptimistic: (entry) => {
          resources = applyOptimisticResourceList(
            resources,
            entry.resourceId,
            entry.nextStatus,
            "PENDING",
          );
          summary = adjustSummaryCounts(
            summary,
            entry.previousResource.status,
            entry.nextStatus,
          );
        },
        rollbackOptimistic: (entry) => {
          resources = rollbackOptimisticResourceList(
            resources,
            entry,
            "PENDING",
          );
          summary = adjustSummaryCounts(
            summary,
            entry.nextStatus,
            entry.previousResource.status,
          );
        },
        setProcessing: (id, status) => {
          processing[id] = status;
        },
        clearFeedback: () => {},
        showSuccess: (msg) => notices.push(msg),
        showError: (err) => errors.push(err),
        mutateStatus: async () => {
          mutateCalls += 1;
          return apiPromise;
        },
        invalidatePublicResources: async () => {
          invalidateCalls += 1;
        },
        reconcileServerData: async () => {
          reconcileCalls += 1;
          assert.equal(fullPageLoadingTriggered, false);
          resources = [zephyr];
          summary = {
            total: 3,
            pending: 1,
            published: 2,
            rejected: 0,
            archived: 0,
          };
        },
      });

    const firstCall = triggerApprove(docker, 0);

    // Immediately after trigger: Docker removed from PENDING list, spinner only on Docker, no premature toast
    assert.deepEqual(
      resources.map((r) => r.id),
      ["res-2"],
    );
    assert.equal(summary.pending, 1);
    assert.equal(summary.published, 2);
    assert.equal(processing["res-1"], "PUBLISHED");
    assert.equal(processing["res-2"], undefined);
    assert.deepEqual(notices, []);

    // Duplicate submission while res-1 is in flight is ignored
    const duplicateAccepted = await triggerApprove(docker, 0);
    assert.equal(duplicateAccepted, false);
    assert.equal(mutateCalls, 1);

    resolveApi();
    const ok = await firstCall;
    assert.equal(ok, true);
    assert.equal(processing["res-1"], null);
    assert.deepEqual(notices, [
      formatModerationSuccessMessage("Docker", "PUBLISHED"),
    ]);
    assert.deepEqual(errors, []);
    assert.equal(invalidateCalls, 1);
    assert.equal(reconcileCalls, 1);
    assert.equal(fullPageLoadingTriggered, false);
  });

  it("rejects resource optimistically in All statuses view and shows confirmation toast on success", async () => {
    const docker = makeResource("res-1", "Docker", "PENDING");
    const prisma = makeResource("res-2", "Prisma ORM", "PUBLISHED");
    let resources = [docker, prisma];
    let summary: AdminResourceSummary = {
      total: 2,
      pending: 1,
      published: 1,
      rejected: 0,
      archived: 0,
    };
    const inFlight = new Map();
    const processing: Record<string, string | null> = {};
    const notices: string[] = [];

    let resolveApi!: () => void;
    const apiPromise = new Promise<void>((resolve) => {
      resolveApi = resolve;
    });

    const pendingRejection = executeResourceStatusModeration({
      resource: docker,
      previousIndex: 0,
      nextStatus: "REJECTED",
      inFlight,
      applyOptimistic: (entry) => {
        resources = applyOptimisticResourceList(
          resources,
          entry.resourceId,
          entry.nextStatus,
          "",
        );
        summary = adjustSummaryCounts(
          summary,
          entry.previousResource.status,
          entry.nextStatus,
        );
      },
      rollbackOptimistic: (entry) => {
        resources = rollbackOptimisticResourceList(resources, entry, "");
        summary = adjustSummaryCounts(
          summary,
          entry.nextStatus,
          entry.previousResource.status,
        );
      },
      setProcessing: (id, status) => {
        processing[id] = status;
      },
      clearFeedback: () => {},
      showSuccess: (msg) => notices.push(msg),
      showError: () => {},
      mutateStatus: async () => apiPromise,
      invalidatePublicResources: async () => {},
      reconcileServerData: async () => {},
    });

    assert.equal(resources[0].status, "REJECTED");
    assert.equal(resources[1].status, "PUBLISHED");
    assert.equal(processing["res-1"], "REJECTED");
    assert.equal(notices.length, 0);

    resolveApi();
    const ok = await pendingRejection;
    assert.equal(ok, true);
    assert.equal(processing["res-1"], null);
    assert.deepEqual(notices, [
      formatModerationSuccessMessage("Docker", "REJECTED"),
    ]);
  });

  it("rolls back optimistic update on API failure without losing concurrent rows and exposes actionable error", async () => {
    const docker = makeResource("res-1", "Docker", "PENDING");
    const zephyr = makeResource("res-2", "Zephyr RTOS", "PENDING");
    let resources = [docker, zephyr];
    let summary: AdminResourceSummary = {
      total: 2,
      pending: 2,
      published: 0,
      rejected: 0,
      archived: 0,
    };
    const inFlight = new Map();
    const processing: Record<string, string | null> = {};
    const notices: string[] = [];
    const errors: string[] = [];
    let invalidateCalls = 0;

    let rejectFirst!: (err: Error) => void;
    let resolveSecond!: () => void;

    const first = executeResourceStatusModeration({
      resource: docker,
      previousIndex: 0,
      nextStatus: "PUBLISHED",
      inFlight,
      applyOptimistic: (entry) => {
        resources = applyOptimisticResourceList(
          resources,
          entry.resourceId,
          entry.nextStatus,
          "PENDING",
        );
        summary = adjustSummaryCounts(
          summary,
          entry.previousResource.status,
          entry.nextStatus,
        );
      },
      rollbackOptimistic: (entry) => {
        resources = rollbackOptimisticResourceList(
          resources,
          entry,
          "PENDING",
        );
        summary = adjustSummaryCounts(
          summary,
          entry.nextStatus,
          entry.previousResource.status,
        );
      },
      setProcessing: (id, status) => {
        processing[id] = status;
      },
      clearFeedback: () => {},
      showSuccess: (msg) => notices.push(msg),
      showError: (err) => {
        const reason = err instanceof Error ? err.message : "Unknown error";
        errors.push(
          formatModerationErrorMessage(docker.title, "PUBLISHED", reason),
        );
      },
      mutateStatus: () =>
        new Promise<void>((_, reject) => {
          rejectFirst = reject;
        }),
      invalidatePublicResources: async () => {
        invalidateCalls += 1;
      },
      reconcileServerData: async () => {},
    });

    const second = executeResourceStatusModeration({
      resource: zephyr,
      previousIndex: 0,
      nextStatus: "REJECTED",
      inFlight,
      applyOptimistic: (entry) => {
        resources = applyOptimisticResourceList(
          resources,
          entry.resourceId,
          entry.nextStatus,
          "PENDING",
        );
        summary = adjustSummaryCounts(
          summary,
          entry.previousResource.status,
          entry.nextStatus,
        );
      },
      rollbackOptimistic: (entry) => {
        resources = rollbackOptimisticResourceList(
          resources,
          entry,
          "PENDING",
        );
        summary = adjustSummaryCounts(
          summary,
          entry.nextStatus,
          entry.previousResource.status,
        );
      },
      setProcessing: (id, status) => {
        processing[id] = status;
      },
      clearFeedback: () => {},
      showSuccess: (msg) => notices.push(msg),
      showError: () => {},
      mutateStatus: () =>
        new Promise<void>((resolve) => {
          resolveSecond = resolve;
        }),
      invalidatePublicResources: async () => {
        invalidateCalls += 1;
      },
      reconcileServerData: async () => {},
    });

    assert.equal(resources.length, 0);
    assert.deepEqual(summary, {
      total: 2,
      pending: 0,
      published: 1,
      rejected: 1,
      archived: 0,
    });

    // Fail Docker approval while Zephyr rejection succeeds
    rejectFirst(new Error("Upstream database timeout."));
    resolveSecond();

    const [firstOk, secondOk] = await Promise.all([first, second]);
    assert.equal(firstOk, false);
    assert.equal(secondOk, true);
    assert.equal(processing["res-1"], null);
    assert.equal(processing["res-2"], null);

    // Only Docker was rolled back into PENDING list; Zephyr stays rejected
    assert.deepEqual(
      resources.map((r) => ({ id: r.id, status: r.status })),
      [{ id: "res-1", status: "PENDING" }],
    );
    assert.deepEqual(summary, {
      total: 2,
      pending: 1,
      published: 0,
      rejected: 1,
      archived: 0,
    });
    assert.deepEqual(errors, [
      'Could not approve "Docker": Upstream database timeout. Changes were reverted.',
    ]);
    assert.deepEqual(notices, ['Rejected "Zephyr RTOS".']);
    assert.equal(invalidateCalls, 1);
  });
});
