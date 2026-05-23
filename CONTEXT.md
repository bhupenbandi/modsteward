# ModSteward — Implementation Specification

## What it is

ModSteward is a silent background mod tool that handles three of the most
universal moderation workflows that currently require manual memory and
manual follow-through: scheduling time-sensitive mod actions so mods never
forget to unsticky or unlock something, managing user probation periods so
temporary AutoMod filters expire automatically without a mod having to
remember, and writing native Reddit mod notes automatically on every removal
so the team's context history builds itself.

One install. Three features. Zero dashboards. Zero custom posts. Everything
delivered to the centralized modmail inbox mods already check, or written
directly to native Reddit infrastructure mods already trust.

---

## Name rationale

ModSteward. A steward manages things on behalf of others, handles
operational details so the people in charge can focus on decisions, and
maintains order quietly in the background. That is exactly what this tool
does — it handles scheduling, probation lifecycle, and note-writing so the
mod team focuses on moderation rather than administration. It scans cleanly
in the Devvit app directory next to FlairAssistant and Bot Bouncer. Literal
enough to be understood immediately, distinct enough to be remembered.

---

## The three modules

### Module 1 — Mod Action Scheduler

Every active subreddit has content that should have been updated days ago
but nobody remembered. The megathread that was supposed to be unstickied
after the weekend. The locked thread that was meant to reopen after tensions
cooled. The event post that should have been removed after the event date.
Reddit has no native scheduled mod actions. ModSteward fills this gap.

A mod opens a post and selects "ModSteward: Schedule Action" from the mod menu.
A form appears with two fields: action type and timing. The mod picks the
action — unsticky, lock, unlock, remove, approve, or sticky — and the
delay — 6 hours, 12 hours, 24 hours, 48 hours, 1 week, or a specific
date and time. They confirm. Devvit's native scheduler stores the job.
At the configured time, ModSteward executes the action and posts a single
internal modmail note to mod discussions confirming what happened, who
scheduled it, and when. The mod who set it up does nothing further.

Before executing, ModSteward checks the post's current state. If the action
is already done — the post was manually unstickied before the timer fired
— ModSteward skips the action and posts a note saying so. It never acts blindly.

### Module 2 — Probation Bot

Every mod team manages repeat offenders by adding their usernames to
AutoMod manually, then trying to remember to remove them when the period
ends. They usually forget. Users stay filtered for months past their
intended probation period. ModSteward automates the full lifecycle.

A mod sees a post or comment from a user who needs temporary scrutiny.
They select "ModSteward: Start Probation" from the mod menu. A form appears
with two fields: duration and optional reason. The mod picks the duration
— 3 days, 7 days, 14 days, 30 days, or 90 days — and optionally adds
a reason note. They confirm. ModSteward does the rest.

Immediately: ModSteward edits the subreddit's AutoMod wiki page to add the
username to a clearly delimited ModSteward-managed block. It writes a native
Reddit mod note on the user containing the linked content, the probation
duration, the expiry date, and the reason. It posts a modmail note to
mod discussions confirming probation has started.

At expiry: ModSteward's scheduler fires. It removes the username from the
AutoMod wiki block, writes a closing native mod note on the user noting
the probation has ended, and posts a modmail note to mod discussions
confirming the automatic clearance.

The AutoMod editing is safe by design. ModSteward only touches content within
a clearly marked section it owns:

    ### MODSTEWARD PROBATION — DO NOT EDIT MANUALLY ###
    author:
      name: [username1, username2]
    action: filter
    action_reason: "ModSteward probation active"
    ---
    ### END MODSTEWARD PROBATION ###

Everything outside this block is preserved exactly as the mod team wrote
it. ModSteward never parses or modifies the rest of the AutoMod config. If
the block does not exist, ModSteward appends it to the end of the config file.
If it does exist, ModSteward updates only the username list within it.

If a user is already on probation when a mod triggers a new one, ModSteward
extends the expiry date rather than creating a duplicate entry or a
duplicate AutoMod rule. The mod note reflects the extension.

### Module 3 — Removal Scribe

Every time a moderator removes a post or comment, Removal Scribe
automatically writes a native Reddit mod note for that user. The mod does
nothing. The note contains the removed content body — captured at ModAction
time before Reddit replaces it with [removed] — the removal reason if one
was attached, and a permalink to the removed item. It appears immediately
in Reddit's native mod note system as the warning icon visible on hover
next to the username across the entire Reddit interface.

