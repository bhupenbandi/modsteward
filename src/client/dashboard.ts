import type { Probation, ScheduledActionV2, ActionType } from '../types/index.ts';
import {
  ApiEndpoint,
  type DashboardResult,
  type DashboardInitResponse,
  type ProbationListResponse,
  type ProbationCreateResponse,
  type ProbationPatchResponse,
  type ScheduledListResponse,
  type ScheduledCreateResponse,
  type ScheduledPatchResponse,
  type ScheduledExecuteResponse,
  type AdminReconcileResponse,
  type AdminBackfillResponse,
  type AdminRepinResponse,
} from '../shared/api.ts';

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

type ModalKind = 'start-probation' | 'schedule-action' | 'extend-probation';
type ConfirmKind = 'end-probation' | 'run-now' | 'backfill';

interface State {
  subreddit: string;
  username: string;
  role: 'moderator' | 'viewer';
  activeTab: 'probations' | 'scheduled';
  probations: Probation[];
  scheduledActions: ScheduledActionV2[];
  loadingInit: boolean;
  loadingProbations: boolean;
  loadingScheduled: boolean;
  showAllProbations: boolean;
  showAllScheduled: boolean;
  focusedIdx: number;
  modalKind: ModalKind | null;
  modalTarget: string | null;
  confirmKind: ConfirmKind | null;
  confirmTarget: string | null;
  confirmDryRun: boolean;
  helpOpen: boolean;
  dotsTarget: { type: 'row'; id: string; tab: 'probations' | 'scheduled' } | { type: 'admin' } | null;
}

const state: State = {
  subreddit: '',
  username: '',
  role: 'viewer',
  activeTab: 'probations',
  probations: [],
  scheduledActions: [],
  loadingInit: true,
  loadingProbations: false,
  loadingScheduled: false,
  showAllProbations: false,
  showAllScheduled: false,
  focusedIdx: -1,
  modalKind: null,
  modalTarget: null,
  confirmKind: null,
  confirmTarget: null,
  confirmDryRun: false,
  helpOpen: false,
  dotsTarget: null,
};

const PAGE_SIZE = 10;

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

async function apiPost<T>(endpoint: string, body: object = {}): Promise<DashboardResult<T>> {
  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!resp.ok) {
      return { ok: false, error: { code: 'HTTP_ERROR', message: `HTTP ${resp.status}` } };
    }
    return await resp.json() as DashboardResult<T>;
  } catch (e) {
    return { ok: false, error: { code: 'NETWORK_ERROR', message: e instanceof Error ? e.message : 'Network error' } };
  }
}

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function escHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function timeLeft(expiresAt: number): { text: string; urgent: boolean } {
  const diff = expiresAt - Date.now();
  if (diff <= 0) return { text: 'expired', urgent: true };
  const totalH = diff / 3_600_000;
  if (totalH < 1) return { text: `${Math.floor(diff / 60_000)}m left`, urgent: true };
  if (totalH < 48) return { text: `${Math.floor(totalH)}h left`, urgent: true };
  const d = Math.floor(totalH / 24);
  const h = Math.floor(totalH % 24);
  return { text: `${d}d ${h}h left`, urgent: false };
}

function timeUntil(scheduledFor: number): string {
  const diff = scheduledFor - Date.now();
  if (diff <= 0) return 'PAST DUE';
  const h = diff / 3_600_000;
  if (h < 1) return `in ${Math.floor(diff / 60_000)}m`;
  if (h < 24) return `in ${Math.floor(h)}h`;
  return `in ${Math.floor(h / 24)}d ${Math.floor(h % 24)}h`;
}

function absTime(ts: number): string {
  return new Date(ts).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
    timeZoneName: 'short',
  });
}

function probationProgress(p: Probation): number {
  const total = p.expires_at - p.started_at;
  if (total <= 0) return 100;
  return Math.min(100, Math.max(0, ((Date.now() - p.started_at) / total) * 100));
}

function initials(username: string): string {
  return username.slice(0, 2).toUpperCase();
}

const ACTION_META: Record<ActionType, { label: string; color: string; destructive: boolean }> = {
  lock:     { label: 'LK', color: '#e8a217', destructive: false },
  unlock:   { label: 'UL', color: '#46d160', destructive: false },
  remove:   { label: 'RM', color: '#ff585b', destructive: true  },
  approve:  { label: 'AP', color: '#46d160', destructive: false },
  sticky:   { label: 'ST', color: '#0dd3bb', destructive: false },
  unsticky: { label: 'US', color: '#818384', destructive: false },
  nsfw:     { label: 'NS', color: '#ff4500', destructive: true  },
  spoiler:  { label: 'SP', color: '#818384', destructive: true  },
};

// ---------------------------------------------------------------------------
// Toast
// ---------------------------------------------------------------------------

let toastTimer: ReturnType<typeof setTimeout> | null = null;

function showToast(text: string, type: 'success' | 'error' | 'info' = 'info'): void {
  const el = document.getElementById('toast-container')!;
  el.innerHTML = `<div class="toast toast-${type}">${escHtml(text)}</div>`;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.innerHTML = ''; }, 4000);
}

// ---------------------------------------------------------------------------
// Render helpers
// ---------------------------------------------------------------------------

