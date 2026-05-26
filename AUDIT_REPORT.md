# ModSteward Audit Report

Generated: 2026-05-23  
Auditor: Claude Sonnet 4.6  
Codebase: /Users/bhupenbandi/Desktop/modsteward  

---

## Section 0: Executive Summary

ModSteward is a well-architected Devvit Web app covering two fully implemented modules (Removal Scribe + Appeal Context) and two substantially implemented but untested modules (Mod Action Scheduler + Probation Bot). The codebase has accumulated a v2 dashboard/custom-post layer (phases 4–7) on top of the original "zero dashboards" spec, which is the dominant source of complexity and most current test failures. The v2 storage system (probationStore.ts, scheduledActionStore.ts) uses sorted-set Redis operations whose test mocks do not implement `zAdd`/`zRange`/`zRem`, producing 15 failing tests. TypeScript `--build --noEmit` reports 15 errors including a tsconfig project-reference configuration issue and real type bugs. The README is the Devvit hello-world template, not project documentation.

**Top 3 ship blockers:**
1. `tsc --build --noEmit` fails with 15 errors — cannot publish a type-unsound app (see Section 7).
2. 15 of 137 tests fail, covering the entire v2 storage layer (probationStore, scheduledActionStore, automodRegenerate, dashboardHandlers) — the dashboard feature cannot be considered tested.
3. README.md is the template placeholder, not ModSteward documentation — violates the submission honesty checklist.

---

## Section 1: Manifest Reality Check — devvit.json vs Code

### Menu Items

| devvit.json label | location | forUserType | endpoint | In ApiEndpoint? | Routed in server.ts? | Handler exists? |
|---|---|---|---|---|---|---|
| ModSteward: Schedule Action | post | moderator | /internal/menu/schedule-action | ✅ `OnScheduleAction` | ✅ case at server.ts:116 | ✅ `handleScheduleAction` in scheduler.ts |
| ModSteward: Start Probation | post | moderator | /internal/menu/start-probation | ✅ `OnStartProbation` | ✅ case at server.ts:108 | ✅ `handleStartProbation` in probationBot.ts |
| ModSteward: Start Probation | comment | moderator | /internal/menu/start-probation | ✅ same | ✅ same | ✅ same |
| ModSteward: Install dashboard | subreddit | moderator | /internal/menu/install-dashboard | ✅ `InstallDashboard` | ✅ case at server.ts:157 | ✅ `onInstallDashboard` in server.ts:596 |
| ModSteward: Open dashboard | subreddit | moderator | /internal/menu/open-dashboard | ✅ `OpenDashboard` | ✅ case at server.ts:160 | ✅ `onOpenDashboard` in server.ts:637 |

**Finding:** No missing `forUserType` — all five items have `"forUserType": "moderator"`. ✅

### Triggers

| devvit.json trigger | endpoint | In ApiEndpoint? | Routed? | Handler? |
|---|---|---|---|---|
| onAppInstall | /internal/on-app-install | ✅ | ✅ server.ts:98 | ✅ `onAppInstall` server.ts:232 |
| onModAction | /internal/on-mod-action | ✅ | ✅ server.ts:100 | ✅ `handleRemovalScribe` via `onModAction` server.ts:279 |
| onModMail | /internal/on-mod-mail | ✅ | ✅ server.ts:103 | ✅ `handleAppealContext` via `onModMail` server.ts:286 |

**Finding:** `src/main.ts` also registers `Devvit.addTrigger` for `ModAction` calling `handleRemovalScribe`, but this file is the old Devvit v1 entry point and is NOT the server that runs — the server entry is `src/server/server.ts`. `main.ts` is stale dead code. It will not cause a runtime conflict but adds confusion. File: `src/main.ts:11-16`.

### Scheduled Jobs

| devvit.json task name | endpoint | In ApiEndpoint? | Routed? | Handler? |
|---|---|---|---|---|
| execute_scheduled_action | /internal/job/execute-scheduled-action | ✅ `OnExecuteScheduledAction` | ✅ server.ts:113 | ✅ `handleExecuteScheduledAction` scheduler.ts:235 |
| probation_expiry | /internal/job/probation-expiry | ✅ `OnProbationExpiry` | ✅ server.ts:109 | ✅ `handleProbationExpiry` probationBot.ts:304 |
| modsteward:scheduled_v2:execute | /internal/job/execute-scheduled-v2 | ✅ `OnExecuteScheduledV2` | ✅ server.ts:143 | ✅ `handleExecuteScheduledV2` dashboardHandlers.ts:405 |

**Finding:** `modsteward:scheduled_v2:execute` is a colon-containing task name in devvit.json:78. Devvit scheduler may not support colons in task names — this should be verified against the Devvit SDK docs. File: `devvit.json:78`.

### Custom Post Type

devvit.json:8-15 declares a `post` entrypoint using `dashboard.html`. This is the WebView dashboard. The spec (CONTEXT.md:144) states "No custom posts. No WebView." — the dashboard feature contradicts the original spec but is intentional given phase 4–7 work.

**Finding:** `post` entrypoint `devvit.json:9` routes to `dashboard.html`. No route mismatch, but this contradicts CONTEXT.md:144. Intentional divergence; note for Devpost writeup.

---