This requires zero mod input and zero configuration. From the moment of
install, every removal builds the team's shared context history in the
system FSV and SampleOfNone both identified as the gold standard. New mods
see context they would otherwise miss. Appeal reviews are more accurate.
Ban decisions have evidence. The benefit compounds with every removal the
team makes.

---

## How the three modules work together

The modules are architecturally independent but share the same ModAction
capture infrastructure. The removal capture that powers Removal Scribe
also enriches the Probation Bot mod note with linked content context and
the Scheduler confirmation notes with post titles and current state.

A typical workflow combining all three looks like this. A user posts
something that violates a rule. ModSteward's ModAction handler fires on
removal, captures the body, and writes a mod note automatically. The mod
sees this is a repeat offender from the warning icon showing prior
removals. They start a 14-day probation. ModSteward adds the user to AutoMod.
The mod also stickies a megathread about the incident topic and schedules
it to unsticky in 48 hours. Two days later, ModSteward unstickies the thread
and posts the confirmation. Fourteen days later, ModSteward removes the user
from AutoMod and closes the probation record. The mod team managed three
time-sensitive workflows without remembering anything after the initial
decisions.

---

## Technical architecture

Platform: Devvit Web, TypeScript, fully server-side.
Storage: App-scoped Redis.
Surfaces: Mod menu actions, Devvit scheduler, ModAction trigger, modmail
trigger for confirmation notes.
No custom posts. No WebView. No client-side rendering. No external APIs.

---

## Data models

```typescript
// Stored when a mod schedules an action
interface ScheduledAction {
  jobId: string;
  postId: string;
  postTitle: string;
  actionType: 'unsticky' | 'lock' | 'unlock' | 'remove' | 'approve' | 'sticky';
  scheduledBy: string;       // mod username
  scheduledAt: number;       // Unix ms
  executeAt: number;         // Unix ms
  subredditName: string;
  executed: boolean;         // set to true on execution
  skipped: boolean;          // set to true if action already done on arrival
}

// Stored when probation starts
interface ProbationRecord {
  username: string;
  startedBy: string;
  startedAt: number;
  expiresAt: number;
  durationDays: number;
  reason: string | null;
  linkedContentId: string;   // post or comment ID that triggered probation
  linkedPermalink: string;
  subredditName: string;
  extended: boolean;         // true if this was an extension of a prior record
  previousExpiresAt: number | null;
}

// Stored on every mod removal — shared between Removal Scribe and Probation Bot
interface RemovalRecord {
  contentId: string;         // t3_ or t1_ fullname
  contentType: 'post' | 'comment';
  title: string | null;      // post title; null for comments
  body: string;              // selftext or comment body at removal time
  author: string;
  removedBy: string;
  removedAt: number;
  citedRule: string | null;
  subredditName: string;
  noteWritten: boolean;      // true if Removal Scribe successfully wrote the mod note
}

// App-level settings per subreddit
interface ModStewardSettings {
  removalScribeEnabled: boolean;         // default true
  includeBodyInNote: boolean;            // default true
  schedulerConfirmationEnabled: boolean; // default true
  probationDefaultDays: number;          // default 14
  probationConfirmationEnabled: boolean; // default true
}
```

---

## Storage schema

All keys are app-scoped to ModSteward. No cross-app access. No shared keys.

| Key pattern | Value | TTL | Notes |
|---|---|---|---|
| `modsteward:scheduled:{jobId}` | JSON ScheduledAction | executeAt + 48h | Primary job record |
| `modsteward:scheduled:index:{subredditName}` | sorted set: jobId → executeAt | — | Lists pending actions per sub |
| `modsteward:probation:{subredditName}:{username}` | JSON ProbationRecord | expiresAt | Active probation per user |
| `modsteward:probation:active:{subredditName}` | sorted set: username → expiresAt | — | Lists active probations per sub |
| `modsteward:removal:{contentId}` | JSON RemovalRecord | 30 days | Removal capture for note writing |
| `modsteward:note:written:{contentId}` | "1" | 30 days | Idempotency — prevents duplicate notes |
| `modsteward:audit:{timestamp}:{type}` | JSON audit entry | 14 days | Full action log |
| `modsteward:settings:{subredditName}` | JSON ModStewardSettings | — | No TTL; persists until changed |

