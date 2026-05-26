// probationBot.ts — Probation Bot handler
//
// Triggered by: mod menu items (post and comment context menus) and the
//   probation_expiry Devvit scheduler job
//
// Side effects (handleStartProbation):
//   - Writes a ProbationRecord (v1) and a Probation entry (v2) to Redis
//   - Regenerates the AutoMod wiki sentinel block via automodRegenerate.ts
//   - On wiki failure: 3 retries, then posts a failover modmail to mod discussions
//   - Calls reddit.addModNote with a probation-opening note
//   - Registers a probation_expiry scheduler job via context.scheduler
//   - Posts a probation-start summary to mod discussions via modMail
//   - Writes an audit entry to Redis (14-day TTL)
//
// Side effects (handleProbationExpiry):
//   - Expires all active v2 Probation records for the user in Redis
//   - Regenerates the AutoMod wiki sentinel block (same retry + failover path)
//   - Calls reddit.addModNote with a probation-closing note
//   - Posts a probation-end summary to mod discussions via modMail
//   - Removes the v1 ProbationRecord from Redis
//   - Writes an audit entry to Redis (14-day TTL)

import type {
  HandlerContext,
  ProbationMenuEvent,
  ProbationExpiryJobEvent,
  ProbationRecord,
  SchedulerClient,
} from '../types/index.ts';
import type { AutoModWikiClient } from '../utils/automodEditor.ts';
import { regenerateAutoModBlock } from '../utils/automodRegenerate.ts';
import {
  saveProbationRecord,
  getProbationRecord,
  removeProbationRecord,
} from '../storage/probationRecord.ts';
import { saveProbation, newProbationId, findActiveProbationByUsername, updateProbationStatus } from '../storage/probationStore.ts';

type ProbationContext = HandlerContext & { scheduler?: SchedulerClient; wikiClient: AutoModWikiClient };

async function runSideEffect(label: string, fn: () => Promise<void>): Promise<void> {
  try { await fn(); }
  catch (e) { console.error(`ModSteward side-effect failed [${label}]`, e); }
}

const DEFAULT_DURATION_DAYS = 14;
const AUDIT_TTL_SECONDS = 1209600; // 14 days

// ---------------------------------------------------------------------------
// Note and modmail formatters
// ---------------------------------------------------------------------------

function formatProbationOpeningNote(record: ProbationRecord): string {
  const startDate = new Date(record.startedAt).toLocaleString('en-US', { month: 'short', day: 'numeric' });
  const parts: string[] = [`Probation: ${record.durationDays}d · by u/${record.startedBy} · ${startDate}`];
  if (record.linkedPermalink) parts.push(`see ${record.linkedPermalink}`);
  return parts.join('. ').slice(0, 250);
}

function formatProbationClosingNote(record: ProbationRecord): string {
  const startDate = new Date(record.startedAt).toLocaleString('en-US', { month: 'short', day: 'numeric' });
  const parts: string[] = ['Probation ended'];
  if (record.extended) {
    const totalDays = Math.round((record.expiresAt - record.startedAt) / (24 * 60 * 60 * 1000));
    parts.push(`started ${startDate} by u/${record.startedBy}. ${totalDays} days, extended`);
  } else {
    parts.push(`started ${startDate} by u/${record.startedBy}. ${record.durationDays} days`);
  }
  return parts.join('. ').slice(0, 250);
}

function formatProbationStartModmail(record: ProbationRecord): string {
  const expDate = new Date(record.expiresAt).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
  const startDate = new Date(record.startedAt).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
  const extendedNote = record.extended ? '\n(This is an extension of a previous probation period.)' : '';
  return [
    '[ModSteward] Probation Started: u/' + record.username,
    '',
    'u/' + record.username + ' has been placed on ' + record.durationDays + '-day AutoMod probation.',
    '',
    'Started: ' + startDate,
    'Expires: ' + expDate,
    'Started by: u/' + record.startedBy,
    'Reason: ' + (record.reason ?? 'None provided'),
    'Linked content: ' + record.linkedPermalink,
    extendedNote,
    '',
    'AutoMod will filter all posts and comments from this user until probation expires. The filter will be removed automatically.',
  ].filter(line => line !== undefined).join('\n');
}

