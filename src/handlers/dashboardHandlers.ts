import { randomUUID } from 'node:crypto';
import type { RedisClient, Probation, ScheduledActionV2, ActionType, SchedulerClient } from '../types/index.ts';
import type { AutoModWikiClient } from '../utils/automodEditor.ts';
import { regenerateAutoModBlock } from '../utils/automodRegenerate.ts';
import {
  saveProbation,
  listActiveProbations,
  updateProbationStatus,
  extendProbation,
  newProbationId,
} from '../storage/probationStore.ts';
import {
  saveScheduledActionV2,
  getScheduledActionV2,
  listPendingActions,
  updateActionStatus,
  newActionId,
} from '../storage/scheduledActionStore.ts';
import type {
  ProbationCreateRequest,
  ProbationPatchRequest,
  ScheduledCreateRequest,
  ScheduledPatchRequest,
  ScheduledExecuteRequest,
  DashboardResult,
  MeResponse,
  ProbationListResponse,
  ProbationCreateResponse,
  ProbationPatchResponse,
  ScheduledListResponse,
  ScheduledCreateResponse,
  ScheduledPatchResponse,
  ScheduledExecuteResponse,
} from '../shared/api.ts';

// ---------------------------------------------------------------------------
// Stubbable interfaces
// ---------------------------------------------------------------------------

export interface ModDiscussionsClient {
  post(subreddit: string, body: string): Promise<void>;
}

export interface RedditActionClient {
  lockPost?(id: string): Promise<void>;
  unlockPost?(id: string): Promise<void>;
  removePost?(id: string): Promise<void>;
  approvePost?(id: string): Promise<void>;
  stickyPost?(id: string): Promise<void>;
  unstickyPost?(id: string): Promise<void>;
  markNsfw?(id: string): Promise<void>;
  markSpoiler?(id: string): Promise<void>;
  addModNote?(opts: { subreddit: string; user: string; note: string; label?: string }): Promise<void>;
}

