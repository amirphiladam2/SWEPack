import assert from "node:assert/strict";
import { register } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

type NavbarHarnessState = {
  stateSlots: unknown[];
  refSlots: Array<{ current: unknown }>;
  stateIndex: number;
  refIndex: number;
  pushedRoutes: string[];
  removedQueryKeys: unknown[];
  clearSessionCalls: number;
  firebaseSignOutCalls: number;
  firebaseSignOutError: Error | null;
  firebaseInitialized: boolean;
  user: {
    id: string;
    name: string;
    email: string;
    role: "USER" | "ADMIN";
    githubConnected: boolean;
  } | null;
};

const harness: NavbarHarnessState = {
  stateSlots: [],
  refSlots: [],
  stateIndex: 0,
  refIndex: 0,
  pushedRoutes: [],
  removedQueryKeys: [],
  clearSessionCalls: 0,
  firebaseSignOutCalls: 0,
  firebaseSignOutError: null,
  firebaseInitialized: true,
  user: {
    id: "user-1",
    name: "Test User",
    email: "test@example.com",
    role: "USER",
    githubConnected: true,
  },
};

(globalThis as { __navbarLogoutHarness?: NavbarHarnessState }).__navbarLogoutHarness =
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

const shims = {
  "react": "navbar-shim://react",
  "react/jsx-runtime": "navbar-shim://jsx-runtime",
  "@tanstack/react-query": "navbar-shim://react-query",
  "next/link": "navbar-shim://next-link",
  "next/navigation": "navbar-shim://next-navigation",
  "lucide-react": "navbar-shim://lucide-react",
  "firebase/auth": "navbar-shim://firebase-auth",
  "@/lib/firebase": "navbar-shim://lib-firebase",
  "@/components/layout/theme-toggle": "navbar-shim://theme-toggle",
  "@/components/providers/auth-session-provider": "navbar-shim://auth-session",
};

