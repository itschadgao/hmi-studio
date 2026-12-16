import './styles.css';
import { draftChanged, host, watchDrafts } from './host';
import { hasPendingChecklist } from './checklist';
import './styles/polish.css';
import { getCurrentPack, getUserDbStatus, listProjects, restoreLastPack, getSettings, setSetting, setZoom, getSession, selectPackLine } from './api';
import type { AnalyticsRange, PackFilter, PackInfoDto, PackLine, PackSource } from './types';
import { createDevicePage } from './devicePage';
import { createDocsPage } from './docsPage';
import type { DocumentStudioContext, DocumentStudioMode } from './sidePanel';
import type { ComposerSubmit } from './composer';
import { createTicketDesk } from './ticketDesk';
import { createTicketIntake, type TicketPrefill } from './ticketIntake';
import { createQuickPage } from './quickPage';
import { createAnalyticsPage } from './analyticsPage';
import { createProjectPage, openProjectDialog } from './projectPage';
import { createSessionView } from './sessionView';
import { KnowledgePageController } from './knowledgePage';
import { createCaseCenter } from './localCases';
import { initShell, type ViewKey } from './shell';
import { createSupportClient, type SupportTab } from './preferences';
import { createHelpPage } from './helpPage';
import { SHORTCUT_GROUPS, openShortcutsDialog } from './shortcutsDialog';
import { openLicensesDialog } from './licensesDialog';
import { showToast } from './ui';
import './styles/ant-design.css';
import './styles/desktop-workspace.css';
import './styles/embedded.css';
import './styles/service.css';
import './styles/select-menu.css';
import '../../src/ui-kit/dropdown.css';

let currentPack: PackInfoDto | null = null;
let packPath = '';
let active: ViewKey = 'tickets';
let activeId: number | undefined;

