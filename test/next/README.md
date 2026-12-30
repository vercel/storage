Instructions:

- `cd test/next`
- `vc link` => link to `Curated Tests` => `vercel-storage-next-integration-test-suite`
- `vc env pull`
- `pnpm dev`

To develop one specific module and have it rebuild on change:

```sh
pnpm --filter @vercel/blob dev
```

The root page provides links to test suites. You can visit these test suites to quickly debug packages as you're developing them -- refreshing the page will fire off requests in every environment we test for and make sure they come back successfully.

This also deploys to a preview branch for every PR, so you can test your code in production!

## Running integration tests

```sh
VERCEL_BLOB_API_URL=https://vercel.com/api/blob pnpm integration-test -- '@vercel/blob'
```

## Protect File Upload

The File upload can be protected by the `BLOB_UPLOAD_SECRET` environment variable and accessed through the `clientUpload` cookie. In order to set it, define a `BLOB_UPLOAD_SECRET` within the `.env` file and call `document.cookie="clientUpload=[process.env.BLOB_UPLOAD_SECRET]; Path=/;"` inside the browser console.

Note that the `BLOB_UPLOAD_SECRET` environment variable is set on the `vercel-storage-next-integration-test-suite` Vercel project, and the related playwright tests includes the `clientUpload` cookie while requesting the file upload test pages.
