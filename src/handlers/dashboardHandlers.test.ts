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
} from './dashboardHandlers.ts';
import type { DashboardCtx, ModDiscussionsClient, RedditActionClient } from './dashboardHandlers.ts';
import type { AutoModWikiClient } from '../utils/automodEditor.ts';
import type { RedisClient, SchedulerClient } from '../types/index.ts';
import { saveProbation, newProbationId } from '../storage/probationStore.ts';
import { saveScheduledActionV2, newActionId } from '../storage/scheduledActionStore.ts';
import type { Probation, ScheduledActionV2 } from '../types/index.ts';

// ---------------------------------------------------------------------------
// Mock infrastructure
// ---------------------------------------------------------------------------

type SortedEntry = { score: number; member: string };

function makeMockRedis(): RedisClient & {
  _store: Map<string, string>;
  _sets: Map<string, SortedEntry[]>;
  zAdd(k: string, members: SortedEntry[]): Promise<void>;
  zRem(k: string, members: string[]): Promise<void>;
  zRange(k: string, start: string | number, stop: string | number, opts?: object): Promise<string[]>;
} {
  const _store: Map<string, string> = new Map();
  const _sets: Map<string, SortedEntry[]> = new Map();
  return {
    _store, _sets,
    get: async (k) => _store.get(k),
    set: async (k, v) => { _store.set(k, v); },
    zAdd: async (k, members) => {
      const existing = _sets.get(k) ?? [];
      for (const m of members) {
        const idx = existing.findIndex(e => e.member === m.member);
        if (idx >= 0) existing[idx] = m; else existing.push(m);
      }
      existing.sort((a, b) => a.score - b.score);
      _sets.set(k, existing);
    },
    zRem: async (k, members) => { _sets.set(k, (_sets.get(k) ?? []).filter(e => !members.includes(e.member))); },
    zRange: async (k) => (_sets.get(k) ?? []).map(e => e.member),
  };
}

function makeWikiClient(): AutoModWikiClient & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    getWikiPage: async () => ({ content: '' }),
    updateWikiPage: async (opts) => { calls.push(opts.reason); },
  };
}


function makeModDiscussions(): ModDiscussionsClient & { posts: string[] } {
  const posts: string[] = [];
  return { posts, post: async (_sub, body) => { posts.push(body); } };
}

function makeScheduler(): SchedulerClient & { jobs: object[]; cancelled: string[] } {
  const jobs: object[] = [];
  const cancelled: string[] = [];
  return {
    jobs, cancelled,
    runJob: async (opts) => { jobs.push(opts); return 'job-id'; },
    cancelJob: async (id) => { cancelled.push(id); },
  };
}

function makeRedditClient(): RedditActionClient & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    lockPost: async (id) => { calls.push('lock:' + id); },
    unlockPost: async (id) => { calls.push('unlock:' + id); },
    removePost: async (id) => { calls.push('remove:' + id); },
    approvePost: async (id) => { calls.push('approve:' + id); },
    stickyPost: async (id) => { calls.push('sticky:' + id); },
    unstickyPost: async (id) => { calls.push('unsticky:' + id); },
    markNsfw: async (id) => { calls.push('nsfw:' + id); },
    markSpoiler: async (id) => { calls.push('spoiler:' + id); },
    addModNote: async (opts) => { calls.push('modnote:' + opts.user); },
  };
}

type TestCtx = DashboardCtx & {
  wiki: ReturnType<typeof makeWikiClient>;
  discussions: ReturnType<typeof makeModDiscussions>;
  sched: ReturnType<typeof makeScheduler>;
  redditClient: ReturnType<typeof makeRedditClient>;
  redis: ReturnType<typeof makeMockRedis>;
};

function makeCtx(overrides: Partial<DashboardCtx> = {}): TestCtx {
  const wiki = makeWikiClient();
  const discussions = makeModDiscussions();
  const sched = makeScheduler();
  const redditClient = makeRedditClient();
  const redis = makeMockRedis();
  return {
    redis: redis as unknown as ReturnType<typeof makeMockRedis>,
    currentUser: { id: 't2_mod1', name: 'testmod' },
    wikiClient: wiki,
    modDiscussions: discussions,
    scheduler: sched,
    reddit: redditClient,
    wiki, discussions, sched, redditClient,
    ...overrides,
  } as TestCtx;
}