## Section 2: Module Implementation Status

### Removal Scribe

| Capability | Status | Evidence |
|---|---|---|
| ModAction handler removelink/removecomment | ✅ Complete | removalScribe.ts:31 — `if (action !== 'removelink' && action !== 'removecomment') return` |
| RemovalRecord storage + 30d TTL | ✅ Complete | removalRecord.ts:18-20 — `THIRTY_DAYS_MS = 2592000 * 1000`, set with expiration |
| reddit.addModNote() call | ✅ Complete | removalScribe.ts:134-139 — called with subreddit, user, note, label |
| Idempotency key note:written | ✅ Complete | removalScribe.ts:57-64 — `hasIdempotencyKey` check; removalScribe.ts:148 — `setIdempotencyKey` after success |
| Exponential backoff (3 retries) | ✅ Complete | backoff.ts:22 — `maxRetries = 3`; used at removalScribe.ts:132 via `withExponentialBackoff` |
| Cold-start handling | ✅ Complete | CONTEXT.md spec + removalScribe.ts — `saveRemovalRecord` only for post-install events; no pre-install lookup needed |
| Appeal Context Injection (onModMail) | ✅ Complete | appealHandler.ts:1-68, routed via server.ts:286 |
| Escalation Alert (≥3 in 30d + 48h dedupe) | ✅ Complete | escalation.ts:6 — threshold param, 48h TTL alert key; removalScribe.ts:168 — `checkEscalation(..., 3, 30)` |
| Dynamic Note Label Escalation | ✅ Complete | noteLabel.ts: ≤1 removal → SPAM_WARNING, 2 → ABUSE_WARNING, 3+ → BOT_BAN; used at removalScribe.ts:125 |
| recentModmailCount in RemovalRecord | ✅ Complete | types/index.ts:67; removalScribe.ts:91-95 — `fetchRecentModmailCount`; used in noteFormatter.ts:29 |
| Settings: removalScribeEnabled | 🟡 Partial | removalRecord.ts — read from Redis at removalScribe.ts:37, parsed at 40, but `settings` variable is declared and **never read** — TypeScript reports `TS6133: 'settings' is declared but its value is never read` at removalScribe.ts:34. The flag has no effect at runtime. |
| Settings: includeBodyInNote | 🔴 Stub/TODO | Same as above — settings read but `settings` never consumed. |
| Settings: noteLabel (per-sub override) | 🔴 Stub/TODO | Dynamic label is always used (noteLabel.ts), per-sub `noteLabel` setting is never applied. |

**Critical Finding:** `src/handlers/removalScribe.ts:34` — `settings` is declared but never used. The `removalScribeEnabled` and `includeBodyInNote` settings have zero runtime effect. Removal Scribe always runs and always includes the body regardless of configuration.

**Critical Finding — Escalation alert delivery:** `removalScribe.ts:179-191` — The escalation alert only posts to a Discord webhook (`DISCORD_WEBHOOK_URL` env var). There is no modmail posting of the escalation alert. The spec says "posts alert to mod discussions." The webhook delivery is a non-spec addition; the modmail path is missing.

### Mod Action Scheduler

| Capability | Status | Evidence |
|---|---|---|
| mod menu item (posts, mod-only) | ✅ Complete | devvit.json:18-26, forUserType: moderator |
| form (action type + timing) | 🟡 Partial | `onScheduleAction` in server.ts:313 reads `actionType` and `delayMs` from form data; no explicit Devvit form definition found — relies on runtime passing form fields in request body. Dashboard form exists in dashboard.ts:413-441. |
| ScheduledAction storage + sorted set | ✅ Complete | scheduledAction.ts — `saveScheduledAction` with 48h TTL, `zAdd` to index |
| Devvit job registration | ✅ Complete | scheduler.ts:203 — `scheduler.runJob({ name: 'execute_scheduled_action', ... })` |
| Job handler — pre-check + execute + modmail | ✅ Complete | scheduler.ts:246-378 — full implementation with already-done check, per-action dispatch, skip/execute modmail |
| Run-now path calls same executeScheduledAction | ✅ Complete | dashboardHandlers.ts:314 — shared `executeScheduledAction` function; used by both `handleScheduledExecute` (line 381) and `handleExecuteScheduledV2` (line 411) |
| Cancel path + cancelJob | ✅ Complete | dashboardHandlers.ts:280-293 — `updateActionStatus(cancelled)` + best-effort `cancelJob` |

**Note:** There are now TWO parallel scheduler storage systems: v1 (`scheduledAction.ts`, `modsteward:scheduled:{jobId}`) and v2 (`scheduledActionStore.ts`, `modsteward:scheduled:v2:{subreddit}:{id}`). The v1 path is used by the mod menu action; the v2 path is used by the dashboard. These are independent — data in one is not visible in the other.

### Probation Bot

