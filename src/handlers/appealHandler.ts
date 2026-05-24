// appealHandler.ts — Appeal Context handler
//
// Triggered by: onModMail (Devvit trigger)
// Fires on: every incoming modmail message
//
// Filters to user-initiated conversations only (skips mod-to-mod threads).
// When the messaging user has recent removals on record, replies to the
// conversation with an internal modmail note summarising the most recent removal.
//
// Side effects:
//   - Reads RemovalRecord index from Redis
//   - Sets a per-conversation idempotency key in Redis (7-day TTL) to prevent duplicate replies
//   - Calls modMail.reply (or replyToConversation fallback) with an internal note

import type { HandlerContext, ModMail } from '../types/index.ts';
import { getRecentRemovals, formatAppealContext } from '../utils/appealContext.ts';
import { SEVEN_DAYS_MS } from '../utils/timeConstants.ts';

export async function handleAppealContext(
  event: ModMail,
  context: HandlerContext
): Promise<void> {
  try {
    // STEP 1 — filter for user-to-subreddit conversations (skip mod-to-mod)
    if (event.messageAuthorType !== 'ParticipatingAs_PARTICIPANT_USER') return;
    if (!event.conversationId) return;
    const username = event.messageAuthor?.name;
    if (!username) return;

    // STEP 2 — check for recent removals
    let removals;
    try {
      removals = await getRecentRemovals(context.redis, username, 30);
    } catch {
      return;
    }
    if (!removals.length) return;

    // STEP 3 — take most recent only
    const mostRecent = removals[0];
    if (!mostRecent) return;

    // STEP 4 — idempotency
    const idempKey = `modsteward:appeal:posted:${event.conversationId}`;
    try {
      const alreadyPosted = await context.redis.get(idempKey);
      if (alreadyPosted) return;
      const expiration = new Date(Date.now() + SEVEN_DAYS_MS);
      await context.redis.set(idempKey, '1', { expiration });
    } catch {
      return;
    }

    // STEP 5 — format and post context note
    try {
      const noteBody = formatAppealContext(mostRecent);
      // Try modMail.reply() (Reddit API standard, exposed by PRAW)
      if (context.reddit.modMail.reply) {
        await context.reddit.modMail.reply({
          conversationId: event.conversationId,
          body: noteBody,
          isInternal: true,
        });
        console.log('ModSteward: appeal context posted for ' + username);
      } else if (context.reddit.modMail.replyToConversation) {
        // Fallback to old name
        await context.reddit.modMail.replyToConversation({
          conversationId: event.conversationId,
          body: noteBody,
          isInternal: true,
        });
        console.log('ModSteward: appeal context posted for ' + username);
      } else {
        console.log('ModSteward: appeal context note body (reply method unavailable):', noteBody);
      }
    } catch (err) {
      console.log('ModSteward: appeal context post failed', err);
    }
  } catch (err) {
    console.log('ModSteward: unhandled error in appealHandler', err);
  }
}
