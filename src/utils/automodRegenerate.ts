// automodRegenerate.ts — the ONLY writer to the AutoMod sentinel block.
//
// Race condition: two concurrent calls (e.g. two mods extending probations
// simultaneously) will each read the active-probation sorted set, compute a
// block, and write. The second write wins, and may exclude the first mod's
// change if their store write hadn't landed before the second read. The window
// is small and the consequence is limited: the wiki block may be one entry
// behind the store until the next write. Recovery path: the "Reconcile wiki"
// button in the dashboard admin menu re-runs this function on demand.
//
// Do NOT add Redis WATCH or optimistic locking here. The complexity is not
// justified for the failure rate.

import { listActiveProbations } from '../storage/probationStore.ts';
import type { AutoModWikiClient } from './automodEditor.ts';
import { buildBlock, extractBlockParts, spliceConfig } from './automodEditor.ts';
import type { RedisClient } from '../types/index.ts';

const WIKI_PAGE = 'config/automoderator';

/**
 * Regenerates the AutoMod wiki sentinel block from the current active-probation sorted set.
 * This is the ONLY production writer to the sentinel block — all callers must go through here.
 * Fetches active probations, computes the new YAML block, and performs a single wiki write.
 * @param redis - Redis client for reading active probations
 * @param wikiClient - Wiki client for reading and writing the AutoMod config
 * @param subreddit - Target subreddit name
 * @sideeffects one Redis read (zRange) + one wiki read + one wiki write; throws on wiki failure
 */
export async function regenerateAutoModBlock(
  redis: RedisClient,
  wikiClient: AutoModWikiClient,
  subreddit: string,
): Promise<void> {
  const active = await listActiveProbations(redis, subreddit);
  const usernames = active.map(p => p.username_snapshot);

  // Fetch current wiki content — throws on failure; caller's catch handles it.
  const page = await wikiClient.getWikiPage({ subredditName: subreddit, page: WIKI_PAGE });
  const config = page.content;

  console.log('ModSteward: regen — active:', usernames, 'configLen:', config?.length ?? 'undefined', 'configSnippet:', config?.slice(0, 120));

  const parts = extractBlockParts(config);

  console.log('ModSteward: regen — parts:', parts === null ? 'null (no block found)' : 'found block with users: ' + parts.usernames.join(', '));

  if (usernames.length === 0) {
    if (parts === null) {
      // No active probations and no block in wiki — nothing to do.
      return;
    }
    // Remove the stale block entirely.
    const newConfig = spliceConfig(parts.before, null, parts.after);
    await wikiClient.updateWikiPage({
      subredditName: subreddit,
      page: WIKI_PAGE,
      content: newConfig,
      reason: 'ModSteward: removed probation block (no active probations)',
    });
    return;
  }

  const newBlock = buildBlock(usernames);

  if (parts === null) {
    // No existing block — append with appropriate separator.
    const sep = config.length === 0 ? '' : (config.endsWith('\n') ? '\n' : '\n\n');
    const newConfig = config + sep + newBlock + '\n';
    await wikiClient.updateWikiPage({
      subredditName: subreddit,
      page: WIKI_PAGE,
      content: newConfig,
      reason: 'ModSteward: added probation block (' + usernames.length + ' active)',
    });
    return;
  }

  // Replace existing block in-place.
  const newConfig = spliceConfig(parts.before, newBlock, parts.after);
  await wikiClient.updateWikiPage({
    subredditName: subreddit,
    page: WIKI_PAGE,
    content: newConfig,
    reason: 'ModSteward: regenerated probation block (' + usernames.length + ' active)',
  });
}
