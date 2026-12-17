import { NextRequest, NextResponse } from "next/server";
import {
  clearCookieOptions,
  DELETION_RECOVERY_COOKIE_NAME,
  DELETION_RECOVERY_MAX_AGE_SECONDS,
  hasExpectedOrigin,
  SESSION_COOKIE_NAME,
  secureCookieOptions,
  SESSION_MAX_AGE_SECONDS,
  backendApiUrl,
} from "@/lib/auth-cookies";

export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ path: string[] }>;
};

async function proxyRequest(request: NextRequest, context: RouteContext) {
  const method = request.method.toUpperCase();
  const { path } = await context.params;
  const endpoint = path.join("/");
  const isMutation = !["GET", "HEAD", "OPTIONS"].includes(method);

  if (isMutation && !hasExpectedOrigin(request)) {
    return NextResponse.json(
      { message: "The request origin is not allowed." },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  const apiUrl = new URL(
    `${backendApiUrl()}/${path.map(encodeURIComponent).join("/")}`,
  );
  apiUrl.search = new URL(request.url).search;

  const headers = new Headers();
  for (const name of ["accept", "content-type"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  const sessionToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (sessionToken) {
    headers.set("Authorization", `Bearer ${sessionToken}`);
  }

  const recoveryCookie = request.cookies.get(DELETION_RECOVERY_COOKIE_NAME)?.value;

  const isLogout = endpoint === "auth/logout" && method === "POST";
  const isPrepareDeletion =
    endpoint === "auth/account/deletion-intent" && method === "POST";
  const isDeleteAccount = endpoint === "auth/account" && method === "DELETE";
  const isRecoverDeletion =
    endpoint === "auth/account/deletion-recovery" && method === "POST";

  let body: ArrayBuffer | string | undefined =
    method === "GET" || method === "HEAD"
      ? undefined
      : await request.arrayBuffer();

  if (isDeleteAccount && recoveryCookie) {
    headers.set("x-deletion-recovery-token", recoveryCookie);
  }

  if (isRecoverDeletion) {
    let parsedBody: Record<string, unknown> = {};
    if (body instanceof ArrayBuffer && body.byteLength > 0) {
      try {
        const decoded = JSON.parse(new TextDecoder().decode(body)) as unknown;
        if (decoded && typeof decoded === "object") {
          parsedBody = decoded as Record<string, unknown>;
        }
      } catch {
        // Keep parsedBody empty so missing token triggers 401 below.
      }
    }
    const token =
      typeof parsedBody.recoveryToken === "string" &&
      parsedBody.recoveryToken.trim().length > 0
        ? parsedBody.recoveryToken.trim()
        : recoveryCookie;

    if (!token) {
      const response = NextResponse.json(
        { message: "Invalid or expired deletion recovery token." },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
      if (recoveryCookie !== undefined) {
        response.cookies.set(
          DELETION_RECOVERY_COOKIE_NAME,
          "",
          clearCookieOptions(),
        );
      }
      return response;
    }

    body = JSON.stringify({ recoveryToken: token });
    headers.set("content-type", "application/json");
  }

  try {
    const upstream = await fetch(apiUrl, {
      method,
      headers,
      body,
      cache: "no-store",
      signal: request.signal,
    });

    if (
      endpoint === "auth/firebase/exchange" &&
      method === "POST" &&
      upstream.ok
    ) {
      const exchange = (await upstream.json()) as {
        accessToken?: unknown;
        user?: unknown;
      };
      if (
        typeof exchange.accessToken !== "string" ||
        !exchange.user ||
        typeof exchange.user !== "object"
      ) {
        console.error("Firebase session exchange returned an invalid response", {
          keys: Object.keys(exchange),
          accessTokenType: typeof exchange.accessToken,
          userType: typeof exchange.user,
        });
        return NextResponse.json(
          { message: "The sign-in response from the API was invalid." },
          { status: 502, headers: { "Cache-Control": "no-store" } },
        );
      }
      const response = NextResponse.json(
        { user: exchange.user },
        { headers: { "Cache-Control": "no-store" } },
      );
      response.cookies.set(
        SESSION_COOKIE_NAME,
        exchange.accessToken,
        secureCookieOptions(SESSION_MAX_AGE_SECONDS),
      );
      response.cookies.set(
        DELETION_RECOVERY_COOKIE_NAME,
        "",
        clearCookieOptions(),
      );
      return response;
    }

    if (isPrepareDeletion && upstream.ok) {
      const intent = (await upstream.json()) as {
        recoveryToken?: unknown;
        expiresAt?: unknown;
      };
      if (typeof intent.recoveryToken !== "string") {
        return NextResponse.json(
          { message: "Could not initialize account deletion recovery." },
          { status: 502, headers: { "Cache-Control": "no-store" } },
        );
      }
      const response = NextResponse.json(
        { pending: true, expiresAt: intent.expiresAt ?? null },
        { headers: { "Cache-Control": "no-store" } },
      );
      response.cookies.set(
        DELETION_RECOVERY_COOKIE_NAME,
        intent.recoveryToken,
        secureCookieOptions(DELETION_RECOVERY_MAX_AGE_SECONDS),
      );
      return response;
    }

    if (isDeleteAccount && !upstream.ok) {
      const contentType = upstream.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        try {
          const payload = (await upstream.json()) as Record<string, unknown>;
          const fallbackToken =
            typeof payload.recoveryToken === "string"
              ? payload.recoveryToken
              : undefined;
          const sanitizedPayload = { ...payload };
          delete sanitizedPayload.recoveryToken;
          const response = NextResponse.json(sanitizedPayload, {
            status: upstream.status,
            headers: { "Cache-Control": "no-store" },
          });
          if (upstream.status === 401 && sessionToken) {
            response.cookies.set(
              SESSION_COOKIE_NAME,
              "",
              clearCookieOptions(),
            );
          }
          if (fallbackToken) {
            response.cookies.set(
              DELETION_RECOVERY_COOKIE_NAME,
              fallbackToken,
              secureCookieOptions(DELETION_RECOVERY_MAX_AGE_SECONDS),
            );
          }
          return response;
        } catch {
          // Fall through to standard response handling if upstream error wasn't valid JSON.
        }
      }
    }

    if ((isDeleteAccount || isRecoverDeletion) && upstream.ok) {
      let confirmedDeleted = false;
      let payload: unknown = null;
      try {
        payload = await upstream.json();
        confirmedDeleted =
          Boolean(payload) &&
          typeof payload === "object" &&
          (payload as { deleted?: unknown }).deleted === true;
      } catch {
        confirmedDeleted = false;
      }

      if (!confirmedDeleted) {
        return NextResponse.json(
          { message: "The account deletion response could not be confirmed." },
          { status: 502, headers: { "Cache-Control": "no-store" } },
        );
      }

      const response = NextResponse.json(payload, {
        status: upstream.status,
        headers: { "Cache-Control": "no-store" },
      });
      response.cookies.set(SESSION_COOKIE_NAME, "", clearCookieOptions());
      response.cookies.set(
        DELETION_RECOVERY_COOKIE_NAME,
        "",
        clearCookieOptions(),
      );
      return response;
    }

    const responseBody = [204, 205, 304].includes(upstream.status)
      ? null
      : upstream.body;
    const response = new NextResponse(responseBody, {
      status: upstream.status,
      headers: {
        "Cache-Control": "no-store",
        ...(upstream.headers.get("content-type")
          ? { "Content-Type": upstream.headers.get("content-type")! }
          : {}),
      },
    });
    if (upstream.status === 401 && sessionToken) {
      response.cookies.set(
        SESSION_COOKIE_NAME,
        "",
        clearCookieOptions(),
      );
    }
    if (
      isRecoverDeletion &&
      (upstream.status === 401 || upstream.status === 404)
    ) {
      response.cookies.set(
        DELETION_RECOVERY_COOKIE_NAME,
        "",
        clearCookieOptions(),
      );
    }
    if (isLogout) {
      response.cookies.set(
        SESSION_COOKIE_NAME,
        "",
        clearCookieOptions(),
      );
    }
    return response;
  } catch {
    const response = NextResponse.json(
      { message: "The backend API could not be reached. Please try again." },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
    if (isLogout) {
      response.cookies.set(
        SESSION_COOKIE_NAME,
        "",
        clearCookieOptions(),
      );
    }
    return response;
  }
}

export const GET = proxyRequest;
export const POST = proxyRequest;
export const PATCH = proxyRequest;
export const DELETE = proxyRequest;
