import { requireModerator, ForbiddenError } from './requireModerator.ts';
import type { ModeratorCtx } from './requireModerator.ts';

type SortedEntry = { score: number; member: string };

function makeMockRedis() {
  const _store: Map<string, string> = new Map();
  return {
    _store,
    get: async (k: string) => _store.get(k),
    set: async (k: string, v: string) => { _store.set(k, v); },
    zAdd: async (_k: string, _members: SortedEntry[]) => {},
    zRem: async (_k: string, _members: string[]) => {},
    zRange: async (_k: string) => [] as string[],
  };
}

function makeCtx(
  currentUsername: string,
  modUsernames: string[],
  redis = makeMockRedis(),
): ModeratorCtx & { _getModeratorsCallCount: number } {
  let _getModeratorsCallCount = 0;
  return {
    redis,
    reddit: {
      getCurrentUsername: async () => currentUsername,
      getModerators: async () => {
        _getModeratorsCallCount++;
        return modUsernames.map(username => ({ username }));
      },
    },
    get _getModeratorsCallCount() { return _getModeratorsCallCount; },
  };
}

describe('requireModerator', () => {
  it('resolves when the current user is a moderator', async () => {
    const ctx = makeCtx('moduser', ['moduser', 'othermod']);
    const user = await requireModerator(ctx, 'testsub');
    expect(user).toEqual({ name: 'moduser' });
  });

  it('throws ForbiddenError when the current user is not a moderator', async () => {
    const ctx = makeCtx('randouser', ['moduser', 'othermod']);
    await expect(requireModerator(ctx, 'testsub')).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('is case-insensitive for username comparison', async () => {
    const ctx = makeCtx('ModUser', ['moduser']);
    const user = await requireModerator(ctx, 'testsub');
    expect(user.name).toBe('ModUser');
  });

  it('calls getModerators on cache miss', async () => {
    const ctx = makeCtx('moduser', ['moduser']);
    await requireModerator(ctx, 'testsub');
    expect(ctx._getModeratorsCallCount).toBe(1);
  });

  it('uses cached mod list and does not call getModerators again within TTL', async () => {
    const redis = makeMockRedis();
    const ctx = makeCtx('moduser', ['moduser'], redis);

    await requireModerator(ctx, 'testsub'); // populates cache
    await requireModerator(ctx, 'testsub'); // should hit cache
    expect(ctx._getModeratorsCallCount).toBe(1);
  });

  it('gracefully handles malformed cache and re-fetches', async () => {
    const redis = makeMockRedis();
    redis._store.set('modsteward:mod_cache:testsub', 'not-json{{{');
    const ctx = makeCtx('moduser', ['moduser'], redis);

    const user = await requireModerator(ctx, 'testsub');
    expect(user.name).toBe('moduser');
    expect(ctx._getModeratorsCallCount).toBe(1);
  });

  it('throws ForbiddenError when getCurrentUsername returns undefined', async () => {
    const redis = makeMockRedis();
    const ctx: ModeratorCtx = {
      redis,
      reddit: {
        getCurrentUsername: async () => undefined,
        getModerators: async () => [{ username: 'moduser' }],
      },
    };
    await expect(requireModerator(ctx, 'testsub')).rejects.toBeInstanceOf(ForbiddenError);
  });
});
