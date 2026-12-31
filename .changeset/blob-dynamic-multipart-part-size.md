---
'@vercel/blob': patch
---

Dynamically scale multipart upload part sizes based on known body length so files larger than ~80 GiB stay within the 10,000-part limit up to the 5 GiB per-part ceiling, while scaling the in-memory read buffer safely to prevent stalls and excessive memory usage.
