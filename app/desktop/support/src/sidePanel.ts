import { sectionName, trustedSection } from './sectionTitle';
import { sameChunkId, sourceLabel } from "./packSource";
// 会话右侧面板组件（F28，D15，D16 排版规范统一）
// 包含三个标签：原文（长篇手册原文/故障代码）、报告（服务报告草稿）、案例（案例草稿编辑器）
// 结构固定为三段：头部 52px、内容区（单独滚动）、底部操作条 48px
// 纯 DOM 操作，不用 innerHTML / outerHTML / insertAdjacentHTML，不用 alert / confirm，不加载网络资源。

import "./styles/session.css";

import {
  ChevronRight,
  Maximize2,
  Minimize2,
  ArrowUp,
  ArrowDown,
  Copy,
  X,
  ArrowUpRight,
} from './lucide';
import { icon } from "./icons";
import { chunkContext } from "./api";
import { formatPageLabel } from "./pageLabel";
import { createFaultItem, parseFaultDescription, renderManualChunk, renderParamTable } from "./textFormat";
import { loadFaultCodeSet } from "./faultCodes";
import { showToast } from "./ui";
import { createReportDraft, ReportDraftHandle } from "./reportDraft";
import { createCaseDraftEditor, CaseDraftEditorHandle } from "./caseDraftEditor";
import { createCustomerReply } from "./customerReply";
import { ChunkHit, ContextChunk, FaultCodeHit, ParamHit } from "./types";

export type SideTab = "source" | "reply" | "report" | "case";

export const SIDE_TAB_LABELS: Record<SideTab, string> = {
  source: "原文",
  reply: "客户答复",
  report: "服务报告",
  case: "案例沉淀",
};

export type DocumentStudioMode = "report" | "ppt";
export interface DocumentStudioContext {
  sessionId: number | null;
  recordId: number;
}

export interface SidePanelOptions {
  ticketLayout?: boolean;
  onTabChange?: (tab: SideTab) => void;
  onDocumentStudio?: (mode: DocumentStudioMode, context: DocumentStudioContext) => void;
  onOpenParam?: (code: string, documentId?: number) => Promise<boolean>;
  onOpenFaultCode?: (code: string, documentId?: number) => Promise<boolean>;
  onCollapsedChange?: (c: boolean) => void;
  initialWidth?: number;
  initialCollapsed?: boolean;
  /**
   * 切到"报告"/"案例"标签、而该标签还没载入记录时，由调用方给出要默认载入的排查记录
   * （会话页给"本会话最近一次排查"的记录，F38）。返回 null 表示没有可用记录，
   * 面板在内容区显示一句说明，不显示空表单。
   */
  getDefaultRecordId?: () => number | null;
  getSessionId?: () => number | null;
  getProjectSensitiveTerms?: () => string[];
  confirmReplace?: () => Promise<boolean>;
  /** 面板宽度变了（拖动、加宽 / 还原）时调用，会话页据此判断要不要改成覆盖模式（F56） */
  onWidthChange?: () => void;
}

export interface SidePanelHandle {
  element: HTMLElement;
  resetSource(): void;
  showSource(hit: ChunkHit | FaultCodeHit, highlight: string[], note?: string): Promise<void>; // 切到"原文"；note 如"引用 [2]"
  /** "只看原文"：在"原文"标签列出 AI 回答引用的段落，点一条再打开（F50） */
  showSourceList(heading: string, items: SourceListItem[]): void;
  showReport(recordId: number): Promise<void>; // 切到"报告"，createReportDraft({ compact: true })
  applyCase(id: number, draft: import("./types").CaseDraft): Promise<void>;
  showCase(recordId: number): Promise<void>; // 切到"案例"，F29 的 createCaseDraftEditor({ compact: true })
  /** 切到"客户答复"并按该轮的记录生成草稿（F66） */
  showReply(recordId: number): Promise<void>;
  setTab(tab: SideTab): void;
  getTab(): SideTab;
  isDirty(): boolean; // 报告或案例有未保存 / 未复制的修改
  collapse(collapsed: boolean): void;
  isCollapsed(): boolean;
  getWidth(): number;
  setWidth(width: number): void;
  refreshProjectSensitiveInfo(): void;
}

export interface SourceListItem {
  /** 角标编号 */
  num: number;
  doc: string;
  section: string;
  open: () => void;
}

