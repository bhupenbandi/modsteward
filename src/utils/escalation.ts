import type { RedisClient, RemovalRecord } from '../types/index.ts';
import { getRecentRemovals } from './appealContext.ts';

const ALERT_TTL_SECONDS = 172800; // 48 hours

export async function checkEscalation(
  redis: RedisClient,
  username: string,
  threshold: number = 3,
  windowDays: number = 30
): Promise<{ shouldAlert: boolean; count: number; recentRemovals: RemovalRecord[] }> {
  const recentRemovals = await getRecentRemovals(redis, username, windowDays);
  const count = recentRemovals.length;

  if (count < threshold) {
    return { shouldAlert: false, count, recentRemovals: [] };
  }

  try {
    const alertKey = `modsteward:escalation:alerted:${username}`;
    const alreadyAlerted = await redis.get(alertKey);
    if (alreadyAlerted) {
      return { shouldAlert: false, count, recentRemovals: [] };
    }
    const expiration = new Date(Date.now() + ALERT_TTL_SECONDS * 1000);
    await redis.set(alertKey, '1', { expiration });
  } catch (err) {
    console.log('ModSteward: escalation alert key check failed', err);
    return { shouldAlert: false, count, recentRemovals: [] };
  }

  return { shouldAlert: true, count, recentRemovals };
}

export function formatEscalationAlert(
  username: string,
  count: number,
  recentRemovals: RemovalRecord[]
): string {
  const top5 = recentRemovals.slice(0, 5);
  const list = top5.map(r => {
    const date = new Date(r.removedAt).toLocaleDateString('en-US');
    const rule = r.citedRule || 'no rule cited';
    return `- ${date} by u/${r.removedBy} — ${rule} — ${r.permalink}`;
  }).join('\n');

  return [
    '**[ModSteward] Repeat Offender Alert**',
    `u/${username} has been removed ${count} times in the last 30 days.`,
    '',
    'Recent removals:',
    list,
    '',
    'Consider escalated action: temporary ban, probation, or manual review.',
  ].join('\n');
}
