import type { IncomingMessage, ServerResponse } from "node:http";
import { context, reddit, redis, scheduler, settings } from "@devvit/web/server";
import type {
  PartialJsonValue,
  TriggerResponse,
  UiResponse,
} from "@devvit/web/shared";
import type { OnModActionRequest } from "@devvit/web/shared";
import type { ModAction } from "@devvit/protos";
import {
  ApiEndpoint,
  type DecrementRequest,
  type DecrementResponse,
  type IncrementRequest,
  type IncrementResponse,
  type InitResponse,
} from "../shared/api.ts";
import { handleRemovalScribe } from "../handlers/removalScribe.ts";
import { handleAppealContext } from "../handlers/appealHandler.ts";
import { handleStartProbation, handleProbationExpiry } from "../handlers/probationBot.ts";
import { handleScheduleAction, handleExecuteScheduledAction } from "../handlers/scheduler.ts";
import {
  handleMe,
  handleProbationList,
  handleProbationCreate,
  handleProbationPatch,
  handleScheduledList,
  handleScheduledCreate,
  handleScheduledPatch,
  handleScheduledExecute,
  handleExecuteScheduledV2,
} from "../handlers/dashboardHandlers.ts";
import type { DashboardCtx, ModDiscussionsClient, RedditActionClient } from "../handlers/dashboardHandlers.ts";
import { requireModerator, ForbiddenError } from "../utils/requireModerator.ts";
import type { ModeratorCtx } from "../utils/requireModerator.ts";
import type {
  ModMail,
  ProbationMenuEvent,
  ProbationExpiryJobEvent,
  ScheduleMenuEvent,
  ExecuteScheduledJobEvent,
  SchedulerClient,
} from "../types/index.ts";
import type {
  ProbationCreateRequest,
  ProbationPatchRequest,
  ScheduledCreateRequest,
  ScheduledPatchRequest,
  ScheduledExecuteRequest,
} from "../shared/api.ts";
import { once } from "node:events";
import { regenerateAutoModBlock } from "../utils/automodRegenerate.ts";
import {
  saveProbation,
  findActiveProbationByUsername,
  newProbationId,
} from "../storage/probationStore.ts";
import type { ProbationRecord } from "../types/index.ts";

export async function serverOnRequest(
  req: IncomingMessage,
  rsp: ServerResponse,
): Promise<void> {
  try {
    await onRequest(req, rsp);
  } catch (err) {
    const msg = `server error; ${err instanceof Error ? err.stack : err}`;
    console.error(msg);
    writeJSON<ErrorResponse>(500, { error: msg, status: 500 }, rsp);
  }
}