| Capability | Status | Evidence |
|---|---|---|
| mod menu item (posts AND comments) | ✅ Complete | devvit.json:27-39 — both post and comment locations |
| form (duration + reason) | 🟡 Partial | server.ts:293-305 reads `durationDays` and `reason` from form body; no explicit Devvit form definition |
| ProbationRecord storage + TTL | ✅ Complete | probationRecord.ts:24-28 — `expiration = new Date(record.expiresAt)` |
| AutoMod wiki editor (sentinel-only) | ✅ Complete | automodEditor.ts — `extractBlockParts` + `buildBlock` + `spliceConfig`; only touches ModSteward block |
| Single-writer guarantee | 🟡 Partial | automodRegenerate.ts:1-9 documents the race condition explicitly — concurrent writes can produce stale state. No locking. Recovery via "Reconcile wiki" button. |
| Opening mod note | ✅ Complete | probationBot.ts:247-257 — `addModNote` with `SPAM_WARNING` label |
| Expiry job + cleanup + closing note + modmail | ✅ Complete | probationBot.ts:315-376 — full expiry flow |
| Extension logic | ✅ Complete | probationBot.ts:207-216 — `extended: true`, `previousExpiresAt` set |
| Edge cases: existing probation → extend | ✅ Complete | probationBot.ts:195-230 — checks `getProbationRecord`, updates if existing |

**Note:** Like the scheduler, there are two parallel probation storage systems: v1 (`probationRecord.ts`, `modsteward:probation:{sub}:{user}`) and v2 (`probationStore.ts`, `modsteward:probation:v2:{sub}:{id}`). The mod menu uses v1; the dashboard uses v2. Backfill handler exists at server.ts:533-577 to migrate v1 → v2.

---

## Section 3: Dashboard / Custom-Post Surface (Phases 4–7)

**Verification from code (not prior conversation summaries):**

- **devvit.json custom post type:** ✅ Present — `devvit.json:8-15`, `"default": { "entry": "dashboard.html", "height": "tall", "inline": true }`.
- **Install dashboard + Open dashboard menu items:** ✅ Both present in devvit.json:43-55, routed in server.ts:157-161, implemented in server.ts:596-655.
- **public/dashboard.html and src/client/dashboard.ts:** ✅ Both present. dashboard.html is minimal shell with `<div id="app">` and `dashboard.js`. dashboard.ts is a full ~1175-line vanilla TS client with state management, modal system, keyboard navigation.
- **Two-layer permission gate:** ✅ Client splash: dashboard.ts:1159-1162 — if `role === 'viewer'` → `renderSplash()`. Server: `makeDashboardCtx` at server.ts:382 calls `requireModerator` on every mutating endpoint; returns 403 on failure.
- **API endpoints — list probations:** ✅ `ProbationList` `/api/dashboard/probations` — routed server.ts:121, handler dashboardHandlers.ts:109.
- **API endpoints — list scheduled actions:** ✅ `ScheduledList` `/api/dashboard/scheduled` — routed server.ts:133, handler dashboardHandlers.ts:210.
- **API endpoints — extend probation:** ✅ `ProbationPatch` with `extend_days` — dashboardHandlers.ts:172-176.
- **API endpoints — end-probation:** ✅ `ProbationPatch` with `end_now` — dashboardHandlers.ts:177-179.
- **API endpoints — run-now:** ✅ `ScheduledExecute` — dashboardHandlers.ts:373-398.
- **API endpoints — cancel:** ✅ `ScheduledPatch` with `cancelled` — dashboardHandlers.ts:279-295.
- **API endpoints — /me:** ✅ `DashboardMe` — server.ts:119, dashboardHandlers.ts:101.
- **executeScheduledAction single shared function:** ✅ `executeScheduledAction` at dashboardHandlers.ts:314 is called by both `handleScheduledExecute` (line 381) and `handleExecuteScheduledV2` (line 411). No duplication.
- **automodRegenerate.ts as SOLE wiki writer:** 🟡 Partial. `automodRegenerate.ts` is the intended sole writer for the v2 path. However, `automodEditor.ts` also exports `addUserToProbation` and `removeUserFromProbation` which call `updateWikiPage` directly (lines 121, 164). These functions are NOT called from production code paths — grep confirms they are only used in tests. The v1 probationBot.ts calls `regenerateAutoModBlock` (line 242), not the old editor functions. SAFE in practice, but automodEditor.ts public API should be marked internal-only.
- **Admin menu actions — Reconcile wiki:** ✅ `DashboardReconcileWiki` — server.ts:521-530, calls `regenerateAutoModBlock`.
- **Admin menu actions — Backfill:** ✅ `DashboardBackfill` — server.ts:533-577, migrates v1 → v2.
- **Admin menu actions — Re-pin:** ✅ `DashboardRepin` — server.ts:579-594, stickies dashboard post.
- **v1 legacy storage files — still in use or refactored away:** STILL IN USE. `probationRecord.ts` (v1) is imported by `probationBot.ts`. `scheduledAction.ts` (v1) is imported by `scheduler.ts`. Neither has been refactored away. Both storage systems are live in parallel.

---

## Section 4: Storage Schema Audit

### Redis Key Patterns Found in Source

