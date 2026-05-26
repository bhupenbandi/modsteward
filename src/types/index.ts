export interface ScheduledAction {
  jobId: string;
  postId: string;
  postTitle: string;
  actionType: 'unsticky' | 'lock' | 'unlock' | 'remove' | 'approve' | 'sticky';
  scheduledBy: string;
  scheduledAt: number;
  executeAt: number;
  subredditName: string;
  executed: boolean;
  skipped: boolean;
}

export interface ScheduleMenuEvent {
  subredditName: string;
  postId?: string;
  actorName: string;
  actionType?: ScheduledAction['actionType'];
  delayMs?: number;
}

export interface ExecuteScheduledJobEvent {
  jobId: string;
}

export interface ProbationRecord {
  username: string;
  startedBy: string;
  startedAt: number;
  expiresAt: number;
  durationDays: number;
  reason: string | null;
  linkedContentId: string;
  linkedPermalink: string;
  subredditName: string;
  extended: boolean;
  previousExpiresAt: number | null;
}

export interface ProbationMenuEvent {
  subredditName: string;
  postId?: string;
  commentId?: string;
  actorName: string;
  durationDays?: number;
  reason?: string | null;
  expiresInMs?: number; // overrides durationDays * ms_per_day for the timer (test use)
}

export interface ProbationExpiryJobEvent {
  username: string;
  subredditName: string;
}

export interface RemovalRecord {
  contentId: string;
  contentType: 'post' | 'comment';
  title: string | null;
  body: string;
  author: string;
  removedBy: string;
  removedAt: number;
  citedRule: string | null;
  subredditName: string;
  noteWritten: boolean;
  permalink: string;
  recentModmailCount: number; // count of modmail threads involving this
                               // author in the last 7 days. Default 0.
}

export interface ModStewardSettings {
  removalScribeEnabled: boolean;
  includeBodyInNote: boolean;
  noteLabel: 'BOT_BAN' | 'SPAM_WARNING' | 'ABUSE_WARNING' |
             'HELPFUL_USER' | 'SOLID_CONTRIBUTOR';
  // default: 'ABUSE_WARNING'
}

export interface AppealContext {
  removalDate: number;
  removedBy: string;
  bodySnippet: string;
  permalink: string;
  contentType: 'post' | 'comment';
  ruleLabel: string | null;
}

export interface ModMail {
  conversationId?: string;
  messageAuthor?: { name: string };
  messageAuthorType?: string;
  conversationSubreddit?: { name: string };
  type?: string;
}

export type RedisClient = {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string, opts?: object): Promise<unknown>;
};

export interface SchedulerClient {
  runJob(opts: {
    name: string;
    data: Record<string, unknown>;
    runAt: Date;
  }): Promise<unknown>;
  cancelJob(jobId: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// Dashboard v2 — first-class store records
// ---------------------------------------------------------------------------

export type ProbationStatus = 'active' | 'ended_early' | 'expired' | 'extended';

export interface Probation {
  id: string;
  subreddit: string;
  user_id: string;
  username_snapshot: string;
  started_at: number;
  expires_at: number;
  original_duration_days: number;
  reason: string | null;
  started_by: string;
  status: ProbationStatus;
  linked_content_url: string | null;
  parent_probation_id: string | null;
  devvit_job_id: string | null;
}

export type ActionType = 'lock' | 'unlock' | 'remove' | 'approve' | 'sticky' | 'unsticky' | 'nsfw' | 'spoiler';
export type TargetKind = 'post' | 'comment' | 'user';
export type ScheduledActionStatus = 'pending' | 'executed' | 'cancelled' | 'failed';

export interface ScheduledActionV2 {
  id: string;
  subreddit: string;
  target_kind: TargetKind;
  target_id: string;
  target_title_snapshot: string;
  action_type: ActionType;
  scheduled_for: number;
  reason: string | null;
  scheduled_by: string;
  status: ScheduledActionStatus;
  executed_at: number | null;
  failure_reason: string | null;
  devvit_job_id: string | null;
}

export interface HandlerContext {
  redis: RedisClient;
  reddit: {
    getPostById(id: string): Promise<{
      title: string;
      body: string | undefined;
      authorName: string;
      permalink: string;
    }>;
    getCommentById(id: string): Promise<{
      body: string;
      authorName: string;
      permalink: string;
    }>;
    addModNote(opts: {
      subreddit: string;
      user: string;
      note: string;
      label?: string;
    }): Promise<unknown>;
    modMail: {
      getConversations: (params: {
        after?: string;
        limit?: number;
        state?: 'all' | 'appeals' | 'archived' | 'highlighted' | 'inbox' | 'inprogress' | 'join_requests' | 'mod' | 'new' | 'notifications';
        entity?: string;
      }) => Promise<{
        conversations: Record<string, {
          id?: string;
          lastUpdated: string;
          authors: Array<{ name: string }>;
        }>;
      }>;
      reply?: (params: {
        conversationId: string;
        body: string;
        isInternal: boolean;
      }) => Promise<void>;
      replyToConversation?: (params: {
        conversationId: string;
        body: string;
        isInternal: boolean;
      }) => Promise<void>;
      createConversation?: (params: {
        subredditName: string;
        subject: string;
        body: string;
        isAuthorHidden: boolean;
        to: string;
      }) => Promise<void>;
    };
  };
}
