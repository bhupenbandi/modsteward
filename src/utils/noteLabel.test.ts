import { determineNoteLabel } from './noteLabel';
import * as appealContext from './appealContext';
import type { RemovalRecord } from '../types/index';

jest.mock('./appealContext');
const mockGetRecentRemovals = appealContext.getRecentRemovals as jest.MockedFunction<typeof appealContext.getRecentRemovals>;

const fakeRedis = { get: jest.fn(), set: jest.fn() };

function makeRecords(n: number): RemovalRecord[] {
  return Array.from({ length: n }, (_, i) => ({
    contentId: `t3_${i}`,
    contentType: 'post' as const,
    title: null,
    body: 'body',
    author: 'user',
    removedBy: 'mod',
    removedAt: Date.now(),
    citedRule: null,
    subredditName: 'sub',
    noteWritten: true,
    permalink: '/r/sub',
    recentModmailCount: 0,
  }));
}

describe('determineNoteLabel', () => {
  beforeEach(() => jest.clearAllMocks());

  it('first removal returns SPAM_WARNING (0 prior removals)', async () => {
    mockGetRecentRemovals.mockResolvedValue(makeRecords(0));
    expect(await determineNoteLabel(fakeRedis, 'user')).toBe('SPAM_WARNING');
  });

  it('second removal returns SPAM_WARNING (1 prior removal)', async () => {
    mockGetRecentRemovals.mockResolvedValue(makeRecords(1));
    expect(await determineNoteLabel(fakeRedis, 'user')).toBe('SPAM_WARNING');
  });

  it('third removal returns ABUSE_WARNING (2 prior removals)', async () => {
    mockGetRecentRemovals.mockResolvedValue(makeRecords(2));
    expect(await determineNoteLabel(fakeRedis, 'user')).toBe('ABUSE_WARNING');
  });

  it('fourth removal returns BOT_BAN (3 prior removals)', async () => {
    mockGetRecentRemovals.mockResolvedValue(makeRecords(3));
    expect(await determineNoteLabel(fakeRedis, 'user')).toBe('BOT_BAN');
  });

  it('tenth removal still returns BOT_BAN (9 prior removals)', async () => {
    mockGetRecentRemovals.mockResolvedValue(makeRecords(9));
    expect(await determineNoteLabel(fakeRedis, 'user')).toBe('BOT_BAN');
  });
});
