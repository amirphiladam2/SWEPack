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
  applyInitialEmailActionResult,
  applyPasswordResetFailure,
  clearRetryableSubmitError,
  createInitialEmailActionState,
  type EmailActionExecutionResult,
  type EmailActionViewState,
  executeFirebaseEmailAction,
  getEmailActionViewModel,
  parseFirebaseEmailAction,
  runEmailActionOnce,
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
  const [actionState, setActionState] = useState<EmailActionViewState>(
    createInitialEmailActionState,
  );
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const initialActionRef = useRef<Promise<EmailActionExecutionResult> | null>(
    null,
  );

  useEffect(() => {
    let active = true;

    const actionPromise = runEmailActionOnce(initialActionRef, () => {
      const parsed = parseFirebaseEmailAction(
        window.location.search,
        window.location.hash,
        window.location.origin,
      );
      window.history.replaceState(null, "", window.location.pathname);

      return executeFirebaseEmailAction(parsed, {
        applyActionCode: (oobCode) => applyActionCode(getFirebaseAuth(), oobCode),
        verifyPasswordResetCode: (oobCode) =>
          verifyPasswordResetCode(getFirebaseAuth(), oobCode),
      });
    });

    void actionPromise.then((result) => {
      if (!active) {
        return;
      }
      setActionState((prev) => applyInitialEmailActionResult(prev, result));
    });

    return () => {
      active = false;
    };
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (password !== confirmation) {
      setActionState((prev) => ({
        ...prev,
        error: "Passwords do not match.",
      }));
      return;
    }

    setActionState((prev) => ({
      ...prev,
      isSubmitting: true,
      error: "",
    }));
    try {
      let response: { message: string };
      if (actionState.actionCode) {
        await confirmPasswordReset(
          getFirebaseAuth(),
          actionState.actionCode,
          password,
        );
        response = {
          message: "Your password has been reset. You can now sign in.",
        };
      } else {
        response = await resetPassword(actionState.token, password);
      }
      setActionState((prev) => ({
        ...prev,
        message: response.message,
        error: "",
      }));
    } catch (requestError) {
      setActionState((prev) =>
        applyPasswordResetFailure(
          prev,
          requestError,
          requestError instanceof ApiError,
        ),
      );
    } finally {
      setActionState((prev) => ({
        ...prev,
        isSubmitting: false,
      }));
    }
  }

  const view = getEmailActionViewModel(actionState);

  return (
    <main className="mx-auto w-full max-w-[520px] flex-1 px-5 py-12 sm:px-8 sm:py-20">
      <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-6 shadow-sm sm:p-8">
        <h1 className="text-2xl font-bold tracking-tight">{view.heading}</h1>
        <p className="mt-3 text-sm text-[var(--muted)]">{view.subtitle}</p>
        {view.screen === "loading" ? (
          <p className="mt-6 text-sm text-[var(--muted)]" role="status">
            {view.loadingMessage}
          </p>
        ) : view.screen === "success" ? (
          <div className="mt-6">
            <p className="rounded-lg bg-green-50 p-3 text-xs text-green-700" role="status">
              {actionState.message}
            </p>
            <ContinueActionLink
              href={view.continueHref}
              label={view.continueLabel}
            />
          </div>
        ) : view.screen === "error" ? (
          <div className="mt-6">
            {actionState.error && (
              <p className="rounded-lg bg-red-50 p-3 text-xs text-red-700" role="alert">
                {actionState.error}
              </p>
            )}
            {view.showRequestNewResetLink && (
              <Link
                className="mt-4 block text-center text-xs font-semibold text-[var(--blue)]"
                href="/forgot-password"
              >
                Request a new reset link
              </Link>
            )}
            <ContinueActionLink
              href={view.continueHref}
              label={view.continueLabel}
            />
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
                  setActionState(clearRetryableSubmitError);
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
                  setActionState(clearRetryableSubmitError);
                }}
                required
              />
            </label>
            {actionState.error && (
              <p className="mt-4 rounded-lg bg-red-50 p-3 text-xs text-red-700" role="alert">
                {actionState.error}
              </p>
            )}
            <button
              className="mt-6 h-10 w-full rounded-lg bg-[var(--blue)] px-4 text-xs font-semibold text-white hover:opacity-90"
              disabled={actionState.isSubmitting}
            >
              {actionState.isSubmitting ? "Resetting…" : "Reset password"}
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
