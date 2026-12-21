export interface MockRequest {
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

export interface InterceptOptions {
  path: string | ((path: string) => boolean);
  method: string;
  headers?: Record<string, string>;
}

export interface ReplyOptions {
  headers?: Record<string, string>;
}

type ReplyBodyCallback = (req: MockRequest) => unknown;
type ReplyBody =
  | ReplyBodyCallback
  | Record<string, unknown>
  | unknown[]
  | string
  | number
  | boolean
  | null
  | undefined;

interface InterceptRule {
  origin: string;
  options: InterceptOptions;
  status: number;
  body: ReplyBody;
  replyOptions?: ReplyOptions;
}

export interface Interceptable {
  intercept(options: InterceptOptions): {
    reply(
      status: number,
      body: ReplyBodyCallback,
      replyOptions?: ReplyOptions,
    ): void;
    reply(
      status: number,
      body: Exclude<ReplyBody, ReplyBodyCallback>,
      replyOptions?: ReplyOptions,
    ): void;
  };
}

function normalizeHeaders(headers?: HeadersInit): Record<string, string> {
  const result: Record<string, string> = {};
  if (!headers) {
    return result;
  }
  const h = new Headers(headers);
  h.forEach((value, key) => {
    result[key.toLowerCase()] = value;
  });
  return result;
}

function getAbortError(signal: AbortSignal): unknown {
  return (
    signal.reason ??
    new DOMException('This operation was aborted', 'AbortError')
  );
}

function isStreamBody(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) {
    return false;
  }
  return (
    typeof (body as ReadableStream).getReader === 'function' ||
    typeof (body as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function'
  );
}

function toUint8Array(chunk: unknown): Uint8Array {
  if (typeof chunk === 'string') {
    return new TextEncoder().encode(chunk);
  }
  if (chunk instanceof Uint8Array) {
    return chunk;
  }
  if (ArrayBuffer.isView(chunk)) {
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  if (
    chunk instanceof ArrayBuffer ||
    Object.prototype.toString.call(chunk) === '[object ArrayBuffer]'
  ) {
    return new Uint8Array(chunk as ArrayBuffer);
  }
  return new TextEncoder().encode(String(chunk));
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function raceWithAbort<T>(
  promise: Promise<T>,
  signal?: AbortSignal | null,
): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    throw getAbortError(signal);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(getAbortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

async function consumeBody(
  body: BodyInit | null | undefined,
  signal?: AbortSignal | null,
): Promise<unknown> {
  if (body == null || typeof body === 'string') {
    return body;
  }
  if (typeof (body as ReadableStream).getReader === 'function') {
    const reader = (body as ReadableStream).getReader();
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { value, done } = await raceWithAbort(reader.read(), signal);
      if (done) break;
      chunks.push(toUint8Array(value));
    }
    return new TextDecoder().decode(concatUint8Arrays(chunks));
  }
  if (
    typeof (body as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function'
  ) {
    const iterator = (body as AsyncIterable<unknown>)[Symbol.asyncIterator]();
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { value, done } = await raceWithAbort(iterator.next(), signal);
      if (done) break;
      chunks.push(toUint8Array(value));
    }
    return new TextDecoder().decode(concatUint8Arrays(chunks));
  }
  if (typeof (body as Blob).text === 'function') {
    return raceWithAbort((body as Blob).text(), signal);
  }
  if (
    ArrayBuffer.isView(body) ||
    body instanceof ArrayBuffer ||
    Object.prototype.toString.call(body) === '[object ArrayBuffer]'
  ) {
    return new TextDecoder().decode(toUint8Array(body));
  }
  return body;
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

export class MockAgent {
  private readonly rules: InterceptRule[] = [];

  disableNetConnect(): void {
    // Net connect is always disabled when installed via setGlobalDispatcher.
  }

  get(origin: string): Interceptable {
    const normalizedOrigin = new URL(origin).origin;
    return {
      intercept: (options: InterceptOptions) => ({
        reply: (
          status: number,
          body: ReplyBody,
          replyOptions?: ReplyOptions,
        ) => {
          this.rules.push({
            origin: normalizedOrigin,
            options,
            status,
            body,
            replyOptions,
          });
        },
      }),
    };
  }

  async dispatch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const requestInput = input instanceof Request ? input : undefined;
    const signal = init?.signal ?? requestInput?.signal;
    if (signal?.aborted) {
      throw getAbortError(signal);
    }

    const rawBody = init?.body !== undefined ? init.body : requestInput?.body;
    if (
      init?.body !== undefined &&
      isStreamBody(init.body) &&
      (init as { duplex?: string }).duplex !== 'half'
    ) {
      throw new TypeError(
        'RequestInit: duplex option is required when sending a body.',
      );
    }

    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const url = new URL(urlStr);
    const path = `${url.pathname}${url.search}`;
    const method = (
      init?.method ??
      requestInput?.method ??
      'GET'
    ).toUpperCase();
    const headers = normalizeHeaders(init?.headers ?? requestInput?.headers);

    const ruleIndex = this.rules.findIndex((rule) => {
      if (rule.origin !== url.origin) {
        return false;
      }
      if (rule.options.method.toUpperCase() !== method) {
        return false;
      }
      const pathMatches =
        typeof rule.options.path === 'function'
          ? rule.options.path(path)
          : rule.options.path === path;
      if (!pathMatches) {
        return false;
      }
      if (rule.options.headers) {
        for (const [k, v] of Object.entries(rule.options.headers)) {
          if (headers[k.toLowerCase()] !== v) {
            return false;
          }
        }
      }
      return true;
    });

    if (ruleIndex === -1) {
      throw new TypeError(
        `MockAgent: no intercept matched ${method} ${urlStr}`,
      );
    }

    const [rule] = this.rules.splice(ruleIndex, 1);
    const body = await consumeBody(rawBody, signal);

    if (signal?.aborted) {
      throw getAbortError(signal);
    }

    const rawReply =
      typeof rule!.body === 'function'
        ? (rule!.body as (req: MockRequest) => unknown)({
            path,
            headers,
            body,
          })
        : rule!.body;

    const responseHeaders = new Headers(rule!.replyOptions?.headers);

    if (NULL_BODY_STATUSES.has(rule!.status)) {
      return new Response(null, {
        status: rule!.status,
        headers: responseHeaders,
      });
    }

    let responseBody: BodyInit | null;
    if (typeof rawReply === 'string') {
      responseBody = rawReply;
    } else if (rawReply === undefined) {
      responseBody = null;
    } else {
      responseBody = JSON.stringify(rawReply);
      if (!responseHeaders.has('content-type')) {
        responseHeaders.set('content-type', 'application/json');
      }
    }

    return new Response(responseBody, {
      status: rule!.status,
      headers: responseHeaders,
    });
  }
}

export function setGlobalDispatcher(agent: MockAgent): void {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    agent.dispatch(input, init)) as typeof fetch;
}
