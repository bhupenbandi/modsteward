import { withExponentialBackoff } from './backoff';

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('withExponentialBackoff', () => {
  it('succeeds immediately when operation succeeds on first attempt', async () => {
    const op = jest.fn().mockResolvedValue('ok');
    const result = await withExponentialBackoff(op);
    expect(result).toBe('ok');
    expect(op).toHaveBeenCalledTimes(1);
  });

  it('retries on failure and succeeds on second attempt', async () => {
    const err = new Error('fail');
    const op = jest
      .fn()
      .mockRejectedValueOnce(err)
      .mockResolvedValue('ok');

    const promise = withExponentialBackoff(op, {
      baseDelayMs: 100,
      maxDelayMs: 10000,
      maxRetries: 3,
    });
    await jest.runAllTimersAsync();
    const result = await promise;
    expect(result).toBe('ok');
    expect(op).toHaveBeenCalledTimes(2);
  });

  it('retries on failure and succeeds on third attempt', async () => {
    const err = new Error('fail');
    const op = jest
      .fn()
      .mockRejectedValueOnce(err)
      .mockRejectedValueOnce(err)
      .mockResolvedValue('ok');

    const promise = withExponentialBackoff(op, {
      baseDelayMs: 100,
      maxDelayMs: 10000,
      maxRetries: 3,
    });
    await jest.runAllTimersAsync();
    const result = await promise;
    expect(result).toBe('ok');
    expect(op).toHaveBeenCalledTimes(3);
  });

  it('throws after maxRetries failures', async () => {
    const err = new Error('persistent failure');
    const op = jest.fn().mockRejectedValue(err);

    const promise = withExponentialBackoff(op, {
      baseDelayMs: 100,
      maxDelayMs: 10000,
      maxRetries: 3,
    });
    // Attach rejection handler BEFORE advancing timers to avoid unhandled-rejection
    const rejection = expect(promise).rejects.toThrow('persistent failure');
    await jest.runAllTimersAsync();
    await rejection;
  });

  it('calls operation maxRetries + 1 times on full failure', async () => {
    const err = new Error('fail');
    const op = jest.fn().mockRejectedValue(err);

    const promise = withExponentialBackoff(op, {
      baseDelayMs: 100,
      maxDelayMs: 10000,
      maxRetries: 3,
    });
    // Attach rejection handler immediately
    const settled = promise.catch(() => undefined);
    await jest.runAllTimersAsync();
    await settled;
    expect(op).toHaveBeenCalledTimes(4); // maxRetries + 1
  });

  it('caps delay at maxDelayMs', async () => {
    const err = new Error('fail');
    const op = jest.fn().mockRejectedValue(err);
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');

    const promise = withExponentialBackoff(op, {
      baseDelayMs: 5000,
      maxDelayMs: 8000,
      maxRetries: 3,
    });
    const settled = promise.catch(() => undefined);
    await jest.runAllTimersAsync();
    await settled;

    // Each delay arg should be <= maxDelayMs + 200 (jitter)
    for (const call of setTimeoutSpy.mock.calls) {
      const delay = call[1] as number;
      expect(delay).toBeLessThanOrEqual(8200);
    }
  });
});
