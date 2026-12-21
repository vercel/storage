---
'@vercel/blob': patch
---

Remove `undici`, `async-retry`, `throttleit`, `is-buffer`, and `is-node-process` runtime dependencies in favor of native Web/Node 22 APIs and small internal helpers, keeping `@vercel/oidc` as the sole production dependency.
