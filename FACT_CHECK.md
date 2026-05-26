# ModSteward — FACT_CHECK.md

Generated: 2026-05-23

---

## 5-Line Summary

1. **Removal Scribe** works as described: fires on every removal, writes a 250-char mod note with dynamic label escalation. Survives fact-check with one caveat: `citedRule` is always `null` at runtime (Reddit proto does not expose it yet; explicitly noted in a TODO comment).
2. **Note label escalation** is real and code-verified: SPAM_WARNING (≤1 prior), ABUSE_WARNING (2 prior), BOT_BAN (≥3 prior). BOT_BAN is used — the grep shows zero false negatives.
3. **Probation / AutoMod** works as described; the sentinel block is a real YAML block managed in `config/automoderator`. Retry count on expiry is 3 (not documented as a selling point, but correct).
4. **Escalation alert** no longer uses a Discord webhook — it calls `reddit.modMail.createConversation` (mod discussions), addressed to `record.removedBy` (the acting moderator), not a Discord channel. Any pitch language referencing Discord needs revision.
5. **Settings wired in v1** is partial: only `removalScribeEnabled` and `includeBodyInNote` are actually read at runtime. All other settings fields (`schedulerConfirmationEnabled`, `probationDefaultDays`, `probationConfirmationEnabled`, `noteLabel`, escalation threshold) exist only in the TypeScript type definition and are never read from `settings.get()`.

---

## Q1 — Probation duration options

### v1 (mod menu / devvit.json)

There is no array/enum of options shown in a form. Instead, duration is baked into separate named menu items, each routing to a different URL path.

```json
// devvit.json:60-99
{
  "label": "ModSteward: Start Probation (7d)",
  "endpoint": "/internal/menu/probation/7d"
},
{
  "label": "ModSteward: Start Probation (14d)",
  "endpoint": "/internal/menu/probation/14d"
},
{
  "label": "[TEST] ModSteward: Start Probation (2min)",
  "endpoint": "/internal/menu/probation/2min"
}
```

These map to the server-side `DURATION_PRESETS` dictionary:

```ts
// src/server/server.ts:368-374
const DURATION_PRESETS: Record<string, number> = {
  '2min': 2 / (24 * 60),   // fractional days — handler uses ms internally
  '3d':   3,
  '7d':   7,
  '14d':  14,
  '30d':  30,
};
```

`DURATION_PRESETS` contains `3d` and `30d` but neither has a corresponding menu item in `devvit.json`. The menu exposes only **7d** and **14d** (plus the 2min test item).

**Server-side validation:** If the URL path key is not in `DURATION_PRESETS`, `onStartProbationDynamic` logs and returns `{}` silently. There is no HTTP 400 response.

```ts
// src/server/server.ts:403-406
const durationDays = DURATION_PRESETS[durationKey];
if (durationDays === undefined) {
  console.log('ModSteward: unknown duration preset: ' + durationKey);
  return {};
}
```

### v2 (dashboard)

`handleProbationCreate` (src/handlers/dashboardHandlers.ts:117-163) accepts an arbitrary `duration_days` integer from the request body — no whitelist or maximum enforced.

**v1 vs v2 match:** No. v1 exposes 7d and 14d only (hardcoded menu labels). v2 accepts any integer.

---

## Q2 — Scheduler timing options

### v1 delay presets

```ts
// src/server/server.ts:360-366
const DELAY_PRESETS: Record<string, number> = {
  '2min':  2 * 60 * 1000,
  '1h':    1 * 60 * 60 * 1000,
  '6h':    6 * 60 * 60 * 1000,
  '24h':  24 * 60 * 60 * 1000,
  '48h':  48 * 60 * 60 * 1000,
};
```

Menu items in `devvit.json` use only **6h** and **24h** (plus 2min test entries). `1h` and `48h` exist in the preset map but have no corresponding menu items.

**Custom/arbitrary datetime:** Not supported in v1. There is no form input — the delay is selected entirely by which URL path the menu item hits. The handler computes `executeAt = now + delayMs`.

### Exact action types offered in v1 (devvit.json)

- `lock` (6h, 24h, 2min-test)
- `unsticky` (6h, 24h, 2min-test)
- `remove` (24h only)

The full type union is broader in code:

```ts
// src/types/index.ts:5
actionType: 'unsticky' | 'lock' | 'unlock' | 'remove' | 'approve' | 'sticky';
```

`unlock`, `approve`, and `sticky` have no v1 menu items.

---

## Q3 — Note label escalation tiers

