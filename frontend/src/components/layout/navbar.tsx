"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Layers, LogOut, Menu, User, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { ApiError, logout } from "@/lib/api";
import { useAuthSession } from "@/components/providers/auth-session-provider";

const navItems = [
  { href: "/resources", label: "Resources" },
  { href: "/collections", label: "Collections" },
  { href: "/submit", label: "Community" },
  { href: "/about", label: "About" },
] as const;

export function Navbar() {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user: currentUser, isReady, clearSession } = useAuthSession();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isAccountMenuOpen, setIsAccountMenuOpen] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const isSigningOutRef = useRef(false);

  function isActive(path: string) {
    return pathname === path || pathname.startsWith(`${path}/`);
  }

  async function handleSignOut() {
    if (isSigningOutRef.current) return;
    isSigningOutRef.current = true;
    setIsSigningOut(true);
    let logoutFailed = false;
    try {
      try {
        await logout();
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 401)) {
          logoutFailed = true;
        }
      }
      clearSession();
      queryClient.removeQueries({ queryKey: ["current-user"] });
      queryClient.removeQueries({ queryKey: ["saved-resources"] });
      setIsAccountMenuOpen(false);
      setIsMenuOpen(false);
      router.push(logoutFailed ? "/login?logout=failed" : "/login");
    } finally {
      isSigningOutRef.current = false;
      setIsSigningOut(false);
    }
  }

  return (
    <header className="sticky top-0 z-20 border-b border-[var(--border)] bg-[var(--header)] backdrop-blur-md">
      <div className="mx-auto flex h-[72px] max-w-[1440px] items-center justify-between px-5 sm:px-8 lg:px-12">
        <div className="flex h-full items-center gap-10">
          <Link
            className="inline-flex items-center gap-2.5 text-[17px] font-semibold tracking-[-0.03em] transition-opacity hover:opacity-90"
            href="/"
            aria-label="SWEPack home"
            onClick={() => setIsMenuOpen(false)}
          >
            <Layers
              size={20}
              aria-hidden="true"
              className="shrink-0 text-[var(--primary-hover)]"
            />
            <span>
              <span className="text-[var(--primary-hover)]">SWE</span>
              <span className="text-[var(--foreground)]">Pack</span>
            </span>
          </Link>

          <nav
            className="hidden h-full items-center gap-8 lg:flex"
            aria-label="Main navigation"
          >
            {navItems.map((item) => {
              const active = isActive(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={`relative flex h-full items-center text-[14px] font-medium transition-colors duration-150 ${
                    active
                      ? "text-[var(--foreground)]"
                      : "text-[var(--foreground-secondary)] hover:text-[var(--foreground)]"
                  }`}
                >
                  {item.label}
                  {active && (
                    <span
                      className="absolute inset-x-0 bottom-0 h-[2px] bg-[var(--primary)]"
                      aria-hidden="true"
                    />
                  )}
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-3">
          <ThemeToggle />

          {isReady &&
            (!currentUser ? (
              <div className="hidden items-center gap-3 lg:flex">
                <Link
                  href="/login"
                  className="inline-flex h-9 items-center rounded-full px-3.5 text-[14px] font-medium text-[var(--foreground-secondary)] transition-colors duration-150 hover:text-[var(--foreground)]"
                >
                  Log in
                </Link>
                <Link
                  href="/login?mode=register"
                  className="inline-flex h-9 items-center rounded-full bg-[var(--primary)] px-4 text-[14px] font-semibold text-[var(--primary-foreground)] transition-colors duration-150 hover:bg-[var(--primary-hover)]"
                >
                  Sign up
                </Link>
              </div>
          ) : (
            <div className="relative">
              <button
                className="grid h-9 w-9 place-items-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--foreground-secondary)] transition-colors hover:border-[var(--border-hover)] hover:text-[var(--foreground)]"
                aria-expanded={isAccountMenuOpen}
                aria-haspopup="menu"
                aria-label="Open account menu"
                onClick={() => setIsAccountMenuOpen((open) => !open)}
              >
                <User size={16} />
              </button>
              {isAccountMenuOpen && (
                <div
                  className="absolute right-0 top-11 z-30 w-64 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2 shadow-xl"
                  role="menu"
                >
                  <div className="border-b border-[var(--border)] px-3 py-2">
                    <p className="truncate text-xs font-semibold text-[var(--foreground)]">
                      {currentUser.name}
                    </p>
                    {currentUser.email && (
                      <p className="truncate text-[11px] text-[var(--foreground-secondary)]">
                        {currentUser.email}
                      </p>
                    )}
                  </div>
                  <Link
                    className="mt-1 block rounded-lg px-3 py-2 text-xs font-medium text-[var(--foreground-secondary)] hover:bg-[var(--surface-elevated)] hover:text-[var(--foreground)]"
                    href="/account"
                    role="menuitem"
                    onClick={() => setIsAccountMenuOpen(false)}
                  >
                    Account settings
                  </Link>
                  {currentUser.role === "ADMIN" && (
                    <Link
                      className="mt-1 block rounded-lg px-3 py-2 text-xs font-medium text-[var(--foreground-secondary)] hover:bg-[var(--surface-elevated)] hover:text-[var(--foreground)]"
                      href="/admin"
                      role="menuitem"
                      onClick={() => setIsAccountMenuOpen(false)}
                    >
                      Admin console
                    </Link>
                  )}
                  {!currentUser.githubConnected && (
                    <form action="/api/auth/github/link" method="post">
                      <button
                        className="mt-1 block w-full rounded-lg px-3 py-2 text-left text-xs font-medium text-[var(--foreground-secondary)] hover:bg-[var(--surface-elevated)] hover:text-[var(--foreground)]"
                        role="menuitem"
                        type="submit"
                      >
                        Connect GitHub
                      </button>
                    </form>
                  )}
                  <button
                    className="mt-1 flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-red-500 hover:bg-[var(--surface-elevated)] disabled:cursor-not-allowed disabled:opacity-60"
                    aria-busy={isSigningOut}
                    disabled={isSigningOut}
                    role="menuitem"
                    type="button"
                    onClick={handleSignOut}
                  >
                    <LogOut size={14} />{" "}
                    {isSigningOut ? "Signing out..." : "Sign out"}
                  </button>
                </div>
              )}
            </div>
            ))}

          <button
            className="grid h-9 w-9 place-items-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--foreground-secondary)] transition-colors hover:border-[var(--border-hover)] hover:text-[var(--foreground)] lg:hidden"
            aria-expanded={isMenuOpen}
            aria-controls="mobile-nav-menu"
            aria-label={
              isMenuOpen ? "Close navigation menu" : "Open navigation menu"
            }
            onClick={() => setIsMenuOpen((open) => !open)}
          >
            {isMenuOpen ? <X size={17} /> : <Menu size={17} />}
          </button>
        </div>
      </div>

      {isMenuOpen && (
        <div
          id="mobile-nav-menu"
          className="border-t border-[var(--border)] bg-[var(--background-secondary)] px-5 py-4 sm:px-8 lg:hidden"
        >
          <nav className="flex flex-col gap-1" aria-label="Mobile navigation">
            {navItems.map((item) => {
              const active = isActive(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setIsMenuOpen(false)}
                  className={`flex min-h-11 items-center justify-between rounded-lg px-3 text-sm font-medium transition-colors ${
                    active
                      ? "bg-[var(--surface)] text-[var(--foreground)]"
                      : "text-[var(--foreground-secondary)] hover:bg-[var(--surface)] hover:text-[var(--foreground)]"
                  }`}
                >
                  <span>{item.label}</span>
                  {active && (
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-[var(--primary)]"
                      aria-hidden="true"
                    />
                  )}
                </Link>
              );
            })}
          </nav>
          {isReady && !currentUser && (
            <div className="mt-4 flex flex-col gap-2 border-t border-[var(--border)] pt-4 sm:flex-row">
              <Link
                href="/login"
                onClick={() => setIsMenuOpen(false)}
                className="inline-flex min-h-11 flex-1 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 text-sm font-medium text-[var(--foreground)] transition-colors hover:border-[var(--border-hover)] hover:bg-[var(--surface-elevated)]"
              >
                Log in
              </Link>
              <Link
                href="/login?mode=register"
                onClick={() => setIsMenuOpen(false)}
                className="inline-flex min-h-11 flex-1 items-center justify-center rounded-full bg-[var(--primary)] px-4 text-sm font-semibold text-[var(--primary-foreground)] transition-colors hover:bg-[var(--primary-hover)]"
              >
                Sign up
              </Link>
            </div>
          )}
        </div>
      )}
    </header>
  );
}
