import {
  saveRemovalRecord,
  getRemovalRecord,
  setIdempotencyKey,
  hasIdempotencyKey,
} from './removalRecord';
import type { RemovalRecord } from '../types/index';

function makeRecord(overrides: Partial<RemovalRecord> = {}): RemovalRecord {
  return {
    contentId: 't3_abc123',
    contentType: 'post',
    title: 'Test Post',
    body: 'Hello world',
    author: 'testuser',
    removedBy: 'moduser',
    removedAt: 1748000000000,
    citedRule: 'Rule 1',
    subredditName: 'testsub',
    noteWritten: false,
    permalink: 'https://reddit.com/r/testsub/comments/abc123',
    recentModmailCount: 0,
    ...overrides,
  };
}

function makeMockRedis() {
  const store = new Map<string, string>();
  return {
    get: jest.fn(async (key: string) => store.get(key) ?? undefined),
    set: jest.fn(
      async (key: string, value: string, _opts?: unknown) => {
        store.set(key, value);
      }
    ),
    _store: store,
    _setRaw: (key: string, value: string) => store.set(key, value),
  };
}

describe('saveRemovalRecord', () => {
  it('stores JSON at the correct key', async () => {
    const redis = makeMockRedis();
    const record = makeRecord();
    await saveRemovalRecord(redis as never, record);

    expect(redis.set).toHaveBeenCalledWith(
      'modsteward:removal:t3_abc123',
      JSON.stringify(record),
      expect.objectContaining({ expiration: expect.any(Date) })
    );
  });
});

describe('getRemovalRecord', () => {
  it('returns null for a missing key', async () => {
    const redis = makeMockRedis();
    const result = await getRemovalRecord(redis as never, 't3_missing');
    expect(result).toBeNull();
  });

  it('returns the correct record after a save', async () => {
    const redis = makeMockRedis();
    const record = makeRecord();
    await saveRemovalRecord(redis as never, record);
    const result = await getRemovalRecord(redis as never, 't3_abc123');
    expect(result).toEqual(record);
  });

  it('returns null when given malformed JSON', async () => {
    const redis = makeMockRedis();
    redis._setRaw('modsteward:removal:t3_bad', 'not-valid-json{{{');
    const result = await getRemovalRecord(redis as never, 't3_bad');
    expect(result).toBeNull();
  });
});

describe('hasIdempotencyKey', () => {
  it('returns false before setIdempotencyKey is called', async () => {
    const redis = makeMockRedis();
    const result = await hasIdempotencyKey(redis as never, 't3_abc123');
    expect(result).toBe(false);
  });

  it('returns true after setIdempotencyKey is called', async () => {
    const redis = makeMockRedis();
    await setIdempotencyKey(redis as never, 't3_abc123');
    const result = await hasIdempotencyKey(redis as never, 't3_abc123');
    expect(result).toBe(true);
  });
});
