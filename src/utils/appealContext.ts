import type { RedisClient, RemovalRecord } from '../types/index.ts';

const NO_BODY_MSG = 'No body captured — link post or content deleted before capture.';

export async function getRecentRemovals(
  redis: RedisClient,
  username: string,
  limitDays: number = 30
): Promise<RemovalRecord[]> {
  const results: RemovalRecord[] = [];
  try {
    const cutoff = Date.now() - (limitDays * 24 * 60 * 60 * 1000);
    const userIndexKey = `modsteward:user:removals:${username}`;
    const indexRaw = await redis.get(userIndexKey);
    const contentIds = indexRaw ? (JSON.parse(indexRaw) as string[]) : [];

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
