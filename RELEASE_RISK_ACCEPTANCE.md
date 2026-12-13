# Preview Release Risk Acceptance

## Accepted Preview-only exception

The backend lockfile resolves `tar@7.5.24` beneath
`@mapbox/node-pre-gyp@2.0.3`. On 2026-12-13, `npm audit` reported zero
critical, one high, 36 moderate, and zero low findings. The high finding is
for `tar`, whose audit range is `<=8.0.1`; the patched release is `8.0.2`.
The audit aggregates 22 tar advisories for the installed version.

The dependency is confined to Prisma/Composer build tooling:

- Root development dependency `prisma@8.0.0-rc.35` -> `@prisma/compute-sdk@0.43.0`
  -> `@vercel/nft@1.11.12` -> `@mapbox/node-pre-gyp@2.0.3` -> `tar@7.5.24`.
- Root development dependency `@prisma/composer-prisma-cloud@0.40.0`
  -> `@alchemy.run/prisma@2.0.0-beta.87` -> `@vercel/nft@1.11.12`
  -> `@mapbox/node-pre-gyp@2.0.3` -> `tar@7.5.24`.

`tar` and `@mapbox/node-pre-gyp` are absent from the assembled Composer runtime
artifact. This exception therefore does not accept a vulnerability in the
application's packaged request-serving dependencies.

## Why tar 8 is not forced

`@mapbox/node-pre-gyp@2.0.3` declares `tar: ^7.4.0`; its available current
release line does not declare support for tar 8. The tar 8 API returns Promises
where node-pre-gyp's install path expects a pipeable extraction stream and its
package path expects a callback from `tar.create`. Forcing `tar@8.0.2` would
cross the declared range and is not considered a safe compatibility fix.

## Scope and reassessment

This risk acceptance is limited to the Prisma Compute **Preview** release. It
does not authorize Production deployment or cutover. Reassess before any
Production deployment, or sooner if upstream `@mapbox/node-pre-gyp` or its
consumers add a compatible patched tar dependency.