async function onRequest(
  req: IncomingMessage,
  rsp: ServerResponse,
): Promise<void> {
  const url = req.url;

  if (!url || url === "/") {
    writeJSON<ErrorResponse>(404, { error: "not found", status: 404 }, rsp);
    return;
  }

  // Dynamic menu routes: /internal/menu/schedule/<action>/<delay>
  //                       /internal/menu/probation/<duration>
  const scheduleMatch = url.match(/^\/internal\/menu\/schedule\/([^/]+)\/([^/]+)$/);
  if (scheduleMatch) {
    const body = await onScheduleActionDynamic(req, scheduleMatch[1]!, scheduleMatch[2]!);
    writeJSON<PartialJsonValue>(200, body as unknown as PartialJsonValue, rsp);
    return;
  }
  const probationMatch = url.match(/^\/internal\/menu\/probation\/([^/]+)$/);
  if (probationMatch) {
    const body = await onStartProbationDynamic(req, probationMatch[1]!);
    writeJSON<PartialJsonValue>(200, body as unknown as PartialJsonValue, rsp);
    return;
  }

  const endpoint = url as ApiEndpoint;

  let body: ApiResponse | TriggerResponse | ErrorResponse | UiResponse | object;
  switch (endpoint) {
    case ApiEndpoint.Init:
      body = await onInit();
      break;
    case ApiEndpoint.Increment:
      body = await onIncrement(req);
      break;
    case ApiEndpoint.Decrement:
      body = await onDecrement(req);
      break;
    case ApiEndpoint.OnAppInstall:
      body = await onAppInstall();
      break;
    case ApiEndpoint.OnModAction:
      body = await onModAction(req);
      break;
    case ApiEndpoint.OnModMail:
      body = await onModMail(req);
      break;
    case ApiEndpoint.OnStartProbation:
      body = await onStartProbation(req);
      break;
    case ApiEndpoint.OnProbationExpiry:
      body = await onProbationExpiry(req);
      break;
    case ApiEndpoint.OnScheduleAction:
      body = await onScheduleAction(req);
      break;
    case ApiEndpoint.OnExecuteScheduledAction:
      body = await onExecuteScheduledAction(req);
      break;
    case ApiEndpoint.DashboardMe:
      body = await onDashboardMe(req);
      break;
    case ApiEndpoint.ProbationList:
      body = await onProbationList(req);
      break;
    case ApiEndpoint.ProbationCreate:
      body = await onProbationCreate(req);
      break;
    case ApiEndpoint.ProbationPatch:
      body = await onProbationPatch(req);
      break;
    case ApiEndpoint.ScheduledList:
      body = await onScheduledList(req);
      break;
    case ApiEndpoint.ScheduledCreate:
      body = await onScheduledCreate(req);
      break;
    case ApiEndpoint.ScheduledPatch:
      body = await onScheduledPatch(req);
      break;
    case ApiEndpoint.ScheduledExecute:
      body = await onScheduledExecute(req);
      break;
    case ApiEndpoint.OnExecuteScheduledV2:
      body = await onExecuteScheduledV2(req);
      break;
    case ApiEndpoint.DashboardInit:
      body = await onDashboardInit();
      break;
    case ApiEndpoint.DashboardReconcileWiki:
      body = await onDashboardReconcileWiki(req);
      break;
    case ApiEndpoint.DashboardBackfill:
      body = await onDashboardBackfill(req);
      break;
    case ApiEndpoint.DashboardRepin:
      body = await onDashboardRepin(req);
      break;
    case ApiEndpoint.InstallDashboard:
      body = await onInstallDashboard();
      break;
    case ApiEndpoint.OpenDashboard:
      body = await onOpenDashboard();
      break;
    default:
      endpoint satisfies never;
      body = { error: "not found", status: 404 };
      break;
  }

  writeJSON<PartialJsonValue>("status" in body ? (body as { status: number }).status : 200, body as unknown as PartialJsonValue, rsp);
}

type ApiResponse = InitResponse | IncrementResponse | DecrementResponse;

type ErrorResponse = {
  error: string;
  status: number;
};

function getPostId(): string {
  if (!context.postId) {
    throw Error("no post ID");
  }
  return context.postId;
}

function getPostCountKey(postId: string): string {
  return `count:${postId}`;
}

async function onInit(): Promise<InitResponse> {
  const postId = getPostId();
  const count = Number((await redis.get(getPostCountKey(postId))) ?? 0);
  return {
    type: "init",
    postId,
    count,
    username: context.username ?? "user",
  };
}

async function onIncrement(req: IncomingMessage): Promise<IncrementResponse> {
  const postId = getPostId();
  const { amount } = await readJSON<IncrementRequest>(req).catch(() => ({
    amount: 1,
  }));
  const incrementBy = Number.isFinite(amount) ? amount : 1;
  const count = await redis.incrBy(getPostCountKey(postId), incrementBy);
  return {
    type: "increment",
    postId,
    count,
  };
}

async function onDecrement(req: IncomingMessage): Promise<DecrementResponse> {
  const postId = getPostId();
  const { amount } = await readJSON<DecrementRequest>(req).catch(() => ({
    amount: 1,
  }));
  const parsedAmount = typeof amount === "number" ? amount : Number(amount);
  const decrementBy = Number.isFinite(parsedAmount) ? parsedAmount : 1;
  const count = Number(
    await redis.incrBy(getPostCountKey(postId), -decrementBy),
  );
  return {
    type: "decrement",
    postId,
    count,
  };
}

