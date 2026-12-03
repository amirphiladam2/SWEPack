"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ApiError,
  resetPassword,
} from "@/lib/api";
import {
  applyActionCode,
  confirmPasswordReset,
  verifyPasswordResetCode,
} from "firebase/auth";
import { getFirebaseAuth } from "@/lib/firebase";
import {
  type EmailActionExecutionResult,
  type EmailActionKind,
  executeFirebaseEmailAction,
  parseFirebaseEmailAction,
} from "@/lib/firebase-email-action";

function ContinueActionLink({
  href,
  label,
}: {
  href: string;
  label: string;
}) {
  const className =
    "mt-4 block text-center text-xs font-semibold text-[var(--blue)]";
  if (href.startsWith("/")) {
    return (
      <Link className={className} href={href}>
        {label}
      </Link>
    );
  }
  return (
    <a className={className} href={href}>
      {label}
    </a>
  );
}

function ResetPasswordForm() {
  const [actionMode, setActionMode] = useState<EmailActionKind | "legacyReset">(
    "resetPassword",
  );
  const [token, setToken] = useState("");
  const [actionCode, setActionCode] = useState("");
  const [continueUrl, setContinueUrl] = useState<string | null>(null);
  const [isTokenReady, setIsTokenReady] = useState(false);
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const initialActionRef = useRef<Promise<EmailActionExecutionResult> | null>(
    null,
  );

  useEffect(() => {
    let active = true;

    if (!initialActionRef.current) {
      const parsed = parseFirebaseEmailAction(
        window.location.search,
        window.location.hash,
        window.location.origin,
      );
      window.history.replaceState(null, "", window.location.pathname);

      initialActionRef.current = executeFirebaseEmailAction(parsed, {
        applyActionCode: (oobCode) => applyActionCode(getFirebaseAuth(), oobCode),
        verifyPasswordResetCode: (oobCode) =>
          verifyPasswordResetCode(getFirebaseAuth(), oobCode),
      });
    }

    void initialActionRef.current.then((result) => {
      if (!active) {
        return;
      }

      setActionMode(result.mode);
      setContinueUrl(result.continueUrl);

      if (!result.ok) {
        setToken("");
        setActionCode("");
        setMessage("");
        setError(result.message);
        setIsTokenReady(true);
        return;
      }

      if (result.mode === "verifyEmail") {
        setToken("");
        setActionCode("");
        setError("");
        setMessage(result.message);
        setIsTokenReady(true);
        return;
      }

      if (result.mode === "resetPassword") {
        setToken("");
        setActionCode(result.actionCode);
        setError("");
        setMessage("");
        setIsTokenReady(true);
        return;
      }

      setToken(result.token);
      setActionCode("");
      setError("");
      setMessage("");
      setIsTokenReady(true);
    });

    return () => {
      active = false;
    };
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password !== confirmation) {
      setError("Passwords do not match.");
      return;
    }

    setIsSubmitting(true);
    setError("");
    try {
      let response: { message: string };
      if (actionCode) {
        await confirmPasswordReset(getFirebaseAuth(), actionCode, password);
        response = {
          message: "Your password has been reset. You can now sign in.",
        };
      } else {
        response = await resetPassword(token, password);
      }
      setMessage(response.message);
    } catch (requestError) {
      if (requestError instanceof ApiError) {
        setError(requestError.message);
      } else {
        const errorCode =
          typeof (requestError as { code?: unknown })?.code === "string"
            ? (requestError as { code: string }).code
            : "";
        if (errorCode === "auth/weak-password") {
          setError("Please choose a stronger password with at least 8 characters.");
        } else if (
          errorCode === "auth/expired-action-code" ||
          errorCode === "auth/invalid-action-code"
        ) {
          setActionCode("");
          setError(
            "This Firebase password reset link is invalid or has expired. Please request a new reset link.",
          );
        } else {
          setError("We couldn't reset your password. Please try again.");
        }
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  const continueHref = continueUrl ?? "/login";
  const isVerifyEmail = actionMode === "verifyEmail";
  const isUnsupported = actionMode === "unsupported";
  const heading = isVerifyEmail
    ? "Verify your email"
    : isUnsupported
      ? "Unsupported action link"
      : "Set a new password";
  const subtitle = isVerifyEmail
    ? "Confirming your email address."
    : isUnsupported
      ? "We could not process this email link."
      : "Choose a new password with at least 8 characters.";
  const loadingMessage = isVerifyEmail
    ? "Checking your verification link…"
    : "Checking your reset link…";

  return (
    <main className="mx-auto w-full max-w-[520px] flex-1 px-5 py-12 sm:px-8 sm:py-20">
      <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-6 shadow-sm sm:p-8">
        <h1 className="text-2xl font-bold tracking-tight">{heading}</h1>
        <p className="mt-3 text-sm text-[var(--muted)]">{subtitle}</p>
        {!isTokenReady ? (
          <p className="mt-6 text-sm text-[var(--muted)]" role="status">
            {loadingMessage}
          </p>
        ) : message ? (
          <div className="mt-6">
            <p className="rounded-lg bg-green-50 p-3 text-xs text-green-700" role="status">
              {message}
            </p>
            <ContinueActionLink
              href={continueHref}
              label={isVerifyEmail ? "Continue to sign in" : "Go to sign in"}
            />
          </div>
        ) : isVerifyEmail || isUnsupported ? (
          <div className="mt-6">
            {error && (
              <p className="rounded-lg bg-red-50 p-3 text-xs text-red-700" role="alert">
                {error}
              </p>
            )}
            <ContinueActionLink href={continueHref} label="Go to sign in" />
          </div>
        ) : (
          <form className="mt-6" onSubmit={handleSubmit}>
            <label className="grid gap-2 text-xs font-semibold">
              New password
              <input
                className="h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-normal outline-none focus:border-[var(--blue)]"
                type="password"
                autoComplete="new-password"
                minLength={8}
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  if (error && (token || actionCode)) {
                    setError("");
                  }
                }}
                required
              />
            </label>
            <label className="mt-4 grid gap-2 text-xs font-semibold">
              Confirm new password
              <input
                className="h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 text-sm font-normal outline-none focus:border-[var(--blue)]"
                type="password"
                autoComplete="new-password"
                minLength={8}
                value={confirmation}
                onChange={(event) => {
                  setConfirmation(event.target.value);
                  if (error && (token || actionCode)) {
                    setError("");
                  }
                }}
                required
              />
            </label>
            {error && <p className="mt-4 rounded-lg bg-red-50 p-3 text-xs text-red-700" role="alert">{error}</p>}
            <button className="mt-6 h-10 w-full rounded-lg bg-[var(--blue)] px-4 text-xs font-semibold text-white hover:opacity-90" disabled={isSubmitting || (!token && !actionCode)}>
              {isSubmitting ? "Resetting…" : "Reset password"}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}

export default function ResetPasswordPage() {
  return <ResetPasswordForm />;
}