function renderSkeleton(): string {
  return Array.from({ length: 4 }, () => `
    <div class="skel-row">
      <div class="skel-avatar skeleton"></div>
      <div class="skel-lines">
        <div class="skel-line skel-line-long skeleton"></div>
        <div class="skel-line skel-line-short skeleton"></div>
        <div class="skel-line skel-line-tiny skeleton"></div>
      </div>
    </div>`).join('');
}

function renderProbationRow(p: Probation, idx: number): string {
  const { text, urgent } = timeLeft(p.expires_at);
  const pct = probationProgress(p);
  const progressClass = urgent ? 'progress-bar progress-amber' : 'progress-bar';
  const timeClass = urgent ? 'time-urgent' : 'time-label';
  const reasonPart = p.reason ? ` · ${escHtml(p.reason)}` : '';
  return `
    <div class="row" tabindex="0" data-row-idx="${idx}" data-row-id="${escHtml(p.id)}" data-row-type="probation" role="listitem">
      <div class="avatar">${escHtml(initials(p.username_snapshot))}</div>
      <div class="row-main">
        <div class="row-title">u/${escHtml(p.username_snapshot)}</div>
        <div class="row-sub">${p.original_duration_days}d probation${reasonPart}</div>
        <div class="row-meta">
          <span class="${timeClass}">${escHtml(text)}</span>
          <div class="${progressClass}"><div class="progress-fill" style="width:${pct.toFixed(1)}%"></div></div>
        </div>
      </div>
      <div class="row-actions">
        <button class="btn-sm" data-action="extend" data-id="${escHtml(p.id)}">Extend</button>
        <button class="btn-sm btn-danger" data-action="end" data-id="${escHtml(p.id)}">End</button>
        <button class="btn-icon" data-action="dots" data-id="${escHtml(p.id)}" data-tab="probations" aria-label="More options">…</button>
      </div>
    </div>`;
}

function renderScheduledRow(a: ScheduledActionV2, idx: number): string {
  const meta = ACTION_META[a.action_type] ?? { label: '??', color: '#818384', destructive: false };
  const title = escHtml(a.target_title_snapshot || a.target_id);
  const until = timeUntil(a.scheduled_for);
  const abs = absTime(a.scheduled_for);
  const isPast = a.scheduled_for < Date.now();
  const timeClass = isPast ? 'time-urgent' : 'time-label';
  return `
    <div class="row" tabindex="0" data-row-idx="${idx}" data-row-id="${escHtml(a.id)}" data-row-type="scheduled" role="listitem">
      <div class="action-icon" style="background:${meta.color}">${meta.label}</div>
      <div class="row-main">
        <div class="row-title">${a.action_type} · &ldquo;${title}&rdquo;</div>
        <div class="row-sub">by u/${escHtml(a.scheduled_by)}${a.reason ? ` · ${escHtml(a.reason)}` : ''}</div>
        <div class="row-meta">
          <span class="${timeClass}">${escHtml(until)}</span>
          <span class="abs-time">${escHtml(abs)}</span>
        </div>
      </div>
      <div class="row-actions">
        <button class="btn-sm" data-action="run-now" data-id="${escHtml(a.id)}" data-destructive="${meta.destructive}">Run now</button>
        <button class="btn-sm btn-danger" data-action="cancel" data-id="${escHtml(a.id)}">Cancel</button>
        <button class="btn-icon" data-action="dots" data-id="${escHtml(a.id)}" data-tab="scheduled" aria-label="More options">…</button>
      </div>
    </div>`;
}

function renderProbationsTab(): string {
  if (state.loadingProbations) return renderSkeleton();
  if (state.probations.length === 0) {
    return `
      <div class="empty-state">
        <div class="empty-title">No active probations</div>
        <div class="empty-body">Start a probation from any post or comment via the context menu, or use the button above.</div>
        <button class="btn-primary" data-action="open-start-probation">Start probation</button>
      </div>`;
  }
  const visible = state.showAllProbations
    ? state.probations
    : state.probations.slice(0, PAGE_SIZE);
  const rows = visible.map((p, i) => renderProbationRow(p, i)).join('');
  const footer = !state.showAllProbations && state.probations.length > PAGE_SIZE
    ? `<div class="list-footer">
         <button class="show-more-btn" data-action="show-all-probations">
           Show ${state.probations.length - PAGE_SIZE} more →
         </button>
       </div>`
    : '';
  return `<div role="list">${rows}</div>${footer}`;
}

function renderScheduledTab(): string {
  if (state.loadingScheduled) return renderSkeleton();
  if (state.scheduledActions.length === 0) {
    return `
      <div class="empty-state">
        <div class="empty-title">No scheduled actions</div>
        <div class="empty-body">Schedule a future mod action on any post via the context menu, or use the button above.</div>
        <button class="btn-primary" data-action="open-schedule-action">Schedule action</button>
      </div>`;
  }
  const visible = state.showAllScheduled
    ? state.scheduledActions
    : state.scheduledActions.slice(0, PAGE_SIZE);
  const rows = visible.map((a, i) => renderScheduledRow(a, i)).join('');
  const footer = !state.showAllScheduled && state.scheduledActions.length > PAGE_SIZE
    ? `<div class="list-footer">
         <button class="show-more-btn" data-action="show-all-scheduled">
           Show ${state.scheduledActions.length - PAGE_SIZE} more →
         </button>
       </div>`
    : '';
  return `<div role="list">${rows}</div>${footer}`;
}

