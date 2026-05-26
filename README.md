# ModSteward

ModSteward is a Devvit app that automates three moderation workflows Reddit provides no native tooling for: writing mod notes on every content removal, scheduling time-deferred mod actions on posts, and managing user probation periods through the AutoMod wiki with automatic expiry. It runs entirely on Reddit's native infrastructure — mod notes, the AutoMod wiki, and mod-discussion modmail — with no external services, no custom posts, and no dashboards in v1. No configuration is required beyond installation; both settings ship with defaults that work immediately. Built for the Reddit Mod Tools and Migrated Apps Hackathon, May 2026.

## Modules

### Removal Scribe

Removal Scribe handles the `removelink` and `removecomment` mod action events. When a moderator removes a post or comment, Removal Scribe fetches the content body at ModAction time — before Reddit replaces the selftext with `[removed]` — and writes a mod note on the post or comment author via `reddit.addModNote`.

Each note includes the removing moderator's username, the date, and a body snippet captured before Reddit's `[removed]` replacement. The note label escalates based on how many prior removals the user has in the last 30 days:

- 0 or 1 prior removals: `SPAM_WARNING`
- 2 prior removals: `ABUSE_WARNING`
- 3 or more prior removals: `BOT_BAN`

The 30-day window is rolling. Older notes remain in the user's full mod note history; only the label on the new note reflects recent behavior. The count that drives escalation is the number of `RemovalRecord` entries in Redis for that user within the 30-day window, not the total mod note count.

Mod note writes use exponential backoff with up to three retries (four attempts total). After a successful write, an idempotency key is stored for 30 days to prevent duplicate notes on the same content.

When a user with prior removals in the last 30 days contacts the subreddit via modmail, ModSteward's Appeal Context feature (an `onModMail` trigger) posts an internal modmail note for the responding moderator containing the body of the user's most recent removed content. This data comes from the same `RemovalRecord` index that Removal Scribe writes. Appeal Context is a downstream consumer of Removal Scribe's data — it has no independent data source and produces nothing if Removal Scribe is disabled or records have expired.

### Mod Action Scheduler

Mod Action Scheduler allows a moderator to schedule a mod action on a post to fire at a fixed delay. It is accessed via the mod context menu on posts.

Actions available in v1:

| Action | Available delays |
|---|---|
| Lock | 6h, 24h |
| Unsticky | 6h, 24h |
| Remove | 24h |

When the scheduled job fires, ModSteward re-fetches the post's current state and checks whether the action is already done. If the post was manually locked, unstickied, or removed before the timer fired, ModSteward skips the action and posts a modmail note to mod discussions noting the skip. If the action is still pending, ModSteward executes it and posts a confirmation to mod discussions including what was done, who scheduled it, and when.

When a scheduled remove fires and executes, Removal Scribe's note-writing logic runs on the post author. The mod note in that case is written by Removal Scribe, not by Scheduler — Scheduler owns the action execution; Removal Scribe owns the note.

### Probation Bot

Probation Bot places a user under a time-limited AutoMod filter and automatically removes them when the period ends. It is accessed via the mod context menu on both posts and comments.

Available durations in v1: 7 days, 14 days.

**At probation start:**

1. The AutoMod wiki sentinel block is regenerated to include the username (see the AutoMod sentinel block section below).
2. A mod note is written on the user with the `SPAM_WARNING` label, noting the duration, the moderator who started it, the start date, and a link to the content that triggered probation.
3. A `probation_expiry` scheduler job is registered for the expiry date.
4. A summary is posted to mod discussions.

If the AutoMod wiki write fails, ModSteward posts a failover modmail to mod discussions immediately and does not retry (the mod can reconcile manually).

**At probation expiry:**

The scheduler job fires and runs up to 3 attempts at 10-second intervals to regenerate the AutoMod wiki block with the user removed. If all three attempts fail, ModSteward posts a failover modmail to mod discussions. On success, a closing mod note is written on the user — recording the moderator who started or most recently extended the probation, the start date, and the total duration — and a summary is posted to mod discussions. For extended probations, the closing note is marked `extended` to distinguish from non-extended cycles.

**Probation extension:** If a moderator starts a new probation on a user who is already on probation, ModSteward extends the expiry date rather than creating a duplicate record. The opening mod note reflects the extension, and `previousExpiresAt` is stored in the `ProbationRecord`.

## The AutoMod sentinel block

ModSteward edits the subreddit's `config/automoderator` wiki page by maintaining a single clearly delimited block. The start and end markers are:

