import { formatRemovalNote } from './noteFormatter';
import type { RemovalRecord } from '../types/index';

// Skeleton for standard fixture (no body):
//   "[ModSteward] Removed post — Rule 1\n"       35 + 1 = 36
//   "u/moduser · May 22, 2026 · t3_abc123\n"     37 + 1 = 38
//   "No recent modmail activity"                  26
//   Total = 100  →  spaceForBody = 250 - 100 - 1 = 149
const SPACE_FOR_BODY = 149;

function makeRecord(overrides: Partial<RemovalRecord> = {}): RemovalRecord {
  return {
    contentId: 't3_abc123',
    contentType: 'post',
    title: 'Test Post',
    body: 'Short body text.',
    author: 'testuser',
    removedBy: 'moduser',
    removedAt: new Date('2026-05-22').getTime(),
    citedRule: 'Rule 1',
    subredditName: 'testsub',
    noteWritten: false,
    permalink: 'https://reddit.com/r/testsub/comments/abc123',
    recentModmailCount: 0,
    ...overrides,
  };
}

describe('formatRemovalNote', () => {
  // Test 1 — header, byline, body all present; no markdown; under limit
  it('formats a post with a cited rule and short body correctly', () => {
    const note = formatRemovalNote(makeRecord());
    expect(note).toContain('[ModSteward] Removed post — Rule 1');
    expect(note).toContain('u/moduser');
    expect(note).toContain('t3_abc123');  // content ID in byline
    expect(note).toContain('Short body text.');
    expect(note).not.toContain('**');
    expect(note).not.toContain('reddit.com'); // permalink removed
    expect(note.length).toBeLessThanOrEqual(250);
  });

  // Test 2 — 'No Rule Cited' title case fallback
  it('shows "No Rule Cited" when citedRule is null', () => {
    const note = formatRemovalNote(makeRecord({ citedRule: null }));
    expect(note).toContain('No Rule Cited');
    expect(note).not.toContain('**');
  });

  // Test 3 — comment type in header
  it('shows "comment" in heading for comments', () => {
    const note = formatRemovalNote(
      makeRecord({ contentType: 'comment', title: null })
    );
    expect(note).toContain('[ModSteward] Removed comment —');
    expect(note).not.toContain('**');
  });

  // Test 4 — body that fits available space is included in full
  it('includes body in full when it fits within available space', () => {
    const body = 'x'.repeat(SPACE_FOR_BODY);
    const note = formatRemovalNote(makeRecord({ body }));
    expect(note).toContain('x'.repeat(SPACE_FOR_BODY));
    expect(note).not.toContain('...');
    expect(note.length).toBeLessThanOrEqual(250);
  });

  // Test 5 — body exceeding available space is truncated with '...'
  it('truncates body that exceeds available space and stays within 250 chars', () => {
    const body = 'x'.repeat(220); // exceeds SPACE_FOR_BODY (149)
    const note = formatRemovalNote(makeRecord({ body }));
    expect(note).toContain('...');
    expect(note).not.toContain('x'.repeat(220));
    expect(note.length).toBeLessThanOrEqual(250);
  });

  // Test 6 — empty body shows no-body message
  it('shows the no-body message for an empty body', () => {
    const note = formatRemovalNote(makeRecord({ body: '' }));
    expect(note).toContain(
      'No body captured — link post or content deleted before capture.'
    );
    expect(note.length).toBeLessThanOrEqual(250);
  });

  // Test 7 — link-post body (bare URL) shows no-body message
  it('shows the no-body message when body is a bare URL (link post)', () => {
    const note = formatRemovalNote(
      makeRecord({ body: 'https://www.reddit.com/r/modsteward_dev/' })
    );
    expect(note).toContain(
      'No body captured — link post or content deleted before capture.'
    );
    expect(note.length).toBeLessThanOrEqual(250);
  });

  // Test 8 — date is human-readable, not a raw timestamp
  it('formats the date as a human-readable string, not a timestamp', () => {
    const note = formatRemovalNote(makeRecord());
    expect(note).toMatch(/May \d{1,2}, 2026/);
    expect(note).not.toContain(String(new Date('2026-05-22').getTime()));
  });

  // Test 9 — zero modmail count shows explicit message
  it('shows "No recent modmail activity" when recentModmailCount is 0', () => {
    const note = formatRemovalNote(makeRecord({ recentModmailCount: 0 }));
    expect(note).toContain('No recent modmail activity');
  });

  // Test 10 — singular modmail count
  it('shows singular "thread" for recentModmailCount of 1', () => {
    const note = formatRemovalNote(makeRecord({ recentModmailCount: 1 }));
    expect(note).toContain('⚠ 1 modmail thread in the last 7 days');
    expect(note).not.toContain('threads');
    expect(note.length).toBeLessThanOrEqual(250);
  });

  // Test 11 — plural modmail count
  it('shows plural "threads" for recentModmailCount of 5', () => {
    const note = formatRemovalNote(makeRecord({ recentModmailCount: 5 }));
    expect(note).toContain('⚠ 5 modmail threads in the last 7 days');
    expect(note.length).toBeLessThanOrEqual(250);
  });

  // Test 12 — [ModSteward] prefix on first line, no markdown, for both types
  it('first line starts with [ModSteward] for both post and comment', () => {
    const postNote    = formatRemovalNote(makeRecord({ contentType: 'post' }));
    const commentNote = formatRemovalNote(makeRecord({ contentType: 'comment' }));
    expect(postNote.split('\n')[0]).toContain('[ModSteward]');
    expect(commentNote.split('\n')[0]).toContain('[ModSteward]');
    expect(postNote).not.toContain('**');
    expect(commentNote).not.toContain('**');
  });
});