function probationSummary(): string {
  const n = state.probations.length;
  const soon = state.probations.filter(p => p.expires_at - Date.now() < 48 * 3_600_000).length;
  return `${n} user${n !== 1 ? 's' : ''} · ${soon} expiring within 48h`;
}

function scheduledSummary(): string {
  const n = state.scheduledActions.length;
  const soon = state.scheduledActions.filter(a => a.scheduled_for - Date.now() < 24 * 3_600_000).length;
  return `${n} action${n !== 1 ? 's' : ''} queued · ${soon} within 24h`;
}

function renderDashboard(): void {
  const app = document.getElementById('app')!;
  const isProbTab = state.activeTab === 'probations';
  const probCount = state.probations.length;
  const schedCount = state.scheduledActions.length;
  const primaryAction = isProbTab
    ? `<button class="btn-primary" data-action="open-start-probation">Start probation</button>`
    : `<button class="btn-primary" data-action="open-schedule-action">Schedule action</button>`;
  const summary = isProbTab ? probationSummary() : scheduledSummary();
  const content = isProbTab ? renderProbationsTab() : renderScheduledTab();

  app.innerHTML = `
    <div class="dashboard">
      <header class="header">
        <div class="header-left">
          <h2 class="brand">ModSteward</h2>
          <span class="subtitle">Active operations in r/${escHtml(state.subreddit)}</span>
        </div>
        <div style="display:flex;align-items:center;gap:8px;">
          ${primaryAction}
          <button class="btn-icon" data-action="admin-dots" title="Admin actions" aria-label="Admin actions">⚙</button>
        </div>
      </header>
      <nav class="tab-strip" role="tablist">
        <button class="tab ${isProbTab ? 'active' : ''}" role="tab" aria-selected="${isProbTab}" data-action="tab" data-tab="probations">
          Probations ${probCount > 0 ? `<span>(${probCount})</span>` : ''}
        </button>
        <button class="tab ${!isProbTab ? 'active' : ''}" role="tab" aria-selected="${!isProbTab}" data-action="tab" data-tab="scheduled">
          Scheduled actions ${schedCount > 0 ? `<span>(${schedCount})</span>` : ''}
        </button>
      </nav>
      <div class="tab-summary">${escHtml(summary)}</div>
      <div class="list-container" id="list-container" role="region" aria-label="${isProbTab ? 'Probations list' : 'Scheduled actions list'}">
        ${content}
      </div>
    </div>`;
}

function renderSplash(): void {
  document.getElementById('app')!.innerHTML = `
    <div class="splash">
      <h2 class="splash-title">ModSteward</h2>
      <p class="splash-body">Mod control panel — visible to moderators only.</p>
    </div>`;
}

function renderInitLoading(): void {
  document.getElementById('app')!.innerHTML = `
    <div class="dashboard">
      <header class="header">
        <div class="header-left">
          <div class="skel-line skel-line-long skeleton" style="height:16px;width:120px;margin-bottom:4px;"></div>
          <div class="skel-line skel-line-short skeleton" style="height:11px;width:160px;"></div>
        </div>
      </header>
      <div class="tab-strip" style="padding:0 16px">
        <div class="skel-line skeleton" style="height:38px;width:120px;margin-right:8px;"></div>
        <div class="skel-line skeleton" style="height:38px;width:140px;"></div>
      </div>
      <div class="list-container">${renderSkeleton()}</div>
    </div>`;
}

function refreshListContainer(): void {
  const container = document.getElementById('list-container');
  if (!container) return;
  const isProbTab = state.activeTab === 'probations';
  container.innerHTML = isProbTab ? renderProbationsTab() : renderScheduledTab();
  const tabSummary = document.querySelector('.tab-summary');
  if (tabSummary) tabSummary.textContent = isProbTab ? probationSummary() : scheduledSummary();
  const tabs = document.querySelectorAll('.tab');
  tabs.forEach(t => {
    const tab = t as HTMLElement;
    const isActive = tab.dataset['tab'] === state.activeTab;
    tab.classList.toggle('active', isActive);
    tab.setAttribute('aria-selected', String(isActive));
  });
}

// ---------------------------------------------------------------------------
// Modal
// ---------------------------------------------------------------------------