async function onAppInstall(): Promise<TriggerResponse> {
  const subredditName = context.subredditName;
  if (!subredditName) {
    console.log('ModSteward: onAppInstall fired but subredditName unavailable');
    return {};
  }
  try {
    const welcomeBody = [
      'ModSteward has been installed on r/' + subredditName + '.',
      '',
      'Active features:',
      '- Removal Scribe: writes a native mod note on every removal, capturing the content body before Reddit wipes it. Label escalates automatically with repeat removals.',
      '- Appeal Context: posts an internal note in modmail threads when a user with removal history messages the sub, so the responding mod has context before replying.',
      '',
      'No configuration required. Both features are active immediately.',
    ].join('\n');
    const modMailApi = (reddit as unknown as { modMail?: { createConversation?: (p: object) => Promise<void> } }).modMail;
    if (modMailApi?.createConversation) {
      await modMailApi.createConversation({
        subredditName,
        subject: 'ModSteward installed',
        body: welcomeBody,
        isAuthorHidden: true,
        to: subredditName,
      });
      console.log('ModSteward: welcome modmail posted for r/' + subredditName);
    } else {
      console.log('ModSteward: createConversation unavailable, welcome note skipped for r/' + subredditName);
    }
  } catch (err) {
    console.log('ModSteward: welcome modmail post failed', err);
  }
  return {};
}

// The Devvit runtime objects have internal types that are stricter than
// HandlerContext. Cast once here so all handler calls stay clean.
type RuntimeContext = { subredditName?: string; commentId?: string };

function makeCtx(): import('../types/index.ts').HandlerContext & { scheduler: SchedulerClient } {
  return {
    reddit: reddit as unknown as import('../types/index.ts').HandlerContext['reddit'],
    redis: redis as unknown as import('../types/index.ts').HandlerContext['redis'],
    scheduler: scheduler as unknown as SchedulerClient,
  };
}

async function onModAction(req: IncomingMessage): Promise<TriggerResponse> {
  const event = await readJSON<OnModActionRequest>(req);
  let appSettings: { removalScribeEnabled?: boolean; includeBodyInNote?: boolean } = {};
  try {
    const [enabled, includeBody] = await Promise.all([
      settings.get<boolean>('removalScribeEnabled'),
      settings.get<boolean>('includeBodyInNote'),
    ]);
    appSettings = { removalScribeEnabled: enabled, includeBodyInNote: includeBody };
  } catch {
    // settings unavailable — defaults apply (feature enabled, body included)
  }
  // JSON proto uses string for actionedAt; binary proto uses Date — same data at runtime
  await handleRemovalScribe(event as unknown as ModAction, makeCtx(), appSettings);
  return {};
}

async function onModMail(req: IncomingMessage): Promise<TriggerResponse> {
  const event = await readJSON<ModMail>(req);
  await handleAppealContext(event, makeCtx());
  return {};
}

async function onStartProbation(req: IncomingMessage): Promise<TriggerResponse> {
  const formData = await readJSON<Partial<ProbationMenuEvent>>(req).catch((): Partial<ProbationMenuEvent> => ({}));
  const rtCtx = context as unknown as RuntimeContext;
  const event: ProbationMenuEvent = {
    subredditName: rtCtx.subredditName ?? '',
    postId: context.postId,
    commentId: rtCtx.commentId,
    actorName: context.username ?? 'unknown',
    durationDays: formData.durationDays,
    reason: formData.reason,
  };
  await handleStartProbation(event, { ...makeCtx(), wikiClient: makeWikiClient() });
  return {};
}

