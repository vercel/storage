export type ThrottledFunction<TArgs extends unknown[]> = ((
  ...args: TArgs
) => void) & {
  cancel: () => void;
};

export function throttle<TArgs extends unknown[]>(
  fn: (...args: TArgs) => void,
  wait: number,
): ThrottledFunction<TArgs> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let lastCallTime = -Infinity;

  function throttled(this: unknown, ...args: TArgs): void {
    clearTimeout(timeoutId);

    const now = Date.now();
    const delayForNextCall = wait - (now - lastCallTime);

    if (delayForNextCall <= 0) {
      lastCallTime = now;
      timeoutId = undefined;
      fn.apply(this, args);
    } else {
      timeoutId = setTimeout(() => {
        lastCallTime = Date.now();
        timeoutId = undefined;
        fn.apply(this, args);
      }, delayForNextCall);
    }
  }

  throttled.cancel = (): void => {
    clearTimeout(timeoutId);
    timeoutId = undefined;
  };

  return throttled;
}
