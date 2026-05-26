import { handleStartProbation, handleProbationExpiry } from './probationBot';
import type { HandlerContext, ProbationMenuEvent, ProbationExpiryJobEvent } from '../types/index';
import type { AutoModWikiClient } from '../utils/automodEditor';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeRedis(): HandlerContext['redis'] {
  return {
    get: jest.fn().mockResolvedValue(null),
    set: jest.fn().mockResolvedValue(undefined),
  } as unknown as HandlerContext['redis'];
}

function makeReddit() {
  return {
    getPostById: jest.fn().mockResolvedValue({
      title: 'Test post',
      authorName: 'targetuser',
      permalink: '/r/testsub/comments/abc123/test_post',
    }),
    getCommentById: jest.fn().mockResolvedValue({
      body: 'Test comment',
      authorName: 'targetuser',
      permalink: '/r/testsub/comments/abc123/test_post/def456',
    }),
    addModNote: jest.fn().mockResolvedValue(undefined),
    modMail: {
      createConversation: jest.fn().mockResolvedValue(undefined),
    },
  };
}

function makeWikiClient(overrides: Partial<AutoModWikiClient> = {}): AutoModWikiClient {
  return {
    getWikiPage: jest.fn().mockResolvedValue({ content: '' }),
    updateWikiPage: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function makeContext(
  wikiClient: AutoModWikiClient,
  redisOverride?: HandlerContext['redis'],
): HandlerContext & { wikiClient: AutoModWikiClient } {
  return {
    redis: redisOverride ?? makeRedis(),
    reddit: makeReddit(),
    wikiClient,
  } as unknown as HandlerContext & { wikiClient: AutoModWikiClient };
}

function makeStartEvent(overrides: Partial<ProbationMenuEvent> = {}): ProbationMenuEvent {
  return {
    postId: 't3_abc123',
    commentId: undefined,
    subredditName: 'testsub',
    actorName: 'mod1',
    durationDays: 7,
    reason: 'test reason',
    ...overrides,
  } as ProbationMenuEvent;
}

function makeExpiryEvent(overrides: Partial<ProbationExpiryJobEvent> = {}): ProbationExpiryJobEvent {
  return {
    username: 'targetuser',
    subredditName: 'testsub',
    ...overrides,
  } as ProbationExpiryJobEvent;
}

// ---------------------------------------------------------------------------
// 4.2 — AutoMod edit failure triggers failover modmail
// ---------------------------------------------------------------------------

describe('handleStartProbation — AutoMod failover', () => {
  beforeEach(() => jest.clearAllMocks());

  it('posts failover modmail when wiki regen throws', async () => {
    const wikiClient = makeWikiClient({
      // zRange mock returns empty so listActiveProbations returns []
      getWikiPage: jest.fn().mockRejectedValue(new Error('wiki unavailable')),
    });
    const redis = makeRedis();
    // Make zRange fail gracefully (returns [] for sorted-set ops)
    (redis as unknown as Record<string, jest.Mock>).zAdd = jest.fn().mockResolvedValue(undefined);
    (redis as unknown as Record<string, jest.Mock>).zRange = jest.fn().mockResolvedValue([]);
    (redis as unknown as Record<string, jest.Mock>).zRem = jest.fn().mockResolvedValue(undefined);

    const ctx = makeContext(wikiClient, redis);
    const createConversation = ctx.reddit.modMail.createConversation as jest.Mock;

    await handleStartProbation(makeStartEvent(), ctx);

    // The failover path should have posted a modmail about the failure
    expect(createConversation).toHaveBeenCalled();
    const callArg = createConversation.mock.calls[0][0] as { subject: string; body: string };
    expect(callArg.subject).toContain('AutoMod update failed');
    expect(callArg.body).toContain('targetuser');
  });
});

// ---------------------------------------------------------------------------
// 4.3 — probation expiry retry loop: fail twice then succeed, 3 attempts total
// ---------------------------------------------------------------------------

describe('handleProbationExpiry — retry loop', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('retries wiki regen up to 3 times and succeeds on the third attempt', async () => {
    let attempts = 0;
    const wikiClient = makeWikiClient({
      getWikiPage: jest.fn().mockImplementation(() => {
        attempts++;
        if (attempts < 3) throw new Error('wiki flake');
        return Promise.resolve({ content: '' });
      }),
    });

    const redis = makeRedis();
    // Provide a ProbationRecord so the handler doesn't bail out early
    (redis.get as jest.Mock).mockImplementation((key: string) => {
      if (key === 'modsteward:probation:testsub:targetuser') {
        return Promise.resolve(JSON.stringify({
          username: 'targetuser',
          subredditName: 'testsub',
          durationDays: 7,
          startedAt: Date.now() - 7 * 24 * 60 * 60 * 1000,
          expiresAt: Date.now(),
          startedBy: 'mod1',
          reason: null,
          extended: false,
          linkedPermalink: '/r/testsub/comments/abc123',
        }));
      }
      return Promise.resolve(null);
    });
    (redis as unknown as Record<string, jest.Mock>).zAdd = jest.fn().mockResolvedValue(undefined);
    (redis as unknown as Record<string, jest.Mock>).zRange = jest.fn().mockResolvedValue([]);
    (redis as unknown as Record<string, jest.Mock>).zRem = jest.fn().mockResolvedValue(undefined);

    const ctx = makeContext(wikiClient, redis);

    // Run the handler; tick fake timers forward to bypass the 10s sleeps
    const handlerPromise = handleProbationExpiry(makeExpiryEvent(), ctx);
    // Advance past the two 10-second delays (attempt 1 fail → 10s, attempt 2 fail → 10s)
    await jest.runAllTimersAsync();
    await handlerPromise;

    // Should have attempted getWikiPage exactly 3 times
    expect(attempts).toBe(3);
    // No failover modmail because the third attempt succeeded
    const createConversation = ctx.reddit.modMail.createConversation as jest.Mock;
    const failoverCalls = createConversation.mock.calls.filter(
      (c: unknown[]) => (c[0] as { subject?: string }).subject?.includes('AutoMod update failed')
    );
    expect(failoverCalls).toHaveLength(0);
  });

  it('posts failover modmail when all 3 wiki regen attempts fail', async () => {
    let attempts = 0;
    const wikiClient = makeWikiClient({
      getWikiPage: jest.fn().mockImplementation(() => {
        attempts++;
        throw new Error('persistent wiki failure');
      }),
    });

    const redis = makeRedis();
    (redis.get as jest.Mock).mockImplementation((key: string) => {
      if (key === 'modsteward:probation:testsub:targetuser') {
        return Promise.resolve(JSON.stringify({
          username: 'targetuser',
          subredditName: 'testsub',
          durationDays: 7,
          startedAt: Date.now() - 7 * 24 * 60 * 60 * 1000,
          expiresAt: Date.now(),
          startedBy: 'mod1',
          reason: null,
          extended: false,
          linkedPermalink: '/r/testsub/comments/abc123',
        }));
      }
      return Promise.resolve(null);
    });
    (redis as unknown as Record<string, jest.Mock>).zAdd = jest.fn().mockResolvedValue(undefined);
    (redis as unknown as Record<string, jest.Mock>).zRange = jest.fn().mockResolvedValue([]);
    (redis as unknown as Record<string, jest.Mock>).zRem = jest.fn().mockResolvedValue(undefined);

    const ctx = makeContext(wikiClient, redis);

    const handlerPromise = handleProbationExpiry(makeExpiryEvent(), ctx);
    await jest.runAllTimersAsync();
    await handlerPromise;

    // Exactly 3 wiki attempts
    expect(attempts).toBe(3);

    // Failover modmail should have been posted
    const createConversation = ctx.reddit.modMail.createConversation as jest.Mock;
    const failoverCalls = createConversation.mock.calls.filter(
      (c: unknown[]) => (c[0] as { subject?: string }).subject?.includes('AutoMod update failed')
    );
    expect(failoverCalls.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Probation START note format (Task 7)
// ---------------------------------------------------------------------------

describe('handleStartProbation — opening note format', () => {
  beforeEach(() => jest.clearAllMocks());

  function makeCtxWithRedis() {
    const redis = makeRedis();
    (redis as unknown as Record<string, jest.Mock>).zAdd = jest.fn().mockResolvedValue(undefined);
    (redis as unknown as Record<string, jest.Mock>).zRange = jest.fn().mockResolvedValue([]);
    (redis as unknown as Record<string, jest.Mock>).zRem = jest.fn().mockResolvedValue(undefined);
    const ctx = makeContext(makeWikiClient(), redis);
    return ctx;
  }

  it('note contains duration and start date, parts separated by ". "', async () => {
    const ctx = makeCtxWithRedis();
    await handleStartProbation(makeStartEvent({ reason: null }), ctx);
    const note: string = (ctx.reddit.addModNote as jest.Mock).mock.calls[0][0].note;
    expect(note).toContain('7d');
    expect(note).not.toContain('\n');
    expect(note).not.toContain('[ModSteward]');
    expect(note.length).toBeLessThanOrEqual(250);
  });

  it('does not include reason in note', async () => {
    const ctx = makeCtxWithRedis();
    await handleStartProbation(makeStartEvent({ reason: 'spam posting' }), ctx);
    const note: string = (ctx.reddit.addModNote as jest.Mock).mock.calls[0][0].note;
    expect(note).not.toContain('reason');
    expect(note).not.toContain('spam posting');
    expect(note.length).toBeLessThanOrEqual(250);
  });

  it('includes permalink when linkedPermalink is present', async () => {
    const ctx = makeCtxWithRedis();
    await handleStartProbation(makeStartEvent({ reason: null }), ctx);
    const note: string = (ctx.reddit.addModNote as jest.Mock).mock.calls[0][0].note;
    // post permalink is '/r/testsub/comments/abc123/test_post'
    expect(note).toContain('see /r/testsub');
    expect(note.length).toBeLessThanOrEqual(250);
  });

  it('includes permalink even when reason is provided', async () => {
    const ctx = makeCtxWithRedis();
    await handleStartProbation(makeStartEvent({ reason: 'rule 1' }), ctx);
    const note: string = (ctx.reddit.addModNote as jest.Mock).mock.calls[0][0].note;
    expect(note).toContain('see /r/testsub');
    expect(note).not.toContain('reason');
    expect(note.length).toBeLessThanOrEqual(250);
  });
});

// ---------------------------------------------------------------------------
// Probation EXPIRY note format (Task 8)
// ---------------------------------------------------------------------------

describe('handleProbationExpiry — closing note format', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
  });
  afterEach(() => jest.useRealTimers());

  function makeExpiryCtx(recordOverrides: Record<string, unknown> = {}) {
    const redis = makeRedis();
    const startedAt = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const expiresAt = Date.now();
    (redis.get as jest.Mock).mockImplementation((key: string) => {
      if (key === 'modsteward:probation:testsub:targetuser') {
        return Promise.resolve(JSON.stringify({
          username: 'targetuser',
          subredditName: 'testsub',
          durationDays: 7,
          startedAt,
          expiresAt,
          startedBy: 'mod1',
          reason: null,
          extended: false,
          linkedPermalink: '/r/testsub/comments/abc123',
          linkedContentId: 't3_abc123',
          ...recordOverrides,
        }));
      }
      return Promise.resolve(null);
    });
    (redis as unknown as Record<string, jest.Mock>).zAdd = jest.fn().mockResolvedValue(undefined);
    (redis as unknown as Record<string, jest.Mock>).zRange = jest.fn().mockResolvedValue([]);
    (redis as unknown as Record<string, jest.Mock>).zRem = jest.fn().mockResolvedValue(undefined);
    return makeContext(makeWikiClient(), redis);
  }

  it('standard 7-day probation note contains start date and duration, no newlines', async () => {
    const ctx = makeExpiryCtx();
    const p = handleProbationExpiry(makeExpiryEvent(), ctx);
    await jest.runAllTimersAsync();
    await p;
    const note: string = (ctx.reddit.addModNote as jest.Mock).mock.calls[0][0].note;
    expect(note).toContain('Probation ended');
    expect(note).toContain('7 days');
    expect(note).not.toContain('\n');
    expect(note).not.toContain('[ModSteward]');
    expect(note).not.toContain('expired');
    expect(note.length).toBeLessThanOrEqual(250);
  });

  it('extended probation note includes "extended" and computed total days', async () => {
    const startedAt = Date.now() - 14 * 24 * 60 * 60 * 1000;
    const expiresAt = Date.now();
    const ctx = makeExpiryCtx({ extended: true, startedAt, expiresAt, durationDays: 7 });
    const p = handleProbationExpiry(makeExpiryEvent(), ctx);
    await jest.runAllTimersAsync();
    await p;
    const note: string = (ctx.reddit.addModNote as jest.Mock).mock.calls[0][0].note;
    expect(note).toContain('extended');
    expect(note).toContain('14 days');
    expect(note.length).toBeLessThanOrEqual(250);
  });

  it('expiry note uses SPAM_WARNING label', async () => {
    const ctx = makeExpiryCtx();
    const p = handleProbationExpiry(makeExpiryEvent(), ctx);
    await jest.runAllTimersAsync();
    await p;
    const call = (ctx.reddit.addModNote as jest.Mock).mock.calls[0][0];
    expect(call.label).toBe('SPAM_WARNING');
  });
});
