"use client";

import { AlertTriangle } from "lucide-react";

export type PendingDeletionRecoveryCardProps = {
  hasPendingRecovery: boolean;
  isRecovering: boolean;
  recoveryError: string;
  recoveryNotice?: string;
  onResumeDeletion: () => void;
};

export function PendingDeletionRecoveryCard({
  hasPendingRecovery,
  isRecovering,
  recoveryError,
  recoveryNotice = "",
  onResumeDeletion,
}: PendingDeletionRecoveryCardProps) {
  if (!hasPendingRecovery && !recoveryNotice) {
    return null;
  }

  return (
    <section
      className="mb-6 rounded-xl border border-amber-300 bg-amber-50 p-5 text-amber-950"
      role="region"
      aria-label="Incomplete account deletion recovery"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle
          aria-hidden="true"
          className="mt-0.5 shrink-0 text-amber-800"
          size={19}
        />
        <div className="flex-1">
          <h2 className="text-sm font-bold">
            {hasPendingRecovery
              ? "Incomplete account deletion"
              : "Account deletion recovery unavailable"}
          </h2>
          <p className="mt-1.5 text-sm leading-6 text-amber-900">
            {hasPendingRecovery
              ? "A previous permanent account deletion attempt did not finish. Complete the deletion now without signing in again."
              : recoveryNotice}
          </p>
          {recoveryError && (
            <p
              className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-800"
              role="alert"
            >
              {recoveryError}
            </p>
          )}
          {hasPendingRecovery && (
            <button
              aria-busy={isRecovering}
              className="mt-4 rounded-lg bg-red-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-60"
              disabled={isRecovering}
              onClick={onResumeDeletion}
              type="button"
            >
              {isRecovering
                ? "Completing deletion…"
                : "Complete account deletion"}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
