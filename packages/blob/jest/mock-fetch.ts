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

async function consumeBody(
  body: BodyInit | null | undefined,
): Promise<unknown> {
  if (body == null || typeof body === 'string') {
    return body;
  }
  if (body instanceof ReadableStream) {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value instanceof Uint8Array) {
        chunks.push(value);
      } else if (value instanceof ArrayBuffer) {
        chunks.push(new Uint8Array(value));
      }
    }
    const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged);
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
    if (init?.signal?.aborted) {
      throw new DOMException('This operation was aborted', 'AbortError');
    }

    const urlStr =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const url = new URL(urlStr);
    const path = `${url.pathname}${url.search}`;
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = normalizeHeaders(init?.headers);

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
    const body = await consumeBody(init?.body);

    if (init?.signal?.aborted) {
      throw new DOMException('This operation was aborted', 'AbortError');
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
