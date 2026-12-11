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

const { ApiError } = await import("@/lib/api");
const { AccountDeletionSection } = await import("./account-deletion-section");

function renderSection(
  overrides: Partial<React.ComponentProps<typeof AccountDeletionSection>> = {},
): string {
  return renderToStaticMarkup(
    React.createElement(AccountDeletionSection, {
      isLoading: false,
      isError: false,
      isFetching: false,
      deletionRequest: null,
      confirmed: false,
      onConfirmedChange: () => {},
      isSubmitting: false,
      submitError: "",
      onSubmit: () => {},
      onRetry: () => {},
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
  it("renders explanatory copy, checkbox, and disabled submit button when no deletion request exists", () => {
    const html = renderSection({ deletionRequest: null, confirmed: false });
    assert.match(html, /Request account deletion/);
    assert.match(html, /href="\/privacy"/);
    assert.match(html, /type="checkbox"/);
    assert.match(html, /<button[^>]*disabled=""[^>]*>Submit deletion request<\/button>/);

    const enabledHtml = renderSection({ deletionRequest: null, confirmed: true });
    assert.doesNotMatch(
      enabledHtml,
      /<button[^>]*disabled=""[^>]*>Submit deletion request<\/button>/,
    );
    assert.match(enabledHtml, />Submit deletion request<\/button>/);

    let submits = 0;
    const unconfirmedTree = AccountDeletionSection({
      isLoading: false,
      isError: false,
      deletionRequest: null,
      confirmed: false,
      onConfirmedChange: () => {},
      isSubmitting: false,
      submitError: "",
      onSubmit: () => {
        submits += 1;
      },
      onRetry: () => {},
    });
    const unconfirmedForm = findElements(unconfirmedTree, (el) => el.type === "form")[0];
    (unconfirmedForm.props.onSubmit as (e: { preventDefault: () => void }) => void)({
      preventDefault: () => {},
    });
    assert.equal(submits, 0);

    const confirmedTree = AccountDeletionSection({
      isLoading: false,
      isError: false,
      deletionRequest: null,
      confirmed: true,
      onConfirmedChange: () => {},
      isSubmitting: false,
      submitError: "",
      onSubmit: () => {
        submits += 1;
      },
      onRetry: () => {},
    });
    const confirmedForm = findElements(confirmedTree, (el) => el.type === "form")[0];
    (confirmedForm.props.onSubmit as (e: { preventDefault: () => void }) => void)({
      preventDefault: () => {},
    });
    assert.equal(submits, 1);
  });

  it("disables repeated submission while pending and renders pending status after submission", () => {
    const submittingHtml = renderSection({
      deletionRequest: null,
      confirmed: true,
      isSubmitting: true,
    });
    assert.match(submittingHtml, /aria-busy="true"/);
    assert.match(submittingHtml, /Submitting request…/);
    assert.match(submittingHtml, /<button[^>]*disabled=""[^>]*>/);

    let submits = 0;
    const pendingTree = AccountDeletionSection({
      isLoading: false,
      isError: false,
      deletionRequest: null,
      confirmed: true,
      isSubmitting: true,
      submitError: "",
      onConfirmedChange: () => {},
      onSubmit: () => {
        submits += 1;
      },
      onRetry: () => {},
    });
    const pendingForm = findElements(pendingTree, (el) => el.type === "form")[0];
    (pendingForm.props.onSubmit as (e: { preventDefault: () => void }) => void)({
      preventDefault: () => {},
    });
    assert.equal(submits, 0);

    const pendingHtml = renderSection({
      deletionRequest: {
        status: "PENDING",
        requestedAt: "2026-12-11T10:00:00.000Z",
      },
    });
    assert.match(
      pendingHtml,
      /Your request is pending\. No account data has been deleted\. Submitted 12\/11\/2026\./,
    );
    assert.doesNotMatch(pendingHtml, /Submit deletion request/);
    assert.doesNotMatch(pendingHtml, /type="checkbox"/);
  });

  it("renders an actionable status-check error and Retry button that triggers refetch", () => {
    let retries = 0;
    const errorHtml = renderSection({
      isError: true,
      error: new ApiError("Service temporarily unavailable.", 503),
      onRetry: () => {
        retries += 1;
      },
    });
    assert.match(
      errorHtml,
      /We couldn&#x27;t check your request status: Service temporarily unavailable\./,
    );
    assert.match(errorHtml, /<button[^>]*type="button"[^>]*>Retry<\/button>/);

    const element = AccountDeletionSection({
      isLoading: false,
      isError: true,
      isFetching: false,
      error: new ApiError("Service temporarily unavailable.", 503),
      deletionRequest: null,
      confirmed: false,
      onConfirmedChange: () => {},
      isSubmitting: false,
      submitError: "",
      onSubmit: () => {},
      onRetry: () => {
        retries += 1;
      },
    });
    const retryButton = findElements(
      element,
      (el) => el.type === "button" && el.props.children === "Retry",
    )[0];
    assert.ok(retryButton);
    (retryButton.props.onClick as () => void)();
    assert.equal(retries, 1);

    const retryingHtml = renderSection({
      isError: true,
      isFetching: true,
    });
    assert.match(retryingHtml, /<button[^>]*disabled=""[^>]*>Retrying…<\/button>/);
  });
});
