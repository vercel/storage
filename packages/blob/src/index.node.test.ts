import {
  type Interceptable,
  MockAgent,
  setGlobalDispatcher,
} from '../jest/mock-fetch';
import {
  BlobOidcEnvironmentNotAllowedError,
  BlobPreconditionFailedError,
  BlobRequestAbortedError,
  BlobServiceNotAvailable,
} from './api';
import {
  completeMultipartUpload,
  copy,
  createMultipartUpload,
  del,
  get,
  head,
  list,
  put,
  rename,
  setTtl,
  uploadPart,
} from './index';

const BLOB_API_URL_AGENT = 'https://vercel.com';
const BLOB_STORE_BASE_URL = 'https://storeId.public.blob.vercel-storage.com';

const mockedFileMeta = {
  url: `${BLOB_STORE_BASE_URL}/foo-id.txt`,
  downloadUrl: `${BLOB_STORE_BASE_URL}/foo-id.txt?download=1`,
  size: 12345,
  uploadedAt: '2023-05-04T15:12:07.818Z',
  pathname: 'foo.txt',
  contentType: 'text/plain',
  contentDisposition: 'attachment; filename="foo.txt"',
  etag: '"abc123"',
};

describe('blob client', () => {
  let mockClient: Interceptable;

  beforeEach(() => {
    delete process.env.BLOB_STORE_ID;
    delete process.env.VERCEL_OIDC_TOKEN;
    delete process.env.VERCEL_BLOB_API_URL;
    process.env.BLOB_READ_WRITE_TOKEN =
      'vercel_blob_rw_12345fakeStoreId_30FakeRandomCharacters12345678';
    const mockAgent = new MockAgent();
    mockAgent.disableNetConnect();
    setGlobalDispatcher(mockAgent);
    mockClient = mockAgent.get(BLOB_API_URL_AGENT);
    jest.resetAllMocks();

    process.env.VERCEL_BLOB_RETRIES = '0';
  });

  describe('head', () => {
    it('returns expiresAt as a Date when the blob has a TTL', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'GET',
        })
        .reply(200, () => ({
          ...mockedFileMeta,
          expiresAt: '2030-01-02T00:00:00.000Z',
        }));

      const result = await head(`${BLOB_STORE_BASE_URL}/foo-id.txt`);
      expect(result.expiresAt).toEqual(new Date('2030-01-02T00:00:00.000Z'));
    });

    it('should return Blob metadata when calling `head()`', async () => {
      let path: string | null = null;
      let headers: Record<string, string> = {};
      mockClient
        .intercept({
          path: () => true,
          method: 'GET',
        })
        .reply(200, (req) => {
          path = req.path;
          headers = req.headers as Record<string, string>;
          return mockedFileMeta;
        });

      await expect(
        head(`${BLOB_STORE_BASE_URL}/foo-id.txt`),
      ).resolves.toMatchInlineSnapshot(`
              {
                "cacheControl": undefined,
                "contentDisposition": "attachment; filename="foo.txt"",
                "contentType": "text/plain",
                "downloadUrl": "https://storeId.public.blob.vercel-storage.com/foo-id.txt?download=1",
                "etag": ""abc123"",
                "pathname": "foo.txt",
                "size": 12345,
                "uploadedAt": 2023-05-04T15:12:07.818Z,
                "url": "https://storeId.public.blob.vercel-storage.com/foo-id.txt",
              }
          `);
      expect(path).toEqual(
        '/api/blob?url=https%3A%2F%2FstoreId.public.blob.vercel-storage.com%2Ffoo-id.txt',
      );
      expect(headers.authorization).toEqual(
        'Bearer vercel_blob_rw_12345fakeStoreId_30FakeRandomCharacters12345678',
      );
    });

    it('should use oidcToken and storeId options when calling `head()`', async () => {
      let headers: Record<string, string> = {};
      mockClient
        .intercept({
          path: () => true,
          method: 'GET',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return mockedFileMeta;
        });

      process.env.BLOB_READ_WRITE_TOKEN = '';
      delete process.env.BLOB_STORE_ID;
      delete process.env.VERCEL_OIDC_TOKEN;

      await expect(
        head(`${BLOB_STORE_BASE_URL}/foo-id.txt`, {
          storeId: 'store_customStore',
          oidcToken: 'oidc-from-option',
        }),
      ).resolves.toMatchObject({
        url: `${BLOB_STORE_BASE_URL}/foo-id.txt`,
      });

      expect(headers.authorization).toEqual('Bearer oidc-from-option');
      expect(headers['x-vercel-blob-store-id']).toEqual('customStore');
    });

    it('should return null when calling `head()` with an url that does not exist', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'GET',
        })
        .reply(404, { error: { code: 'not_found', message: 'Not found' } });

      await expect(head(`${BLOB_STORE_BASE_URL}/foo-id.txt`)).rejects.toThrow(
        new Error('Vercel Blob: The requested blob does not exist'),
      );
    });

    it('should throw when calling `head()` with an invalid token', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'GET',
        })
        .reply(403, { error: { code: 'forbidden' } });

      await expect(head(`${BLOB_STORE_BASE_URL}/foo-id.txt`)).rejects.toThrow(
        new Error(
          'Vercel Blob: Access denied, please provide a valid token for this resource.',
        ),
      );
    });

    it('should throw a generic error when the worker returns a 500 status code', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'GET',
        })
        .reply(500, 'Invalid token');

      await expect(head(`${BLOB_STORE_BASE_URL}/foo-id.txt`)).rejects.toThrow(
        new Error(
          'Vercel Blob: Unknown error, please visit https://vercel.com/help.',
        ),
      );
    });

    it('should throw when the token is not set', async () => {
      process.env.BLOB_READ_WRITE_TOKEN = '';
      delete process.env.BLOB_STORE_ID;
      delete process.env.VERCEL_OIDC_TOKEN;

      await expect(head(`${BLOB_STORE_BASE_URL}/foo-id.txt`)).rejects.toThrow(
        new Error(
          'Vercel Blob: No blob credentials found. Pass a `token` option, set `BLOB_READ_WRITE_TOKEN`, or use `oidcToken` (or `VERCEL_OIDC_TOKEN`) with `storeId` or `BLOB_STORE_ID`.',
        ),
      );
    });

    it('should throw when store is suspended', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'GET',
        })
        .reply(403, { error: { code: 'store_suspended' } });

      await expect(head(`${BLOB_STORE_BASE_URL}/foo-id.txt`)).rejects.toThrow(
        new Error('Vercel Blob: This store has been suspended.'),
      );
    });

    it('should throw when store does NOT exist', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'GET',
        })
        .reply(403, { error: { code: 'store_not_found' } });

      await expect(head(`${BLOB_STORE_BASE_URL}/foo-id.txt`)).rejects.toThrow(
        new Error('Vercel Blob: This store does not exist.'),
      );
    });

    it('should throw when service unavailable', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'GET',
        })
        .reply(502, { error: { code: 'service_unavailable' } });

      await expect(head(`${BLOB_STORE_BASE_URL}/foo-id.txt`)).rejects.toThrow(
        new BlobServiceNotAvailable(),
      );
    });
  });

  describe('del', () => {
    it('should return null when calling `del()` with a single file path', async () => {
      let path: string | null = null;
      let headers: Record<string, string> = {};
      let body = '';
      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, (req) => {
          path = req.path;
          headers = req.headers as Record<string, string>;
          body = req.body as string;
          return [mockedFileMeta.url];
        });

      await expect(
        del(`${BLOB_STORE_BASE_URL}/foo-id.txt`),
      ).resolves.toBeUndefined();

      expect(path).toEqual('/api/blob/delete');
      expect(headers.authorization).toEqual(
        'Bearer vercel_blob_rw_12345fakeStoreId_30FakeRandomCharacters12345678',
      );
      expect(body).toMatchInlineSnapshot(
        `"{"urls":["https://storeId.public.blob.vercel-storage.com/foo-id.txt"]}"`,
      );
    });

    it('should return null Blob metadata when calling `del()` with multiple file paths', async () => {
      let path: string | null = null;
      let headers: Record<string, string> = {};
      let body = '';
      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, (req) => {
          path = req.path;
          headers = req.headers as Record<string, string>;
          body = req.body as string;
          return [mockedFileMeta.url, mockedFileMeta.url];
        });

      await expect(
        del([
          `${BLOB_STORE_BASE_URL}/foo-id1.txt`,
          `${BLOB_STORE_BASE_URL}/foo-id2.txt`,
        ]),
      ).resolves.toBeUndefined();
      expect(path).toEqual('/api/blob/delete');
      expect(headers.authorization).toEqual(
        'Bearer vercel_blob_rw_12345fakeStoreId_30FakeRandomCharacters12345678',
      );
      expect(body).toMatchInlineSnapshot(
        `"{"urls":["https://storeId.public.blob.vercel-storage.com/foo-id1.txt","https://storeId.public.blob.vercel-storage.com/foo-id2.txt"]}"`,
      );
    });

    it('should throw when calling `del()` with an invalid token', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(403, { error: { code: 'forbidden' } });

      await expect(del(`${BLOB_STORE_BASE_URL}/foo-id.txt`)).rejects.toThrow(
        new Error(
          'Vercel Blob: Access denied, please provide a valid token for this resource.',
        ),
      );
    });

    it('should throw a generic error when the worker returns a 500 status code', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(500, 'Invalid token');

      await expect(del(`${BLOB_STORE_BASE_URL}/foo-id.txt`)).rejects.toThrow(
        new Error(
          'Vercel Blob: Unknown error, please visit https://vercel.com/help.',
        ),
      );
    });

    it('should send x-if-match header when ifMatch option is provided', async () => {
      let headers: Record<string, string> = {};
      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return null;
        });

      await del(`${BLOB_STORE_BASE_URL}/foo-id.txt`, {
        ifMatch: '"abc123"',
      });

      expect(headers['x-if-match']).toEqual('"abc123"');
    });

    it('should remove W/ prefix from weak ETag in ifMatch', async () => {
      let headers: Record<string, string> = {};
      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return null;
        });

      await del(`${BLOB_STORE_BASE_URL}/foo-id.txt`, {
        ifMatch: 'W/"abc123"',
      });

      expect(headers['x-if-match']).toEqual('"abc123"');
    });

    it('should throw BlobPreconditionFailedError on 412 response', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(412, { error: { code: 'precondition_failed' } });

      await expect(
        del(`${BLOB_STORE_BASE_URL}/foo-id.txt`, {
          ifMatch: '"old-etag"',
        }),
      ).rejects.toThrow(BlobPreconditionFailedError);
    });

    it('should throw when ifMatch is used with multiple URLs', async () => {
      await expect(
        del(
          [
            `${BLOB_STORE_BASE_URL}/foo-id1.txt`,
            `${BLOB_STORE_BASE_URL}/foo-id2.txt`,
          ],
          { ifMatch: '"abc123"' },
        ),
      ).rejects.toThrow(
        'Vercel Blob: ifMatch can only be used when deleting a single URL.',
      );
    });
  });

  describe('list', () => {
    const mockedFileMetaList = {
      url: mockedFileMeta.url,
      downloadUrl: mockedFileMeta.downloadUrl,
      pathname: mockedFileMeta.pathname,
      size: mockedFileMeta.size,
      uploadedAt: mockedFileMeta.uploadedAt,
      etag: mockedFileMeta.etag,
    };

    it('should return a list of Blob metadata when calling `list()`', async () => {
      let path: string | null = null;
      let headers: Record<string, string> = {};
      mockClient
        .intercept({
          path: () => true,
          method: 'GET',
        })
        .reply(200, (req) => {
          path = req.path;
          headers = req.headers as Record<string, string>;
          return {
            blobs: [mockedFileMetaList, mockedFileMetaList],
            cursor: 'cursor-123',
            hasMore: true,
          };
        });

      await expect(
        list({ cursor: 'cursor-abc', limit: 10, prefix: 'test-prefix' }),
      ).resolves.toMatchInlineSnapshot(`
        {
          "blobs": [
            {
              "downloadUrl": "https://storeId.public.blob.vercel-storage.com/foo-id.txt?download=1",
              "etag": ""abc123"",
              "pathname": "foo.txt",
              "size": 12345,
              "uploadedAt": 2023-05-04T15:12:07.818Z,
              "url": "https://storeId.public.blob.vercel-storage.com/foo-id.txt",
            },
            {
              "downloadUrl": "https://storeId.public.blob.vercel-storage.com/foo-id.txt?download=1",
              "etag": ""abc123"",
              "pathname": "foo.txt",
              "size": 12345,
              "uploadedAt": 2023-05-04T15:12:07.818Z,
              "url": "https://storeId.public.blob.vercel-storage.com/foo-id.txt",
            },
          ],
          "cursor": "cursor-123",
          "hasMore": true,
        }
      `);
      expect(path).toBe(
        '/api/blob?limit=10&prefix=test-prefix&cursor=cursor-abc',
      );
      expect(headers.authorization).toEqual(
        'Bearer vercel_blob_rw_12345fakeStoreId_30FakeRandomCharacters12345678',
      );
    });

    it('should throw when calling `list()` with an invalid token', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'GET',
        })
        .reply(403, { error: { code: 'forbidden' } });

      await expect(list()).rejects.toThrow(
        new Error(
          'Vercel Blob: Access denied, please provide a valid token for this resource.',
        ),
      );
    });

    it('should throw a specific error when OIDC environment is not enabled for the project', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'GET',
        })
        .reply(403, {
          error: {
            code: 'forbidden',
            message:
              'OIDC is enabled for this project, but not for the "production" environment.',
          },
        });

      await expect(list()).rejects.toThrow(
        new BlobOidcEnvironmentNotAllowedError(
          'OIDC is enabled for this project, but not for the "production" environment.',
        ),
      );
    });

    it('should throw a generic error when the worker returns a 500 status code', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'GET',
        })
        .reply(500, 'Invalid token');
      await expect(list()).rejects.toThrow(
        new Error(
          'Vercel Blob: Unknown error, please visit https://vercel.com/help.',
        ),
      );
    });

    it('list should pass the mode param and return folders array', async () => {
      let path: string | null = null;

      mockClient
        .intercept({
          path: () => true,
          method: 'GET',
        })
        .reply(200, (req) => {
          path = req.path;
          return {
            blobs: [mockedFileMetaList],
            folders: ['foo', 'bar'],
            hasMore: false,
          };
        });

      await expect(list({ mode: 'folded' })).resolves.toMatchInlineSnapshot(`
        {
          "blobs": [
            {
              "downloadUrl": "https://storeId.public.blob.vercel-storage.com/foo-id.txt?download=1",
              "etag": ""abc123"",
              "pathname": "foo.txt",
              "size": 12345,
              "uploadedAt": 2023-05-04T15:12:07.818Z,
              "url": "https://storeId.public.blob.vercel-storage.com/foo-id.txt",
            },
          ],
          "cursor": undefined,
          "folders": [
            "foo",
            "bar",
          ],
          "hasMore": false,
        }
      `);

      expect(path).toBe('/api/blob?mode=folded');
    });
  });

  describe('put', () => {
    const mockedFileMetaPut = {
      url: mockedFileMeta.url,
      downloadUrl: mockedFileMeta.downloadUrl,
      pathname: mockedFileMeta.pathname,
      contentType: mockedFileMeta.contentType,
      contentDisposition: mockedFileMeta.contentDisposition,
      etag: mockedFileMeta.etag,
    };

    it('has an onUploadProgress option', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'PUT',
        })
        .reply(200, () => {
          return mockedFileMetaPut;
        });

      const onUploadProgress = jest.fn();

      await expect(
        put('progress.txt', 'Test Body', {
          access: 'public',
          onUploadProgress,
        }),
      ).resolves.toMatchInlineSnapshot(`
        {
          "contentDisposition": "attachment; filename="foo.txt"",
          "contentType": "text/plain",
          "downloadUrl": "https://storeId.public.blob.vercel-storage.com/foo-id.txt?download=1",
          "etag": ""abc123"",
          "pathname": "foo.txt",
          "url": "https://storeId.public.blob.vercel-storage.com/foo-id.txt",
        }
      `);
      expect(onUploadProgress).toHaveBeenCalledTimes(1);
    });

    it('should upload a file with a custom token', async () => {
      let path: string | null = null;
      let headers: Record<string, string> = {};
      let body = '';
      mockClient
        .intercept({
          path: () => true,
          method: 'PUT',
        })
        .reply(200, (req) => {
          path = req.path;
          headers = req.headers as Record<string, string>;
          body = req.body as string;
          return mockedFileMetaPut;
        });

      await expect(
        put('foo.txt', 'Test Body', {
          access: 'public',
          token: 'NEW_TOKEN',
        }),
      ).resolves.toMatchInlineSnapshot(`
        {
          "contentDisposition": "attachment; filename="foo.txt"",
          "contentType": "text/plain",
          "downloadUrl": "https://storeId.public.blob.vercel-storage.com/foo-id.txt?download=1",
          "etag": ""abc123"",
          "pathname": "foo.txt",
          "url": "https://storeId.public.blob.vercel-storage.com/foo-id.txt",
        }
      `);
      expect(path).toBe('/api/blob/?pathname=foo.txt');
      expect(headers.authorization).toEqual('Bearer NEW_TOKEN');
      expect(body).toMatchInlineSnapshot(`"Test Body"`);
    });

    it('should upload a file with a custom content-type', async () => {
      let headers: Record<string, string> = {};

      mockClient
        .intercept({
          path: () => true,
          method: 'PUT',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return mockedFileMetaPut;
        });

      await put('foo.txt', 'Test Body', {
        access: 'public',
        contentType: 'text/plain',
      });
      expect(headers['x-content-type']).toEqual('text/plain');
    });

    it('should throw when calling `put()` with an invalid token', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'PUT',
        })
        .reply(403, { error: { code: 'forbidden' } });

      await expect(
        put('foo.txt', 'Test Body', {
          access: 'public',
          contentType: 'text/plain',
        }),
      ).rejects.toThrow(
        new Error(
          'Vercel Blob: Access denied, please provide a valid token for this resource.',
        ),
      );
    });

    it('should throw a generic error when the worker returns a 500 status code', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'PUT',
        })
        .reply(500, 'Generic Error');
      await expect(
        put('foo.txt', 'Test Body', {
          access: 'public',
          contentType: 'text/plain',
        }),
      ).rejects.toThrow(
        new Error(
          'Vercel Blob: Unknown error, please visit https://vercel.com/help.',
        ),
      );
    });

    it('should fail when the filepath is missing', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'PUT',
        })
        .reply(200, mockedFileMetaPut);

      await expect(
        put('', 'Test Body', {
          access: 'public',
        }),
      ).rejects.toThrow(new Error('Vercel Blob: pathname is required'));
    });

    it('should fail when the body is missing', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'PUT',
        })
        .reply(200, mockedFileMetaPut);

      await expect(
        put('path.txt', '', {
          access: 'public',
        }),
      ).rejects.toThrow(new Error('Vercel Blob: body is required'));
    });

    it('should throw when using an invalid access value', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'PUT',
        })
        .reply(200, mockedFileMetaPut);

      await expect(
        put('foo.txt', 'Test Body', {
          // @ts-expect-error: testing that an invalid value throws
          access: 'invalid',
        }),
      ).rejects.toThrow(
        new Error(
          'Vercel Blob: access must be "private" or "public", see https://vercel.com/docs/vercel-blob',
        ),
      );
    });

    it('should upload a file with private access', async () => {
      let path: string | null = null;
      let headers: Record<string, string> = {};
      let body = '';
      mockClient
        .intercept({
          path: () => true,
          method: 'PUT',
        })
        .reply(200, (req) => {
          path = req.path;
          headers = req.headers as Record<string, string>;
          body = req.body as string;
          return mockedFileMetaPut;
        });

      await expect(
        put('foo.txt', 'Test Body', {
          access: 'private',
        }),
      ).resolves.toMatchInlineSnapshot(`
        {
          "contentDisposition": "attachment; filename="foo.txt"",
          "contentType": "text/plain",
          "downloadUrl": "https://storeId.public.blob.vercel-storage.com/foo-id.txt?download=1",
          "etag": ""abc123"",
          "pathname": "foo.txt",
          "url": "https://storeId.public.blob.vercel-storage.com/foo-id.txt",
        }
      `);
      expect(path).toBe('/api/blob/?pathname=foo.txt');
      expect(headers.authorization).toEqual(
        'Bearer vercel_blob_rw_12345fakeStoreId_30FakeRandomCharacters12345678',
      );
      expect(headers['x-vercel-blob-access']).toEqual('private');
      expect(body).toMatchInlineSnapshot(`"Test Body"`);
    });

    it('sets the x-vercel-blob-access header for public access', async () => {
      let headers: Record<string, string> = {};

      mockClient
        .intercept({
          path: () => true,
          method: 'PUT',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return mockedFileMetaPut;
        });

      await put('foo.txt', 'Test Body', {
        access: 'public',
      });
      expect(headers['x-vercel-blob-access']).toEqual('public');
    });

    it('sets the correct header when using the addRandomSuffix option', async () => {
      let headers: Record<string, string> = {};

      mockClient
        .intercept({
          path: () => true,
          method: 'PUT',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return mockedFileMetaPut;
        });

      await put('foo.txt', 'Test Body', {
        access: 'public',
        addRandomSuffix: false,
      });
      expect(headers['x-add-random-suffix']).toEqual('0');
    });

    it('sets the correct header when using the cacheControlMaxAge option', async () => {
      let headers: Record<string, string> = {};

      mockClient
        .intercept({
          path: () => true,
          method: 'PUT',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return mockedFileMetaPut;
        });

      await put('foo.txt', 'Test Body', {
        access: 'public',
        cacheControlMaxAge: 60,
      });
      expect(headers['x-cache-control-max-age']).toEqual('60');
    });

    it('sets the correct header when using the ttlDays option', async () => {
      let headers: Record<string, string> = {};

      mockClient
        .intercept({
          path: () => true,
          method: 'PUT',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return mockedFileMetaPut;
        });

      await put('foo.txt', 'Test Body', {
        access: 'public',
        ttlDays: 7,
      });
      expect(headers['x-ttl-days']).toEqual('7');
    });

    it('returns expiresAt as a Date when the API sends one', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'PUT',
        })
        .reply(200, {
          ...mockedFileMetaPut,
          expiresAt: '2026-01-09T00:00:00.000Z',
        });

      const result = await put('foo.txt', 'Test Body', {
        access: 'public',
        ttlDays: 7,
      });
      expect(result.expiresAt).toEqual(new Date('2026-01-09T00:00:00.000Z'));
    });

    it('omits expiresAt when the API sends none', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'PUT',
        })
        .reply(200, mockedFileMetaPut);

      const result = await put('foo.txt', 'Test Body', { access: 'public' });
      expect(result).not.toHaveProperty('expiresAt');
    });

    it('throws when filepath is too long', async () => {
      await expect(
        put('a'.repeat(951), 'Test Body', {
          access: 'public',
        }),
      ).rejects.toThrow(
        new Error('Vercel Blob: pathname is too long, maximum length is 950'),
      );
    });

    it('throws when pathname contains //', async () => {
      await expect(
        put('foo//bar.txt', 'Test Body', {
          access: 'public',
        }),
      ).rejects.toThrow(
        new Error(
          'Vercel Blob: pathname cannot contain "//", please encode it if needed',
        ),
      );
    });

    it('throws when body exceeds maximumSizeInBytes in a multipart put', async () => {
      const largeBody = new Blob([new Uint8Array(1024)]); // 1 KB
      await expect(
        put('foo.txt', largeBody, {
          access: 'public',
          multipart: true,
          maximumSizeInBytes: 512, // 512 bytes limit
        }),
      ).rejects.toThrow(
        new Error(
          'Vercel Blob: Body size of 1024 bytes exceeds the maximum allowed size of 512 bytes',
        ),
      );
    });

    it('does not throw client-side size error for stream body with maximumSizeInBytes in a multipart put', async () => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('hello'));
          controller.close();
        },
      });

      // Should not throw the client-side size error — streams have unknown
      // length, so maximumSizeInBytes enforcement is deferred to the server.
      try {
        await put('foo.txt', stream, {
          access: 'public',
          multipart: true,
          maximumSizeInBytes: 1,
        });
      } catch (error) {
        expect((error as Error).message).not.toMatch(
          /Body size of .* bytes exceeds the maximum allowed size/,
        );
      }
    });

    it('resolves (does not hang) when multipart body is an empty ReadableStream', async () => {
      const emptyStream = new ReadableStream({
        start(controller) {
          controller.close();
        },
      });

      // createMultipartUpload
      mockClient
        .intercept({ path: () => true, method: 'POST' })
        .reply(200, { uploadId: 'upload-123', key: 'foo.txt' });

      // completeMultipartUpload (called with 0 parts for an empty stream)
      mockClient.intercept({ path: () => true, method: 'POST' }).reply(200, {
        url: `${BLOB_STORE_BASE_URL}/foo.txt`,
        downloadUrl: `${BLOB_STORE_BASE_URL}/foo.txt?download=1`,
        pathname: 'foo.txt',
        contentType: 'text/plain',
        contentDisposition: 'attachment; filename="foo.txt"',
        etag: '"empty"',
      });

      await expect(
        put('foo.txt', emptyStream, { access: 'public', multipart: true }),
      ).resolves.toMatchObject({ pathname: 'foo.txt' });
    });

    const table: [string, (signal: AbortSignal) => Promise<unknown>][] = [
      [
        'put',
        (abortSignal) =>
          put('file.txt', 'Hello World!', { access: 'public', abortSignal }),
      ],
      [
        'multipart put',
        (abortSignal) =>
          put('file.txt', 'Big file', {
            access: 'public',
            abortSignal,
            multipart: true,
          }),
      ],
      [
        'create multipart upload',
        (abortSignal) =>
          createMultipartUpload('big-file.txt', {
            access: 'public',
            abortSignal,
          }),
      ],
      [
        'upload part',
        (abortSignal) =>
          uploadPart('big-file.txt', 'Big file', {
            access: 'public',
            key: 'big-file.txt',
            uploadId: '1',
            partNumber: 1,
            abortSignal,
          }),
      ],
      [
        'complete multipart upload',
        (abortSignal) =>
          completeMultipartUpload('big-file.txt', [], {
            access: 'public',
            key: 'big-file.txt',
            uploadId: '1',
            abortSignal,
          }),
      ],
      [
        'del',
        (abortSignal) =>
          del('https://mystore.public.blob.vercel-storage.com/file.txt', {
            abortSignal,
          }),
      ],
      ['list', (abortSignal) => list({ abortSignal })],
      [
        'copy',
        (abortSignal) =>
          copy('from.txt', 'destination.txt', {
            access: 'public',
            abortSignal,
          }),
      ],
      [
        'head',
        (abortSignal) =>
          head('https://mystore.public.blob.vercel-storage.com/file.txt', {
            abortSignal,
          }),
      ],
    ];

    it.each(
      table,
    )('cancels requests with an abort controller: %s', async (_, operation) => {
      await expect(async () => {
        const controller = new AbortController();
        const promise = operation(controller.signal);

        controller.abort();

        await promise;
      }).rejects.toThrow(BlobRequestAbortedError);
    });

    it.each(
      table,
    )('keeps TimeoutError from a timed out signal: %s', async (_, operation) => {
      const controller = new AbortController();
      const promise = operation(controller.signal);

      controller.abort(new DOMException('timed out', 'TimeoutError'));

      await expect(promise).rejects.toMatchObject({ name: 'TimeoutError' });
    });
  });

  // Some folks are trying to upload plain objects which cannot work, example: https://github.com/vercel/storage/issues/637
  describe('rejects when body is incorrect', () => {
    type TestCase = [string, () => Promise<unknown>];

    const testCases: TestCase[] = [
      [
        'put()',
        () =>
          // @ts-expect-error: Runtime check for DX
          put('foo.txt', { file: 'value' }, { access: 'public' }),
      ],
      [
        'multipart put()',
        () =>
          put(
            'foo.txt',
            // @ts-expect-error: Runtime check for DX
            { file: 'value' },
            { access: 'public', multipart: true },
          ),
      ],
      [
        'uploadPart()',
        () =>
          uploadPart(
            'foo.txt',
            // @ts-expect-error: Runtime check for DX
            { file: 'value' },
            { access: 'public', key: 'foo.txt', uploadId: '1', partNumber: 1 },
          ),
      ],
    ];

    it.each(testCases)('on %s', async (_, operation) => {
      await expect(operation).rejects.toThrow(
        new Error(
          "Vercel Blob: Body must be a string, buffer or stream. You sent a plain JavaScript object, double check what you're trying to upload.",
        ),
      );
    });
  });

  describe('createMultipartUpload', () => {
    const mockedCreateResponse = {
      uploadId: 'upload-123',
      key: 'foo.txt',
    };

    it('should create a multipart upload with private access', async () => {
      let headers: Record<string, string> = {};

      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return mockedCreateResponse;
        });

      await expect(
        createMultipartUpload('foo.txt', {
          access: 'private',
        }),
      ).resolves.toMatchInlineSnapshot(`
        {
          "key": "foo.txt",
          "uploadId": "upload-123",
        }
      `);
      expect(headers['x-vercel-blob-access']).toEqual('private');
    });

    it('should create a multipart upload with public access', async () => {
      let headers: Record<string, string> = {};

      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return mockedCreateResponse;
        });

      await createMultipartUpload('foo.txt', {
        access: 'public',
      });
      expect(headers['x-vercel-blob-access']).toEqual('public');
    });

    it('should throw when using an invalid access value', async () => {
      await expect(
        createMultipartUpload('foo.txt', {
          // @ts-expect-error: testing that an invalid value throws
          access: 'invalid',
        }),
      ).rejects.toThrow(
        new Error(
          'Vercel Blob: access must be "private" or "public", see https://vercel.com/docs/vercel-blob',
        ),
      );
    });
  });

  describe('uploadPart', () => {
    const mockedUploadPartResponse = {
      etag: 'etag-123',
    };

    it('should upload a part with private access', async () => {
      let headers: Record<string, string> = {};

      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return mockedUploadPartResponse;
        });

      await expect(
        uploadPart('foo.txt', 'Test Body', {
          access: 'private',
          key: 'foo.txt',
          uploadId: 'upload-123',
          partNumber: 1,
        }),
      ).resolves.toMatchInlineSnapshot(`
        {
          "etag": "etag-123",
          "partNumber": 1,
        }
      `);
      expect(headers['x-vercel-blob-access']).toEqual('private');
    });

    it('should upload a part with public access', async () => {
      let headers: Record<string, string> = {};

      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return mockedUploadPartResponse;
        });

      await uploadPart('foo.txt', 'Test Body', {
        access: 'public',
        key: 'foo.txt',
        uploadId: 'upload-123',
        partNumber: 1,
      });
      expect(headers['x-vercel-blob-access']).toEqual('public');
    });

    it('should throw when using an invalid access value', async () => {
      await expect(
        uploadPart('foo.txt', 'Test Body', {
          // @ts-expect-error: testing that an invalid value throws
          access: 'invalid',
          key: 'foo.txt',
          uploadId: 'upload-123',
          partNumber: 1,
        }),
      ).rejects.toThrow(
        new Error(
          'Vercel Blob: access must be "private" or "public", see https://vercel.com/docs/vercel-blob',
        ),
      );
    });
  });

  describe('completeMultipartUpload', () => {
    const mockedCompleteResponse = {
      url: `${BLOB_STORE_BASE_URL}/foo.txt`,
      downloadUrl: `${BLOB_STORE_BASE_URL}/foo.txt?download=1`,
      pathname: 'foo.txt',
      contentType: 'text/plain',
      contentDisposition: 'attachment; filename="foo.txt"',
      etag: '"etag"',
    };

    it('returns expiresAt as a Date when the upload has a TTL', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, {
          ...mockedCompleteResponse,
          etag: '"etag"',
          expiresAt: '2026-01-09T00:00:00.000Z',
        });

      const result = await completeMultipartUpload(
        'foo.txt',
        [{ partNumber: 1, etag: 'etag-123' }],
        { access: 'private', key: 'foo.txt', uploadId: 'upload-123' },
      );
      expect(result.expiresAt).toEqual(new Date('2026-01-09T00:00:00.000Z'));
    });

    it('should complete a multipart upload with private access', async () => {
      let headers: Record<string, string> = {};

      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return mockedCompleteResponse;
        });

      await expect(
        completeMultipartUpload(
          'foo.txt',
          [{ partNumber: 1, etag: 'etag-123' }],
          {
            access: 'private',
            key: 'foo.txt',
            uploadId: 'upload-123',
          },
        ),
      ).resolves.toMatchInlineSnapshot(`
{
  "contentDisposition": "attachment; filename="foo.txt"",
  "contentType": "text/plain",
  "downloadUrl": "https://storeId.public.blob.vercel-storage.com/foo.txt?download=1",
  "etag": ""etag"",
  "pathname": "foo.txt",
  "url": "https://storeId.public.blob.vercel-storage.com/foo.txt",
}
`);
      expect(headers['x-vercel-blob-access']).toEqual('private');
    });

    it('should complete a multipart upload with public access', async () => {
      let headers: Record<string, string> = {};

      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return mockedCompleteResponse;
        });

      await completeMultipartUpload(
        'foo.txt',
        [{ partNumber: 1, etag: 'etag-123' }],
        {
          access: 'public',
          key: 'foo.txt',
          uploadId: 'upload-123',
        },
      );
      expect(headers['x-vercel-blob-access']).toEqual('public');
    });

    it('should throw when using an invalid access value', async () => {
      await expect(
        completeMultipartUpload(
          'foo.txt',
          [{ partNumber: 1, etag: 'etag-123' }],
          {
            // @ts-expect-error: testing that an invalid value throws
            access: 'invalid',
            key: 'foo.txt',
            uploadId: 'upload-123',
          },
        ),
      ).rejects.toThrow(
        new Error(
          'Vercel Blob: access must be "private" or "public", see https://vercel.com/docs/vercel-blob',
        ),
      );
    });
  });

  describe('copy', () => {
    it('throws when filepath is too long', async () => {
      await expect(
        copy('source', 'a'.repeat(951), {
          access: 'public',
        }),
      ).rejects.toThrow(
        new Error('Vercel Blob: pathname is too long, maximum length is 950'),
      );
    });

    it('should throw when using an invalid access value', async () => {
      await expect(
        copy('source', 'destination.txt', {
          // @ts-expect-error: testing that an invalid value throws
          access: 'invalid',
        }),
      ).rejects.toThrow(
        new Error(
          'Vercel Blob: access must be "private" or "public", see https://vercel.com/docs/vercel-blob',
        ),
      );
    });

    it('returns expiresAt as a Date when the copy has a TTL', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'PUT',
        })
        .reply(200, {
          url: `${BLOB_STORE_BASE_URL}/destination.txt`,
          downloadUrl: `${BLOB_STORE_BASE_URL}/destination.txt?download=1`,
          pathname: 'destination.txt',
          contentType: 'text/plain',
          contentDisposition: 'attachment; filename="destination.txt"',
          etag: '"def456"',
          expiresAt: '2026-01-09T00:00:00.000Z',
        });

      const result = await copy('source.txt', 'destination.txt', {
        access: 'public',
        ttlDays: 3,
      });
      expect(result.expiresAt).toEqual(new Date('2026-01-09T00:00:00.000Z'));
    });

    it('should copy a file with private access', async () => {
      let headers: Record<string, string> = {};
      const mockedCopyResult = {
        url: `${BLOB_STORE_BASE_URL}/destination.txt`,
        downloadUrl: `${BLOB_STORE_BASE_URL}/destination.txt?download=1`,
        pathname: 'destination.txt',
        contentType: 'text/plain',
        contentDisposition: 'attachment; filename="destination.txt"',
        etag: '"def456"',
      };

      mockClient
        .intercept({
          path: () => true,
          method: 'PUT',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return mockedCopyResult;
        });

      await expect(
        copy('source.txt', 'destination.txt', {
          access: 'private',
        }),
      ).resolves.toMatchInlineSnapshot(`
        {
          "contentDisposition": "attachment; filename="destination.txt"",
          "contentType": "text/plain",
          "downloadUrl": "https://storeId.public.blob.vercel-storage.com/destination.txt?download=1",
          "etag": ""def456"",
          "pathname": "destination.txt",
          "url": "https://storeId.public.blob.vercel-storage.com/destination.txt",
        }
      `);
      expect(headers['x-vercel-blob-access']).toEqual('private');
    });

    it('sets the x-vercel-blob-access header for public access on copy', async () => {
      let headers: Record<string, string> = {};
      const mockedCopyResult = {
        url: `${BLOB_STORE_BASE_URL}/destination.txt`,
        downloadUrl: `${BLOB_STORE_BASE_URL}/destination.txt?download=1`,
        pathname: 'destination.txt',
        contentType: 'text/plain',
        contentDisposition: 'attachment; filename="destination.txt"',
      };

      mockClient
        .intercept({
          path: () => true,
          method: 'PUT',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return mockedCopyResult;
        });

      await copy('source.txt', 'destination.txt', {
        access: 'public',
      });
      expect(headers['x-vercel-blob-access']).toEqual('public');
    });
  });

  describe('setTtl', () => {
    it('posts the url and ttlDays to /set-ttl', async () => {
      let path: string | null = null;
      let body: string | null = null;

      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, (req) => {
          path = req.path;
          body = req.body as string;
          return {
            url: `${BLOB_STORE_BASE_URL}/foo.txt`,
            pathname: 'foo.txt',
            ttlDays: 7,
          };
        });

      await expect(
        setTtl(`${BLOB_STORE_BASE_URL}/foo.txt`, { ttlDays: 7 }),
      ).resolves.toEqual({
        url: `${BLOB_STORE_BASE_URL}/foo.txt`,
        pathname: 'foo.txt',
        ttlDays: 7,
      });
      expect(path).toEqual('/api/blob/set-ttl');
      expect(JSON.parse(body ?? '{}')).toEqual({
        url: `${BLOB_STORE_BASE_URL}/foo.txt`,
        ttlDays: 7,
      });
    });

    it('sends null to clear a TTL', async () => {
      let body: string | null = null;

      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, (req) => {
          body = req.body as string;
          return {
            url: `${BLOB_STORE_BASE_URL}/foo.txt`,
            pathname: 'foo.txt',
            ttlDays: null,
          };
        });

      await setTtl('foo.txt', { ttlDays: null });
      expect(JSON.parse(body ?? '{}')).toEqual({
        url: 'foo.txt',
        ttlDays: null,
      });
    });

    it('sends urls for an array and returns per-blob results', async () => {
      let body: string | null = null;
      const results = [
        { url: `${BLOB_STORE_BASE_URL}/a.txt`, pathname: 'a.txt', ttlDays: 7 },
        {
          url: `${BLOB_STORE_BASE_URL}/b.txt`,
          pathname: 'b.txt',
          error: { code: 'not_found', message: 'Not found' },
        },
      ];

      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, (req) => {
          body = req.body as string;
          return results;
        });

      await expect(
        setTtl(['a.txt', `${BLOB_STORE_BASE_URL}/b.txt`], { ttlDays: 7 }),
      ).resolves.toEqual(results);
      expect(JSON.parse(body ?? '{}')).toEqual({
        urls: ['a.txt', `${BLOB_STORE_BASE_URL}/b.txt`],
        ttlDays: 7,
      });
    });
  });

  describe('rename', () => {
    const mockedRenameResult = {
      url: `${BLOB_STORE_BASE_URL}/destination.txt`,
      downloadUrl: `${BLOB_STORE_BASE_URL}/destination.txt?download=1`,
      pathname: 'destination.txt',
      contentType: 'text/plain',
      contentDisposition: 'attachment; filename="destination.txt"',
      etag: '"def456"',
    };

    it('returns expiresAt as a Date when the rename sets a TTL', async () => {
      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, {
          ...mockedRenameResult,
          expiresAt: '2026-01-09T00:00:00.000Z',
        });

      const result = await rename('source.txt', 'destination.txt', {
        access: 'public',
        ttlDays: 6,
      });
      expect(result.expiresAt).toEqual(new Date('2026-01-09T00:00:00.000Z'));
    });

    it('throws when filepath is too long', async () => {
      await expect(
        rename('source', 'a'.repeat(951), {
          access: 'public',
        }),
      ).rejects.toThrow(
        new Error('Vercel Blob: pathname is too long, maximum length is 950'),
      );
    });

    it('should throw when using an invalid access value', async () => {
      await expect(
        rename('source', 'destination.txt', {
          // @ts-expect-error: testing that an invalid value throws
          access: 'invalid',
        }),
      ).rejects.toThrow(
        new Error(
          'Vercel Blob: access must be "private" or "public", see https://vercel.com/docs/vercel-blob',
        ),
      );
    });

    it('sets x-ttl-days when renaming with ttlDays', async () => {
      let headers: Record<string, string> = {};

      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return mockedRenameResult;
        });

      await rename('source.txt', 'destination.txt', {
        access: 'public',
        ttlDays: 7,
      });
      expect(headers['x-ttl-days']).toEqual('7');
    });

    it('should rename a file with a POST to /rename', async () => {
      let path: string | null = null;
      let headers: Record<string, string> = {};

      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, (req) => {
          path = req.path;
          headers = req.headers as Record<string, string>;
          return mockedRenameResult;
        });

      await expect(
        rename('source.txt', 'destination.txt', {
          access: 'public',
        }),
      ).resolves.toMatchInlineSnapshot(`
        {
          "contentDisposition": "attachment; filename="destination.txt"",
          "contentType": "text/plain",
          "downloadUrl": "https://storeId.public.blob.vercel-storage.com/destination.txt?download=1",
          "etag": ""def456"",
          "pathname": "destination.txt",
          "url": "https://storeId.public.blob.vercel-storage.com/destination.txt",
        }
      `);
      expect(path).toEqual(
        '/api/blob/rename?pathname=destination.txt&fromUrl=source.txt',
      );
      expect(headers['x-vercel-blob-access']).toEqual('public');
    });

    it('sets the x-vercel-blob-access header for private access on rename', async () => {
      let headers: Record<string, string> = {};

      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return mockedRenameResult;
        });

      await rename('source.txt', 'destination.txt', {
        access: 'private',
      });
      expect(headers['x-vercel-blob-access']).toEqual('private');
    });

    it('sets the allowOverwrite and addRandomSuffix headers', async () => {
      let headers: Record<string, string> = {};

      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return mockedRenameResult;
        });

      await rename('source.txt', 'destination.txt', {
        access: 'public',
        allowOverwrite: true,
        addRandomSuffix: true,
      });
      expect(headers['x-allow-overwrite']).toEqual('1');
      expect(headers['x-add-random-suffix']).toEqual('1');
    });

    it('should send x-if-match header when ifMatch option is provided', async () => {
      let headers: Record<string, string> = {};

      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return mockedRenameResult;
        });

      await rename('source.txt', 'destination.txt', {
        access: 'public',
        ifMatch: '"source-etag"',
      });
      expect(headers['x-if-match']).toEqual('"source-etag"');
    });

    it('should remove W/ prefix from weak ETag in ifMatch', async () => {
      let headers: Record<string, string> = {};

      mockClient
        .intercept({
          path: () => true,
          method: 'POST',
        })
        .reply(200, (req) => {
          headers = req.headers as Record<string, string>;
          return mockedRenameResult;
        });

      await rename('source.txt', 'destination.txt', {
        access: 'public',
        ifMatch: 'W/"source-etag"',
      });
      expect(headers['x-if-match']).toEqual('"source-etag"');
    });
  });

  describe('get', () => {
    it('should throw when url or pathname is missing', async () => {
      await expect(
        get('', {
          access: 'public',
        }),
      ).rejects.toThrow(new Error('Vercel Blob: url or pathname is required'));
    });

    it('should throw when options are missing', async () => {
      await expect(
        // @ts-expect-error: testing that missing options throws
        get('foo.txt', undefined),
      ).rejects.toThrow(new Error('Vercel Blob: missing options, see usage'));
    });

    it('should throw when using an invalid access value', async () => {
      await expect(
        get('foo.txt', {
          // @ts-expect-error: testing that an invalid value throws
          access: 'invalid',
        }),
      ).rejects.toThrow(
        new Error(
          'Vercel Blob: access must be "private" or "public", see https://vercel.com/docs/vercel-blob',
        ),
      );
    });

    it('should throw when token is not set', async () => {
      process.env.BLOB_READ_WRITE_TOKEN = '';
      delete process.env.BLOB_STORE_ID;
      delete process.env.VERCEL_OIDC_TOKEN;

      await expect(
        get('foo.txt', {
          access: 'public',
        }),
      ).rejects.toThrow(
        new Error(
          'Vercel Blob: No blob credentials found. Pass a `token` option, set `BLOB_READ_WRITE_TOKEN`, or use `oidcToken` (or `VERCEL_OIDC_TOKEN`) with `storeId` or `BLOB_STORE_ID`.',
        ),
      );
    });

    it('should construct URL from storeId when pathname is provided', () => {
      // The storeId is extracted from the token: vercel_blob_rw_<storeId>_<rest>
      // With token 'vercel_blob_rw_12345fakeStoreId_30FakeRandomCharacters12345678'
      // the storeId is '12345fakeStoreId'
      const token =
        'vercel_blob_rw_12345fakeStoreId_30FakeRandomCharacters12345678';
      const [, , , storeId] = token.split('_');
      expect(storeId).toEqual('12345fakeStoreId');

      // URL should be constructed as: https://<storeId>.public.blob.vercel-storage.com/<pathname>
      const expectedUrl = `https://${storeId}.public.blob.vercel-storage.com/foo.txt`;
      expect(expectedUrl).toEqual(
        'https://12345fakeStoreId.public.blob.vercel-storage.com/foo.txt',
      );
    });

    it('should return public URL when access is public', async () => {
      // URL parsing normalizes hostnames to lowercase
      const publicMockAgent = new MockAgent();
      publicMockAgent.disableNetConnect();
      setGlobalDispatcher(publicMockAgent);
      const publicMock = publicMockAgent.get(
        'https://12345fakestoreid.public.blob.vercel-storage.com',
      );

      publicMock
        .intercept({
          path: '/test-file.txt',
          method: 'GET',
        })
        .reply(200, 'blob content', {
          headers: {
            'content-type': 'text/plain',
            'content-length': '12',
          },
        });

      const result = await get('test-file.txt', {
        access: 'public',
      });

      expect(result).not.toBeNull();
      expect(result?.blob.url).toEqual(
        'https://12345fakeStoreId.public.blob.vercel-storage.com/test-file.txt',
      );
      expect(result?.blob.url).toContain('.public.');
      expect(result?.blob.pathname).toEqual('test-file.txt');
    });

    it('should return private URL when access is private', async () => {
      // URL parsing normalizes hostnames to lowercase
      const privateMockAgent = new MockAgent();
      privateMockAgent.disableNetConnect();
      setGlobalDispatcher(privateMockAgent);
      const privateMock = privateMockAgent.get(
        'https://12345fakestoreid.private.blob.vercel-storage.com',
      );

      privateMock
        .intercept({
          path: '/test-file.txt',
          method: 'GET',
        })
        .reply(200, 'blob content', {
          headers: {
            'content-type': 'text/plain',
            'content-length': '12',
          },
        });

      const result = await get('test-file.txt', {
        access: 'private',
      });

      expect(result).not.toBeNull();
      expect(result?.blob.url).toEqual(
        'https://12345fakeStoreId.private.blob.vercel-storage.com/test-file.txt',
      );
      expect(result?.blob.url).toContain('.private.');
      expect(result?.blob.pathname).toEqual('test-file.txt');
    });

    it('should throw for invalid access with URL input', async () => {
      const blobUrl = `${BLOB_STORE_BASE_URL}/foo.txt`;

      await expect(
        get(blobUrl, {
          // @ts-expect-error: testing that an invalid value throws
          access: 'invalid',
        }),
      ).rejects.toThrow(
        new Error(
          'Vercel Blob: access must be "private" or "public", see https://vercel.com/docs/vercel-blob',
        ),
      );
    });

    it('should throw when URL points to an external domain', async () => {
      await expect(
        get('https://evil.com/xss.html', { access: 'private' }),
      ).rejects.toThrow(
        new Error(
          'Vercel Blob: Invalid URL: the URL does not point to a Vercel Blob store. Use a pathname instead, see https://vercel.com/docs/vercel-blob',
        ),
      );
    });

    it('should throw when URL points to an external domain with public access', async () => {
      await expect(
        get('https://evil.com/xss.html', { access: 'public' }),
      ).rejects.toThrow(
        new Error(
          'Vercel Blob: Invalid URL: the URL does not point to a Vercel Blob store. Use a pathname instead, see https://vercel.com/docs/vercel-blob',
        ),
      );
    });

    it('should throw when URL uses subdomain spoofing', async () => {
      await expect(
        get('https://blob.vercel-storage.com.evil.com/f.txt', {
          access: 'private',
        }),
      ).rejects.toThrow(
        new Error(
          'Vercel Blob: Invalid URL: the URL does not point to a Vercel Blob store. Use a pathname instead, see https://vercel.com/docs/vercel-blob',
        ),
      );
    });

    it('should allow a URL on the VERCEL_BLOB_API_URL origin (local emulator)', async () => {
      process.env.VERCEL_BLOB_API_URL = 'http://localhost:3001/vercel/blob';
      const mockAgent = new MockAgent();
      mockAgent.disableNetConnect();
      setGlobalDispatcher(mockAgent);
      mockAgent
        .get('http://localhost:3001')
        .intercept({
          path: '/vercel/blob/store_123/foo.txt',
          method: 'GET',
        })
        .reply(200, 'emulated content', {
          headers: {
            'content-type': 'text/plain',
            'content-length': '16',
          },
        });

      const result = await get(
        'http://localhost:3001/vercel/blob/store_123/foo.txt',
        { access: 'public' },
      );

      expect(result).not.toBeNull();
      expect(result?.blob.url).toEqual(
        'http://localhost:3001/vercel/blob/store_123/foo.txt',
      );
      // pathname comes from the URL, so it keeps the emulator's route prefix
      expect(result?.blob.pathname).toEqual('vercel/blob/store_123/foo.txt');
    });

    it('should throw when the URL origin differs from the VERCEL_BLOB_API_URL origin', async () => {
      process.env.VERCEL_BLOB_API_URL = 'http://localhost:3001/vercel/blob';

      await expect(
        get('http://localhost:4000/foo.txt', { access: 'public' }),
      ).rejects.toThrow(
        new Error(
          'Vercel Blob: Invalid URL: the URL does not point to a Vercel Blob store. Use a pathname instead, see https://vercel.com/docs/vercel-blob',
        ),
      );
    });

    it('should throw for a localhost URL when no API URL override is set', async () => {
      await expect(
        get('http://localhost:3001/foo.txt', { access: 'public' }),
      ).rejects.toThrow(
        new Error(
          'Vercel Blob: Invalid URL: the URL does not point to a Vercel Blob store. Use a pathname instead, see https://vercel.com/docs/vercel-blob',
        ),
      );
    });

    it('should allow valid blob store URL', async () => {
      const mockAgent = new MockAgent();
      mockAgent.disableNetConnect();
      setGlobalDispatcher(mockAgent);
      const blobStoreMock = mockAgent.get(
        'https://storeid.public.blob.vercel-storage.com',
      );

      blobStoreMock
        .intercept({
          path: '/file.txt',
          method: 'GET',
        })
        .reply(200, 'blob content', {
          headers: {
            'content-type': 'text/plain',
            'content-length': '12',
          },
        });

      const result = await get(
        'https://storeId.public.blob.vercel-storage.com/file.txt',
        { access: 'public' },
      );

      expect(result).not.toBeNull();
      expect(result?.blob.pathname).toEqual('file.txt');
    });

    describe('useCache option', () => {
      // URL parsing normalizes hostnames to lowercase
      const PRIVATE_BLOB_STORE_BASE_URL_LOWERCASE =
        'https://12345fakestoreid.private.blob.vercel-storage.com';

      it('should append cache=0 to fetch URL when useCache is false', async () => {
        const mockAgent = new MockAgent();
        mockAgent.disableNetConnect();
        setGlobalDispatcher(mockAgent);
        const blobStoreMockClient = mockAgent.get(
          PRIVATE_BLOB_STORE_BASE_URL_LOWERCASE,
        );

        // Mock the exact path with cache=0 query param
        blobStoreMockClient
          .intercept({
            path: '/foo.txt?cache=0',
            method: 'GET',
          })
          .reply(200, 'blob content', {
            headers: {
              'content-type': 'text/plain',
              'content-length': '12',
            },
          });

        const result = await get('foo.txt', {
          access: 'private',
          useCache: false,
        });

        // If the path didn't include ?cache=0, the mock wouldn't match and test would fail
        expect(result).not.toBeNull();
        expect(result?.blob.pathname).toEqual('foo.txt');
      });

      it('should not append cache=0 when useCache is true', async () => {
        const mockAgent = new MockAgent();
        mockAgent.disableNetConnect();
        setGlobalDispatcher(mockAgent);
        const blobStoreMockClient = mockAgent.get(
          PRIVATE_BLOB_STORE_BASE_URL_LOWERCASE,
        );

        // Mock the exact path without cache=0
        blobStoreMockClient
          .intercept({
            path: '/foo.txt',
            method: 'GET',
          })
          .reply(200, 'blob content', {
            headers: {
              'content-type': 'text/plain',
              'content-length': '12',
            },
          });

        const result = await get('foo.txt', {
          access: 'private',
          useCache: true,
        });

        // If the path included ?cache=0, the mock wouldn't match and test would fail
        expect(result).not.toBeNull();
        expect(result?.blob.pathname).toEqual('foo.txt');
      });

      it('should not append cache=0 when useCache is omitted', async () => {
        const mockAgent = new MockAgent();
        mockAgent.disableNetConnect();
        setGlobalDispatcher(mockAgent);
        const blobStoreMockClient = mockAgent.get(
          PRIVATE_BLOB_STORE_BASE_URL_LOWERCASE,
        );

        // Mock the exact path without cache=0
        blobStoreMockClient
          .intercept({
            path: '/foo.txt',
            method: 'GET',
          })
          .reply(200, 'blob content', {
            headers: {
              'content-type': 'text/plain',
              'content-length': '12',
            },
          });

        const result = await get('foo.txt', {
          access: 'private',
        });

        // If the path included ?cache=0, the mock wouldn't match and test would fail
        expect(result).not.toBeNull();
        expect(result?.blob.pathname).toEqual('foo.txt');
      });

      it('should not append cache=0 when useCache is false with public access', async () => {
        const mockAgent = new MockAgent();
        mockAgent.disableNetConnect();
        setGlobalDispatcher(mockAgent);
        const blobStoreMockClient = mockAgent.get(
          'https://12345fakestoreid.public.blob.vercel-storage.com',
        );

        // Mock the exact path without cache=0
        blobStoreMockClient
          .intercept({
            path: '/foo.txt',
            method: 'GET',
          })
          .reply(200, 'blob content', {
            headers: {
              'content-type': 'text/plain',
              'content-length': '12',
            },
          });

        const result = await get('foo.txt', {
          access: 'public',
          useCache: false,
        });

        // If the path included ?cache=0, the mock wouldn't match and test would fail
        expect(result).not.toBeNull();
        expect(result?.blob.pathname).toEqual('foo.txt');
      });

      it('should not include cache=0 in returned url or downloadUrl', async () => {
        const mockAgent = new MockAgent();
        mockAgent.disableNetConnect();
        setGlobalDispatcher(mockAgent);
        const blobStoreMockClient = mockAgent.get(
          PRIVATE_BLOB_STORE_BASE_URL_LOWERCASE,
        );

        blobStoreMockClient
          .intercept({
            path: '/foo.txt?cache=0',
            method: 'GET',
          })
          .reply(200, 'blob content', {
            headers: {
              'content-type': 'text/plain',
              'content-length': '12',
            },
          });

        const result = await get('foo.txt', {
          access: 'private',
          useCache: false,
        });

        expect(result?.blob.downloadUrl).toEqual(
          'https://12345fakestoreid.private.blob.vercel-storage.com/foo.txt?download=1',
        );
        expect(result?.blob.url).toEqual(
          'https://12345fakeStoreId.private.blob.vercel-storage.com/foo.txt',
        );
      });

      it('should work with URL input and useCache false', async () => {
        const mockAgent = new MockAgent();
        mockAgent.disableNetConnect();
        setGlobalDispatcher(mockAgent);
        // Use lowercase since URL parsing normalizes hostnames
        const storeMock = mockAgent.get(
          'https://storeid.private.blob.vercel-storage.com',
        );

        storeMock
          .intercept({
            path: '/foo.txt?cache=0',
            method: 'GET',
          })
          .reply(200, 'blob content', {
            headers: {
              'content-type': 'text/plain',
              'content-length': '12',
            },
          });

        const result = await get(
          'https://storeId.private.blob.vercel-storage.com/foo.txt',
          {
            access: 'private',
            useCache: false,
          },
        );

        // If the path didn't include ?cache=0, the mock wouldn't match and test would fail
        expect(result).not.toBeNull();
      });
    });

    describe('conditional requests (304 Not Modified)', () => {
      const BLOB_STORE_BASE_URL_LOWERCASE =
        'https://12345fakestoreid.private.blob.vercel-storage.com';

      it('should return statusCode 304 and null stream when If-None-Match matches', async () => {
        const mockAgent = new MockAgent();
        mockAgent.disableNetConnect();
        setGlobalDispatcher(mockAgent);
        const blobStoreMockClient = mockAgent.get(
          BLOB_STORE_BASE_URL_LOWERCASE,
        );

        blobStoreMockClient
          .intercept({
            path: '/foo.txt',
            method: 'GET',
          })
          .reply(304, '', {
            headers: {
              etag: '"abc123"',
              'last-modified': 'Wed, 01 Jan 2025 00:00:00 GMT',
              'cache-control': 'public, max-age=31536000',
              'content-disposition': 'attachment; filename="foo.txt"',
            },
          });

        const result = await get('foo.txt', {
          access: 'private',
          ifNoneMatch: '"abc123"',
        });

        expect(result).not.toBeNull();
        expect(result?.statusCode).toEqual(304);
        expect(result?.stream).toBeNull();
        expect(result?.blob.etag).toEqual('"abc123"');
        expect(result?.blob.contentType).toBeNull();
        expect(result?.blob.size).toBeNull();
        expect(result?.blob.cacheControl).toEqual('public, max-age=31536000');
        expect(result?.blob.contentDisposition).toEqual(
          'attachment; filename="foo.txt"',
        );
        expect(result?.blob.pathname).toEqual('foo.txt');
        expect(result?.blob.uploadedAt).toEqual(
          new Date('Wed, 01 Jan 2025 00:00:00 GMT'),
        );
      });

      it('should send If-None-Match request header when ifNoneMatch option is set', async () => {
        const mockAgent = new MockAgent();
        mockAgent.disableNetConnect();
        setGlobalDispatcher(mockAgent);
        const blobStoreMockClient = mockAgent.get(
          BLOB_STORE_BASE_URL_LOWERCASE,
        );

        blobStoreMockClient
          .intercept({
            path: '/foo.txt',
            method: 'GET',
            headers: {
              'If-None-Match': '"etag-value"',
            },
          })
          .reply(304, '', {
            headers: {
              etag: '"etag-value"',
              'last-modified': 'Wed, 01 Jan 2025 00:00:00 GMT',
            },
          });

        const result = await get('foo.txt', {
          access: 'private',
          ifNoneMatch: '"etag-value"',
        });

        expect(result).not.toBeNull();
        expect(result?.statusCode).toEqual(304);
      });

      it('should return statusCode 200 with stream on normal response', async () => {
        const mockAgent = new MockAgent();
        mockAgent.disableNetConnect();
        setGlobalDispatcher(mockAgent);
        const blobStoreMockClient = mockAgent.get(
          BLOB_STORE_BASE_URL_LOWERCASE,
        );

        blobStoreMockClient
          .intercept({
            path: '/foo.txt',
            method: 'GET',
          })
          .reply(200, 'blob content', {
            headers: {
              'content-type': 'text/plain',
              'content-length': '12',
              etag: '"abc123"',
            },
          });

        const result = await get('foo.txt', {
          access: 'private',
        });

        expect(result).not.toBeNull();
        expect(result?.statusCode).toEqual(200);
        expect(result?.stream).not.toBeNull();
        expect(result?.blob.contentType).toEqual('text/plain');
        expect(result?.blob.size).toEqual(12);
        expect(result?.blob.etag).toEqual('"abc123"');
      });
    });
  });

  describe('etag support', () => {
    const mockedFileMetaWithEtag = {
      ...mockedFileMeta,
      etag: '"abc123"',
    };

    describe('put', () => {
      it('should return etag in response', async () => {
        mockClient
          .intercept({
            path: () => true,
            method: 'PUT',
          })
          .reply(200, () => mockedFileMetaWithEtag);

        const result = await put('foo.txt', 'Test Body', {
          access: 'public',
        });

        expect(result.etag).toEqual('"abc123"');
      });

      it('should send x-if-match header when ifMatch option is provided', async () => {
        let headers: Record<string, string> = {};
        mockClient
          .intercept({
            path: () => true,
            method: 'PUT',
          })
          .reply(200, (req) => {
            headers = req.headers as Record<string, string>;
            return mockedFileMetaWithEtag;
          });

        await put('foo.txt', 'Test Body', {
          access: 'public',
          ifMatch: '"abc123"',
        });

        expect(headers['x-if-match']).toEqual('"abc123"');
      });

      it('should remove W/ prefix from weak ETag in ifMatch', async () => {
        let headers: Record<string, string> = {};
        mockClient
          .intercept({
            path: () => true,
            method: 'PUT',
          })
          .reply(200, (req) => {
            headers = req.headers as Record<string, string>;
            return mockedFileMetaWithEtag;
          });

        await put('foo.txt', 'Test Body', {
          access: 'public',
          ifMatch: 'W/"abc123"',
        });

        expect(headers['x-if-match']).toEqual('"abc123"');
      });

      it('should implicitly set x-allow-overwrite when ifMatch is provided without allowOverwrite', async () => {
        let headers: Record<string, string> = {};
        mockClient
          .intercept({
            path: () => true,
            method: 'PUT',
          })
          .reply(200, (req) => {
            headers = req.headers as Record<string, string>;
            return mockedFileMetaWithEtag;
          });

        await put('foo.txt', 'Test Body', {
          access: 'public',
          ifMatch: '"abc123"',
        });

        expect(headers['x-if-match']).toEqual('"abc123"');
        expect(headers['x-allow-overwrite']).toEqual('1');
      });

      it('should throw when ifMatch is used with allowOverwrite: false', async () => {
        await expect(
          put('foo.txt', 'Test Body', {
            access: 'public',
            ifMatch: '"abc123"',
            allowOverwrite: false,
          }),
        ).rejects.toThrow(
          'ifMatch and allowOverwrite: false are contradictory. ifMatch is used for conditional overwrites, which requires allowOverwrite to be true.',
        );
      });

      it('should work normally when ifMatch is used with allowOverwrite: true', async () => {
        let headers: Record<string, string> = {};
        mockClient
          .intercept({
            path: () => true,
            method: 'PUT',
          })
          .reply(200, (req) => {
            headers = req.headers as Record<string, string>;
            return mockedFileMetaWithEtag;
          });

        await put('foo.txt', 'Test Body', {
          access: 'public',
          ifMatch: '"abc123"',
          allowOverwrite: true,
        });

        expect(headers['x-if-match']).toEqual('"abc123"');
        expect(headers['x-allow-overwrite']).toEqual('1');
      });
    });

    describe('head', () => {
      it('should return etag in response', async () => {
        mockClient
          .intercept({
            path: () => true,
            method: 'GET',
          })
          .reply(200, () => ({
            ...mockedFileMeta,
            cacheControl: 'public, max-age=31536000',
            etag: '"abc123"',
          }));

        const result = await head(`${BLOB_STORE_BASE_URL}/foo-id.txt`);

        expect(result.etag).toEqual('"abc123"');
      });
    });

    describe('list', () => {
      it('should return etag for each blob in response', async () => {
        mockClient
          .intercept({
            path: () => true,
            method: 'GET',
          })
          .reply(200, () => ({
            blobs: [
              {
                url: mockedFileMeta.url,
                downloadUrl: mockedFileMeta.downloadUrl,
                pathname: mockedFileMeta.pathname,
                size: mockedFileMeta.size,
                uploadedAt: mockedFileMeta.uploadedAt,
                etag: '"blob1etag"',
              },
              {
                url: mockedFileMeta.url,
                downloadUrl: mockedFileMeta.downloadUrl,
                pathname: mockedFileMeta.pathname,
                size: mockedFileMeta.size,
                uploadedAt: mockedFileMeta.uploadedAt,
                etag: '"blob2etag"',
              },
            ],
            cursor: undefined,
            hasMore: false,
          }));

        const result = await list();

        expect(result.blobs[0].etag).toEqual('"blob1etag"');
        expect(result.blobs[1].etag).toEqual('"blob2etag"');
      });
    });

    describe('copy', () => {
      it('should return etag in response', async () => {
        mockClient
          .intercept({
            path: () => true,
            method: 'PUT',
          })
          .reply(200, () => ({
            url: `${BLOB_STORE_BASE_URL}/destination.txt`,
            downloadUrl: `${BLOB_STORE_BASE_URL}/destination.txt?download=1`,
            pathname: 'destination.txt',
            contentType: 'text/plain',
            contentDisposition: 'attachment; filename="destination.txt"',
            etag: '"copyetag"',
          }));

        const result = await copy('source.txt', 'destination.txt', {
          access: 'public',
        });

        expect(result.etag).toEqual('"copyetag"');
      });

      it('should send x-if-match header when ifMatch option is provided', async () => {
        let headers: Record<string, string> = {};
        mockClient
          .intercept({
            path: () => true,
            method: 'PUT',
          })
          .reply(200, (req) => {
            headers = req.headers as Record<string, string>;
            return {
              url: `${BLOB_STORE_BASE_URL}/destination.txt`,
              downloadUrl: `${BLOB_STORE_BASE_URL}/destination.txt?download=1`,
              pathname: 'destination.txt',
              contentType: 'text/plain',
              contentDisposition: 'attachment; filename="destination.txt"',
              etag: '"copyetag"',
            };
          });

        await copy('source.txt', 'destination.txt', {
          access: 'public',
          ifMatch: '"source-etag"',
        });

        expect(headers['x-if-match']).toEqual('"source-etag"');
      });

      it('should remove W/ prefix from weak ETag in ifMatch', async () => {
        let headers: Record<string, string> = {};
        mockClient
          .intercept({
            path: () => true,
            method: 'PUT',
          })
          .reply(200, (req) => {
            headers = req.headers as Record<string, string>;
            return {
              url: `${BLOB_STORE_BASE_URL}/destination.txt`,
              downloadUrl: `${BLOB_STORE_BASE_URL}/destination.txt?download=1`,
              pathname: 'destination.txt',
              contentType: 'text/plain',
              contentDisposition: 'attachment; filename="destination.txt"',
              etag: '"copyetag"',
            };
          });

        await copy('source.txt', 'destination.txt', {
          access: 'public',
          ifMatch: 'W/"source-etag"',
        });

        expect(headers['x-if-match']).toEqual('"source-etag"');
      });

      it('should send x-ttl-days header when ttlDays option is provided', async () => {
        let headers: Record<string, string> = {};
        mockClient
          .intercept({
            path: () => true,
            method: 'PUT',
          })
          .reply(200, (req) => {
            headers = req.headers as Record<string, string>;
            return {
              url: `${BLOB_STORE_BASE_URL}/destination.txt`,
              downloadUrl: `${BLOB_STORE_BASE_URL}/destination.txt?download=1`,
              pathname: 'destination.txt',
              contentType: 'text/plain',
              contentDisposition: 'attachment; filename="destination.txt"',
              etag: '"copyetag"',
            };
          });

        await copy('source.txt', 'destination.txt', {
          access: 'public',
          ttlDays: 4,
        });

        expect(headers['x-ttl-days']).toEqual('4');
      });
    });

    describe('BlobPreconditionFailedError', () => {
      it('should throw BlobPreconditionFailedError on 412 response', async () => {
        mockClient
          .intercept({
            path: () => true,
            method: 'PUT',
          })
          .reply(412, { error: { code: 'precondition_failed' } });

        await expect(
          put('foo.txt', 'Test Body', {
            access: 'public',
            ifMatch: '"old-etag"',
          }),
        ).rejects.toThrow(BlobPreconditionFailedError);
      });

      it('should throw BlobPreconditionFailedError with correct message', async () => {
        mockClient
          .intercept({
            path: () => true,
            method: 'PUT',
          })
          .reply(412, { error: { code: 'precondition_failed' } });

        await expect(
          put('foo.txt', 'Test Body', {
            access: 'public',
            ifMatch: '"old-etag"',
          }),
        ).rejects.toThrow('Vercel Blob: Precondition failed: ETag mismatch.');
      });
    });

    describe('API version', () => {
      it('should send the current x-api-version header', async () => {
        let headers: Record<string, string> = {};
        mockClient
          .intercept({
            path: () => true,
            method: 'PUT',
          })
          .reply(200, (req) => {
            headers = req.headers as Record<string, string>;
            return mockedFileMetaWithEtag;
          });

        await put('foo.txt', 'Test Body', {
          access: 'public',
        });

        expect(headers['x-api-version']).toEqual('13');
      });
    });
  });
});
