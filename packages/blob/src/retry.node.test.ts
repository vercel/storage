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
    await Promise.resolve();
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

  it('stops immediately when bail is called', async () => {
    const onRetry = jest.fn();
    const fn = jest.fn(async (bail: (error: Error) => void) => {
      bail(new Error('fatal'));
    });

    await expect(retry(fn, { retries: 5, onRetry })).rejects.toThrow('fatal');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(onRetry).not.toHaveBeenCalled();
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
