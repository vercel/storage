---
'@vercel/global-config': minor
---

Fall back to the Global Config embedded in the function files (`___vc/global-config/<id>.json`) when the Lambda Layer copy in `/opt/edge-config` is missing. During a build, read the snapshot Vercel CLI provides in `VERCEL_SNAPSHOTS_DIR` (`global-config/<id>.json`) instead of fetching, when it exists.