Full file verbatim:

```ts
// src/utils/noteLabel.ts:1-13
import type { RedisClient } from '../types/index.ts';
import { getRecentRemovals } from './appealContext.ts';

export async function determineNoteLabel(
  redis: RedisClient,
  username: string
): Promise<'SPAM_WARNING' | 'ABUSE_WARNING' | 'BOT_BAN'> {
  const prior = await getRecentRemovals(redis, username, 30);
  const count = prior.length;
  if (count <= 1) return 'SPAM_WARNING';
  if (count === 2) return 'ABUSE_WARNING';
  return 'BOT_BAN';
}
```

- **Tier 1 (0–1 prior removals in 30 days):** `SPAM_WARNING`
- **Tier 2 (exactly 2 prior removals):** `ABUSE_WARNING`
- **Tier 3 (3+ prior removals):** `BOT_BAN`

**Is BOT_BAN used at tier 3+?** Yes. The `return 'BOT_BAN'` is the final else branch.

**What string is passed to `addModNote`?** The `dynamicLabel` variable resolved by `determineNoteLabel` is passed directly:

```ts
// src/handlers/removalScribe.ts:129-138
await withExponentialBackoff(async () => {
  try {
    await context.reddit.addModNote({
      subreddit: record.subredditName,
      user: record.author,
      note: formattedNote,
      label: dynamicLabel,
    });
```

The `noteLabel` field in `ModStewardSettings` (src/types/index.ts:73-75) is defined in the type but is **never read** by `handleRemovalScribe`. The dynamic label always wins.

---

## Q4 — recentModmailCount mechanism

Computed in `src/utils/modmailCount.ts:fetchRecentModmailCount`.

**Time window:** Last **7 days** (not 30).

```ts
// src/utils/modmailCount.ts:15
const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
```

**Filter:** Calls `reddit.modMail.getConversations({ entity: authorUsername, state: 'all', limit: 25 })` then client-side filters to conversations where `lastUpdated >= cutoff` AND `conv.authors.some(a => a.name === authorUsername)`.

**Note: limit is capped at 25.** If a user has more than 25 modmail threads, only the 25 most recent returned by the API are considered.

**Exact wording in mod note (conditional):**

```ts
// src/utils/noteFormatter.ts:29-31
const modmailLine = record.recentModmailCount > 0
  ? `⚠ ${record.recentModmailCount} modmail thread${record.recentModmailCount === 1 ? '' : 's'} in the last 7 days`
  : 'No recent modmail activity';
```

**Always shown or conditional?** The `modmailLine` is always included in the skeleton — it just changes text between the two branches. It is never omitted from the note.

---

## Q5 — AutoMod sentinel block format

**Start marker (verbatim, from source):**

```ts
// src/utils/automodEditor.ts:2
const START_MARKER = '### MODSTEWARD PROBATION — DO NOT EDIT MANUALLY ###';
```

Unicode `—` is an em-dash `—`. Rendered: `### MODSTEWARD PROBATION — DO NOT EDIT MANUALLY ###`

**End marker:**

```ts
// src/utils/automodEditor.ts:3
const END_MARKER = '### END MODSTEWARD PROBATION ###';
```

**Exact YAML structure inside the block** (from `buildBlock`):

```ts
// src/utils/automodEditor.ts:23-34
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
```

Rendered example for two users:

```
### MODSTEWARD PROBATION — DO NOT EDIT MANUALLY ###
---
author:
  name: [alice, bob]
action: filter
action_reason: "ModSteward: probation active"
---
### END MODSTEWARD PROBATION ###
```

**Exact edit reasons / commit messages for wiki writes** (three possible reasons):

1. `'ModSteward: added ' + username + ' to probation'` — `addUserToProbation` (automodEditor.ts:125)
2. `'ModSteward: removed ' + username + ' from probation — period ended'` — `removeUserFromProbation` (automodEditor.ts:167)
3. `'ModSteward: removed probation block (no active probations)'` — regen when list is empty (automodRegenerate.ts:51)
4. `'ModSteward: added probation block (' + usernames.length + ' active)'` — regen, no prior block (automodRegenerate.ts:65)
5. `'ModSteward: regenerated probation block (' + usernames.length + ' active)'` — regen, existing block replaced (automodRegenerate.ts:77)

Note: `addUserToProbation` / `removeUserFromProbation` (automodEditor.ts) are defined but **not called** by the live start/expiry flow. Those paths call `regenerateAutoModBlock` (automodRegenerate.ts) exclusively, which uses reasons #3–5.

