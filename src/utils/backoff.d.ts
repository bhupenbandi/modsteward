export declare class RateLimitError extends Error {
    constructor(message: string);
}
export declare function withExponentialBackoff<T>(operation: () => Promise<T>, options?: {
    maxRetries?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
}): Promise<T>;
//# sourceMappingURL=backoff.d.ts.map