import assert from "node:assert/strict";
import { register } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

type HookHarnessState = {
  stateSlots: unknown[];
  stateIndex: number;
  effects: Array<() => void | (() => void)>;
  deletionSectionProps: Record<string, unknown> | null;
  recoveryCardProps: Record<string, unknown> | null;
  deleteCalls: boolean[];
  recoverCalls: number;
  pendingRecovery: boolean;
  firebaseSignInShouldFail: boolean;
  exchangeShouldFail: boolean;
};

const harness: HookHarnessState = {
  stateSlots: [],
  stateIndex: 0,
  effects: [],
  deletionSectionProps: null,
  recoveryCardProps: null,
  deleteCalls: [],
  recoverCalls: 0,
  pendingRecovery: false,
  firebaseSignInShouldFail: false,
  exchangeShouldFail: false,
};

(globalThis as { __recoveryHarness?: HookHarnessState }).__recoveryHarness =
  harness;

const testHookSource = `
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

const reactShimUrl = "test-shim://react";
const rqShimUrl = "test-shim://react-query";
const nextNavShimUrl = "test-shim://next-navigation";
const nextLinkShimUrl = "test-shim://next-link";
const firebaseAuthShimUrl = "test-shim://firebase-auth";
const firebaseLibShimUrl = "test-shim://lib-firebase";
const authSessionShimUrl = "test-shim://auth-session";
const deletionSectionShimUrl = "test-shim://deletion-section";
const recoveryCardShimUrl = "test-shim://recovery-card";

export async function resolve(specifier, context, nextResolve) {
  const parent = context.parentURL ?? "";
  if (specifier === "react" && parent.startsWith("file:") && fileURLToPath(parent).startsWith(srcDir)) {
    return { url: reactShimUrl, shortCircuit: true };
  }
  if (specifier === "@tanstack/react-query") {
    return { url: rqShimUrl, shortCircuit: true };
  }
  if (specifier === "next/navigation") {
    return { url: nextNavShimUrl, shortCircuit: true };
  }
  if (specifier === "next/link") {
    return { url: nextLinkShimUrl, shortCircuit: true };
  }
  if (specifier === "firebase/auth") {
    return { url: firebaseAuthShimUrl, shortCircuit: true };
  }
  if (specifier === "@/lib/firebase") {
    return { url: firebaseLibShimUrl, shortCircuit: true };
  }
  if (specifier === "@/components/providers/auth-session-provider") {
    return { url: authSessionShimUrl, shortCircuit: true };
  }
  if (specifier === "@/components/account/account-deletion-section" && parent.includes("account")) {
    return { url: deletionSectionShimUrl, shortCircuit: true };
  }
  if (specifier === "@/components/account/pending-deletion-recovery-card") {
    return { url: recoveryCardShimUrl, shortCircuit: true };
  }
  if (specifier.startsWith("@/")) {
    const resolved = resolveCandidate(path.join(srcDir, specifier.slice(2)));
    if (resolved) return { url: resolved, shortCircuit: true };
  }
  if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    parent.startsWith("file:") &&
    !path.extname(specifier)
  ) {
    const parentFile = fileURLToPath(parent);
    if (parentFile.startsWith(srcDir)) {
      const resolved = resolveCandidate(path.resolve(path.dirname(parentFile), specifier));
      if (resolved) return { url: resolved, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url === reactShimUrl) {
    return {
      format: "module",
      shortCircuit: true,
      source: \`
        const h = () => globalThis.__recoveryHarness;
        export function useState(initial) {
          const s = h();
          const idx = s.stateIndex++;
          if (!(idx in s.stateSlots)) {
            s.stateSlots[idx] = typeof initial === "function" ? initial() : initial;
          }
          return [s.stateSlots[idx], (next) => {
            s.stateSlots[idx] = typeof next === "function" ? next(s.stateSlots[idx]) : next;
          }];
        }
        export function useEffect(fn) {
          h().effects.push(fn);
        }
        export function useCallback(fn) { return fn; }
        export function Suspense({ children }) { return children; }
        export default { createElement: (type, props, ...children) => ({ type, props: { ...props, children } }) };
      \`,
    };
  }
  if (url === rqShimUrl) {
    return {
      format: "module",
      shortCircuit: true,
      source: \`
        export function useQueryClient() { return { clear: () => {}, setQueryData: () => {} }; }
        export function useMutation({ mutationFn, onSuccess, onError }) {
          return {
            isPending: false,
            mutate: async () => {
              try {
                const res = await mutationFn();
                onSuccess?.(res);
              } catch (err) {
                onError?.(err);
              }
            },
          };
        }
      \`,
    };
  }
  if (url === nextNavShimUrl) {
    return {
      format: "module",
      shortCircuit: true,
      source: 'export function useRouter() { return { replace: () => {}, push: () => {} }; } export function usePathname() { return "/account"; } export function useSearchParams() { return new URLSearchParams(globalThis.window?.location?.search ?? ""); }',
    };
  }
  if (url === nextLinkShimUrl) {
    return {
      format: "module",
      shortCircuit: true,
      source: 'export default function Link(props) { return props; }',
    };
  }
  if (url === firebaseAuthShimUrl) {
    return {
      format: "module",
      shortCircuit: true,
      source: \`
        const h = () => globalThis.__recoveryHarness;
        export async function signInWithEmailAndPassword() {
          if (h().firebaseSignInShouldFail) {
            throw Object.assign(new Error("Bad credentials"), { code: "auth/invalid-credential" });
          }
          return { user: { emailVerified: true, getIdToken: async () => "fb-id-token" } };
        }
        export async function signInWithCustomToken() {
          return { user: { emailVerified: true, getIdToken: async () => "fb-id-token" } };
        }
        export async function signOut() {}
        export async function sendEmailVerification() {}
        export async function sendPasswordResetEmail() {}
        export async function createUserWithEmailAndPassword() { return { user: {} }; }
        export async function updateProfile() {}
      \`,
    };
  }
  if (url === firebaseLibShimUrl) {
    return {
      format: "module",
      shortCircuit: true,
      source: 'export function getFirebaseAuth() { return {}; } export function getInitializedFirebaseAuth() { return null; }',
    };
  }
  if (url === authSessionShimUrl) {
    return {
      format: "module",
      shortCircuit: true,
      source: 'export function useAuthSession() { return { user: { id: "user-b", name: "User B", email: "b@example.com", role: "USER", githubConnected: false }, isReady: true, error: null, refresh: async () => null, clearSession: () => {} }; }',
    };
  }
  if (url === deletionSectionShimUrl) {
    return {
      format: "module",
      shortCircuit: true,
      source: 'export function AccountDeletionSection(props) { globalThis.__recoveryHarness.deletionSectionProps = props; return null; }',
    };
  }
  if (url === recoveryCardShimUrl) {
    return {
      format: "module",
      shortCircuit: true,
      source: 'export function PendingDeletionRecoveryCard(props) { globalThis.__recoveryHarness.recoveryCardProps = props; return null; }',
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
  `data:text/javascript,${encodeURIComponent(testHookSource)}`,
  import.meta.url,
);

const {
  PENDING_DELETION_STORAGE_KEY,
  getPendingAccountDeletion,
  login,
  setPendingAccountDeletion,
} = await import("./api");
const { default: AccountPage } = await import("../app/account/page");
const { default: LoginPage } = await import("../app/login/page");

function collectProps(node: unknown) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) collectProps(child);
    return;
  }
  const el = node as { type?: unknown; props?: Record<string, unknown> };
  if (typeof el.type === "function" && el.props) {
    (el.type as (p: Record<string, unknown>) => unknown)(el.props);
  }
  if (el.props?.children) {
    collectProps(el.props.children);
  }
}

describe("Account recovery cross-user isolation and client marker cleanup", () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  let storageMap: Map<string, string>;

  beforeEach(() => {
    storageMap = new Map<string, string>();
    harness.stateSlots = [];
    harness.stateIndex = 0;
    harness.effects = [];
    harness.deletionSectionProps = null;
    harness.recoveryCardProps = null;
    harness.deleteCalls = [];
    harness.recoverCalls = 0;
    harness.pendingRecovery = false;
    harness.firebaseSignInShouldFail = false;
    harness.exchangeShouldFail = false;

    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        location: {
          search: "",
          pathname: "/login",
          origin: "https://swepack-preview.vercel.app",
        },
        history: { replaceState: () => {} },
        setTimeout: (fn: () => void) => {
          fn();
          return 1;
        },
        clearTimeout: () => {},
        dispatchEvent: () => true,
        localStorage: {
          getItem: (key: string) => storageMap.get(key) ?? null,
          setItem: (key: string, val: string) => {
            storageMap.set(key, val);
          },
          removeItem: (key: string) => {
            storageMap.delete(key);
          },
        },
      },
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        writable: true,
        value: originalWindow,
      });
    }
  });

  it("clears the client recovery marker on successful Firebase login and preserves it on failed login", async () => {
    setPendingAccountDeletion("2099-01-01T00:00:00.000Z");
    assert.ok(getPendingAccountDeletion());

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;

    await assert.rejects(() =>
      login({ email: "b@example.com", password: "wrong" }),
    );
    assert.ok(storageMap.has(PENDING_DELETION_STORAGE_KEY));

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          user: {
            id: "user-b",
            name: "User B",
            email: "b@example.com",
            role: "USER",
            githubConnected: false,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;

    await login({ email: "b@example.com", password: "secret" });
    assert.equal(storageMap.has(PENDING_DELETION_STORAGE_KEY), false);
  });

  it("clears the client recovery marker on GitHub login success (?oauth=success) and preserves it on failed or linked OAuth", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ hasPendingRecovery: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;

    const runEffectsFor = (node: unknown) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const child of node) runEffectsFor(child);
        return;
      }
      const el = node as { type?: unknown; props?: Record<string, unknown> };
      if (typeof el.type === "function") {
        runEffectsFor((el.type as (p: Record<string, unknown>) => unknown)(el.props ?? {}));
        return;
      }
      if (el.props?.children) runEffectsFor(el.props.children);
    };

    // Failed GitHub OAuth preserves marker
    setPendingAccountDeletion("2099-01-01T00:00:00.000Z");
    (window.location as { search: string }).search = "?oauth=failed";
    runEffectsFor(LoginPage());
    for (const effect of harness.effects) effect();
    assert.ok(storageMap.has(PENDING_DELETION_STORAGE_KEY));

    // Linked GitHub OAuth preserves marker
    harness.stateSlots = [];
    harness.stateIndex = 0;
    harness.effects = [];
    (window.location as { search: string }).search = "?oauth=linked";
    runEffectsFor(LoginPage());
    for (const effect of harness.effects) effect();
    assert.ok(storageMap.has(PENDING_DELETION_STORAGE_KEY));

    // Successful GitHub login clears marker
    harness.stateSlots = [];
    harness.stateIndex = 0;
    harness.effects = [];
    (window.location as { search: string }).search = "?oauth=success";
    runEffectsFor(LoginPage());
    for (const effect of harness.effects) effect();
    assert.equal(storageMap.has(PENDING_DELETION_STORAGE_KEY), false);
  });

  it("always invokes authenticated deleteAccount on AccountDeletionSection confirm even when hasPendingRecovery is true, while PendingDeletionRecoveryCard invokes recoverAccountDeletion", async () => {
    const requestedUrls: Array<{ url: string; method: string }> = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      requestedUrls.push({ url, method });
      if (url === "/api/auth/deletion-recovery") {
        return new Response(JSON.stringify({ hasPendingRecovery: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "/api/backend/auth/account/deletion-intent") {
        return new Response(
          JSON.stringify({ pending: true, expiresAt: "2099-01-01T00:00:00.000Z" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          deleted: true,
          message: "Your account has been permanently deleted.",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    // Initial render + mount effect sets hasPendingRecovery = true
    collectProps(AccountPage());
    for (const effect of harness.effects) effect();
    await new Promise((r) => setTimeout(r, 10));

    // Re-render with confirmed = true and hasPendingRecovery = true
    harness.stateSlots[1] = true; // confirmed
    harness.stateSlots[3] = true; // hasPendingRecovery
    harness.stateIndex = 0;
    collectProps(AccountPage());

    assert.ok(harness.deletionSectionProps);
    assert.ok(harness.recoveryCardProps);
    assert.equal(harness.recoveryCardProps.hasPendingRecovery, true);

    (harness.deletionSectionProps.onConfirmDelete as () => void)();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(
      requestedUrls.filter((r) => r.url.startsWith("/api/backend/")),
      [
        { url: "/api/backend/auth/account/deletion-intent", method: "POST" },
        { url: "/api/backend/auth/account", method: "DELETE" },
      ],
    );

    requestedUrls.length = 0;
    (harness.recoveryCardProps.onResumeDeletion as () => void)();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(requestedUrls, [
      { url: "/api/backend/auth/account/deletion-recovery", method: "POST" },
    ]);
  });
});
