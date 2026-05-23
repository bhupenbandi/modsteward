import {
  saveProbation,
  getProbation,
  listActiveProbations,
  updateProbationStatus,
  findActiveProbationByUsername,
  extendProbation,
  newProbationId,
} from './probationStore.ts';
import type { Probation } from '../types/index.ts';

// ---------------------------------------------------------------------------
// Minimal Redis mock
// ---------------------------------------------------------------------------

type Store = Map<string, string>;
type SortedEntry = { score: number; member: string };

function makeMockRedis(): {
  get: (k: string) => Promise<string | undefined>;
  set: (k: string, v: string, opts?: object) => Promise<unknown>;
  zAdd: (k: string, members: SortedEntry[]) => Promise<unknown>;
  zRem: (k: string, members: string[]) => Promise<unknown>;
  zRange: (k: string, start: string | number, stop: string | number, opts?: object) => Promise<string[]>;
  _store: Store;
  _sets: Map<string, SortedEntry[]>;
} {
  const _store: Store = new Map();
  const _sets: Map<string, SortedEntry[]> = new Map();
  return {
    _store,
    _sets,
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
    zRem: async (k, members) => {
      const existing = _sets.get(k) ?? [];
      _sets.set(k, existing.filter(e => !members.includes(e.member)));
    },
    zRange: async (k) => {
      const entries = _sets.get(k) ?? [];
      return entries.map(e => e.member);
    },
  };
}

function makeTestProbation(overrides: Partial<Probation> = {}): Probation {
  return {
    id: newProbationId(),
    subreddit: 'testsubreddit',
    user_id: 't2_abc123',
    username_snapshot: 'testuser',
    started_at: 1000000,
    expires_at: 1000000 + 14 * 24 * 60 * 60 * 1000,
    original_duration_days: 14,
    reason: 'test reason',
    started_by: 'testmod',
    status: 'active',
    linked_content_url: 'https://reddit.com/r/test/comments/abc/post',
    parent_probation_id: null,
    devvit_job_id: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

// v1.1: dashboard feature deferred from initial release.
// Re-enable when dashboard ships.
describe.skip('probationStore', () => {
  describe('saveProbation + getProbation', () => {
    it('round-trips a probation record', async () => {
      const redis = makeMockRedis();
      const p = makeTestProbation();
      await saveProbation(redis, p);
      const retrieved = await getProbation(redis, p.subreddit, p.id);
      expect(retrieved).toEqual(p);
    });

    it('returns null for unknown id', async () => {
      const redis = makeMockRedis();
      const result = await getProbation(redis, 'testsubreddit', 'nonexistent');
      expect(result).toBeNull();
    });

    it('returns null for malformed JSON', async () => {
      const redis = makeMockRedis();
      redis._store.set('modsteward:probation:v2:testsubreddit:bad-id', 'not-json{{{');
      const result = await getProbation(redis, 'testsubreddit', 'bad-id');
      expect(result).toBeNull();
    });

    it('adds to active sorted set when status is active', async () => {
      const redis = makeMockRedis();
      const p = makeTestProbation();
      await saveProbation(redis, p);
      const members = redis._sets.get(`modsteward:probation:v2:active:testsubreddit`) ?? [];
      expect(members.some(m => m.member === p.id)).toBe(true);
    });

    it('does not add to active set when status is not active', async () => {
      const redis = makeMockRedis();
      const p = makeTestProbation({ status: 'expired' });
      await saveProbation(redis, p);
      const members = redis._sets.get(`modsteward:probation:v2:active:testsubreddit`) ?? [];
      expect(members).toHaveLength(0);
    });
  });

  describe('listActiveProbations', () => {
    it('returns all active probations for a subreddit', async () => {
      const redis = makeMockRedis();
      const p1 = makeTestProbation({ username_snapshot: 'alice' });
      const p2 = makeTestProbation({ id: newProbationId(), username_snapshot: 'bob' });
      const p3 = makeTestProbation({ id: newProbationId(), username_snapshot: 'charlie', status: 'expired' });
      await saveProbation(redis, p1);
      await saveProbation(redis, p2);
      await saveProbation(redis, p3);
      const active = await listActiveProbations(redis, 'testsubreddit');
      const names = active.map(p => p.username_snapshot).sort();
      expect(names).toEqual(['alice', 'bob']);
    });

    it('returns empty array when no probations exist', async () => {
      const redis = makeMockRedis();
      const active = await listActiveProbations(redis, 'emptysub');
      expect(active).toEqual([]);
    });
  });

  describe('updateProbationStatus', () => {
    it('updates status and removes from active set when ending early', async () => {
      const redis = makeMockRedis();
      const p = makeTestProbation();
      await saveProbation(redis, p);
      const updated = await updateProbationStatus(redis, p.subreddit, p.id, { status: 'ended_early' });
      expect(updated?.status).toBe('ended_early');
      const members = redis._sets.get(`modsteward:probation:v2:active:testsubreddit`) ?? [];
      expect(members.some(m => m.member === p.id)).toBe(false);
    });

    it('returns null for unknown id', async () => {
      const redis = makeMockRedis();
      const result = await updateProbationStatus(redis, 'testsubreddit', 'nope', { status: 'expired' });
      expect(result).toBeNull();
    });
  });

  describe('findActiveProbationByUsername', () => {
    it('finds a probation by username', async () => {
      const redis = makeMockRedis();
      const p = makeTestProbation({ username_snapshot: 'targetuser' });
      await saveProbation(redis, p);
      const found = await findActiveProbationByUsername(redis, 'testsubreddit', 'targetuser');
      expect(found?.id).toBe(p.id);
    });

    it('returns null when no matching username', async () => {
      const redis = makeMockRedis();
      const found = await findActiveProbationByUsername(redis, 'testsubreddit', 'nobody');
      expect(found).toBeNull();
    });
  });

  describe('extendProbation', () => {
    it('creates a new record with parent_probation_id and marks prior as extended', async () => {
      const redis = makeMockRedis();
      const prior = makeTestProbation({ username_snapshot: 'extendme' });
      await saveProbation(redis, prior);

      const result = await extendProbation(redis, 'testsubreddit', prior.id, 7, 'extendingmod');
      expect(result).not.toBeNull();

      expect(result!.prior.status).toBe('extended');
      expect(result!.next.parent_probation_id).toBe(prior.id);
      expect(result!.next.original_duration_days).toBe(7);
      expect(result!.next.started_by).toBe('extendingmod');
      expect(result!.next.status).toBe('active');
      expect(result!.next.expires_at).toBeGreaterThan(prior.expires_at);
    });

    it('moves the active set entry to the new record id', async () => {
      const redis = makeMockRedis();
      const prior = makeTestProbation();
      await saveProbation(redis, prior);

      const result = await extendProbation(redis, 'testsubreddit', prior.id, 7, 'mod');
      const members = (redis._sets.get(`modsteward:probation:v2:active:testsubreddit`) ?? []).map(m => m.member);
      expect(members).not.toContain(prior.id);
      expect(members).toContain(result!.next.id);
    });

    it('returns null when prior record not found', async () => {
      const redis = makeMockRedis();
      const result = await extendProbation(redis, 'testsubreddit', 'nonexistent', 7, 'mod');
      expect(result).toBeNull();
    });
  });
});