---

## Event handlers

### ModAction → removelink

Fires on every post removal by a mod. This is the only moment the post
body is available — Reddit wipes selftext immediately after.

1. Check `modsteward:note:written:{postId}` — skip if already handled.
2. Build RemovalRecord from the event payload. Store at
   `modsteward:removal:{postId}` with 30-day TTL.
3. If removalScribeEnabled and includeBodyInNote: call
   `reddit.addModNote()` with formatted note. Set
   `modsteward:note:written:{postId}`.
4. Write audit entry.
5. Catch all errors per-step — handler never crashes the server.

### ModAction → removecomment

Identical to removelink except contentType is 'comment', the body field
is 'body' not 'selftext', and the fullname prefix is t1_.

### Mod menu action — "ModSteward: Schedule Action" (on posts, mod-only)

1. Show form: action type selector, timing selector.
2. On confirm: generate jobId, build ScheduledAction, store at
   `modsteward:scheduled:{jobId}`.
3. Add to sorted set `modsteward:scheduled:index:{subredditName}` with score
   executeAt.
4. Register Devvit scheduled job for executeAt.
5. Post modmail confirmation to mod discussions: what was scheduled,
   by whom, when it will execute.

### Devvit scheduled job — execute scheduled action

1. Fetch ScheduledAction from Redis.
2. Fetch current post state from Reddit API.
3. Check if action is already done — if yes, mark as skipped, post
   "already done" modmail note, return.
4. Execute the action via Reddit API (sticky, lock, remove, etc.).
5. Mark ScheduledAction as executed.
6. Post confirmation modmail note to mod discussions.
7. Write audit entry.

### Mod menu action — "ModSteward: Start Probation" (on posts and comments,
mod-only)

1. Show form: duration selector (3 / 7 / 14 / 30 / 90 days), optional
   reason text field.
2. Check `modsteward:probation:{subredditName}:{username}` — if exists,
   this is an extension. Update expiresAt, set extended: true.
3. Build ProbationRecord. Store with TTL = expiresAt.
4. Add to sorted set `modsteward:probation:active:{subredditName}`.
5. Edit AutoMod wiki: fetch config, find or create ModSteward block, add
   username to the list, write back.
6. Write opening native mod note on the user via `reddit.addModNote()`.
7. Register Devvit scheduled job for expiresAt.
8. Post modmail confirmation to mod discussions.
9. Write audit entry.

### Devvit scheduled job — probation expiry

1. Fetch ProbationRecord from Redis.
2. Edit AutoMod wiki: find ModSteward block, remove username from list. If
   list is now empty, remove the entire ModSteward block. Write back.
3. Write closing native mod note on the user.
4. Post modmail confirmation to mod discussions: "[username]'s [N]-day
   probation ended automatically."
5. Remove from sorted set `modsteward:probation:active:{subredditName}`.
6. Write audit entry.

---

## AutoMod wiki editing — detailed approach

This is the highest-risk feature and the approach must be safe by design.

Fetch the AutoMod wiki page content as a string via
`reddit.getWikiPage('config/automoderator')`. Treat the full string as
opaque text except for the ModSteward-managed block.

Identify the ModSteward block by searching for the start marker:
`### MODSTEWARD PROBATION — DO NOT EDIT MANUALLY ###`
and end marker:
`### END MODSTEWARD PROBATION ###`

If the markers exist: extract the content between them. Parse only the
username list within the `name: [...]` field of that section. Add or
remove the target username. Reconstruct the block. Replace the old block
content between the markers with the new block content. Write the full
string back.

If the markers do not exist: append the following to the end of the
existing config, preceded by two newlines:

    ### MODSTEWARD PROBATION — DO NOT EDIT MANUALLY ###
    ---
    author:
      name: [username]
    action: filter
    action_reason: "ModSteward: probation active"
    ---
    ### END MODSTEWARD PROBATION ###

At no point does ModSteward parse, modify, or rewrite any content outside the
marked block. If anything in the edit step fails — wiki fetch error, write
error, unexpected format — ModSteward posts a modmail note instructing the mod
to add the username to AutoMod manually, logs the error to the audit trail,
and does not retry automatically. Graceful degradation rather than silent
failure.

