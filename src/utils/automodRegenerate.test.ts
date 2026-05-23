import { execSync } from 'node:child_process';
import { regenerateAutoModBlock } from './automodRegenerate.ts';
import { buildBlock } from './automodEditor.ts';
import type { AutoModWikiClient } from './automodEditor.ts';
import { saveProbation, newProbationId } from '../storage/probationStore.ts';
import type { Probation } from '../types/index.ts';

// ---------------------------------------------------------------------------
// Mock infrastructure
// ---------------------------------------------------------------------------

type SortedEntry = { score: number; member: string };

function makeMockRedis() {
  const _store: Map<string, string> = new Map();
  const _sets: Map<string, SortedEntry[]> = new Map();
  return {
    _store, _sets,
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
      _sets.set(k, (_sets.get(k) ?? []).filter(e => !members.includes(e.member)));
    },
    zRange: async (k: string) => (_sets.get(k) ?? []).map(e => e.member),
  };
}

function makeWikiClient(initialContent: string): {
  client: AutoModWikiClient;
  getContent: () => string;
  updateCallCount: () => number;
} {
  let content = initialContent;
  let updateCalls = 0;
  return {
    client: {
      getWikiPage: async () => ({ content }),
      updateWikiPage: async (opts) => { content = opts.content; updateCalls++; },
    },
    getContent: () => content,
    updateCallCount: () => updateCalls,
  };
}

function makeProbation(username: string, expiresAt: number): Probation {
  return {
    id: newProbationId(),
    subreddit: 'testsub',
    user_id: 't2_' + username,
    username_snapshot: username,
    started_at: 1_000_000,
    expires_at: expiresAt,
    original_duration_days: 14,
    reason: null,
    started_by: 'testmod',
    status: 'active',
    linked_content_url: null,
    parent_probation_id: null,
    devvit_job_id: null,
  };
}

const ALICE_EXPIRES = 1_748_100_000_000; // lower score → listed first
const BOB_EXPIRES   = 1_748_200_000_000;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