---

## Q6 — Settings wired in v1

| Setting | Status | Evidence |
|---|---|---|
| `removalScribeEnabled` | ✅ Wired | Read at `server.ts:299` via `settings.get<boolean>('removalScribeEnabled')`; checked at `removalScribe.ts:38` — returns early if `=== false` |
| `includeBodyInNote` | ✅ Wired | Read at `server.ts:300` via `settings.get<boolean>('includeBodyInNote')`; applied at `removalScribe.ts:100` — replaces body with `'(body excluded per subreddit settings)'` |
| `schedulerConfirmationEnabled` | 🔴 Not wired | Not present in `devvit.json` settings block; never read via `settings.get()` anywhere in source |
| `probationDefaultDays` | 🔴 Not wired | Not in `devvit.json`; not read via `settings.get()`; `DEFAULT_DURATION_DAYS = 14` is a hardcoded constant at `probationBot.ts:24` |
| `probationConfirmationEnabled` | 🔴 Not wired | Not in `devvit.json`; never read |
| `noteLabel` (static override) | 🔴 Not wired | Declared in `ModStewardSettings` type (`types/index.ts:73`) but `handleRemovalScribe` never reads `appSettings.noteLabel`; always uses `determineNoteLabel()` |
| Escalation threshold | 🔴 Not wired | Hardcoded as literal `3` and `30` at `removalScribe.ts:171`; not configurable |

**Only two settings in `devvit.json`:**

```json
// devvit.json:116-129
"settings": {
  "subreddit": {
    "removalScribeEnabled": { "type": "boolean", "defaultValue": true },
    "includeBodyInNote":    { "type": "boolean", "defaultValue": true }
  }
}
```

---

## Q7 — Probation retry interval

**Expiry path (handleProbationExpiry → regenWithRetryOrNotify):**

```ts
// src/handlers/probationBot.ts:190-215
async function regenWithRetryOrNotify(...): Promise<void> {
  const MAX_ATTEMPTS = 3;
  // 10s interval (reduced from spec's 30s to stay inside Devvit job timeout budget)
  const DELAY_MS = 10_000;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      await regenerateAutoModBlock(context.redis, context.wikiClient, subredditName);
      return;
    } catch (err) {
      lastErr = err;
      ...
      if (attempt < MAX_ATTEMPTS) {
        await new Promise<void>(resolve => setTimeout(resolve, DELAY_MS));
      }
    }
  }
  ...
}
```

- **Constant name:** `MAX_ATTEMPTS = 3`, `DELAY_MS = 10_000` (10 seconds)
- **Retry count:** 3 total attempts (2 retries after the first failure)
- **Comment in code:** `// 10s interval (reduced from spec's 30s to stay inside Devvit job timeout budget)`

**Start-probation path:** Does NOT use `regenWithRetryOrNotify`. It calls `regenOrNotify` instead:

```ts
// src/handlers/probationBot.ts:174-188
async function regenOrNotify(...): Promise<void> {
  try {
    await regenerateAutoModBlock(context.redis, context.wikiClient, subredditName);
  } catch (err) {
    console.log('ModSteward: wiki regen failed for ' + username + ' (' + operation + ')', err);
    await runSideEffect('automod-failover', () =>
      postAutoModFailoverNote(context, subredditName, username, operation, err),
    );
  }
}
```

`regenOrNotify` makes exactly **1 attempt** with no retries. On failure it posts a modmail failover note.

---

## Q8 — Idempotency keys

### `modsteward:note:written:{contentId}`

Key is constructed in `src/storage/removalRecord.ts`:

```ts
// src/storage/removalRecord.ts:11-13
function idempotencyKey(contentId: string): string {
  return `modsteward:note:written:${contentId}`;
}
```

- **Checked:** `hasIdempotencyKey` at `removalRecord.ts:56-65` — called at `removalScribe.ts:56`
- **Set:** `setIdempotencyKey` at `removalRecord.ts:48-54` — called at `removalScribe.ts:147` (after successful `addModNote`)
- **TTL:** `THIRTY_DAYS_MS = 2592000 * 1000` (30 days), via `expiration` option on `redis.set`

### `modsteward:appeal:posted:{conversationId}`

```ts
// src/handlers/appealHandler.ts:31-38
const idempKey = `modsteward:appeal:posted:${event.conversationId}`;
try {
  const alreadyPosted = await context.redis.get(idempKey);
  if (alreadyPosted) return;
  const expiration = new Date(Date.now() + IDEMPOTENCY_TTL_SECONDS * 1000);
  await context.redis.set(idempKey, '1', { expiration });
}
```