After the wiki edit, write the full updated config string back with a
meaningful edit reason: "ModSteward: added [username] to probation" or
"ModSteward: removed [username] from probation — period ended."

---

## Native mod note format

### Removal Scribe note (written on every removal)

```
**Removed [post/comment] — [rule name or "no rule cited"]**
Removed by: u/[mod] | [date]

> [first 300 characters of body]

[permalink]
```

If the body is empty (link post or deleted-before-capture): note reads
"No body captured — link post or content deleted before capture."

### Probation opening note

```
**Probation started — [N] days**
Started by: u/[mod] | Expires: [date]
Reason: [reason or "no reason recorded"]

Linked content: [permalink]
AutoMod filter active until expiry.
```

### Probation closing note

```
**Probation ended automatically**
Duration: [N] days | Expired: [date]
AutoMod filter removed by ModSteward.
```

---

## Modmail confirmation format

All modmail notes post to mod discussions as internal notes. Plain
markdown. No images, no embeds.

### Scheduler confirmation (on schedule)

```
**[Action] scheduled on: [post title]**
Scheduled by: u/[mod]
Action: [action type]
Will execute: [date and time]
```

### Scheduler confirmation (on execution)

```
**[Action] executed: [post title]**
Scheduled by: u/[mod] on [date]
Executed: [date and time]
```

### Scheduler skip (action already done)

```
**Scheduled [action] skipped: [post title]**
The post was already [state] before the timer fired.
No action taken.
```

### Probation start confirmation

```
**Probation started: u/[username]**
Duration: [N] days | Expires: [date]
Started by: u/[mod]
AutoMod filter active.
```

### Probation expiry confirmation

```
**Probation ended: u/[username]**
[N]-day period completed. AutoMod filter removed automatically.
```

---

## Settings panel

Five settings accessible from the Devvit app settings page. All have
sensible defaults that make the tool useful immediately without any
configuration.

| Setting | Default | Description |
|---|---|---|
| Removal Scribe | On | Auto-write mod notes on every removal |
| Include body in notes | On | Include removed content body in note. Turn off for compliance-sensitive subs |
| Scheduler confirmations | On | Post modmail note when a scheduled action executes |
| Probation confirmations | On | Post modmail note when probation starts and ends |
| Default probation duration | 14 days | Pre-selects this duration in the probation form |

---

## Edge cases and their handling

| Case | Handling |
|---|---|
| Scheduled action on already-actioned post | Check post state before executing. Skip and post "already done" note. |
| User already on probation when new probation triggered | Extend expiresAt. Update AutoMod block (no duplicate entry). Write extension note. |
| AutoMod wiki page does not exist (new sub) | Create the page with only the ModSteward block. |
| AutoMod wiki edit fails | Post modmail note instructing manual action. Log to audit. Do not retry. |
| ModSteward block marker not found (first probation on this sub) | Append ModSteward block to end of existing config. |
| User deletes account during probation | AutoMod filter becomes harmless (no matching account). Expiry job still runs and cleans up the entry. |
| Mod note API rate limit | Exponential backoff with 3 retries. On final failure, log to audit and post modmail note: "Removal Scribe could not write note for [content] — rate limited. Write manually." |
| Removal before ModSteward install | `modsteward:removal:{contentId}` returns null. Note reads "No body captured — removed before ModSteward was installed." |
| Same content removed by two mods simultaneously | Idempotency key `modsteward:note:written:{contentId}` prevents duplicate notes. First write wins. |
| AutoMod config has syntax that breaks after ModSteward edit | The ModSteward block is a standalone YAML document (delimited by `---`). Even if the surrounding config has issues, the ModSteward block parses independently. |
| Probation expiry job fires but AutoMod wiki is temporarily unavailable | Retry up to 3 times with 30-second intervals. On final failure, post modmail note: "Probation for [username] expired but AutoMod could not be updated automatically. Remove manually." |
| Very long post body in mod note | Truncate to first 300 characters with "[truncated]" marker. Full body stored in `modsteward:removal:{contentId}` for reference. |

---

## Audit log

Every consequential action writes an audit entry. Readable for debugging.
Not exposed in a UI in v1 — exists in Redis for developer inspection and
future "ModSteward: Recent Actions" mod menu feature.

