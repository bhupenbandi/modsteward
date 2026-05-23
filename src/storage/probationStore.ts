import { randomUUID } from 'node:crypto';
import type { Probation, ProbationStatus, RedisClient } from '../types/index.ts';

// Key patterns
function recordKey(subreddit: string, id: string): string {
  return `modsteward:probation:v2:${subreddit}:${id}`;
}

function activeSetKey(subreddit: string): string {
  return `modsteward:probation:v2:active:${subreddit}`;
}

type SortedSetRedis = {
  zAdd?: (key: string, ...members: { score: number; member: string }[]) => Promise<unknown>;
  zRem?: (key: string, members: string[]) => Promise<unknown>;
  zRange?: (key: string, start: number | string, stop: number | string, opts?: object) => Promise<{ member: string; score: number }[]>;
};

export function newProbationId(): string {
  try { return randomUUID(); } catch { return `p_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`; }
}

export async function saveProbation(redis: RedisClient, p: Probation): Promise<void> {
  await redis.set(recordKey(p.subreddit, p.id), JSON.stringify(p));
  if (p.status === 'active') {
    try {
      await (redis as unknown as SortedSetRedis).zAdd?.(activeSetKey(p.subreddit),
        { score: p.expires_at, member: p.id },
      );
    } catch (err) {
      console.log('ModSteward probationStore: zAdd failed for ' + p.id, err);
    }
  }
}

export async function getProbation(
  redis: RedisClient,
  subreddit: string,
  id: string,
): Promise<Probation | null> {
  try {
    const v = await redis.get(recordKey(subreddit, id));
    return v ? (JSON.parse(v) as Probation) : null;
  } catch { return null; }
}

export async function listActiveProbations(
  redis: RedisClient,
  subreddit: string,
): Promise<Probation[]> {
  let entries: { member: string; score: number }[] = [];
  try {
    entries = await (redis as unknown as SortedSetRedis).zRange?.(
      activeSetKey(subreddit), '-inf', '+inf', { by: 'score' },
    ) ?? [];
  } catch (err) {
    console.log('ModSteward probationStore: zRange failed for ' + subreddit, err);
    return [];
  }

  const results: Probation[] = [];
  for (const { member: id } of entries) {
    const p = await getProbation(redis, subreddit, id);
    if (p && p.status === 'active') results.push(p);
  }
  return results;
}

export async function updateProbationStatus(
  redis: RedisClient,
  subreddit: string,
  id: string,
  update: Partial<Pick<Probation, 'status' | 'expires_at' | 'reason'>>,
): Promise<Probation | null> {
  const existing = await getProbation(redis, subreddit, id);
  if (!existing) return null;
  const updated: Probation = { ...existing, ...update };
  await redis.set(recordKey(subreddit, id), JSON.stringify(updated));

  // Remove from active set if no longer active
  if (update.status && update.status !== 'active') {
    try {
      await (redis as unknown as SortedSetRedis).zRem?.(activeSetKey(subreddit), [id]);
    } catch (err) {
      console.log('ModSteward probationStore: zRem failed for ' + id, err);
    }
  }
  return updated;
}

export async function findActiveProbationByUsername(
  redis: RedisClient,
  subreddit: string,
  username: string,
): Promise<Probation | null> {
  const active = await listActiveProbations(redis, subreddit);
  return active.find(p => p.username_snapshot === username) ?? null;
}

// Extend: creates a new Probation with parent_probation_id pointing to the old one,
// marks the old one status=extended. Returns the new record.
export async function extendProbation(
  redis: RedisClient,
  subreddit: string,
  existingId: string,
  extendDays: number,
  extendedBy: string,
): Promise<{ prior: Probation; next: Probation } | null> {
  const prior = await getProbation(redis, subreddit, existingId);
  if (!prior) return null;

  const now = Date.now();
  const newExpiresAt = prior.expires_at + extendDays * 24 * 60 * 60 * 1000;

  const next: Probation = {
    ...prior,
    id: newProbationId(),
    started_at: now,
    expires_at: newExpiresAt,
    original_duration_days: extendDays,
    started_by: extendedBy,
    status: 'active',
    parent_probation_id: prior.id,
    devvit_job_id: null,
  };

  // Mark prior as extended and remove from active set before saving next
  const updatedPrior = { ...prior, status: 'extended' as ProbationStatus };
  await redis.set(recordKey(subreddit, prior.id), JSON.stringify(updatedPrior));
  try {
    await (redis as unknown as SortedSetRedis).zRem?.(activeSetKey(subreddit), [prior.id]);
  } catch { /* best effort */ }

  await saveProbation(redis, next);
  return { prior: updatedPrior, next };
}
