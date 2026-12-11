import assert from "node:assert/strict";
import { register } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const tsxAliasHookSource = `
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

const nextLinkStubUrl = pathToFileURL(path.join(srcDir, "__next_link_stub__.mjs")).href;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "next/link") {
    return { url: nextLinkStubUrl, shortCircuit: true };
  }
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
  if (url === nextLinkStubUrl) {
    return {
      format: "module",
      source: 'import React from "react"; export default function Link({ href, children, ...rest }) { return React.createElement("a", { href, ...rest }, children); }',
      shortCircuit: true,
    };
  }
  if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
    const filePath = fileURLToPath(url);
    if (filePath.startsWith(srcDir)) {
      const source = fs.readFileSync(filePath, "utf8");
      const { outputText } = ts.transpileModule(source, {
        fileName: filePath,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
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
  `data:text/javascript,${encodeURIComponent(tsxAliasHookSource)}`,
  import.meta.url,
);

const { AccountDeletionSection } = await import("./account-deletion-section");
const { PendingDeletionRecoveryCard } = await import(
  "./pending-deletion-recovery-card"
);

function renderSection(
  overrides: Partial<React.ComponentProps<typeof AccountDeletionSection>> = {},
): string {
  return renderToStaticMarkup(
    React.createElement(AccountDeletionSection, {
      isDialogOpen: false,
      confirmed: false,
      isDeleting: false,
      deleteError: "",
      onOpenDialog: () => {},
      onCloseDialog: () => {},
      onConfirmedChange: () => {},
      onConfirmDelete: () => {},
      ...overrides,
    }),
  );
}

function findElements(
  node: React.ReactNode,
  predicate: (el: React.ReactElement<Record<string, unknown>>) => boolean,
): Array<React.ReactElement<Record<string, unknown>>> {
  if (!node || typeof node !== "object") return [];
  if (Array.isArray(node)) {
    return node.flatMap((child) => findElements(child, predicate));
  }
  if (!React.isValidElement(node)) return [];
  const el = node as React.ReactElement<Record<string, unknown>>;
  const matches = predicate(el) ? [el] : [];
  const children = el.props?.children as React.ReactNode;
  return [...matches, ...findElements(children, predicate)];
}

describe("AccountDeletionSection", () => {
  it("renders Delete my account trigger without opening the confirmation dialog by default", () => {
    const html = renderSection();
    assert.match(html, />Delete my account<\/button>/);
    assert.match(html, /href="\/privacy"/);
    assert.doesNotMatch(html, /role="dialog"/);
    assert.doesNotMatch(html, /seven-day|grace period/i);

    let opened = 0;
    const tree = AccountDeletionSection({
      isDialogOpen: false,
      confirmed: false,
      isDeleting: false,
      deleteError: "",
      onOpenDialog: () => {
        opened += 1;
      },
      onCloseDialog: () => {},
      onConfirmedChange: () => {},
      onConfirmDelete: () => {},
    });
    const trigger = findElements(tree, (el) => el.type === "button")[0];
    (trigger.props.onClick as () => void)();
    assert.equal(opened, 1);
  });

  it("requires explicit confirmation inside the permanent deletion dialog before deleting", () => {
    const unconfirmedHtml = renderSection({
      isDialogOpen: true,
      confirmed: false,
    });
    assert.match(unconfirmedHtml, /role="dialog"/);
    assert.match(unconfirmedHtml, /Delete your account permanently\?/);
    assert.match(unconfirmedHtml, /permanent and cannot be undone/);
    assert.match(
      unconfirmedHtml,
      /<button[^>]*disabled=""[^>]*>Permanently delete my account<\/button>/,
    );

    const confirmedHtml = renderSection({
      isDialogOpen: true,
      confirmed: true,
    });
    assert.doesNotMatch(
      confirmedHtml,
      /<button[^>]*disabled=""[^>]*>Permanently delete my account<\/button>/,
    );

    let confirmations = 0;
    const unconfirmedTree = AccountDeletionSection({
      isDialogOpen: true,
      confirmed: false,
      isDeleting: false,
      deleteError: "",
      onOpenDialog: () => {},
      onCloseDialog: () => {},
      onConfirmedChange: () => {},
      onConfirmDelete: () => {
        confirmations += 1;
      },
    });
    const unconfirmedForm = findElements(
      unconfirmedTree,
      (el) => el.type === "form",
    )[0];
    (
      unconfirmedForm.props.onSubmit as (e: {
        preventDefault: () => void;
      }) => void
    )({ preventDefault: () => {} });
    assert.equal(confirmations, 0);

    const confirmedTree = AccountDeletionSection({
      isDialogOpen: true,
      confirmed: true,
      isDeleting: false,
      deleteError: "",
      onOpenDialog: () => {},
      onCloseDialog: () => {},
      onConfirmedChange: () => {},
      onConfirmDelete: () => {
        confirmations += 1;
      },
    });
    const confirmedForm = findElements(
      confirmedTree,
      (el) => el.type === "form",
    )[0];
    (
      confirmedForm.props.onSubmit as (e: {
        preventDefault: () => void;
      }) => void
    )({ preventDefault: () => {} });
    assert.equal(confirmations, 1);
  });

  it("prevents duplicate deletes while in flight and renders retry state after partial failures", () => {
    const deletingHtml = renderSection({
      isDialogOpen: true,
      confirmed: true,
      isDeleting: true,
    });
    assert.match(deletingHtml, /aria-busy="true"/);
    assert.match(deletingHtml, /Deleting account…/);

    let confirmations = 0;
    const inFlightTree = AccountDeletionSection({
      isDialogOpen: true,
      confirmed: true,
      isDeleting: true,
      deleteError: "",
      onOpenDialog: () => {},
      onCloseDialog: () => {},
      onConfirmedChange: () => {},
      onConfirmDelete: () => {
        confirmations += 1;
      },
    });
    const form = findElements(inFlightTree, (el) => el.type === "form")[0];
    (
      form.props.onSubmit as (e: { preventDefault: () => void }) => void
    )({ preventDefault: () => {} });
    assert.equal(confirmations, 0);

    const errorHtml = renderSection({
      isDialogOpen: true,
      confirmed: true,
      isDeleting: false,
      deleteError:
        "Your sign-in credentials were removed, but we could not finish deleting your account data. Retry now to complete deletion.",
    });
    assert.match(errorHtml, /role="alert"/);
    assert.match(errorHtml, /Retry now to complete deletion/);
    assert.match(errorHtml, />Retry permanent deletion<\/button>/);
  });
});

describe("PendingDeletionRecoveryCard", () => {
  it("renders unauthenticated resume UI, handles in-flight clicks, and surfaces expired recovery notices without claiming deletion succeeded", () => {
    const hiddenHtml = renderToStaticMarkup(
      React.createElement(PendingDeletionRecoveryCard, {
        hasPendingRecovery: false,
        isRecovering: false,
        recoveryError: "",
        onResumeDeletion: () => {},
      }),
    );
    assert.equal(hiddenHtml, "");

    const pendingHtml = renderToStaticMarkup(
      React.createElement(PendingDeletionRecoveryCard, {
        hasPendingRecovery: true,
        isRecovering: false,
        recoveryError: "",
        onResumeDeletion: () => {},
      }),
    );
    assert.match(pendingHtml, /Incomplete account deletion/);
    assert.match(pendingHtml, />Complete account deletion<\/button>/);

    let resumed = 0;
    const activeTree = PendingDeletionRecoveryCard({
      hasPendingRecovery: true,
      isRecovering: false,
      recoveryError: "",
      onResumeDeletion: () => {
        resumed += 1;
      },
    });
    const resumeButton = findElements(activeTree, (el) => el.type === "button")[0];
    (resumeButton.props.onClick as () => void)();
    assert.equal(resumed, 1);

    const expiredNoticeHtml = renderToStaticMarkup(
      React.createElement(PendingDeletionRecoveryCard, {
        hasPendingRecovery: false,
        isRecovering: false,
        recoveryError: "",
        recoveryNotice:
          "This incomplete deletion recovery session has expired or was already completed. Sign in again to check your account status.",
        onResumeDeletion: () => {},
      }),
    );
    assert.match(expiredNoticeHtml, /Account deletion recovery unavailable/);
    assert.match(expiredNoticeHtml, /Sign in again to check your account status/);
    assert.doesNotMatch(expiredNoticeHtml, /Complete account deletion/);
  });
});
