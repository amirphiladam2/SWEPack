import assert from "node:assert/strict";
import { register } from "node:module";
import path from "node:path";
import { beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

type LoginTestState = {
  search: string;
  pathname: string;
  user: {
    id: string;
    name: string;
    email: string;
    role: "USER" | "ADMIN";
    githubConnected: boolean;
  } | null;
  stateSlots: unknown[];
  stateIndex: number;
};

const state: LoginTestState = {
  search: "",
  pathname: "/login",
  user: null,
  stateSlots: [],
  stateIndex: 0,
};

(globalThis as { __loginRedesignState?: LoginTestState }).__loginRedesignState =
  state;

const hookSource = `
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
  "react": "login-shim://react",
  "react/jsx-runtime": "login-shim://jsx-runtime",
  "@tanstack/react-query": "login-shim://react-query",
  "next/link": "login-shim://next-link",
  "next/navigation": "login-shim://next-navigation",
  "lucide-react": "login-shim://lucide-react",
  "react-icons/fa": "login-shim://react-icons",
  "firebase/auth": "login-shim://firebase-auth",
  "@/lib/firebase": "login-shim://lib-firebase",
  "@/components/providers/auth-session-provider": "login-shim://auth-session",
  "@/components/account/pending-deletion-recovery-card": "login-shim://recovery-card",
};

export async function resolve(specifier, context, nextResolve) {
  if (specifier in shims) {
    return { url: shims[specifier], shortCircuit: true };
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
  if (url === "login-shim://react") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`
        export function Suspense({ children }) {
          return { type: "Suspense", props: { children } };
        }
        export function useState(initial) {
          const s = globalThis.__loginRedesignState;
          const idx = s.stateIndex++;
          if (!(idx in s.stateSlots)) {
            s.stateSlots[idx] = typeof initial === "function" ? initial() : initial;
          }
          return [s.stateSlots[idx], (next) => {
            s.stateSlots[idx] = typeof next === "function" ? next(s.stateSlots[idx]) : next;
          }];
        }
        export function useEffect() {}
      \`,
    };
  }
  if (url === "login-shim://jsx-runtime") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`
        export const Fragment = Symbol("Fragment");
        export function jsx(type, props) { return { type, props: props ?? {} }; }
        export const jsxs = jsx;
      \`,
    };
  }
  if (url === "login-shim://react-query") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`export function useQueryClient() { return { clear: () => {}, setQueryData: () => {} }; }\`,
    };
  }
  if (url === "login-shim://next-link") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`export default function Link(props) { return { type: "a", props }; }\`,
    };
  }
  if (url === "login-shim://next-navigation") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`
        export function useRouter() { return { push: () => {} }; }
        export function usePathname() { return globalThis.__loginRedesignState.pathname; }
        export function useSearchParams() { return new URLSearchParams(globalThis.__loginRedesignState.search); }
      \`,
    };
  }
  if (url === "login-shim://lucide-react") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`
        export function ChevronRight() { return null; }
        export function Library() { return null; }
        export function ShieldCheck() { return null; }
        export function UserRound() { return null; }
      \`,
    };
  }
  if (url === "login-shim://react-icons") {
    return { format: "module", shortCircuit: true, source: \`export function FaGithub() { return null; }\` };
  }
  if (url === "login-shim://firebase-auth") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`
        export function createUserWithEmailAndPassword() {}
        export function sendEmailVerification() {}
        export function sendPasswordResetEmail() {}
        export function signInWithCustomToken() {}
        export function signInWithEmailAndPassword() {}
        export function signOut() {}
        export function updateProfile() {}
      \`,
    };
  }
  if (url === "login-shim://lib-firebase") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`export function getFirebaseAuth() { return {}; } export function getInitializedFirebaseAuth() { return null; }\`,
    };
  }
  if (url === "login-shim://auth-session") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`
        export function useAuthSession() {
          return {
            user: globalThis.__loginRedesignState.user,
            isReady: true,
            error: null,
            refresh: async () => null,
            clearSession: () => {},
          };
        }
      \`,
    };
  }
  if (url === "login-shim://recovery-card") {
    return {
      format: "module",
      shortCircuit: true,
      source: \`export function PendingDeletionRecoveryCard(props) { return { type: "PendingDeletionRecoveryCard", props }; }\`,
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
      return { format: "module", source: outputText, shortCircuit: true };
    }
  }
  return nextLoad(url, context);
}
`;

register(
  `data:text/javascript,${encodeURIComponent(hookSource)}`,
  import.meta.url,
);

const { default: LoginPage } = await import("./page");
const { AccountSidebar } = await import(
  "@/components/account/account-sidebar"
);

type ElementNode = {
  type: unknown;
  props: Record<string, unknown>;
};

function expand(node: unknown): unknown {
  if (!node || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map(expand);
  const el = node as ElementNode;
  if (typeof el.type === "function") {
    return expand((el.type as (p: Record<string, unknown>) => unknown)(el.props));
  }
  if (el.props && "children" in el.props) {
    return { ...el, props: { ...el.props, children: expand(el.props.children) } };
  }
  return el;
}

function collectText(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join("");
  if (node && typeof node === "object" && "props" in node) {
    return collectText((node as ElementNode).props.children);
  }
  return "";
}

function findAll(
  node: unknown,
  predicate: (el: ElementNode) => boolean,
  out: ElementNode[] = [],
): ElementNode[] {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, out);
    return out;
  }
  if ("props" in node) {
    const el = node as ElementNode;
    if (predicate(el)) out.push(el);
    findAll(el.props.children, predicate, out);
  }
  return out;
}