async function onProbationExpiry(req: IncomingMessage): Promise<TriggerResponse> {
  const payload = await readJSON<{ data?: ProbationExpiryJobEvent } & ProbationExpiryJobEvent>(req);
  const event: ProbationExpiryJobEvent = payload.data ?? payload;
  await handleProbationExpiry(event, { ...makeCtx(), wikiClient: makeWikiClient() });
  return {};
}

async function onScheduleAction(req: IncomingMessage): Promise<TriggerResponse> {
  const formData = await readJSON<Partial<ScheduleMenuEvent>>(req).catch((): Partial<ScheduleMenuEvent> => ({}));
  const rtCtx = context as unknown as RuntimeContext;
  const event: ScheduleMenuEvent = {
    subredditName: rtCtx.subredditName ?? '',
    postId: context.postId,
    actorName: context.username ?? 'unknown',
    actionType: formData.actionType,
    delayMs: formData.delayMs,
  };
  await handleScheduleAction(event, makeCtx());
  return {};
}

async function onExecuteScheduledAction(req: IncomingMessage): Promise<TriggerResponse> {
  const payload = await readJSON<{ data?: ExecuteScheduledJobEvent } & ExecuteScheduledJobEvent>(req);
  const event: ExecuteScheduledJobEvent = payload.data ?? payload;
  await handleExecuteScheduledAction(event, makeCtx());
  return {};
}

const DELAY_PRESETS: Record<string, number> = {
  '1min':  1 * 60 * 1000,
  '6h':    6 * 60 * 60 * 1000,
  '24h':  24 * 60 * 60 * 1000,
};

const DURATION_PRESETS: Record<string, { durationDays: number; expiresInMs?: number }> = {
  '1min': { durationDays: 1, expiresInMs: 60 * 1000 }, // display "1d", fires in 1 min
  '7d':   { durationDays: 7 },
  '14d':  { durationDays: 14 },
};

async function onScheduleActionDynamic(
  req: IncomingMessage,
  action: string,
  delayKey: string,
): Promise<TriggerResponse> {
  const rtCtx = context as unknown as RuntimeContext;
  const delayMs = DELAY_PRESETS[delayKey];
  if (!delayMs) {
    console.log('ModSteward: unknown delay preset: ' + delayKey);
    return {};
  }
  const event: ScheduleMenuEvent = {
    subredditName: rtCtx.subredditName ?? '',
    postId: context.postId,
    actorName: context.username ?? 'unknown',
    actionType: action as ScheduleMenuEvent['actionType'],
    delayMs,
  };
  await handleScheduleAction(event, makeCtx());
  return {};
}

async function onStartProbationDynamic(
  req: IncomingMessage,
  durationKey: string,
): Promise<TriggerResponse> {
  const rtCtx = context as unknown as RuntimeContext;
  const preset = DURATION_PRESETS[durationKey];
  if (preset === undefined) {
    console.log('ModSteward: unknown duration preset: ' + durationKey);
    return {};
  }
  const event: ProbationMenuEvent = {
    subredditName: rtCtx.subredditName ?? '',
    postId: context.postId,
    commentId: rtCtx.commentId,
    actorName: context.username ?? 'unknown',
    durationDays: preset.durationDays,
    expiresInMs: preset.expiresInMs,
    reason: undefined,
  };
  await handleStartProbation(event, { ...makeCtx(), wikiClient: makeWikiClient() });
  return {};
}

// ---------------------------------------------------------------------------
// Dashboard v2 helpers
// ---------------------------------------------------------------------------

function makeModeratorCtx(): ModeratorCtx {
  return {
    redis: redis as unknown as ModeratorCtx['redis'],
    reddit: reddit as unknown as ModeratorCtx['reddit'],
  };
}

function makeModDiscussionsClient(): ModDiscussionsClient {
  const r = reddit as unknown as {
    modMail?: { createConversation?: (p: object) => Promise<void> };
  };
  return {
    post: async (subreddit: string, body: string) => {
      if (r.modMail?.createConversation) {
        await r.modMail.createConversation({
          subredditName: subreddit,
          subject: '[ModSteward]',
          body,
          isAuthorHidden: true,
          to: null,
        });
      } else {
        console.log('ModSteward: createConversation unavailable, mod discussion skipped');
      }
    },
  };
}