let navigationRevision = 0;
let sessionOrigin: { view: ViewKey; id?: number } = { view: 'tickets' };
function askLeave(): Promise<boolean> {
 return new Promise(resolve => { const overlay = document.createElement('div'); overlay.className = 'd15-modal'; const box = document.createElement('div'); box.className = 'd15-modal-card'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); const text = document.createElement('p'); text.textContent = '右侧面板有未保存的修改，确定离开吗？'; const actions = document.createElement('div'); actions.className = 'd15-modal-actions';
  const make = (label: string, value: boolean) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn'; b.textContent = label; b.addEventListener('click', () => { overlay.remove(); resolve(value); }); return b; }; const cancel = make('取消', false); const ok = make('离开', true); actions.append(cancel, ok); box.append(text, actions); overlay.append(box); document.body.append(overlay); cancel.focus(); overlay.addEventListener('keydown', e => { if (e.key === 'Escape') { overlay.remove(); resolve(false); } }); });
}

async function go(view: ViewKey, id?: number, prefill?: TicketPrefill): Promise<boolean> {
  if (newTicket.busy()) return false;
  const revision = ++navigationRevision;
  if ((active === 'session' || active === 'tickets') && view !== active && session.isDirty()) {
    if (!await askLeave() || revision !== navigationRevision) return false;
    session.discardEditorChanges();
  }
  if (view === 'tickets' && active !== 'tickets') {
    session.closeTicketArtifact();
    setQueueVisible(true);
  }
  active = view;
  activeId = id;
  shell.setView(view);
  switch (view) {
    case 'project': {
      const site = await shell.sites.select(id);
      if (revision !== navigationRevision) return false;
      activeId = site;
      project.element.hidden = site === undefined;
      if (site !== undefined) await project.open(site);
      break;
    }
    case 'intake': await newTicket.open(tickets.preferredId() !== undefined, prefill); break;
    case 'device': devicePage?.refresh(); break;
    case 'tickets': {
      await tickets.refresh();
      if (revision !== navigationRevision) return false;
      const ticket = tickets.preferredId();
      if (ticket !== undefined) await openSession(ticket, revision);
      else {
        tickets.clear(session.element);
        if (tickets.isEmpty()) return go('intake');
      }
      break;
    }
    case 'library': await knowledge.refresh(); break;
    case 'cases': await cases.refresh(); break;
    case 'quick': await quick.refresh(); break;
    case 'analytics': await analytics.refresh(); break;
    case 'docs': await docs.refresh(); break;
    case 'help': help.show(); break;
  }
  return revision === navigationRevision;
}

function setQueueVisible(visible: boolean): void {
  tickets.showQueue(visible);
  session.setTicketQueueVisible(visible);
}

function showSession(id: number, newlyCreated = false): void {
  const isTicket = session.getCurrentKind() === 'troubleshoot';
  const next: ViewKey = isTicket ? 'tickets' : 'session';
  if ((active !== 'session' && active !== 'tickets') || (active === 'tickets' && next === 'session')) {
    sessionOrigin = { view: active, id: activeId };
  }
  const wasTicket = active === 'tickets';
  active = next;
  activeId = id;
  shell.setView(next);
  if (isTicket) {
    tickets.openSession(id, session.element, newlyCreated);
    if (newlyCreated || !wasTicket) {
      session.closeTicketArtifact();
      setQueueVisible(true);
    }
  } else {
    shell.container('session').append(session.element);
  }
}

async function openSession(id: number, revision = ++navigationRevision, newlyCreated = false): Promise<void> {
  try {
    if (!await session.open(id) || revision !== navigationRevision || session.getCurrentSessionId() !== id) return;
    showSession(id, newlyCreated);
    await setSetting('session.last_id', String(id));
  } catch (err) {
    showToast('打开会话失败：' + err, 'error');
  }
}

function backFromSession(): void {
  const { view, id } = sessionOrigin;
  if (view === 'project' && id !== undefined) void openProject(id);
  else void go(view, id);
}

async function openProject(id: number): Promise<void> {
  await go('project', id);
}

async function start(submit: ComposerSubmit, projectId: number | null): Promise<void> {
  ++navigationRevision;
  const openTicket = submit.kind === 'troubleshoot' ? (id: number) => showSession(id, true) : undefined;
  const id = await session.startNew(submit, projectId, openTicket);
  if (!openTicket) showSession(id);
  void setSetting('session.last_id', String(id)).catch(err => console.warn('保存最近会话失败', err));
  void tickets.refresh();
}

function updatePack(): void {
  shell.updatePackStatus(currentPack);
  void devicePage?.updatePack(currentPack);
  cases.updatePack(currentPack);
  project.updatePack(currentPack);
  session.updatePack(currentPack);
  knowledge.setPathInput(packPath);
  void knowledge.refresh(true);
  newTicket.updatePack();
  if (active === 'quick') void quick.refresh();
  if (active === 'analytics') void analytics.refresh();
}

function openSettings(tab: SupportTab = 'general'): void {
  host.settings(window, tab);
}

async function changeScope(line: PackFilter): Promise<boolean> {
  const before = currentPack;
  if (!before || newTicket.busy()) return false;
  if ((before.filter ?? 'all') === line) return true;
  try {
    const next = await selectPackLine(line);
    if (currentPack !== before) return false;
    currentPack = next;
    updatePack();
    return true;
  } catch (error) {
    showToast('切换检索产品线失败，' + String(error), 'error');
    return false;
  }
}

const zoomSteps = [0.9, 1, 1.1, 1.25];
async function changeZoom(direction: number): Promise<void> { try { const settings = await getSettings('ui.zoom'); let index = zoomSteps.indexOf(Number(settings['ui.zoom'] || 1)); if (index < 0) index = 1; const value = direction === 0 ? 1 : zoomSteps[Math.max(0, Math.min(zoomSteps.length - 1, index + direction))]; await setZoom(value); await setSetting('ui.zoom', String(value)); window.dispatchEvent(new CustomEvent('tss:setting-changed', { detail: { key: 'ui.zoom', value: String(value) } })); } catch (err) { showToast(`缩放失败：${err}`, 'error'); } }

const receive = () => { void openNewTicket(); };

const root = document.querySelector<HTMLDivElement>('#app')!;
root.textContent = '';
const deviceRoute = host.device?.(window);
const shell = initShell(root, {
  device: !!deviceRoute,
  onFilter: changeScope,
  onView: view => { void go(view); },
  onNewTicket: receive,
  onNewProject: () => openProjectDialog({ onSaved: p => { void openProject(p.id); } }),
  onProject: id => { void openProject(id); },
});

async function openReference(documentId: number, chunkId?: number, source?: PackSource, term?: string): Promise<void> {
  if (!await go('library')) return;
  if (!await knowledge.openDocument(documentId, chunkId, source, term) && active === 'library') {
    showToast('找不到对应的原文，请核对产品线、系列和资源包版本。', 'info');
  }
}

const devicePage = deviceRoute && createDevicePage(deviceRoute, {
  openDocument: openReference,
  openTicket: (id, created) => {
    if (created) void tickets.refresh();
    void openSession(id, ++navigationRevision, created);
  },
});
if (devicePage) shell.container('device').append(devicePage.element);

const tickets = createTicketDesk({ onSelect: openSession, onNew: receive, onPending: shell.setPending });
shell.container('tickets').append(tickets.element);

const newTicket = createTicketIntake({
  getPack: () => currentPack,
  onSubmit: submit => start(submit, submit.project_id),
  onDraft: shell.setDraft,
  onDocument: openReference,
  onCase: id => { void go('cases').then(opened => { if (opened) void cases.openLocal(id); }); },
  onBack: () => { void go('tickets'); },
});
shell.container('intake').append(newTicket.element);

async function openNewTicket(prefill: TicketPrefill = {}): Promise<void> {
  if (active === 'device' && devicePage && !Object.keys(prefill).length) { devicePage.startNew(); return; }
  await go('intake', undefined, prefill);
}

window.addEventListener('tss:new-ticket', event => {
  void openNewTicket((event as CustomEvent<TicketPrefill>).detail);
});

const project = createProjectPage({
  onNewTicket: prefill => { void openNewTicket(prefill); },
  onOpenSession: id => { void openSession(id); },
  onProjectChanged: () => { void shell.sites.refresh(); },
  onProjectDeleted: () => { void go('project'); },
});
const session = createSessionView({
  onBack: backFromSession,
  onToggleTicketQueue: () => setQueueVisible(!tickets.isQueueVisible()),
  onTicketArtifactChange: open => {
    setQueueVisible(!open);
    if (!open && active === 'tickets') void tickets.refresh();
  },
  onDocumentStudio: (mode, context) => {
    void go('docs').then(opened => {
      if (opened) window.dispatchEvent(new CustomEvent('tss:open-document-studio', {
        detail: { mode, ...context },
      }));
    });
  },
  onSessionsChanged: () => {
    void tickets.refresh();
  },
  onSessionDeleted: () => {
    tickets.clear(session.element);
    void go('tickets');
  },
  listProjectsForMove: listProjects,
  onOpenParam: async (code, doc) => await go('library') && await knowledge.openParameter(code, doc),
  onOpenFaultCode: async (code, doc) => await go('library') && await knowledge.openFaultCode(code, doc),
});
shell.container('project').append(project.element);
shell.container('session').append(session.element);
const knowledge = new KnowledgePageController(shell.container('library'), (query, series, line) => {
  void go('quick').then(ok => { if (ok && active === 'quick') quick.showText(query, series, line); });
});
const cases = createCaseCenter({
  onOpenTicket: (id, recordId) => {
    void openSession(id).then(() => {
      if (recordId !== undefined && session.getCurrentSessionId() === id) void session.editCase(recordId);
    });
  },
});
shell.container('cases').append(cases.element);
const help = createHelpPage();
shell.container('help').append(help.element);
const quick = createQuickPage(shell.container('quick'), {
  onOpenText: (hit, term) => { void openReference(hit.document_id, hit.chunk_id, hit.pack_source, term); },
  onTroubleshoot: async (code: string, series: string, line?: PackLine) => {
    const duplicates = currentPack?.members?.filter(item => item.product_series.includes(series)) ?? [];
    if (!newTicket.isDirty() && line && duplicates.length > 1 && !await changeScope(line)) return;
    await openNewTicket({ fault_code: code, series });
  },
  onOpenFaultCode: (code, doc, source) => { void go('library').then(ok => { if (ok) void knowledge.openFaultCode(code, doc, source); }); },
  onOpenParam: (code, doc) => { void go('library').then(ok => { if (ok) void knowledge.openParameter(code, doc); }); },
});
async function openReviewTicket(id: number): Promise<void> {
  const revision = ++navigationRevision;
  try {
    const detail = await getSession(id);
    if (revision !== navigationRevision) return;
    if (detail?.session.kind !== 'troubleshoot') {
      showToast('这条复盘记录没有可打开的排查工单。', 'info');
      return;
    }
    await openSession(id, revision);
  } catch (err) {
    showToast('读取排查工单失败：' + String(err), 'error');
  }
}

const analytics = createAnalyticsPage({
  onOpenSession: id => { void openReviewTicket(id); },
  onOpenFaultCode: code => { void go('quick').then(ok => { if (ok) quick.showFaultCode(code); }); },
  onOpenPpt: range => { void openMonthlyPpt(range); },
});
shell.container('analytics').append(analytics.element);

const docs = createDocsPage(() => currentPack, () =>
  session.getCurrentKind() === 'troubleshoot' ? session.getCurrentSessionId() : null);
shell.container('docs').append(docs.element);
window.addEventListener('tss:open-document-studio', event => {
  const { mode, sessionId, recordId } = (event as CustomEvent<{ mode: DocumentStudioMode } & DocumentStudioContext>).detail;
  if (mode === 'ppt') void docs.openPpt('8d', { sessionId });
  else void docs.openReport(mode === 'eightd' ? 'eightd' : 'troubleshoot', sessionId, recordId);
});

export async function openMonthlyPpt(range: AnalyticsRange): Promise<void> {
  if (await go('docs')) await docs.openMonthlyPpt(range);
}
window.addEventListener('tss:open-monthly-ppt', event => {
  const range = (event as CustomEvent<{ range: AnalyticsRange }>).detail?.range;
  if (range && ['7d', '30d', 'month', 'all'].includes(range)) void openMonthlyPpt(range);
});

const shortcuts = SHORTCUT_GROUPS.flatMap(group => group.items);
function shortcut(e: KeyboardEvent, keys: string[]): boolean { const ctrl = keys[0] === 'Ctrl'; if (ctrl !== (e.ctrlKey || e.metaKey) || e.altKey) return false; const expected = keys[ctrl ? 1 : 0]; const key = e.key.toLowerCase(); if (expected === '1 / 2 / 3') return ['1','2','3'].includes(key) && !e.shiftKey; if (expected === '+') return key === '+' || key === '='; if (expected === '−') return key === '-' || key === '−'; return key === expected.toLowerCase() && !e.shiftKey; }
window.addEventListener('keydown', e => {
  if (e.defaultPrevented || e.isComposing) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  const dev = (import.meta as ImportMeta & { env: { DEV: boolean } }).env.DEV;
  if (key === 'f5' || (ctrl && (['r','p','s','u','f'].includes(key) || (e.shiftKey && (key === 'j' || (key === 'i' && !dev)))))) {
    e.preventDefault();
    return;
  }
  if (document.querySelector('dialog[open], .project-dialog-overlay, .d15-modal, .sv-modal')) return;
  const item = shortcuts.find(x => shortcut(e, x.keys));
  if (!item) return;
  const actions: Record<string, () => void> = {
    '受理新工单': receive,
    '设置': () => openSettings('general'),
    '使用指南': () => void go('help'),
    '键盘快捷键': openShortcutsDialog,
    '支持工单 / 知识与速查 / 案例库': () => void go(({ '1':'tickets', '2':'library', '3':'cases' } as const)[key as '1' | '2' | '3']),
    '成果复盘': () => void go('analytics'),
    '放大': () => void changeZoom(1),
    '缩小': () => void changeZoom(-1),
    '实际大小': () => void changeZoom(0),
  };
  const action = actions[item.action];
  if (action) { e.preventDefault(); action(); }
});
document.addEventListener('contextmenu', e => e.preventDefault());
document.addEventListener('dragstart', e => { if ((e.target as Element).closest('img, a')) e.preventDefault(); });
window.addEventListener('wheel', e => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); if (e.deltaY) void changeZoom(e.deltaY < 0 ? 1 : -1); } }, { passive: false });