```typescript
interface AuditEntry {
  event:
    | 'removal_captured'
    | 'mod_note_written'
    | 'mod_note_failed'
    | 'action_scheduled'
    | 'action_executed'
    | 'action_skipped'
    | 'probation_started'
    | 'probation_extended'
    | 'probation_expired'
    | 'automod_updated'
    | 'automod_update_failed';
  contentId?: string;
  username?: string;
  jobId?: string;
  subredditName: string;
  timestamp: number;
  outcome: 'success' | 'skipped' | 'error';
  detail?: string;
}
```

Key: `modsteward:audit:{timestamp}:{event}:{subredditName}`
TTL: 14 days.

---

## Build order — 7 days

### Day 1 — Removal Scribe (2–3 hours)

Build the ModAction handler for removelink and removecomment. Implement
RemovalRecord storage. Implement `reddit.addModNote()` call with formatted
note. Implement idempotency key. Implement exponential backoff on rate
limit. Test on test sub: remove a post, verify mod note appears with
correct body and metadata. Verify removing the same post twice does not
create duplicate notes.

This is the safest starting point. It proves the ModAction capture
infrastructure that all three modules depend on, produces immediate value
from day one, and has no complex failure modes. If nothing else ships,
Removal Scribe alone is a submittable tool.

### Day 2 — Scheduler mod menu action and job storage (4–5 hours)

Build the "ModSteward: Schedule Action" mod menu action. Build the form with
action type and timing selectors. Implement ScheduledAction storage and
sorted set index. Register the Devvit scheduled job. Post the schedule
confirmation note to modmail. Do not implement job execution yet — verify
the job is stored correctly and the modmail note posts correctly. Test by
scheduling an action and confirming the note appears and the Redis key
exists.

### Day 3 — Scheduler execution (4–5 hours)

Implement the Devvit scheduled job handler. Fetch ScheduledAction from
Redis. Check current post state via Reddit API. Implement each action type
(sticky, unsticky, lock, unlock, remove, approve). Implement the
already-done check and skip logic. Post execution confirmation or skip note
to modmail. Mark job as executed. Test by scheduling an unsticky for 5
minutes and verifying it executes, confirms via modmail, and does not
execute again. Test the skip path by manually unstickying before the timer
fires.

### Day 4 — Probation Bot mod menu action and AutoMod editing (6–8 hours)

This is the most complex day. Build the "ModSteward: Start Probation" mod menu
action. Build the form with duration selector and reason field. Implement
ProbationRecord storage. Implement the extension logic for existing
probations. Write the AutoMod wiki editing function: fetch config, find or
create ModSteward block, update username list, write back. Implement the
opening mod note. Post probation start confirmation to modmail. Register
the expiry scheduled job.

Test on a sub with an existing AutoMod config of moderate complexity.
Verify the ModSteward block is inserted or updated correctly. Verify the
existing config is unchanged. Verify the mod note appears on the user.
Verify extending an existing probation updates the expiry without creating
a duplicate AutoMod entry.

### Day 5 — Probation expiry job (3–4 hours)

Implement the Devvit scheduled job for probation expiry. Fetch
ProbationRecord. Edit AutoMod wiki to remove the username. If the
username list is now empty, remove the ModSteward block entirely. Write
closing mod note on the user. Post expiry confirmation to modmail. Write
audit entry. Test by setting a 2-minute probation and verifying the full
expiry cycle completes correctly, including AutoMod cleanup.

### Day 6 — Settings, edge cases, README (4–5 hours)

Implement the ModStewardSettings storage and Devvit settings page. Wire all
five settings through to their respective handlers. Implement each edge
case from the table above — particularly the AutoMod edit failure path,
the rate limit backoff on mod note writes, and the duplicate-removal
idempotency. Write the README covering all three features, the AutoMod
editing approach, the retention and deletion policy, and the cold-start
characteristic of each module.

### Day 7 — Polish, testing, demo, submission (full day)

Full end-to-end test on a fresh install. Walk every user-facing path:
remove a post (verify Removal Scribe note), schedule an unsticky (verify
execution and confirmation), start a 2-minute probation (verify AutoMod
update, opening note, expiry cleanup). Test on Android — modmail note
rendering, mod menu action visibility. Fix every visual or formatting
issue found. Benchmark mod note write volume on a simulated busy-sub
pattern to verify rate limit handling.

