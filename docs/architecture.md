# ModSteward — Architecture Overview

ModSteward is a Devvit app that runs on Reddit's developer platform. It consists of three production modules and a v1.1 dashboard that is built but not yet exposed to users.

## Runtime model

Devvit apps are serverless. Each incoming event (mod action, modmail, scheduler job, menu click) instantiates a fresh handler. Shared state lives entirely in Redis. There is no long-running process.

## Modules

### 1. Removal Scribe (`src/handlers/removalScribe.ts`)

**Trigger:** every `removelink` / `removecomment` mod action via `onModAction`.

**What it does:**

1. Checks a per-content idempotency key in Redis to avoid duplicates.
2. Fetches the removed post or comment body from Reddit.
3. Saves a `RemovalRecord` to Redis (30-day TTL, keyed by content ID; also updates a per-user index key).
4. Determines a severity label (`SPAM_WARNING` → `ABUSE_WARNING` → `BOT_BAN`) based on how many prior removals the user has in the last 30 days.
5. Writes a formatted mod note via `reddit.addModNote`.
6. Checks an escalation threshold (3 removals in 30 days). If crossed, opens a mod-discussion modmail and sets a 48-hour dedup key to avoid spam.
7. Writes an audit entry to Redis (14-day TTL).

**Key utilities:** `noteLabel.ts`, `escalation.ts`, `appealContext.ts`, `noteFormatter.ts`, `backoff.ts`, `modmailCount.ts`

---

### 2. Probation Bot (`src/handlers/probationBot.ts`)

**Triggers:**
- Mod menu items (post/comment context menus) → `handleStartProbation`
- `probation_expiry` Devvit scheduler job → `handleProbationExpiry`

**What it does (start):**

1. Resolves the target username from the linked post or comment.
2. Saves a `ProbationRecord` (v1, Redis, TTL = expiry date) and a `Probation` entry (v2 sorted set, score = expiry timestamp).
3. Regenerates the AutoMod wiki sentinel block via `automodRegenerate.ts` — the *only* writer to that block. On failure, retries up to 3 times then posts a failover modmail to mod discussions.
4. Writes an opening mod note, registers a `probation_expiry` scheduler job, and posts a summary to mod discussions.

**What it does (expiry):**

1. Fetches the `ProbationRecord` from Redis.
2. Expires all active v2 records for the user in Redis (so the regen produces an empty list).
3. Regenerates the AutoMod sentinel block (same retry + failover path as start).
4. Writes a closing mod note, posts an expiry summary to mod discussions, and removes the v1 record.

**Single-writer rule:** `automodRegenerate.ts` is the exclusive writer to the AutoMod sentinel block. `automodEditor.ts` exports `addUserToProbation`/`removeUserFromProbation` for the v2 dashboard path only — do not call them from v1 handlers.

---

### 3. Scheduled Actions (`src/handlers/scheduler.ts`)

**Triggers:**
- Mod menu items (post context) → `handleScheduleAction`
- `execute_scheduled_action` Devvit scheduler job → `handleExecuteScheduledAction`

**What it does:**

1. On schedule: resolves the post title, saves a `ScheduledAction` to Redis, registers a Devvit scheduler job, and posts a confirmation to mod discussions.
2. On execute: re-fetches the post's current state, skips if the action is already done, otherwise executes lock/unlock/remove/approve/sticky/unsticky via Post instance methods. Marks the action executed in Redis and posts a confirmation.

---

### 4. Appeal Context (`src/handlers/appealHandler.ts`)

**Trigger:** every incoming modmail via `onModMail`.

**What it does:**

Filters to user-initiated conversations only. If the messaging user has a `RemovalRecord` in Redis from the last 30 days, replies to the conversation with an internal modmail note summarising the most recent removal — giving mods immediate context when users appeal.

---

## Shared storage

All Redis keys are **not** prefixed with the subreddit name at the top level (Devvit Redis is already partitioned by subreddit). Key patterns:

| Key pattern | Contents | TTL |
|---|---|---|
| `modsteward:removal:<contentId>` | `RemovalRecord` JSON | 30 days |
| `modsteward:note:written:<contentId>` | idempotency sentinel | 30 days |
| `modsteward:user:removals:<username>` | JSON array of content IDs | 30 days |
| `modsteward:escalation:alerted:<username>` | escalation dedup sentinel | 48 hours |
| `modsteward:probation:<subreddit>:<username>` | v1 `ProbationRecord` JSON | until expiry |
| `modsteward:probation:active:<subreddit>` | sorted set (score = expiry ms) | none |
| `modsteward:probation:v2:<subreddit>:<id>` | v2 `Probation` JSON | none |
| `modsteward:probation:v2:active:<subreddit>` | v2 sorted set (score = expiry ms) | none |
| `modsteward:scheduled:<jobId>` | v1 `ScheduledAction` JSON | 48h post-execute |
| `modsteward:appeal:posted:<conversationId>` | appeal idempotency sentinel | 7 days |
| `modsteward:audit:<ts>:<event>:<id>` | audit log JSON | 14 days |

## Dashboard (v1.1, not yet live)

The dashboard is fully built (`src/client/dashboard.ts`, `src/handlers/dashboardHandlers.ts`, `public/dashboard.html`) and the API contract is at `docs/dashboard-v1.1.json.txt`. It is not currently exposed in `devvit.json`. See `docs/v1.1-roadmap.md` for what remains to ship it.
