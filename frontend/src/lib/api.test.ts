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
  fetchCategories,
  fetchCurrentUser,
  fetchResources,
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
});
