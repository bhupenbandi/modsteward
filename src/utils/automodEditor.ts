const WIKI_PAGE = 'config/automoderator';
const START_MARKER = '### MODSTEWARD PROBATION \u2014 DO NOT EDIT MANUALLY ###';
const END_MARKER = '### END MODSTEWARD PROBATION ###';

export interface AutoModWikiClient {
  getWikiPage(opts: { subredditName: string; page: string }): Promise<{ content: string }>;
  updateWikiPage(opts: {
    subredditName: string;
    page: string;
    content: string;
    reason: string;
  }): Promise<void>;
}

export type AutoModResult = { success: true } | { success: false; reason: string };

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

// Exported for regenerateAutoModBlock which needs to build the full block
// from the v2 store and write it in a single wiki operation.
export function buildBlock(usernames: string[]): string {
  return [
    START_MARKER,
    '---',
    'author:',
    '  name: [' + usernames.join(', ') + ']',
    'action: filter',
    'action_reason: "ModSteward: probation active"',
    '---',
    END_MARKER,
  ].join('\n');
}

interface BlockParts {
  before: string;
  usernames: string[];
  after: string;
}

export function extractBlockParts(config: string): BlockParts | null {
  const startIdx = config.indexOf(START_MARKER);
  if (startIdx === -1) return null;

  const endIdx = config.indexOf(END_MARKER, startIdx);
  if (endIdx === -1) return null;

  const endFullIdx = endIdx + END_MARKER.length;
  const block = config.slice(startIdx, endFullIdx);

  const nameLineMatch = block.match(/^\s+name:\s*\[([^\]]*)\]/m);
  const usernames: string[] = [];
  if (nameLineMatch && nameLineMatch[1] && nameLineMatch[1].trim()) {
    for (const part of nameLineMatch[1].split(',')) {
      const name = part.trim();
      if (name) usernames.push(name);
    }
  }

  return {
    before: config.slice(0, startIdx),
    usernames,
    after: config.slice(endFullIdx),
  };
}

// Splices before + newBlock + after back together. When newBlock is null the
// entire ModSteward block is being removed, so trim surrounding blank lines to
// avoid accumulating extra whitespace.
export function spliceConfig(before: string, newBlock: string | null, after: string): string {
  if (newBlock === null) {
    const trimmedBefore = before.trimEnd();
    const trimmedAfter = after.trimStart();
    if (!trimmedBefore && !trimmedAfter) return '';
    if (!trimmedBefore) return trimmedAfter;
    if (!trimmedAfter) return trimmedBefore + '\n';
    return trimmedBefore + '\n\n' + trimmedAfter;
  }
  return before + newBlock + after;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export async function addUserToProbation(
  reddit: AutoModWikiClient,
  subredditName: string,
  username: string,
): Promise<AutoModResult> {
  let config: string;
  try {
    const page = await reddit.getWikiPage({ subredditName, page: WIKI_PAGE });
    config = page.content;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('404')) {
      config = '';
    } else {
      console.log('ModSteward: AutoMod wiki fetch failed', err);
      return { success: false, reason: 'AutoMod wiki fetch failed' };
    }
  }

  try {
    const parts = extractBlockParts(config);
    let newConfig: string;

    if (parts === null) {
      const newBlock = buildBlock([username]);
      const separator = config.length === 0 ? '' : (config.endsWith('\n') ? '\n' : '\n\n');
      newConfig = config + separator + newBlock + '\n';
    } else {
      const updatedUsernames = parts.usernames.includes(username)
        ? parts.usernames
        : [...parts.usernames, username];
      newConfig = spliceConfig(parts.before, buildBlock(updatedUsernames), parts.after);
    }

    await reddit.updateWikiPage({
      subredditName,
      page: WIKI_PAGE,
      content: newConfig,
      reason: 'ModSteward: added ' + username + ' to probation',
    });
    console.log('ModSteward: AutoMod wiki updated — added ' + username + ' to probation on r/' + subredditName);
    return { success: true };
  } catch (err) {
    console.log('ModSteward: AutoMod wiki write failed', err);
    return { success: false, reason: 'AutoMod wiki write failed' };
  }
}

export async function removeUserFromProbation(
  reddit: AutoModWikiClient,
  subredditName: string,
  username: string,
): Promise<AutoModResult> {
  let config: string;
  try {
    const page = await reddit.getWikiPage({ subredditName, page: WIKI_PAGE });
    config = page.content;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('404')) {
      return { success: false, reason: 'AutoMod wiki page does not exist — nothing to remove' };
    }
    console.log('ModSteward: AutoMod wiki fetch failed', err);
    return { success: false, reason: 'AutoMod wiki fetch failed' };
  }

  try {
    const parts = extractBlockParts(config);
    if (parts === null) {
      return { success: false, reason: 'AutoMod block not found in config' };
    }

    const updatedUsernames = parts.usernames.filter(u => u !== username);
    const newConfig = updatedUsernames.length === 0
      ? spliceConfig(parts.before, null, parts.after)
      : spliceConfig(parts.before, buildBlock(updatedUsernames), parts.after);

    await reddit.updateWikiPage({
      subredditName,
      page: WIKI_PAGE,
      content: newConfig,
      reason: 'ModSteward: removed ' + username + ' from probation \u2014 period ended',
    });
    console.log('ModSteward: AutoMod wiki updated — removed ' + username + ' from probation on r/' + subredditName);
    return { success: true };
  } catch (err) {
    console.log('ModSteward: AutoMod wiki write failed', err);
    return { success: false, reason: 'AutoMod wiki write failed' };
  }
}
