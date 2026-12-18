const MAX_TIMEOUT_MS = 2_147_483_647;

export interface RetryOptions {
  retries: number;
  factor?: number;
  minTimeout?: number;
  maxTimeout?: number;
  randomize?: boolean;
  signal?: AbortSignal;
  onRetry?: (error: unknown, attempt: number) => void;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason ??
        new DOMException('The operation was aborted.', 'AbortError'),
    );
  }

  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(
        signal?.reason ??
          new DOMException('The operation was aborted.', 'AbortError'),
      );
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function retry<T>(
  fn: (bail: (error: Error) => void, attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const {
    retries,
    factor = 2,
    minTimeout = 1000,
    maxTimeout = Infinity,
    randomize = true,
    signal,
    onRetry,
  } = options;
  const maxRetries = retries > 0 ? retries : 0;

  for (let attempt = 0; ; attempt++) {
    let bailed = false;
    let bailError: unknown;
    let rejectOnBail: ((error: unknown) => void) | undefined;

    const bailPromise = new Promise<never>((_resolve, reject) => {
      rejectOnBail = reject;
    });
    bailPromise.catch(() => {});

    const bail = (error: Error): void => {
      if (!bailed) {
        bailed = true;
        bailError = error;
        rejectOnBail?.(error);
      }
    };

    let result: T;
    try {
      result = await Promise.race([fn(bail, attempt + 1), bailPromise]);
    } catch (error) {
      if (bailed) {
        throw bailError;
      }

      if (attempt >= maxRetries) {
        throw error;
      }

      onRetry?.(error, attempt + 1);

      const random = randomize ? Math.random() + 1 : 1;
      const delay = Math.min(
        Math.round(random * Math.max(minTimeout, 1) * factor ** attempt),
        maxTimeout,
        MAX_TIMEOUT_MS,
      );

      await sleep(delay, signal);
      continue;
    }

    if (bailed) {
      throw bailError;
    }

    return result;
  }
}
