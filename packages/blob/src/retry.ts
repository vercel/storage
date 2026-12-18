export interface RetryOptions {
  retries: number;
  factor?: number;
  minTimeout?: number;
  maxTimeout?: number;
  randomize?: boolean;
  onRetry?: (error: unknown, attempt: number) => void;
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
    onRetry,
  } = options;
  const maxRetries = retries > 0 ? retries : 0;

  for (let attempt = 0; ; attempt++) {
    let bailed = false;
    let bailError: unknown;

    const bail = (error: Error): void => {
      bailed = true;
      bailError = error;
    };

    try {
      const result = await fn(bail, attempt + 1);
      if (bailed) {
        throw bailError;
      }
      return result;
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
      );

      await new Promise<void>((resolve) => {
        setTimeout(resolve, delay);
      });
    }
  }
}