describe("redesigned login page and account sidebar integration", () => {
  beforeEach(() => {
    state.search = "";
    state.pathname = "/login";
    state.user = null;
    state.stateSlots = [];
    state.stateIndex = 0;
  });

  it("wraps login in Suspense and opens in register mode for ?mode=register", () => {
    state.search = "?mode=register";
    const rawTree = LoginPage() as unknown as ElementNode;
    assert.equal((rawTree.type as { name?: string })?.name, "Suspense");

    const expanded = expand(rawTree);
    const text = collectText(expanded);
    assert.match(text, /Create your account/);
    assert.match(text, /Confirm password/);

    const backLinks = findAll(
      expanded,
      (el) => el.type === "a" && collectText(el).includes("Back to resources"),
    );
    assert.equal(backLinks.length, 1);
    assert.equal(backLinks[0].props.href, "/resources");

    const recoveryCards = findAll(
      expanded,
      (el) => el.type === "PendingDeletionRecoveryCard",
    );
    assert.equal(recoveryCards.length, 1);
  });

  it("uses /resources navigation links when signed out and signed in", () => {
    const signedOut = expand(LoginPage());
    assert.match(collectText(signedOut), /Sign in to SWEPack/);
    const backLinks = findAll(
      signedOut,
      (el) => el.type === "a" && collectText(el).includes("Back to resources"),
    );
    assert.equal(backLinks[0]?.props.href, "/resources");

    state.user = {
      id: "u1",
      name: "Test User",
      email: "test@example.com",
      role: "USER",
      githubConnected: true,
    };
    state.stateSlots = [];
    state.stateIndex = 0;

    const signedIn = expand(LoginPage());
    const browseLinks = findAll(
      signedIn,
      (el) => el.type === "a" && collectText(el).includes("Browse resources"),
    );
    assert.equal(browseLinks.length, 1);
    assert.equal(browseLinks[0].props.href, "/resources");
  });

  it("preserves both redesign CSS-variable styling and RC Delete account label in AccountSidebar", () => {
    state.pathname = "/account";
    const tree = expand(AccountSidebar());
    const deleteLinks = findAll(
      tree,
      (el) => el.type === "a" && el.props.href === "/account#delete-account",
    );
    assert.equal(deleteLinks.length, 1);
    assert.equal(collectText(deleteLinks[0]).trim(), "Delete account");
    assert.match(
      String(deleteLinks[0].props.className),
      /text-\[var\(--status-error-text\)\]/,
    );
    assert.match(
      String(deleteLinks[0].props.className),
      /hover:bg-\[var\(--status-error-bg\)\]/,
    );
  });
});
