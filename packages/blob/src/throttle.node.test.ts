import { throttle } from './throttle';

describe('throttle', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(0);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('invokes immediately on the leading edge even when Date.now() < wait, and schedules the trailing call', () => {
    const fn = jest.fn();
    const throttled = throttle(fn, 100);

    throttled('first');
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenLastCalledWith('first');

    jest.advanceTimersByTime(30);
    throttled('second');
    jest.advanceTimersByTime(30);
    throttled('third');
    expect(fn).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(39);
    expect(fn).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(fn).toHaveBeenLastCalledWith('third');
  });

  it('invokes immediately again after the wait window has elapsed', () => {
    const fn = jest.fn();
    const throttled = throttle(fn, 100);

    throttled(1);
    expect(fn).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(100);
    throttled(2);
    expect(fn).toHaveBeenCalledTimes(2);
    expect(fn).toHaveBeenLastCalledWith(2);
  });

  it('preserves this binding and cancels pending trailing calls', () => {
    const seen: { ctx: unknown; val: string }[] = [];
    const obj = {
      id: 42,
      run: throttle(function (this: unknown, val: string) {
        seen.push({ ctx: this, val });
      }, 100),
    };

    obj.run('a');
    obj.run('b');
    obj.run.cancel();

    jest.advanceTimersByTime(200);
    expect(seen).toEqual([{ ctx: obj, val: 'a' }]);
  });
});