- **Checked and set** in-line in `handleAppealContext` at `appealHandler.ts:31-38`
- **TTL:** `IDEMPOTENCY_TTL_SECONDS = 604800` (7 days), declared at `appealHandler.ts:4`

### `modsteward:escalation:alerted:{username}`

```ts
// src/utils/escalation.ts:20-27
const alertKey = `modsteward:escalation:alerted:${username}`;
const alreadyAlerted = await redis.get(alertKey);
if (alreadyAlerted) {
  return { shouldAlert: false, count, recentRemovals: [] };
}
const expiration = new Date(Date.now() + ALERT_TTL_SECONDS * 1000);
await redis.set(alertKey, '1', { expiration });
```

- **Checked and set** in-line in `checkEscalation` at `escalation.ts:20-27`
- **TTL:** `ALERT_TTL_SECONDS = 172800` (48 hours), declared at `escalation.ts:4`

---

## Q9 — Cold-start handling text

There is no "cold start" fallback string anywhere for removal records. The flow is:

1. If `removalScribe.ts` fails to fetch the content (Step 2), it returns early — no note is written, no fallback text is used.
2. If body is missing or is a bare URL, `noteFormatter.ts` uses:

```ts
// src/utils/noteFormatter.ts:4
const NO_BODY_MSG = 'No body captured — link post or content deleted before capture.';
```

This is not a cold-start fallback — it is a permanent substitute for missing/URL-only body text in the formatted note.

3. In `appealHandler.ts`, if `getRecentRemovals` returns an empty array, the handler returns silently with no message posted — there is no fallback string.

**Is a code path with null/missing removal record reachable?** Yes, for the appeal flow:

```ts
// src/handlers/appealHandler.ts:19-24
try {
  removals = await getRecentRemovals(context.redis, username, 30);
} catch {
  return;
}
if (!removals.length) return;
```

When a user has no removal records in Redis (first-time appeal, or records have expired), `getRecentRemovals` returns `[]` and `handleAppealContext` silently returns. No fallback note is posted.

---

## Q10 — Escalation alert destination

**No Discord webhook references exist.** Confirmed by grep (see Verification Commands below — zero results).

**Current method:**

```ts
// src/handlers/removalScribe.ts:177-184
if (context.reddit.modMail.createConversation) {
  await context.reddit.modMail.createConversation({
    subredditName: record.subredditName,
    subject: '[ModSteward] Repeat Offender Alert: u/' + record.author,
    body: alertBody,
    isAuthorHidden: true,
    to: record.removedBy,
  });
```

- **Method:** `reddit.modMail.createConversation` (mod discussion / internal modmail)
- **Recipient/target:** `record.removedBy` — the moderator who performed the removal that triggered the escalation check
- **Threshold:** `count >= 3` removals within `30` days (hardcoded literals at `removalScribe.ts:171`)

```ts
// src/handlers/removalScribe.ts:167-172
const { shouldAlert, count, recentRemovals } = await checkEscalation(
  context.redis,
  record.author,
  3,
  30
);
```

**Exact threshold logic in `checkEscalation`:**

```ts
// src/utils/escalation.ts:15-16
if (count < threshold) {
  return { shouldAlert: false, count, recentRemovals: [] };
}
```

Alert fires when `count >= 3` (3 or more removals within 30 days). Suppressed for 48 hours by idempotency key after first alert.

---

## Q11 — Three or four features? Appeal Context + Removal Scribe relationship

**Shared code:** `appealHandler.ts` imports directly from `appealContext.ts`, which reads the same Redis keys written by `removalScribe.ts → saveRemovalRecord`.

```ts
// src/handlers/appealHandler.ts:2
import { getRecentRemovals, formatAppealContext } from '../utils/appealContext.ts';
```

```ts
// src/utils/appealContext.ts:17-20
const userIndexKey = `modsteward:user:removals:${username}`;
const indexRaw = await redis.get(userIndexKey);
const contentIds = indexRaw ? (JSON.parse(indexRaw) as string[]) : [];
```

```ts
// src/storage/removalRecord.ts:25-29
const userIndexKey = `modsteward:user:removals:${record.author}`;
await redis.set(userIndexKey, JSON.stringify([
  ...(JSON.parse(await redis.get(userIndexKey) || '[]') as string[]),
  record.contentId,
]), { expiration });
```

**Redis keys used by Appeal Context (read):**

