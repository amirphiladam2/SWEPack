import assert from "node:assert/strict";
import { register } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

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
  ApiError,
  PENDING_DELETION_STORAGE_KEY,
  deleteAccount,
  fetchCategories,
  fetchCurrentUser,
  fetchResources,
  getPendingAccountDeletion,
  hasPendingAccountDeletionRecovery,
  recoverAccountDeletion,
  submitResource,
} = await import("./api");

type FetchCall = {
  input: string | URL | Request;
  init?: RequestInit;
};

describe("frontend API client request credentials", () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  let calls: FetchCall[] = [];
  let dispatchedEvents: string[] = [];

  beforeEach(() => {
    calls = [];
    dispatchedEvents = [];
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        dispatchEvent(event: Event) {
          dispatchedEvents.push(event.type);
          return true;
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

  it("uses same-origin credentials for public resources and taxonomy requests", async () => {
    const mockPayload = {
      data: [],
      meta: { total: 0, page: 1, limit: 12, totalPages: 0 },
    };
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      calls.push({ input, init });
      return new Response(JSON.stringify(mockPayload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const result = await fetchResources({
      search: "",
      categoryId: "",
      page: 1,
      sort: "newest",
    });

    assert.deepEqual(result, mockPayload);
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].input,
      "/api/backend/resources?page=1&limit=12&sort=newest",
    );
    assert.equal(calls[0].init?.credentials, "same-origin");

    await fetchCategories();
    assert.equal(calls[1].input, "/api/backend/categories");
    assert.equal(calls[1].init?.credentials, "same-origin");
  });

  it("does not dispatch swepack-auth-expired on 401 for unauthenticated requests", async () => {
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      calls.push({ input, init });
      return new Response(JSON.stringify({ message: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    await assert.rejects(
      () => fetchCategories(),
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 401 &&
        error.message === "Unauthorized",
    );
    assert.equal(calls[0].init?.credentials, "same-origin");
    assert.deepEqual(dispatchedEvents, []);
  });

  it("preserves same-origin credentials, JSON headers, and 401 auth-expired event for authenticated requests", async () => {
    globalThis.fetch = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      calls.push({ input, init });
      if (calls.length === 1) {
        return new Response(JSON.stringify({ id: "user-1" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ message: "Session expired" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const user = await fetchCurrentUser();
    assert.deepEqual(user, { id: "user-1" });
    assert.equal(calls[0].input, "/api/backend/auth/me");
    assert.equal(calls[0].init?.credentials, "same-origin");

    await assert.rejects(
      () =>
        submitResource({
          title: "SWEPack Docs",
          url: "https://example.com",
          type: "DOCUMENTATION",
          description: "Docs",
          categoryId: "cat-1",
          tagIds: [],
        }),
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 401 &&
        error.message === "Session expired",
    );
    assert.equal(calls[1].input, "/api/backend/resources");
    assert.equal(calls[1].init?.credentials, "same-origin");
    assert.equal(
      new Headers(calls[1].init?.headers).get("Content-Type"),
      "application/json",
    );
    assert.deepEqual(dispatchedEvents, ["swepack-auth-expired"]);
  });

  it("forwards app session Authorization but strips _vercel_jwt and raw cookies in /api/backend proxy", async () => {
    const prevApiUrl = process.env.NEXT_PUBLIC_API_URL;
    process.env.NEXT_PUBLIC_API_URL = "https://staging.example.test";
    try {
      const { NextRequest } = await import("next/server");
      const { GET } = await import("@/app/api/backend/[...path]/route");

      let upstreamUrl = "";
      let upstreamHeaders = new Headers();
      globalThis.fetch = (async (
        input: string | URL | Request,
        init?: RequestInit,
      ) => {
        upstreamUrl = String(input);
        upstreamHeaders = new Headers(init?.headers);
        return new Response(JSON.stringify({ data: [], meta: { total: 0 } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch;

      const req = new NextRequest(
        "https://swepack-preview.vercel.app/api/backend/resources?page=1&limit=12&sort=newest",
        {
          method: "GET",
          headers: {
            accept: "application/json",
            cookie: "_vercel_jwt=secret-sso; swepack_session=app-jwt",
          },
        },
      );
      const res = await GET(req, {
        params: Promise.resolve({ path: ["resources"] }),
      });

      assert.equal(res.status, 200);
      assert.equal(
        upstreamUrl,
        "https://staging.example.test/resources?page=1&limit=12&sort=newest",
      );
      assert.equal(upstreamHeaders.get("authorization"), "Bearer app-jwt");
      assert.equal(upstreamHeaders.get("cookie"), null);
    } finally {
      if (prevApiUrl === undefined) {
        delete process.env.NEXT_PUBLIC_API_URL;
      } else {
        process.env.NEXT_PUBLIC_API_URL = prevApiUrl;
      }
    }
  });

  it("prepares HttpOnly deletion recovery, completes immediate deletion or resumes recovery without normal user auth, and cleans up credentials only on completion or 401", async () => {
    const prevApiUrl = process.env.NEXT_PUBLIC_API_URL;
    const prevFrontendUrl = process.env.FRONTEND_URL;
    process.env.NEXT_PUBLIC_API_URL = "https://staging.example.test";
    process.env.FRONTEND_URL = "https://swepack-preview.vercel.app";

    const storageMap = new Map<string, string>();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      writable: true,
      value: {
        dispatchEvent(event: Event) {
          dispatchedEvents.push(event.type);
          return true;
        },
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

    try {
      const { NextRequest } = await import("next/server");
      const { POST, DELETE } = await import("@/app/api/backend/[...path]/route");
      const { GET: getRecoveryStatus } = await import(
        "@/app/api/auth/deletion-recovery/route"
      );

      // 1. Client-side deleteAccount calls deletion-intent then DELETE /auth/account, clearing storage marker on completion
      let step = 0;
      globalThis.fetch = (async (
        input: string | URL | Request,
        init?: RequestInit,
      ) => {
        calls.push({ input, init });
        step += 1;
        if (step === 1) {
          return new Response(
            JSON.stringify({
              pending: true,
              expiresAt: "2026-12-12T12:00:00.000Z",
            }),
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

      const deleted = await deleteAccount(true);
      assert.equal(deleted.deleted, true);
      assert.equal(calls[0].input, "/api/backend/auth/account/deletion-intent");
      assert.equal(calls[0].init?.method, "POST");
      assert.equal(calls[1].input, "/api/backend/auth/account");
      assert.equal(calls[1].init?.method, "DELETE");
      assert.equal(getPendingAccountDeletion(), null);

      // 2. Partial failure during DELETE retains storage marker and proxy keeps HttpOnly recovery cookie
      step = 0;
      globalThis.fetch = (async (
        input: string | URL | Request,
        init?: RequestInit,
      ) => {
        calls.push({ input, init });
        step += 1;
        if (step === 1) {
          return new Response(
            JSON.stringify({
              pending: true,
              expiresAt: "2026-12-12T12:00:00.000Z",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            message:
              "Your sign-in credentials were removed, but we could not finish deleting your account data. Retry now to complete deletion.",
          }),
          { status: 503, headers: { "Content-Type": "application/json" } },
        );
      }) as typeof fetch;

      await assert.rejects(
        () => deleteAccount(true),
        (error: unknown) => error instanceof ApiError && error.status === 503,
      );
      assert.ok(storageMap.has(PENDING_DELETION_STORAGE_KEY));

      // 3. Proxy handles deletion-intent without leaking raw token to JS, sets HttpOnly cookie, and retains on 503
      let upstreamHeaders = new Headers();
      globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
        upstreamHeaders = new Headers(init?.headers);
        return new Response(
          JSON.stringify({
            recoveryToken: "secret-opaque-token-12345678901234567890",
            expiresAt: "2026-12-12T12:00:00.000Z",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as typeof fetch;

      const intentRes = await POST(
        new NextRequest(
          "https://swepack-preview.vercel.app/api/backend/auth/account/deletion-intent",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie: "swepack_session=app-jwt",
              origin: "https://swepack-preview.vercel.app",
            },
            body: JSON.stringify({ confirmed: true }),
          },
        ),
        { params: Promise.resolve({ path: ["auth", "account", "deletion-intent"] }) },
      );
      assert.equal(intentRes.status, 200);
      const intentBody = (await intentRes.json()) as Record<string, unknown>;
      assert.equal(intentBody.recoveryToken, undefined);
      assert.equal(intentBody.pending, true);
      assert.match(
        intentRes.headers.get("set-cookie") ?? "",
        /swepack_deletion_recovery=secret-opaque-token-12345678901234567890/,
      );
      assert.match(
        intentRes.headers.get("set-cookie") ?? "",
        /httponly/i,
      );

      // Origin enforcement blocks cross-origin deletion/recovery requests before upstream fetch
      let crossOriginFetched = false;
      globalThis.fetch = (async () => {
        crossOriginFetched = true;
        return new Response(null, { status: 200 });
      }) as typeof fetch;
      const crossOriginDelete = await DELETE(
        new NextRequest(
          "https://swepack-preview.vercel.app/api/backend/auth/account",
          {
            method: "DELETE",
            headers: {
              "content-type": "application/json",
              cookie: "swepack_session=app-jwt",
              origin: "https://evil.example.test",
            },
            body: JSON.stringify({ confirmed: true }),
          },
        ),
        { params: Promise.resolve({ path: ["auth", "account"] }) },
      );
      assert.equal(crossOriginDelete.status, 403);
      assert.equal(crossOriginFetched, false);

      // Rate-limited (429) responses pass through without clearing HttpOnly recovery cookie
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ message: "Too Many Requests" }), {
          status: 429,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch;
      const throttledRecoveryRes = await POST(
        new NextRequest(
          "https://swepack-preview.vercel.app/api/backend/auth/account/deletion-recovery",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie:
                "swepack_deletion_recovery=secret-opaque-token-12345678901234567890",
              origin: "https://swepack-preview.vercel.app",
            },
            body: JSON.stringify({}),
          },
        ),
        { params: Promise.resolve({ path: ["auth", "account", "deletion-recovery"] }) },
      );
      assert.equal(throttledRecoveryRes.status, 429);
      assert.equal(throttledRecoveryRes.headers.get("set-cookie"), null);

      // Fallback 503 recoveryToken from backend DELETE is stripped from response body and stored in HttpOnly cookie
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            statusCode: 503,
            message: "We could not delete your account. Please retry to complete deletion.",
            recoverable: true,
            recoveryToken: "fallback-opaque-token-12345678901234567890",
          }),
          { status: 503, headers: { "Content-Type": "application/json" } },
        )) as typeof fetch;
      const fallbackDeleteRes = await DELETE(
        new NextRequest(
          "https://swepack-preview.vercel.app/api/backend/auth/account",
          {
            method: "DELETE",
            headers: {
              "content-type": "application/json",
              cookie: "swepack_session=app-jwt",
              origin: "https://swepack-preview.vercel.app",
            },
            body: JSON.stringify({ confirmed: true }),
          },
        ),
        { params: Promise.resolve({ path: ["auth", "account"] }) },
      );
      assert.equal(fallbackDeleteRes.status, 503);
      const fallbackBody = (await fallbackDeleteRes.json()) as Record<string, unknown>;
      assert.equal(fallbackBody.recoveryToken, undefined);
      assert.match(
        fallbackDeleteRes.headers.get("set-cookie") ?? "",
        /swepack_deletion_recovery=fallback-opaque-token-12345678901234567890/,
      );
      assert.match(
        fallbackDeleteRes.headers.get("set-cookie") ?? "",
        /httponly/i,
      );

      // Local status route reads HttpOnly cookie
      const statusRes = getRecoveryStatus(
        new NextRequest("https://swepack-preview.vercel.app/api/auth/deletion-recovery", {
          headers: {
            cookie:
              "swepack_deletion_recovery=secret-opaque-token-12345678901234567890",
          },
        }),
      );
      assert.deepEqual(await statusRes.json(), { hasPendingRecovery: true });

      // DELETE on proxy injects x-deletion-recovery-token and does NOT clear swepack_deletion_recovery on 503
      globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
        upstreamHeaders = new Headers(init?.headers);
        return new Response(JSON.stringify({ message: "Partial failure" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch;
      const partialDeleteRes = await DELETE(
        new NextRequest(
          "https://swepack-preview.vercel.app/api/backend/auth/account",
          {
            method: "DELETE",
            headers: {
              "content-type": "application/json",
              cookie:
                "swepack_session=app-jwt; swepack_deletion_recovery=secret-opaque-token-12345678901234567890",
              origin: "https://swepack-preview.vercel.app",
            },
            body: JSON.stringify({ confirmed: true }),
          },
        ),
        { params: Promise.resolve({ path: ["auth", "account"] }) },
      );
      assert.equal(partialDeleteRes.status, 503);
      assert.equal(
        upstreamHeaders.get("x-deletion-recovery-token"),
        "secret-opaque-token-12345678901234567890",
      );
      assert.equal(partialDeleteRes.headers.get("set-cookie"), null);

      // Recovery works EVEN AFTER swepack_session cookie is gone, and clears recovery cookie on 200 OK
      let forwardedRecoveryBody = "";
      globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
        forwardedRecoveryBody = String(init?.body ?? "");
        return new Response(
          JSON.stringify({
            deleted: true,
            message: "Your account has been permanently deleted.",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as typeof fetch;
      const recoverRes = await POST(
        new NextRequest(
          "https://swepack-preview.vercel.app/api/backend/auth/account/deletion-recovery",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie:
                "swepack_deletion_recovery=secret-opaque-token-12345678901234567890",
              origin: "https://swepack-preview.vercel.app",
            },
            body: JSON.stringify({}),
          },
        ),
        { params: Promise.resolve({ path: ["auth", "account", "deletion-recovery"] }) },
      );
      assert.equal(recoverRes.status, 200);
      assert.equal(
        forwardedRecoveryBody,
        JSON.stringify({
          recoveryToken: "secret-opaque-token-12345678901234567890",
        }),
      );
      const setCookies = recoverRes.headers.get("set-cookie") ?? "";
      assert.match(setCookies, /swepack_session=;/);
      assert.match(setCookies, /swepack_deletion_recovery=;/);

      // Client recoverAccountDeletion clears storage cleanly ONLY on verified { deleted: true } completion ack, preserving on 401/502/503
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            deleted: true,
            alreadyCompleted: true,
            message: "Your account has already been permanently deleted.",
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        )) as typeof fetch;
      const recoveredClient = await recoverAccountDeletion();
      assert.equal(recoveredClient.deleted, true);
      assert.equal(recoveredClient.alreadyCompleted, true);
      assert.equal(storageMap.has(PENDING_DELETION_STORAGE_KEY), false);

      // Proxy must not clear cookies on a spurious 200, but must clear an expired recovery credential.
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch;
      const untrustedRes = await POST(
        new NextRequest(
          "https://swepack-preview.vercel.app/api/backend/auth/account/deletion-recovery",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie:
                "swepack_session=app-jwt; swepack_deletion_recovery=secret-opaque-token-12345678901234567890",
              origin: "https://swepack-preview.vercel.app",
            },
            body: JSON.stringify({}),
          },
        ),
        { params: Promise.resolve({ path: ["auth", "account", "deletion-recovery"] }) },
      );
      assert.equal(untrustedRes.status, 502);
      assert.equal(untrustedRes.headers.get("set-cookie"), null);

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ message: "Invalid token." }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch;
      const expiredRecoveryRes = await POST(
        new NextRequest(
          "https://swepack-preview.vercel.app/api/backend/auth/account/deletion-recovery",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie:
                "swepack_session=app-jwt; swepack_deletion_recovery=expired-token",
              origin: "https://swepack-preview.vercel.app",
            },
            body: JSON.stringify({}),
          },
        ),
        { params: Promise.resolve({ path: ["auth", "account", "deletion-recovery"] }) },
      );
      assert.equal(expiredRecoveryRes.status, 401);
      assert.match(
        expiredRecoveryRes.headers.get("set-cookie") ?? "",
        /swepack_deletion_recovery=;/,
      );

      storageMap.set(
        PENDING_DELETION_STORAGE_KEY,
        JSON.stringify({ expiresAt: "2026-12-12T12:00:00.000Z" }),
      );
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ message: "Invalid token." }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch;
      await assert.rejects(
        () => recoverAccountDeletion(),
        (error: unknown) => error instanceof ApiError && error.status === 401,
      );
      assert.equal(storageMap.has(PENDING_DELETION_STORAGE_KEY), true);
      assert.deepEqual(dispatchedEvents, []);

      // hasPendingAccountDeletionRecovery syncs with server route
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ hasPendingRecovery: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch;
      assert.equal(await hasPendingAccountDeletionRecovery(), false);
    } finally {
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
    }
  });

  it("handles empty 204/200 responses safely and rejects malformed non-empty HTTP 200 JSON", async () => {
    let mode = 0;
    globalThis.fetch = (async () => {
      mode += 1;
      if (mode === 1) {
        return new Response(null, { status: 204 });
      }
      if (mode === 2) {
        return new Response("", { status: 200 });
      }
      if (mode === 3) {
        return new Response("", { status: 502 });
      }
      return new Response("{malformed-json", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    assert.equal(await fetchCurrentUser(), null);
    assert.equal(await fetchCurrentUser(), null);
    await assert.rejects(
      () => fetchCurrentUser(),
      (error: unknown) => error instanceof ApiError && error.status === 502,
    );
    await assert.rejects(
      () => fetchCurrentUser(),
      (error: unknown) => error instanceof SyntaxError,
    );
  });

  it("clears recovery cookie on new Firebase or GitHub login, and preserves it on failed auth, GitHub link, logout, and unrelated 401", async () => {
    const prevApiUrl = process.env.NEXT_PUBLIC_API_URL;
    const prevFrontendUrl = process.env.FRONTEND_URL;
    process.env.NEXT_PUBLIC_API_URL = "https://staging.example.test";
    process.env.FRONTEND_URL = "https://swepack-preview.vercel.app";

    try {
      const { NextRequest } = await import("next/server");
      const { GET, POST } = await import("@/app/api/backend/[...path]/route");
      const { GET: githubCallbackGet } = await import(
        "@/app/api/auth/github/callback/route"
      );

      // 1. Successful Firebase exchange sets session cookie and clears recovery cookie
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            accessToken: "new-user-b-jwt",
            user: {
              id: "user-b",
              name: "User B",
              email: "user-b@example.com",
              role: "USER",
              githubConnected: false,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as typeof fetch;

      const fbOkRes = await POST(
        new NextRequest(
          "https://swepack-preview.vercel.app/api/backend/auth/firebase/exchange",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie: "swepack_deletion_recovery=stale-user-a-token",
              origin: "https://swepack-preview.vercel.app",
            },
            body: JSON.stringify({ idToken: "firebase-id-token" }),
          },
        ),
        { params: Promise.resolve({ path: ["auth", "firebase", "exchange"] }) },
      );
      assert.equal(fbOkRes.status, 200);
      const fbOkCookies = fbOkRes.headers.get("set-cookie") ?? "";
      assert.match(fbOkCookies, /swepack_session=new-user-b-jwt/);
      assert.match(fbOkCookies, /swepack_deletion_recovery=;/);

      // 2. Failed Firebase exchange does NOT clear recovery cookie
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ message: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch;

      const fbFailRes = await POST(
        new NextRequest(
          "https://swepack-preview.vercel.app/api/backend/auth/firebase/exchange",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie: "swepack_deletion_recovery=user-a-recovery-token",
              origin: "https://swepack-preview.vercel.app",
            },
            body: JSON.stringify({ idToken: "bad-token" }),
          },
        ),
        { params: Promise.resolve({ path: ["auth", "firebase", "exchange"] }) },
      );
      assert.equal(fbFailRes.status, 401);
      assert.doesNotMatch(
        fbFailRes.headers.get("set-cookie") ?? "",
        /swepack_deletion_recovery=;/,
      );

      // 3. GitHub callback LOGIN sets session cookie and clears recovery cookie
      const validState = "a".repeat(44);
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            linked: false,
            accessToken: "github-user-b-jwt",
            user: {
              id: "user-b",
              name: "User B",
              email: "user-b@example.com",
              role: "USER",
              githubConnected: true,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as typeof fetch;

      const ghLoginRes = await githubCallbackGet(
        new NextRequest(
          `https://swepack-preview.vercel.app/api/auth/github/callback?code=gh-code&state=${validState}`,
          {
            headers: {
              cookie: `swepack_github_state=${validState}; swepack_deletion_recovery=stale-user-a-token`,
            },
          },
        ),
      );
      assert.equal(ghLoginRes.status, 303);
      const ghLoginCookies = ghLoginRes.headers.get("set-cookie") ?? "";
      assert.match(ghLoginCookies, /swepack_session=github-user-b-jwt/);
      assert.match(ghLoginCookies, /swepack_deletion_recovery=;/);

      // 4. GitHub callback LINK does NOT clear recovery cookie
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ linked: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch;

      const ghLinkRes = await githubCallbackGet(
        new NextRequest(
          `https://swepack-preview.vercel.app/api/auth/github/callback?code=gh-code&state=${validState}`,
          {
            headers: {
              cookie: `swepack_github_state=${validState}; swepack_github_link=true; swepack_session=app-jwt; swepack_deletion_recovery=user-recovery-token`,
            },
          },
        ),
      );
      assert.equal(ghLinkRes.status, 303);
      assert.doesNotMatch(
        ghLinkRes.headers.get("set-cookie") ?? "",
        /swepack_deletion_recovery=;/,
      );

      // 5. Logout clears session cookie but preserves recovery cookie
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ message: "You have been signed out." }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch;

      const logoutRes = await POST(
        new NextRequest(
          "https://swepack-preview.vercel.app/api/backend/auth/logout",
          {
            method: "POST",
            headers: {
              cookie:
                "swepack_session=app-jwt; swepack_deletion_recovery=user-a-recovery-token",
              origin: "https://swepack-preview.vercel.app",
            },
          },
        ),
        { params: Promise.resolve({ path: ["auth", "logout"] }) },
      );
      assert.equal(logoutRes.status, 200);
      const logoutCookies = logoutRes.headers.get("set-cookie") ?? "";
      assert.match(logoutCookies, /swepack_session=;/);
      assert.doesNotMatch(logoutCookies, /swepack_deletion_recovery=;/);

      // 6. Unrelated 401 clears session cookie but preserves recovery cookie
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ message: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch;

      const unrelated401Res = await GET(
        new NextRequest(
          "https://swepack-preview.vercel.app/api/backend/auth/me",
          {
            headers: {
              cookie:
                "swepack_session=expired-jwt; swepack_deletion_recovery=user-a-recovery-token",
            },
          },
        ),
        { params: Promise.resolve({ path: ["auth", "me"] }) },
      );
      assert.equal(unrelated401Res.status, 401);
      const unrelated401Cookies = unrelated401Res.headers.get("set-cookie") ?? "";
      assert.match(unrelated401Cookies, /swepack_session=;/);
      assert.doesNotMatch(unrelated401Cookies, /swepack_deletion_recovery=;/);
    } finally {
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
    }
  });
});
