import type { HandlerContext } from '../types/index.ts';
import { SEVEN_DAYS_MS } from './timeConstants.ts';

/**
 * Fetches the number of modmail conversations involving `authorUsername`
 * in the last 7 days. Returns 0 on any error so callers are never blocked.
 *
 * Note: the modMail `after` param is a pagination cursor (conversation ID),
 * NOT a date. Date filtering is done client-side on `lastUpdated`.
 */
/**
 * Returns the number of modmail conversations involving `authorUsername` in the last 7 days.
 * @param reddit - The Reddit client from HandlerContext
 * @param authorUsername - Author to look up
 * @returns Count of conversations; 0 on any error so callers are never blocked
 * @sideeffects one Reddit API call (modMail.getConversations); no Redis writes
 */
export async function fetchRecentModmailCount(
  reddit: HandlerContext['reddit'],
  authorUsername: string
): Promise<number> {
  try {
    const cutoff = new Date(Date.now() - SEVEN_DAYS_MS);

    const result = await reddit.modMail.getConversations({
      entity: authorUsername,
      state: 'all',
      limit: 25,
    });

    const count = Object.values(result.conversations).filter(conv => {
      const withinWindow = new Date(conv.lastUpdated) >= cutoff;
      const involvesAuthor = conv.authors.some(a => a.name === authorUsername);
      return withinWindow && involvesAuthor;
    }).length;

    console.log(
      'ModSteward: modmail count for ' + authorUsername + ': ' + count
    );
    return count;
  } catch (err) {
    console.log(
      'ModSteward: modmail fetch skipped for ' + authorUsername + ' — ' +
      (err instanceof Error ? err.message : String(err))
    );
    return 0;
  }
}
