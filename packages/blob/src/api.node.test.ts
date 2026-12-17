import undici from 'undici';
import {
  BlobAccessError,
  BlobContentTypeNotAllowedError,
  BlobNotFoundError,
  BlobRequestAbortedError,
  BlobServiceNotAvailable,
  BlobStoreNotFoundError,
  BlobStoreSuspendedError,
  BlobUnknownError,
  requestApi,
} from './api';
import { BlobError, createChunkTransformStream } from './helpers';

// `@vercel/oidc`'s refreshing `getVercelOidcToken` lazily `import()`s its
// token-refresh helpers, which jest's CJS runner cannot execute (it needs
// --experimental-vm-modules). Refreshing only matters in dev/prod with an
// expired token; by default we delegate to the synchronous reader, which
// resolves the token from the same request-context header / env var sources.
// Tests can reassign `mockGetVercelOidcTokenImpl` to simulate a refresh.
let mockGetVercelOidcTokenImpl: () => Promise<string>;

jest.mock('@vercel/oidc', () => {
  const actual = jest.requireActual('@vercel/oidc');
  return {
    ...actual,
    // A plain function (not jest.fn) so `jest.resetAllMocks()` in beforeEach
    // doesn't wipe this implementation; it forwards to the current impl.
    getVercelOidcToken: () => mockGetVercelOidcTokenImpl(),
  };
});

