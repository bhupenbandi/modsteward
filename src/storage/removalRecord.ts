import type { HandlerContext, RemovalRecord } from '../types/index.ts';
import { THIRTY_DAYS_MS } from '../utils/timeConstants.ts';

type MinimalRedis = HandlerContext['redis'];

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
  // Index by author for appeal context lookup
  try {
    const userIndexKey = `modsteward:user:removals:${record.author}`;
    await redis.set(userIndexKey, JSON.stringify([
      ...(JSON.parse(await redis.get(userIndexKey) || '[]') as string[]),
      record.contentId,
    ]), { expiration });
  } catch {
    // Index update failure doesn't block the primary save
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