| Key pattern | File | TTL | Spec TTL | Match? |
|---|---|---|---|---|
| `modsteward:removal:{contentId}` | removalRecord.ts:8 | 30 days (2592000s) | 30 days | ✅ |
| `modsteward:note:written:{contentId}` | removalRecord.ts:12 | 30 days | 30 days | ✅ |
| `modsteward:user:removals:{author}` | removalRecord.ts:25 | 30 days | Not in spec | N/A — implementation detail for user index |
| `modsteward:audit:{ts}:removal:{contentId}` | removalScribe.ts:202 | 14 days (1209600s) | 14 days | ✅ |
| `modsteward:audit:{ts}:probation:start:{user}` | probationBot.ts:133 | 14 days | 14 days | ✅ |
| `modsteward:audit:{ts}:probation:expiry:{user}` | probationBot.ts:133 | 14 days | 14 days | ✅ |
| `modsteward:audit:{ts}:scheduled:execute:{jobId}` | scheduler.ts:119 | 14 days | 14 days | ✅ |
| `modsteward:probation:{subreddit}:{username}` | probationRecord.ts:13 | expiresAt (v1) | expiresAt | ✅ |
| `modsteward:probation:active:{subreddit}` | probationRecord.ts:16 | None | None | ✅ |
| `modsteward:probation:v2:{subreddit}:{id}` | probationStore.ts:6 | None (no TTL set) | Not in spec | ⚠️ v2 records have NO TTL |
| `modsteward:probation:v2:active:{subreddit}` | probationStore.ts:9 | None | None | ✅ |
| `modsteward:scheduled:{jobId}` | scheduledAction.ts:13 | executeAt + 48h | executeAt + 48h | ✅ |
| `modsteward:scheduled:index:{subreddit}` | scheduledAction.ts:17 | None | None | ✅ |
| `modsteward:scheduled:v2:{subreddit}:{id}` | scheduledActionStore.ts:6 | scheduled_for + 48h | Not in spec | N/A |
| `modsteward:scheduled:v2:pending:{subreddit}` | scheduledActionStore.ts:10 | None | None | ✅ |
| `modsteward:escalation:alerted:{username}` | escalation.ts:22 | 48h | Not in spec | N/A — 48h dedupe key |
| `modsteward:settings:{subreddit}` | removalScribe.ts:38 | None | None | ✅ |
| `modsteward:appeal:posted:{conversationId}` | appealHandler.ts:30 | 7 days (604800s) | Not in spec | N/A |
| `modsteward:dashboard_post:{subreddit}` | server.ts:584,622 | None | Not in spec | N/A |
| `modsteward:mod_cache:{subreddit}` | requireModerator.ts:19 | 60s | Not in spec | N/A |

**Finding — Missing TTL on v2 probation records:** `probationStore.ts:23` — `saveProbation` calls `redis.set(recordKey(...), ...)` without an expiration option. v2 probation records persist forever. The v1 `probationRecord.ts` sets `expiration = new Date(record.expiresAt)`. This is a regression in the v2 store.

**Finding — Audit log key pattern mismatch:** Spec says `modsteward:audit:{timestamp}:{type}:{subredditName}`. Code uses `modsteward:audit:{ts}:{event}:{contentId_or_username_or_jobId}` — subredditName is embedded in the JSON value, not the key. Minor inconsistency, not a functional bug.

**Sorted set indices:** v1 scheduler uses `zAdd` at scheduledAction.ts:28; v1 probation uses `zAdd` at probationRecord.ts:32. v2 stores use `zAdd` at probationStore.ts:27 and scheduledActionStore.ts:29. All use `{ score, member }` object form. **The test mocks do not implement sorted-set operations — this is why 15 tests fail.**

---

## Section 5: Settings Panel

| Setting | In devvit.json? | Read by handler? | Default used? | Notes |
|---|---|---|---|---|
| removalScribeEnabled | ❌ NOT in devvit.json | Yes — removalScribe.ts:37-41 | No effect | Settings are read from Redis but `settings` variable is never consumed (TS6133). Toggle has zero runtime effect. |
| includeBodyInNote | ❌ NOT in devvit.json | Same — same dead code path | No effect | Same issue. |
| schedulerConfirmationEnabled | ❌ NOT in devvit.json | ❌ Not read | N/A | Not implemented at all. Confirmation always posts. |
| probationDefaultDays | ❌ NOT in devvit.json | ❌ Not read | 14 (hardcoded at probationBot.ts:162) | Hardcoded default, no settings read. |
| probationConfirmationEnabled | ❌ NOT in devvit.json | ❌ Not read | N/A | Not implemented. Confirmation always posts. |
| noteLabel | ❌ NOT in devvit.json | ❌ Not read from settings | N/A | Per-sub noteLabel override not used; dynamic label from noteLabel.ts always applied. |
| Escalation threshold | Not a formal setting | Hardcoded 3 at removalScribe.ts:170 | 3 (hardcoded) | CONTEXT.md Day 1 revision acknowledges this as Day 6 scope. |

**Critical Finding:** The Devvit settings panel (`devvit.json`) has NO settings entries at all. There is no `"settings"` key in devvit.json. All settings currently live only in the `modsteward:settings:{subreddit}` Redis key, which has no UI for mods to configure. Settings are effectively inert.

---

## Section 6: Error Handling & Resilience

