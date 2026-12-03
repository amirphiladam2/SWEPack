export type SupportedEmailActionMode = "verifyEmail" | "resetPassword";

export type EmailActionKind = SupportedEmailActionMode | "unsupported";

export type ParsedEmailAction =
  | {
      kind: "verifyEmail";
      oobCode: string;
      continueUrl: string | null;
    }
  | {
      kind: "resetPassword";
      oobCode: string;
      continueUrl: string | null;
    }
  | {
      kind: "legacyReset";
      token: string;
      continueUrl: string | null;
    }
  | {
      kind: "error";
      mode: EmailActionKind;
      message: string;
      continueUrl: string | null;
    };

export type EmailActionExecutionResult =
  | {
      ok: true;
      mode: "verifyEmail";
      message: string;
      continueUrl: string | null;
    }
  | {
      ok: true;
      mode: "resetPassword";
      actionCode: string;
      continueUrl: string | null;
    }
  | {
      ok: true;
      mode: "legacyReset";
      token: string;
      continueUrl: string | null;
    }
  | {
      ok: false;
      mode: EmailActionKind;
      message: string;
      continueUrl: string | null;
    };

const DEFAULT_APPROVED_ACTION_ORIGINS = [
  "https://swepack.vercel.app",
  "https://swepack-preview.vercel.app",
] as const;

function parseSafeOrigin(rawOrigin: string | null | undefined): string | null {
  if (!rawOrigin || typeof rawOrigin !== "string") {
    return null;
  }
  try {
    const parsed = new URL(rawOrigin.trim());
    if (parsed.username || parsed.password) {
      return null;
    }
    if (parsed.protocol === "https:") {
      return parsed.origin;
    }
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return parsed.origin;
    }
    return null;
  } catch {
    return null;
  }
}

export function getApprovedActionOrigins(
  currentOrigin: string,
  extraAllowedOrigins: string[] = [],
): Set<string> {
  const origins = new Set<string>(DEFAULT_APPROVED_ACTION_ORIGINS);

  for (const candidate of [
    currentOrigin,
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.NEXT_PUBLIC_FRONTEND_URL,
    ...extraAllowedOrigins,
  ]) {
    const safeOrigin = parseSafeOrigin(candidate);
    if (safeOrigin) {
      origins.add(safeOrigin);
    }
  }

  return origins;
}

export function validateContinueUrl(
  continueUrl: string | null | undefined,
  currentOrigin: string,
  extraAllowedOrigins: string[] = [],
): string | null {
  if (!continueUrl || typeof continueUrl !== "string") {
    return null;
  }

  if (/[\u0000-\u001f\u007f]/.test(continueUrl)) {
    return null;
  }

  const trimmed = continueUrl.trim();
  if (!trimmed) {
    return null;
  }

  const normalizedCurrentOrigin = parseSafeOrigin(currentOrigin);
  if (!normalizedCurrentOrigin) {
    return null;
  }

  // Reject protocol-relative URLs (e.g. //evil.com or /\evil.com)
  if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) {
    return null;
  }

  if (trimmed.startsWith("/")) {
    try {
      const resolved = new URL(trimmed, normalizedCurrentOrigin);
      if (resolved.origin !== normalizedCurrentOrigin) {
        return null;
      }
      return `${resolved.pathname}${resolved.search}${resolved.hash}`;
    } catch {
      return null;
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.username || parsed.password) {
    return null;
  }

  const isHttps = parsed.protocol === "https:";
  const isLocalHttp =
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");

  if (!isHttps && !isLocalHttp) {
    return null;
  }

  const approvedOrigins = getApprovedActionOrigins(
    normalizedCurrentOrigin,
    extraAllowedOrigins,
  );
  if (!approvedOrigins.has(parsed.origin)) {
    return null;
  }

  if (parsed.origin === normalizedCurrentOrigin) {
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  }

  return parsed.toString();
}

