import type { HandlerContext, RemovalRecord } from '../types/index.ts';
type MinimalRedis = HandlerContext['redis'];
export declare function saveRemovalRecord(redis: MinimalRedis, record: RemovalRecord): Promise<void>;
export declare function getRemovalRecord(redis: MinimalRedis, contentId: string): Promise<RemovalRecord | null>;
export declare function setIdempotencyKey(redis: MinimalRedis, contentId: string): Promise<void>;
export declare function hasIdempotencyKey(redis: MinimalRedis, contentId: string): Promise<boolean>;
export {};
//# sourceMappingURL=removalRecord.d.ts.map