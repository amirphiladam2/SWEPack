"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { UserRound } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { AccountDeletionSection } from "@/components/account/account-deletion-section";
import { AccountSidebar } from "@/components/account/account-sidebar";
import { PendingDeletionRecoveryCard } from "@/components/account/pending-deletion-recovery-card";
import { useAuthSession } from "@/components/providers/auth-session-provider";
import {
  ApiError,
  deleteAccount,
  hasPendingAccountDeletionRecovery,
  recoverAccountDeletion,
} from "@/lib/api";

export default function AccountPage() {
  const router = useRouter();
  const {
    user,
    isReady,
    error: sessionError,
    refresh,
    clearSession,
  } = useAuthSession();
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [hasPendingRecovery, setHasPendingRecovery] = useState(false);
  const [recoveryError, setRecoveryError] = useState("");
  const [recoveryNotice, setRecoveryNotice] = useState("");
  const queryClient = useQueryClient();

  useEffect(() => {
    let active = true;
    void hasPendingAccountDeletionRecovery().then((pending) => {
      if (active) {
        setHasPendingRecovery(pending);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleDeletionComplete = () => {
    setIsDialogOpen(false);
    setConfirmed(false);
    setDeleteError("");
    setHasPendingRecovery(false);
    setRecoveryError("");
    setRecoveryNotice("");
    clearSession();
    queryClient.clear();
    router.replace("/login?deleted=1");
  };

  const deleteMutation = useMutation({
    mutationFn: () => deleteAccount(true),
    onSuccess: handleDeletionComplete,
    onError: (requestError) => {
      setDeleteError(
        requestError instanceof ApiError
          ? requestError.message
          : "We couldn't finish deleting your account. Retry below to complete deletion.",
      );
      void hasPendingAccountDeletionRecovery().then((pending) => {
        setHasPendingRecovery(pending);
      });
    },
  });

  const recoverMutation = useMutation({
    mutationFn: () => recoverAccountDeletion(),
    onSuccess: handleDeletionComplete,
    onError: (requestError) => {
      const expiredOrInvalid =
        requestError instanceof ApiError &&
        (requestError.status === 401 || requestError.status === 404);
      if (expiredOrInvalid) {
        setHasPendingRecovery(false);
        setRecoveryError("");
        setRecoveryNotice(
          "Your deletion recovery credential has expired or could not be verified. Sign in again to check your account status, or contact support if you already lost sign-in access.",
        );
        setIsDialogOpen(false);
        return;
      }
      const message =
        requestError instanceof ApiError
          ? requestError.message
          : "We couldn't complete your account deletion yet. Please try again.";
      setRecoveryError(message);
      setDeleteError(message);
    },
  });

  const isProcessingDeletion =
    deleteMutation.isPending || recoverMutation.isPending;

  if (!isReady) {
    return (
      <main className="page-shell flex-1 py-10">
        <div className="grid min-h-64 place-items-center text-sm text-[var(--muted)]">
          Checking your account…
        </div>
      </main>
    );
  }

  if (!user) {
    return (
      <main className="page-shell flex-1 py-12">
        <div className="mx-auto max-w-xl">
          <PendingDeletionRecoveryCard
            hasPendingRecovery={hasPendingRecovery}
            isRecovering={recoverMutation.isPending}
            onResumeDeletion={() => {
              if (recoverMutation.isPending) return;
              setRecoveryError("");
              setRecoveryNotice("");
              recoverMutation.mutate();
            }}
            recoveryError={recoveryError}
            recoveryNotice={recoveryNotice}
          />
          <section className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-8 text-center">
            <h1 className="text-2xl font-bold">
              {sessionError
                ? "Could not check your sign-in"
                : "Sign in to your account"}
            </h1>
            <p className="mt-3 text-sm text-[var(--muted)]">
              {sessionError ??
                "Sign in to view your profile and account settings."}
            </p>
            {sessionError ? (
              <button
                className="primary-action mt-6 rounded-lg px-4 py-2 text-xs font-semibold text-white"
                onClick={() => void refresh()}
                type="button"
              >
                Try again
              </button>
            ) : (
              <Link
                className="primary-action mt-6 inline-flex rounded-lg px-4 py-2 text-xs font-semibold text-white"
                href="/login"
              >
                Sign in
              </Link>
            )}
          </section>
        </div>
      </main>
    );
  }

  return (
    <main className="page-shell flex-1 py-8 sm:py-12">
      <header className="mb-8">
        <p className="eyebrow mb-2">ACCOUNT SETTINGS</p>
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">
          Your account
        </h1>
        <p className="mt-2 text-sm text-[var(--muted)]">
          Manage your profile, collections, and privacy choices.
        </p>
      </header>
      <PendingDeletionRecoveryCard
        hasPendingRecovery={hasPendingRecovery}
        isRecovering={recoverMutation.isPending}
        onResumeDeletion={() => {
          if (recoverMutation.isPending) return;
          setRecoveryError("");
          setRecoveryNotice("");
          recoverMutation.mutate();
        }}
        recoveryError={recoveryError}
        recoveryNotice={recoveryNotice}
      />
      <div className="grid items-start gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
        <AccountSidebar />
        <div className="grid gap-6">
          <section className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-6 sm:p-8">
            <div className="flex items-center gap-3">
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-[var(--blue-soft)] text-[var(--blue)]">
                <UserRound aria-hidden="true" size={19} />
              </span>
              <div>
                <h2 className="text-lg font-bold">Profile</h2>
                <p className="text-xs text-[var(--muted)]">
                  Your SWEPack account details.
                </p>
              </div>
            </div>
            <dl className="mt-6 grid gap-4 sm:grid-cols-2">
              <div className="rounded-lg bg-[var(--surface-muted)] p-4">
                <dt className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                  Name
                </dt>
                <dd className="mt-1 text-sm font-semibold">{user.name}</dd>
              </div>
              <div className="rounded-lg bg-[var(--surface-muted)] p-4">
                <dt className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                  Email
                </dt>
                <dd className="mt-1 break-all text-sm font-semibold">
                  {user.email ?? "Not provided"}
                </dd>
              </div>
              <div className="rounded-lg bg-[var(--surface-muted)] p-4">
                <dt className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                  Account type
                </dt>
                <dd className="mt-1 text-sm font-semibold">
                  {user.role === "ADMIN" ? "Administrator" : "Member"}
                </dd>
              </div>
              <div className="rounded-lg bg-[var(--surface-muted)] p-4">
                <dt className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                  GitHub
                </dt>
                <dd className="mt-1 text-sm font-semibold">
                  {user.githubConnected ? "Connected" : "Not connected"}
                </dd>
              </div>
            </dl>
          </section>

          <AccountDeletionSection
            confirmed={confirmed}
            deleteError={deleteError}
            isDeleting={isProcessingDeletion}
            isDialogOpen={isDialogOpen}
            onCloseDialog={() => {
              if (isProcessingDeletion) {
                return;
              }
              setIsDialogOpen(false);
              setConfirmed(false);
              setDeleteError("");
            }}
            onConfirmDelete={() => {
              if (!confirmed || isProcessingDeletion) {
                return;
              }
              setDeleteError("");
              setRecoveryError("");
              setRecoveryNotice("");
              if (hasPendingRecovery) {
                recoverMutation.mutate();
              } else {
                deleteMutation.mutate();
              }
            }}
            onConfirmedChange={setConfirmed}
            onOpenDialog={() => {
              setConfirmed(false);
              setDeleteError("");
              setIsDialogOpen(true);
            }}
          />
        </div>
      </div>
    </main>
  );
}