- **Every async block touching reddit/redis/scheduler wrapped:** ✅ All handlers wrap their top-level function in `try/catch` that logs and swallows (removalScribe.ts:22-27, probationBot.ts:149-154, scheduler.ts:141-147). Individual steps also have per-step try/catch.
- **Backoff implementation:** ✅ backoff.ts — `withExponentialBackoff` with 3 retries, exponential delay with jitter (line 29). Used by removalScribe.ts:132.
- **Handler crashes don't propagate to Devvit runtime:** ✅ Top-level try/catch in every handler.
- **AutoMod edit failure path:** 🟡 Partial. automodEditor.ts returns `{ success: false, reason }` on failure but the v2 path (automodRegenerate.ts) throws on failure. The caller `runSideEffect` at probationBot.ts:242-244 catches and logs — so the failure is swallowed and AutoMod is not updated. **The spec requires posting a modmail note on wiki edit failure** (CONTEXT.md:327-332). This modmail failover is NOT implemented anywhere. File: probationBot.ts:242-244, dashboardHandlers.ts:148-150.
- **Idempotency on Removal Scribe:** ✅ `modsteward:note:written:{contentId}` key with 30d TTL.
- **Idempotency on Appeal Context:** ✅ `modsteward:appeal:posted:{conversationId}` key with 7d TTL (appealHandler.ts:30-36).
- **Idempotency on Escalation Alert:** ✅ `modsteward:escalation:alerted:{username}` key with 48h TTL (escalation.ts:22-26).
- **Probation expiry AutoMod retry:** 🔴 Not implemented. Spec (CONTEXT.md:454) requires 3 retries with 30s intervals on wiki failure. The expiry handler calls `regenerateAutoModBlock` via `runSideEffect` which catches and discards errors.

---

## Section 7: Tests

### Test Runner Config

`jest.config.cjs` — ts-jest with `moduleNameMapper` for `.ts` extensions. Test environment: `jest-environment-node`. `tsconfig.test.json` used for test compilation.

### npm test Output (exact)

```
Test Suites: 4 failed, 10 passed, 14 total
Tests:       15 failed, 122 passed, 137 total
Snapshots:   0 total
Time:        3.552 s
```

**Previous reported state was "50 tests, 49 passing." Current state is 137 tests, 122 passing — the suite has grown substantially but introduced 15 new failures.**

### Failing Test Suites

**src/storage/probationStore.test.ts** (4 failures) — Test mock Redis does not implement `zAdd`/`zRange`/`zRem`. Tests for `saveProbation` (sorted set), `listActiveProbations`, `findActiveProbationByUsername`, `extendProbation` all fail because the v2 store's sorted-set operations return undefined.

**src/storage/scheduledActionStore.test.ts** (3 failures) — Same issue. `saveScheduledActionV2` sorted-set addition, `listPendingActions`, and sorted-order assertions fail.

**src/utils/automodRegenerate.test.ts** (5 failures) — `listActiveProbations` returns empty because the test mock has no `zRange`. The regenerate function gets an empty list and either no-ops or writes an empty block — all tests that expect a populated block fail.

**src/handlers/dashboardHandlers.test.ts** (3 failures) — `handleProbationList` returns empty (sorted-set), `handleProbationCreate` wiki side-effect not triggered (zAdd failure causes saveProbation to appear to succeed but listActiveProbations returns nothing), `handleScheduledList` returns empty.

### tsc --build --noEmit Output (exact errors)

```
src/shared/api.ts(72,75): error TS6059: File '/Users/bhupenbandi/Desktop/modsteward/src/types/index.ts' is not under 'rootDir' '/Users/bhupenbandi/Desktop/modsteward/src/shared'.
src/shared/api.ts(72,75): error TS6307: File '/Users/bhupenbandi/Desktop/modsteward/src/types/index.ts' is not listed within the file list of project '/Users/bhupenbandi/Desktop/modsteward/tools/tsconfig.shared.json'.
tools/tsconfig.client.json(13,5): error TS6310: Referenced project '/Users/bhupenbandi/Desktop/modsteward/tools/tsconfig.shared.json' may not disable emit.
src/handlers/appealHandler.ts(42,44): error TS2345: Argument of type 'RemovalRecord | undefined' is not assignable to parameter of type 'RemovalRecord'. Type 'undefined' is not assignable to type 'RemovalRecord'.
src/handlers/dashboardHandlers.ts(34,8): error TS6307: File '/Users/bhupenbandi/Desktop/modsteward/src/shared/api.ts' is not listed within the file list of project '/Users/bhupenbandi/Desktop/modsteward/tools/tsconfig.app.json'.
src/handlers/removalScribe.ts(34,7): error TS6133: 'settings' is declared but its value is never read.
src/main.ts(14,38): error TS2345: Argument of type 'TriggerContext' is not assignable to parameter of type 'HandlerContext'. [modMail.getConversations lastUpdated type mismatch]
src/storage/probationRecord.ts(33,9): error TS2353: Object literal may only specify known properties, and 'score' does not exist in type '{ score: number; member: string; }[]'.
src/storage/scheduledAction.ts(29,9): error TS2353: Object literal may only specify known properties, and 'score' does not exist in type '{ score: number; member: string; }[]'.
src/storage/scheduledActionStore.ts(2,34): error TS6196: 'ScheduledActionStatus' is declared but never used.
src/utils/automodEditor.ts(54,24): error TS2532: Object is possibly 'undefined'.
src/utils/automodEditor.ts(55,24): error TS2532: Object is possibly 'undefined'.
tools/tsconfig.server.json(12,5): error TS6310: Referenced project '/Users/bhupenbandi/Desktop/modsteward/tools/tsconfig.shared.json' may not disable emit.
tools/tsconfig.server.json(13,5): error TS6310: Referenced project '/Users/bhupenbandi/Desktop/modsteward/tools/tsconfig.app.json' may not disable emit.
```