function makeTestProbation(subreddit = 'testsub', overrides: Partial<Probation> = {}): Probation {
  return {
    id: newProbationId(),
    subreddit,
    user_id: 't2_user1',
    username_snapshot: 'testuser',
    started_at: Date.now(),
    expires_at: Date.now() + 14 * 24 * 60 * 60 * 1000,
    original_duration_days: 14,
    reason: null,
    started_by: 'testmod',
    status: 'active',
    linked_content_url: null,
    parent_probation_id: null,
    devvit_job_id: null,
    ...overrides,
  };
}

function makeTestAction(subreddit = 'testsub', overrides: Partial<ScheduledActionV2> = {}): ScheduledActionV2 {
  return {
    id: newActionId(),
    subreddit,
    target_kind: 'post',
    target_id: 't3_abc123',
    target_title_snapshot: 'Test Post',
    action_type: 'lock',
    scheduled_for: Date.now() + 60_000,
    reason: null,
    scheduled_by: 'testmod',
    status: 'pending',
    executed_at: null,
    failure_reason: null,
    devvit_job_id: 'job-1',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// handleMe
// ---------------------------------------------------------------------------

// v1.1: dashboard feature deferred from initial release.
// Re-enable when dashboard ships.
describe.skip('handleMe', () => {
  it('returns moderator role when isMod=true', async () => {
    const result = await handleMe(true);
    expect(result).toEqual({ ok: true, data: { role: 'moderator' } });
  });

  it('returns viewer role when isMod=false', async () => {
    const result = await handleMe(false);
    expect(result).toEqual({ ok: true, data: { role: 'viewer' } });
  });
});

// ---------------------------------------------------------------------------
// handleProbationList
// ---------------------------------------------------------------------------

describe.skip('handleProbationList', () => {
  it('returns active probations for the subreddit', async () => {
    const ctx = makeCtx();
    const p = makeTestProbation('testsub');
    await saveProbation(ctx.redis, p);
    const result = await handleProbationList(ctx, 'testsub');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.probations).toHaveLength(1);
  });

  it('returns empty list when no active probations', async () => {
    const ctx = makeCtx();
    const result = await handleProbationList(ctx, 'emptysub');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.probations).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// handleProbationCreate
// ---------------------------------------------------------------------------

describe.skip('handleProbationCreate', () => {
  it('saves the probation record and returns it', async () => {
    const ctx = makeCtx();
    const result = await handleProbationCreate(ctx, {
      subreddit: 'testsub',
      user_id: 't2_user1',
      username_snapshot: 'newuser',
      duration_days: 7,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.probation.username_snapshot).toBe('newuser');
      expect(result.data.probation.status).toBe('active');
      expect(result.data.probation.started_by).toBe('testmod');
    }
  });

  it('calls the wiki side effect', async () => {
    const ctx = makeCtx();
    await handleProbationCreate(ctx, {
      subreddit: 'testsub', user_id: 't2_x', username_snapshot: 'x', duration_days: 3,
    });
    expect(ctx.wiki.calls.length).toBeGreaterThan(0);
  });

  it('calls the mod discussion side effect', async () => {
    const ctx = makeCtx();
    await handleProbationCreate(ctx, {
      subreddit: 'testsub', user_id: 't2_x', username_snapshot: 'x', duration_days: 3,
    });
    expect(ctx.discussions.posts.length).toBeGreaterThan(0);
    expect(ctx.discussions.posts[0]).toContain('x');
  });

  it('still returns ok when wiki side effect throws', async () => {
    const wiki = makeWikiClient();
    (wiki as unknown as { updateWikiPage: () => Promise<void> }).updateWikiPage = async () => { throw new Error('wiki boom'); };
    const ctx = makeCtx({ wikiClient: wiki });
    const result = await handleProbationCreate(ctx, {
      subreddit: 'testsub', user_id: 't2_x', username_snapshot: 'x', duration_days: 3,
    });
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// handleProbationPatch
// ---------------------------------------------------------------------------

describe.skip('handleProbationPatch', () => {
  it('extend_days creates a new linked record and marks prior as extended', async () => {
    const ctx = makeCtx();
    const prior = makeTestProbation('testsub');
    await saveProbation(ctx.redis, prior);

    const result = await handleProbationPatch(ctx, { subreddit: 'testsub', id: prior.id, extend_days: 7 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.probation.parent_probation_id).toBe(prior.id);
      expect(result.data.probation.status).toBe('active');
    }
  });

  it('end_now marks the probation ended_early', async () => {
    const ctx = makeCtx();
    const p = makeTestProbation('testsub');
    await saveProbation(ctx.redis, p);

    const result = await handleProbationPatch(ctx, { subreddit: 'testsub', id: p.id, end_now: true });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.probation.status).toBe('ended_early');
  });

  it('returns NOT_FOUND for unknown id', async () => {
    const ctx = makeCtx();
    const result = await handleProbationPatch(ctx, { subreddit: 'testsub', id: 'nope', extend_days: 7 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('NOT_FOUND');
  });

  it('posts to mod discussions on patch', async () => {
    const ctx = makeCtx();
    const p = makeTestProbation('testsub');
    await saveProbation(ctx.redis, p);
    await handleProbationPatch(ctx, { subreddit: 'testsub', id: p.id, end_now: true });
    expect(ctx.discussions.posts.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// handleScheduledList
// ---------------------------------------------------------------------------

describe.skip('handleScheduledList', () => {
  it('returns pending actions for the subreddit', async () => {
    const ctx = makeCtx();
    const a = makeTestAction('testsub');
    await saveScheduledActionV2(ctx.redis, a);
    const result = await handleScheduledList(ctx, 'testsub');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.actions).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// handleScheduledCreate
// ---------------------------------------------------------------------------

describe.skip('handleScheduledCreate', () => {
  it('saves the action, calls scheduler.runJob, and returns the action', async () => {
    const ctx = makeCtx();
    const result = await handleScheduledCreate(ctx, {
      subreddit: 'testsub',
      target_kind: 'post',
      target_id: 't3_abc',
      target_title_snapshot: 'My Post',
      action_type: 'lock',
      scheduled_for: Date.now() + 60_000,
    });
    expect(result.ok).toBe(true);
    expect(ctx.sched.jobs).toHaveLength(1);
    expect((ctx.sched.jobs[0] as { name: string }).name).toBe('modsteward:scheduled_v2:execute');
  });

  it('posts to mod discussions on create', async () => {
    const ctx = makeCtx();
    await handleScheduledCreate(ctx, {
      subreddit: 'testsub', target_kind: 'post', target_id: 't3_abc',
      target_title_snapshot: 'My Post', action_type: 'lock', scheduled_for: Date.now() + 60_000,
    });
    expect(ctx.discussions.posts.length).toBeGreaterThan(0);
    expect(ctx.discussions.posts[0]).toContain('My Post');
  });

  it('returns SCHEDULER_ENQUEUE_FAILED and marks record failed when runJob throws', async () => {
    const sched = makeScheduler();
    sched.runJob = async () => { throw new Error('scheduler down'); };
    const ctx = makeCtx({ scheduler: sched });
    const result = await handleScheduledCreate(ctx, {
      subreddit: 'testsub', target_kind: 'post', target_id: 't3_abc',
      target_title_snapshot: 'My Post', action_type: 'lock', scheduled_for: Date.now() + 60_000,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('SCHEDULER_ENQUEUE_FAILED');
  });
});

// ---------------------------------------------------------------------------
// handleScheduledPatch
// ---------------------------------------------------------------------------

describe.skip('handleScheduledPatch', () => {
  it('cancelled: marks action cancelled and calls cancelJob', async () => {
    const ctx = makeCtx();
    const a = makeTestAction('testsub', { devvit_job_id: 'job-xyz' });
    await saveScheduledActionV2(ctx.redis, a);

    const result = await handleScheduledPatch(ctx, { subreddit: 'testsub', id: a.id, cancelled: true });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.action.status).toBe('cancelled');
    expect(ctx.sched.cancelled).toContain('job-xyz');
  });

  it('scheduled_for: updates the scheduled time', async () => {
    const ctx = makeCtx();
    const a = makeTestAction('testsub');
    await saveScheduledActionV2(ctx.redis, a);
    const newTime = Date.now() + 120_000;

    const result = await handleScheduledPatch(ctx, { subreddit: 'testsub', id: a.id, scheduled_for: newTime });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.action.scheduled_for).toBe(newTime);
  });

  it('returns NOT_FOUND for unknown id', async () => {
    const ctx = makeCtx();
    const result = await handleScheduledPatch(ctx, { subreddit: 'testsub', id: 'nope', cancelled: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('NOT_FOUND');
  });
});

// ---------------------------------------------------------------------------
// handleScheduledExecute (Run now)
// ---------------------------------------------------------------------------

describe.skip('handleScheduledExecute', () => {
  it('executes the action, marks it executed, returns the action', async () => {
    const ctx = makeCtx();
    const a = makeTestAction('testsub', { action_type: 'lock', devvit_job_id: 'job-1' });
    await saveScheduledActionV2(ctx.redis, a);

    const result = await handleScheduledExecute(ctx, { subreddit: 'testsub', id: a.id });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.action.status).toBe('executed');
      expect(result.data.action.executed_at).toBeTruthy();
    }
    expect(ctx.redditClient.calls).toContain('lock:t3_abc123');
  });

  it('calls cancelJob best-effort after run-now', async () => {
    const ctx = makeCtx();
    const a = makeTestAction('testsub', { devvit_job_id: 'job-cleanup' });
    await saveScheduledActionV2(ctx.redis, a);

    await handleScheduledExecute(ctx, { subreddit: 'testsub', id: a.id });
    expect(ctx.sched.cancelled).toContain('job-cleanup');
  });

  it('returns ALREADY_EXECUTED for an already-executed action', async () => {
    const ctx = makeCtx();
    const a = makeTestAction('testsub', { status: 'executed', executed_at: Date.now() });
    await saveScheduledActionV2(ctx.redis, a);

    const result = await handleScheduledExecute(ctx, { subreddit: 'testsub', id: a.id });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('ALREADY_EXECUTED');
  });

  it('returns NOT_FOUND for unknown action', async () => {
    const ctx = makeCtx();
    const result = await handleScheduledExecute(ctx, { subreddit: 'testsub', id: 'nope' });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('NOT_FOUND');
  });

  it('marks action failed and posts mod discussion when Reddit API throws', async () => {
    const redditClient = makeRedditClient();
    redditClient.lockPost = async () => { throw new Error('Reddit 503'); };
    const ctx = makeCtx({ reddit: redditClient });
    const a = makeTestAction('testsub', { action_type: 'lock' });
    await saveScheduledActionV2(ctx.redis, a);

    const result = await handleScheduledExecute(ctx, { subreddit: 'testsub', id: a.id });
    // Execute returns ok:true with the failed action, or the action row is marked failed
    // The worker path surfaces failure in the row; run-now can return the failed record
    const failedRow = result.ok
      ? result.data.action
      : null;

    if (failedRow) {
      expect(failedRow.status).toBe('failed');
    }
    expect(ctx.discussions.posts.some(p => p.includes('FAILED') || p.includes('failed'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// handleExecuteScheduledV2 (worker)
// ---------------------------------------------------------------------------

describe.skip('handleExecuteScheduledV2', () => {
  it('executes the action via the shared guard', async () => {
    const ctx = makeCtx();
    const a = makeTestAction('testsub', { action_type: 'approve' });
    await saveScheduledActionV2(ctx.redis, a);

    await handleExecuteScheduledV2({ id: a.id, subreddit: 'testsub' }, ctx);
    expect(ctx.redditClient.calls).toContain('approve:t3_abc123');
  });

  it('no-ops when action is already executed (race-free guard)', async () => {
    const ctx = makeCtx();
    const a = makeTestAction('testsub', { status: 'executed', executed_at: Date.now() });
    await saveScheduledActionV2(ctx.redis, a);

    await handleExecuteScheduledV2({ id: a.id, subreddit: 'testsub' }, ctx);
    expect(ctx.redditClient.calls).toHaveLength(0);
  });

  it('does not throw on missing action — logs and returns', async () => {
    const ctx = makeCtx();
    await expect(
      handleExecuteScheduledV2({ id: 'nonexistent', subreddit: 'testsub' }, ctx),
    ).resolves.toBeUndefined();
  });
});
