import { Inbox, Search } from './lucide';
import { getSession, getSettings, listProjects, listSessions } from './api';
import { icon } from './icons';
import { formatListTime } from './time';
import type { Project, SessionSummary } from './types';

type Status = '排查中' | '待闭环' | '已解决' | '状态待核实';
type Filter = '全部' | Status;
const FILTERS: readonly Filter[] = ['全部', '排查中', '待闭环', '已解决'];

interface TicketDeskOptions {
  onSelect: (sessionId: number) => Promise<void>;
  onNew: () => void;
  onPending: (count: number) => void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const item = document.createElement(tag);
  item.className = cls;
  if (text !== undefined) item.textContent = text;
  return item;
}

export function createTicketDesk(opts: TicketDeskOptions) {
  const element = el('section', 'ticket-desk');
  element.setAttribute('aria-label', '支持工单');
  const queue = el('aside', 'ticket-queue');
  queue.id = 'ticket-queue';
  queue.setAttribute('aria-label', '工单队列');
  const head = el('header', 'ticket-queue-head');
  const heading = el('div', 'ticket-queue-heading');
  const count = el('span', 'ticket-queue-count');
  count.setAttribute('role', 'status');
  heading.append(el('h1', '', '工单列表'), count);
  const field = el('div', 'support-filter');
  const search = el('input', '');
  search.type = 'search';
  search.placeholder = '编号、标题或现场';
  search.setAttribute('aria-label', '搜索工单');
  field.append(icon(Search, 15), search);
  search.addEventListener('input', () => { list.scrollTop = 0; render(); });
  const filterBar = el('div', 'ticket-segments');
  filterBar.setAttribute('role', 'group');
  filterBar.setAttribute('aria-label', '筛选工单');
  const filterButtons = new Map<Filter, HTMLButtonElement>();
  for (const key of FILTERS) {
    const filterBtn = el('button', 'ticket-segment', key);
    if (key === '待闭环') filterBtn.title = '已导出服务报告，还没标记解决';
    filterBtn.type = 'button';
    filterBtn.addEventListener('click', () => { filter = key; render(); });
    filterButtons.set(key, filterBtn);
    filterBar.append(filterBtn);
  }
  head.append(heading, field, filterBar);
  const list = el('div', 'ticket-queue-list');
  queue.append(head, list);

  const workspace = el('div', 'ticket-detail-host');
  const empty = el('div', 'ticket-detail-empty');
  const emptyIcon = el('span', 'ticket-empty-icon');
  emptyIcon.append(icon(Inbox, 22));
  const emptyTitle = el('h2', '', '还没有支持工单');
  const emptyNote = el('p', '', '受理新工单后，可在此查看诊断和排查依据。');
  const emptyNew = el('button', 'btn btn-primary', '受理新工单');
  emptyNew.type = 'button';
  emptyNew.addEventListener('click', opts.onNew);
  empty.append(emptyIcon, emptyTitle, emptyNote, emptyNew);
  workspace.append(empty);
  element.append(queue, workspace);

  let filter: Filter = '全部';
  let selected: number | null = null;
  let sessions: SessionSummary[] = [];
  let projects = new Map<number, Project>();
  let closed = new Set<number>();
  let solved = new Set<number>();
  let statusUnknown = new Set<number>();
  const statusOf = (id: number): Status => solved.has(id) ? '已解决' : statusUnknown.has(id) ? '状态待核实'
    : closed.has(id) ? '待闭环' : '排查中';
  let notice = '正在读取工单…';
  let revision = 0;
  let opening = false;
  let loaded = false;
  const latestRecords = new Map<number, { fingerprint: string; recordId: number | null }>();

  function render(): void {
    for (const [key, item] of filterButtons) item.setAttribute('aria-pressed', String(filter === key));
    const focused = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.ticketId : null;
    list.replaceChildren();
    if (notice) {
      const info = el('p', 'ticket-queue-note', notice);
      info.setAttribute('role', 'status');
      list.append(info);
    }
    const term = search.value.trim().toLowerCase();
    const visible = sessions.filter(s => {
      if (filter !== '全部' && filter !== statusOf(s.id)) return false;
      const project = s.project_id === null ? undefined : projects.get(s.project_id);
      return !term || [s.title, '#' + s.id, project?.name, project?.site].some(value => value?.toLowerCase().includes(term));
    });
    count.textContent = loaded ? visible.length + ' / ' + sessions.length : '';
    if (loaded && !visible.length && !notice) {
      const message = term ? '没有匹配的工单' : filter === '全部' ? '还没有支持工单' : '当前筛选下没有工单';
      list.append(el('p', 'ticket-queue-note', message));
    }
    for (const session of visible) {
      const row = el('button', 'ticket-row');
      row.type = 'button';
      row.dataset.ticketId = String(session.id);
      row.title = session.title;
      if (session.id === selected) row.setAttribute('aria-current', 'true');
      const meta = el('div', 'ticket-row-meta');
      const status = statusOf(session.id);
      const badge = el('span', 'ticket-row-state', status);
      badge.classList.toggle('is-closing', status === '待闭环');
      badge.classList.toggle('is-solved', status === '已解决');
      meta.append(el('span', 'ticket-number', '#' + session.id), badge, el('time', '', formatListTime(session.updated_at)));
      const subtitle = el('div', 'ticket-row-footer');
      const project = session.project_id === null ? undefined : projects.get(session.project_id);
      subtitle.append(el('span', '', project?.name ?? '未归入现场'), el('span', '', session.turn_count + ' 条记录'));
      row.append(meta, el('span', 'ticket-row-title', session.title), subtitle);
      row.addEventListener('click', () => {
        if (opening || session.id === selected) return;
        opening = true;
        void opts.onSelect(session.id).finally(() => { opening = false; });
      });
      list.append(row);
      if (focused === row.dataset.ticketId) row.focus({ preventScroll: true });
    }
    emptyTitle.textContent = sessions.length ? '请选择一个工单' : loaded ? '还没有支持工单' : '正在读取工单…';
    emptyNote.hidden = !loaded || sessions.length > 0;
    emptyNew.hidden = !loaded || sessions.length > 0;
  }

  async function refresh(): Promise<void> {
    const seq = ++revision;
    try {
      const [all, sites, markers, solvedMarks] = await Promise.all([
        listSessions(null, 0xffffffff), listProjects(), getSettings('report_exported:').catch(() => null),
        getSettings('ticket_solved:').catch(() => null),
      ]);
      if (seq !== revision) return;
      const items = all.filter(item => item.kind === 'troubleshoot');
      const nextClosed = new Set<number>();
      const nextSolved = new Set(items.filter(item => solvedMarks?.['ticket_solved:' + item.id]).map(item => item.id));
      const unknown = new Set<number>();
      if (!solvedMarks) items.forEach(item => unknown.add(item.id));
      const candidates = items.filter(item => !item.pending_feedback && item.turn_count > 0 && !nextSolved.has(item.id));
      if (!markers) candidates.forEach(item => unknown.add(item.id));
      else if (Object.keys(markers).length) {
        // 只核对可能已导出报告的会话，限制并发并复用未变更的会话轮次。
        for (let i = 0; i < candidates.length; i += 12) {
          await Promise.all(candidates.slice(i, i + 12).map(async item => {
            const fingerprint = item.updated_at + '|' + item.turn_count;
            try {
              let cached = latestRecords.get(item.id);
              if (cached?.fingerprint !== fingerprint) {
                const detail = await getSession(item.id);
                if (seq !== revision) return;
                if (!detail) { unknown.add(item.id); return; }
                const last = detail.turns.filter(turn => turn.kind === 'troubleshoot' && turn.record_id !== null)
                  .reduce<(typeof detail.turns)[number] | null>((best, turn) => !best || turn.seq > best.seq ? turn : best, null);
                cached = { fingerprint, recordId: last?.record_id ?? null };
                latestRecords.set(item.id, cached);
              }
              if (cached.recordId !== null && markers['report_exported:' + cached.recordId]) nextClosed.add(item.id);
            } catch {
              unknown.add(item.id);
            }
          }));
          if (seq !== revision) return;
        }
      }
      sessions = items;
      opts.onPending(items.filter(item => item.pending_feedback && !nextSolved.has(item.id)).length);
      const ids = new Set(items.map(item => item.id));
      for (const id of latestRecords.keys()) if (!ids.has(id)) latestRecords.delete(id);
      projects = new Map(sites.map(project => [project.id, project]));
      closed = nextClosed;
      solved = nextSolved;
      statusUnknown = unknown;
      notice = statusUnknown.size ? '部分工单的处理状态暂时无法核对。' : '';
      loaded = true;
      render();
    } catch {
      if (seq !== revision) return;
      notice = '工单队列读取失败，请重新打开支持工单。';
      loaded = true;
      render();
    }
  }

  render();
  return {
    element,
    refresh,
    isEmpty: () => loaded && !sessions.length && !notice,
    preferredId: (): number | undefined => sessions.find(item => item.id === selected)?.id ?? sessions[0]?.id,
    openSession(id: number, detail: HTMLElement, newlyCreated = false): void {
      if (newlyCreated || (id !== selected && !list.querySelector('[data-ticket-id="' + id + '"]'))) {
        filter = '全部';
        search.value = '';
      }
      selected = id;
      if (detail.parentElement !== workspace) workspace.append(detail);
      empty.hidden = true;
      render();
      if (newlyCreated) list.scrollTop = 0;
    },
    clear(detail: HTMLElement): void {
      selected = null;
      if (detail.parentElement === workspace) detail.remove();
      empty.hidden = false;
    },
    showQueue(visible: boolean): void { queue.hidden = !visible; },
    isQueueVisible: (): boolean => !queue.hidden,
  };
}
