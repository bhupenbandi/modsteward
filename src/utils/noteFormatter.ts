import type { RemovalRecord } from '../types/index.ts';

const LIMIT = 250;

/**
 * Truncates text at the last word boundary before maxLen chars.
 * Falls back to a hard cut if the last word occupies more than half the budget.
 * Appends a single ellipsis character (U+2026) when truncated.
 */
export function truncateAtWordBoundary(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const room = maxLen - 1; // reserve 1 char for ellipsis
  const slice = text.slice(0, room);
  const lastSpace = slice.lastIndexOf(' ');
  if (lastSpace < room * 0.5) {
    // word is so long that backing up to whitespace loses too much; hard cut
    return slice + '…';
  }
  return slice.slice(0, lastSpace) + '…';
}

/**
 * Formats a removal record into a plain-text mod note within Reddit's
 * 250-character hard limit.
 *
 * Reddit's UI renders the first \n as a space, so the action and byline are
 * combined on one line to avoid "Removed post modname · May 24" running together.
 *
 * Layout:
 *   Line 1  Removed post · modname · MMM D   action + byline on one line
 *   Line 2  ⚠ N modmail thread(s) (7d)       ONLY when recentModmailCount > 0
 *   Line N  body snippet or "(no body captured)"
 */
export function formatRemovalNote(record: RemovalRecord): string {
  const typeLabel = record.contentType === 'post' ? 'post' : 'comment';

  // Line 1: action + byline combined (citedRule is always null until Devvit exposes it)
  const rule = record.citedRule?.trim();
  const date = new Date(record.removedAt).toLocaleString('en-US', { month: 'short', day: 'numeric' });
  const action = rule ? `Removed ${typeLabel} — ${rule}` : `Removed ${typeLabel}`;
  const line1 = `${action} · u/${record.removedBy} · ${date}`;

  // Modmail signal (conditional)
  const modmailPart = record.recentModmailCount > 0
    ? `⚠ ${record.recentModmailCount} modmail thread${record.recentModmailCount === 1 ? '' : 's'} (7d)`
    : null;

  // Assemble skeleton (parts joined by ". ")
  const skeleton = [line1, modmailPart].filter(Boolean).join('. ');
  const spaceForBody = LIMIT - skeleton.length - 2; // -2 for ". " separator

  // Body
  const isUrl = /^https?:\/\/\S+$/.test(record.body.trim());
  const rawBody = (!record.body || isUrl) ? '(no body captured)' : record.body;

  if (spaceForBody > 0) {
    const snippet = truncateAtWordBoundary(rawBody, spaceForBody);
    return `${skeleton}. ${snippet}`;
  }

  return skeleton.slice(0, LIMIT);
}