export async function resolve(specifier, context, nextResolve) {
  if (specifier in shims) {
    return { url: shims[specifier], shortCircuit: true };
  }
  if (specifier === "next/server") {
    return nextResolve("next/server.js", context);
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
  if (url === "navbar-shim://react") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`
        export function useState(initial) {
          const h = globalThis.__navbarLogoutHarness;
          const idx = h.stateIndex++;
          if (!(idx in h.stateSlots)) {
            h.stateSlots[idx] = typeof initial === "function" ? initial() : initial;
          }
          const setState = (next) => {
            h.stateSlots[idx] = typeof next === "function" ? next(h.stateSlots[idx]) : next;
          };
          return [h.stateSlots[idx], setState];
        }
        export function useRef(initial) {
          const h = globalThis.__navbarLogoutHarness;
          const idx = h.refIndex++;
          if (!(idx in h.refSlots)) {
            h.refSlots[idx] = { current: initial };
          }
          return h.refSlots[idx];
        }
      \`,
    };
  }
  if (url === "navbar-shim://jsx-runtime") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`
        export const Fragment = Symbol("Fragment");
        export function jsx(type, props) {
          return { type, props: props ?? {} };
        }
        export const jsxs = jsx;
      \`,
    };
  }
  if (url === "navbar-shim://react-query") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`
        export function useQueryClient() {
          return {
            removeQueries: (filter) => {
              globalThis.__navbarLogoutHarness.removedQueryKeys.push(filter?.queryKey);
            },
          };
        }
      \`,
    };
  }
  if (url === "navbar-shim://next-link") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`export default function Link(props) { return { type: "a", props }; }\`,
    };
  }
  if (url === "navbar-shim://next-navigation") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`
        export function usePathname() { return "/account"; }
        export function useRouter() {
          return {
            push: (href) => {
              globalThis.__navbarLogoutHarness.pushedRoutes.push(href);
            },
          };
        }
      \`,
    };
  }
  if (url === "navbar-shim://lucide-react") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`
        export function Layers() { return null; }
        export function LogOut() { return null; }
        export function Menu() { return null; }
        export function Plus() { return null; }
        export function User() { return null; }
        export function X() { return null; }
      \`,
    };
  }
  if (url === "navbar-shim://firebase-auth") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`
        export function createUserWithEmailAndPassword() {}
        export function sendEmailVerification() {}
        export function sendPasswordResetEmail() {}
        export function signInWithCustomToken() {}
        export function signInWithEmailAndPassword() {}
        export function updateProfile() {}
        export async function signOut() {
          const h = globalThis.__navbarLogoutHarness;
          h.firebaseSignOutCalls++;
          if (h.firebaseSignOutError) {
            throw h.firebaseSignOutError;
          }
        }
      \`,
    };
  }
  if (url === "navbar-shim://lib-firebase") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`
        export function getFirebaseAuth() { return {}; }
        export function getInitializedFirebaseAuth() {
          return globalThis.__navbarLogoutHarness.firebaseInitialized ? {} : null;
        }
      \`,
    };
  }
  if (url === "navbar-shim://theme-toggle") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`export function ThemeToggle() { return null; }\`,
    };
  }
  if (url === "navbar-shim://auth-session") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`
        export function useAuthSession() {
          const h = globalThis.__navbarLogoutHarness;
          return {
            user: h.user,
            isReady: true,
            clearSession: () => {
              h.clearSessionCalls++;
            },
          };
        }
      \`,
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

type ElementNode = {
  type: unknown;
  props: Record<string, unknown>;
};

const { NextRequest } = await import("next/server");
const { Navbar } = await import("./navbar");
const { ApiError, logout } = await import("@/lib/api");
const { POST: proxyPost } = await import(
  "@/app/api/backend/[...path]/route"
);

function renderNavbar(): ElementNode {
  harness.stateIndex = 0;
  harness.refIndex = 0;
  return Navbar() as unknown as ElementNode;
}

function collectText(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(collectText).join("");
  }
  if (node && typeof node === "object" && "props" in node) {
    const props = (node as ElementNode).props;
    return collectText(props.children);
  }
  return "";
}

function findElement(
  node: unknown,
  predicate: (el: ElementNode) => boolean,
): ElementNode | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, predicate);
      if (found) return found;
    }
    return null;
  }
  if ("props" in node) {
    const el = node as ElementNode;
    if (predicate(el)) return el;
    return findElement(el.props.children, predicate);
  }
  return null;
}

function openAccountMenuAndFindSignOut() {
  const initialTree = renderNavbar();
  const menuBtn = findElement(
    initialTree,
    (el) => el.type === "button" && el.props["aria-label"] === "Open account menu",
  );
  assert.ok(menuBtn, "expected Open account menu button");
  (menuBtn.props.onClick as () => void)();

  const openTree = renderNavbar();
  const signOutBtn = findElement(
    openTree,
    (el) =>
      el.type === "button" &&
      el.props.role === "menuitem" &&
      collectText(el).includes("Sign"),
  );
  assert.ok(signOutBtn, "expected Sign out button");
  return signOutBtn;
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("logout race-condition and error-handling regressions", () => {
  const originalFetch = globalThis.fetch;
  const prevApiUrl = process.env.NEXT_PUBLIC_API_URL;
  const prevFrontendUrl = process.env.FRONTEND_URL;

  beforeEach(() => {
    harness.stateSlots = [];
    harness.refSlots = [];
    harness.stateIndex = 0;
    harness.refIndex = 0;
    harness.pushedRoutes = [];
    harness.removedQueryKeys = [];
    harness.clearSessionCalls = 0;
    harness.firebaseSignOutCalls = 0;
    harness.firebaseSignOutError = null;
    harness.firebaseInitialized = true;
    process.env.NEXT_PUBLIC_API_URL = "https://backend.example.com";
    process.env.FRONTEND_URL = "https://swepack-preview.vercel.app";
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (prevApiUrl === undefined) {
      delete process.env.NEXT_PUBLIC_API_URL;
    } else {
      process.env.NEXT_PUBLIC_API_URL = prevApiUrl;
    }
    if (prevFrontendUrl === undefined) {
      delete process.env.FRONTEND_URL;
    } else {
      process.env.FRONTEND_URL = prevFrontendUrl;
    }
  });

  it("produces only one logout request on rapid repeated clicks and disables the button while pending", async () => {
    const deferred = createDeferred<Response>();
    let fetchCount = 0;
    globalThis.fetch = (async () => {
      fetchCount++;
      return deferred.promise;
    }) as typeof fetch;

    const signOutBtn = openAccountMenuAndFindSignOut();
    const onClick = signOutBtn.props.onClick as () => Promise<void>;

    const first = onClick();
    const second = onClick();
    const third = onClick();

    assert.equal(fetchCount, 1);

    const pendingTree = renderNavbar();
    const pendingBtn = findElement(
      pendingTree,
      (el) => el.type === "button" && el.props.role === "menuitem",
    );
    assert.ok(pendingBtn, "expected Sign out button while pending");
    assert.equal(pendingBtn.props.disabled, true);
    assert.equal(pendingBtn.props["aria-busy"], true);
    assert.match(collectText(pendingBtn), /Signing out\.\.\./);

    deferred.resolve(
      new Response(JSON.stringify({ message: "You have been signed out." }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await Promise.all([first, second, third]);

    assert.equal(fetchCount, 1);
    assert.equal(harness.firebaseSignOutCalls, 1);
    assert.equal(harness.clearSessionCalls, 1);
    assert.deepEqual(harness.removedQueryKeys, [
      ["current-user"],
      ["saved-resources"],
    ]);
    assert.deepEqual(harness.pushedRoutes, ["/login"]);
  });

  it("handles HTTP 401 as an already-invalid session without reporting revocation failure", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: "Your session is no longer valid." }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;

    const signOutBtn = openAccountMenuAndFindSignOut();
    await (signOutBtn.props.onClick as () => Promise<void>)();

    assert.equal(harness.firebaseSignOutCalls, 1);
    assert.equal(harness.clearSessionCalls, 1);
    assert.deepEqual(harness.removedQueryKeys, [
      ["current-user"],
      ["saved-resources"],
    ]);
    assert.deepEqual(harness.pushedRoutes, ["/login"]);
  });

  it("reports revocation failure for 500, 502, and network failures", async () => {
    const cases: Array<{ name: string; impl: typeof fetch }> = [
      {
        name: "500",
        impl: (async () =>
          new Response(JSON.stringify({ message: "Internal Server Error" }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
          })) as typeof fetch,
      },
      {
        name: "502",
        impl: (async () =>
          new Response(JSON.stringify({ message: "Bad Gateway" }), {
            status: 502,
            headers: { "Content-Type": "application/json" },
          })) as typeof fetch,
      },
      {
        name: "network error",
        impl: (async () => {
          throw new TypeError("Failed to fetch");
        }) as typeof fetch,
      },
    ];

    for (const testCase of cases) {
      harness.stateSlots = [];
      harness.refSlots = [];
      harness.pushedRoutes = [];
      harness.removedQueryKeys = [];
      harness.clearSessionCalls = 0;
      harness.firebaseSignOutCalls = 0;
      globalThis.fetch = testCase.impl;

      const signOutBtn = openAccountMenuAndFindSignOut();
      await (signOutBtn.props.onClick as () => Promise<void>)();

      assert.equal(
        harness.clearSessionCalls,
        1,
        `${testCase.name}: expected local session cleanup`,
      );
      assert.deepEqual(
        harness.removedQueryKeys,
        [["current-user"], ["saved-resources"]],
        `${testCase.name}: expected query cache cleanup`,
      );
      assert.deepEqual(
        harness.pushedRoutes,
        ["/login?logout=failed"],
        `${testCase.name}: expected failure redirect`,
      );
    }
  });

  it("does not misreport server revocation failure when Firebase signOut fails", async () => {
    harness.firebaseSignOutError = new Error("firebase signOut failed");
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: "You have been signed out." }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;

    const result = await logout();
    assert.deepEqual(result, { message: "You have been signed out." });
    assert.equal(harness.firebaseSignOutCalls, 1);

    const signOutBtn = openAccountMenuAndFindSignOut();
    await (signOutBtn.props.onClick as () => Promise<void>)();
    assert.equal(harness.clearSessionCalls, 1);
    assert.deepEqual(harness.pushedRoutes, ["/login"]);

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
    await assert.rejects(
      () => logout(),
      (err: unknown) => err instanceof ApiError && err.status === 401,
    );
  });

  it("returns 403 and preserves swepack_session when Origin is missing or invalid", async () => {
    let upstreamCalled = false;
    globalThis.fetch = (async () => {
      upstreamCalled = true;
      return new Response(JSON.stringify({ message: "Should not run" }), {
        status: 200,
      });
    }) as typeof fetch;

    for (const origin of [undefined, "https://evil.example.com"]) {
      const headers: Record<string, string> = {
        cookie: "swepack_session=valid-session-jwt",
      };
      if (origin) headers.origin = origin;

      const res = await proxyPost(
        new NextRequest(
          "https://swepack-preview.vercel.app/api/backend/auth/logout",
          { method: "POST", headers },
        ),
        { params: Promise.resolve({ path: ["auth", "logout"] }) },
      );

      assert.equal(res.status, 403);
      assert.deepEqual(await res.json(), {
        message: "The request origin is not allowed.",
      });
      assert.equal(upstreamCalled, false);
      assert.doesNotMatch(
        res.headers.get("set-cookie") ?? "",
        /swepack_session=;/,
      );
    }
  });
});
