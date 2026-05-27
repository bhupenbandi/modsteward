import { getRecentRemovals, formatAppealContext } from './appealContext';
import type { RemovalRecord } from '../types/index';

function makeRecord(overrides: Partial<RemovalRecord> = {}): RemovalRecord {
  return {
    contentId: 't3_abc',
    contentType: 'post',
    title: 'Test post',
    body: 'Some body text',
    author: 'testuser',
    removedBy: 'moduser',
    removedAt: Date.now(),
    citedRule: 'Rule 1',
    subredditName: 'testsub',
    noteWritten: true,
    permalink: '/r/testsub/comments/abc',
    recentModmailCount: 0,
    ...overrides,
  };
}

function makeRedis(records: RemovalRecord[]) {
  const store = new Map<string, string>();
  const sortedSets = new Map<string, { score: number; member: string }[]>();

  for (const r of records) {
    store.set(`modsteward:removal:${r.contentId}`, JSON.stringify(r));
    const key = `modsteward:user:removals:v2:${r.author}`;
    const entries = sortedSets.get(key) ?? [];
    entries.push({ score: r.removedAt, member: r.contentId });
    sortedSets.set(key, entries);
  }

  return {
    get: jest.fn((key: string) => Promise.resolve(store.get(key))),
    set: jest.fn().mockResolvedValue(undefined),
    zAdd: jest.fn().mockResolvedValue(undefined),
    zRange: jest.fn((key: string) => {
      const entries = sortedSets.get(key) ?? [];
      return Promise.resolve(
        entries.slice().sort((a, b) => a.score - b.score).map(e => e.member)
      );
    }),
  };
}

describe('getRecentRemovals', () => {
  const NOW = 1_700_000_000_000;

  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('returns empty array for unknown user', async () => {
    const redis = makeRedis([makeRecord({ author: 'otheruser' })]);
    const result = await getRecentRemovals(redis, 'nobody');
    expect(result).toEqual([]);
  });

  it('returns only removals within the time window', async () => {
    const fiveDaysAgo = NOW - 5 * 24 * 60 * 60 * 1000;
    const tenDaysAgo = NOW - 10 * 24 * 60 * 60 * 1000;
    const redis = makeRedis([
      makeRecord({ contentId: 't3_recent', author: 'testuser', removedAt: fiveDaysAgo }),
      makeRecord({ contentId: 't3_old', author: 'testuser', removedAt: tenDaysAgo }),
    ]);
    const result = await getRecentRemovals(redis, 'testuser', 7);
    expect(result).toHaveLength(1);
    expect(result[0].contentId).toBe('t3_recent');
  });

  it('returns records sorted by date descending', async () => {
    const t1 = NOW - 1 * 24 * 60 * 60 * 1000;
    const t2 = NOW - 2 * 24 * 60 * 60 * 1000;
    const t3 = NOW - 3 * 24 * 60 * 60 * 1000;
    const redis = makeRedis([
      makeRecord({ contentId: 't3_c', author: 'testuser', removedAt: t3 }),
      makeRecord({ contentId: 't3_a', author: 'testuser', removedAt: t1 }),
      makeRecord({ contentId: 't3_b', author: 'testuser', removedAt: t2 }),
    ]);
    const result = await getRecentRemovals(redis, 'testuser');
    expect(result.map(r => r.contentId)).toEqual(['t3_a', 't3_b', 't3_c']);
  });
});

describe('formatAppealContext', () => {
  it('produces correct note with [ModSteward] prefix', () => {
    const record = makeRecord({ removedAt: new Date('2024-01-15').getTime() });
    const note = formatAppealContext(record);
    expect(note).toContain('[ModSteward] Appeal Context — Recent Removal');
    expect(note).toContain('u/moduser');
    expect(note).toContain('Some body text');
    expect(note).toContain(record.permalink);
  });

  it('capitalizes content type (Post not post)', () => {
    const postNote = formatAppealContext(makeRecord({ contentType: 'post' }));
    const commentNote = formatAppealContext(makeRecord({ contentType: 'comment' }));
    expect(postNote).toContain('Post removed:');
    expect(commentNote).toContain('Comment removed:');
  });
});