function formatProbationExpiryModmail(record: ProbationRecord): string {
  const expDate = new Date(record.expiresAt).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
  const startDate = new Date(record.startedAt).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
  return [
    '[ModSteward] Probation Ended: u/' + record.username,
    '',
    'The ' + record.durationDays + '-day probation for u/' + record.username + ' has ended.',
    '',
    'Probation started: ' + startDate,
    'Expires: ' + expDate,
    'Started by: u/' + record.startedBy,
    '',
    'AutoMod filter has been removed. The user can post and comment normally again.',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

async function postModDiscussionNote(
  context: HandlerContext,
  subredditName: string,
  subject: string,
  body: string,
): Promise<void> {
  if (context.reddit.modMail.createConversation) {
    await context.reddit.modMail.createConversation({
      subredditName,
      subject,
      body,
      isAuthorHidden: true,
      to: null as unknown as string, // Devvit mod-discussions: no specific recipient
    });
  } else {
    console.log('ModSteward: createConversation unavailable, modmail skipped — ' + subject);
  }
}

async function writeAuditEntry(
  redis: HandlerContext['redis'],
  event: string,
  id: string,
  data: Record<string, unknown>,
): Promise<void> {
  try {
    const auditKey = `modsteward:audit:${Date.now()}:${event}:${id}`;
    const expiration = new Date(Date.now() + AUDIT_TTL_SECONDS * 1000);
    await redis.set(auditKey, JSON.stringify({ ...data, timestamp: Date.now() }), { expiration });
  } catch (err) {
    console.log('ModSteward: audit log failed for ' + id, err);
  }
}

// ---------------------------------------------------------------------------
// AutoMod wiki helpers — failover modmail on edit failure
// ---------------------------------------------------------------------------

async function postAutoModFailoverNote(
  context: ProbationContext,
  subredditName: string,
  username: string,
  operation: 'add' | 'remove',
  err: unknown,
): Promise<void> {
  const errMsg = err instanceof Error ? err.message : String(err);
  const verb = operation === 'add' ? 'add u/' + username + ' to' : 'remove u/' + username + ' from';
  const body = [
    '**ModSteward: AutoMod update failed**',
    'Could not ' + verb + ' the AutoMod probation block.',
    '',
    'Please update the AutoMod config manually:',
    '- Wiki: r/' + subredditName + '/wiki/config/automoderator',
    '- Action needed: ' + verb + ' the **### MODSTEWARD PROBATION** block',
    '',
    'Error: ' + errMsg,
  ].join('\n');
  await writeAuditEntry(context.redis, 'automod_update_failed', username, {
    username, subredditName, operation, error: errMsg,
  });
  await postModDiscussionNote(
    context, subredditName,
    '[ModSteward] AutoMod update failed for u/' + username, body,
  );
}

async function regenOrNotify(
  context: ProbationContext,
  subredditName: string,
  username: string,
  operation: 'add' | 'remove',
): Promise<void> {
  try {
    await regenerateAutoModBlock(context.redis, context.wikiClient, subredditName);
  } catch (err) {
    console.log('ModSteward: wiki regen failed for ' + username + ' (' + operation + ')', err);
    await runSideEffect('automod-failover', () =>
      postAutoModFailoverNote(context, subredditName, username, operation, err),
    );
  }
}

async function regenWithRetryOrNotify(
  context: ProbationContext,
  subredditName: string,
  username: string,
  operation: 'add' | 'remove',
): Promise<void> {
  const MAX_ATTEMPTS = 3;
  // 10s interval (reduced from spec's 30s to stay inside Devvit job timeout budget)
  const DELAY_MS = 10_000;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      await regenerateAutoModBlock(context.redis, context.wikiClient, subredditName);
      return;
    } catch (err) {
      lastErr = err;
      console.log('ModSteward: wiki regen attempt ' + attempt + '/' + MAX_ATTEMPTS + ' failed for ' + username, err);
      if (attempt < MAX_ATTEMPTS) {
        await new Promise<void>(resolve => setTimeout(resolve, DELAY_MS));
      }
    }
  }
  await runSideEffect('automod-failover', () =>
    postAutoModFailoverNote(context, subredditName, username, operation, lastErr),
  );
}

// ---------------------------------------------------------------------------
// handleStartProbation
// ---------------------------------------------------------------------------

export async function handleStartProbation(
  event: ProbationMenuEvent,
  context: ProbationContext,
): Promise<void> {
  try {
    await runStartProbation(event, context);
  } catch (err) {
    console.log('ModSteward: unhandled error in handleStartProbation', err);
  }
}

