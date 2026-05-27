import type { HandlerContext, RemovalRecord } from '../types/index.ts';
import { THIRTY_DAYS_MS } from '../utils/timeConstants.ts';

type MinimalRedis = HandlerContext['redis'];

// Devvit Redis exposes sorted-set operations not captured in the minimal
// RedisClient interface; declare the subset we need locally.
type SortedSetRedis = MinimalRedis & {
  zAdd?: (key: string, ...members: { score: number; member: string }[]) => Promise<unknown>;
};

function removalKey(contentId: string): string {
  return `modsteward:removal:${contentId}`;
}

function idempotencyKey(contentId: string): string {
  return `modsteward:note:written:${contentId}`;
}

export async function saveRemovalRecord(
  redis: MinimalRedis,
  record: RemovalRecord
): Promise<void> {
  const expiration = new Date(Date.now() + THIRTY_DAYS_MS);
  await redis.set(removalKey(record.contentId), JSON.stringify(record), {
    expiration,
  });
  // Index by author using a sorted set (score = removedAt ms).
  // v2 key avoids WRONGTYPE collision with legacy JSON-array string keys.
  // Why sorted set: the previous JSON-array index was a non-atomic read-modify-write,
  // which silently dropped entries under rapid successive removals and broke escalation.
  try {
    const userIndexKey = `modsteward:user:removals:v2:${record.author}`;
    const redisSS = redis as SortedSetRedis;
    if (redisSS.zAdd) {
      await redisSS.zAdd(userIndexKey, { score: record.removedAt, member: record.contentId });
    }
  } catch (err) {
    console.log('ModSteward: removal index update failed for ' + record.author, err);
  }
}

export async function getRemovalRecord(
  redis: MinimalRedis,
  contentId: string
): Promise<RemovalRecord | null> {
  try {
    const value = await redis.get(removalKey(contentId));
    if (!value) return null;
    return JSON.parse(value) as RemovalRecord;
  } catch {
    return null;
  }
}

export async function setIdempotencyKey(
  redis: MinimalRedis,
  contentId: string
): Promise<void> {
  const expiration = new Date(Date.now() + THIRTY_DAYS_MS);
  await redis.set(idempotencyKey(contentId), '1', { expiration });
}

export async function hasIdempotencyKey(
  redis: MinimalRedis,
  contentId: string
): Promise<boolean> {
  try {
    const value = await redis.get(idempotencyKey(contentId));
    return value !== undefined && value !== null;
  } catch {
    return false;
  }
}
