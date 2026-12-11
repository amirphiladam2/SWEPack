"use client";

import { AlertTriangle, X } from "lucide-react";
import Link from "next/link";

export type AccountDeletionSectionProps = {
  isDialogOpen: boolean;
  confirmed: boolean;
  isDeleting: boolean;
  deleteError: string;
  onOpenDialog: () => void;
  onCloseDialog: () => void;
  onConfirmedChange: (checked: boolean) => void;
  onConfirmDelete: () => void;
};

export function AccountDeletionSection({
  isDialogOpen,
  confirmed,
  isDeleting,
  deleteError,
  onOpenDialog,
  onCloseDialog,
  onConfirmedChange,
  onConfirmDelete,
}: AccountDeletionSectionProps) {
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
          <h2 className="text-lg font-bold text-red-800">Delete account</h2>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-[var(--muted)]">
            Permanently delete your SWEPack account immediately. Your profile,
            saved resources, collections, and sign-in access will be removed
            and cannot be undone. Read the{" "}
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

      <div className="mt-5">
        <button
          className="rounded-lg bg-red-700 px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-50"
          disabled={isDeleting}
          onClick={onOpenDialog}
          type="button"
        >
          Delete my account
        </button>
      </div>

      {isDialogOpen && (
        <div
          aria-labelledby="delete-account-dialog-title"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          onKeyDown={(event) => {
            if (event.key === "Escape" && !isDeleting) {
              onCloseDialog();
            }
          }}
          role="dialog"
        >
          <div className="w-full max-w-md rounded-xl border border-red-200 bg-[var(--surface)] p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <AlertTriangle
                  aria-hidden="true"
                  className="shrink-0 text-red-700"
                  size={20}
                />
                <h3
                  className="text-base font-bold text-red-800"
                  id="delete-account-dialog-title"
                >
                  Delete your account permanently?
                </h3>
              </div>
              <button
                aria-label="Close confirmation dialog"
                className="rounded-lg p-1 text-[var(--muted)] transition hover:bg-[var(--surface-muted)] hover:text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-50"
                disabled={isDeleting}
                onClick={onCloseDialog}
                type="button"
              >
                <X aria-hidden="true" size={16} />
              </button>
            </div>

            <p className="mt-3 text-sm leading-6 text-[var(--muted)]">
              This action is permanent and cannot be undone. Your account,
              profile details, saved resources, and collections will be
              deleted immediately.
            </p>

            <form
              className="mt-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (!confirmed || isDeleting) {
                  return;
                }
                onConfirmDelete();
              }}
            >
              <label className="flex items-start gap-3 rounded-lg border border-[var(--line)] bg-[var(--surface-muted)] p-3 text-sm leading-6">
                <input
                  checked={confirmed}
                  className="mt-1 accent-red-700"
                  disabled={isDeleting}
                  onChange={(event) => onConfirmedChange(event.target.checked)}
                  type="checkbox"
                />
                <span>
                  I understand that deleting my account is permanent and cannot
                  be undone.
                </span>
              </label>

              {deleteError && (
                <p
                  className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
                  role="alert"
                >
                  {deleteError}
                </p>
              )}

              <div className="mt-5 flex flex-wrap justify-end gap-2.5">
                <button
                  className="rounded-lg border border-[var(--line)] px-4 py-2 text-xs font-semibold text-[var(--text)] transition hover:bg-[var(--surface-muted)] disabled:cursor-not-allowed disabled:opacity-50"
                  disabled={isDeleting}
                  onClick={onCloseDialog}
                  type="button"
                >
                  Cancel
                </button>
                <button
                  aria-busy={isDeleting}
                  className="rounded-lg bg-red-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-50"
                  disabled={!confirmed || isDeleting}
                  type="submit"
                >
                  {isDeleting
                    ? "Deleting account…"
                    : deleteError
                      ? "Retry permanent deletion"
                      : "Permanently delete my account"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
