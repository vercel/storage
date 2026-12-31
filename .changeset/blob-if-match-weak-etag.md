---
'@vercel/blob': patch
---

Accept a weak ETag (`W/"..."`) in `ifMatch`. `get()` can return a weak ETag, and conditional writes with a weak ETag failed with `BlobPreconditionFailedError`.
