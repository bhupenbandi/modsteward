export type InitResponse = {
  type: "init";
  postId: string;
  count: number;
  username: string;
};

export type IncrementResponse = {
  type: "increment";
  postId: string;
  count: number;
};

export type IncrementRequest = {
  amount: number;
};

export type DecrementResponse = {
  type: "decrement";
  postId: string;
  count: number;
};

export type DecrementRequest = {
  amount: number;
};

export const ApiEndpoint = {
  Init: "/api/init",
  Increment: "/api/increment",
  Decrement: "/api/decrement",
  OnAppInstall: "/internal/on-app-install",
  OnModAction: "/internal/on-mod-action",
  OnModMail: "/internal/on-mod-mail",
  OnStartProbation: "/internal/menu/start-probation",
  OnProbationExpiry: "/internal/job/probation-expiry",
  OnScheduleAction: "/internal/menu/schedule-action",
  OnExecuteScheduledAction: "/internal/job/execute-scheduled-action",
  // Dashboard v2
  DashboardMe: "/api/dashboard/me",
  ProbationList: "/api/dashboard/probations",
  ProbationCreate: "/api/dashboard/probations/create",
  ProbationPatch: "/api/dashboard/probations/patch",
  ScheduledList: "/api/dashboard/scheduled",
  ScheduledCreate: "/api/dashboard/scheduled/create",
  ScheduledPatch: "/api/dashboard/scheduled/patch",
  ScheduledExecute: "/api/dashboard/scheduled/execute",
  OnExecuteScheduledV2: "/internal/job/execute-scheduled-v2",
  // Dashboard surface
  InstallDashboard: "/internal/menu/install-dashboard",
  OpenDashboard: "/internal/menu/open-dashboard",
  DashboardInit: "/api/dashboard/init",
  DashboardReconcileWiki: "/api/dashboard/admin/reconcile-wiki",
  DashboardBackfill: "/api/dashboard/admin/backfill",
  DashboardRepin: "/api/dashboard/admin/repin",
} as const;

export type ApiEndpoint = (typeof ApiEndpoint)[keyof typeof ApiEndpoint];

// ---------------------------------------------------------------------------
// Dashboard v2 — shared result envelope
// ---------------------------------------------------------------------------

export type DashboardOk<T> = { ok: true; data: T };
export type DashboardErr = { ok: false; error: { code: string; message: string } };
export type DashboardResult<T> = DashboardOk<T> | DashboardErr;

// ---------------------------------------------------------------------------
// Dashboard v2 — request / response types
// ---------------------------------------------------------------------------

import type { Probation, ScheduledActionV2, TargetKind, ActionType } from '../types/index.ts';

export type MeResponse = DashboardResult<{ role: 'moderator' | 'viewer' }>;

export type ProbationListResponse = DashboardResult<{ probations: Probation[] }>;

export type ProbationCreateRequest = {
  subreddit: string;
  user_id: string;
  username_snapshot: string;
  duration_days: number;
  reason?: string;
  linked_content_url?: string;
};
export type ProbationCreateResponse = DashboardResult<{ probation: Probation }>;

export type ProbationPatchRequest =
  | { subreddit: string; id: string; extend_days: number }
  | { subreddit: string; id: string; end_now: true };
export type ProbationPatchResponse = DashboardResult<{ probation: Probation }>;

export type ScheduledListResponse = DashboardResult<{ actions: ScheduledActionV2[] }>;

export type ScheduledCreateRequest = {
  subreddit: string;
  target_kind: TargetKind;
  target_id: string;
  target_title_snapshot: string;
  action_type: ActionType;
  scheduled_for: number;
  reason?: string;
};
export type ScheduledCreateResponse = DashboardResult<{ action: ScheduledActionV2 }>;

export type ScheduledPatchRequest =
  | { subreddit: string; id: string; scheduled_for: number }
  | { subreddit: string; id: string; cancelled: true };
export type ScheduledPatchResponse = DashboardResult<{ action: ScheduledActionV2 }>;

export type ScheduledExecuteRequest = { subreddit: string; id: string };
export type ScheduledExecuteResponse = DashboardResult<{ action: ScheduledActionV2 }>;

export type DashboardInitResponse = DashboardResult<{ subreddit: string; username: string; role: 'moderator' | 'viewer' }>;
export type AdminReconcileResponse = DashboardResult<{ message: string }>;
export type AdminBackfillResult = { username: string; action: 'created' | 'skipped' };
export type AdminBackfillResponse = DashboardResult<{ results: AdminBackfillResult[]; dryRun: boolean }>;
export type AdminRepinResponse = DashboardResult<{ message: string }>;
export type ExtendProbationRequest = { subreddit: string; id: string; extend_days: number };
export type ExtendProbationResponse = DashboardResult<{ probation: Probation }>;
