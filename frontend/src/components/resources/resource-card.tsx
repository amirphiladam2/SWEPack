"use client";

import { useState } from "react";
import { ArrowUpRight, Eye, Layers } from "lucide-react";
import Image from "next/image";
import { AddToCollectionMenu } from "@/components/collections/add-to-collection-menu";
import type { Resource } from "@/types/resource";

type Props = { resource: Resource };

function getResourceUrl(url: string) {
  return /^https?:\/\//i.test(url) ? url : `https://${url}`;
}

function getResourceHost(url: string) {
  try {
    return new URL(getResourceUrl(url)).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function PreviewImage({
  src,
  onFailed,
}: {
  src: string;
  onFailed: () => void;
}) {
  return (
    <Image
      className="z-10 object-cover object-center transition-transform duration-300 group-hover:scale-[1.02]"
      src={src}
      alt=""
      fill
      sizes="(min-width: 1280px) 33vw, (min-width: 640px) 50vw, 100vw"
      unoptimized
      loading="lazy"
      decoding="async"
      onError={onFailed}
      onLoad={(event) => {
        if (event.currentTarget.naturalWidth === 0) {
          onFailed();
        }
      }}
    />
  );
}

function BrandedPreviewPlaceholder({ resource }: { resource: Resource }) {
  const host = getResourceHost(resource.url);
  const [failedLogoUrl, setFailedLogoUrl] = useState<string | null>(null);
  const activeLogoUrl =
    resource.logoUrl && failedLogoUrl !== resource.logoUrl
      ? resource.logoUrl
      : undefined;

  return (
    <div
      className="relative flex h-full w-full flex-col items-center justify-center gap-2 border-b border-[var(--border)] bg-[var(--surface-elevated)] px-4 text-center"
      style={{
        backgroundImage:
          "radial-gradient(ellipse 75% 85% at 50% 0%, color-mix(in srgb, var(--primary) 12%, transparent), transparent 76%)",
      }}
    >
      <span className="inline-flex h-12 w-12 items-center justify-center overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2 text-[var(--primary)]">
        {activeLogoUrl ? (
          <Image
            key={activeLogoUrl}
            className="h-7 w-7 object-contain"
            src={activeLogoUrl}
            alt=""
            width={28}
            height={28}
            unoptimized
            loading="lazy"
            decoding="async"
            onError={() => setFailedLogoUrl(activeLogoUrl)}
            onLoad={(event) => {
              if (event.currentTarget.naturalWidth === 0) {
                setFailedLogoUrl(activeLogoUrl);
              }
            }}
          />
        ) : resource.letter ? (
          <span className="text-base font-bold tracking-tight">
            {resource.letter}
          </span>
        ) : (
          <Layers size={18} aria-hidden="true" />
        )}
      </span>
      <span className="max-w-full truncate text-[11px] font-medium text-[var(--foreground-muted)]">
        {host}
      </span>
    </div>
  );
}

function ResourcePreview({ resource }: { resource: Resource }) {
  const [failedPreviewUrl, setFailedPreviewUrl] = useState<string | null>(null);
  const activePreviewUrl =
    resource.previewUrl && failedPreviewUrl !== resource.previewUrl
      ? resource.previewUrl
      : undefined;

  return (
    <a
      className="relative block h-[156px] w-full shrink-0 overflow-hidden bg-[var(--surface-elevated)] text-[var(--foreground)] no-underline"
      href={getResourceUrl(resource.url)}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Visit ${resource.name} website`}
    >
      {activePreviewUrl ? (
        <PreviewImage
          key={activePreviewUrl}
          src={activePreviewUrl}
          onFailed={() => setFailedPreviewUrl(activePreviewUrl)}
        />
      ) : (
        <BrandedPreviewPlaceholder resource={resource} />
      )}
      <span className="absolute right-3 top-3 z-20 grid h-7 w-7 place-items-center rounded-lg bg-black/35 text-white backdrop-blur-sm transition-colors duration-150 group-hover:bg-[var(--primary)]">
        <ArrowUpRight size={14} aria-hidden="true" />
      </span>
    </a>
  );
}

export function ResourceCard({ resource }: Props) {
  const host = getResourceHost(resource.url);

  return (
    <article className="group flex h-full min-h-[404px] flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] transition-colors duration-150 hover:border-[var(--border-hover)]">
      <ResourcePreview resource={resource} />
      <div className="flex flex-1 flex-col p-5 sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <span className="rounded-md bg-[var(--blue-soft)] px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--primary)]">
            {resource.category}
          </span>
          <div className="flex items-center gap-1.5">
            <AddToCollectionMenu resourceId={resource.id} resourceName={resource.name} />
          </div>
        </div>
        <div className="mt-4 min-w-0">
          <h3 className="truncate text-[17px] font-semibold leading-snug tracking-[-0.02em] text-[var(--foreground)]">
            {resource.name}
          </h3>
          <span className="mt-1 block text-[11px] font-medium uppercase tracking-wider text-[var(--foreground-muted)]">
            {resource.type}
          </span>
        </div>
        <p className="mt-3 line-clamp-3 text-[13.5px] leading-[1.6] text-[var(--foreground-secondary)]">
          {resource.description}
        </p>
        {resource.tags.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-1.5" aria-label="Resource tags">
            {resource.tags.slice(0, 2).map((tag) => (
              <span
                className="rounded-md border border-[var(--border)]/60 bg-[var(--surface-elevated)] px-2 py-0.5 text-[11px] font-medium text-[var(--foreground-secondary)]"
                key={tag}
              >
                {tag}
              </span>
            ))}
            {resource.tags.length > 2 && (
              <span className="rounded-md border border-[var(--border)]/60 bg-[var(--surface-elevated)] px-2 py-0.5 text-[11px] font-medium text-[var(--foreground-muted)]">
                +{resource.tags.length - 2}
              </span>
            )}
          </div>
        )}
        <div className="mt-auto pt-5">
          <div className="flex items-center border-t border-[var(--border)] pt-4 text-xs">
            <a
              className="flex min-w-0 flex-1 items-center gap-1.5 font-medium text-[var(--foreground-secondary)] transition-colors duration-150 hover:text-[var(--primary)]"
              href={getResourceUrl(resource.url)}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Visit ${resource.name} website`}
            >
              <Eye size={13} className="shrink-0" aria-hidden="true" />
              <span className="shrink-0">Visit website</span>
              <span className="ml-auto truncate pl-2 text-[11px] font-normal text-[var(--foreground-muted)]">
                {host}
              </span>
            </a>
          </div>
        </div>
      </div>
    </article>
  );
}
