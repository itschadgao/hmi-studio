import { sectionName } from './sectionTitle';
import { canReuseModel, packMatches, sourceLabel } from './packSource';
import { renderChecklist } from "./checklist";
import { draftChanged } from './host';
import { createSelectMenu } from "./selectMenu";
import './styles/session-view.css';
import { Wrench, BookOpen, PenLine, FolderArchive, MoreHorizontal, ChevronLeft, List } from './lucide';
import { icon } from './icons';
import { createComposer, type ComposerHandle, type ComposerSubmit } from './composer';
import { createActionMenu } from './actionMenu';
import { createSidePanel, SIDE_TAB_LABELS, type SidePanelHandle, type SideTab, type DocumentStudioContext, type DocumentStudioMode } from './sidePanel';
import { renderTroubleshootTurn, renderLookupTurn, renderLinkTurn, type TurnActions } from './turnViews';
import { deviceHandoff } from './deviceHandoff';
import { setTicketSolved, ticketSource, chunkContext, createSession, deleteSession, getRecord, getSession, getSettings, listLocalCases, listRecords, moveSession, renameSession, sessionLinkRecord, sessionLookup, sessionTroubleshoot, setRating } from './api';
import { hideAiModelNames } from './aiRuntime';
import { parseAiResult, renderAiRecord, type AiCardActions } from './aiAnswer';
import type { AiSource } from './types';
import { localIsoNow, formatShortDate } from './time';
import { showToast } from './ui';
import { createPageHeader } from './pageHeader';
import { createEmptyState } from './emptyState';
import type { ChunkHit, PackInfoDto, Project, Rating, Record as LocalRecord, RetrievalResult, SessionDetail, SessionKind, SessionTurn } from './types';

export interface SessionViewOptions {
  onBack: () => void;
  onToggleTicketQueue: () => void;
  onTicketArtifactChange: (open: boolean) => void;
  onDocumentStudio?: (mode: DocumentStudioMode, context: DocumentStudioContext) => void;
  onOpenParam: (code: string, documentId?: number) => Promise<boolean>;
  onOpenFaultCode: (code: string, documentId?: number) => Promise<boolean>;
  onSessionsChanged: () => void;
  onSessionDeleted: (sessionId: number) => void;
  listProjectsForMove: () => Promise<Project[]>;
}
export interface SessionViewHandle {
  element: HTMLElement;
  open(sessionId: number, reload?: boolean): Promise<boolean>;
  startNew(submit: ComposerSubmit, projectId: number | null, onTicketOpened?: (sessionId: number) => void): Promise<number>;
  getCurrentKind(): SessionKind | null;
  setTicketQueueVisible(visible: boolean): void;
  closeTicketArtifact(): void;
  setDefaultWidth(value: string): void;
  updatePack(pack: PackInfoDto | null): void;
  getCurrentSessionId(): number | null;
  editCase(recordId: number): Promise<void>;
  externalCase(id: number, draft: import("./types").CaseDraft): Promise<void>;
  isDirty(): boolean;
  hasUnsentText(): boolean;
  discardEditorChanges(): void;
}

const labels: Record<SessionKind, string> = { troubleshoot: '排查故障', lookup: '查资料', report: '写服务报告', case: '整理案例' };
const icons = { troubleshoot: Wrench, lookup: BookOpen, report: PenLine, case: FolderArchive };
/** 设置里右侧面板默认宽度（ui.side_width）对应的像素值（F45） */
const SIDE_WIDTH_BY_SETTING: Record<string, number> = { narrow: 380, standard: 420, wide: 560 };
const DEFAULT_SIDE_WIDTH = 420;

function div(cls: string, text?: string): HTMLElement { const e = document.createElement('div'); e.className = cls; if (text !== undefined) e.textContent = text; return e; }
function button(text: string, handler: () => void): HTMLButtonElement { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.addEventListener('click', handler); return b; }
function words(s: string): string[] { return s.split(/[\s，。；、,.!?！？:：]+/).filter(Boolean); }
/** AI 记录的 records.model 是大模型名，不是产品型号：给"型号"位置用时去掉（F50） */
function productRecord<T extends { mode: string; model: string | null }>(rec: T): T { return rec.mode === 'ai' ? { ...rec, model: null } : rec; }
/** 删除前要不要弹确认：设置里 ui.confirm_delete 为 off 时直接删；读不到设置按要确认处理（F45） */
async function shouldConfirmDelete(): Promise<boolean> {
  try { const settings = await getSettings('ui.confirm_delete'); return settings['ui.confirm_delete'] !== 'off'; } catch { return true; }
}

