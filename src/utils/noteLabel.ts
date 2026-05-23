import type { RedisClient } from '../types/index.ts';
import { getRecentRemovals } from './appealContext.ts';

export async function determineNoteLabel(
  redis: RedisClient,
  username: string
): Promise<'SPAM_WARNING' | 'ABUSE_WARNING' | 'BOT_BAN'> {
  const prior = await getRecentRemovals(redis, username, 30);
  const count = prior.length;
  if (count <= 1) return 'SPAM_WARNING';
  if (count === 2) return 'ABUSE_WARNING';
  return 'BOT_BAN';
}
