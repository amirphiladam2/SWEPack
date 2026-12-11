"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserRound } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { AccountDeletionSection } from "@/components/account/account-deletion-section";
import { AccountSidebar } from "@/components/account/account-sidebar";
import { useAuthSession } from "@/components/providers/auth-session-provider";
import {
  ApiError,
  fetchAccountDeletionRequest,
  requestAccountDeletion,
} from "@/lib/api";

export default function AccountPage() {
  const { user, isReady, error: sessionError, refresh } = useAuthSession();
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const queryClient = useQueryClient();
  const deletionQuery = useQuery({
    queryKey: ["account-deletion-request"],
    queryFn: fetchAccountDeletionRequest,
    enabled: isReady && Boolean(user),
  });
  const deletionMutation = useMutation({
    mutationFn: requestAccountDeletion,
    onSuccess: (request) => {
      queryClient.setQueryData(["account-deletion-request"], {
        status: request.status,
        requestedAt: request.requestedAt,
      });
      setConfirmed(false);
      setError("");
    },
    onError: (requestError) => {
      setError(
        requestError instanceof ApiError
          ? requestError.message
          : "We couldn't submit your request. Please try again.",
      );
    },
  });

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
        <section className="mx-auto max-w-xl rounded-xl border border-[var(--line)] bg-[var(--surface)] p-8 text-center">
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
      </main>
    );
  }

  const deletionRequest = deletionQuery.data;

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
            deletionRequest={deletionRequest}
            error={deletionQuery.error}
            isError={deletionQuery.isError}
            isFetching={deletionQuery.isFetching}
            isLoading={deletionQuery.isPending}
            isSubmitting={deletionMutation.isPending}
            onConfirmedChange={setConfirmed}
            onRetry={() => void deletionQuery.refetch()}
            onSubmit={() => {
              if (!confirmed || deletionMutation.isPending) {
                return;
              }
              setError("");
              deletionMutation.mutate();
            }}
            submitError={error}
          />
        </div>
      </div>
    </main>
  );
}
