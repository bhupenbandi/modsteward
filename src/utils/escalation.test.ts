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
  it('limits the Recent removals list to 5 entries', () => {
    const records = Array.from({ length: 7 }, (_, i) =>
      makeRecord({ contentId: `t3_${i}`, removedAt: Date.now() - i * 1000 })
    );
    const output = formatEscalationAlert('testuser', 7, records);
    const recentSection = output.split('**Recent removals**')[1]?.split('**Content samples')[0] ?? '';
    const recentLines = recentSection.split('\n').filter(l => l.startsWith('- '));
    expect(recentLines).toHaveLength(5);
  });

  it('limits the Content samples section to 3 entries', () => {
    const records = Array.from({ length: 7 }, (_, i) =>
      makeRecord({ contentId: `t3_${i}`, removedAt: Date.now() - i * 1000, title: `Title ${i}` })
    );
    const output = formatEscalationAlert('testuser', 7, records);
    const samplesSection = output.split('**Content samples (3 most recent)**')[1] ?? '';
    const sampleHeaders = samplesSection.split('\n').filter(l => l.startsWith('> **'));
    expect(sampleHeaders).toHaveLength(3);
  });

  it('shows correct username in heading', () => {
    const output = formatEscalationAlert('badactor', 3, [makeRecord()]);
    expect(output).toContain('**[ModSteward] Repeat Offender Alert — u/badactor**');
    expect(output).toContain('u/badactor has crossed the removal threshold.');
  });

  it('includes time-window pattern breakdown', () => {
    const now = Date.now();
    const records = [
      makeRecord({ contentId: 't3_a', removedAt: now - 1000 }),
      makeRecord({ contentId: 't3_b', removedAt: now - 2 * 60 * 60 * 1000 }),
      makeRecord({ contentId: 't3_c', removedAt: now - 5 * 24 * 60 * 60 * 1000 }),
    ];
    const output = formatEscalationAlert('testuser', 3, records);
    expect(output).toContain('Last 24 hours: **2**');
    expect(output).toContain('Last 7 days: **3**');
    expect(output).toContain('Last 30 days: **3**');
  });

  it('breaks down posts vs comments', () => {
    const records = [
      makeRecord({ contentId: 't3_a', contentType: 'post' }),
      makeRecord({ contentId: 't1_b', contentType: 'comment' }),
      makeRecord({ contentId: 't1_c', contentType: 'comment' }),
    ];
    const output = formatEscalationAlert('testuser', 3, records);
    expect(output).toContain('1 post, 2 comments');
  });

  it('lists distinct moderators involved', () => {
    const records = [
      makeRecord({ contentId: 't3_a', removedBy: 'alice' }),
      makeRecord({ contentId: 't3_b', removedBy: 'bob' }),
      makeRecord({ contentId: 't3_c', removedBy: 'alice' }),
    ];
    const output = formatEscalationAlert('testuser', 3, records);
    expect(output).toContain('Moderators involved: u/alice, u/bob');
  });

  it('shows modmail signal when user has recent modmail activity', () => {
    const records = [
      makeRecord({ contentId: 't3_a', recentModmailCount: 4 }),
      makeRecord({ contentId: 't3_b' }),
      makeRecord({ contentId: 't3_c' }),
    ];
    const output = formatEscalationAlert('testuser', 3, records);
    expect(output).toContain('Recent modmail activity from this user: **4** conversations');
  });

  it('includes neutral closing statement when 3+ removals in last 24h', () => {
    const now = Date.now();
    const records = [
      makeRecord({ contentId: 't3_a', removedAt: now - 1000 }),
      makeRecord({ contentId: 't3_b', removedAt: now - 2000 }),
      makeRecord({ contentId: 't3_c', removedAt: now - 3000 }),
    ];
    const output = formatEscalationAlert('testuser', 3, records);
    expect(output).toContain("Recommended next steps are at the team's discretion");
    expect(output).not.toContain('temporary ban');
    expect(output).not.toContain('Suggested:');
  });

  it('includes neutral closing statement when 5+ removals across the 30-day window', () => {
    const now = Date.now();
    const records = Array.from({ length: 5 }, (_, i) =>
      makeRecord({ contentId: `t3_${i}`, removedAt: now - (i + 2) * 24 * 60 * 60 * 1000 })
    );
    const output = formatEscalationAlert('testuser', 5, records);
    expect(output).toContain("Recommended next steps are at the team's discretion");
    expect(output).not.toContain('7-day probation');
    expect(output).not.toContain('Suggested:');
  });

  it('uses the same neutral closing statement regardless of removal pattern', () => {
    const now = Date.now();
    const burstPattern = formatEscalationAlert('a', 3, [
      makeRecord({ contentId: 't3_a', removedAt: now - 1000 }),
      makeRecord({ contentId: 't3_b', removedAt: now - 2000 }),
      makeRecord({ contentId: 't3_c', removedAt: now - 3000 }),
    ]);
    const sustainedPattern = formatEscalationAlert('b', 5, Array.from({ length: 5 }, (_, i) =>
      makeRecord({ contentId: `t3_${i}`, removedAt: now - (i + 2) * 24 * 60 * 60 * 1000 })
    ));
    const expected = "This pattern crossed the team's escalation threshold. Recommended next steps are at the team's discretion — common responses include probation, manual review, or direct outreach to the user.";
    expect(burstPattern).toContain(expected);
    expect(sustainedPattern).toContain(expected);
  });
});