function renderModal(): void {
  const overlay = document.getElementById('modal-overlay')!;
  if (!state.modalKind) { overlay.classList.add('hidden'); return; }
  overlay.classList.remove('hidden');

  let title = '';
  let body = '';

  if (state.modalKind === 'start-probation') {
    title = 'Start probation';
    const minDate = new Date(Date.now() + 60_000).toISOString().slice(0, 16);
    body = `
      <div class="form-group">
        <label class="form-label">Username</label>
        <input type="text" id="m-username" placeholder="Enter Reddit username" autocomplete="off" />
      </div>
      <div class="form-group">
        <label class="form-label">Duration</label>
        <select id="m-duration">
          <option value="1">1 day</option>
          <option value="3">3 days</option>
          <option value="7">7 days</option>
          <option value="14" selected>14 days</option>
          <option value="30">30 days</option>
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">Reason (optional)</label>
        <textarea id="m-reason" placeholder="Rule violation, repeated spam, etc."></textarea>
      </div>
      <div class="form-group">
        <label class="form-label">Linked content URL (optional)</label>
        <input type="text" id="m-link" placeholder="https://reddit.com/r/…" />
      </div>`;
  } else if (state.modalKind === 'schedule-action') {
    title = 'Schedule action';
    const minDate = new Date(Date.now() + 60_000).toISOString().slice(0, 16);
    body = `
      <div class="form-group">
        <label class="form-label">Post URL or ID</label>
        <input type="text" id="m-target" placeholder="https://reddit.com/r/… or t3_xxxxx" autocomplete="off" />
      </div>
      <div class="form-group">
        <label class="form-label">Action</label>
        <select id="m-action-type">
          <option value="lock">Lock</option>
          <option value="unlock">Unlock</option>
          <option value="remove">Remove</option>
          <option value="approve">Approve</option>
          <option value="sticky">Sticky</option>
          <option value="unsticky">Unsticky</option>
          <option value="nsfw">Mark NSFW</option>
          <option value="spoiler">Mark Spoiler</option>
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">Execute at (UTC)</label>
        <input type="datetime-local" id="m-scheduled-for" min="${escHtml(minDate)}" />
      </div>
      <div class="form-group">
        <label class="form-label">Reason (optional)</label>
        <textarea id="m-sched-reason" placeholder="Will lock post after event window, etc."></textarea>
      </div>`;
  } else if (state.modalKind === 'extend-probation') {
    const prob = state.probations.find(p => p.id === state.modalTarget);
    const expText = prob ? absTime(prob.expires_at) : '—';
    title = 'Extend probation';
    body = `
      <p style="font-size:13px;color:var(--text-secondary);margin-bottom:4px;">
        Current expiry: <strong style="color:var(--text-primary)">${escHtml(expText)}</strong>
      </p>
      <div class="form-group">
        <label class="form-label">Extend by (days)</label>
        <input type="number" id="m-extend-days" min="1" max="365" value="7" />
      </div>`;
  }

  overlay.innerHTML = `
    <div class="modal" role="document">
      <div class="modal-header">
        <span class="modal-title">${escHtml(title)}</span>
        <button class="btn-close" data-action="close-modal" aria-label="Close">✕</button>
      </div>
      <div class="modal-body">${body}</div>
      <div class="modal-footer">
        <button class="btn-secondary" data-action="close-modal">Cancel</button>
        <button class="btn-primary" id="modal-submit">
          ${state.modalKind === 'extend-probation' ? 'Extend' : 'Create'}
        </button>
      </div>
    </div>`;

  const firstInput = overlay.querySelector('input, select, textarea') as HTMLElement | null;
  firstInput?.focus();
  document.getElementById('modal-submit')!.addEventListener('click', handleModalSubmit);
}

// ---------------------------------------------------------------------------
// Confirm dialog
// ---------------------------------------------------------------------------

function renderConfirm(): void {
  const overlay = document.getElementById('confirm-overlay')!;
  if (!state.confirmKind) { overlay.classList.add('hidden'); return; }
  overlay.classList.remove('hidden');

  let title = '';
  let message = '';
  let actionLabel = 'Confirm';
  let extra = '';

  if (state.confirmKind === 'end-probation') {
    const prob = state.probations.find(p => p.id === state.confirmTarget);
    title = 'End probation early?';
    message = prob
      ? `This will immediately end the probation for u/${prob.username_snapshot} and remove them from the AutoMod filter.`
      : 'This will end the probation immediately.';
    actionLabel = 'End probation';
  } else if (state.confirmKind === 'run-now') {
    const action = state.scheduledActions.find(a => a.id === state.confirmTarget);
    title = `Run "${action?.action_type ?? 'action'}" now?`;
    message = `This will immediately execute "${action?.action_type}" on "${action?.target_title_snapshot ?? action?.target_id}". This cannot be undone.`;
    actionLabel = 'Run now';
  } else if (state.confirmKind === 'backfill') {
    title = 'Backfill from legacy storage';
    message = 'This imports v1 probation records into the v2 store. Existing v2 records are skipped. The wiki will not be modified.';
    actionLabel = 'Run backfill';
    extra = `
      <div class="dryrun-row">
        <input type="checkbox" id="dryrun-check" ${state.confirmDryRun ? 'checked' : ''} />
        <label for="dryrun-check">Dry run (preview only, no writes)</label>
      </div>`;
  }

  overlay.innerHTML = `
    <div class="confirm-dialog">
      <div class="confirm-body">
        <p class="confirm-title">${escHtml(title)}</p>
        <p class="confirm-message">${escHtml(message)}</p>
        ${extra}
      </div>
      <div class="confirm-footer">
        <button class="btn-secondary" data-action="close-confirm">Cancel</button>
        <button class="btn-danger btn-sm" id="confirm-ok" style="padding:7px 14px;font-size:13px;">${escHtml(actionLabel)}</button>
      </div>
    </div>`;

  if (state.confirmKind === 'backfill') {
    document.getElementById('dryrun-check')?.addEventListener('change', (e) => {
      state.confirmDryRun = (e.target as HTMLInputElement).checked;
    });
  }

  document.getElementById('confirm-ok')!.addEventListener('click', handleConfirmOk);
}

// ---------------------------------------------------------------------------
// Help overlay
// ---------------------------------------------------------------------------