export function createSessionView(opts: SessionViewOptions): SessionViewHandle {
  const root = div('sv-root');
  const center = div('sv-center');
  // 页面头部换成统一组件（F45）：可编辑标题 + 类型 / 项目小标签 + ⋯ 菜单
  const kindEl = div('sv-kind'); const projectEl = div('sv-project');
  const facts = document.createElement('dl'); facts.className = 'sv-facts'; facts.hidden = true;
  const solvedEl = div('sv-solved'); solvedEl.hidden = true;
  const solveButton = button('标记已解决', () => { void toggleSolved(); }); solveButton.className = 'btn sv-solve';
  solveButton.hidden = true;
  let solvedAt: string | null = null;
  const menuWrap = div('sv-menu-wrap'); const menu = div('sv-menu'); menu.hidden = true;
  const menuButton = button('', () => { menu.hidden = !menu.hidden; }); menuButton.className = 'sv-menu-button';
  menuButton.title = '会话操作'; menuButton.setAttribute('aria-label', '会话操作'); menuButton.setAttribute('aria-haspopup', 'menu');
  menuButton.append(icon(MoreHorizontal, 18));
  menuWrap.append(menuButton, menu);
  const header = createPageHeader({ title: '会话', editableTitle: true, badges: [kindEl, projectEl, solvedEl], actions: [solveButton, menuWrap] });
  const back = button('返回', opts.onBack);
  back.className = 'sv-back';
  back.prepend(icon(ChevronLeft, 15));
  const trail = div('sv-trail');
  trail.append(back);
  // 页头和对话列同宽居中（F56）
  const queueButton = button('收起列表', () => {
    if (side.isCollapsed()) opts.onToggleTicketQueue();
    else side.collapse(true);
  });
  queueButton.className = 'btn sv-ticket-toggle';
  queueButton.setAttribute('aria-controls', 'ticket-queue');
  queueButton.setAttribute('aria-expanded', 'true');
  queueButton.prepend(icon(List, 15));
  const ticketToolbar = div('sv-ticket-toolbar');
  const artifactTabs = div('ticket-segments sv-artifact-tabs');
  artifactTabs.setAttribute('role', 'group');
  artifactTabs.setAttribute('aria-label', '诊断详情面板');
  const tabs = new Map<SideTab, HTMLButtonElement>();
  for (const tab of Object.keys(SIDE_TAB_LABELS) as SideTab[]) {
    const action = button(SIDE_TAB_LABELS[tab], () => openArtifact(tab));
    action.className = 'ticket-segment';
    action.setAttribute('aria-pressed', 'false');
    tabs.set(tab, action);
    artifactTabs.append(action);
  }
  const documentMenu = createActionMenu('生成文档', ([
    ['report', '故障排查报告（Word）'], ['eightd', '8D 报告（Word）'], ['ppt', '故障复盘 8D（PPT）'],
  ] as const).map(([mode, label]) => ({ label, run: () => openDocument(mode) })));
  ticketToolbar.append(queueButton, artifactTabs, documentMenu);
  const headWrap = div('sv-head'); headWrap.append(ticketToolbar, trail, header.element, facts);
  /** 会话标题输入框（可编辑标题，只读时显示省略号） */
  const title = header.titleInput as HTMLInputElement;
  const stream = div('sv-stream'); const banner = div('sv-demo', '演示资源包 — 内容为虚构示例，不可用于实际排查'); banner.hidden = true;
  const packPrompt = div('sv-pack-prompt', '当前未加载手册。仍可跟进工单，后续可在「设置 → 资源包」中加载。');
  const handoff = div('device-source');
  const turns = div('sv-turns'); stream.append(handoff, banner, packPrompt, turns);
  const bottom = div('sv-bottom'); center.append(headWrap, stream, bottom); root.append(center);

  let detail: SessionDetail | null = null;
  let pack: PackInfoDto | null = null;
  let composer: ComposerHandle | null = null;
  let citeRevision = 0;
  const ticketLayout = () => detail?.session.kind === 'troubleshoot';

  // ---- 右侧面板宽度：默认值来自设置 ui.side_width，用户拖过的宽度优先（F45）----
  let sideDefaultWidth = DEFAULT_SIDE_WIDTH;
  let sideDraggedWidth: number | null = null;
  // 右侧面板默认收起，对话独占宽度；点出处、写服务报告、整理案例时才推出（F56）
  let savedSideCollapsed = true;
  function widthForPanel(): number { return ticketLayout() ? sideDefaultWidth : sideDraggedWidth ?? sideDefaultWidth; }
  /** 面板推出且对话区会小于 480px 时改成覆盖模式（盖在对话上方，不推开）（F56） */
  const MIN_CENTER_WIDTH = 480;
  function updateSideLayout(): void {
    const open = !side.isCollapsed();
    const overlay = !ticketLayout() && open && root.clientWidth - side.getWidth() < MIN_CENTER_WIDTH;
    root.classList.toggle('is-side-overlay', overlay);
  }
  function sideOptions(width: number, collapsed: boolean) {
    return {
      ticketLayout: ticketLayout(),
      confirmReplace: () => ask('替换草稿？', '切换排查记录会覆盖当前草稿的手工修改。', '替换'),
      onTabChange: syncArtifactTabs,
      onOpenParam: opts.onOpenParam,
      onOpenFaultCode: opts.onOpenFaultCode,
      initialWidth: width,
      initialCollapsed: collapsed,
      onCollapsedChange: (collapsed: boolean) => {
        savedSideCollapsed = collapsed;
        updateSideLayout();
        syncArtifactTabs();
        if (ticketLayout()) {
          opts.onTicketArtifactChange(!collapsed);
          if (collapsed) queueButton.focus();
        }
      },
      onWidthChange: () => { updateSideLayout(); },
      getDefaultRecordId: () => defaultRecordId(),
      getSessionId: () => detail?.session.id ?? null,
      getProjectSensitiveTerms: () => [currentProject?.name, currentProject?.site].filter((term): term is string => !!term),
    };
  }
  /** 用给定宽度重建右侧面板；收起状态沿用当前值 */
  function rebuildSide(width: number): void {
    savedSideCollapsed = side.isCollapsed();
    const old = side.element;
    side = createSidePanel(sideOptions(width, savedSideCollapsed));
    old.replaceWith(side.element);
    updateSideLayout();
  }
  let side: SidePanelHandle = createSidePanel(sideOptions(widthForPanel(), savedSideCollapsed));
  root.append(side.element);
  function syncArtifactTabs(): void {
    for (const [key, tab] of tabs) {
      tab.setAttribute('aria-pressed', String(!side.isCollapsed() && key === side.getTab()));
    }
  }
  function openArtifact(tab: SideTab): void {
    if (tab !== 'source') citeRevision++;
    side.setTab(tab);
    side.collapse(false);
    const id = defaultRecordId();
    if (tab === 'reply' && id !== null) void showEditor('reply', id);
  }
  /** 服务报告和演示文稿只在「文档输出」编辑，默认带入最近一次排查。 */
  function openDocument(mode: DocumentStudioMode, recordId = defaultRecordId()): void {
    if (detail) opts.onDocumentStudio?.(mode, { sessionId: detail.session.id, recordId });
  }
  // 窗口或面板宽度变了，重新判断其他会话要不要覆盖模式
  new ResizeObserver(() => updateSideLayout()).observe(root);

  let openSerial = 0;
  let currentProject: Project | undefined;
  /** 本会话最近一次排查的记录编号：右侧"报告"/"案例"标签还没载入记录时默认用它（F38） */
  function defaultRecordId(): number | null {
    if (!detail) return null;
    let lastId: number | null = null; let lastSeq = -1;
    for (const turn of detail.turns) {
      if (turn.kind !== 'troubleshoot' || turn.record_id === null) continue;
      if (turn.seq >= lastSeq) { lastSeq = turn.seq; lastId = turn.record_id; }
    }
    return lastId;
  }
  const scrollDown = () => { stream.scrollTop = stream.scrollHeight; };
  function resetSide(): void {
    // 用户拖过的宽度优先：先记下来，再用它重建面板
    const current = side.getWidth();
    if (!side.element.classList.contains('is-ticket-artifact') && sideDraggedWidth === null && current !== sideDefaultWidth) {
      sideDraggedWidth = current;
    }
    citeRevision++;
    rebuildSide(widthForPanel());
    syncArtifactTabs();
    draftChanged();
  }
  // Change the panel geometry in place, keeping the current form and unsaved edits.
  function setDefaultWidth(value: string) {
    const width = SIDE_WIDTH_BY_SETTING[value];
    if (!width) return;
    sideDefaultWidth = width;
    if (ticketLayout() || sideDraggedWidth === null) side.setWidth(width);
  }
  void getSettings('ui.side_width').then(values => setDefaultWidth(values['ui.side_width'] ?? ''))
    .catch(err => console.warn('读取右侧面板宽度设置失败', err));
  function ask(titleText: string, message: string, okText = '确定'): Promise<boolean> {
    return new Promise(resolve => {
      const overlay = div('sv-modal'); const card = div('sv-modal-card'); card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true');
      const heading = div('sv-modal-title', titleText); const body = div('sv-modal-text', message); const actions = div('sv-modal-actions');
      const finish = (answer: boolean) => { overlay.remove(); resolve(answer); };
      const cancel = button('取消', () => finish(false)); const ok = button(okText, () => finish(true)); ok.className = 'sv-primary';
      actions.append(cancel, ok); card.append(heading, body, actions); overlay.append(card);
      document.body.append(overlay);
      cancel.focus();
      overlay.addEventListener('keydown', e => { if (e.key === 'Escape') finish(false); });
    });
  }
  const hasUnsentText = () => !!bottom.querySelector<HTMLTextAreaElement>('.cmp-textarea')?.value.trim();
  async function permitSwitch(): Promise<boolean> {
    return !(side.isDirty() || hasUnsentText()) || await ask('切换工单？', '当前工单还有未保存的修改或未发送的内容，切换后会丢失。', '放弃并切换');
  }
  function updateHeader(): void {
    draftChanged();
    if (!detail) return; title.value = detail.session.title; title.readOnly = true; title.title = detail.session.title;
    kindEl.replaceChildren(icon(icons[detail.session.kind], 14), document.createTextNode(ticketLayout() ? '工单 #' + detail.session.id : labels[detail.session.kind]));
    projectEl.hidden = detail.session.project_id === null;
    projectEl.textContent = detail.session.project_id === null ? '' : '加载项目…';
    setProject(undefined);
    const id = detail.session.project_id;
    if (id !== null) void opts.listProjectsForMove().then(projects => { if (detail?.session.project_id === id) { const p = projects.find(x => x.id === id); projectEl.textContent = p?.name ?? '项目已不存在'; setProject(p); } }).catch(() => { if (detail?.session.project_id === id) { projectEl.textContent = '项目读取失败'; setProject(undefined); } });
  }
  function setProject(p: Project | undefined): void {
    currentProject = p;
    side.refreshProjectSensitiveInfo();
  }
  function updateFacts(record: LocalRecord): void {
    if (detail?.session.kind !== 'troubleshoot' || record.id !== defaultRecordId()) return;
    const product = productRecord(record);
    facts.replaceChildren();
    for (const [label, value] of [['型号', product.model], ['故障码', product.fault_code], ['负载', product.load_type]]) {
      const text = value?.trim();
      if (!text || text === '不限') continue;
      const pair = div('sv-fact');
      const term = document.createElement('dt');
      const data = document.createElement('dd');
      term.textContent = label;
      data.textContent = text;
      pair.append(term, data);
      facts.append(pair);
    }
    facts.hidden = !facts.childElementCount;
  }
  function showSolved(value: string | null): void {
    solvedAt = value;
    solveButton.hidden = !ticketLayout();
    solveButton.textContent = value ? '重新打开' : '标记已解决';
    solvedEl.hidden = !value || !ticketLayout();
    solvedEl.textContent = value ? '已解决 · ' + value.slice(5, 10) : '';
  }
  // Solving is the engineer's own decision. It leads straight to the case, which still needs a written cause and remedy.
  async function toggleSolved(): Promise<void> {
    const current = detail;
    if (!current || solveButton.disabled) return;
    const next = solvedAt ? null : localIsoNow();
    solveButton.disabled = true;
    try {
      await setTicketSolved(current.session.id, next);
      opts.onSessionsChanged();
      if (detail !== current) return;
      showSolved(next);
      const record = defaultRecordId();
      if (!next || record === null) { showToast(next ? '已标记解决' : '已重新打开工单', 'success'); return; }
      const written = (await listLocalCases().catch(() => null))?.cases.some(item => item.session_id === current.session.id);
      if (detail !== current) return;
      if (written) { showToast('已标记解决，案例已在案例库中', 'success'); return; }
      if (side.isDirty()) { showToast('已标记解决。右侧内容还没保存，处理完后可在「案例沉淀」编写案例', 'info'); return; }
      showToast('已标记解决，请补全原因和处理过程，方便下次查找', 'success');
      await showEditor('case', record);
    } catch (err) {
      showToast('更新工单状态失败：' + err, 'error');
    } finally { solveButton.disabled = false; }
  }
  function editTitle(): void { title.readOnly = false; title.focus(); title.select(); }
  async function saveTitle(): Promise<void> {
    if (title.readOnly || !detail) return; const name = title.value.trim();
    if (!name) { title.value = detail.session.title; title.readOnly = true; return; }
    const editing = detail;
    try { await renameSession(editing.session.id, name); if (detail !== editing) return; editing.session.title = name; title.readOnly = true; title.title = name; draftChanged(); opts.onSessionsChanged(); } catch (err) { showToast(`改名失败：${err}`, 'error'); }
  }
  title.addEventListener('click', editTitle); title.addEventListener('blur', () => void saveTitle()); title.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); void saveTitle(); } else if (e.key === 'Escape' && detail) { title.value = detail.session.title; title.title = detail.session.title; title.readOnly = true; title.blur(); } });
  function buildMenu(): void {
    menu.replaceChildren();
    menu.append(button('重命名', () => { menu.hidden = true; editTitle(); }), button('移到现场档案…', () => { void showMoveMenu(); }), button('删除会话', () => { menu.hidden = true; void removeSession(); }));
  }
  async function showMoveMenu(): Promise<void> {
    menu.replaceChildren(div('sv-menu-label', '移到现场档案'));
    try {
      const projects = await opts.listProjectsForMove();
      for (const p of projects) menu.append(button(p.name, () => { void moveTo(p.id); }));
      menu.append(button('移出现场档案', () => { void moveTo(null); }), button('返回', buildMenu));
    } catch (err) { showToast(`读取项目失败：${err}`, 'error'); buildMenu(); }
  }
  async function moveTo(id: number | null): Promise<void> { if (!detail) return; try { await moveSession(detail.session.id, id); detail.session.project_id = id; menu.hidden = true; updateHeader(); opts.onSessionsChanged(); } catch (err) { showToast(`移动会话失败：${err}`, 'error'); } }
  async function removeSession(): Promise<void> {
    if (!detail) return; const id = detail.session.id;
    // 设置里关掉"删除会话前确认"就不弹（F45）
    if (await shouldConfirmDelete()) {
      if (!await ask('删除这个会话？', '它的全部排查记录和案例草稿会一起删除；已导出的案例文件不受影响。', '删除')) return;
    }
    try { const deleted = await deleteSession(id); if (!deleted) showToast('会话已不存在', 'info'); detail = null; opts.onSessionsChanged(); opts.onSessionDeleted(id); } catch (err) { showToast(`删除会话失败：${err}`, 'error'); }
  }
  buildMenu();
  function actions(highlight: string[], source: { pack_id?: string | null; pack_version?: string | null }): TurnActions {
    return {
      onOpenSource: hit => {
        const saved = hit.pack_source ?? source;
        if (!packMatches(pack, saved)) {
          const label = sourceLabel(hit.pack_source) || (source.pack_id === 'multi-pack' ? '' : [source.pack_id, source.pack_version].filter(Boolean).join(' '));
          showToast('请在设置中恢复原资源包' + (label ? '（' + label + '）' : '') + '，再核对上下文。', 'info');
          return;
        }
        const pack_source = hit.pack_source ?? pack?.members?.find(m => m.pack_id === source.pack_id && m.pack_version === source.pack_version);
        void side.showSource({ ...hit, pack_source }, highlight).catch(err => showToast('打开原文失败：' + err, 'error'));
      },
      onRate: (id, rating) => { void rate(id, rating); },
      onStartReport: id => openDocument('report', id),
      onStartCase: id => { void showEditor('case', id); },
      onStartReply: id => { void showEditor('reply', id); },
    };
  }
  /** AI 引用 → 右侧原文需要的 ChunkHit：出处来自 AiResult，正文按段落编号现读 */
  async function sourceToHit(s: AiSource): Promise<ChunkHit> {
    const chunks = (await chunkContext(s.chunk_id, 0, 0)) ?? [];
    const target = chunks.find(c => c.is_target) ?? chunks[0];
    if (!target) throw new Error('当前资源包里找不到这段原文（可能已换包）');
    return { chunk_id: s.chunk_id, document_title: s.document_title, doc_type: 'manual', doc_version: null, source_class: '', section: s.section ?? target.section, page_start: s.page_start ?? target.page_start, page_end: s.page_end ?? target.page_end, print_page_start: s.print_page_start ?? target.print_page_start, print_page_end: s.print_page_end ?? target.print_page_end, kind: target.kind, text: target.text, score: 0, document_id: 0, product_series: null, param: target.param };
  }
  function matchesPack(source?: { pack_id: string; pack_version: string }): boolean {
    if (pack && (source ? packMatches(pack, source) : !pack.members?.length)) return true;
    showToast('请在设置中加载这条记录对应版本的资源包，再查阅原文。', 'info');
    return false;
  }
  function openCite(s: AiSource, note: string, source?: { pack_id: string; pack_version: string }): void {
    if (!matchesPack(source)) return;
    const revision = ++citeRevision;
    const panel = side;
    const activePack = pack;
    if (ticketLayout()) openArtifact('source');
    void sourceToHit(s).then(hit => {
      if (revision === citeRevision && panel === side && pack === activePack
        && (!ticketLayout() || (!panel.isCollapsed() && panel.getTab() === 'source'))) {
        return panel.showSource(hit, [], note);
      }
    }).catch(err => {
      if (revision === citeRevision && panel === side) showToast('打开原文失败：' + err, 'error');
    });
  }
  function aiActions(): AiCardActions {
    return {
      onFollowUpAi: followUpFromChecklist,
      onInsertComposer: prompt => composer?.setText(prompt),
      onCite: openCite,
      onShowSources: (sources, numbers, sourcePack) => {
        if (!matchesPack(sourcePack)) return;
        citeRevision++;
        side.showSourceList(`本次回答引用的 ${sources.length} 段原文`, sources.map(s => {
          const n = numbers.get(s.chunk_id) ?? 0;
          return { num: n, doc: s.document_title, section: sectionName(s.section) ?? '（无章节）', open: () => openCite(s, `引用 [${n}]`, sourcePack) };
        }).sort((a, b) => a.num - b.num));
      },
      onRate: (id, rating) => { void rate(id, rating); },
      onStartReport: id => openDocument('report', id),
      onStartCase: id => { void showEditor('case', id); },
      onStartReply: id => { void showEditor('reply', id); },
    };
  }
  async function followUpFromChecklist(prompt: string): Promise<void> {
    const id = detail?.session.id;
    if (id === undefined) return;
    showToast('已将实测反馈填入输入框，请核对后检索', 'info');
    composer?.setText(prompt);
  }
  async function showEditor(kind: 'case' | 'reply', id: number): Promise<void> {
    try {
      if (kind === 'case') await side.showCase(id);
      else await side.showReply(id);
    } catch (err) { showToast(`打开编辑面板失败：${err}`, 'error'); }
  }
  async function rate(id: number, rating: Rating | null): Promise<void> {
    try { await setRating(id, rating); opts.onSessionsChanged(); const rec = await getRecord(id); const node = turns.querySelector<HTMLElement>(`[data-record-id="${id}"]`); if (rec && node) node.replaceWith(renderRecord(rec)); } catch (err) { showToast(`保存评价失败：${err}`, 'error'); }
  }
  function renderRecord(rec: LocalRecord): HTMLElement {
    updateFacts(rec);
    if (rec.mode === 'ai') {
      const ai = parseAiResult(rec.result_json); if (!ai) throw new Error('历史回答记录无效');
      return renderAiRecord(rec, ai, aiActions());
    }
    const result = JSON.parse(rec.result_json) as RetrievalResult;
    if (!result || !Array.isArray(result.fault_codes) || !Array.isArray(result.materials) || !Array.isArray(result.similar_cases)) throw new Error('记录内容无效');
    const node = renderTroubleshootTurn({ ...rec, result }, actions(words([rec.fault_code, rec.symptom].filter(Boolean).join(' ')), rec));
    if (result.external?.channel === 'mcp') {
      const note = div('mcp-note');
      note.append(div('mcp-note-label', (result.external.demo ? '演示 · ' : '') + ((result.external.note || result.external.steps?.length) ? 'MCP 整理意见 · 待工程师核对' : '由 MCP 录入')));
      if (result.external.note) note.append(div('mcp-note-body', result.external.note));
      const steps = result.external.steps;
      if (Array.isArray(steps) && steps.length && steps.every(step => typeof step === 'string')) {
        note.append(renderChecklist(rec.id, steps, { followUp: followUpFromChecklist }));
      }
      node.firstElementChild?.after(note);
    }
    node.dataset.recordId = String(rec.id);
    return node;
  }
  function missing(): HTMLElement { return createEmptyState({ icon: 'file-x', title: '这一轮的排查记录已删除或无法读取' }); }
  async function renderTurn(turn: SessionTurn, cached?: LocalRecord | null): Promise<{ node: HTMLElement; linked?: { kind: 'report' | 'case'; id: number } }> {
    try {
      if (turn.kind === 'lookup') {
        const params = JSON.parse(turn.params_json ?? '{}') as { doc_type?: string | null; product_series?: string | null; pack_id?: string; pack_version?: string; demo?: boolean };
        const hits = JSON.parse(turn.payload_json ?? '[]') as ChunkHit[]; if (!Array.isArray(hits)) throw new Error('检索结果无效');
        return { node: renderLookupTurn({ query: turn.query ?? '', created_at: turn.created_at, params: { doc_type: params.doc_type ?? null, product_series: params.product_series ?? null }, hits, demo: params.demo }, actions(words(turn.query ?? ''), params)) };
      }
      const rec = turn.record_id === null ? null : cached === undefined ? await getRecord(turn.record_id) : cached;
      if (!rec) return { node: missing() };
      if (turn.kind === 'troubleshoot') return { node: renderRecord(rec) };
      return { node: renderLinkTurn(turn.kind, productRecord(rec), () => openDocument('report', rec.id)), linked: { kind: turn.kind, id: rec.id } };
    } catch { return { node: turn.kind === 'lookup' ? createEmptyState({ icon: 'file-x', title: '这一轮的资料检索结果无法读取' }) : missing() }; }
  }
  function configureBottom(kind: SessionKind, initial?: ComposerSubmit): void {
    bottom.replaceChildren(); composer = null;
    if (kind === 'report' || kind === 'case') { bottom.append(div('sv-muted', (kind === 'report' ? '在「文档输出」编辑服务报告；' : '在右侧面板编辑；') + '要基于另一次排查，请新建会话')); return; }
    const c = createComposer({ kinds: ['troubleshoot', 'lookup'], initialKind: initial?.kind === 'lookup' || initial?.kind === 'troubleshoot' ? initial.kind : kind, defaults: initial?.params, onSubmit: send });
    composer = c; c.setPackSeries(pack?.product_series ?? []); bottom.append(c.element);
    draftChanged();
    if (initial) { const textarea = c.element.querySelector('textarea'); if (textarea) { textarea.value = initial.text; textarea.dispatchEvent(new Event('input', { bubbles: true })); } }
  }
  async function openInternal(id: number, checkDirty: boolean, initial?: ComposerSubmit): Promise<boolean> {
    if (checkDirty && detail?.session.id !== id && !await permitSwitch()) return false;
    const serial = ++openSerial;
    const [loaded, source, marks] = await Promise.all([getSession(id), ticketSource(id), getSettings('ticket_solved:' + id).catch(() => null)]);
    if (!loaded) throw new Error('会话不存在');
    if (serial !== openSerial) return false;
    // Restore visible, removable conditions before enabling the composer. Never replay an old fault code.
    const ordered = [...loaded.turns].sort((a, b) => a.seq - b.seq);
    const latest = !source && !initial && loaded.session.kind === 'troubleshoot'
      ? ordered.filter(t => t.kind === 'troubleshoot' && t.record_id !== null).at(-1) : undefined;
    const previous = latest?.record_id ? await getRecord(latest.record_id).catch(() => null) : null;
    if (serial !== openSerial) return false;
    detail = loaded;
    handoff.replaceChildren();
    if (source) handoff.append(deviceHandoff(source, loaded));
    root.classList.toggle('is-ticket-session', ticketLayout());
    facts.replaceChildren(); facts.hidden = true; resetSide(); side.collapse(true); updateHeader(); showSolved(marks?.['ticket_solved:' + id] ?? null); menu.hidden = true; turns.replaceChildren(); configureBottom(loaded.session.kind, initial);
    if (previous && previous.mode !== 'ai' && canReuseModel(pack, previous)) {
      composer?.setDefaults({ model: previous.model, load_type: previous.load_type });
    }
    let last: { kind: 'report' | 'case'; id: number } | undefined;
    for (const turn of ordered) {
      const result = await renderTurn(turn, turn === latest ? previous : undefined);
      if (serial !== openSerial) return false;
      turns.append(result.node);
      if (result.linked) last = result.linked;
    }
    if (last?.kind === 'case') await showEditor('case', last.id);
    else if ((loaded.session.kind === 'report' || loaded.session.kind === 'case') && !loaded.turns.some(t => t.kind === 'report' || t.kind === 'case')) await showRecordPicker(loaded.session.kind);
    if (ticketLayout()) stream.scrollTop = 0;
    else scrollDown();
    return true;
  }
  async function send(submit: ComposerSubmit, firstTurn = false): Promise<void> {
    if (!detail || (submit.kind !== 'troubleshoot' && submit.kind !== 'lookup')) return;
    const id = detail.session.id;
    if (firstTurn) turns.append(div('sv-first-error sv-muted', pack ? '正在检索排查依据…' : '正在保存记录…'));
    const c = composer; c?.setBusy(true);
    try {
      let turn: SessionTurn;
      if (submit.kind === 'troubleshoot') { const result = await sessionTroubleshoot(id, { model: submit.params.model, fault_code: submit.params.fault_code, load_type: submit.params.load_type, symptom: submit.text }, localIsoNow(), submit.searchSymptom); turn = result.turn; }
      else { const result = await sessionLookup(id, submit.text, submit.params.doc_type, submit.params.product_series, 20, localIsoNow()); turn = result.turn; }
      opts.onSessionsChanged(); const cur = detail; if (!cur || cur.session.id !== id) return;
      cur.turns.push(turn);
      const rendered = await renderTurn(turn); if (detail !== cur) return;
      turns.querySelector('.sv-first-error')?.remove(); turns.append(rendered.node); c?.clear();
      if (ticketLayout()) stream.scrollTop += rendered.node.getBoundingClientRect().top - stream.getBoundingClientRect().top - 16;
      else scrollDown();
    } catch (err) {
      if (firstTurn && detail?.session.id === id) {
        turns.querySelector('.sv-first-error')?.replaceWith(div('sv-first-error sv-error', '首轮排查失败：' + err));
      }
      showToast('发送失败：' + err, 'error');
    } finally { c?.setBusy(false); draftChanged(); }
  }
  async function link(kind: 'report' | 'case', recordId: number, card: HTMLElement): Promise<void> {
    if (!detail) return; const id = detail.session.id; for (const b of card.querySelectorAll('button')) b.disabled = true;
    try {
      const turn = await sessionLinkRecord(id, kind, recordId, localIsoNow()); opts.onSessionsChanged(); if (detail?.session.id !== id) return;
      const rendered = await renderTurn(turn); card.replaceWith(rendered.node); if (kind === 'report') openDocument('report', recordId); else await showEditor(kind, recordId); scrollDown();
    } catch (err) { if (detail?.session.id === id) showLinkError(kind, recordId, String(err), card); }
  }
  function showLinkError(kind: 'report' | 'case', id: number, error: string, replace?: HTMLElement): void {
    const card = div('sv-card'); card.append(div('sv-error', `关联排查记录失败：${error}`));
    const row = div('sv-card-actions'); row.append(button('重试', () => { void link(kind, id, card); }), button('换一次排查', () => { void showRecordPicker(kind, card); })); card.append(row);
    if (replace) replace.replaceWith(card); else turns.append(card); scrollDown();
  }
  async function showRecordPicker(kind: 'report' | 'case', replace?: HTMLElement): Promise<void> {
    const card = div('sv-card'); card.append(div('sv-card-title', '选择基于哪次排查'));
    let selected = '';
    const select = createSelectMenu({ ariaLabel: '选择排查记录', width: 'full', value: '', options: [{ value: '', label: '正在读取排查记录' }], onChange: value => { selected = value; action.disabled = !value; } }); select.setDisabled(true);
    const action = button('关联', () => { const id = Number(selected); if (id > 0) void link(kind, id, card); }); action.disabled = true; card.append(select.element, action);
    if (replace) replace.replaceWith(card); else turns.append(card);
    try {
      const records = await hideAiModelNames(await listRecords(50)); select.setOptions([{ value: '', label: records.length ? '请选择排查记录' : '暂无排查记录' }, ...records.map(rec => ({ value: String(rec.id), label: [formatShortDate(rec.created_at), rec.model, rec.fault_code, rec.symptom].filter(Boolean).join(' · ') }))]);
      select.setDisabled(records.length === 0);
    } catch (err) { card.append(div('sv-error', `读取排查记录失败：${err}`)); const retry = button('重试', () => { void showRecordPicker(kind, card); }); card.append(retry); }
    scrollDown();
  }
  return {
    element: root,
    async open(id, reload = false) {
      if (!reload && detail?.session.id === id) return true;
      try { return await openInternal(id, true); }
      catch (err) { showToast('打开会话失败：' + err, 'error'); return false; }
    },
    async startNew(submit, projectId, onTicketOpened) {
      if (!await permitSwitch()) throw new Error('已取消切换会话');
      let record: LocalRecord | null = null;
      if ((submit.kind === 'report' || submit.kind === 'case') && submit.params.record_id !== null) record = await getRecord(submit.params.record_id);
      const summary = [record?.fault_code, record?.symptom].filter(Boolean).join(' ').slice(0, 20);
      const firstLine = (submit.ticketTitle || submit.text).split(/\r?\n/).map(line => line.replace(/^(?:通话中确认的现象|现场现象|报警时机|调试目标)：/, '').trim())
        .find(line => line && !line.endsWith('：')) || submit.text.trim();
      const name = submit.kind === 'report' ? `服务报告 · ${summary}` : submit.kind === 'case' ? `案例 · ${summary}`
        : submit.kind === 'lookup' ? submit.text.slice(0, 30)
        : Array.from([submit.params.fault_code, firstLine].filter(Boolean).join(' ')).slice(0, 80).join('');
      const session = await createSession(submit.kind, projectId, name, localIsoNow()); opts.onSessionsChanged();
      if (!await openInternal(session.id, false, submit)) throw new Error('会话视图已切换');
      if (submit.kind === 'troubleshoot' && onTicketOpened) {
        onTicketOpened(session.id);
        void send(submit, true);
        return session.id;
      }
      if (submit.kind === 'report' || submit.kind === 'case') {
        turns.replaceChildren(); if (submit.params.record_id === null) await showRecordPicker(submit.kind); else { const placeholder = div('sv-card', '正在关联排查记录…'); turns.append(placeholder); await link(submit.kind, submit.params.record_id, placeholder); }
      } else {
        const c = composer; c?.setBusy(true);
        try {
          if (submit.kind === 'troubleshoot') await sessionTroubleshoot(session.id, { model: submit.params.model, fault_code: submit.params.fault_code, load_type: submit.params.load_type, symptom: submit.text }, localIsoNow(), submit.searchSymptom);
          else await sessionLookup(session.id, submit.text, submit.params.doc_type, submit.params.product_series, 20, localIsoNow());
          opts.onSessionsChanged(); await openInternal(session.id, false);
        } catch (err) { turns.append(div('sv-first-error sv-error', `首轮发送失败：${err}`)); showToast(`发送失败：${err}`, 'error'); scrollDown(); } finally { c?.setBusy(false); }
      }
      return session.id;
    },
    setDefaultWidth,
    updatePack(value) { citeRevision++; side.resetSource(); pack = value; banner.hidden = !value?.demo; packPrompt.hidden = value !== null; composer?.setPackSeries(value?.product_series ?? []); },
    getCurrentSessionId() { return detail?.session.id ?? null; },
    getCurrentKind() { return detail?.session.kind ?? null; },
    setTicketQueueVisible(visible) {
      queueButton.setAttribute('aria-expanded', String(visible));
      queueButton.lastChild!.textContent = visible ? '收起列表' : '展开列表';
      queueButton.title = visible ? '收起工单列表' : '展开工单列表';
    },
    closeTicketArtifact() { if (ticketLayout()) side.collapse(true); },
    editCase: recordId => showEditor('case', recordId),
    async externalCase(id, draft) {
      if (!detail?.turns.some(t => t.record_id === id)) throw new Error("请先打开目标工单");
      await side.applyCase(id, draft);
    },
    hasUnsentText,
    isDirty() { return side.isDirty(); },
    discardEditorChanges() { resetSide(); side.collapse(true); },
  };
}
