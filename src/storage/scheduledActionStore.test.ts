import {
  saveScheduledActionV2,
  getScheduledActionV2,
  listPendingActions,
  updateActionStatus,
  newActionId,
} from './scheduledActionStore.ts';
import type { ScheduledActionV2 } from '../types/index.ts';

// ---------------------------------------------------------------------------
// Minimal Redis mock
// ---------------------------------------------------------------------------

type SortedEntry = { score: number; member: string };

function makeMockRedis() {
  const _store: Map<string, string> = new Map();
  const _sets: Map<string, SortedEntry[]> = new Map();
  return {
    _store,
    _sets,
    get: async (k: string) => _store.get(k),
    set: async (k: string, v: string) => { _store.set(k, v); },
    zAdd: async (k: string, members: SortedEntry[]) => {
      const existing = _sets.get(k) ?? [];
      for (const m of members) {
        const idx = existing.findIndex(e => e.member === m.member);
        if (idx >= 0) existing[idx] = m; else existing.push(m);
      }
      existing.sort((a, b) => a.score - b.score);
      _sets.set(k, existing);
    },
    zRem: async (k: string, members: string[]) => {
      const existing = _sets.get(k) ?? [];
      _sets.set(k, existing.filter(e => !members.includes(e.member)));
    },
    zRange: async (k: string) => {
      return (_sets.get(k) ?? []).map(e => e.member);
    },
  };
}

