// scheduler.ts — Scheduled Actions handler
//
// Triggered by: mod menu items (post context menu) for schedule/lock, schedule/unsticky,
//   schedule/remove; and the execute_scheduled_action Devvit scheduler job
//
// Side effects (handleScheduleAction):
//   - Fetches the post title and author via reddit.getPostById
//   - Writes a ScheduledAction record to Redis
//   - Calls reddit.addModNote on the post author (SPAM_WARNING label) recording the queued action
//   - Registers an execute_scheduled_action scheduler job via context.scheduler
//   - Posts a scheduling confirmation to mod discussions via modMail
//   - Writes an audit entry to Redis (14-day TTL)
//
// Side effects (handleExecuteScheduledAction):
//   - Fetches current post state to detect if the action is already done
//   - Executes lock/unlock/remove/approve/sticky/unsticky on the post object
//   - Calls reddit.addModNote on the post author (ABUSE_WARNING label) recording the executed action
//   - Marks the ScheduledAction as executed (or skipped) in Redis
//   - Posts an execution (or skip) confirmation to mod discussions via modMail
//   - Writes an audit entry to Redis (14-day TTL)

import { randomUUID } from 'node:crypto';
import type {
  HandlerContext,
  ScheduledAction,
  ScheduleMenuEvent,
  ExecuteScheduledJobEvent,
  SchedulerClient,
} from '../types/index.ts';
import {
  saveScheduledAction,
  getScheduledAction,
  markScheduledAction,
} from '../storage/scheduledAction.ts';

type SchedulerContext = HandlerContext & { scheduler?: SchedulerClient };

const AUDIT_TTL_SECONDS = 1209600; // 14 days

// ---------------------------------------------------------------------------
// Devvit reddit action methods are not on the minimal HandlerContext type.
// Access them via this local cast.
// ---------------------------------------------------------------------------

// Fields from getPostById that we need for "already done" checks.
// The Devvit runtime returns them; HandlerContext only captures the minimal set.
// Devvit's post object exposes isLocked/isStickied/isRemoved as getter methods,
// not plain boolean properties — use locked/stickied/removed instead.
type PostWithState = {
  title: string;
  authorName: string;
  permalink: string;
  locked?: boolean;
  stickied?: boolean;
  removed?: boolean;
};

// ---------------------------------------------------------------------------
// Formatters
// ---------------------------------------------------------------------------

function humanDate(ts: number): string {
  return new Date(ts).toLocaleString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
    timeZoneName: 'short',
  });
}

function formatScheduleConfirmation(action: ScheduledAction): string {
  return [
    '**[ModSteward] Action scheduled: ' + action.postTitle + '**',
    '',
    '**Scheduled by:** u/' + action.scheduledBy,
    '**Action:** ' + action.actionType,
    '**Will execute:** ' + humanDate(action.executeAt),
  ].join('\n\n');
}

function formatExecutionConfirmation(action: ScheduledAction): string {
  return [
    '**[ModSteward] Action executed: ' + action.postTitle + '**',
    '',
    '**Scheduled by:** u/' + action.scheduledBy + ' on ' + humanDate(action.scheduledAt),
    '**Executed:** ' + humanDate(Date.now()),
  ].join('\n\n');
}

function formatScheduleNote(action: ScheduledAction): string {
  const note = `[ModSteward] Scheduled: ${action.actionType} on "${action.postTitle}" — fires ${humanDate(action.executeAt)} — queued by u/${action.scheduledBy}`;
  return note.length <= 250 ? note : note.slice(0, 247) + '...';
}

function formatExecuteNote(action: ScheduledAction): string {
  const note = `[ModSteward] Executed: ${action.actionType} on "${action.postTitle}" — scheduled by u/${action.scheduledBy} on ${humanDate(action.scheduledAt)}`;
  return note.length <= 250 ? note : note.slice(0, 247) + '...';
}

