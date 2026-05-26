// removalScribe.ts — Removal Scribe handler
//
// Triggered by: onModAction (Devvit trigger)
// Fires on: every "removelink" and "removecomment" mod action
//
// Side effects:
//   - Writes a RemovalRecord to Redis (30-day TTL)
//   - Sets a per-content idempotency key in Redis to prevent duplicate notes
//   - Calls reddit.addModNote with a formatted summary and a severity label
//   - If the user crosses ESCALATION_THRESHOLD removals in ESCALATION_WINDOW_DAYS,
//     opens a mod-discussion modmail and sets a 48-hour dedup key in Redis
//   - Writes an audit entry to Redis (14-day TTL)

import type { ModAction } from '@devvit/protos';

const ESCALATION_THRESHOLD = 3;
const ESCALATION_WINDOW_DAYS = 30;
import {
  hasIdempotencyKey,
  saveRemovalRecord,
  setIdempotencyKey,
} from '../storage/removalRecord.ts';
import type {
  HandlerContext,
  ModStewardSettings,
  RemovalRecord,
} from '../types/index.ts';
import { withExponentialBackoff, RateLimitError } from '../utils/backoff.ts';
import { formatRemovalNote } from '../utils/noteFormatter.ts';
import { fetchRecentModmailCount } from '../utils/modmailCount.ts';
import { determineNoteLabel } from '../utils/noteLabel.ts';
import { checkEscalation, formatEscalationAlert } from '../utils/escalation.ts';

export async function handleRemovalScribe(
  event: ModAction,
  context: HandlerContext,
  appSettings?: Partial<ModStewardSettings>,
): Promise<void> {
  try {
    await run(event, context, appSettings);
  } catch (err) {
    console.log('ModSteward: unhandled error in handler', err);
  }
}

