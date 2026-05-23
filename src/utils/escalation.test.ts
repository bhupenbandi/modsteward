import { checkEscalation, formatEscalationAlert } from './escalation';
import * as appealContext from './appealContext';
import type { RemovalRecord } from '../types/index';

jest.mock('./appealContext');
const mockGetRecentRemovals = appealContext.getRecentRemovals as jest.MockedFunction<typeof appealContext.getRecentRemovals>;

function makeRecord(overrides: Partial<RemovalRecord> = {}): RemovalRecord {
  return {
    contentId: 't3_abc',
    contentType: 'post',
    title: 'Test',
    body: 'body',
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

interface MockRedis {
  store: Map<string, string>;
  ttls: Map<string, Date>;
  get: (key: string) => Promise<string | undefined>;
  set: (key: string, value: string, opts?: { expiration?: Date }) => Promise<void>;
}

function makeRedis(recordsForUser: RemovalRecord[] = []): MockRedis {
  const store = new Map<string, string>();
  const ttls = new Map<string, Date>();

  // Pre-populate with removal records and user index if provided
  for (const r of recordsForUser) {
    store.set(`modsteward:removal:${r.contentId}`, JSON.stringify(r));
    const userIndexKey = `modsteward:user:removals:${r.author}`;
    const existing = store.get(userIndexKey);
    const ids = existing ? (JSON.parse(existing) as string[]) : [];
    store.set(userIndexKey, JSON.stringify([...ids, r.contentId]));
  }

  return {
    store,
    ttls,
    get: jest.fn((key: string) => Promise.resolve(store.get(key))),
    set: jest.fn((key: string, value: string, opts?: { expiration?: Date }) => {
      store.set(key, value);
      if (opts?.expiration) ttls.set(key, opts.expiration);
      return Promise.resolve();
    }),
  };
}

describe('checkEscalation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns shouldAlert: false when count below threshold', async () => {
    const records = [makeRecord(), makeRecord({ contentId: 't3_b' })];
    mockGetRecentRemovals.mockResolvedValue(records);
    const redis = makeRedis(records);
    const result = await checkEscalation(redis, 'testuser', 3);
    expect(result.shouldAlert).toBe(false);
    expect(result.count).toBe(2);
  });

  it('returns shouldAlert: true when count meets threshold and no recent alert', async () => {
    const records = [makeRecord(), makeRecord({ contentId: 't3_b' }), makeRecord({ contentId: 't3_c' })];
    mockGetRecentRemovals.mockResolvedValue(records);
    const redis = makeRedis(records);
    const result = await checkEscalation(redis, 'testuser', 3);
    expect(result.shouldAlert).toBe(true);
    expect(result.count).toBe(3);
  });

  it('returns shouldAlert: false when alert was sent recently', async () => {
    const records = [makeRecord(), makeRecord({ contentId: 't3_b' }), makeRecord({ contentId: 't3_c' })];
    mockGetRecentRemovals.mockResolvedValue(records);
    const redis = makeRedis(records);
    redis.store.set('modsteward:escalation:alerted:testuser', '1');
    const result = await checkEscalation(redis, 'testuser', 3);
    expect(result.shouldAlert).toBe(false);
  });

  it('sets the alerted key with correct TTL', async () => {
    const records = [makeRecord(), makeRecord({ contentId: 't3_b' }), makeRecord({ contentId: 't3_c' })];
    mockGetRecentRemovals.mockResolvedValue(records);
    const redis = makeRedis(records);
    const before = Date.now();
    await checkEscalation(redis, 'testuser', 3);
    const after = Date.now();
    const ttl = redis.ttls.get('modsteward:escalation:alerted:testuser');
    expect(ttl).toBeDefined();
    const ttlMs = ttl!.getTime();
    expect(ttlMs).toBeGreaterThanOrEqual(before + 172800 * 1000);
    expect(ttlMs).toBeLessThanOrEqual(after + 172800 * 1000);
  });
});

describe('formatEscalationAlert', () => {
  it('limits list to 5 most recent', () => {
    const records = Array.from({ length: 7 }, (_, i) =>
      makeRecord({ contentId: `t3_${i}`, removedAt: Date.now() - i * 1000 })
    );
    const output = formatEscalationAlert('testuser', 7, records);
    const lines = output.split('\n').filter(l => l.startsWith('- '));
    expect(lines).toHaveLength(5);
  });

  it('shows correct username in heading', () => {
    const output = formatEscalationAlert('badactor', 3, [makeRecord()]);
    expect(output).toContain('u/badactor has been removed 3 times');
  });
});