describe('api', () => {
  describe('request api', () => {
    const OLD_ENV = process.env;
    const OIDC_TOKEN = 'oidc-jwt';

    beforeEach(() => {
      jest.useFakeTimers({ advanceTimers: true });
      jest.resetAllMocks();
      jest.restoreAllMocks();

      process.env = { ...OLD_ENV };
      delete process.env.BLOB_STORE_ID;
      delete process.env.VERCEL_OIDC_TOKEN;

      // Reset to the default sync-delegating reader for each test.
      mockGetVercelOidcTokenImpl = () =>
        Promise.resolve(
          (
            jest.requireActual('@vercel/oidc') as {
              getVercelOidcTokenSync: () => string;
            }
          ).getVercelOidcTokenSync(),
        );
    });

    it('should throw if no token is provided', async () => {
      const fetchMock = jest.spyOn(undici, 'fetch').mockImplementation(
        jest.fn().mockResolvedValue({
          status: 200,
          ok: true,
          json: () => Promise.resolve({ success: true }),
        }),
      );

      process.env.BLOB_READ_WRITE_TOKEN = undefined;
      process.env.BLOB_STORE_ID = undefined;
      process.env.VERCEL_OIDC_TOKEN = undefined;

      await expect(
        requestApi('/method', { method: 'GET' }, undefined),
      ).rejects.toThrow(BlobError);

      expect(fetchMock).toHaveBeenCalledTimes(0);
    });

    it('should throw if BLOB_STORE_ID is set without an OIDC token', async () => {
      const fetchMock = jest.spyOn(undici, 'fetch').mockImplementation(
        jest.fn().mockResolvedValue({
          status: 200,
          ok: true,
          json: () => Promise.resolve({ success: true }),
        }),
      );

      process.env.BLOB_READ_WRITE_TOKEN = undefined;
      process.env.BLOB_STORE_ID = 'my-store';
      process.env.VERCEL_OIDC_TOKEN = undefined;

      await expect(
        requestApi('/method', { method: 'GET' }, undefined),
      ).rejects.toThrow(BlobError);

      expect(fetchMock).toHaveBeenCalledTimes(0);
    });

    it('should use BLOB_STORE_ID and VERCEL_OIDC_TOKEN when set', async () => {
      const fetchMock = jest.spyOn(undici, 'fetch').mockImplementation(
        jest.fn().mockResolvedValue({
          status: 200,
          ok: true,
          json: () => Promise.resolve({ success: true }),
        }),
      );

      process.env.BLOB_READ_WRITE_TOKEN = undefined;
      process.env.BLOB_STORE_ID = 'oidcStore';
      process.env.VERCEL_OIDC_TOKEN = OIDC_TOKEN;

      const res = await requestApi<{ success: boolean }>(
        '/method',
        { method: 'POST', body: JSON.stringify({ foo: 'bar' }) },
        undefined,
      );

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const call = fetchMock.mock.calls[0] as [
        string,
        { headers: Record<string, string> },
      ];
      expect(call[1].headers.authorization).toBe(`Bearer ${OIDC_TOKEN}`);
      expect(call[1].headers['x-api-blob-request-id']).toMatch(
        /^oidcStore:\d+:[a-f0-9]+$/,
      );
      expect(res).toEqual({ success: true });
    });

    it('refreshes an expired OIDC token between requests via @vercel/oidc', async () => {
      const fetchMock = jest.spyOn(undici, 'fetch').mockImplementation(
        jest.fn().mockResolvedValue({
          status: 200,
          ok: true,
          json: () => Promise.resolve({ success: true }),
        }),
      );

      process.env.BLOB_READ_WRITE_TOKEN = undefined;
      process.env.BLOB_STORE_ID = 'oidcStore';

      // Simulate @vercel/oidc handing back a valid token on the first read,
      // then — once that token has expired — transparently refreshing it and
      // returning the new token on the next read. Token refresh is owned by
      // @vercel/oidc; this asserts our wrapper surfaces whichever token it
      // resolves, so a request after expiry stays authenticated.
      const tokens = ['oidc-jwt-initial', 'oidc-jwt-refreshed'];
      mockGetVercelOidcTokenImpl = () =>
        Promise.resolve(tokens.shift() as string);

      // First access: token is valid, content comes back.
      const first = await requestApi<{ success: boolean }>(
        '/method',
        { method: 'GET' },
        undefined,
      );
      expect(first).toEqual({ success: true });

      // Second access: the original token has expired, but @vercel/oidc
      // refreshed it under the hood, so we still get the content back.
      const second = await requestApi<{ success: boolean }>(
        '/method',
        { method: 'GET' },
        undefined,
      );
      expect(second).toEqual({ success: true });

      expect(fetchMock).toHaveBeenCalledTimes(2);
      const firstCall = fetchMock.mock.calls[0] as [
        string,
        { headers: Record<string, string> },
      ];
      const secondCall = fetchMock.mock.calls[1] as [
        string,
        { headers: Record<string, string> },
      ];
      // The first request carries the initial token; the second carries the
      // refreshed token rather than the stale one.
      expect(firstCall[1].headers.authorization).toBe(
        'Bearer oidc-jwt-initial',
      );
      expect(secondCall[1].headers.authorization).toBe(
        'Bearer oidc-jwt-refreshed',
      );
    });

    it('should prefer OIDC when store id and VERCEL_OIDC_TOKEN are set, even if BLOB_READ_WRITE_TOKEN is set', async () => {
      const fetchMock = jest.spyOn(undici, 'fetch').mockImplementation(
        jest.fn().mockResolvedValue({
          status: 200,
          ok: true,
          json: () => Promise.resolve({ success: true }),
        }),
      );

      process.env.BLOB_READ_WRITE_TOKEN =
        'vercel_blob_rw_fromRwToken_30FakeRandomCharacters12345678';
      process.env.BLOB_STORE_ID = 'oidcStore';
      process.env.VERCEL_OIDC_TOKEN = OIDC_TOKEN;

      await requestApi<{ success: boolean }>(
        '/method',
        { method: 'POST', body: JSON.stringify({}) },
        undefined,
      );

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const call = fetchMock.mock.calls[0] as [
        string,
        { headers: Record<string, string> },
      ];
      expect(call[1].headers.authorization).toBe(`Bearer ${OIDC_TOKEN}`);
      expect(call[1].headers['x-api-blob-request-id']).toMatch(
        /^oidcStore:\d+:[a-f0-9]+$/,
      );
    });

    it('should use storeId option over BLOB_STORE_ID for OIDC', async () => {
      const fetchMock = jest.spyOn(undici, 'fetch').mockImplementation(
        jest.fn().mockResolvedValue({
          status: 200,
          ok: true,
          json: () => Promise.resolve({ success: true }),
        }),
      );

      process.env.BLOB_READ_WRITE_TOKEN = undefined;
      process.env.BLOB_STORE_ID = 'fromEnv';
      process.env.VERCEL_OIDC_TOKEN = OIDC_TOKEN;

      await requestApi<{ success: boolean }>(
        '/method',
        { method: 'POST', body: JSON.stringify({}) },
        { storeId: 'fromOption' },
      );

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const call = fetchMock.mock.calls[0] as [
        string,
        { headers: Record<string, string> },
      ];
      expect(call[1].headers.authorization).toBe(`Bearer ${OIDC_TOKEN}`);
      expect(call[1].headers['x-api-blob-request-id']).toMatch(
        /^fromOption:\d+:[a-f0-9]+$/,
      );
    });

    it('should use oidcToken option with storeId for OIDC auth', async () => {
      const fetchMock = jest.spyOn(undici, 'fetch').mockImplementation(
        jest.fn().mockResolvedValue({
          status: 200,
          ok: true,
          json: () => Promise.resolve({ success: true }),
        }),
      );

      process.env.BLOB_READ_WRITE_TOKEN = undefined;
      delete process.env.BLOB_STORE_ID;
      delete process.env.VERCEL_OIDC_TOKEN;

      await requestApi<{ success: boolean }>(
        '/method',
        { method: 'POST', body: JSON.stringify({}) },
        { storeId: 'fromOption', oidcToken: 'oidc-from-option' },
      );

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const call = fetchMock.mock.calls[0] as [
        string,
        { headers: Record<string, string> },
      ];
      expect(call[1].headers.authorization).toBe('Bearer oidc-from-option');
      expect(call[1].headers['x-api-blob-request-id']).toMatch(
        /^fromOption:\d+:[a-f0-9]+$/,
      );
    });

    it('should prefer oidcToken option over VERCEL_OIDC_TOKEN', async () => {
      const fetchMock = jest.spyOn(undici, 'fetch').mockImplementation(
        jest.fn().mockResolvedValue({
          status: 200,
          ok: true,
          json: () => Promise.resolve({ success: true }),
        }),
      );

      process.env.BLOB_READ_WRITE_TOKEN = undefined;
      process.env.BLOB_STORE_ID = 'fromEnv';
      process.env.VERCEL_OIDC_TOKEN = 'oidc-from-env';

      await requestApi<{ success: boolean }>(
        '/method',
        { method: 'POST', body: JSON.stringify({}) },
        { oidcToken: 'oidc-from-option' },
      );

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const call = fetchMock.mock.calls[0] as [
        string,
        { headers: Record<string, string> },
      ];
      expect(call[1].headers.authorization).toBe('Bearer oidc-from-option');
      expect(call[1].headers['x-api-blob-request-id']).toMatch(
        /^fromEnv:\d+:[a-f0-9]+$/,
      );
    });

    it('should strip the "store_" prefix from BLOB_STORE_ID for OIDC', async () => {
      const fetchMock = jest.spyOn(undici, 'fetch').mockImplementation(
        jest.fn().mockResolvedValue({
          status: 200,
          ok: true,
          json: () => Promise.resolve({ success: true }),
        }),
      );

      process.env.BLOB_READ_WRITE_TOKEN = undefined;
      // What `vercel env pull` writes: prefixed, original case.
      process.env.BLOB_STORE_ID = 'store_WdsHBk1w9fDO4vPW';
      process.env.VERCEL_OIDC_TOKEN = OIDC_TOKEN;

      await requestApi<{ success: boolean }>(
        '/method',
        { method: 'POST', body: JSON.stringify({}) },
        undefined,
      );

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const call = fetchMock.mock.calls[0] as [
        string,
        { headers: Record<string, string> },
      ];
      // Bare id with original case preserved — the API is case-sensitive.
      expect(call[1].headers['x-vercel-blob-store-id']).toBe(
        'WdsHBk1w9fDO4vPW',
      );
      expect(call[1].headers['x-api-blob-request-id']).toMatch(
        /^WdsHBk1w9fDO4vPW:\d+:[a-f0-9]+$/,
      );
    });

    it('should strip the "store_" prefix from the OIDC storeId option', async () => {
      const fetchMock = jest.spyOn(undici, 'fetch').mockImplementation(
        jest.fn().mockResolvedValue({
          status: 200,
          ok: true,
          json: () => Promise.resolve({ success: true }),
        }),
      );

      process.env.BLOB_READ_WRITE_TOKEN = undefined;
      delete process.env.BLOB_STORE_ID;
      process.env.VERCEL_OIDC_TOKEN = OIDC_TOKEN;

      await requestApi<{ success: boolean }>(
        '/method',
        { method: 'POST', body: JSON.stringify({}) },
        { storeId: 'store_AbCDef' },
      );

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const call = fetchMock.mock.calls[0] as [
        string,
        { headers: Record<string, string> },
      ];
      expect(call[1].headers['x-vercel-blob-store-id']).toBe('AbCDef');
    });

    it('should fall back to BLOB_READ_WRITE_TOKEN when OIDC is set but store id is missing', async () => {
      const fetchMock = jest.spyOn(undici, 'fetch').mockImplementation(
        jest.fn().mockResolvedValue({
          status: 200,
          ok: true,
          json: () => Promise.resolve({ success: true }),
        }),
      );

      process.env.BLOB_READ_WRITE_TOKEN =
        'vercel_blob_rw_fallbackStore_30FakeRandomCharacters12345678';
      delete process.env.BLOB_STORE_ID;
      process.env.VERCEL_OIDC_TOKEN = OIDC_TOKEN;

      await requestApi<{ success: boolean }>(
        '/method',
        { method: 'POST', body: JSON.stringify({}) },
        undefined,
      );

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const call = fetchMock.mock.calls[0] as [
        string,
        { headers: Record<string, string> },
      ];
      expect(call[1].headers.authorization).toBe(
        'Bearer vercel_blob_rw_fallbackStore_30FakeRandomCharacters12345678',
      );
      expect(call[1].headers['x-api-blob-request-id']).toMatch(
        /^fallbackStore:\d+:[a-f0-9]+$/,
      );
    });

    it('should not retry successful request', async () => {
      const fetchMock = jest.spyOn(undici, 'fetch').mockImplementation(
        jest.fn().mockResolvedValue({
          status: 200,
          ok: true,
          json: () => Promise.resolve({ success: true }),
        }),
      );

      const res = await requestApi<{ success: boolean }>(
        '/method',
        { method: 'POST', body: JSON.stringify({ foo: 'bar' }) },
        { token: '123' },
      );

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenNthCalledWith(
        1,
        'https://vercel.com/api/blob/method',
        {
          body: '{"foo":"bar"}',
          duplex: undefined,
          headers: {
            authorization: 'Bearer 123',
            'x-api-blob-request-attempt': '0',
            'x-api-blob-request-id': expect.any(String) as string,
            'x-vercel-blob-store-id': '',
            'x-api-version': '13',
          },
          method: 'POST',
        },
      );

      expect(res).toEqual({ success: true });
    });

    it.each([
      ['default reason', undefined],
      ['timeout reason', new DOMException('Timed out', 'TimeoutError')],
      ['custom reason', new Error('Cancelled by caller')],
    ])('should not send an already aborted request: %s', async (_, reason) => {
      const signal = AbortSignal.abort(reason);
      const fetchMock = jest
        .spyOn(undici, 'fetch')
        .mockRejectedValue(signal.reason);
      process.env.VERCEL_BLOB_RETRIES = '1';

      await expect(
        requestApi('/api', { method: 'GET', signal }, { token: '123' }),
      ).rejects.toThrow(BlobRequestAbortedError);

      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
      ['timeout reason', new DOMException('Timed out', 'TimeoutError')],
      ['custom reason', new Error('Cancelled by caller')],
    ])('should not retry an aborted request: %s', async (_, reason) => {
      const controller = new AbortController();
      const fetchMock = jest
        .spyOn(undici, 'fetch')
        .mockImplementation(async () => {
          controller.abort(reason);
          throw controller.signal.reason;
        });
      process.env.VERCEL_BLOB_RETRIES = '1';

      await expect(
        requestApi(
          '/api',
          { method: 'GET', signal: controller.signal },
          { token: '123' },
        ),
      ).rejects.toThrow(BlobRequestAbortedError);

      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it.each([
      [400, 'unknown_error', BlobUnknownError],
      [500, 'service_unavailable', BlobServiceNotAvailable],
    ])(
      `should retry '%s %s' error response`,
      async (status, code, error) => {
        const fetchMock = jest.spyOn(undici, 'fetch').mockImplementation(
          jest.fn().mockResolvedValue({
            status,
            ok: false,
            json: () => Promise.resolve({ error: { code } }),
          }),
        );

        process.env.VERCEL_BLOB_RETRIES = '1';
        process.env.BLOB_READ_WRITE_TOKEN = 'test-token';

        await expect(
          requestApi('/api', { method: 'GET' }, undefined),
        ).rejects.toThrow(error);

        expect(fetchMock).toHaveBeenCalledTimes(2);
      },
      10000,
    );

    it.each([
      [300, 'store_suspended', BlobStoreSuspendedError],
      [400, 'forbidden', BlobAccessError],
      [
        400,
        'forbidden',
        BlobContentTypeNotAllowedError,
        '"contentType" text/plain is not allowed',
      ],
      [500, 'not_found', BlobNotFoundError],
      [600, 'bad_request', BlobError],
      [700, 'store_not_found', BlobStoreNotFoundError],
      [800, 'not_allowed', BlobUnknownError],
      [800, 'not_allowed', BlobUnknownError],
    ])(`should not retry '%s %s' response error response`, async (status, code, error, message = '') => {
      const fetchMock = jest.spyOn(undici, 'fetch').mockImplementation(
        jest.fn().mockResolvedValue({
          status,
          ok: false,
          json: () => Promise.resolve({ error: { code, message } }),
        }),
      );

      await expect(
        requestApi('/api', { method: 'GET' }, { token: '123' }),
      ).rejects.toThrow(error);

      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});

describe('createChunkTransformStream', () => {
  async function collectChunks(
    stream: ReadableStream<Uint8Array>,
  ): Promise<Uint8Array[]> {
    const chunks: Uint8Array[] = [];
    const reader = stream.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    return chunks;
  }

  it('accumulates small chunks and emits full-sized chunks', async () => {
    const chunkSize = 4;
    const stream = new ReadableStream<ArrayBuffer>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]).buffer);
        controller.enqueue(new Uint8Array([3, 4, 5, 6]).buffer);
        controller.enqueue(new Uint8Array([7]).buffer);
        controller.close();
      },
    });

    const chunks = await collectChunks(
      stream.pipeThrough(createChunkTransformStream(chunkSize)),
    );

    expect(chunks).toHaveLength(2);
    expect(Array.from(chunks[0]!)).toEqual([1, 2, 3, 4]);
    expect(Array.from(chunks[1]!)).toEqual([5, 6, 7]);
  });

  it('calls onProgress for each emitted chunk', async () => {
    const chunkSize = 3;
    const progress: number[] = [];
    const stream = new ReadableStream<ArrayBuffer>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4, 5]).buffer);
        controller.close();
      },
    });

    await collectChunks(
      stream.pipeThrough(
        createChunkTransformStream(chunkSize, (bytes) => progress.push(bytes)),
      ),
    );

    expect(progress).toEqual([3, 2]);
  });

  it('flushes remaining bytes when stream ends', async () => {
    const chunkSize = 10;
    const stream = new ReadableStream<ArrayBuffer>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]).buffer);
        controller.close();
      },
    });

    const chunks = await collectChunks(
      stream.pipeThrough(createChunkTransformStream(chunkSize)),
    );

    expect(chunks).toHaveLength(1);
    expect(Array.from(chunks[0]!)).toEqual([1, 2, 3]);
  });
});