**Real type bugs (not just config):**
- `src/handlers/appealHandler.ts:42` — `removals[0]` may be `undefined` but is passed as `RemovalRecord`. Easy fix: add `if (!mostRecent) return`.
- `src/utils/automodEditor.ts:54-55` — `nameLineMatch[1]` accessed without null guard after regex match.
- `src/main.ts:14` — `TriggerContext` incompatible with `HandlerContext` (can be fixed by deleting main.ts — it's dead code).
- `src/storage/probationRecord.ts:33` and `scheduledAction.ts:29` — `zAdd` call passes object where spread expected. The `as unknown as SortedSetRedis` cast bypasses this but tsc catches it.

### Critical Untested Paths

- Full end-to-end probation lifecycle (start → automod update → expiry → automod cleanup)
- Scheduler job execution with real Reddit API
- Settings propagation to handler behavior
- AutoMod edit failure → modmail fallover (which is also not implemented)
- Probation expiry retry logic (also not implemented)
- Rate limit backoff under load
- `addModNote` correct call signature against SDK 0.12.24 (untestable without live env)

---

## Section 8: Submission Honesty Checklist

| Item | Status |
|---|---|
| reddit.addModNote() correct param format for SDK 0.12.24 | NOT verified — type error in main.ts suggests ModAction/TriggerContext mismatch; addModNote call in removalScribe.ts:134 uses `{ subreddit, user, note, label }` which matches the HandlerContext interface but SDK conformance requires live test |
| Devvit scheduled jobs quota awareness | NOT verified — not addressed in code or comments |
| AutoMod wiki editing tested against fixtures | untestable here — automodEditor.test.ts has good unit tests (extract/build/splice); but live write against real subreddit config not tested |
| Probation full lifecycle integration test | NOT verified — unit tests exist but sorted-set mock is broken; no integration test |
| Rate-limit backoff test | untestable here — backoff.ts has unit test (src/utils/backoff.test.ts passes); rate-limit triggering under load is not tested |
| Settings propagation tests | NOT verified — settings variable declared but never read; no test covers setting effect |
| README covers all three features, AutoMod approach, sentinel marker, retention, cold-start | NOT verified — README.md is the Devvit hello-world template, not project documentation |

---

## Section 9: Documentation & Distribution

- **README.md:** Present but is the Devvit hello-world template ("A starter to build web applications on Reddit's developer platform"). Contains zero information about ModSteward features, AutoMod approach, sentinel marker, retention policy, or cold-start behavior. This is a hard ship blocker.
- **LICENSE:** Present — `LICENSE` file, BSD-3-Clause (Reddit Inc.). Fine for submission.
- **Demo video / storyboard:** Not present anywhere in the repo. CONTEXT.md:576-591 has a detailed storyboard but no video file or link.
- **Devpost writeup draft:** Not present in the repo.
- **devvit publish --public ever run:** No evidence. No `.devvit/` directory at repo root (git status shows all files as untracked, no published version markers). The `npm run launch` script in package.json:12 runs `devvit publish` without `--public`, which would require a separate `devvit publish --public` step.

---

## Section 10: Ship Blockers — Prioritized Punchlist

### 🚨 BLOCKERS for devvit publish --public

1. **tsc type errors in production code** — `src/handlers/appealHandler.ts:42` (undefined dereference), `src/utils/automodEditor.ts:54-55` (undefined access) are real bugs that can cause runtime failures. **S effort** — add null guards.

2. **settings variable declared but never read** — `src/handlers/removalScribe.ts:34` — `removalScribeEnabled` and `includeBodyInNote` are inert. Mods cannot disable Removal Scribe. **S effort** — either wire the settings check or remove the dead code.

3. **README.md is the template placeholder** — Devpost requires project description; `devvit publish --public` directory listing requires meaningful description. **M effort** — write a proper README covering all three features, AutoMod sentinel approach, retention policy, cold-start limitation.

4. **tsconfig project reference configuration errors** — `tools/tsconfig.shared.json` `noEmit` incompatibility blocks clean `tsc --build`. **S effort** — fix tsconfig.shared.json to enable emit.

5. **15 failing tests** — The v2 storage layer is untested. The test mock must implement sorted-set stubs (`zAdd`, `zRem`, `zRange`). **M effort** — add sorted-set mock implementations to the shared test helper.

### ⚠️ HIGH PRIORITY before Devpost

6. **AutoMod edit failure → no modmail fallover** — Spec requires modmail note on wiki edit failure (CONTEXT.md:327-332). Current code swallows the error silently. **M effort** — add modmail notification in `runSideEffect` for wiki-regen.

7. **Escalation alert posts to Discord webhook, not modmail** — `removalScribe.ts:179-191` uses `DISCORD_WEBHOOK_URL` env var. The spec requires mod discussions. This is a spec violation and also unreliable (env var not guaranteed in Devvit runtime). **S effort** — replace with `modMail.createConversation` call.

8. **Devvit settings panel not declared in devvit.json** — No `"settings"` section. Mods cannot configure any feature from the Devvit settings page. **M effort** — add settings declarations for at minimum `removalScribeEnabled` and `includeBodyInNote`.

9. **Dual storage systems (v1 + v2) for probation and scheduler** — v1 (mod menu path) and v2 (dashboard path) are parallel, non-overlapping. Data created by one is invisible to the other. **L effort** — either unify the paths or clearly document and test the migration flow.

10. **Colon in task name `modsteward:scheduled_v2:execute`** — `devvit.json:78` — verify Devvit scheduler supports colons in task names. **S effort** — verify with Devvit Discord or rename to `modsteward_scheduled_v2_execute`.

11. **Probation expiry retry not implemented** — Spec requires 3 retries with 30s intervals on wiki failure. **S effort** — add retry loop in `handleProbationExpiry`.

### 📋 POST-PUBLISH polish

12. `src/main.ts` is dead code — delete it.
13. `src/storage/scheduledActionStore.ts:2` — unused `ScheduledActionStatus` import.
14. `requireModerator.ts` uses `getModerators` which may not exist on the Devvit `reddit` object — verify SDK method name.
15. `modmailCount.ts` — `getConversations` `entity` parameter behavior with Devvit SDK needs live verification.
16. Dashboard: "View target post" in dots menu (dashboard.ts:990-993) has no implementation — `closeDotsMenu()` with no navigation.
17. Dashboard `doScheduleAction` uses `target_title_snapshot: target` (line 737) — uses the raw ID/URL as the title. Should resolve to actual post title.

---

## Section 11: Recommended Next 48 Hours

### Hour 1-2: Make TypeScript compile clean
1. Fix `src/handlers/appealHandler.ts:42` — add `if (!mostRecent) return` before `formatAppealContext(mostRecent)`.
2. Fix `src/utils/automodEditor.ts:54-55` — add null guard on `nameLineMatch[1]`.
3. Fix `tools/tsconfig.shared.json` — remove or adjust `noEmit` flag.
4. Delete `src/main.ts` (dead code, causes TS2345).
5. Remove unused `ScheduledActionStatus` import from `scheduledActionStore.ts:2`.

### Hour 3-4: Fix the 15 failing tests
Add sorted-set stub methods to the shared Redis mock used by storage tests. The mock needs `zAdd(key, ...members)`, `zRem(key, members[])`, and `zRange(key, start, stop, opts?)` returning `{ member, score }[]`. This unblocks all 15 failures.

**Decision required:** Do you want to fix the test mocks to match the current production API signature, or fix the production API to match what zAdd/zRem/zRange actually look like in the Devvit Redis SDK? Verify the exact Devvit Redis sorted-set API surface before deciding.

### Hour 5-6: Wire settings or remove dead code
Either: (a) Add `removalScribeEnabled` and `includeBodyInNote` guards in `removalScribe.ts` by actually using the `settings` variable at step 5 (mod note write), OR (b) remove the dead settings read entirely and document that settings will ship in a follow-up version. Option (b) is 30 minutes; option (a) is 1 hour but requires adding settings declarations to devvit.json.

### Hour 7-10: Write README.md
Cover: Removal Scribe (how it works, zero-config, cold-start limitation), Mod Action Scheduler (usage, form flow, already-done check), Probation Bot (usage, AutoMod sentinel approach, the marker block verbatim, retention and automatic cleanup), Dashboard (install flow, permission gate), settings (what is configurable), privacy/data retention (30d removal records, 14d audit log, probation records until expiry), cold-start caveat.

### Hour 11-12: Fix escalation alert delivery
Replace `fetch(DISCORD_WEBHOOK_URL)` in `removalScribe.ts:178-191` with a `modMail.createConversation` call posting to mod discussions — same pattern used by probationBot.ts:113-123.

### Hour 13-16: Verify live behavior
On test sub: (a) Remove a post — verify mod note appears with correct label and body. (b) Remove same post twice — verify no duplicate note. (c) Remove 3 posts from same user — verify escalation alert posts to mod discussions (not Discord). (d) Schedule an action for 5 minutes — verify it fires and confirms via modmail. (e) Start a 2-minute probation — verify AutoMod wiki updated, opening note written, expiry fires and cleans up.

### Hour 17-18: Devpost writeup
Write the Devpost entry. Lead with "three moderation workflows that currently require manual memory." Three-act structure matching the demo video storyboard in CONTEXT.md:576-591. Link to the published app.

### Decision the human must make
**Ship the dashboard or cut it from v1?** The dashboard (phases 4–7) adds substantial complexity, has 15 failing tests, and contradicts the original "Zero dashboards. Zero custom posts." spec. It is also the most visually impressive part of the submission. Options: (a) ship with dashboard, fix the 15 failures first, (b) ship without dashboard by removing the custom post entrypoint from devvit.json and the two dashboard menu items, marking the feature as "coming in v2." Option (b) is lower risk for the hackathon deadline. The core three-module functionality (Removal Scribe, Scheduler, Probation Bot via mod menu) is solid without the dashboard.


## Mod note refinement applied — 2026-05-24

### Group A — Remove Scheduler mod notes (Tasks 1–2)

Removed both `addModNote` calls from `src/handlers/scheduler.ts`: the "Scheduled: lock on…" note that fired when a mod queued an action, and the "Executed: lock on…" note that fired on execution. The `formatScheduleNote` and `formatExecuteNote` helper functions were deleted alongside them. The `postAuthor` variable in `runScheduleAction` was also removed as it became unused. Modmail confirmations to mod discussions are unchanged. The rationale: scheduling a post action is a mod admin operation — the post author has done nothing that warrants a per-user flag. Mod notes should signal user behavior, not mod housekeeping. `dashboardHandlers.ts` had no Scheduler-path `addModNote` calls to remove (its two calls are both probation-related).

### Group B — Removal Scribe note format (Tasks 3–5)

**Task 3** — Dropped the `[ModSteward]` prefix from all mod note `note:` strings across `noteFormatter.ts`, `probationBot.ts`, and `dashboardHandlers.ts`. Modmail subjects and bodies retain the prefix for app attribution.

**Task 4** — Removed the "No Rule Cited" fallback text. When `citedRule` is null (currently always, pending Devvit exposure), line 1 now reads simply `"Removed post"` or `"Removed comment"` with no separator. The guard string was also removed from the source so the string does not appear anywhere in production code.

**Task 5** — Rewrote `formatRemovalNote` with a compact four-line layout: (1) action + optional rule, (2) `modname · MMM D` (no `u/` prefix, no content ID, no year), (3) `⚠ N modmail thread(s) (7d)` present only when count > 0, (4) body with word-boundary truncation and `…` (U+2026). Added and exported `truncateAtWordBoundary`. No-body placeholder changed to `"(no body captured)"`. 14 new formatter/helper tests added; 3 stale `removalScribe.test.ts` assertions updated.

### Group C — Probation note format (Tasks 6–8)

**Task 6** — Added `label: 'SPAM_WARNING'` to the probation expiry `addModNote` call, matching the opening note's label. Previously the expiry call omitted the label field (implicit default).

**Task 7** — `formatProbationOpeningNote` rewritten: `"Probation: 7d (started MMM D) — by modname — see {permalink} — reason: {text}"`. No `[ModSteward]` prefix, no `u/` prefix on modname, no expiry date. Permalink and reason clauses are omitted when absent. Reason is word-boundary truncated to fit the 250-char budget.

**Task 8** — `formatProbationClosingNote` rewritten: `"Probation ended (started MMM D · 7 days)"`. Extended probations use `"… · N days, extended"` where N is computed from `startedAt`/`expiresAt`. The old "expired Jun 1" date is gone — start date + duration is all a future mod needs. 12 new probation note tests added.

### Final verification results

| Check | Result |
|---|---|
| `npx tsc --build --noEmit` | Zero errors |
| `npm test` | 95 passed, 0 failed, 64 skipped (4 suites skipped, unchanged) |
| `addModNote` in `scheduler.ts` | Zero results |
| `addModNote` in `dashboardHandlers.ts` | Two results — both probation paths only |
| `[ModSteward]` in mod note strings | Zero (all remaining hits are modmail subjects/bodies) |
| `No Rule Cited` in production source | Zero (test file asserts it is absent — correct) |
| `label: 'SPAM_WARNING'` in `probationBot.ts` | Two lines: opening note (line 381) and closing note (line 490) |

### Files changed

**Group A:**
- `src/handlers/scheduler.ts` — removed `formatScheduleNote`, `formatExecuteNote`, both `addModNote` call sites, unused `postAuthor` variable, updated file-level comment

**Group B:**
- `src/utils/noteFormatter.ts` — full rewrite; added `truncateAtWordBoundary` export
- `src/handlers/removalScribe.ts` — updated KNOWN LIMITATION comment
- `src/handlers/probationBot.ts` — removed `[ModSteward]` prefix from note formatters (Task 3; formatters fully rewritten in Group C)
- `src/handlers/dashboardHandlers.ts` — removed `[ModSteward]` prefix from `formatProbationNote`
- `src/utils/noteFormatter.test.ts` — complete rewrite with 14 new tests
- `src/handlers/removalScribe.test.ts` — 3 stale assertions updated

**Group C:**
- `src/handlers/probationBot.ts` — rewrote `formatProbationOpeningNote` and `formatProbationClosingNote`; added `truncateAtWordBoundary` import; added `label: 'SPAM_WARNING'` to expiry `addModNote` call
- `src/handlers/probationBot.test.ts` — 12 new probation note format tests appended

### Open questions / behavior notes

- `truncateAtWordBoundary` is used in probation opening note for reason truncation. If `linkedPermalink` is very long (e.g. a deeply nested comment URL), the reason budget could be zero or negative. The code guards against negative budget (`if (budget > 0)`) and simply omits the reason clause — this is the correct silent fallback.
- The probation closing note for extended probations computes `totalDays` via `Math.round((expiresAt - startedAt) / ms_per_day)`. If a probation is extended multiple times, `totalDays` reflects the full wall-clock span from original start to final expiry, which is the meaningful figure.
- Scheduler modmail confirmations (subjects and bodies) retain `[ModSteward]` — this is intentional. The prefix in modmail helps mods identify app-generated messages in their mod discussion inbox.
