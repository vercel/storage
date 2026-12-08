---
'@vercel/global-config': minor
---

On Lambda, read the Global Config embedded in the function files (`___vc/global-config/<id>.json`) first, falling back to the Lambda Layer copy in `/opt/edge-config`. During a build, read the snapshot Vercel CLI provides in `VERCEL_SNAPSHOTS_DIR` (`global-config/<id>.json`) instead of fetching, when it exists.