export interface DashboardCtx {
  redis: RedisClient;
  currentUser: { id: string; name: string };
  wikiClient: AutoModWikiClient;
  modDiscussions: ModDiscussionsClient;
  scheduler: SchedulerClient;
  reddit: RedditActionClient;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function ok<T>(data: T): DashboardResult<T> {
  return { ok: true, data };
}

function err(code: string, message: string): DashboardResult<never> {
  return { ok: false, error: { code, message } };
}

function newId(): string {
  try { return randomUUID(); } catch { return `id_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`; }
}

async function runSideEffect(label: string, fn: () => Promise<void>): Promise<void> {
  try { await fn(); }
  catch (e) { console.error(`ModSteward side-effect failed [${label}]`, e); }
}

function formatProbationNote(p: Probation): string {
  const exp = new Date(p.expires_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const base = `[ModSteward] Probation: ${p.original_duration_days}d — by u/${p.started_by} — expires ${exp}`;
  const suffix = p.reason ? ` | ${p.reason}` : '';
  return (base + suffix).slice(0, 250);
}

function dashboardDeepLink(subreddit: string, fragment: string): string {
  return `[View in dashboard](https://www.reddit.com/r/${subreddit}#${fragment})`;
}

// ---------------------------------------------------------------------------
// Me
// ---------------------------------------------------------------------------

export async function handleMe(ismod: boolean): Promise<MeResponse> {
  return ok({ role: ismod ? 'moderator' : 'viewer' });
}

// ---------------------------------------------------------------------------
// Probation handlers
// ---------------------------------------------------------------------------

export async function handleProbationList(
  ctx: DashboardCtx,
  subreddit: string,
): Promise<ProbationListResponse> {
  const probations = await listActiveProbations(ctx.redis, subreddit);
  return ok({ probations });
}

export async function handleProbationCreate(
  ctx: DashboardCtx,
  req: ProbationCreateRequest,
): Promise<ProbationCreateResponse> {
  const now = Date.now();
  const probation: Probation = {
    id: newProbationId(),
    subreddit: req.subreddit,
    user_id: req.user_id,
    username_snapshot: req.username_snapshot,
    started_at: now,
    expires_at: now + req.duration_days * 24 * 60 * 60 * 1000,
    original_duration_days: req.duration_days,
    reason: req.reason ?? null,
    started_by: ctx.currentUser.name,
    status: 'active',
    linked_content_url: req.linked_content_url ?? null,
    parent_probation_id: null,
    devvit_job_id: null,
  };

  // Primary store write — propagate failure
  await saveProbation(ctx.redis, probation);

  const body = [
    `[ModSteward] Probation started: u/${probation.username_snapshot}`,
    `Duration: ${probation.original_duration_days}d | Expires: ${new Date(probation.expires_at).toISOString()}`,
    probation.reason ? `Reason: ${probation.reason}` : '',
    dashboardDeepLink(probation.subreddit, `probation-${probation.id}`),
  ].filter(Boolean).join('\n');

  await runSideEffect('wiki-regen', () =>
    regenerateAutoModBlock(ctx.redis, ctx.wikiClient, probation.subreddit),
  );

  await runSideEffect('mod-discussion', () => ctx.modDiscussions.post(probation.subreddit, body));

  await runSideEffect('mod-note', async () => {
    await ctx.reddit.addModNote?.({
      subreddit: probation.subreddit,
      user: probation.username_snapshot,
      note: formatProbationNote(probation),
      label: 'SPAM_WARNING',
    });
  });

  return ok({ probation });
}

export async function handleProbationPatch(
  ctx: DashboardCtx,
  req: ProbationPatchRequest,
): Promise<ProbationPatchResponse> {
  let resultProbation: Probation;

  if ('extend_days' in req) {
    const result = await extendProbation(ctx.redis, req.subreddit, req.id, req.extend_days, ctx.currentUser.id);
    if (!result) return err('NOT_FOUND', `Probation ${req.id} not found`);
    resultProbation = result.next;
  } else {
    const updated = await updateProbationStatus(ctx.redis, req.subreddit, req.id, { status: 'ended_early' });
    if (!updated) return err('NOT_FOUND', `Probation ${req.id} not found`);
    resultProbation = updated;
  }

  const verb = 'extend_days' in req ? `extended by ${req.extend_days}d` : 'ended early';
  const body = [
    `[ModSteward] Probation ${verb}: u/${resultProbation.username_snapshot}`,
    `New expiry: ${new Date(resultProbation.expires_at).toISOString()}`,
    dashboardDeepLink(resultProbation.subreddit, `probation-${resultProbation.id}`),
  ].filter(Boolean).join('\n');

  await runSideEffect('wiki-regen', () =>
    regenerateAutoModBlock(ctx.redis, ctx.wikiClient, resultProbation.subreddit),
  );

  await runSideEffect('mod-discussion', () => ctx.modDiscussions.post(resultProbation.subreddit, body));

  await runSideEffect('mod-note', async () => {
    await ctx.reddit.addModNote?.({
      subreddit: resultProbation.subreddit,
      user: resultProbation.username_snapshot,
      note: formatProbationNote(resultProbation),
    });
  });

  return ok({ probation: resultProbation });
}

// ---------------------------------------------------------------------------
// Scheduled action handlers
// ---------------------------------------------------------------------------

export async function handleScheduledList(
  ctx: DashboardCtx,
  subreddit: string,
): Promise<ScheduledListResponse> {
  const actions = await listPendingActions(ctx.redis, subreddit);
  return ok({ actions });
}

export async function handleScheduledCreate(
  ctx: DashboardCtx,
  req: ScheduledCreateRequest,
): Promise<ScheduledCreateResponse> {
  const action: ScheduledActionV2 = {
    id: newActionId(),
    subreddit: req.subreddit,
    target_kind: req.target_kind,
    target_id: req.target_id,
    target_title_snapshot: req.target_title_snapshot,
    action_type: req.action_type,
    scheduled_for: req.scheduled_for,
    reason: req.reason ?? null,
    scheduled_by: ctx.currentUser.name,
    status: 'pending',
    executed_at: null,
    failure_reason: null,
    devvit_job_id: null,
  };

  // Primary store write — propagate failure
  await saveScheduledActionV2(ctx.redis, action);

  // Scheduler enqueue — failure makes the record status='failed', returns 502
  let jobId: string | null = null;
  try {
    jobId = newId();
    await ctx.scheduler.runJob({
      name: 'modsteward:scheduled_v2:execute',
      data: { id: action.id, subreddit: action.subreddit },
      runAt: new Date(action.scheduled_for),
    });
  } catch (e) {
    console.error('ModSteward: scheduler.runJob failed for ' + action.id, e);
    await updateActionStatus(ctx.redis, action.subreddit, action.id, {
      status: 'failed',
      failure_reason: 'scheduler enqueue failed',
    });
    return err('SCHEDULER_ENQUEUE_FAILED', 'Scheduler enqueue failed; action recorded as failed');
  }

  // Store the job id for best-effort cancelJob later
  const savedAction = { ...action, devvit_job_id: jobId };
  await updateActionStatus(ctx.redis, action.subreddit, action.id, { devvit_job_id: jobId });

  const body = [
    `[ModSteward] Action scheduled: ${action.target_title_snapshot}`,
    `Action: ${action.action_type} | Fire at: ${new Date(action.scheduled_for).toISOString()}`,
    action.reason ? `Reason: ${action.reason}` : '',
    dashboardDeepLink(action.subreddit, `scheduled-${action.id}`),
  ].filter(Boolean).join('\n');

  await runSideEffect('mod-discussion', () => ctx.modDiscussions.post(action.subreddit, body));

  return ok({ action: savedAction });
}

export async function handleScheduledPatch(
  ctx: DashboardCtx,
  req: ScheduledPatchRequest,
): Promise<ScheduledPatchResponse> {
  if ('cancelled' in req) {
    const updated = await updateActionStatus(ctx.redis, req.subreddit, req.id, { status: 'cancelled' });
    if (!updated) return err('NOT_FOUND', `Action ${req.id} not found`);

    if (updated.devvit_job_id) {
      try { await ctx.scheduler.cancelJob(updated.devvit_job_id); }
      catch (e) { console.error('ModSteward: cancelJob best-effort failed for ' + req.id, e); }
    }

    const body = [
      `[ModSteward] Action cancelled: ${updated.target_title_snapshot}`,
      dashboardDeepLink(updated.subreddit, `scheduled-${updated.id}`),
    ].join('\n');
    await runSideEffect('mod-discussion', () => ctx.modDiscussions.post(updated.subreddit, body));

    return ok({ action: updated });
  }

  const updated = await updateActionStatus(ctx.redis, req.subreddit, req.id, { scheduled_for: req.scheduled_for });
  if (!updated) return err('NOT_FOUND', `Action ${req.id} not found`);

  const body = [
    `[ModSteward] Action rescheduled: ${updated.target_title_snapshot}`,
    `New fire time: ${new Date(req.scheduled_for).toISOString()}`,
    dashboardDeepLink(updated.subreddit, `scheduled-${updated.id}`),
  ].join('\n');
  await runSideEffect('mod-discussion', () => ctx.modDiscussions.post(updated.subreddit, body));

  return ok({ action: updated });
}

// ---------------------------------------------------------------------------
// Shared execute logic — used by handleScheduledExecute AND the v2 worker
// ---------------------------------------------------------------------------

export async function executeScheduledAction(
  ctx: DashboardCtx,
  subreddit: string,
  id: string,
): Promise<{ result: ScheduledActionV2; alreadyDone: boolean }> {
  const action = await getScheduledActionV2(ctx.redis, subreddit, id);
  if (!action) throw Object.assign(new Error(`Action ${id} not found`), { code: 'NOT_FOUND', status: 404 });

  // Race-free guard — the only correctness mechanism for preventing double-fire
  if (action.status !== 'pending') {
    return { result: action, alreadyDone: true };
  }

  // Execute the Reddit action
  try {
    await dispatchAction(ctx.reddit, action.action_type, action.target_id);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    const failed = await updateActionStatus(ctx.redis, subreddit, id, {
      status: 'failed',
      failure_reason: reason,
    });
    const failedAction = failed ?? action;
    const failBody = [
      `[ModSteward] Action FAILED: ${action.target_title_snapshot}`,
      `Action: ${action.action_type} | Error: ${reason}`,
      dashboardDeepLink(subreddit, `scheduled-${id}`),
    ].join('\n');
    await runSideEffect('mod-discussion-fail', () => ctx.modDiscussions.post(subreddit, failBody));
    return { result: failedAction, alreadyDone: false };
  }

  const now = Date.now();
  const executed = await updateActionStatus(ctx.redis, subreddit, id, { status: 'executed', executed_at: now });
  const executedAction = executed ?? { ...action, status: 'executed' as const, executed_at: now };

  const body = [
    `[ModSteward] Action executed: ${action.target_title_snapshot}`,
    `Action: ${action.action_type} | Executed: ${new Date(now).toISOString()}`,
    dashboardDeepLink(subreddit, `scheduled-${id}`),
  ].join('\n');
  await runSideEffect('mod-discussion', () => ctx.modDiscussions.post(subreddit, body));

  return { result: executedAction, alreadyDone: false };
}

async function dispatchAction(reddit: RedditActionClient, actionType: ActionType, targetId: string): Promise<void> {
  switch (actionType) {
    case 'lock':      await reddit.lockPost?.(targetId); break;
    case 'unlock':    await reddit.unlockPost?.(targetId); break;
    case 'remove':    await reddit.removePost?.(targetId); break;
    case 'approve':   await reddit.approvePost?.(targetId); break;
    case 'sticky':    await reddit.stickyPost?.(targetId); break;
    case 'unsticky':  await reddit.unstickyPost?.(targetId); break;
    case 'nsfw':      await reddit.markNsfw?.(targetId); break;
    case 'spoiler':   await reddit.markSpoiler?.(targetId); break;
  }
}

export async function handleScheduledExecute(
  ctx: DashboardCtx,
  req: ScheduledExecuteRequest,
): Promise<ScheduledExecuteResponse> {
  let result: ScheduledActionV2;
  let alreadyDone: boolean;

  try {
    ({ result, alreadyDone } = await executeScheduledAction(ctx, req.subreddit, req.id));
  } catch (e: unknown) {
    const errObj = e as { code?: string; message?: string };
    if (errObj?.code === 'NOT_FOUND') return err('NOT_FOUND', errObj.message ?? 'Not found');
    throw e;
  }

  if (alreadyDone) {
    return err('ALREADY_EXECUTED', `Action ${req.id} is not pending (status: ${result.status})`);
  }

  // Best-effort cancelJob cleanup when running now
  if (result.devvit_job_id) {
    try { await ctx.scheduler.cancelJob(result.devvit_job_id); }
    catch (e) { console.error('ModSteward: cancelJob best-effort failed after run-now for ' + req.id, e); }
  }

  return ok({ action: result });
}

// ---------------------------------------------------------------------------
// v2 worker — called by the scheduler job modsteward:scheduled_v2:execute
// ---------------------------------------------------------------------------

export async function handleExecuteScheduledV2(
  payload: { id: string; subreddit: string },
  ctx: DashboardCtx,
): Promise<void> {
  const { id, subreddit } = payload;
  try {
    const { alreadyDone } = await executeScheduledAction(ctx, subreddit, id);
    if (alreadyDone) {
      console.log(`ModSteward v2 worker: action ${id} already done, skipping`);
    }
  } catch (e) {
    console.error(`ModSteward v2 worker: unhandled error for action ${id}`, e);
  }
}