export function parseFirebaseEmailAction(
  search: string,
  hash: string,
  currentOrigin: string,
  extraAllowedOrigins: string[] = [],
): ParsedEmailAction {
  const searchParams = new URLSearchParams(search);
  const hashParams = new URLSearchParams(
    hash.startsWith("#") ? hash.slice(1) : hash,
  );
  const mode = searchParams.get("mode")?.trim() ?? "";
  const oobCode = searchParams.get("oobCode")?.trim() ?? "";
  const legacyToken = hashParams.get("token")?.trim() ?? "";
  const continueUrl = validateContinueUrl(
    searchParams.get("continueUrl"),
    currentOrigin,
    extraAllowedOrigins,
  );

  if (mode === "verifyEmail") {
    if (!oobCode) {
      return {
        kind: "error",
        mode: "verifyEmail",
        message: "This email verification link is missing its verification code.",
        continueUrl,
      };
    }
    return {
      kind: "verifyEmail",
      oobCode,
      continueUrl,
    };
  }

  if (mode === "resetPassword") {
    if (!oobCode) {
      return {
        kind: "error",
        mode: "resetPassword",
        message: "This password reset link is missing its reset code.",
        continueUrl,
      };
    }
    return {
      kind: "resetPassword",
      oobCode,
      continueUrl,
    };
  }

  if (mode) {
    return {
      kind: "error",
      mode: "unsupported",
      message: "This email action link is not supported.",
      continueUrl,
    };
  }

  if (legacyToken) {
    return {
      kind: "legacyReset",
      token: legacyToken,
      continueUrl,
    };
  }

  if (oobCode) {
    return {
      kind: "error",
      mode: "unsupported",
      message: "This email action link is missing its action mode.",
      continueUrl,
    };
  }

  return {
    kind: "error",
    mode: "resetPassword",
    message: "This password reset link is missing its token.",
    continueUrl,
  };
}

export function formatFirebaseActionError(
  error: unknown,
  mode: SupportedEmailActionMode,
): string {
  const code =
    typeof (error as { code?: unknown })?.code === "string"
      ? (error as { code: string }).code
      : "";

  if (code === "auth/expired-action-code") {
    return mode === "verifyEmail"
      ? "This Firebase email verification link has expired. Please request a new verification email."
      : "This Firebase password reset link has expired. Please request a new reset link.";
  }

  if (code === "auth/invalid-action-code") {
    return mode === "verifyEmail"
      ? "This Firebase email verification link is invalid or has already been used."
      : "This Firebase password reset link is invalid or has already been used.";
  }

  if (code === "auth/user-disabled") {
    return "This account has been disabled.";
  }

  if (code === "auth/user-not-found") {
    return "We could not find an account for this link.";
  }

  return mode === "verifyEmail"
    ? "This Firebase email verification link is invalid or expired."
    : "This Firebase password reset link is invalid or expired.";
}

export async function executeFirebaseEmailAction(
  parsed: ParsedEmailAction,
  handlers: {
    applyActionCode: (oobCode: string) => Promise<void>;
    verifyPasswordResetCode: (oobCode: string) => Promise<unknown>;
  },
): Promise<EmailActionExecutionResult> {
  if (parsed.kind === "error") {
    return {
      ok: false,
      mode: parsed.mode,
      message: parsed.message,
      continueUrl: parsed.continueUrl,
    };
  }

  if (parsed.kind === "legacyReset") {
    return {
      ok: true,
      mode: "legacyReset",
      token: parsed.token,
      continueUrl: parsed.continueUrl,
    };
  }

  if (parsed.kind === "verifyEmail") {
    try {
      await handlers.applyActionCode(parsed.oobCode);
      return {
        ok: true,
        mode: "verifyEmail",
        message: "Your email address has been verified. You can now sign in.",
        continueUrl: parsed.continueUrl,
      };
    } catch (error) {
      return {
        ok: false,
        mode: "verifyEmail",
        message: formatFirebaseActionError(error, "verifyEmail"),
        continueUrl: parsed.continueUrl,
      };
    }
  }

  try {
    await handlers.verifyPasswordResetCode(parsed.oobCode);
    return {
      ok: true,
      mode: "resetPassword",
      actionCode: parsed.oobCode,
      continueUrl: parsed.continueUrl,
    };
  } catch (error) {
    return {
      ok: false,
      mode: "resetPassword",
      message: formatFirebaseActionError(error, "resetPassword"),
      continueUrl: parsed.continueUrl,
    };
  }
}