async function init(): Promise<void> {
  try {
    const error = await getUserDbStatus();
    if (error) showToast('用户数据不可用：' + error, 'error');
    const restored = await restoreLastPack();
    if (restored.info) {
      currentPack = restored.info;
      packPath = restored.path ?? '';
    } else {
      currentPack = await getCurrentPack();
    }
    if (restored.error) showToast('部分资料未恢复，请在系统设置中核对。' + restored.error, 'error');
    updatePack();
    await tickets.refresh();
    const settings = await getSettings('');
    await setZoom(Number(settings['ui.zoom'] || 1));
    if (devicePage && navigationRevision === 0) {
      await go('device');
      return;
    }
    const lastId = Number(settings['session.last_id']);
    if (navigationRevision === 0 && settings['ui.startup'] === 'last_session' && Number.isSafeInteger(lastId) && lastId > 0 && await getSession(lastId)) {
      if (navigationRevision === 0) await openSession(lastId);
    } else {
      const ticket = tickets.preferredId();
      if (ticket !== undefined && navigationRevision === 0) await openSession(ticket);
      else if (navigationRevision === 0 && tickets.isEmpty()) await go('intake');
    }
  } catch (err) {
    console.error('启动失败', err);
    showToast('启动时读取数据失败：' + err, 'error');
  }
}