```
### MODSTEWARD PROBATION — DO NOT EDIT MANUALLY ###
### END MODSTEWARD PROBATION ###
```

The full block written inside the markers:

```
### MODSTEWARD PROBATION — DO NOT EDIT MANUALLY ###
---
author:
  name: [username1, username2]
action: filter
action_reason: "ModSteward: probation active"
---
### END MODSTEWARD PROBATION ###
```

(The em-dash `—` in the start marker is Unicode U+2014, not an ASCII hyphen. Copied verbatim from `src/utils/automodEditor.ts:2`.)

All production writes to this block go through `automodRegenerate.ts` exclusively. The flow reads the current wiki page, locates the block by start/end marker, replaces only the content between those markers with a freshly built username list, and writes the page back. Content outside the markers is never parsed, interpreted, or modified — the text before and after the block is preserved byte-for-byte.

If the block does not exist in the wiki page, `automodRegenerate.ts` appends it to the end of the file. If the list of active probations becomes empty, the entire block is removed.

There is a documented single-writer discipline: concurrent writes to the AutoMod wiki block (for example, two probations started within the same scheduler tick) can produce stale state because Devvit does not provide a wiki-write lock. The v1.1 Reconcile wiki admin action in the dashboard can be used to re-sync state from Redis if this occurs.

Edit failures never go silent. On start, a single attempt is made and failure triggers a modmail failover. On expiry, three attempts are made before the modmail failover fires.

## Retention and privacy

ModSteward stores all data in app-scoped Redis. Devvit's Redis is partitioned per-app per-subreddit — no other app can read ModSteward's keys, and ModSteward cannot read any other app's keys. No data leaves Reddit's infrastructure. No telemetry is collected.

| Data | Key pattern | TTL |
|---|---|---|
| Removal records | `modsteward:removal:{contentId}` | 30 days |
| Mod-note idempotency keys | `modsteward:note:written:{contentId}` | 30 days |
| Per-user removal index | `modsteward:user:removals:{username}` | 30 days |
| Audit log entries | `modsteward:audit:{...}` | 14 days |
| Active probation records | `modsteward:probation:{sub}:{user}` | Until expiry date + 1 hour grace |
| Appeal-context idempotency keys | `modsteward:appeal:posted:{conversationId}` | 7 days |
| Escalation alert dedup keys | `modsteward:escalation:alerted:{username}` | 48 hours |

TTL values are sourced from `src/utils/timeConstants.ts` and the idempotency constant declarations in `src/handlers/appealHandler.ts` and `src/utils/escalation.ts`.

Active probation records carry a 1-hour grace period beyond the expiry timestamp. This prevents the expiry scheduler job from racing the record's TTL — the job is guaranteed to find the record still present in Redis when it fires.

Expiring keys are consistent with Reddit's Content Deletion Policy in the common case: removal records age out after 30 days regardless of account status. Account deletions are not handled explicitly — ModSteward has no `onAccountDelete` trigger. Expired keys make this less harmful (records disappear within their TTL), but it is not zero risk. This is a known limitation.

## Settings

Two settings ship in v1. Both have defaults that work without configuration.

**`removalScribeEnabled`** (boolean, default `true`)

When set to `false`, Removal Scribe skips note writing and record storage for all removals. Appeal Context also produces nothing when this setting is off, because it depends on the same records.

**`includeBodyInNote`** (boolean, default `true`)

When set to `false`, mod notes contain `(body excluded per subreddit settings)` instead of the removed content body. Useful for subreddits that handle sensitive content where storing body text in a mod note is inappropriate.

Other settings fields (`schedulerConfirmationEnabled`, `probationDefaultDays`, `probationConfirmationEnabled`, `noteLabel`) exist in the TypeScript type definitions but are not wired to `devvit.json` and are not read from `settings.get()` at runtime. They are planned for v1.1.

## Known limitations

**1. `citedRule` is always null in mod notes.**

The Reddit ModAction event payload does not currently expose the removal reason label chosen by the moderator. ModSteward stores `citedRule: null` and the formatted note omits the rule clause. When Devvit exposes this field, ModSteward will surface it without changes to existing data structures.

**2. BOT_BAN label semantic stretch.**

Reddit's mod note system provides five fixed labels: `SPAM_WARNING`, `ABUSE_WARNING`, `BOT_BAN`, `HELPFUL_USER`, `SOLID_CONTRIBUTOR`. ModSteward uses `BOT_BAN` as the maximum-severity label for users with three or more removals in 30 days. `BOT_BAN`'s literal meaning is "this user is a bot we banned" — a stretch from "severe repeat offender." Reddit does not expose arbitrary label strings, so this is the closest available fit. The note text itself accurately describes the situation; only the icon is approximate.