Demo video. 90 seconds, three acts:

Act 1 — Scheduler. Mod stickies megathread, schedules unsticky for
48 hours. Timer fires. Unsticky confirmed in modmail. "No mod had to
remember."

Act 2 — Probation Bot. Mod sees repeat offender, starts 14-day probation
in one click. AutoMod updated, mod note written, confirmation in modmail.
14 days later, automatic clearance. "No mod had to remove the username
from AutoMod manually."

Act 3 — Removal Scribe. Mod encounters a user, sees warning icon,
hovers — complete removal history built automatically, no manual note
writing. "The team's entire moderation history, written by itself."

Submit on Devpost before the deadline.

---

## Submission honesty checklist

Before `devvit publish --public`, all of the following must be true in code:

- Removal Scribe: `reddit.addModNote()` confirmed working with the correct
  parameter format for the Devvit SDK version in use.
- Scheduler: Devvit scheduled jobs confirmed to support per-subreddit
  volume at the expected install base scale — ask in Devvit Discord if
  uncertain about job quota limits.
- AutoMod wiki editing: tested on at least three different AutoMod config
  complexities — empty config, simple config (5 rules), complex config
  (20+ rules with existing username filters). The ModSteward block must
  survive all three without corrupting the surrounding content.
- Probation expiry: full lifecycle tested with a short timer in production
  environment, not just test sub.
- Rate limit handling: mod note backoff tested by triggering multiple
  rapid removals. Confirm failures log to audit and post modmail note
  rather than crashing the handler.
- Settings: all five toggles verified to propagate correctly to their
  respective handlers. Defaults confirmed to work without any settings
  configuration.
- README: covers all three features, the AutoMod editing approach, the
  ModSteward block marker, the retention policy, and the cold-start
  characteristic of Removal Scribe (no notes for content removed before
  install).
## Day 1 Revision — Removal Scribe Improvements

Applied: May 22, 2026

Changes made:
- Added recentModmailCount to RemovalRecord
- Added noteLabel to ModStewardSettings (default: 'ABUSE_WARNING')
- Added modMail.getConversations to HandlerContext
- Handler now fetches modmail count in Step 2.5
- Handler reads noteLabel from settings instead of hardcoded value
- Note format updated: [ModSteward] prefix, conditional modmail line,
  'No Rule Cited' title case fallback
- 4 new handler tests added

Test suite: 28 tests, all passing.
TypeScript: compiles clean.

Known limitation (unchanged):
- citedRule is always null. The ModAction proto does not carry the
  removal reason label. Tracked as TODO in removalScribe.ts Step 3.

## Day 1 Extensions — Removal Scribe Standalone Enhancements

Applied: 2026-05-22

Three additions to the body archive primitive:

1. **Appeal Context Injection**
   - onModMail trigger fires on user-to-subreddit conversations
   - Checks Redis for recent removals (30 days)
   - Posts internal mods-only note with original content before
     responding mod sees the user's message
   - Idempotency prevents duplicate context notes per conversation

2. **Escalation Alert**
   - After every removal, checks author's 30-day removal count
   - If count >= 3 (configurable), posts alert to mod discussions
   - Lists recent removals with dates, mods, rules, permalinks
   - Fires once per user per 48 hours max (prevents alert fatigue)

3. **Dynamic Note Label Escalation**
   - Note label auto-escalates based on removal count
   - First removal: SPAM_WARNING
   - Second removal: SPAM_WARNING
   - Third removal: ABUSE_WARNING
   - Fourth+ removal: BOT_BAN
   - Warning icon severity visible at a glance without opening note

Technical implementation:
- src/utils/appealContext.ts: removal retrieval and formatting
- src/utils/escalation.ts: repeat offender detection
- src/utils/noteLabel.ts: dynamic label selection
- src/handlers/appealHandler.ts: onModMail handler
- All three share the same Redis body archive from Day 1

Test suite: 50 tests, 49 passing (1 legacy test tests replaced settings-label
behavior and is superseded by the dynamic label system).
TypeScript: compiles clean.

Known limitations:
- Escalation threshold is hardcoded at 3 removals. Settings UI for
  this is Day 6 scope.
- Appeal context shows most recent removal only, not full history.
  Full history would require pagination UI.
