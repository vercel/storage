export function throttle<TArgs extends unknown[]>(
  fn: (...args: TArgs) => void,
  wait: number,
): (...args: TArgs) => void {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  let lastCallTime = 0;

  return (...args: TArgs) => {
    clearTimeout(timeoutId);

    const now = Date.now();
    const delayForNextCall = wait - (now - lastCallTime);

    if (delayForNextCall <= 0) {
      lastCallTime = now;
      fn(...args);
    } else {
      timeoutId = setTimeout(() => {
        lastCallTime = Date.now();
        fn(...args);
      }, delayForNextCall);
    }
  };
}