function makeTestAction(overrides: Partial<ScheduledActionV2> = {}): ScheduledActionV2 {
  const now = Date.now();
  return {
    id: newActionId(),
    subreddit: 'testsub',
    target_kind: 'post',
    target_id: 't3_abc123',
    target_title_snapshot: 'Test Post Title',
    action_type: 'lock',
    scheduled_for: now + 60_000,
    reason: null,
    scheduled_by: 'testmod',
    status: 'pending',
    executed_at: null,
    failure_reason: null,
    devvit_job_id: 'devvit-job-1',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

// v1.1: dashboard feature deferred from initial release.
// Re-enable when dashboard ships.
describe.skip('scheduledActionStore', () => {
  describe('saveScheduledActionV2 + getScheduledActionV2', () => {
    it('round-trips a scheduled action', async () => {
      const redis = makeMockRedis();
      const a = makeTestAction();
      await saveScheduledActionV2(redis, a);
      const retrieved = await getScheduledActionV2(redis, a.subreddit, a.id);
      expect(retrieved).toMatchObject({ id: a.id, action_type: a.action_type, status: 'pending' });
    });

    it('returns null for unknown id', async () => {
      const redis = makeMockRedis();
      const result = await getScheduledActionV2(redis, 'testsub', 'nonexistent');
      expect(result).toBeNull();
    });

    it('returns null for malformed JSON', async () => {
      const redis = makeMockRedis();
      redis._store.set('modsteward:scheduled:v2:testsub:bad-id', 'not-json{{{');
      const result = await getScheduledActionV2(redis, 'testsub', 'bad-id');
      expect(result).toBeNull();
    });

    it('sets TTL to scheduled_for + 48 hours', async () => {
      const redis = makeMockRedis();
      const setArgs: Array<[string, string, unknown]> = [];
      const originalSet = redis.set.bind(redis);
      (redis as unknown as { set: (...a: unknown[]) => Promise<void> }).set =
        async (k: unknown, v: unknown, opts?: unknown) => {
          setArgs.push([k as string, v as string, opts]);
          return originalSet(k as string, v as string);
        };
      const a = makeTestAction();
      await saveScheduledActionV2(redis, a);
      const opts = setArgs[0][2] as { expiration?: Date } | undefined;
      expect(opts?.expiration?.getTime()).toBe(a.scheduled_for + 48 * 60 * 60 * 1000);
    });

    it('adds to pending sorted set when status is pending', async () => {
      const redis = makeMockRedis();
      const a = makeTestAction();
      await saveScheduledActionV2(redis, a);
      const members = redis._sets.get('modsteward:scheduled:v2:pending:testsub') ?? [];
      expect(members.some(m => m.member === a.id)).toBe(true);
    });

    it('does not add to pending set when status is not pending', async () => {
      const redis = makeMockRedis();
      const a = makeTestAction({ status: 'cancelled' });
      await saveScheduledActionV2(redis, a);
      const members = redis._sets.get('modsteward:scheduled:v2:pending:testsub') ?? [];
      expect(members).toHaveLength(0);
    });
  });

  describe('listPendingActions', () => {
    it('returns only pending actions', async () => {
      const redis = makeMockRedis();
      const a1 = makeTestAction({ target_id: 't3_1' });
      const a2 = makeTestAction({ id: newActionId(), target_id: 't3_2' });
      const a3 = makeTestAction({ id: newActionId(), target_id: 't3_3', status: 'executed' });
      await saveScheduledActionV2(redis, a1);
      await saveScheduledActionV2(redis, a2);
      await saveScheduledActionV2(redis, a3);
      const pending = await listPendingActions(redis, 'testsub');
      expect(pending).toHaveLength(2);
      expect(pending.every(a => a.status === 'pending')).toBe(true);
    });

    it('returns empty array when no pending actions', async () => {
      const redis = makeMockRedis();
      const result = await listPendingActions(redis, 'emptysub');
      expect(result).toEqual([]);
    });

    it('returns actions sorted by scheduled_for ascending', async () => {
      const redis = makeMockRedis();
      const now = Date.now();
      const a1 = makeTestAction({ id: newActionId(), scheduled_for: now + 120_000 });
      const a2 = makeTestAction({ id: newActionId(), scheduled_for: now + 60_000 });
      await saveScheduledActionV2(redis, a1);
      await saveScheduledActionV2(redis, a2);
      const pending = await listPendingActions(redis, 'testsub');
      expect(pending[0].scheduled_for).toBeLessThan(pending[1].scheduled_for);
    });
  });

  describe('updateActionStatus', () => {
    it('marks a pending action as executed and removes from pending set', async () => {
      const redis = makeMockRedis();
      const a = makeTestAction();
      await saveScheduledActionV2(redis, a);

      const now = Date.now();
      const updated = await updateActionStatus(redis, a.subreddit, a.id, {
        status: 'executed',
        executed_at: now,
      });
      expect(updated?.status).toBe('executed');
      expect(updated?.executed_at).toBe(now);

      const members = redis._sets.get('modsteward:scheduled:v2:pending:testsub') ?? [];
      expect(members.some(m => m.member === a.id)).toBe(false);
    });

    it('cancels a pending action', async () => {
      const redis = makeMockRedis();
      const a = makeTestAction();
      await saveScheduledActionV2(redis, a);

      const updated = await updateActionStatus(redis, a.subreddit, a.id, { status: 'cancelled' });
      expect(updated?.status).toBe('cancelled');
    });

    it('marks a failed action with failure_reason', async () => {
      const redis = makeMockRedis();
      const a = makeTestAction();
      await saveScheduledActionV2(redis, a);

      const updated = await updateActionStatus(redis, a.subreddit, a.id, {
        status: 'failed',
        failure_reason: 'Reddit API 503',
      });
      expect(updated?.status).toBe('failed');
      expect(updated?.failure_reason).toBe('Reddit API 503');
    });

    it('returns null for unknown id', async () => {
      const redis = makeMockRedis();
      const result = await updateActionStatus(redis, 'testsub', 'nope', { status: 'cancelled' });
      expect(result).toBeNull();
    });

    it('worker status-check guard: action already executed prevents double-fire', async () => {
      // Simulates the worker pattern: check status === 'pending' before acting
      const redis = makeMockRedis();
      const a = makeTestAction();
      await saveScheduledActionV2(redis, a);

      // First execution
      await updateActionStatus(redis, a.subreddit, a.id, { status: 'executed', executed_at: Date.now() });

      // Worker re-fires (race scenario): should detect status !== 'pending' and abort
      const current = await getScheduledActionV2(redis, a.subreddit, a.id);
      expect(current?.status).not.toBe('pending');
    });
  });
});
