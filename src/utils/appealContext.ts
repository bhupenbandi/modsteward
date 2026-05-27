import type { RedisClient, RemovalRecord } from '../types/index.ts';

const NO_BODY_MSG = 'No body captured — link post or content deleted before capture.';

type SortedSetEntry = { score: number; member: string };
type SortedSetRedis = RedisClient & {
  zRange?: (key: string, start: string, stop: string, opts?: object) => Promise<Array<string | SortedSetEntry>>;
};

/**
 * Fetches RemovalRecords for a user within the given look-back window.
 * Reads the user's removal-ID sorted set, then fetches each record individually.
 * @param redis - Redis client
 * @param username - Author to look up
 * @param limitDays - How far back to look (default 30 days)
 * @returns Records sorted newest-first; empty array on any error
 * @sideeffects reads Redis only
 */
export async function getRecentRemovals(
  redis: RedisClient,
  username: string,
  limitDays: number = 30
): Promise<RemovalRecord[]> {
  const results: RemovalRecord[] = [];
  try {
    const cutoff = Date.now() - (limitDays * 24 * 60 * 60 * 1000);
    const userIndexKey = `modsteward:user:removals:v2:${username}`;
    const redisSS = redis as SortedSetRedis;
    let contentIds: string[] = [];
    if (redisSS.zRange) {
      // Devvit's zRange returns {score, member} objects; normalize to string members.
      // Fetch the full set; the per-record cutoff filter below enforces the time window.
      const raw = await redisSS.zRange(userIndexKey, '-inf', '+inf', { by: 'score' }) ?? [];
      contentIds = raw.map(entry => typeof entry === 'string' ? entry : entry.member);
    }

    for (const contentId of contentIds) {
      try {
        const recordKey = `modsteward:removal:${contentId}`;
        const raw = await redis.get(recordKey);
        if (!raw) continue;
        const record = JSON.parse(raw) as RemovalRecord;
        if (record.removedAt >= cutoff) {
          results.push(record);
        }
      } catch {
        // skip unparseable records
      }
    }
  } catch {
    return [];
  }
  results.sort((a, b) => b.removedAt - a.removedAt);
  return results;
}

/**
 * Formats a single RemovalRecord into a Markdown modmail body for an appeal reply.
 * Shows content type, removal date, moderator, and a 300-char body snippet.
 * @param record - The removal to summarise
 * @returns Markdown string ready to post as an internal modmail note
 */
export function formatAppealContext(record: RemovalRecord): string {
  const contentType = record.contentType === 'post' ? 'Post' : 'Comment';
  const humanDate = new Date(record.removedAt).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
  const isUrl = /^https?:\/\/\S+$/.test(record.body.trim());
  const bodySnippet = (!record.body || isUrl)
    ? NO_BODY_MSG
    : record.body.slice(0, 300);

  return [
    '**[ModSteward] Appeal Context — Recent Removal**',
    `${contentType} removed: ${humanDate}`,
    `Removed by: u/${record.removedBy}`,
    '',
    'Original content:',
    `> ${bodySnippet}`,
    '',
    record.permalink,
  ].join('\n');
}