**3. Cold start: removals before install have no body capture.**

ModSteward can only capture removed content from the moment of installation onward. If a mod removes a post that existed before ModSteward was installed, body capture succeeds only if the content is still readable at ModAction time. There is no historical backfill.

**4. Appeal Context posts only the most recent removal.**

When a user with prior removals contacts the subreddit via modmail, ModSteward posts context for the most recent removal only, not the full history. Full pagination would require richer UI than internal modmail notes support. The recommendation is to run ModSteward alongside modmail-userinfo, which provides broader user history.

**5. Comment removal reasons are limited.**

Reddit's ModAction event for comment removals does not include the cited rule (same as limitation 1). Comment removals are captured and noted, but with less metadata than post removals.

**6. No backfill for pre-install probations.**

If users were already in the AutoMod wiki before ModSteward was installed, ModSteward does not import them into its probation lifecycle. They remain in AutoMod indefinitely until removed manually. New probations started after install are managed normally.

**7. Single-writer discipline is advisory, not enforced.**

The AutoMod wiki block has no write lock. Concurrent probation starts within the same scheduler interval can produce a stale block. This is documented in `automodRegenerate.ts` and recoverable via the v1.1 Reconcile wiki action.

## How ModSteward relates to existing Devvit apps

ModSteward is complementary to the strongest existing mod tools in the Devvit ecosystem.

**FlairAssistant** (by PitchforkAssistant) handles flair-based automation: applying rules when flairs change, removing posts based on flair logic, and triggering downstream actions on flair events. ModSteward does not touch flair logic and does not overlap with FlairAssistant.

**modmail-userinfo** (by fsv) surfaces a user's modmail and ban history when an appeal arrives in mod discussions. ModSteward's Appeal Context feature is similar in intent but narrower in scope: it adds the body of the user's most recent removed content, captured at ModAction time before Reddit wipes it. The two tools are complementary. Running both gives mod teams broad user history from modmail-userinfo and content-specific removal context from ModSteward's Appeal Context. Limitation 4 above makes this combination explicitly recommended.

**Bot Bouncer** focuses on bot detection and account-quality signals. ModSteward does not attempt bot detection and does not overlap with Bot Bouncer.

What ModSteward adds that no current Devvit app provides:

- Scheduled mod actions (time-deferred lock, unsticky, remove) with state-check before execution
- AutoMod probation lifecycle management with automatic expiry, mod note bookends, and no ongoing manual wiki maintenance
- Automatic mod note writing on every removal with body captured before Reddit's `[removed]` replacement

## Installation

Install via the Devvit app directory at [developers.reddit.com/apps/modsteward](https://developers.reddit.com/apps/modsteward).

After installation, Removal Scribe begins writing mod notes on every removal immediately — no configuration required. Mod Action Scheduler and Probation Bot are accessed via the mod context menu on posts (and, for Probation Bot, comments).

Both settings (`removalScribeEnabled`, `includeBodyInNote`) are available in the subreddit's app settings page and default to `true`.

## Roadmap (v1.1)

See [docs/v1.1-roadmap.md](docs/v1.1-roadmap.md) for the full v1.1 plan.

The v1.1 feature is a unified moderator dashboard: a custom post surface listing active probations and scheduled actions, with controls to extend or end probations early, cancel or run scheduled actions immediately, and run admin operations (Reconcile wiki, Backfill, Re-pin dashboard). The dashboard is fully implemented in the codebase — `src/client/dashboard.ts`, `src/handlers/dashboardHandlers.ts`, `public/dashboard.html` — but is not exposed in the current `devvit.json`. It was deferred to keep the initial release self-contained: modmail and mod notes are deliberate v1 surfaces, and adding a custom-post dashboard alongside them would change the install-time UX commitment. The dashboard's test suite is currently skipped pending resolution of sorted-set test mocks before v1.1 release.

## Built with

ModSteward is built on Devvit (TypeScript, server-side) using app-scoped Redis for persistence. All user-facing artifacts are written to Reddit's native infrastructure — mod notes, the AutoMod wiki, and mod-discussion modmail — rather than custom posts or external dashboards. This architectural choice is the source of the 'no manual setup beyond installation' property: mods interact with ModSteward through tools they already use, not new surfaces they need to learn.

## License

BSD-3-Clause. Copyright (c) 2025 Reddit Inc. See [LICENSE](LICENSE).