// v1.1: dashboard feature deferred from initial release.
// Re-enable when dashboard ships.
describe.skip('regenerateAutoModBlock', () => {
  it('no-op when store is empty and wiki has no block', async () => {
    const redis = makeMockRedis();
    const { client, updateCallCount } = makeWikiClient('---\ntype: comment\naction: filter\n---\n');

    await regenerateAutoModBlock(redis, client, 'testsub');

    expect(updateCallCount()).toBe(0);
  });

  it('removes sentinel block when store is empty and wiki has a stale block', async () => {
    const redis = makeMockRedis();
    const staleBlock = '---\ntype: comment\naction: filter\n---\n\n' + buildBlock(['olduser']) + '\n';
    const { client, getContent } = makeWikiClient(staleBlock);

    await regenerateAutoModBlock(redis, client, 'testsub');

    const result = getContent();
    expect(result).not.toContain('MODSTEWARD PROBATION');
    expect(result).not.toContain('olduser');
    expect(result).toContain('type: comment');
  });

  it('appends block to empty wiki — byte-identical to buildBlock output', async () => {
    const redis = makeMockRedis();
    await saveProbation(redis, makeProbation('alice', ALICE_EXPIRES));
    const { client, getContent } = makeWikiClient('');

    await regenerateAutoModBlock(redis, client, 'testsub');

    // Byte-identical fixture: no leading content, block + trailing newline
    expect(getContent()).toBe(buildBlock(['alice']) + '\n');
  });

  it('appends block after existing rules — ordering by expires_at score', async () => {
    const redis = makeMockRedis();
    // alice has lower score (earlier expiry) → sorted first in the set
    await saveProbation(redis, makeProbation('alice', ALICE_EXPIRES));
    await saveProbation(redis, makeProbation('bob', BOB_EXPIRES));
    const existing = '---\ntype: comment\naction: filter\n---\n';
    const { client, getContent } = makeWikiClient(existing);

    await regenerateAutoModBlock(redis, client, 'testsub');

    const result = getContent();
    // Byte-identical: existing rules + separator + block + newline
    const expectedBlock = buildBlock(['alice', 'bob']);
    expect(result).toContain(expectedBlock);
    expect(result.indexOf('type: comment')).toBeLessThan(result.indexOf('MODSTEWARD PROBATION'));
  });

  it('replaces stale block in-place — byte-identical splice', async () => {
    const redis = makeMockRedis();
    await saveProbation(redis, makeProbation('alice', ALICE_EXPIRES));
    await saveProbation(redis, makeProbation('bob', BOB_EXPIRES));
    const prefix = '---\ntype: comment\naction: filter\n---\n\n';
    const suffix = '\n\n---\ntype: link\naction: filter\n---\n';
    const staleBlock = buildBlock(['carol']);
    const { client, getContent } = makeWikiClient(prefix + staleBlock + suffix);

    await regenerateAutoModBlock(redis, client, 'testsub');

    const result = getContent();
    expect(result).toContain(buildBlock(['alice', 'bob']));
    expect(result).not.toContain('carol');
    expect(result).toContain('type: comment');
    expect(result).toContain('type: link');
  });

  it('calls updateWikiPage exactly once regardless of active probation count', async () => {
    const redis = makeMockRedis();
    await saveProbation(redis, makeProbation('alice', ALICE_EXPIRES));
    await saveProbation(redis, makeProbation('bob', BOB_EXPIRES));
    const { client, updateCallCount } = makeWikiClient('');

    await regenerateAutoModBlock(redis, client, 'testsub');

    expect(updateCallCount()).toBe(1);
  });

  it('throws when wiki fetch fails', async () => {
    const redis = makeMockRedis();
    await saveProbation(redis, makeProbation('alice', ALICE_EXPIRES));
    const client: AutoModWikiClient = {
      getWikiPage: async () => { throw new Error('wiki fetch 503'); },
      updateWikiPage: async () => {},
    };

    await expect(regenerateAutoModBlock(redis, client, 'testsub'))
      .rejects.toThrow('wiki fetch 503');
  });

  it('throws when wiki write fails', async () => {
    const redis = makeMockRedis();
    await saveProbation(redis, makeProbation('alice', ALICE_EXPIRES));
    const client: AutoModWikiClient = {
      getWikiPage: async () => ({ content: '' }),
      updateWikiPage: async () => { throw new Error('wiki write forbidden'); },
    };

    await expect(regenerateAutoModBlock(redis, client, 'testsub'))
      .rejects.toThrow('wiki write forbidden');
  });

  it('is the only v2 path that calls updateWikiPage for the automoderator config', () => {
    // After Phase 4 removes the legacy per-user write calls from probationBot.ts,
    // this list will shrink to ['src/utils/automodRegenerate.ts'] only.
    // At that point, update the expect below to remove automodEditor.ts.
    const raw = execSync(
      "grep -rl 'updateWikiPage' src/ --include='*.ts'",
      { cwd: process.cwd(), encoding: 'utf8' },
    ).trim();
    const files = raw.split('\n')
      .map(f => f.replace(/^.*\/src\//, 'src/'))
      .filter(f => !f.endsWith('.test.ts') && !f.endsWith('.d.ts'));

    // automodRegenerate.ts must be in the list
    expect(files).toContain('src/utils/automodRegenerate.ts');

    // No unexpected callers — only these files may contain `updateWikiPage`:
    //   automodEditor.ts       — legacy per-user write (removed in Phase 4)
    //   automodRegenerate.ts   — v2 batch write (this file)
    //   server.ts              — makeWikiClient factory: wraps the Devvit runtime,
    //                            does not write the sentinel block itself
    const permitted = new Set([
      'src/utils/automodEditor.ts',
      'src/utils/automodRegenerate.ts',
      'src/server/server.ts',        // makeWikiClient factory — wraps Devvit runtime
      'src/handlers/probationBot.ts', // makeAutoModClient factory — removed in Phase 4
    ]);
    for (const f of files) {
      expect(permitted).toContain(f);
    }
  });
});