watchDrafts(() => devicePage?.isDirty() || session.hasUnsentText() || session.isDirty() || docs.isDirty() || newTicket.isDirty() || hasPendingChecklist());
const preferences = createSupportClient({
  refresh(pack, path) { currentPack = pack; packPath = path; updatePack(); },
  width: value => session.setDefaultWidth(value),
  resume: () => { if (active === 'intake') newTicket.resume(); },
  toolTarget() {
    const view = active;
    const field = view === 'intake' ? '.ticket-description' : view === 'tickets' ? '.sv-bottom .cmp-textarea'
      : view === 'device' ? '.device-intake:not([hidden]) textarea' : '';
    if (!field) return;
    const input = shell.container(view).querySelector<HTMLTextAreaElement>(field);
    if (!input || input.disabled) return;
    const id = session.getCurrentSessionId();
    return {
      label: view === 'tickets' ? '工单 #' + id : view === 'device' ? '设备工单' : '受理草稿',
      append(text: string) {
        if (view !== active || id !== session.getCurrentSessionId() || input.disabled || !input.isConnected ||
            input !== shell.container(view).querySelector(field)) return false;
        const next = [input.value.trimEnd(), '【常用工具计算结果】\n' + text].filter(Boolean).join('\n\n');
        if (input.maxLength > 0 && next.length > input.maxLength) return false;
        input.value = next;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.setSelectionRange(next.length, next.length);
        draftChanged();
        return true;
      },
    };
  },
  licenses: openLicensesDialog,
});
void init().finally(() => host.ready(window, preferences));