async function runStartProbation(
  event: ProbationMenuEvent,
  context: ProbationContext,
): Promise<void> {
  const { subredditName, actorName } = event;
  const durationDays = event.durationDays ?? DEFAULT_DURATION_DAYS;
  const reason = event.reason ?? null;

  // Step 1 — resolve the target username from the linked post or comment
  let username = '';
  let linkedContentId = '';
  let linkedPermalink = '';

  try {
    if (event.commentId) {
      const comment = await context.reddit.getCommentById(event.commentId);
      username = comment.authorName;
      linkedContentId = event.commentId.startsWith('t1_') ? event.commentId : 't1_' + event.commentId;
      linkedPermalink = comment.permalink;
    } else if (event.postId) {
      const post = await context.reddit.getPostById(event.postId);
      username = post.authorName;
      linkedContentId = event.postId.startsWith('t3_') ? event.postId : 't3_' + event.postId;
      linkedPermalink = post.permalink;
    } else {
      console.log('ModSteward: handleStartProbation — no postId or commentId in event');
      return;
    }
  } catch (err) {
    console.log('ModSteward: handleStartProbation — failed to fetch linked content', err);
    return;
  }

  if (!username) {
    console.log('ModSteward: handleStartProbation — could not resolve author username');
    return;
  }

  // Step 2 — check for existing probation (for extension)
  let existingRecord: ProbationRecord | null = null;
  try {
    existingRecord = await getProbationRecord(context.redis, subredditName, username);
  } catch (err) {
    console.log('ModSteward: handleStartProbation — Redis get failed for ' + username, err);
  }

  // Step 3 — build ProbationRecord
  const now = Date.now();
  const expiresAt = now + (event.expiresInMs ?? durationDays * 24 * 60 * 60 * 1000);

  let record: ProbationRecord;
  if (existingRecord) {
    record = {
      ...existingRecord,
      expiresAt,
      durationDays,
      reason: reason ?? existingRecord.reason,
      extended: true,
      previousExpiresAt: existingRecord.expiresAt,
    };
    console.log('ModSteward: extending probation for ' + username + ' on r/' + subredditName);
  } else {
    record = {
      username,
      startedBy: actorName,
      startedAt: now,
      expiresAt,
      durationDays,
      reason,
      linkedContentId,
      linkedPermalink,
      subredditName,
      extended: false,
      previousExpiresAt: null,
    };
  }

  // Step 4 — save to Redis (v1 record + v2 store).
  // regenerateAutoModBlock reads from the v2 store (probationStore), so both
  // must be written before step 5 or the AutoMod block will miss this user.
  try {
    await saveProbationRecord(context.redis, record);
  } catch (err) {
    console.log('ModSteward: handleStartProbation — Redis save failed for ' + username, err);
    return;
  }
  try {
    // Expire any existing active v2 records for this user before creating a new
    // one. Without this, repeated probations accumulate duplicate active records
    // and the AutoMod block lists the user multiple times.
    const existingV2 = await findActiveProbationByUsername(context.redis, subredditName, username);
    if (existingV2) {
      await updateProbationStatus(context.redis, subredditName, existingV2.id, { status: 'expired' });
    }
    await saveProbation(context.redis, {
      id: newProbationId(),
      subreddit: subredditName,
      user_id: username,
      username_snapshot: username,
      started_at: record.startedAt,
      expires_at: record.expiresAt,
      original_duration_days: record.durationDays,
      reason: record.reason,
      started_by: record.startedBy,
      status: 'active',
      linked_content_url: record.linkedPermalink ?? null,
      parent_probation_id: existingV2?.id ?? null,
      devvit_job_id: null,
    });
  } catch (err) {
    console.log('ModSteward: handleStartProbation — v2 store save failed for ' + username, err);
    // Non-fatal: v1 record is saved; AutoMod regen will fail gracefully
  }

  // Step 5 — regenerate AutoMod sentinel block; modmail failover on failure
  await regenOrNotify(context, subredditName, username, 'add');

  // Step 6 — write opening mod note
  try {
    await context.reddit.addModNote({
      subreddit: subredditName,
      user: username,
      note: formatProbationOpeningNote(record),
      label: 'SPAM_WARNING',
    });
    console.log('ModSteward: probation opening note written for ' + username);
  } catch (err) {
    console.log('ModSteward: handleStartProbation — addModNote failed for ' + username, err);
  }

  // Step 7 — register scheduled expiry job
  try {
    if (context.scheduler) {
      await context.scheduler.runJob({
        name: 'probation_expiry',
        data: { username, subredditName },
        runAt: new Date(record.expiresAt),
      });
      console.log('ModSteward: probation expiry job registered for ' + username + ' at ' + new Date(record.expiresAt).toISOString());
    } else {
      console.log('ModSteward: scheduler unavailable — expiry job not registered for ' + username);
    }
  } catch (err) {
    console.log('ModSteward: handleStartProbation — scheduler.runJob failed for ' + username, err);
  }

  // Step 8 — post modmail confirmation
  try {
    await postModDiscussionNote(
      context,
      subredditName,
      '[ModSteward] Probation Started: u/' + username,
      formatProbationStartModmail(record),
    );
  } catch (err) {
    console.log('ModSteward: handleStartProbation — modmail confirmation failed for ' + username, err);
  }

  // Step 9 — audit log
  await writeAuditEntry(context.redis, 'probation:start', username, {
    username,
    startedBy: record.startedBy,
    durationDays,
    expiresAt: record.expiresAt,
    extended: record.extended,
    subredditName,
  });

  console.log('ModSteward: probation started for ' + username + ' on r/' + subredditName + ' (' + durationDays + 'd)');
}