function isChunkHit(hit: ChunkHit | FaultCodeHit): hit is ChunkHit {
  return "chunk_id" in hit;
}

/** 复制文本到剪贴板 */
async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * 创建右侧面板组件
 */
export function createSidePanel(opts: SidePanelOptions = {}): SidePanelHandle {
  let isCollapsed = opts.initialCollapsed === true;
  let currentWidth =
    typeof opts.initialWidth === "number" &&
    opts.initialWidth >= 360 &&
    opts.initialWidth <= 600
      ? opts.initialWidth
      : 420; // 默认 420px（D29 会话页视觉），可在 360–600px 拖拽
  let previousWidth = currentWidth >= 580 ? 420 : currentWidth;
  let activeTab: SideTab = "source";

  // ---- 原文状态 ----
  let currentHit: ChunkHit | FaultCodeHit | null = null;
  let currentHighlight: string[] = [];
  let currentNote = "";
  /** AI 回答引用列表（"只看原文"）；从列表点进某段后仍保留，用来显示"返回引用列表" */
  let sourceList: { heading: string; items: SourceListItem[] } | null = null;
  let currentMetaText = "";
  let ctxChunks: ContextChunk[] | null = null;
  let ctxPrev = 0;
  let ctxNext = 0;
  let ctxPrevDone = false;
  let ctxNextDone = false;
  /** 资源包故障代码词表（正文里的代码显示成标签用）；null = 还没读 */
  let faultCodes: ReadonlySet<string> | null = null;

  /** 第一次显示原文前读一次代码表；失败就按普通文字显示 */
  async function ensureFaultCodes(): Promise<void> {
    if (faultCodes) return;
    try {
      const selected = currentHit;
      const codes = await loadFaultCodeSet();
      if (selected === currentHit) faultCodes = codes;
    } catch {
      faultCodes = null;
    }
  }

  // ---- 报告 / 案例已载入的记录（null 表示这个标签还没载入过记录，F38） ----
  let reportRecordId: number | null = null;
  let caseRecordId: number | null = null;
  let replyRecordId: number | null = null;
  // 自动载入的序号：连点标签时只认最后一次
  let reportLoadSeq = 0;
  let caseLoadSeq = 0;

  // ---- 根 DOM 结构 ----
  const panelEl = document.createElement("aside");
  panelEl.className = "session-side-panel";
  panelEl.classList.toggle("is-ticket-artifact", opts.ticketLayout === true);
  panelEl.style.width = `${currentWidth}px`;
  panelEl.setAttribute("aria-label", "右侧详情面板");
  // 收起时整块隐藏，不留窄条；对话独占宽度（F56）
  panelEl.hidden = isCollapsed;

  // 1. 拖拽调整手柄（覆盖在左边框上，单细线，避免双线）
  const resizerEl = document.createElement("div");
  resizerEl.className = "session-side-resizer";
  resizerEl.setAttribute("role", "separator");
  resizerEl.setAttribute("aria-orientation", "vertical");
  resizerEl.setAttribute("aria-label", "调整侧栏宽度");
  if (!opts.ticketLayout) panelEl.appendChild(resizerEl);

  // 2. 主体面板
  const mainEl = document.createElement("div");
  mainEl.className = "session-side-main";

  // 顶部头部 52px（排版规范）
  const headEl = document.createElement("div");
  headEl.className = "session-side-head";

  const tabsContainer = document.createElement("div");
  tabsContainer.className = "session-side-tabs";
  tabsContainer.setAttribute("role", "tablist");

  const tabButtons: Map<SideTab, HTMLButtonElement> = new Map();

  const createTabBtn = (tab: SideTab) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "session-side-tab";
    if (tab === activeTab) btn.classList.add("is-active");
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", tab === activeTab ? "true" : "false");
    btn.textContent = tab === "report" ? "报告" : tab === "case" ? "案例" : SIDE_TAB_LABELS[tab];
    btn.addEventListener("click", () => {
      handle.setTab(tab);
    });
    tabButtons.set(tab, btn);
    return btn;
  };

  tabsContainer.append(
    createTabBtn("source"),
    createTabBtn("reply"),
    createTabBtn("report"),
    createTabBtn("case")
  );
  const artifactTitle = document.createElement("span");
  artifactTitle.className = "ticket-artifact-title";
  artifactTitle.textContent = SIDE_TAB_LABELS[activeTab];
  headEl.appendChild(opts.ticketLayout ? artifactTitle : tabsContainer);

  // 头部右侧操作区（加宽 / 还原 + 收起两个图标按钮）
  const headActions = document.createElement("div");
  headActions.className = "session-side-actions";

  const widenBtn = document.createElement("button");
  widenBtn.type = "button";
  widenBtn.className = "session-side-icon-btn";

  function updateWidenBtn(): void {
    const isWide = currentWidth >= 580;
    widenBtn.replaceChildren(icon(isWide ? Minimize2 : Maximize2, 15));
    const tip = isWide ? "还原宽度" : "加宽面板";
    widenBtn.title = tip;
    widenBtn.setAttribute("aria-label", tip);
  }
  updateWidenBtn();

  widenBtn.addEventListener("click", () => {
    if (isCollapsed) return;
    if (currentWidth >= 580) {
      currentWidth = previousWidth < 580 ? previousWidth : 420;
    } else {
      previousWidth = currentWidth;
      currentWidth = 600;
    }
    panelEl.style.width = `${currentWidth}px`;
    updateWidenBtn();
    opts.onWidthChange?.();
  });

  const collapseBtn = document.createElement("button");
  collapseBtn.type = "button";
  collapseBtn.className = "session-side-icon-btn";
  collapseBtn.setAttribute("aria-label", "收起面板");
  collapseBtn.title = "收起右侧面板";
  collapseBtn.appendChild(icon(opts.ticketLayout ? X : ChevronRight, 16));
  collapseBtn.addEventListener("click", () => {
    handle.collapse(true);
  });

  if (!opts.ticketLayout) headActions.append(widenBtn);
  headActions.append(collapseBtn);
  headEl.appendChild(headActions);
  mainEl.appendChild(headEl);

  // 4. 内容容器
  const bodyEl = document.createElement("div");
  bodyEl.className = "session-side-body";

  // Pane A: 原文
  const sourcePane = document.createElement("div");
  sourcePane.className = "session-tab-pane side-source-pane";
  sourcePane.setAttribute("role", "tabpanel");

  const sourceScroll = document.createElement("div");
  sourceScroll.className = "side-origin-scroll";
  sourcePane.appendChild(sourceScroll);

  // 原文底部操作条 48px
  const sourceNav = document.createElement("div");
  sourceNav.className = "side-origin-nav";
  sourceNav.hidden = true;

  const navGroup = document.createElement("div");
  navGroup.className = "side-origin-nav-group";

  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "turn-action-btn side-nav-btn";
  prevBtn.append(icon(ArrowUp, 13), document.createTextNode("前一段"));

  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "turn-action-btn side-nav-btn";
  nextBtn.append(icon(ArrowDown, 13), document.createTextNode("后一段"));

  navGroup.append(prevBtn, nextBtn);

  const sourceCopyBtn = document.createElement("button");
  sourceCopyBtn.type = "button";
  sourceCopyBtn.className = "turn-action-btn side-copy-btn";
  sourceCopyBtn.append(icon(Copy, 13), document.createTextNode("复制出处"));

  sourceNav.append(navGroup, sourceCopyBtn);
  sourcePane.appendChild(sourceNav);
  bodyEl.appendChild(sourcePane);

  // Pane 客户答复（F66）：只在本机拼装草稿，不保存、不发送
  const replyPane = document.createElement("div");
  replyPane.className = "session-tab-pane side-reply-pane";
  replyPane.setAttribute("role", "tabpanel");
  replyPane.hidden = true;
  const customerReply = createCustomerReply();
  replyPane.appendChild(customerReply.element);
  bodyEl.appendChild(replyPane);

  // Pane B: 服务报告
  const reportPane = document.createElement("div");
  reportPane.className = "session-tab-pane side-report-pane";
  reportPane.setAttribute("role", "tabpanel");
  reportPane.hidden = true;

  const reportDraft: ReportDraftHandle = createReportDraft({ compact: true, getSessionId: opts.getSessionId, confirmReplace: opts.confirmReplace });
  reportPane.appendChild(reportDraft.element);

  const documentLinks = document.createElement("div");
  documentLinks.className = "ticket-document-links";
  if (opts.onDocumentStudio) {
    const targets = [["report", "进入文档输出精排"], ["ppt", "转为故障复盘 PPT"]] as const;
    for (const [mode, label] of targets) {
      const link = document.createElement("button");
      link.type = "button";
      link.className = "btn";
      link.append(document.createTextNode(label + " "), icon(ArrowUpRight, 13));
      link.addEventListener("click", () => {
        if (reportRecordId !== null) opts.onDocumentStudio?.(mode, {
          sessionId: opts.getSessionId?.() ?? null, recordId: reportRecordId,
        });
      });
      documentLinks.append(link);
    }
    reportPane.append(documentLinks);
  }

  // 没有载入记录时的说明（由面板自己给，不用组件内部的空状态；F38）
  const reportEmptyEl = document.createElement("div");
  reportEmptyEl.className = "side-pane-empty";
  reportEmptyEl.textContent =
    "这个会话还没有排查结果。先排查一次，或在排查结果上点“生成服务报告”。";
  reportPane.appendChild(reportEmptyEl);
  bodyEl.appendChild(reportPane);

  // Pane C: 案例草稿
  const casePane = document.createElement("div");
  casePane.className = "session-tab-pane side-case-pane";
  casePane.setAttribute("role", "tabpanel");
  casePane.hidden = true;

  let caseEditor: CaseDraftEditorHandle | null = null;
  const caseEmptyEl = document.createElement("div");
  caseEmptyEl.className = "side-pane-empty";
  caseEmptyEl.textContent = "这个会话还没有排查结果，整理案例需要基于一次排查。";
  try {
    caseEditor = createCaseDraftEditor({
      compact: true, getSessionId: opts.getSessionId,
      getProjectSensitiveTerms: opts.getProjectSensitiveTerms, confirmReplace: opts.confirmReplace,
    });
    casePane.appendChild(caseEditor.element);
  } catch {
    caseEmptyEl.textContent = "案例草稿编辑器载入中…";
  }
  casePane.appendChild(caseEmptyEl);
  bodyEl.appendChild(casePane);

  mainEl.appendChild(bodyEl);
  panelEl.appendChild(mainEl);

  // ---- 报告 / 案例：载入了记录就显示组件，没有记录就显示一句说明（F38） ----

  function setReportPaneState(hasRecord: boolean): void {
    reportDraft.element.hidden = !hasRecord;
    documentLinks.hidden = !hasRecord;
    reportEmptyEl.hidden = hasRecord;
  }

  function setCasePaneState(hasRecord: boolean): void {
    if (caseEditor) caseEditor.element.hidden = !hasRecord;
    caseEmptyEl.hidden = hasRecord;
  }

  /**
   * 切到"报告"/"案例"标签、而该标签还没载入记录时，自动载入调用方给的默认记录
   * （会话页给"本会话最近一次排查"）；调用方没有给记录时显示说明，不显示空表单。
   */
  async function ensureTabLoaded(tab: SideTab): Promise<void> {
    if (tab === "report" && reportRecordId === null) {
      const id = opts.getDefaultRecordId ? opts.getDefaultRecordId() : null;
      if (id === null) {
        setReportPaneState(false);
        return;
      }
      const seq = ++reportLoadSeq;
      reportRecordId = id;
      setReportPaneState(true);
      try {
        await reportDraft.load(id);
      } catch (err) {
        if (seq === reportLoadSeq) {
          reportRecordId = null;
          setReportPaneState(false);
        }
        showToast(`载入报告草稿失败：${err}`, "error");
      }
      return;
    }

    if (tab === "case" && caseRecordId === null) {
      if (!caseEditor) {
        setCasePaneState(false);
        return;
      }
      const id = opts.getDefaultRecordId ? opts.getDefaultRecordId() : null;
      if (id === null) {
        setCasePaneState(false);
        return;
      }
      const seq = ++caseLoadSeq;
      caseRecordId = id;
      setCasePaneState(true);
      try {
        await caseEditor.load(id);
      } catch (err) {
        if (seq === caseLoadSeq) {
          caseRecordId = null;
          setCasePaneState(false);
        }
        showToast(`载入案例草稿失败：${err}`, "error");
      }
    }
  }

  // ---- 内部函数：渲染原文视图 ----
  const renderSourceContent = () => {
    sourceScroll.replaceChildren();

    if (!currentHit && sourceList) {
      sourceNav.hidden = true;
      currentMetaText = "";
      const wrap = document.createElement("div");
      wrap.className = "side-cite-list";
      const heading = document.createElement("div");
      heading.className = "side-cite-title";
      heading.textContent = sourceList.heading;
      wrap.appendChild(heading);
      for (const item of sourceList.items) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "side-cite-item";
        const num = document.createElement("span");
        num.className = "ai-cite";
        num.textContent = String(item.num);
        const text = document.createElement("span");
        text.className = "side-cite-text";
        const doc = document.createElement("span");
        doc.className = "side-cite-doc";
        doc.textContent = item.doc;
        const sec = document.createElement("span");
        sec.className = "side-cite-sec";
        sec.textContent = item.section;
        text.append(doc, sec);
        row.append(num, text);
        row.addEventListener("click", item.open);
        wrap.appendChild(row);
      }
      sourceScroll.appendChild(wrap);
      return;
    }

    if (currentHit && sourceList) {
      const back = document.createElement("button");
      back.type = "button";
      back.className = "side-cite-back";
      back.textContent = "‹ 返回引用列表";
      back.addEventListener("click", () => {
        currentHit = null;
        renderSourceContent();
      });
      sourceScroll.appendChild(back);
    }

    if (!currentHit) {
      sourceNav.hidden = true;
      currentMetaText = "";
      const hint = document.createElement("div");
      hint.className = "side-empty-hint";
      hint.textContent =
        "从诊断内容中选择一条出处，这里会显示对应原文。";
      sourceScroll.appendChild(hint);
      return;
    }

    if (isChunkHit(currentHit)) {
      sourceNav.hidden = false;
      navGroup.hidden = false;
      const documentId = currentHit.document_id || undefined;
      const onOpenParam = opts.onOpenParam && ((code: string) => opts.onOpenParam!(code, documentId));
      const onOpenFaultCode = opts.onOpenFaultCode && ((code: string) => opts.onOpenFaultCode!(code, documentId));

      const pageLabel = formatPageLabel(
        currentHit.page_start,
        currentHit.page_end,
        currentHit.print_page_start,
        currentHit.print_page_end
      );
      const docTitle = [currentHit.document_title || "未知文档", sourceLabel(currentHit.pack_source)].filter(Boolean).join(" · ");
      const sectionTitle = sectionName(currentHit.section, currentHit.text) ?? "";

      // 内容区顶部三行出处：文档名（灰色小字）、章节（加粗）、页码（灰色小字）
      const metaCard = document.createElement("div");
      metaCard.className = "side-origin-meta-card";

      const docEl = document.createElement("div");
      docEl.className = "side-origin-meta-doc";
      docEl.textContent = currentNote ? `${docTitle} · ${currentNote}` : docTitle;

      const sectionEl = document.createElement("div");
      sectionEl.className = "side-origin-meta-section";
      sectionEl.textContent = sectionTitle;

      const pageEl = document.createElement("div");
      pageEl.className = "side-origin-meta-page";
      pageEl.textContent = pageLabel;

      metaCard.append(docEl, sectionEl, pageEl);
      sourceScroll.appendChild(metaCard);

      currentMetaText = [docTitle, sectionTitle, pageLabel]
        .filter(Boolean)
        .join(" · ");

      if (!ctxChunks || ctxChunks.length === 0) {
        sourceScroll.appendChild(
          renderManualChunk(
            {
              kind: currentHit.kind,
              text: currentHit.text,
              param: currentHit.param,
              page_start: currentHit.page_start,
              page_end: currentHit.page_end,
              print_page_start: currentHit.print_page_start,
              print_page_end: currentHit.print_page_end,
            },
            {
              highlight: currentHighlight,
              compact: true,
              section: trustedSection(currentHit.section),
              onOpenParam,
              onOpenFaultCode,
              faultCodes: faultCodes ?? undefined,
            }
          )
        );
      } else {
        for (let i = 0; i < ctxChunks.length; ) {
          const chunk = ctxChunks[i];
          const block = document.createElement("div");
          block.className = chunk.is_target
            ? "side-origin-chunk is-target"
            : "side-origin-chunk";

          const chunkPage = formatPageLabel(
            chunk.page_start,
            chunk.page_end,
            chunk.print_page_start,
            chunk.print_page_end
          );
          const chunkMetaText = [sectionName(chunk.section, chunk.text), chunkPage]
            .filter(Boolean)
            .join(" · ");

          if (chunkMetaText) {
            const mEl = document.createElement("div");
            mEl.className = "side-origin-chunk-meta";
            mEl.textContent = chunkMetaText;
            block.appendChild(mEl);
          }

          // 同一参数组连续的参数合成一张表（和资料库阅读页一致）
          if (chunk.kind === "param" && chunk.param) {
            const group = chunk.param.group_name;
            let j = i + 1;
            if (group) {
              while (j < ctxChunks.length) {
                const next = ctxChunks[j];
                if (next.kind !== "param" || !next.param || next.param.group_name !== group) break;
                j++;
              }
            }
            const params = ctxChunks
              .slice(i, j)
              .map((item) => item.param)
              .filter((param): param is ParamHit => param !== null);
            block.appendChild(
              renderParamTable(params, {
                highlight: chunk.is_target ? currentHighlight : [],
                compact: true,
                faultCodes: faultCodes ?? undefined,
                onOpenParam,
                onOpenFaultCode,
              })
            );
            i = j;
          } else {
            block.appendChild(
              renderManualChunk(
                {
                  kind: chunk.kind,
                  text: chunk.text,
                  param: chunk.param,
                  page_start: chunk.page_start,
                  page_end: chunk.page_end,
                  print_page_start: chunk.print_page_start,
                  print_page_end: chunk.print_page_end,
                },
                {
                  highlight: chunk.is_target ? currentHighlight : [],
                  compact: true,
                  section: trustedSection(chunk.section),
                  onOpenParam,
                  onOpenFaultCode,
                  faultCodes: faultCodes ?? undefined,
                }
              )
            );
            i += 1;
          }
          sourceScroll.appendChild(block);
        }
      }

      // 翻页导航按钮状态更新
      prevBtn.disabled = ctxPrevDone || ctxPrev >= 5;
      nextBtn.disabled = ctxNextDone || ctxNext >= 5;
    } else {
      // 故障代码 Hit
      sourceNav.hidden = false;
      navGroup.hidden = true; // 故障代码无前后文段落

      const codeTitle = [currentHit.code, currentHit.name]
        .filter(Boolean)
        .join(" ");
      const pageLabel = formatPageLabel(
        currentHit.page,
        currentHit.page,
        currentHit.print_page,
        currentHit.print_page
      );
      const docTitle = [currentHit.document_title || "未知文档", sourceLabel(currentHit.pack_source)].filter(Boolean).join(" · ");
      const sectionTitle = currentHit.section || "";

      // 顶部三行出处：文档名（灰色小字）、代码与名称（加粗）、章节与页码（灰色小字）
      const metaCard = document.createElement("div");
      metaCard.className = "side-origin-meta-card";

      const docEl = document.createElement("div");
      docEl.className = "side-origin-meta-doc";
      docEl.textContent = docTitle;

      const sectionEl = document.createElement("div");
      sectionEl.className = "side-origin-meta-section";
      sectionEl.textContent = codeTitle;

      const pageEl = document.createElement("div");
      pageEl.className = "side-origin-meta-page";
      pageEl.textContent = [sectionTitle, pageLabel].filter(Boolean).join(" · ");

      metaCard.append(docEl, sectionEl, pageEl);
      sourceScroll.appendChild(metaCard);

      currentMetaText = [
        codeTitle,
        docTitle,
        sectionTitle,
        pageLabel,
      ]
        .filter(Boolean)
        .join(" · ");

      const desc = currentHit.description ? currentHit.description.trim() : "";
      const parsed = desc ? parseFaultDescription(desc) : null;

      if (parsed) {
        const wrap = document.createElement("div");
        wrap.className = "side-fc-parsed";

        if (parsed.causes.length > 0) {
          const title = document.createElement("div");
          title.className = "turn-fc-group-title";
          title.textContent = "可能的原因：";
          wrap.appendChild(title);

          const ul = document.createElement("ul");
          ul.className = "turn-fc-list";
          for (const item of parsed.causes) {
            const li = createFaultItem(item);
            ul.appendChild(li);
          }
          wrap.appendChild(ul);
        }

        if (parsed.solutions.length > 0) {
          const title = document.createElement("div");
          title.className = "turn-fc-group-title";
          title.textContent = "处理方法：";
          wrap.appendChild(title);

          const ul = document.createElement("ul");
          ul.className = "turn-fc-list";
          for (const item of parsed.solutions) {
            const li = createFaultItem(item);
            ul.appendChild(li);
          }
          wrap.appendChild(ul);
        }

        sourceScroll.appendChild(wrap);
      } else {
        sourceScroll.appendChild(
          renderManualChunk(
            { kind: "text", text: desc || "无详细说明" },
            {
              highlight: currentHighlight,
              compact: true,
              faultCodes: faultCodes ?? undefined,
            }
          )
        );
      }
    }
  };

  // 取相邻段落
  const loadContext = async (direction: "prev" | "next") => {
    if (!currentHit || !isChunkHit(currentHit)) return;
    const selected = currentHit;
    const chunkId = selected.chunk_id;
    const wantPrev = direction === "prev" ? Math.min(ctxPrev + 1, 5) : ctxPrev;
    const wantNext = direction === "next" ? Math.min(ctxNext + 1, 5) : ctxNext;

    try {
      const chunks = await chunkContext(chunkId, wantPrev, wantNext, selected.pack_source);
      if (currentHit !== selected) return;
      if (!chunks || chunks.length === 0) {
        showToast("前后文读取失败", "error");
        return;
      }
      const targetPos = chunks.findIndex((c) => c.is_target);
      const target = chunks[targetPos];
      if (!target || target.text !== selected.text || !sameChunkId(target.chunk_id, selected.chunk_id, target.pack_source)) {
        showToast("当前手册段落与工单保存的原文不匹配，已停止读取前后文。", "error");
        return;
      }
      const gotPrev = targetPos;
      const gotNext =
        targetPos >= 0 ? chunks.length - targetPos - 1 : chunks.length;

      if (direction === "prev") {
        if (gotPrev <= ctxPrev) ctxPrevDone = true;
        ctxPrev = gotPrev;
      } else {
        if (gotNext <= ctxNext) ctxNextDone = true;
        ctxNext = gotNext;
      }
      ctxChunks = chunks;
      renderSourceContent();
    } catch (err) {
      showToast(`前后文读取失败: ${err}`, "error");
    }
  };

  prevBtn.addEventListener("click", () => {
    void loadContext("prev");
  });
  nextBtn.addEventListener("click", () => {
    void loadContext("next");
  });

  sourceCopyBtn.addEventListener("click", async () => {
    if (!currentMetaText) return;
    const ok = await copyToClipboard(currentMetaText);
    if (ok) {
      showToast("已复制出处", "success");
    } else {
      showToast("复制失败，请重试", "error");
    }
  });

  // ---- 宽度拖拽交互 ----
  let isDragging = false;
  let dragStartX = 0;
  let dragStartWidth = 0;

  resizerEl.addEventListener("mousedown", (e) => {
    if (isCollapsed) return;
    isDragging = true;
    dragStartX = e.clientX;
    dragStartWidth = currentWidth;
    resizerEl.classList.add("is-dragging");
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onMouseMove = (ev: MouseEvent) => {
      if (!isDragging) return;
      const dx = dragStartX - ev.clientX; // 向左拖增大，向右拖缩小
      const nextW = Math.max(360, Math.min(600, dragStartWidth + dx));
      currentWidth = nextW;
      panelEl.style.width = `${currentWidth}px`;
      updateWidenBtn();
      opts.onWidthChange?.();
    };

    const onMouseUp = () => {
      isDragging = false;
      resizerEl.classList.remove("is-dragging");
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  });

  // 初始空状态：原文显示提示，报告 / 案例显示"还没有排查结果"的说明
  renderSourceContent();
  setReportPaneState(false);
  setCasePaneState(false);

  const handle: SidePanelHandle = {
    element: panelEl,

    resetSource() {
      currentHit = null;
      sourceList = null;
      ctxChunks = null;
      faultCodes = null;
      renderSourceContent();
    },

    async showSource(
      hit: ChunkHit | FaultCodeHit,
      highlight: string[],
      note?: string
    ): Promise<void> {
      // 不是从引用列表 / 角标来的，就退出列表模式
      if (note === undefined) sourceList = null;
      currentHit = hit;
      currentHighlight = highlight;
      currentNote = note ?? "";
      ctxChunks = null;
      ctxPrev = 0;
      ctxNext = 0;
      ctxPrevDone = false;
      ctxNextDone = false;

      handle.setTab("source");
      handle.collapse(false);
      await ensureFaultCodes();
      renderSourceContent();
      sourceScroll.scrollTop = 0;
    },

    showSourceList(heading: string, items: SourceListItem[]): void {
      sourceList = { heading, items };
      currentHit = null;
      currentNote = "";
      handle.setTab("source");
      handle.collapse(false);
      renderSourceContent();
      sourceScroll.scrollTop = 0;
    },

    async showReply(recordId: number): Promise<void> {
      handle.setTab("reply");
      handle.collapse(false);
      if (replyRecordId === recordId) return;
      if (replyPane.querySelector('.cr-draft[data-edited="true"]') && !await opts.confirmReplace?.()) return;
      replyRecordId = recordId;
      try {
        await customerReply.load(recordId);
      } catch (err) {
        if (replyRecordId === recordId) replyRecordId = null;
        throw err;
      }
    },

    async showReport(recordId: number): Promise<void> {
      if (reportDraft.isDirty() && (reportRecordId === recordId || !await opts.confirmReplace?.())) {
        handle.setTab("report");
        handle.collapse(false);
        return;
      }
      reportRecordId = recordId;
      setReportPaneState(true);
      handle.setTab("report");
      handle.collapse(false);
      await reportDraft.load(recordId);
    },

    async applyCase(id, draft) {
      if (!caseEditor || handle.isDirty()) throw new Error("请先保存或关闭当前编辑");
      await handle.showCase(id);
      if (caseRecordId !== id || activeTab !== "case") throw new Error("案例面板已切换");
      caseEditor.applyExternal(id, draft);
    },

    async showCase(recordId: number): Promise<void> {
      if (caseEditor?.isDirty() && (caseRecordId === recordId || !await opts.confirmReplace?.())) {
        handle.setTab("case");
        handle.collapse(false);
        return;
      }
      caseRecordId = recordId;
      setCasePaneState(true);
      handle.setTab("case");
      handle.collapse(false);
      if (caseEditor) {
        await caseEditor.load(recordId);
      }
    },

    refreshProjectSensitiveInfo(): void { caseEditor?.refreshSensitiveInfo(); },

    setTab(tab: SideTab): void {
      activeTab = tab;
      artifactTitle.textContent = SIDE_TAB_LABELS[tab];
      opts.onTabChange?.(tab);
      for (const [key, btn] of tabButtons.entries()) {
        const isActive = key === tab;
        btn.classList.toggle("is-active", isActive);
        btn.setAttribute("aria-selected", isActive ? "true" : "false");
      }
      sourcePane.hidden = tab !== "source";
      replyPane.hidden = tab !== "reply";
      reportPane.hidden = tab !== "report";
      casePane.hidden = tab !== "case";
      // 报告 / 案例还没载入记录时，自动载入会话最近一次排查（F38）
      if (tab === "report" || tab === "case") {
        void ensureTabLoaded(tab);
      }
    },

    getTab(): SideTab { return activeTab; },

    isDirty(): boolean {
      const reportDirty = reportDraft ? reportDraft.isDirty() : false;
      const caseDirty = caseEditor ? caseEditor.isDirty() : false;
      return reportDirty || caseDirty || !!panelEl.querySelector('.cr-draft[data-edited="true"]');
    },

    collapse(collapsed: boolean): void {
      if (isCollapsed === collapsed) return;
      isCollapsed = collapsed;
      panelEl.hidden = isCollapsed;
      if (!isCollapsed) {
        panelEl.style.width = `${currentWidth}px`;
        updateWidenBtn();
      }
      opts.onCollapsedChange?.(isCollapsed);
    },

    isCollapsed(): boolean {
      return isCollapsed;
    },

    setWidth(width) {
      currentWidth = width;
      panelEl.style.width = width + "px";
      updateWidenBtn();
      opts.onWidthChange?.();
    },

    getWidth(): number {
      return currentWidth;
    },
  };

  return handle;
}
