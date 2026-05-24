import type { HandlerContext, ScheduledAction } from '../types/index.ts';
import { FORTY_EIGHT_HOURS_MS } from '../utils/timeConstants.ts';

type ScheduledRedis = HandlerContext['redis'];

// Devvit Redis sorted-set operations are not on the minimal RedisClient type.
type SortedSetRedis = {
  zAdd?: (key: string, ...members: { score: number; member: string }[]) => Promise<unknown>;
  zRem?: (key: string, members: string[]) => Promise<unknown>;
};

function scheduledKey(jobId: string): string {
  return `modsteward:scheduled:${jobId}`;
}

function indexKey(subredditName: string): string {
  return `modsteward:scheduled:index:${subredditName}`;
}

export async function saveScheduledAction(
  redis: ScheduledRedis,
  action: ScheduledAction,
): Promise<void> {
  const expiration = new Date(action.executeAt + FORTY_EIGHT_HOURS_MS);
  await redis.set(scheduledKey(action.jobId), JSON.stringify(action), { expiration });
  try {
    await (redis as unknown as SortedSetRedis).zAdd?.(indexKey(action.subredditName),
      { score: action.executeAt, member: action.jobId },
    );
  } catch (err) {
    console.log('ModSteward: failed to update scheduled action index', err);
  }
}

export async function getScheduledAction(
  redis: ScheduledRedis,
  jobId: string,
): Promise<ScheduledAction | null> {
  try {
    const value = await redis.get(scheduledKey(jobId));
    if (!value) return null;
    return JSON.parse(value) as ScheduledAction;
  } catch {
    return null;
  }
}

export async function markScheduledAction(
  redis: ScheduledRedis,
  jobId: string,
  update: { executed?: boolean; skipped?: boolean },
): Promise<void> {
  try {
    const key = scheduledKey(jobId);
    const value = await redis.get(key);
    if (!value) return;
    const action = JSON.parse(value) as ScheduledAction;
    const updated: ScheduledAction = { ...action, ...update };
    const expiration = new Date(action.executeAt + FORTY_EIGHT_HOURS_MS);
    await redis.set(key, JSON.stringify(updated), { expiration });
  } catch (err) {
    console.log('ModSteward: markScheduledAction failed for ' + jobId, err);
  }
}
