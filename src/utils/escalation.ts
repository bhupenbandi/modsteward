import type { RedisClient, RemovalRecord } from '../types/index.ts';
import { getRecentRemovals } from './appealContext.ts';
import { FORTY_EIGHT_HOURS_MS } from './timeConstants.ts';

/**
 * Checks whether a user has crossed the removal threshold and fires an escalation alert.
 * De-duplicates alerts per user with a 48-hour Redis TTL key so mods aren't spammed.
 * @param redis - Redis client
 * @param username - Author to evaluate
 * @param threshold - Removal count that triggers an alert (default 3)
 * @param windowDays - How far back to look (default 30 days)
 * @returns shouldAlert, the removal count, and the matching records if alerting
 * @sideeffects writes a dedup key to Redis on first alert
 */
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
    const expiration = new Date(Date.now() + FORTY_EIGHT_HOURS_MS);
    await redis.set(alertKey, '1', { expiration });
  } catch (err) {
    console.log('ModSteward: escalation alert key check failed', err);
    return { shouldAlert: false, count, recentRemovals: [] };
  }

  return { shouldAlert: true, count, recentRemovals };
}

/**
 * Formats a mod-discussion modmail body announcing a repeat-offender alert.
 * @param username - The flagged user
 * @param count - Total removal count within the window
 * @param recentRemovals - The matching RemovalRecord entries (up to 5 shown)
 * @returns Markdown string ready to post as a modmail body
 */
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
