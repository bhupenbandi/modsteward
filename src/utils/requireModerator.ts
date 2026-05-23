import type { RedisClient } from '../types/index.ts';

export interface ModeratorCtx {
  redis: RedisClient;
  reddit: {
    getCurrentUsername(): Promise<string | undefined>;
    getModerators(opts: { subredditName: string }): AsyncIterable<{ username: string }> | Promise<Array<{ username: string }>>;
  };
}

export class ForbiddenError extends Error {
  readonly status = 403;
  readonly code = 'FORBIDDEN';
  constructor() { super('mod only'); }
}

const MOD_CACHE_TTL_MS = 60_000;

function cacheKey(subreddit: string): string {
  return `modsteward:mod_cache:${subreddit}`;
}

async function getCachedModList(ctx: ModeratorCtx, subreddit: string): Promise<string[]> {
  const cached = await ctx.redis.get(cacheKey(subreddit));
  if (cached) {
    try { return JSON.parse(cached) as string[]; } catch { /* fall through to refresh */ }
  }

  const listing = await ctx.reddit.getModerators({ subredditName: subreddit });
  const names: string[] = [];
  for await (const mod of listing as AsyncIterable<{ username: string }>) {
    if (mod.username) names.push(mod.username.toLowerCase());
  }

  const expiration = new Date(Date.now() + MOD_CACHE_TTL_MS);
  await ctx.redis.set(cacheKey(subreddit), JSON.stringify(names), { expiration });
  return names;
}

export async function requireModerator(
  ctx: ModeratorCtx,
  subreddit: string,
): Promise<{ name: string }> {
  const username = await ctx.reddit.getCurrentUsername();
  if (!username) throw new ForbiddenError();
  const modNames = await getCachedModList(ctx, subreddit);
  if (!modNames.includes(username.toLowerCase())) throw new ForbiddenError();
  return { name: username };
}
