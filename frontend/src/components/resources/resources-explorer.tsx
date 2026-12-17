"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowDownUp,
  ArrowRight,
  Bookmark,
  Compass,
  Library,
  Users,
} from "lucide-react";
import { FilterSidebar } from "@/components/resources/filter-sidebar";
import { ResourceGrid } from "@/components/resources/resource-grid";
import { SearchBar } from "@/components/resources/search-bar";
import { useResources } from "@/hooks/use-resources";
import type { Category } from "@/types/resource";
import { useTaxonomy } from "@/hooks/use-taxonomy";

const quickSections = [
  {
    href: "/resources",
    icon: Compass,
    title: "Full directory",
    description:
      "Browse the complete index with live search, category filters, and tags.",
    action: "Explore directory",
  },
  {
    href: "/collections",
    icon: Bookmark,
    title: "Curated collections",
    description:
      "Save tools you rely on and organize lists for stacks, teams, or onboarding.",
    action: "Open collections",
  },
  {
    href: "/submit",
    icon: Users,
    title: "Community submissions",
    description:
      "Share a worthwhile library, guide, or tool to be reviewed for the index.",
    action: "Submit a resource",
  },
] as const;

export function ResourcesExplorer({
  mode = "directory",
}: {
  mode?: "home" | "directory";
}) {
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [category, setCategory] = useState("");
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<"default" | "name">("default");
  const {
    resources,
    isLoading,
    isFetching,
    error,
    meta,
    retry,
  } = useResources(
    debouncedQuery.trim(),
    category,
    page,
    sort === "name" ? "title" : "newest",
  );
  const taxonomy = useTaxonomy();
  const categories: Category[] = taxonomy.categories.map(({ id, name }) => ({
    id,
    name,
  }));
  const tags = taxonomy.tags.map(({ name }) => name);
  useEffect(() => {
    const timeout = window.setTimeout(() => setDebouncedQuery(query), 250);
    return () => window.clearTimeout(timeout);
  }, [query]);

  function handleQueryChange(value: string) {
    setPage(1);
    setQuery(value);
  }

  function handleCategoryChange(value: string) {
    setPage(1);
    setCategory(value);
  }
  function clearFilters() {
    setPage(1);
    setCategory("");
    setQuery("");
    setDebouncedQuery("");
  }

  const isHome = mode === "home";

  return (
    <main className="page-shell flex-1" id="resources">
      {isHome ? (
        <section className="mx-auto max-w-3xl pt-4 pb-6 text-center sm:pt-8 sm:pb-8">
          <p className="inline-flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1 text-xs font-medium text-[var(--foreground-secondary)]">
            <Library
              size={13}
              aria-hidden="true"
              className="text-[var(--primary)]"
            />
            <span>Curated developer resource library</span>
          </p>
          <h1 className="mt-5 text-[36px] font-semibold leading-[1.08] tracking-[-0.04em] text-[var(--foreground)] sm:text-[48px] lg:text-[54px]">
            Find the tools and resources to build better software
          </h1>
          <p className="mx-auto mt-4 max-w-2xl text-[15px] leading-[1.6] text-[var(--foreground-secondary)] sm:text-[17px]">
            Discover carefully selected tools, libraries, docs, infrastructure,
            and communities for software and embedded developers.
          </p>
          <div className="mx-auto mt-7 max-w-2xl text-left">
            <SearchBar value={query} onChange={handleQueryChange} />
          </div>
        </section>
      ) : (
        <>
          <section className="mb-8 border-b border-[var(--border)] pb-8">
            <div className="flex flex-col justify-between gap-6 sm:flex-row sm:items-end">
              <div className="max-w-2xl">
                <p className="eyebrow mb-3 flex items-center gap-2">
                  <Library size={14} aria-hidden="true" /> Resource library
                </p>
                <h1 className="mb-4 max-w-3xl text-[clamp(2rem,4.5vw,3.25rem)] font-semibold leading-[1.06] tracking-[-0.04em]">
                  Find tools that help your work take shape.
                </h1>
                <p className="max-w-xl text-[15px] leading-7 text-[var(--muted)]">
                  A carefully organized library of tools, guides,
                  infrastructure, and communities worth keeping close.
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <Link
                  className="primary-action inline-flex h-10 items-center justify-center gap-2 rounded-full px-5 text-xs font-semibold text-[var(--primary-foreground)] transition"
                  href="/submit"
                >
                  Submit a resource <ArrowRight size={14} aria-hidden="true" />
                </Link>
                <Link
                  className="inline-flex h-10 items-center justify-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 text-xs font-semibold text-[var(--foreground)] transition hover:border-[var(--border-hover)] hover:bg-[var(--surface-elevated)]"
                  href="/collections"
                >
                  <Compass size={14} aria-hidden="true" /> Collections
                </Link>
              </div>
            </div>
          </section>
          <section className="mb-2">
            <SearchBar value={query} onChange={handleQueryChange} />
          </section>
        </>
      )}

      <div
        className={`flex gap-2 overflow-x-auto pb-6 pt-3 sm:flex-wrap sm:pt-4 sm:pb-7 ${isHome ? "sm:justify-center" : ""}`}
        aria-label="Resource categories"
      >
        <button
          className={`h-9 shrink-0 whitespace-nowrap rounded-full px-3.5 text-xs font-semibold transition ${
            !category
              ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
              : "border border-[var(--border)] bg-[var(--surface)] text-[var(--foreground-secondary)] hover:border-[var(--border-hover)] hover:text-[var(--foreground)]"
          }`}
          onClick={() => handleCategoryChange("")}
        >
          All resources {meta?.total ?? "—"}
        </button>
        {categories.map(({ id, name, count }) => (
          <button
            className={`h-9 shrink-0 whitespace-nowrap rounded-full px-3.5 text-xs font-semibold transition ${
              category === id
                ? "bg-[var(--primary)] text-[var(--primary-foreground)]"
                : "border border-[var(--border)] bg-[var(--surface)] text-[var(--foreground-secondary)] hover:border-[var(--border-hover)] hover:text-[var(--foreground)]"
            }`}
            key={id}
            onClick={() => handleCategoryChange(id)}
          >
            {name} {count !== undefined && <small>{count}</small>}
          </button>
        ))}
      </div>

      <section className="grid gap-8 lg:grid-cols-[220px_minmax(0,1fr)]">
        <FilterSidebar
          categories={categories}
          tags={tags}
          selected={category}
          onSelect={handleCategoryChange}
          onTagSelect={handleQueryChange}
          onClear={clearFilters}
        />
        <div className="min-w-0">
          <header className="mb-5 flex items-start justify-between gap-4">
            <div>
              <p className="eyebrow mb-1.5">Curated picks</p>
              <h2 className="mb-1 text-2xl font-semibold tracking-[-.03em]">
                Resource library
              </h2>
              <p className="text-xs text-[var(--muted)]" aria-live="polite">
                {isLoading
                  ? "Loading resources…"
                  : isFetching
                    ? "Updating resources…"
                    : `${meta?.total ?? resources.length} matching resources`}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {(query || category) && (
                <button
                  className="h-10 rounded-xl px-3 text-xs font-semibold text-[var(--blue)] transition hover:bg-[var(--blue-soft)]"
                  type="button"
                  onClick={clearFilters}
                >
                  Clear filters
                </button>
              )}
              <button
                className="h-10 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 text-xs font-semibold text-[var(--foreground-secondary)] transition hover:border-[var(--border-hover)] hover:bg-[var(--surface-elevated)] hover:text-[var(--foreground)]"
                type="button"
                onClick={() => {
                  setPage(1);
                  setSort(sort === "default" ? "name" : "default");
                }}
              >
                <span className="inline-flex items-center gap-1.5">
                  Sort: {sort === "default" ? "Default" : "Name"}
                  <ArrowDownUp size={13} aria-hidden="true" />
                </span>
              </button>
            </div>
          </header>
          <ResourceGrid
            resources={resources}
            loading={isLoading}
            error={error}
            onRetry={retry}
            hasFilters={Boolean(query || category)}
            onClearFilters={clearFilters}
          />
          {meta && meta.totalPages > 0 && (
            <nav
              className="mt-6 flex items-center justify-center gap-4 text-xs text-[var(--muted)]"
              aria-label="Resource pages"
            >
              <button
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-semibold text-[var(--foreground)] hover:bg-[var(--surface-elevated)]"
                disabled={page === 1 || isFetching}
                onClick={() => setPage((current) => Math.max(1, current - 1))}
              >
                Previous
              </button>
              <span>
                Page <strong>{meta.page}</strong> of {meta.totalPages}
              </span>
              <button
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 font-semibold text-[var(--foreground)] hover:bg-[var(--surface-elevated)]"
                disabled={page === meta.totalPages || isFetching}
                onClick={() =>
                  setPage((current) => Math.min(meta.totalPages, current + 1))
                }
              >
                Next
              </button>
            </nav>
          )}
        </div>
      </section>

      {isHome && (
        <section
          aria-label="Explore SWEpack workflows"
          className="mt-14 border-t border-[var(--border)] pt-10"
        >
          <div className="grid gap-4 md:grid-cols-3">
            {quickSections.map(
              ({ href, icon: Icon, title, description, action }) => (
                <Link
                  key={href}
                  href={href}
                  className="group flex flex-col justify-between rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 transition-colors duration-150 hover:border-[var(--border-hover)]"
                >
                  <div>
                    <span className="mb-4 grid h-9 w-9 place-items-center rounded-lg bg-[var(--blue-soft)] text-[var(--primary)]">
                      <Icon size={17} aria-hidden="true" />
                    </span>
                    <h3 className="text-sm font-semibold text-[var(--foreground)]">
                      {title}
                    </h3>
                    <p className="mt-1.5 text-xs leading-5 text-[var(--foreground-secondary)]">
                      {description}
                    </p>
                  </div>
                  <span className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--primary)]">
                    <span>{action}</span>
                    <ArrowRight
                      size={13}
                      aria-hidden="true"
                      className="transition-transform duration-150 group-hover:translate-x-0.5"
                    />
                  </span>
                </Link>
              ),
            )}
          </div>
        </section>
      )}
    </main>
  );
}
