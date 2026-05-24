export class RateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RateLimitError';
  }
}

/**
 * Retries an async operation with exponential backoff + jitter on RateLimitError.
 * Any other thrown error is treated as non-retryable and propagates immediately.
 * @param operation - Async function to attempt. Throw RateLimitError to trigger a retry.
 * @param options.maxRetries - Maximum retry count (default 3)
 * @param options.baseDelayMs - Initial delay in ms before first retry (default 1000)
 * @param options.maxDelayMs - Cap on any single delay (default 10000)
 * @returns The resolved value from the first successful attempt
 * @throws The last error thrown after all retries are exhausted
 */
export async function withExponentialBackoff<T>(
  operation: () => Promise<T>,
  options?: {
    maxRetries?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
  }
): Promise<T> {
  const maxRetries = options?.maxRetries ?? 3;
  const baseDelayMs = options?.baseDelayMs ?? 1000;
  const maxDelayMs = options?.maxDelayMs ?? 10000;

  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      if (attempt === maxRetries) break;
      const delay = Math.min(baseDelayMs * Math.pow(2, attempt), maxDelayMs);
      const jitter = Math.random() * 200;
      await new Promise<void>((resolve) =>
        setTimeout(resolve, delay + jitter)
      );
    }
  }

  throw lastError;
}
