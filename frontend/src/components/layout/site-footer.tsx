import Link from "next/link";

const linkClassName =
  "text-[var(--primary)] transition-colors hover:text-[var(--primary-hover)]";

export function SiteFooter() {
  return (
    <footer className="mt-auto border-t border-[var(--border)] bg-transparent px-5 py-7 text-xs text-[var(--foreground-muted)] sm:px-8 lg:px-12">
      <div className="mx-auto flex max-w-[1440px] flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <span className="max-w-xl">
          SWEpack is a curated resource library for software and embedded
          developers.
        </span>
        <nav
          className="flex flex-wrap items-center gap-x-6 gap-y-2"
          aria-label="Footer navigation"
        >
          <Link className={linkClassName} href="/about">
            About
          </Link>
          <Link className={linkClassName} href="/privacy">
            Privacy
          </Link>
          <a
            className={linkClassName}
            href="https://github.com/amirphiladam2/SWEPack"
            target="_blank"
            rel="noreferrer"
          >
            GitHub
          </a>
          <a
            className={linkClassName}
            href="https://x.com/SWEPacks"
            target="_blank"
            rel="noreferrer"
          >
            Twitter
          </a>
          <a
            className={linkClassName}
            href="https://www.linkedin.com/company/swepack/home/"
            target="_blank"
            rel="noreferrer"
          >
            LinkedIn
          </a>
          <a
            className={linkClassName}
            href="https://discord.gg/EhqwJxTN7"
            target="_blank"
            rel="noreferrer"
          >
            Discord
          </a>
        </nav>
      </div>
    </footer>
  );
}
