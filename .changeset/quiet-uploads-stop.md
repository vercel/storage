---
"@vercel/blob": patch
---

Do not send already aborted requests or retry requests cancelled with a timeout or custom abort reason. Report cancellation using `BlobRequestAbortedError`.
