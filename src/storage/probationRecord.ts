import type { HandlerContext, ProbationRecord } from '../types/index.ts';

type ProbationRedis = HandlerContext['redis'];

// Devvit Redis exposes sorted-set operations not captured in the minimal
// RedisClient type. Access them via this local cast so that handler code
// and tests stay fully typed everywhere else.
type SortedSetRedis = {
  zAdd?: (key: string, ...members: { score: number; member: string }[]) => Promise<unknown>;
  zRem?: (key: string, members: string[]) => Promise<unknown>;
};

function probationKey(subredditName: string, username: string): string {
  return `modsteward:probation:${subredditName}:${username}`;
}

function activeSetKey(subredditName: string): string {
  return `modsteward:probation:active:${subredditName}`;
}

// Grace period added to the Redis TTL beyond expiresAt. The probation_expiry
// scheduler job fires at expiresAt; without a buffer, Redis can expire the key
// at the exact same millisecond the job runs, causing getProbationRecord to
// return null and the expiry handler to skip silently.
const RECORD_TTL_GRACE_MS = 60 * 60 * 1000; // 1 hour

export async function saveProbationRecord(
  redis: ProbationRedis,
  record: ProbationRecord,
): Promise<void> {
  const expiration = new Date(record.expiresAt + RECORD_TTL_GRACE_MS);
  await redis.set(
    probationKey(record.subredditName, record.username),
    JSON.stringify(record),
    { expiration },
  );
  try {
    await (redis as unknown as SortedSetRedis).zAdd?.(activeSetKey(record.subredditName),
      { score: record.expiresAt, member: record.username },
    );
  } catch (err) {
    console.log('ModSteward: failed to update probation active set', err);
  }
}

export async function getProbationRecord(
  redis: ProbationRedis,
  subredditName: string,
  username: string,
): Promise<ProbationRecord | null> {
  try {
    const value = await redis.get(probationKey(subredditName, username));
    if (!value) return null;
    return JSON.parse(value) as ProbationRecord;
  } catch {
    return null;
  }
}

export async function removeProbationRecord(
  redis: ProbationRedis,
  subredditName: string,
  username: string,
): Promise<void> {
  try {
    await (redis as unknown as SortedSetRedis).zRem?.(activeSetKey(subredditName), [username]);
  } catch (err) {
    console.log('ModSteward: failed to remove from probation active set', err);
  }
}