function formatSkipNotice(action: ScheduledAction, alreadyDoneState: string): string {
  return [
    '**[ModSteward] Scheduled action skipped: ' + action.postTitle + '**',
    '',
    'The post was already ' + alreadyDoneState + ' before the timer fired. No action taken.',
  ].join('\n\n');
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

async function postModDiscussionNote(
  context: SchedulerContext,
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

function generateJobId(): string {
  try {
    return randomUUID();
  } catch {
    return 'job_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9);
  }
}

// ---------------------------------------------------------------------------
// handleScheduleAction
// ---------------------------------------------------------------------------

export async function handleScheduleAction(
  event: ScheduleMenuEvent,
  context: SchedulerContext,
): Promise<void> {
  try {
    await runScheduleAction(event, context);
  } catch (err) {
    console.log('ModSteward: unhandled error in handleScheduleAction', err);
  }
}

async function runScheduleAction(
  event: ScheduleMenuEvent,
  context: SchedulerContext,
): Promise<void> {
  const { subredditName, actorName } = event;
  const postId = event.postId;

  if (!postId) {
    console.log('ModSteward: handleScheduleAction — no postId in event');
    return;
  }

  // Step 1 — fetch post to get title and author
  let postTitle = '';
  let postAuthor = '';
  try {
    const post = await context.reddit.getPostById(postId);
    postTitle = post.title;
    postAuthor = post.authorName;
  } catch (err) {
    console.log('ModSteward: handleScheduleAction — getPostById failed for ' + postId, err);
    return;
  }

  // Step 2 — parse action type and delay
  const actionType = event.actionType ?? 'lock';
  const delayMs = event.delayMs ?? 24 * 60 * 60 * 1000; // default 24h
  const now = Date.now();
  const executeAt = now + delayMs;

  // Step 3 — generate jobId and build ScheduledAction
  const jobId = generateJobId();
  const action: ScheduledAction = {
    jobId,
    postId: postId.startsWith('t3_') ? postId : 't3_' + postId,
    postTitle,
    actionType,
    scheduledBy: actorName,
    scheduledAt: now,
    executeAt,
    subredditName,
    executed: false,
    skipped: false,
  };

  // Step 4 — save to Redis
  try {
    await saveScheduledAction(context.redis, action);
  } catch (err) {
    console.log('ModSteward: handleScheduleAction — Redis save failed for ' + jobId, err);
    return;
  }

  // Step 4.5 — write mod note on post author recording the scheduled action
  if (postAuthor) {
    try {
      await context.reddit.addModNote({
        subreddit: subredditName,
        user: postAuthor,
        note: formatScheduleNote(action),
        label: 'SPAM_WARNING',
      });
      console.log('ModSteward: schedule note written for ' + postAuthor + ' (' + actionType + ' on ' + postId + ')');
    } catch (err) {
      console.log('ModSteward: handleScheduleAction — addModNote failed for ' + postAuthor, err);
    }
  }

  // Step 5 — register scheduled job
  try {
    if (context.scheduler) {
      await context.scheduler.runJob({
        name: 'execute_scheduled_action',
        data: { jobId },
        runAt: new Date(executeAt),
      });
      console.log('ModSteward: scheduled action job registered: ' + jobId + ' at ' + new Date(executeAt).toISOString());
    } else {
      console.log('ModSteward: scheduler unavailable — job not registered for ' + jobId);
    }
  } catch (err) {
    console.log('ModSteward: handleScheduleAction — scheduler.runJob failed for ' + jobId, err);
  }

  // Step 6 — post modmail confirmation
  try {
    await postModDiscussionNote(
      context,
      subredditName,
      '[ModSteward] Action scheduled: ' + postTitle,
      formatScheduleConfirmation(action),
    );
  } catch (err) {
    console.log('ModSteward: handleScheduleAction — modmail failed for ' + jobId, err);
  }

  console.log('ModSteward: action scheduled for ' + jobId + ' (' + actionType + ' on ' + postId + ' at ' + new Date(executeAt).toISOString() + ')');
}

// ---------------------------------------------------------------------------
// handleExecuteScheduledAction
// ---------------------------------------------------------------------------

export async function handleExecuteScheduledAction(
  event: ExecuteScheduledJobEvent,
  context: SchedulerContext,
): Promise<void> {
  try {
    await runExecuteScheduledAction(event, context);
  } catch (err) {
    console.log('ModSteward: unhandled error in handleExecuteScheduledAction', err);
  }
}

async function runExecuteScheduledAction(
  event: ExecuteScheduledJobEvent,
  context: SchedulerContext,
): Promise<void> {
  const { jobId } = event;

  // Step 1 — fetch ScheduledAction from Redis
  let action: ScheduledAction | null = null;
  try {
    action = await getScheduledAction(context.redis, jobId);
  } catch (err) {
    console.log('ModSteward: handleExecuteScheduledAction — Redis get failed for ' + jobId, err);
  }

  if (!action) {
    console.log('ModSteward: handleExecuteScheduledAction — no record found for jobId ' + jobId);
    return;
  }

  // Step 2 — fetch current post state
  let post: PostWithState;
  try {
    post = await context.reddit.getPostById(action.postId) as unknown as PostWithState;
  } catch (err) {
    console.log('ModSteward: handleExecuteScheduledAction — getPostById failed for ' + action.postId, err);
    return;
  }

  const isLocked = post.locked ?? false;
  const isStickied = post.stickied ?? false;
  const isRemoved = post.removed ?? false;

  // Step 3 — check if action is already done
  let alreadyDoneState: string | null = null;
  switch (action.actionType) {
    case 'unsticky':
      if (!isStickied) alreadyDoneState = 'not stickied';
      break;
    case 'lock':
      if (isLocked) alreadyDoneState = 'locked';
      break;
    case 'unlock':
      if (!isLocked) alreadyDoneState = 'not locked';
      break;
    case 'sticky':
      if (isStickied) alreadyDoneState = 'stickied';
      break;
    case 'remove':
      if (isRemoved) alreadyDoneState = 'removed';
      break;
    case 'approve':
      if (!isRemoved) alreadyDoneState = 'not removed';
      break;
  }

  if (alreadyDoneState !== null) {
    try {
      await markScheduledAction(context.redis, jobId, { skipped: true });
    } catch (err) {
      console.log('ModSteward: handleExecuteScheduledAction — markSkipped failed for ' + jobId, err);
    }
    try {
      await postModDiscussionNote(
        context,
        action.subredditName,
        '[ModSteward] Scheduled action skipped: ' + action.postTitle,
        formatSkipNotice(action, alreadyDoneState),
      );
    } catch (err) {
      console.log('ModSteward: handleExecuteScheduledAction — skip modmail failed for ' + jobId, err);
    }
    console.log('ModSteward: scheduled action skipped — already done (' + alreadyDoneState + ') for jobId ' + jobId);
    return;
  }

  // Step 4 — execute the action via the fetched post instance.
  // lock/unlock/remove/approve/sticky/unsticky are instance methods on the
  // Post object, not standalone methods on the reddit context.
  try {
    const postForAction = await context.reddit.getPostById(action.postId);
    const p = postForAction as unknown as {
      lock(): Promise<void>;
      unlock(): Promise<void>;
      remove(isSpam: boolean): Promise<void>;
      approve(): Promise<void>;
      sticky(position?: 1 | 2): Promise<void>;
      unsticky(): Promise<void>;
    };
    switch (action.actionType) {
      case 'lock':    await p.lock(); break;
      case 'unlock':  await p.unlock(); break;
      case 'remove':  await p.remove(false); break;
      case 'approve': await p.approve(); break;
      case 'sticky':  await p.sticky(1); break;
      case 'unsticky': await p.unsticky(); break;
    }
    console.log('ModSteward: executed ' + action.actionType + ' on ' + action.postId);

    // Write mod note on post author recording the executed action
    if (post.authorName) {
      try {
        await context.reddit.addModNote({
          subreddit: action.subredditName,
          user: post.authorName,
          note: formatExecuteNote(action),
          label: 'ABUSE_WARNING',
        });
        console.log('ModSteward: execution note written for ' + post.authorName + ' (' + action.actionType + ')');
      } catch (noteErr) {
        console.log('ModSteward: handleExecuteScheduledAction — addModNote failed for ' + post.authorName, noteErr);
      }
    }
  } catch (err) {
    console.log('ModSteward: handleExecuteScheduledAction — action execution failed for ' + jobId, err);
  }

  // Step 5 — mark executed
  try {
    await markScheduledAction(context.redis, jobId, { executed: true });
  } catch (err) {
    console.log('ModSteward: handleExecuteScheduledAction — markExecuted failed for ' + jobId, err);
  }

  // Step 6 — post execution confirmation
  try {
    await postModDiscussionNote(
      context,
      action.subredditName,
      '[ModSteward] Action executed: ' + action.postTitle,
      formatExecutionConfirmation(action),
    );
  } catch (err) {
    console.log('ModSteward: handleExecuteScheduledAction — modmail failed for ' + jobId, err);
  }

  // Step 7 — audit entry
  await writeAuditEntry(context.redis, 'scheduled:execute', jobId, {
    jobId,
    postId: action.postId,
    actionType: action.actionType,
    scheduledBy: action.scheduledBy,
    subredditName: action.subredditName,
    executed: true,
  });

  console.log('ModSteward: scheduled action complete for ' + jobId + ' (' + action.actionType + ' on ' + action.postId + ')');
}
