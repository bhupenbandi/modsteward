import { formatRemovalNote, truncateAtWordBoundary } from './noteFormatter';
import type { RemovalRecord } from '../types/index';

// New format skeleton for standard fixture (no modmail, Rule 1):
//   "Removed post — Rule 1 · moduser · May 22"  = 40 chars
//   spaceForBody = 250 - 40 - 2 = 208  (". " separator = 2 chars)
const SPACE_FOR_BODY = 208;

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

// ---------------------------------------------------------------------------
// truncateAtWordBoundary helper
// ---------------------------------------------------------------------------

describe('truncateAtWordBoundary', () => {
  it('returns text unchanged when under budget', () => {
    expect(truncateAtWordBoundary('hello world', 20)).toBe('hello world');
  });

  it('returns text unchanged when exactly at budget', () => {
    expect(truncateAtWordBoundary('hello', 5)).toBe('hello');
  });

  it('truncates at last word boundary and appends ellipsis', () => {
    const result = truncateAtWordBoundary('one two three four', 12);
    expect(result).toBe('one two…');
    expect(result.endsWith('…')).toBe(true);
  });

  it('hard-cuts with ellipsis when last word occupies >50% of room', () => {
    // "superlongword" is 13 chars; room = 9; lastSpace = -1 < 4.5 → hard cut
    const result = truncateAtWordBoundary('superlongword', 10);
    expect(result.endsWith('…')).toBe(true);
    expect(result.length).toBeLessThanOrEqual(10);
  });

  it('handles a 100-char word (URL-like) with hard cut', () => {
    const longWord = 'x'.repeat(100);
    const result = truncateAtWordBoundary(longWord, 20);
    expect(result.endsWith('…')).toBe(true);
    expect(result.length).toBeLessThanOrEqual(20);
  });
});

// ---------------------------------------------------------------------------
// formatRemovalNote
// ---------------------------------------------------------------------------

describe('formatRemovalNote', () => {
  // ---- basic structure ----

  it('formats a post with a cited rule and short body correctly', () => {
    const note = formatRemovalNote(makeRecord());
    expect(note).toContain('Removed post — Rule 1');
    expect(note).toContain('moduser'); // mod name in note, without 'u/' prefix
    expect(note).toContain('Short body text.');
    expect(note).not.toContain('[ModSteward]');
    expect(note).not.toContain('**');
    expect(note).not.toContain('reddit.com');
    expect(note).not.toContain('t3_abc123'); // content ID no longer in note
    expect(note.length).toBeLessThanOrEqual(250);
  });

  it('parts are joined by ". " with no newlines', () => {
    const note = formatRemovalNote(makeRecord());
    expect(note).not.toContain('\n');
    expect(note).toMatch(/^Removed post — Rule 1 · moduser · May 22\. /);
  });

  it('date is compact MMM D format, not full date', () => {
    const note = formatRemovalNote(makeRecord());
    expect(note).toContain('May 22');
    expect(note).not.toContain('2026');
    expect(note).not.toContain(String(new Date('2026-05-22').getTime()));
  });

  // ---- citedRule / Task 4 ----

  it('shows "Removed post · MMM D" with no rule separator when citedRule is null', () => {
    const note = formatRemovalNote(makeRecord({ citedRule: null }));
    expect(note).toMatch(/^Removed post · /);
    expect(note).not.toContain('No Rule Cited');
    expect(note.length).toBeLessThanOrEqual(250);
  });

  it('includes rule in first line when citedRule is provided', () => {
    const note = formatRemovalNote(makeRecord({ citedRule: 'Rule 4: Off-topic' }));
    expect(note.split('\n')[0]).toContain('Removed post — Rule 4: Off-topic');
    expect(note.length).toBeLessThanOrEqual(250);
  });

  it('shows "Removed comment" for comment content type', () => {
    const note = formatRemovalNote(makeRecord({ contentType: 'comment', title: null }));
    expect(note.split('\n')[0]).toMatch(/^Removed comment/);
    expect(note).not.toContain('[ModSteward]');
    expect(note).not.toContain('**');
  });

  // ---- modmail line / Task 5 ----

  it('omits modmail part when recentModmailCount is 0', () => {
    const note = formatRemovalNote(makeRecord({ recentModmailCount: 0 }));
    expect(note).not.toContain('modmail');
    expect(note).not.toContain('⚠');
    expect(note.length).toBeLessThanOrEqual(250);
  });

  it('shows singular "thread" for recentModmailCount of 1', () => {
    const note = formatRemovalNote(makeRecord({ recentModmailCount: 1 }));
    expect(note).toContain('⚠ 1 modmail thread (7d)');
    expect(note).not.toContain('threads');
    expect(note.length).toBeLessThanOrEqual(250);
  });

  it('shows plural "threads" for recentModmailCount of 5', () => {
    const note = formatRemovalNote(makeRecord({ recentModmailCount: 5 }));
    expect(note).toContain('⚠ 5 modmail threads (7d)');
    expect(note.length).toBeLessThanOrEqual(250);
  });

  // ---- body truncation / Task 5 ----

  it('includes body in full when shorter than budget', () => {
    const body = 'short body';
    const note = formatRemovalNote(makeRecord({ body }));
    expect(note).toContain('short body');
    expect(note).not.toContain('…');
    expect(note.length).toBeLessThanOrEqual(250);
  });

  it('includes body in full when exactly at budget', () => {
    const body = 'x'.repeat(SPACE_FOR_BODY);
    const note = formatRemovalNote(makeRecord({ body }));
    expect(note).toContain('x'.repeat(SPACE_FOR_BODY));
    expect(note).not.toContain('…');
    expect(note.length).toBeLessThanOrEqual(250);
  });

  it('truncates body over budget at word boundary with single ellipsis char', () => {
    // Build a body with spaces so word-boundary truncation applies
    const body = ('word '.repeat(60)).trim(); // well over 211 chars
    const note = formatRemovalNote(makeRecord({ body }));
    expect(note).toContain('…'); // single U+2026, not three dots
    expect(note).not.toContain('...');
    expect(note.length).toBeLessThanOrEqual(250);
  });

  it('hard-cuts with ellipsis when body is one very long word (URL-like)', () => {
    const body = 'x'.repeat(220); // no spaces
    const note = formatRemovalNote(makeRecord({ body }));
    expect(note).toContain('…');
    expect(note.length).toBeLessThanOrEqual(250);
  });

  it('shows "(no body captured)" for empty body', () => {
    const note = formatRemovalNote(makeRecord({ body: '' }));
    expect(note).toContain('(no body captured)');
    expect(note.length).toBeLessThanOrEqual(250);
  });

  it('shows "(no body captured)" when body is a bare URL (link post)', () => {
    const note = formatRemovalNote(
      makeRecord({ body: 'https://www.reddit.com/r/modsteward_dev/' })
    );
    expect(note).toContain('(no body captured)');
    expect(note.length).toBeLessThanOrEqual(250);
  });
});