- `modsteward:user:removals:{username}` — user-level index of contentIds (written by removalScribe)
- `modsteward:removal:{contentId}` — individual removal records (written by removalScribe)
- `modsteward:appeal:posted:{conversationId}` — idempotency key (written by appealHandler itself)

**Redis keys written by Appeal Context:**

- `modsteward:appeal:posted:{conversationId}` — idempotency key, TTL 7 days

**Does Appeal Context depend entirely on Removal Scribe data?** Yes, entirely. If Removal Scribe is disabled or the records have expired, `getRecentRemovals` returns `[]` and Appeal Context posts nothing. The two features share the same Redis storage layer with no independent data source.

**Noteworthy:** `noteLabel.ts` also calls `getRecentRemovals` from `appealContext.ts`, meaning all three of: label escalation, escalation alerting, and appeal context use the same underlying data store written by Removal Scribe.

---

## Verification commands

```
$ grep -rn "DISCORD_WEBHOOK" src/ 2>/dev/null || true
(no output — zero matches)
```

```
$ grep -rn "BOT_BAN" src/ 2>/dev/null || true
src/types/index.ts:73:  noteLabel: 'BOT_BAN' | 'SPAM_WARNING' | 'ABUSE_WARNING' |
src/utils/noteLabel.test.ts:45:  it('fourth removal returns BOT_BAN (3 prior removals)', async () => {
src/utils/noteLabel.test.ts:47:    expect(await determineNoteLabel(fakeRedis, 'user')).toBe('BOT_BAN');
src/utils/noteLabel.test.ts:50:  it('tenth removal still returns BOT_BAN (9 prior removals)', async () => {
src/utils/noteLabel.test.ts:52:    expect(await determineNoteLabel(fakeRedis, 'user')).toBe('BOT_BAN');
src/utils/noteLabel.ts:7:): Promise<'SPAM_WARNING' | 'ABUSE_WARNING' | 'BOT_BAN'> {
src/utils/noteLabel.ts:12:  return 'BOT_BAN';
src/handlers/removalScribe.ts:122:  let dynamicLabel: 'SPAM_WARNING' | 'ABUSE_WARNING' | 'BOT_BAN' = 'ABUSE_WARNING';
```

```
$ grep -rn "SPAM_WARNING\|ABUSE_WARNING" src/ 2>/dev/null || true
src/types/index.ts:73:  noteLabel: 'BOT_BAN' | 'SPAM_WARNING' | 'ABUSE_WARNING' |
src/types/index.ts:75:  // default: 'ABUSE_WARNING'
src/utils/noteLabel.test.ts:30:  it('first removal returns SPAM_WARNING (0 prior removals)', async () => {
src/utils/noteLabel.test.ts:32:    expect(await determineNoteLabel(fakeRedis, 'user')).toBe('SPAM_WARNING');
src/utils/noteLabel.test.ts:35:  it('second removal returns SPAM_WARNING (1 prior removal)', async () => {
src/utils/noteLabel.test.ts:37:    expect(await determineNoteLabel(fakeRedis, 'user')).toBe('SPAM_WARNING');
src/utils/noteLabel.test.ts:40:  it('third removal returns ABUSE_WARNING (2 prior removals)', async () => {
src/utils/noteLabel.test.ts:42:    expect(await determineNoteLabel(fakeRedis, 'user')).toBe('ABUSE_WARNING');
src/utils/noteLabel.ts:7:): Promise<'SPAM_WARNING' | 'ABUSE_WARNING' | 'BOT_BAN'> {
src/utils/noteLabel.ts:10:  if (count <= 1) return 'SPAM_WARNING';
src/utils/noteLabel.ts:11:  if (count === 2) return 'ABUSE_WARNING';
src/handlers/probationBot.ts:355:      label: 'SPAM_WARNING',
src/handlers/removalScribe.test.ts:67:  it('writes mod note on first removal with default SPAM_WARNING label', async () => {
src/handlers/removalScribe.test.ts:77:    expect(callArg.label).toBe('SPAM_WARNING');
src/handlers/removalScribe.test.ts:114:    expect(callArg.label).toBe('ABUSE_WARNING'); // 2 prior removals → 3rd removal → ABUSE_WARNING
src/handlers/removalScribe.ts:122:  let dynamicLabel: 'SPAM_WARNING' | 'ABUSE_WARNING' | 'BOT_BAN' = 'ABUSE_WARNING';
src/handlers/dashboardHandlers.ts:159:      label: 'SPAM_WARNING',
```