function makeWikiClient(): import('../utils/automodEditor.ts').AutoModWikiClient {
  const r = reddit as unknown as {
    getWikiPage?: (subredditName: string, page: string) => Promise<{ content: string }>;
    updateWikiPage?: (opts: { subredditName: string; page: string; content: string; reason: string }) => Promise<void>;
  };
  return {
    getWikiPage: async (opts) => {
      if (!r.getWikiPage) throw new Error('getWikiPage not available');
      return r.getWikiPage(opts.subredditName, opts.page);
    },
    updateWikiPage: async (opts) => {
      if (!r.updateWikiPage) throw new Error('updateWikiPage not available');
      return r.updateWikiPage(opts);
    },
  };
}

async function makeDashboardCtx(subreddit: string): Promise<{ ctx: DashboardCtx; status: number; forbidden: boolean }> {
  const modCtx = makeModeratorCtx();
  let modUser: { name: string };
  try {
    modUser = await requireModerator(modCtx, subreddit);
  } catch (e) {
    if (e instanceof ForbiddenError) {
      return { ctx: null as unknown as DashboardCtx, status: 403, forbidden: true };
    }
    throw e;
  }
  const currentUser = { id: modUser.name, name: modUser.name };
  const ctx: DashboardCtx = {
    redis: redis as unknown as DashboardCtx['redis'],
    currentUser,
    wikiClient: makeWikiClient(),
    modDiscussions: makeModDiscussionsClient(),
    scheduler: scheduler as unknown as SchedulerClient,
    reddit: reddit as unknown as RedditActionClient,
  };
  return { ctx, status: 200, forbidden: false };
}

function forbiddenBody() {
  return { ok: false as const, error: { code: 'FORBIDDEN', message: 'mod only' } };
}

async function onDashboardMe(req: IncomingMessage): Promise<object> {
  const { subreddit } = await readJSON<{ subreddit: string }>(req);
  const modCtx = makeModeratorCtx();
  let isMod = false;
  try {
    await requireModerator(modCtx, subreddit);
    isMod = true;
  } catch { /* viewer */ }
  return handleMe(isMod);
}

async function onProbationList(req: IncomingMessage): Promise<object> {
  const { subreddit } = await readJSON<{ subreddit: string }>(req);
  const { ctx, forbidden } = await makeDashboardCtx(subreddit);
  if (forbidden) return forbiddenBody();
  return handleProbationList(ctx, subreddit);
}

async function onProbationCreate(req: IncomingMessage): Promise<object> {
  const body = await readJSON<ProbationCreateRequest>(req);
  const { ctx, forbidden } = await makeDashboardCtx(body.subreddit);
  if (forbidden) return forbiddenBody();
  return handleProbationCreate(ctx, body);
}

async function onProbationPatch(req: IncomingMessage): Promise<object> {
  const body = await readJSON<ProbationPatchRequest>(req);
  const { ctx, forbidden } = await makeDashboardCtx(body.subreddit);
  if (forbidden) return forbiddenBody();
  return handleProbationPatch(ctx, body);
}

async function onScheduledList(req: IncomingMessage): Promise<object> {
  const { subreddit } = await readJSON<{ subreddit: string }>(req);
  const { ctx, forbidden } = await makeDashboardCtx(subreddit);
  if (forbidden) return forbiddenBody();
  return handleScheduledList(ctx, subreddit);
}

async function onScheduledCreate(req: IncomingMessage): Promise<object> {
  const body = await readJSON<ScheduledCreateRequest>(req);
  const { ctx, forbidden } = await makeDashboardCtx(body.subreddit);
  if (forbidden) return forbiddenBody();
  return handleScheduledCreate(ctx, body);
}

