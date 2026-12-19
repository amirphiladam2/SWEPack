import Link from "next/link";
import { ArrowRight } from "lucide-react";

export default function HomePage() {
  return (
    <main className="relative flex flex-1 flex-col items-center justify-center overflow-x-clip bg-[var(--background)] px-5 pt-20 pb-24 sm:px-8 sm:pt-[100px] sm:pb-[112px] lg:px-12 lg:pt-[116px] lg:pb-[120px]">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[480px] opacity-90"
        style={{
          background: "var(--hero-glow)",
        }}
      />
      <section className="relative mx-auto flex w-full max-w-[1440px] flex-col items-center text-center">
        <Link
          href="/resources"
          className="group mb-7 inline-flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-xs font-medium text-[var(--foreground-secondary)] transition-colors duration-150 hover:border-[var(--border-hover)] hover:text-[var(--foreground)] sm:mb-8 sm:text-[13px]"
        >
          <span>A curated developer resource library</span>
          <ArrowRight
            aria-hidden="true"
            className="h-3.5 w-3.5 text-[var(--primary-hover)] transition-transform duration-150 group-hover:translate-x-0.5"
          />
        </Link>

        <h1 className="max-w-[1200px] text-[42px] font-semibold leading-[1.05] tracking-[-0.045em] text-[var(--foreground)] sm:text-[56px] lg:text-[72px]">
          Find the tools and resources to build better software.
        </h1>

        <p className="mt-6 max-w-[760px] text-[16px] leading-[1.6] text-[var(--foreground-secondary)] sm:text-[18px] lg:mt-7 lg:text-[20px]">
          Discover carefully selected tools, libraries, guides, and communities
          for software and embedded developers.
        </p>

        <div className="mt-9 sm:mt-11">
          <Link
            href="/resources"
            className="group inline-flex h-[52px] items-center justify-center gap-2 rounded-full bg-[var(--primary)] px-7 text-[15px] font-semibold text-[var(--primary-foreground)] transition-colors duration-150 hover:bg-[var(--primary-hover)] sm:h-[54px] sm:px-8"
          >
            <span>Explore resources</span>
            <ArrowRight
              aria-hidden="true"
              className="h-4 w-4 transition-transform duration-150 group-hover:translate-x-0.5"
            />
          </Link>
        </div>
      </section>
    </main>
  );
}