async function run(
  event: ModAction,
  context: HandlerContext,
  appSettings?: Partial<ModStewardSettings>,
): Promise<void> {
  const action = event.action;
  if (action !== 'removelink' && action !== 'removecomment') return;

  if (appSettings?.removalScribeEnabled === false) {
    console.log('ModSteward: Removal Scribe disabled by settings; skipping');
    return;
  }

  // Step 1 — idempotency
  const isPost = action === 'removelink';
  const rawId = isPost ? event.targetPost?.id : event.targetComment?.id;
  if (!rawId) {
    console.log('ModSteward: missing target id, skipping');
    return;
  }
  // Proto IDs may already carry the full-name prefix (e.g. "t3_abc123"); don't double it.
  const contentId = isPost
    ? rawId.startsWith('t3_') ? rawId : `t3_${rawId}`
    : rawId.startsWith('t1_') ? rawId : `t1_${rawId}`;

  try {
    const already = await hasIdempotencyKey(context.redis, contentId);
    if (already) {
      console.log(`ModSteward: already handled ${contentId}, skipping`);
      return;
    }
  } catch (err) {
    console.log('ModSteward: idempotency check failed', err);
  }

  // Step 2 — fetch content
  let title: string | null = null;
  let body = '';
  let author = '';
  let permalink = '';

  try {
    if (isPost) {
      const post = await context.reddit.getPostById(rawId);
      title = post.title;
      body = post.body ?? '';
      author = post.authorName;
      permalink = post.permalink;
    } else {
      const comment = await context.reddit.getCommentById(rawId);
      body = comment.body;
      author = comment.authorName;
      permalink = comment.permalink;
    }
  } catch (err) {
    console.log(`ModSteward: failed to fetch content for ${contentId}`, err);
    return;
  }

  // STEP 2.5 — fetch recent modmail count for coordination signal
  const recentModmailCount = await fetchRecentModmailCount(
    context.reddit,
    author
  );

  // Step 3 — build record
  const record: RemovalRecord = {
    contentId,
    contentType: isPost ? 'post' : 'comment',
    title,
    body: appSettings?.includeBodyInNote === false ? '(body excluded per subreddit settings)' : body,
    author,
    removedBy: event.moderator?.name ?? 'unknown',
    removedAt: Date.now(),
    // KNOWN LIMITATION: Reddit's ModAction event payload does not expose the removal reason label.
    // citedRule will remain null until Devvit surfaces it (no public ETA).
    // formatRemovalNote handles null gracefully: omits the rule clause entirely.
    citedRule: null,
    subredditName: event.subreddit?.name ?? '',
    noteWritten: false,
    permalink,
    recentModmailCount,
  };

  // Step 4 — save to Redis
  try {
    await saveRemovalRecord(context.redis, record);
  } catch (err) {
    console.log(`ModSteward: Redis save failed for ${contentId}`, err);
  }

  // Step 5 — write mod note
  let dynamicLabel: 'SPAM_WARNING' | 'ABUSE_WARNING' | 'BOT_BAN' = 'ABUSE_WARNING';
  try {
    dynamicLabel = await determineNoteLabel(context.redis, record.author);
  } catch (err) {
    console.log(`ModSteward: determineNoteLabel failed for ${record.author}, using fallback`, err);
  }

  try {
    const formattedNote = formatRemovalNote(record);
    await withExponentialBackoff(async () => {
      try {
        await context.reddit.addModNote({
          subreddit: record.subredditName,
          user: record.author,
          note: formattedNote,
          label: dynamicLabel,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/429|rate limit/i.test(msg)) throw new RateLimitError(msg);
        console.log(`ModSteward: addModNote non-retryable error for ${contentId}`, err);
      }
    });
    record.noteWritten = true;
    try {
      await setIdempotencyKey(context.redis, contentId);
    } catch (err) {
      console.log(`ModSteward: setIdempotencyKey failed for ${contentId}`, err);
    }
    console.log(`ModSteward: note written for ${contentId}`);
  } catch {
    console.log(`ModSteward: failed to write note for ${contentId} after retries`);
  }

  // Step 6 — update Redis with noteWritten flag
  if (record.noteWritten) {
    try {
      await saveRemovalRecord(context.redis, record);
    } catch (err) {
      console.log(`ModSteward: Redis update failed for ${contentId}`, err);
    }
  }

  // STEP 6.5 — check for escalation and alert if threshold met
  try {
    const { shouldAlert, count, recentRemovals } = await checkEscalation(
      context.redis,
      record.author,
      ESCALATION_THRESHOLD,
      ESCALATION_WINDOW_DAYS
    );
    if (shouldAlert) {
      console.log('ModSteward: escalation alert for ' + record.author);
      try {
        const alertBody = formatEscalationAlert(record.author, count, recentRemovals);
        if (context.reddit.modMail.createConversation) {
          await context.reddit.modMail.createConversation({
            subredditName: record.subredditName,
            subject: '[ModSteward] Repeat Offender Alert: u/' + record.author,
            body: alertBody,
            isAuthorHidden: true,
            to: record.removedBy,
          });
          console.log('ModSteward: escalation alert posted to mod discussions for ' + record.author);
        } else {
          console.log('ModSteward: createConversation unavailable, escalation alert skipped for ' + record.author);
        }
      } catch (err) {
        console.log('ModSteward: escalation alert modmail failed', err);
      }
    }
  } catch (error) {
    console.log('ModSteward: escalation check failed', error);
  }

  // Step 7 — audit log
  try {
    const outcome = record.noteWritten ? 'success' : 'error';
    const auditKey = `modsteward:audit:${Date.now()}:removal:${contentId}`;
    const auditVal = JSON.stringify({
      contentId,
      author: record.author,
      removedBy: record.removedBy,
      outcome,
      timestamp: record.removedAt,
    });
    const expiration = new Date(Date.now() + 1209600 * 1000);
    await context.redis.set(auditKey, auditVal, { expiration });
  } catch (err) {
    console.log(`ModSteward: audit log failed for ${contentId}`, err);
  }
}