async function onScheduledPatch(req: IncomingMessage): Promise<object> {
  const body = await readJSON<ScheduledPatchRequest>(req);
  const { ctx, forbidden } = await makeDashboardCtx(body.subreddit);
  if (forbidden) return forbiddenBody();
  return handleScheduledPatch(ctx, body);
}

async function onScheduledExecute(req: IncomingMessage): Promise<object> {
  const body = await readJSON<ScheduledExecuteRequest>(req);
  const { ctx, forbidden } = await makeDashboardCtx(body.subreddit);
  if (forbidden) return forbiddenBody();
  return handleScheduledExecute(ctx, body);
}

async function onExecuteScheduledV2(req: IncomingMessage): Promise<TriggerResponse> {
  const payload = await readJSON<{ id: string; subreddit: string }>(req);
  // Worker endpoint — uses a system-level ctx without requireModerator
  const ctx: DashboardCtx = {
    redis: redis as unknown as DashboardCtx['redis'],
    currentUser: { id: 'system', name: 'modsteward' },
    wikiClient: makeWikiClient(),
    modDiscussions: makeModDiscussionsClient(),
    scheduler: scheduler as unknown as SchedulerClient,
    reddit: reddit as unknown as RedditActionClient,
  };
  await handleExecuteScheduledV2(payload, ctx);
  return {};
}

function writeJSON<T extends PartialJsonValue>(
  status: number,
  json: Readonly<T>,
  rsp: ServerResponse,
): void {
  const body = JSON.stringify(json);
  const len = Buffer.byteLength(body);
  rsp.writeHead(status, {
    "Content-Length": len,
    "Content-Type": "application/json",
  });
  rsp.end(body);
}

async function readJSON<T>(req: IncomingMessage): Promise<T> {
  const chunks: Uint8Array[] = [];
  req.on("data", (chunk) => chunks.push(chunk));
  await once(req, "end");
  return JSON.parse(`${Buffer.concat(chunks)}`);
}

// ---------------------------------------------------------------------------
// Dashboard surface handlers
// ---------------------------------------------------------------------------

async function onDashboardInit(): Promise<object> {
  const sub = context.subredditName;
  const username = context.username ?? '';
  const modCtx = makeModeratorCtx();
  let role: 'moderator' | 'viewer' = 'viewer';
  try {
    await requireModerator(modCtx, sub);
    role = 'moderator';
  } catch { /* viewer */ }
  return { ok: true, data: { subreddit: sub, username, role } };
}

async function onDashboardReconcileWiki(req: IncomingMessage): Promise<object> {
  const { subreddit } = await readJSON<{ subreddit: string }>(req);
  const { ctx, forbidden } = await makeDashboardCtx(subreddit);
  if (forbidden) return forbiddenBody();
  try {
    await regenerateAutoModBlock(ctx.redis, ctx.wikiClient, subreddit);
    return { ok: true, data: { message: 'Wiki reconciled' } };
  } catch (e) {
    return { ok: false, error: { code: 'WIKI_ERROR', message: e instanceof Error ? e.message : String(e) } };
  }
}

async function onDashboardBackfill(req: IncomingMessage): Promise<object> {
  const { subreddit, dryRun } = await readJSON<{ subreddit: string; dryRun: boolean }>(req);
  const { ctx, forbidden } = await makeDashboardCtx(subreddit);
  if (forbidden) return forbiddenBody();

  type SortedSetRedis = { zRange?: (k: string, s: string, e: string, o?: object) => Promise<string[]> };
  const redisSS = ctx.redis as unknown as SortedSetRedis;
  const usernames: string[] = await redisSS.zRange?.(
    `modsteward:probation:active:${subreddit}`, '-inf', '+inf', { by: 'score' },
  ) ?? [];

  const results: Array<{ username: string; action: 'created' | 'skipped' }> = [];
  for (const username of usernames) {
    const existing = await findActiveProbationByUsername(ctx.redis, subreddit, username);
    if (existing) { results.push({ username, action: 'skipped' }); continue; }

    const v1Raw = await ctx.redis.get(`modsteward:probation:${subreddit}:${username}`);
    if (!v1Raw) { results.push({ username, action: 'skipped' }); continue; }

    let v1: ProbationRecord;
    try { v1 = JSON.parse(v1Raw) as ProbationRecord; }
    catch { results.push({ username, action: 'skipped' }); continue; }

    if (!dryRun) {
      await saveProbation(ctx.redis, {
        id: newProbationId(),
        subreddit,
        user_id: username,
        username_snapshot: username,
        started_at: v1.startedAt,
        expires_at: v1.expiresAt,
        original_duration_days: v1.durationDays,
        reason: v1.reason ?? null,
        started_by: v1.startedBy,
        status: 'active',
        linked_content_url: v1.linkedPermalink ?? null,
        parent_probation_id: null,
        devvit_job_id: null,
      });
    }
    results.push({ username, action: 'created' });
  }

  return { ok: true, data: { results, dryRun } };
}

