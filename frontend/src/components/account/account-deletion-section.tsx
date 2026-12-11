"use client";

import { AlertTriangle, CheckCircle2 } from "lucide-react";
import Link from "next/link";
import { ApiError, type AccountDeletionRequest } from "@/lib/api";

export type AccountDeletionSectionProps = {
  isLoading: boolean;
  isError: boolean;
  isFetching?: boolean;
  error?: unknown;
  deletionRequest: AccountDeletionRequest | null | undefined;
  confirmed: boolean;
  onConfirmedChange: (checked: boolean) => void;
  isSubmitting: boolean;
  submitError: string;
  onSubmit: () => void;
  onRetry: () => void;
};

export function AccountDeletionSection({
  isLoading,
  isError,
  isFetching = false,
  error,
  deletionRequest,
  confirmed,
  onConfirmedChange,
  isSubmitting,
  submitError,
  onSubmit,
  onRetry,
}: AccountDeletionSectionProps) {
  const statusErrorMessage =
    error instanceof ApiError
      ? `We couldn't check your request status: ${error.message}`
      : "We couldn't check your request status. Please try again.";

  return (
    <section
      className="scroll-mt-24 rounded-xl border border-red-200 bg-[var(--surface)] p-6 sm:p-8"
      id="delete-account"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle
          aria-hidden="true"
          className="mt-0.5 shrink-0 text-red-700"
          size={19}
        />
        <div>
          <h2 className="text-lg font-bold text-red-800">
            Request account deletion
          </h2>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-[var(--muted)]">
            This submits a request for review; it does not delete your account
            immediately. Your account remains active until the review is
            complete. Read the{" "}
            <Link
              className="font-semibold text-[var(--blue)]"
              href="/privacy"
            >
              privacy information
            </Link>{" "}
            before proceeding.
          </p>
        </div>
      </div>

      {isLoading ? (
        <p className="mt-5 text-sm text-[var(--muted)]" role="status">
          Checking request status…
        </p>
      ) : isError ? (
        <div
          className="mt-5 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800"
          role="alert"
        >
          <p>{statusErrorMessage}</p>
          <button
            className="mt-3 rounded-lg border border-red-300 bg-white px-3.5 py-2 text-xs font-semibold text-red-800 transition hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-60"
            disabled={isFetching}
            onClick={onRetry}
            type="button"
          >
            {isFetching ? "Retrying…" : "Retry"}
          </button>
        </div>
      ) : deletionRequest ? (
        <div
          className="mt-5 flex items-start gap-2 rounded-lg bg-amber-50 p-4 text-sm text-amber-900"
          role="status"
        >
          <CheckCircle2
            aria-hidden="true"
            className="mt-0.5 shrink-0"
            size={17}
          />
          <p>
            Your request is{" "}
            {deletionRequest.status.toLowerCase().replace("_", " ")}. No account
            data has been deleted. Submitted{" "}
            {new Date(deletionRequest.requestedAt).toLocaleDateString("en-US", {
              timeZone: "UTC",
            })}
            .
          </p>
        </div>
      ) : (
        <form
          className="mt-5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!confirmed || isSubmitting) {
              return;
            }
            onSubmit();
          }}
        >
          <label className="flex items-start gap-3 text-sm leading-6">
            <input
              checked={confirmed}
              className="mt-1 accent-[var(--blue)]"
              disabled={isSubmitting}
              onChange={(event) => onConfirmedChange(event.target.checked)}
              type="checkbox"
            />
            <span>
              I understand this submits an account deletion request for review
              and does not delete my account immediately.
            </span>
          </label>
          {submitError && (
            <p className="mt-3 text-sm text-red-700" role="alert">
              {submitError}
            </p>
          )}
          <button
            aria-busy={isSubmitting}
            className="mt-5 rounded-lg bg-red-700 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={!confirmed || isSubmitting}
            type="submit"
          >
            {isSubmitting ? "Submitting request…" : "Submit deletion request"}
          </button>
        </form>
      )}
    </section>
  );
}
