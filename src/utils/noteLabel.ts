import type { RedisClient } from '../types/index.ts';
import { getRecentRemovals } from './appealContext.ts';

/**
 * Selects the appropriate Reddit mod note label for a user based on their recent removal history.
 * @param redis - Redis client for fetching removal records
 * @param username - The author whose history to evaluate
 * @returns SPAM_WARNING (first offence), ABUSE_WARNING (second), or BOT_BAN (third+)
 * @sideeffects reads Redis (no writes)
 */
export async function determineNoteLabel(
  redis: RedisClient,
  username: string
): Promise<'SPAM_WARNING' | 'ABUSE_WARNING' | 'BOT_BAN'> {
  const prior = await getRecentRemovals(redis, username, 30);
  const count = prior.length;
  if (count <= 1) return 'SPAM_WARNING';
  if (count === 2) return 'ABUSE_WARNING';
  // BOT_BAN is Reddit's maximum-severity native mod note label. We use it as the third tier of
  // escalation; semantically it's a stretch, but no alternative native label conveys
  // "severe repeat offender."
  return 'BOT_BAN';
}