function renderHelp(): void {
  const overlay = document.getElementById('help-overlay')!;
  if (!state.helpOpen) { overlay.classList.add('hidden'); return; }
  overlay.classList.remove('hidden');
  overlay.innerHTML = `
    <div class="help-dialog">
      <div class="help-header">
        <span class="help-title">Keyboard shortcuts</span>
        <button class="btn-close" data-action="close-help" aria-label="Close">✕</button>
      </div>
      <div class="help-body">
        <table class="shortcuts">
          <tr><td><kbd>↑</kbd> <kbd>↓</kbd></td><td>Navigate between rows</td></tr>
          <tr><td><kbd>e</kbd></td><td>Extend (probations) / Run now (scheduled)</td></tr>
          <tr><td><kbd>r</kbd></td><td>End (probations) / Cancel (scheduled)</td></tr>
          <tr><td><kbd>?</kbd></td><td>Show / hide this help</td></tr>
          <tr><td><kbd>Esc</kbd></td><td>Close dialog or menu</td></tr>
        </table>
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Dots menu
// ---------------------------------------------------------------------------

function renderDotsMenu(anchorEl: HTMLElement): void {
  const menu = document.getElementById('dots-menu')!;
  if (!state.dotsTarget) { menu.classList.add('hidden'); return; }
  menu.classList.remove('hidden');

  let items = '';

  if (state.dotsTarget.type === 'row') {
    const { id, tab } = state.dotsTarget;
    if (tab === 'probations') {
      const prob = state.probations.find(p => p.id === id);
      items = `
        <div class="dots-section-label">Actions</div>
        <button class="dots-item" data-action="dots-extend" data-id="${escHtml(id)}">Extend probation</button>
        <button class="dots-item danger" data-action="dots-end" data-id="${escHtml(id)}">End probation</button>
        ${prob?.linked_content_url ? `<button class="dots-item" data-action="dots-view-content" data-url="${escHtml(prob.linked_content_url)}">View linked content</button>` : ''}`;
    } else {
      const action = state.scheduledActions.find(a => a.id === id);
      items = `
        <div class="dots-section-label">Actions</div>
        <button class="dots-item" data-action="dots-run-now" data-id="${escHtml(id)}">Run now</button>
        <button class="dots-item danger" data-action="dots-cancel" data-id="${escHtml(id)}">Cancel</button>
        ${action ? `<button class="dots-item" data-action="dots-view-target" data-id="${escHtml(action.target_id)}">View target post</button>` : ''}`;
    }
  }

  const adminSection = `
    <div class="dots-divider"></div>
    <div class="dots-section-label">Admin</div>
    <button class="dots-item" data-action="admin-reconcile">Reconcile wiki</button>
    <button class="dots-item" data-action="admin-backfill">Backfill from legacy storage</button>
    <button class="dots-item" data-action="admin-repin">Re-pin dashboard post</button>`;

  menu.innerHTML = items + adminSection;

  const rect = anchorEl.getBoundingClientRect();
  const menuH = 200;
  const top = rect.bottom + 4 + menuH > window.innerHeight
    ? rect.top - menuH - 4
    : rect.bottom + 4;
  menu.style.top = `${top}px`;
  menu.style.right = `${window.innerWidth - rect.right}px`;
  menu.style.left = 'auto';
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

async function doExtendProbation(id: string, extendDays: number): Promise<void> {
  const prev = state.probations.find(p => p.id === id);
  if (!prev) return;
  const optimistic: Probation = { ...prev, expires_at: prev.expires_at + extendDays * 86_400_000, status: 'extended' };
  state.probations = state.probations.filter(p => p.id !== id).concat({ ...optimistic, id: `tmp-${id}` });
  refreshListContainer();

  const res = await apiPost<{ probation: Probation }>(ApiEndpoint.ProbationPatch, {
    subreddit: state.subreddit,
    id,
    extend_days: extendDays,
  }) as unknown as ProbationPatchResponse;

  if (res.ok) {
    state.probations = state.probations
      .filter(p => p.id !== `tmp-${id}` && p.id !== id)
      .concat(res.data.probation);
    showToast(`Probation extended by ${extendDays}d`, 'success');
  } else {
    state.probations = state.probations.filter(p => p.id !== `tmp-${id}`).concat(prev);
    showToast(res.error.message, 'error');
  }
  refreshListContainer();
}

async function doEndProbation(id: string): Promise<void> {
  const prev = state.probations.find(p => p.id === id);
  if (!prev) return;
  state.probations = state.probations.filter(p => p.id !== id);
  refreshListContainer();

  const res = await apiPost<{ probation: Probation }>(ApiEndpoint.ProbationPatch, {
    subreddit: state.subreddit,
    id,
    end_now: true,
  }) as unknown as ProbationPatchResponse;

  if (res.ok) {
    showToast(`Probation for u/${prev.username_snapshot} ended`, 'success');
  } else {
    state.probations = [...state.probations, prev];
    showToast(res.error.message, 'error');
    refreshListContainer();
  }
}

async function doRunNow(id: string): Promise<void> {
  const prev = state.scheduledActions.find(a => a.id === id);
  if (!prev) return;
  state.scheduledActions = state.scheduledActions.filter(a => a.id !== id);
  refreshListContainer();

  const res = await apiPost<{ action: ScheduledActionV2 }>(ApiEndpoint.ScheduledExecute, {
    subreddit: state.subreddit,
    id,
  }) as unknown as ScheduledExecuteResponse;

  if (res.ok) {
    showToast(`Action "${prev.action_type}" executed`, 'success');
  } else if (res.error.code === 'ALREADY_EXECUTED') {
    showToast('Action was already executed', 'info');
  } else {
    state.scheduledActions = [...state.scheduledActions, prev];
    showToast(res.error.message, 'error');
    refreshListContainer();
  }
}

async function doCancelAction(id: string): Promise<void> {
  const prev = state.scheduledActions.find(a => a.id === id);
  if (!prev) return;
  state.scheduledActions = state.scheduledActions.filter(a => a.id !== id);
  refreshListContainer();

  const res = await apiPost<{ action: ScheduledActionV2 }>(ApiEndpoint.ScheduledPatch, {
    subreddit: state.subreddit,
    id,
    cancelled: true,
  }) as unknown as ScheduledPatchResponse;

  if (res.ok) {
    showToast('Action cancelled', 'success');
  } else {
    state.scheduledActions = [...state.scheduledActions, prev];
    showToast(res.error.message, 'error');
    refreshListContainer();
  }
}

async function doStartProbation(username: string, durationDays: number, reason: string, linkedUrl: string): Promise<void> {
  const res = await apiPost<{ probation: Probation }>(ApiEndpoint.ProbationCreate, {
    subreddit: state.subreddit,
    user_id: username,
    username_snapshot: username.replace(/^u\//, ''),
    duration_days: durationDays,
    reason: reason || undefined,
    linked_content_url: linkedUrl || undefined,
  }) as unknown as ProbationCreateResponse;

  if (res.ok) {
    state.probations = [...state.probations, res.data.probation];
    showToast(`Probation started for u/${res.data.probation.username_snapshot}`, 'success');
    refreshListContainer();
  } else {
    showToast(res.error.message, 'error');
  }
}

async function doScheduleAction(targetRaw: string, actionType: string, scheduledForLocal: string, reason: string): Promise<void> {
  const target = targetRaw.includes('reddit.com')
    ? (targetRaw.match(/comments\/([a-z0-9]+)/)?.[1] ? `t3_${targetRaw.match(/comments\/([a-z0-9]+)/)![1]}` : targetRaw.trim())
    : targetRaw.trim();
  const scheduledFor = new Date(scheduledForLocal).getTime();
  if (isNaN(scheduledFor) || scheduledFor <= Date.now()) {
    showToast('Schedule time must be in the future', 'error');
    return;
  }

  const res = await apiPost<{ action: ScheduledActionV2 }>(ApiEndpoint.ScheduledCreate, {
    subreddit: state.subreddit,
    target_kind: 'post',
    target_id: target,
    target_title_snapshot: target,
    action_type: actionType,
    scheduled_for: scheduledFor,
    reason: reason || undefined,
  }) as unknown as ScheduledCreateResponse;

  if (res.ok) {
    state.scheduledActions = [...state.scheduledActions, res.data.action];
    showToast(`Action scheduled: ${actionType} at ${absTime(scheduledFor)}`, 'success');
    refreshListContainer();
  } else {
    showToast(res.error.message, 'error');
  }
}

async function doReconcileWiki(): Promise<void> {
  const res = await apiPost<{ message: string }>(ApiEndpoint.DashboardReconcileWiki, {
    subreddit: state.subreddit,
  }) as unknown as AdminReconcileResponse;
  showToast(res.ok ? 'Wiki reconciled successfully' : res.error.message, res.ok ? 'success' : 'error');
}

async function doBackfill(dryRun: boolean): Promise<void> {
  const res = await apiPost<{ results: Array<{ username: string; action: string }>; dryRun: boolean }>(
    ApiEndpoint.DashboardBackfill,
    { subreddit: state.subreddit, dryRun },
  ) as unknown as AdminBackfillResponse;

  if (res.ok) {
    const created = res.data.results.filter(r => r.action === 'created').length;
    const skipped = res.data.results.filter(r => r.action === 'skipped').length;
    const prefix = dryRun ? '[Dry run] ' : '';
    showToast(`${prefix}Created: ${created}, Skipped: ${skipped}`, 'success');
    if (!dryRun && created > 0) {
      await loadProbations();
    }
  } else {
    showToast(res.error.message, 'error');
  }
}

async function doRepin(): Promise<void> {
  const res = await apiPost<{ message: string }>(ApiEndpoint.DashboardRepin, {
    subreddit: state.subreddit,
  }) as unknown as AdminRepinResponse;
  showToast(res.ok ? 'Dashboard re-pinned' : res.error.message, res.ok ? 'success' : 'error');
}

// ---------------------------------------------------------------------------
// Modal submit handler
// ---------------------------------------------------------------------------

async function handleModalSubmit(): Promise<void> {
  const kind = state.modalKind;
  closeModal();

  if (kind === 'start-probation') {
    const username = (document.getElementById('m-username') as HTMLInputElement | null)?.value?.trim() ?? '';
    const duration = parseInt((document.getElementById('m-duration') as HTMLSelectElement | null)?.value ?? '14', 10);
    const reason = (document.getElementById('m-reason') as HTMLTextAreaElement | null)?.value?.trim() ?? '';
    const link = (document.getElementById('m-link') as HTMLInputElement | null)?.value?.trim() ?? '';
    if (!username) { showToast('Username is required', 'error'); return; }
    await doStartProbation(username, duration, reason, link);
  } else if (kind === 'schedule-action') {
    const target = (document.getElementById('m-target') as HTMLInputElement | null)?.value?.trim() ?? '';
    const actionType = (document.getElementById('m-action-type') as HTMLSelectElement | null)?.value ?? 'lock';
    const when = (document.getElementById('m-scheduled-for') as HTMLInputElement | null)?.value ?? '';
    const reason = (document.getElementById('m-sched-reason') as HTMLTextAreaElement | null)?.value?.trim() ?? '';
    if (!target) { showToast('Target post is required', 'error'); return; }
    if (!when) { showToast('Schedule time is required', 'error'); return; }
    await doScheduleAction(target, actionType, when, reason);
  } else if (kind === 'extend-probation') {
    const days = parseInt((document.getElementById('m-extend-days') as HTMLInputElement | null)?.value ?? '7', 10);
    if (!state.modalTarget || isNaN(days) || days < 1) { showToast('Invalid duration', 'error'); return; }
    await doExtendProbation(state.modalTarget, days);
  }
}

// ---------------------------------------------------------------------------
// Confirm OK handler
// ---------------------------------------------------------------------------

async function handleConfirmOk(): Promise<void> {
  const kind = state.confirmKind;
  const target = state.confirmTarget;
  const dryRun = state.confirmDryRun;
  closeConfirm();

  if (kind === 'end-probation' && target) {
    await doEndProbation(target);
  } else if (kind === 'run-now' && target) {
    await doRunNow(target);
  } else if (kind === 'backfill') {
    await doBackfill(dryRun);
  }
}

// ---------------------------------------------------------------------------
// Open / close helpers
// ---------------------------------------------------------------------------

function openModal(kind: ModalKind, target?: string): void {
  state.modalKind = kind;
  state.modalTarget = target ?? null;
  renderModal();
}

function closeModal(): void {
  state.modalKind = null;
  state.modalTarget = null;
  document.getElementById('modal-overlay')!.classList.add('hidden');
}

function openConfirm(kind: ConfirmKind, target?: string): void {
  state.confirmKind = kind;
  state.confirmTarget = target ?? null;
  state.confirmDryRun = false;
  renderConfirm();
}

function closeConfirm(): void {
  state.confirmKind = null;
  state.confirmTarget = null;
  document.getElementById('confirm-overlay')!.classList.add('hidden');
}

function closeDotsMenu(): void {
  state.dotsTarget = null;
  document.getElementById('dots-menu')!.classList.add('hidden');
}

// ---------------------------------------------------------------------------
// Event delegation
// ---------------------------------------------------------------------------

function handleClick(e: MouseEvent): void {
  const target = e.target as HTMLElement;
  const btn = target.closest('[data-action]') as HTMLElement | null;
  if (!btn) {
    const dotsMenu = document.getElementById('dots-menu');
    if (dotsMenu && !dotsMenu.contains(target)) closeDotsMenu();
    return;
  }

  const action = btn.dataset['action'] ?? '';
  const id = btn.dataset['id'] ?? '';
  const tab = (btn.dataset['tab'] ?? state.activeTab) as 'probations' | 'scheduled';

  switch (action) {
    case 'tab':
      state.activeTab = (btn.dataset['tab'] ?? 'probations') as 'probations' | 'scheduled';
      state.focusedIdx = -1;
      renderDashboard();
      break;

    case 'open-start-probation':
      openModal('start-probation');
      break;

    case 'open-schedule-action':
      openModal('schedule-action');
      break;

    case 'extend':
      openModal('extend-probation', id);
      break;

    case 'end':
      openConfirm('end-probation', id);
      break;

    case 'run-now': {
      const action_ = state.scheduledActions.find(a => a.id === id);
      if (action_ && ACTION_META[action_.action_type]?.destructive) {
        openConfirm('run-now', id);
      } else {
        void doRunNow(id);
      }
      break;
    }

    case 'cancel':
      void doCancelAction(id);
      break;

    case 'dots':
      e.stopPropagation();
      state.dotsTarget = { type: 'row', id, tab };
      renderDotsMenu(btn);
      break;

    case 'admin-dots':
      e.stopPropagation();
      state.dotsTarget = { type: 'admin' };
      renderDotsMenu(btn);
      break;

    case 'show-all-probations':
      state.showAllProbations = true;
      refreshListContainer();
      break;

    case 'show-all-scheduled':
      state.showAllScheduled = true;
      refreshListContainer();
      break;

    case 'close-modal':
      closeModal();
      break;

    case 'close-confirm':
      closeConfirm();
      break;

    case 'close-help':
      state.helpOpen = false;
      renderHelp();
      break;

    // Dots menu row items
    case 'dots-extend':
      closeDotsMenu();
      openModal('extend-probation', id);
      break;

    case 'dots-end':
      closeDotsMenu();
      openConfirm('end-probation', id);
      break;

    case 'dots-run-now': {
      closeDotsMenu();
      const a = state.scheduledActions.find(x => x.id === id);
      if (a && ACTION_META[a.action_type]?.destructive) {
        openConfirm('run-now', id);
      } else {
        void doRunNow(id);
      }
      break;
    }

    case 'dots-cancel':
      closeDotsMenu();
      void doCancelAction(id);
      break;

    case 'dots-view-content': {
      const url = btn.dataset['url'] ?? '';
      if (url) window.open(url, '_blank', 'noopener');
      closeDotsMenu();
      break;
    }

    case 'dots-view-target': {
      closeDotsMenu();
      break;
    }

    case 'admin-reconcile':
      closeDotsMenu();
      void doReconcileWiki();
      break;

    case 'admin-backfill':
      closeDotsMenu();
      openConfirm('backfill');
      break;

    case 'admin-repin':
      closeDotsMenu();
      void doRepin();
      break;
  }
}

// ---------------------------------------------------------------------------
// Keyboard navigation
// ---------------------------------------------------------------------------

function getRows(): HTMLElement[] {
  return Array.from(document.querySelectorAll('[data-row-idx]')) as HTMLElement[];
}

function moveFocus(delta: number): void {
  const rows = getRows();
  if (rows.length === 0) return;
  const next = Math.max(0, Math.min(rows.length - 1, state.focusedIdx + delta));
  state.focusedIdx = next;
  rows[next]?.focus();
}

function handleKeydown(e: KeyboardEvent): void {
  const anyOverlayOpen = state.modalKind !== null || state.confirmKind !== null || state.helpOpen;

  if (e.key === 'Escape') {
    if (state.dotsTarget) { closeDotsMenu(); return; }
    if (state.helpOpen) { state.helpOpen = false; renderHelp(); return; }
    if (state.confirmKind) { closeConfirm(); return; }
    if (state.modalKind) { closeModal(); return; }
    return;
  }

  if (e.key === '?' && !anyOverlayOpen && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
    e.preventDefault();
    state.helpOpen = true;
    renderHelp();
    return;
  }

  if (anyOverlayOpen) return;

  const activeEl = document.activeElement as HTMLElement | null;
  if (activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement || activeEl instanceof HTMLSelectElement) return;

  switch (e.key) {
    case 'ArrowUp':
      e.preventDefault();
      moveFocus(-1);
      break;
    case 'ArrowDown':
      e.preventDefault();
      moveFocus(1);
      break;
    case 'e': {
      const focused = getRows()[state.focusedIdx];
      if (!focused) break;
      const id_ = focused.dataset['rowId'] ?? '';
      if (state.activeTab === 'probations') {
        openModal('extend-probation', id_);
      } else {
        const a = state.scheduledActions.find(x => x.id === id_);
        if (a && ACTION_META[a.action_type]?.destructive) {
          openConfirm('run-now', id_);
        } else if (a) {
          void doRunNow(id_);
        }
      }
      break;
    }
    case 'r': {
      const focused = getRows()[state.focusedIdx];
      if (!focused) break;
      const id_ = focused.dataset['rowId'] ?? '';
      if (state.activeTab === 'probations') {
        openConfirm('end-probation', id_);
      } else {
        void doCancelAction(id_);
      }
      break;
    }
  }
}

// ---------------------------------------------------------------------------
// Data loading
// ---------------------------------------------------------------------------

async function loadProbations(): Promise<void> {
  state.loadingProbations = true;
  if (state.activeTab === 'probations') refreshListContainer();

  const res = await apiPost<{ probations: Probation[] }>(ApiEndpoint.ProbationList, {
    subreddit: state.subreddit,
  }) as unknown as ProbationListResponse;

  state.loadingProbations = false;
  if (res.ok) {
    state.probations = res.data.probations;
  } else {
    showToast('Failed to load probations: ' + res.error.message, 'error');
  }
  if (state.activeTab === 'probations') refreshListContainer();
}

async function loadScheduled(): Promise<void> {
  state.loadingScheduled = true;
  if (state.activeTab === 'scheduled') refreshListContainer();

  const res = await apiPost<{ actions: ScheduledActionV2[] }>(ApiEndpoint.ScheduledList, {
    subreddit: state.subreddit,
  }) as unknown as ScheduledListResponse;

  state.loadingScheduled = false;
  if (res.ok) {
    state.scheduledActions = res.data.actions;
  } else {
    showToast('Failed to load scheduled actions: ' + res.error.message, 'error');
  }
  if (state.activeTab === 'scheduled') refreshListContainer();
}

async function loadData(): Promise<void> {
  await Promise.all([loadProbations(), loadScheduled()]);
  renderDashboard();
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

async function init(): Promise<void> {
  renderInitLoading();

  const res = await apiPost<{ subreddit: string; username: string; role: 'moderator' | 'viewer' }>(
    ApiEndpoint.DashboardInit,
  ) as unknown as DashboardInitResponse;

  state.loadingInit = false;

  if (!res.ok) {
    document.getElementById('app')!.innerHTML = `
      <div class="error-state">
        <div class="error-title">Failed to load</div>
        <div class="error-body">${escHtml(res.error.message)}</div>
      </div>`;
    return;
  }

  state.subreddit = res.data.subreddit;
  state.username = res.data.username;
  state.role = res.data.role;

  if (state.role === 'viewer') {
    renderSplash();
    return;
  }

  state.loadingProbations = true;
  state.loadingScheduled = true;
  renderDashboard();

  document.addEventListener('click', handleClick);
  document.addEventListener('keydown', handleKeydown);

  await loadData();
}

document.addEventListener('DOMContentLoaded', () => { void init(); });
