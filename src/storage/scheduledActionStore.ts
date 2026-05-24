import { randomUUID } from 'node:crypto';
import type { ScheduledActionV2, RedisClient } from '../types/index.ts';
import { FORTY_EIGHT_HOURS_MS } from '../utils/timeConstants.ts';

function recordKey(subreddit: string, id: string): string {
  return `modsteward:scheduled:v2:${subreddit}:${id}`;
}

function pendingSetKey(subreddit: string): string {
  return `modsteward:scheduled:v2:pending:${subreddit}`;
}

type SortedSetRedis = {
  zAdd?: (key: string, ...members: { score: number; member: string }[]) => Promise<unknown>;
  zRem?: (key: string, members: string[]) => Promise<unknown>;
  zRange?: (key: string, start: number | string, stop: number | string, opts?: object) => Promise<{ member: string; score: number }[]>;
};

export function newActionId(): string {
  try { return randomUUID(); } catch { return `a_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`; }
}

export async function saveScheduledActionV2(redis: RedisClient, a: ScheduledActionV2): Promise<void> {
  const expiration = new Date(a.scheduled_for + FORTY_EIGHT_HOURS_MS);
  await redis.set(recordKey(a.subreddit, a.id), JSON.stringify(a), { expiration });
  if (a.status === 'pending') {
    try {
      await (redis as unknown as SortedSetRedis).zAdd?.(pendingSetKey(a.subreddit),
        { score: a.scheduled_for, member: a.id },
      );
    } catch (err) {
      console.log('ModSteward: scheduledActionStore zAdd failed for ' + a.id, err);
    }
  }
}

export async function getScheduledActionV2(
  redis: RedisClient,
  subreddit: string,
  id: string,
): Promise<ScheduledActionV2 | null> {
  try {
    const v = await redis.get(recordKey(subreddit, id));
    return v ? (JSON.parse(v) as ScheduledActionV2) : null;
  } catch { return null; }
}

export async function listPendingActions(
  redis: RedisClient,
  subreddit: string,
): Promise<ScheduledActionV2[]> {
  let entries: { member: string; score: number }[] = [];
  try {
    entries = await (redis as unknown as SortedSetRedis).zRange?.(
      pendingSetKey(subreddit), '-inf', '+inf', { by: 'score' },
    ) ?? [];
  } catch (err) {
    console.log('ModSteward: scheduledActionStore zRange failed for ' + subreddit, err);
    return [];
  }

  const results: ScheduledActionV2[] = [];
  for (const { member: id } of entries) {
    const a = await getScheduledActionV2(redis, subreddit, id);
    if (a && a.status === 'pending') results.push(a);
  }
  return results;
}

export async function updateActionStatus(
  redis: RedisClient,
  subreddit: string,
  id: string,
  update: Partial<Pick<ScheduledActionV2, 'status' | 'scheduled_for' | 'executed_at' | 'failure_reason' | 'devvit_job_id'>>,
): Promise<ScheduledActionV2 | null> {
  const existing = await getScheduledActionV2(redis, subreddit, id);
  if (!existing) return null;

  const updated: ScheduledActionV2 = { ...existing, ...update };
  const expiration = new Date(updated.scheduled_for + FORTY_EIGHT_HOURS_MS);
  await redis.set(recordKey(subreddit, id), JSON.stringify(updated), { expiration });

  // Remove from pending set when no longer pending
  if (update.status && update.status !== 'pending') {
    try {
      await (redis as unknown as SortedSetRedis).zRem?.(pendingSetKey(subreddit), [id]);
    } catch (err) {
      console.log('ModSteward: scheduledActionStore zRem failed for ' + id, err);
    }
  }
  return updated;
}
