import { handleRemovalScribe } from './removalScribe';
import type { HandlerContext } from '../types/index';
import type { ModAction } from '@devvit/protos';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeEvent(overrides: Partial<ModAction> = {}): ModAction {
  return {
    action: 'removelink',
    targetPost: { id: 't3_abc123' } as ModAction['targetPost'],
    moderator: { name: 'moduser' } as ModAction['moderator'],
    subreddit: { name: 'testsub' } as ModAction['subreddit'],
    ...overrides,
  };
}

function makeContext(overrides: Partial<HandlerContext> = {}): HandlerContext {
  return {
    redis: {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue(undefined),
      zAdd: jest.fn().mockResolvedValue(undefined),
      zRange: jest.fn().mockResolvedValue([]),
    },
    reddit: {
      getPostById: jest.fn().mockResolvedValue({
        title: 'Test post',
        body: 'Test body content',
        authorName: 'testuser',
        permalink: '/r/test/comments/abc123/test_post',
      }),
      getCommentById: jest.fn().mockResolvedValue({
        body: 'Test comment body',
        authorName: 'testuser',
        permalink: '/r/test/comments/abc123/test_post/def456',
      }),
      addModNote: jest.fn().mockResolvedValue(undefined),
      modMail: {
        getConversations: jest.fn().mockResolvedValue({
          conversations: {},
        }),
      },
    },
    ...overrides,
  } as HandlerContext;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('handleRemovalScribe', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('skips duplicate events', async () => {
    const ctx = makeContext();
    // idempotency key already set — all redis.get calls return '1'
    (ctx.redis.get as jest.Mock).mockResolvedValue('1');

    await handleRemovalScribe(makeEvent(), ctx);

    expect(ctx.reddit.addModNote).not.toHaveBeenCalled();
  });

  it('writes mod note on first removal with default SPAM_WARNING label', async () => {
    const ctx = makeContext();
    // redis.get returns null for every key (no settings, no idempotency key)
    (ctx.redis.get as jest.Mock).mockResolvedValue(null);

    await handleRemovalScribe(makeEvent(), ctx);

    expect(ctx.reddit.addModNote).toHaveBeenCalledTimes(1);
    const callArg = (ctx.reddit.addModNote as jest.Mock).mock.calls[0][0];
    expect(callArg.note).toContain('Removed post');
    expect(callArg.note).not.toContain('[ModSteward]');
    expect(callArg.label).toBe('SPAM_WARNING');
  });

  it('uses dynamic noteLabel based on removal history', async () => {
    const ctx = makeContext();
    const now = Date.now();

    // Mock zRange to return 2 prior removal IDs for testuser
    (ctx.redis as unknown as { zRange: jest.Mock }).zRange = jest.fn((key: string) => {
      if (key === 'modsteward:user:removals:v2:testuser') {
        return Promise.resolve(['t3_old1', 't3_old2']);
      }
      return Promise.resolve([]);
    });
    // Mock get calls to return the removal records themselves
    (ctx.redis.get as jest.Mock).mockImplementation((key: string) => {
      if (key === 'modsteward:removal:t3_old1' || key === 'modsteward:removal:t3_old2') {
        return Promise.resolve(JSON.stringify({
          author: 'testuser',
          removedAt: now - 100000,
          contentId: key,
          contentType: 'post',
          title: null,
          body: 'old removal',
          removedBy: 'moduser',
          citedRule: null,
          subredditName: 'testsub',
          noteWritten: true,
          permalink: '/r/testsub/comments/abc',
          recentModmailCount: 0,
        }));
      }
      return Promise.resolve(null);
    });

    await handleRemovalScribe(makeEvent(), ctx);

    expect(ctx.reddit.addModNote).toHaveBeenCalledTimes(1);
    const callArg = (ctx.reddit.addModNote as jest.Mock).mock.calls[0][0];
    expect(callArg.label).toBe('ABUSE_WARNING'); // 2 prior removals → 3rd removal → ABUSE_WARNING
  });

  it('modmail fetch failure does not block note write', async () => {
    const ctx = makeContext();
    (ctx.redis.get as jest.Mock).mockResolvedValue(null);
    (ctx.reddit.modMail.getConversations as jest.Mock).mockRejectedValue(
      new Error('network')
    );

    await handleRemovalScribe(makeEvent(), ctx);

    expect(ctx.reddit.addModNote).toHaveBeenCalledTimes(1);
    const callArg = (ctx.reddit.addModNote as jest.Mock).mock.calls[0][0];
    // recentModmailCount defaults to 0 → no modmail line in note
    expect(callArg.note).not.toContain('modmail');
    expect(callArg.note).toContain('Removed post');
  });

  // 4.4 — removalScribeEnabled: false early return
  it('skips entirely when removalScribeEnabled is false', async () => {
    const ctx = makeContext();
    (ctx.redis.get as jest.Mock).mockResolvedValue(null);

    await handleRemovalScribe(makeEvent(), ctx, { removalScribeEnabled: false });

    expect(ctx.reddit.getPostById).not.toHaveBeenCalled();
    expect(ctx.reddit.addModNote).not.toHaveBeenCalled();
    expect(ctx.redis.set).not.toHaveBeenCalled();
  });

  // 4.1 — end-to-end happy path: removal record stored, idempotency key set,
  //        modnote called with correct args, audit entry written
  it('happy path: stores removal record, sets idempotency key, writes note, writes audit', async () => {
    const ctx = makeContext();
    const setMock = ctx.redis.set as jest.Mock;
    (ctx.redis.get as jest.Mock).mockResolvedValue(null);

    await handleRemovalScribe(makeEvent(), ctx);

    // addModNote called once with the right shape
    expect(ctx.reddit.addModNote).toHaveBeenCalledTimes(1);
    const noteArg = (ctx.reddit.addModNote as jest.Mock).mock.calls[0][0];
    expect(noteArg.subreddit).toBe('testsub');
    expect(noteArg.user).toBe('testuser');
    expect(noteArg.note).toContain('Removed post');
    expect(noteArg.note).not.toContain('[ModSteward]');
    expect(['SPAM_WARNING', 'ABUSE_WARNING', 'BOT_BAN']).toContain(noteArg.label);

    const setCalls: string[] = setMock.mock.calls.map((c: unknown[]) => c[0] as string);

    // RemovalRecord stored under modsteward:removal:<contentId>
    expect(setCalls.some((k) => k.startsWith('modsteward:removal:t3_abc123'))).toBe(true);

    // User index updated via zAdd (sorted set, atomic — avoids race conditions)
    const zAddMock = (ctx.redis as unknown as { zAdd: jest.Mock }).zAdd;
    expect(zAddMock).toHaveBeenCalledWith(
      expect.stringContaining('modsteward:user:removals:v2:testuser'),
      expect.objectContaining({ member: 't3_abc123' }),
    );

    // Idempotency key set under modsteward:note:written:<contentId>
    expect(setCalls.some((k) => k.startsWith('modsteward:note:written:t3_abc123'))).toBe(true);

    // Audit entry written under modsteward:audit:...
    expect(setCalls.some((k) => k.startsWith('modsteward:audit:'))).toBe(true);
  });
});