async function onDashboardRepin(req: IncomingMessage): Promise<object> {
  const { subreddit } = await readJSON<{ subreddit: string }>(req);
  const { forbidden } = await makeDashboardCtx(subreddit);
  if (forbidden) return forbiddenBody();

  const postId = await redis.get(`modsteward:dashboard_post:${subreddit}`);
  if (!postId) return { ok: false, error: { code: 'NOT_FOUND', message: 'No dashboard post found' } };

  try {
    const post = await reddit.getPostById(postId as `t3_${string}`);
    await post.sticky(1);
    return { ok: true, data: { message: 'Dashboard re-pinned to slot 1' } };
  } catch (e) {
    return { ok: false, error: { code: 'STICKY_FAILED', message: e instanceof Error ? e.message : String(e) } };
  }
}

async function onInstallDashboard(): Promise<UiResponse> {
  const sub = context.subredditName;
  const modCtx = makeModeratorCtx();
  try { await requireModerator(modCtx, sub); }
  catch { return { showToast: { text: 'Only moderators can install the dashboard', appearance: 'neutral' } }; }

  const existingId = await redis.get(`modsteward:dashboard_post:${sub}`);
  if (existingId) {
    try {
      const existing = await reddit.getPostById(existingId as `t3_${string}`);
      if (!existing.removed) {
        return {
          showToast: { text: 'Dashboard already installed', appearance: 'neutral' },
          navigateTo: `https://www.reddit.com${existing.permalink}`,
        };
      }
    } catch { /* post deleted — fall through to recreate */ }
    await (redis as unknown as { del: (...k: string[]) => Promise<unknown> }).del(
      `modsteward:dashboard_post:${sub}`,
    );
  }

  const post = await reddit.submitCustomPost({
    title: 'ModSteward — Mod Dashboard',
    subredditName: sub,
  });
  await redis.set(`modsteward:dashboard_post:${sub}`, post.id);

  let stickyWarning = '';
  try {
    await post.sticky(1);
  } catch {
    stickyWarning = ' (could not pin — both slots may be full)';
  }

  return {
    showToast: { text: `Dashboard installed${stickyWarning}`, appearance: 'success' },
    navigateTo: `https://www.reddit.com${post.permalink}`,
  };
}

async function onOpenDashboard(): Promise<UiResponse> {
  const sub = context.subredditName;
  const postId = await redis.get(`modsteward:dashboard_post:${sub}`);

  if (!postId) {
    return { showToast: { text: 'Dashboard not installed. Use "Install dashboard" first.', appearance: 'neutral' } };
  }

  try {
    const post = await reddit.getPostById(postId as `t3_${string}`);
    if (post.removed) throw new Error('removed');
    return { navigateTo: `https://www.reddit.com${post.permalink}` };
  } catch {
    await (redis as unknown as { del: (...k: string[]) => Promise<unknown> }).del(
      `modsteward:dashboard_post:${sub}`,
    );
    return { showToast: { text: 'Dashboard post not found — please re-install.', appearance: 'neutral' } };
  }
}