// ---------------------------------------------------------------------------
// handleProbationExpiry
// ---------------------------------------------------------------------------

export async function handleProbationExpiry(
  event: ProbationExpiryJobEvent,
  context: ProbationContext,
): Promise<void> {
  try {
    await runProbationExpiry(event, context);
  } catch (err) {
    console.log('ModSteward: unhandled error in handleProbationExpiry', err);
  }
}

async function runProbationExpiry(
  event: ProbationExpiryJobEvent,
  context: ProbationContext,
): Promise<void> {
  const { username, subredditName } = event;

  // Step 1 — fetch ProbationRecord from Redis
  let record: ProbationRecord | null = null;
  try {
    record = await getProbationRecord(context.redis, subredditName, username);
  } catch (err) {
    console.log('ModSteward: handleProbationExpiry — Redis get failed for ' + username, err);
  }

  if (!record) {
    console.log('ModSteward: handleProbationExpiry — no record found for ' + username + ' on r/' + subredditName + ', skipping');
    return;
  }

  // Step 2 — expire ALL active v2 records for this user BEFORE regenerating
  // AutoMod. regenerateAutoModBlock reads listActiveProbations (v2, status='active')
  // to build the block. Any remaining active record keeps the user in AutoMod.
  // We expire all of them so the regen produces an empty list and removes the block.
  try {
    let expired = 0;
    let v2record = await findActiveProbationByUsername(context.redis, subredditName, username);
    while (v2record) {
      await updateProbationStatus(context.redis, subredditName, v2record.id, { status: 'expired' });
      expired++;
      v2record = await findActiveProbationByUsername(context.redis, subredditName, username);
    }
    console.log('ModSteward: v2 probation records expired for ' + username + ' (' + expired + ' record(s))');
  } catch (err) {
    console.log('ModSteward: handleProbationExpiry — v2 store expiry failed for ' + username, err);
    // Non-fatal: regen will still run; user may remain in AutoMod until next write
  }

  // Step 3 — regenerate AutoMod sentinel block; 3 retries then modmail failover
  await regenWithRetryOrNotify(context, subredditName, username, 'remove');

  // Step 4 — write closing mod note
  try {
    await context.reddit.addModNote({
      subreddit: subredditName,
      user: username,
      note: formatProbationClosingNote(record),
      label: 'SPAM_WARNING',
    });
    console.log('ModSteward: probation closing note written for ' + username);
  } catch (err) {
    console.log('ModSteward: handleProbationExpiry — addModNote failed for ' + username, err);
  }

  // Step 5 — post expiry confirmation
  try {
    await postModDiscussionNote(
      context,
      subredditName,
      '[ModSteward] Probation Ended: u/' + username,
      formatProbationExpiryModmail(record),
    );
  } catch (err) {
    console.log('ModSteward: handleProbationExpiry — modmail confirmation failed for ' + username, err);
  }

  // Step 6 — remove v1 record from Redis + sorted set
  await removeProbationRecord(context.redis, subredditName, username);

  // Step 7 — audit log
  await writeAuditEntry(context.redis, 'probation:expiry', username, {
    username,
    startedBy: record.startedBy,
    durationDays: record.durationDays,
    expiresAt: record.expiresAt,
    subredditName,
  });

  console.log('ModSteward: probation expired for ' + username + ' on r/' + subredditName);
}
