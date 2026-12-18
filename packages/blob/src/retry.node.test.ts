import { retry } from './retry';

describe('retry', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns the result on the first attempt without retrying', async () => {
    const onRetry = jest.fn();
    const fn = jest.fn().mockResolvedValue('ok');

    await expect(retry(fn, { retries: 3, onRetry })).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith(expect.any(Function), 1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('retries failed attempts with exponential backoff until success', async () => {
    const onRetry = jest.fn();
    let calls = 0;
    const fn = jest.fn(async () => {
      calls++;
      if (calls < 3) {
        throw new Error(`fail-${calls}`);
      }
      return 'recovered';
    });

    const promise = retry(fn, {
      retries: 3,
      minTimeout: 100,
      factor: 2,
      randomize: false,
      onRetry,
    });

    // Attempt 1 fails immediately, schedules 100ms delay
    await jest.advanceTimersByTimeAsync(0);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenLastCalledWith(expect.any(Error), 1);

    await jest.advanceTimersByTimeAsync(99);
    expect(fn).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(1);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledTimes(2);

    // Attempt 2 schedules 200ms delay (100 * 2^1)
    await jest.advanceTimersByTimeAsync(199);
    expect(fn).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(1);
    await expect(promise).resolves.toBe('recovered');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('caps backoff delay at maxTimeout', async () => {
    let calls = 0;
    const fn = jest.fn(async () => {
      calls++;
      if (calls < 3) {
        throw new Error('fail');
      }
      return 'ok';
    });

    const promise = retry(fn, {
      retries: 3,
      minTimeout: 100,
      maxTimeout: 150,
      factor: 10,
      randomize: false,
    });

    await jest.advanceTimersByTimeAsync(100);
    expect(fn).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(150);
    await expect(promise).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('rejects once retries are exhausted', async () => {
    const onRetry = jest.fn();
    const fn = jest.fn(async () => {
      throw new Error('persistent failure');
    });

    const promise = retry(fn, {
      retries: 2,
      minTimeout: 50,
      randomize: false,
      onRetry,
    });
    const assertion = expect(promise).rejects.toThrow('persistent failure');

    await jest.runAllTimersAsync();
    await assertion;
    expect(fn).toHaveBeenCalledTimes(3);
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  it('stops immediately when bail is called, even before fn settles', async () => {
    const onRetry = jest.fn();
    const fn = jest.fn(async (bail: (error: Error) => void) => {
      bail(new Error('fatal'));
      await new Promise(() => {});
    });

    await expect(retry(fn, { retries: 5, onRetry })).rejects.toThrow('fatal');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('cancels backoff sleep immediately when signal aborts', async () => {
    const controller = new AbortController();
    const fn = jest.fn(async () => {
      throw new Error('transient');
    });

    const promise = retry(fn, {
      retries: 5,
      minTimeout: 60_000,
      randomize: false,
      signal: controller.signal,
    });
    const assertion = expect(promise).rejects.toThrow();

    await jest.advanceTimersByTimeAsync(0);
    expect(fn).toHaveBeenCalledTimes(1);

    controller.abort();
    await assertion;
    expect(fn).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each([
    0,
    -1,
    Number.NaN,
  ])('performs a single attempt with no retries when retries is %s', async (retries) => {
    const onRetry = jest.fn();
    const fn = jest.fn(async () => {
      throw new Error('boom');
    });

    await expect(retry(fn, { retries, onRetry })).rejects.toThrow('boom');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
  });
});
