// The functions in this file are utilities for the v2 dashboard path. Production v1 code paths go
// through automodRegenerate.ts exclusively. Do not call these from new code without coordinating
// with automodRegenerate.ts — concurrent writers to the AutoMod wiki block produce corrupted state.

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

/**
 * Builds the full AutoMod YAML block for the given list of probation usernames.
 * Exported so automodRegenerate.ts can construct the block without a wiki read.
 * @param usernames - Usernames currently on probation
 * @returns YAML string delimited by the ModSteward sentinel markers
 */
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

/**
 * Splits an AutoMod config string into the text before, the usernames inside,
 * and the text after the ModSteward sentinel block.
 * @param config - Full AutoMod wiki page content
 * @returns BlockParts if the sentinel block exists, null otherwise
 */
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

/**
 * Reassembles a config string from the parts returned by extractBlockParts.
 * Pass null for newBlock to remove the ModSteward block entirely (trims surrounding blank lines).
 * @param before - Content before the ModSteward block
 * @param newBlock - Replacement block content, or null to delete the block
 * @param after - Content after the ModSteward block
 * @returns Reassembled AutoMod config string
 */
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

/**
 * @internal v2 dashboard path only — do not call from production v1 handlers.
 * Adds a username to the ModSteward probation block in the AutoMod wiki config.
 * Fetches the current config, splices in the updated block, and writes back.
 * @param reddit - Wiki client (getWikiPage + updateWikiPage)
 * @param subredditName - Target subreddit
 * @param username - Username to add
 * @returns {success: true} or {success: false, reason: string} on failure
 * @sideeffects one wiki read + one wiki write
 */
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

/**
 * @internal v2 dashboard path only — do not call from production v1 handlers.
 * Removes a username from the ModSteward probation block in the AutoMod wiki config.
 * If the block becomes empty after removal, deletes the entire block.
 * @param reddit - Wiki client (getWikiPage + updateWikiPage)
 * @param subredditName - Target subreddit
 * @param username - Username to remove
 * @returns {success: true} or {success: false, reason: string} on failure
 * @sideeffects one wiki read + one wiki write
 */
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
