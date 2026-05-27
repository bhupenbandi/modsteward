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

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const SEVEN_DAYS_MS = 7 * ONE_DAY_MS;

function snippet(body: string | null | undefined, max: number = 140): string {
  if (!body) return '(no body captured)';
  const trimmed = body.replace(/\s+/g, ' ').trim();
  if (!trimmed) return '(no body captured)';
  return trimmed.length > max ? trimmed.slice(0, max) + '…' : trimmed;
}

/**
 * Formats a mod-discussion modmail body announcing a repeat-offender alert.
 * Provides time-window breakdown, content-type breakdown, moderators involved,
 * and body snippets from the 3 most recent removals so the on-call mod has
 * enough context to act without needing to dig through Redis or the mod log.
 * @param username - The flagged user
 * @param count - Total removal count within the window
 * @param recentRemovals - The matching RemovalRecord entries (sorted newest-first)
 * @returns Markdown string ready to post as a modmail body
 */
export function formatEscalationAlert(
  username: string,
  count: number,
  recentRemovals: RemovalRecord[]
): string {
  const now = Date.now();
  const last24h = recentRemovals.filter(r => now - r.removedAt < ONE_DAY_MS).length;
  const last7d  = recentRemovals.filter(r => now - r.removedAt < SEVEN_DAYS_MS).length;
  const posts    = recentRemovals.filter(r => r.contentType === 'post').length;
  const comments = recentRemovals.filter(r => r.contentType === 'comment').length;
  const distinctMods = Array.from(new Set(recentRemovals.map(r => r.removedBy))).filter(Boolean);
  const modmailSignal = recentRemovals[0]?.recentModmailCount ?? 0;

  const recentList = recentRemovals.slice(0, 5).map(r => {
    const date = new Date(r.removedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const rule = r.citedRule || 'no rule cited';
    const type = r.contentType === 'post' ? 'post' : 'comment';
    return `- ${date} · ${type} · removed by u/${r.removedBy} · ${rule} · ${r.permalink}`;
  }).join('\n');

  const samples = recentRemovals.slice(0, 3).map(r => {
    const date = new Date(r.removedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const title = r.title ? `"${r.title}"` : `(${r.contentType})`;
    return `> **${date} — ${title}**\n> ${snippet(r.body)}`;
  }).join('\n>\n');

  const modList = distinctMods.length
    ? distinctMods.slice(0, 5).map(m => 'u/' + m).join(', ')
    : '(unknown)';

  return [
    '**[ModSteward] Repeat Offender Alert — u/' + username + '**',
    '',
    'u/' + username + ' has crossed the removal threshold.',
    '',
    '**Pattern**',
    '- Last 24 hours: **' + last24h + '** removal' + (last24h === 1 ? '' : 's'),
    '- Last 7 days: **' + last7d + '** removal' + (last7d === 1 ? '' : 's'),
    '- Last 30 days: **' + count + '** removal' + (count === 1 ? '' : 's') + ' (' + posts + ' post' + (posts === 1 ? '' : 's') + ', ' + comments + ' comment' + (comments === 1 ? '' : 's') + ')',
    '- Moderators involved: ' + modList,
    modmailSignal > 0 ? '- Recent modmail activity from this user: **' + modmailSignal + '** conversation' + (modmailSignal === 1 ? '' : 's') + ' in the last 7 days' : '- No recent modmail from this user',
    '',
    '**Recent removals**',
    recentList,
    '',
    '**Content samples (3 most recent)**',
    samples,
    '',
    "This pattern crossed the team's escalation threshold. Recommended next steps are at the team's discretion — common responses include probation, manual review, or direct outreach to the user.",
    '',
  ].join('\n');
}
