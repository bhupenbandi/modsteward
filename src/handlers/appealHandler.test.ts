import { handleAppealContext } from './appealHandler';
import * as appealContext from '../utils/appealContext';
import type { HandlerContext, ModMail, RemovalRecord } from '../types/index';

jest.mock('../utils/appealContext');
const mockGetRecentRemovals = appealContext.getRecentRemovals as jest.MockedFunction<typeof appealContext.getRecentRemovals>;
const mockFormatAppealContext = appealContext.formatAppealContext as jest.MockedFunction<typeof appealContext.formatAppealContext>;

function makeRecord(): RemovalRecord {
  return {
    contentId: 't3_abc',
    contentType: 'post',
    title: 'Test',
    body: 'body text',
    author: 'testuser',
    removedBy: 'moduser',
    removedAt: Date.now(),
    citedRule: null,
    subredditName: 'testsub',
    noteWritten: true,
    permalink: '/r/testsub/comments/abc',
    recentModmailCount: 0,
  };
}

function makeEvent(overrides: Partial<ModMail> = {}): ModMail {
  return {
    conversationId: 'conv123',
    messageAuthor: { name: 'testuser' },
    messageAuthorType: 'ParticipatingAs_PARTICIPANT_USER',
    conversationSubreddit: { name: 'testsub' },
    ...overrides,
  };
}

function makeContext(storeInit: Record<string, string> = {}): HandlerContext {
  const store = new Map(Object.entries(storeInit));
  return {
    redis: {
      get: jest.fn((key: string) => Promise.resolve(store.get(key))),
      set: jest.fn((key: string, value: string) => { store.set(key, value); return Promise.resolve(); }),
    },
    reddit: {
      getPostById: jest.fn(),
      getCommentById: jest.fn(),
      addModNote: jest.fn(),
      modMail: {
        getConversations: jest.fn().mockResolvedValue({ conversations: {} }),
        replyToConversation: jest.fn().mockResolvedValue(undefined),
      },
    },
  } as unknown as HandlerContext;
}

describe('handleAppealContext', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFormatAppealContext.mockReturnValue('**[ModSteward] Appeal Context**');
  });

  it('returns early when messageAuthorType is not user', async () => {
    const ctx = makeContext();
    await handleAppealContext(makeEvent({ messageAuthorType: 'ParticipatingAs_PARTICIPATING_MOD' }), ctx);
    expect(mockGetRecentRemovals).not.toHaveBeenCalled();
  });

  it('returns early when no author name present', async () => {
    const ctx = makeContext();
    await handleAppealContext(makeEvent({ messageAuthor: undefined }), ctx);
    expect(mockGetRecentRemovals).not.toHaveBeenCalled();
  });

  it('returns early when getRecentRemovals returns empty array', async () => {
    mockGetRecentRemovals.mockResolvedValue([]);
    const ctx = makeContext();
    await handleAppealContext(makeEvent(), ctx);
    expect(ctx.reddit.modMail.replyToConversation).not.toHaveBeenCalled();
  });

  it('returns early when idempotency key already exists', async () => {
    mockGetRecentRemovals.mockResolvedValue([makeRecord()]);
    const ctx = makeContext({ 'modsteward:appeal:posted:conv123': '1' });
    await handleAppealContext(makeEvent(), ctx);
    expect(ctx.reddit.modMail.replyToConversation).not.toHaveBeenCalled();
  });

  it('posts context note when removal history exists and key not set', async () => {
    mockGetRecentRemovals.mockResolvedValue([makeRecord()]);
    const ctx = makeContext();
    await handleAppealContext(makeEvent(), ctx);
    expect(ctx.reddit.modMail.replyToConversation).toHaveBeenCalledTimes(1);
    const args = (ctx.reddit.modMail.replyToConversation as jest.Mock).mock.calls[0][0];
    expect(args.conversationId).toBe('conv123');
    expect(args.isInternal).toBe(true);
  });

  it('sets idempotency key after posting', async () => {
    mockGetRecentRemovals.mockResolvedValue([makeRecord()]);
    const ctx = makeContext();
    await handleAppealContext(makeEvent(), ctx);
    expect(ctx.redis.set).toHaveBeenCalledWith(
      'modsteward:appeal:posted:conv123',
      '1',
      expect.objectContaining({ expiration: expect.any(Date) })
    );
  });
});
