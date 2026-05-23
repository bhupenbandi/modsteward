import type { RemovalRecord } from '../types/index.ts';

const LIMIT = 250;
const NO_BODY_MSG = 'No body captured — link post or content deleted before capture.';

/**
 * Formats a removal record into a plain-text mod note within Reddit's
 * 250-character hard limit.
 *
 * Layout (priority order, high → low):
 *   Line 1  [ModSteward] Removed {type} — {rule}       always present
 *   Line 2  u/{mod} · {date} · {contentId}              always present
 *   Line 3  {modmail signal}                            always present
 *   Line 4  {body snippet}                              fills remaining space
 *
 * The permalink is intentionally omitted — the note appears on the user's
 * profile card directly beside the mod action, and the content ID on line 2
 * provides a compact reference for later lookup.
 */
export function formatRemovalNote(record: RemovalRecord): string {
  const typeLabel = record.contentType === 'post' ? 'post' : 'comment';
  const rule = record.citedRule?.trim() || 'No Rule Cited';
  const date = new Date(record.removedAt).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  const modmailLine = record.recentModmailCount > 0
    ? `⚠ ${record.recentModmailCount} modmail thread${record.recentModmailCount === 1 ? '' : 's'} in the last 7 days`
    : 'No recent modmail activity';

  const isUrl = /^https?:\/\/\S+$/.test(record.body.trim());
  const rawBody = (!record.body || isUrl) ? NO_BODY_MSG : record.body;

  const header  = `[ModSteward] Removed ${typeLabel} — ${rule}`;
  const byline  = `u/${record.removedBy} · ${date} · ${record.contentId}`;

  // Skeleton = mandatory lines joined (no body yet).
  // spaceForBody = what remains of 250 after skeleton + 1 separator newline.
  const skeleton     = `${header}\n${byline}\n${modmailLine}`;
  const spaceForBody = LIMIT - skeleton.length - 1;

  if (spaceForBody > 10) {
    const snippet = rawBody.length > spaceForBody
      ? rawBody.slice(0, spaceForBody - 3) + '...'
      : rawBody;
    return `${skeleton}\n${snippet}`.slice(0, LIMIT);
  }

  return skeleton.slice(0, LIMIT);
}
