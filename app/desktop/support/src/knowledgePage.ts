import { sectionName, trustedSection } from './sectionTitle';
import { createSelectMenu, type SelectMenuHandle } from "./selectMenu";
import { createNativeSelect, replaceSelectOptions } from "./nativeSelect";
// 知识库页面控制器（F22：只留手册浏览与故障代码表，资源包管理移入弹窗）
// 纯 DOM 操作，杜绝动态字符串拼接

import "./styles/knowledge-extra.css";
import "./styles/support-workspace.css";
import { packMatches, packSummary, sourceLabel } from "./packSource";
import { createProductFilter, emptyFaultCodes, seriesForProduct } from "./faultCodeProductFilter";

import {
  getCurrentPack,
  getPackStats,
  listDocuments,
  documentOutline,
  documentChunks,
  listFaultCodes,
  lookupParameter,
  chunkContext,
} from "./api";
import {
  ContextChunk,
  DocumentInfo,
  FaultCodeHit,
  OutlineEntry,
  PackInfoDto,
  PackLine,
  PackSource,
  PackStats,
  ParamHit,
} from "./types";
import {
  icon,
  ChevronDown,
  ChevronRight,
} from "./icons";
import { ListTree, Table } from './lucide';
import { showToast } from "./ui";
import { formatPageLabel } from "./pageLabel";
import { createEmptyState } from "./emptyState";
import { createFaultItem, parseFaultDescription, renderManualChunk, renderManualText, renderParamTable, type ManualTextOptions } from "./textFormat";
import { loadFaultCodeSet, resetFaultCodeSet } from "./faultCodes";

type KnowledgeTab = "browse" | "codes";

/** 章节目录树节点：section 按" / "拆层，同一层相邻项由后端合并，这里再按路径归组 */
interface OutlineNode {
  name: string;
  fullPath: string;
  depth: number;
  entry: OutlineEntry | null;
  children: OutlineNode[];
  collapsed: boolean;
  // 渲染后的 DOM 引用：折叠 / 高亮时直接改 DOM，不重建整棵树
  rowEl: HTMLButtonElement | null;
  childBoxEl: HTMLDivElement | null;
  twistEl: HTMLSpanElement | null;
}

const DOC_TYPE_LABELS: Record<string, string> = {
  manual: "手册",
  fault_table: "代码表",
  app_note: "应用说明",
  faq: "常见问题",
  case: "案例",
};

const READ_PAGE_SIZE = 50;
const FAULT_CODE_LIMIT = 500;
/** 没有产品系列的文档归到这一组（资料库按系列筛选、概览分组共用） */
const UNSORTED_SERIES = "未分系列";
/** 概览的系列卡里最多列几份文档标题 */
const OVERVIEW_DOC_LIMIT = 3;

/** 文档所属系列；trim 后为空的归"未分系列" */
function seriesKeyOf(doc: DocumentInfo): string {
  const s = doc.product_series ? doc.product_series.trim() : "";
  return s || UNSORTED_SERIES;
}

/** 按系列分组：资源包声明的系列在前（按声明顺序），其余按名称排，"未分系列"放最后 */
function groupDocsBySeries(
  docs: DocumentInfo[],
  packSeries: string[]
): Array<[string, DocumentInfo[]]> {
  const groups = new Map<string, DocumentInfo[]>();
  for (const doc of docs) {
    const key = seriesKeyOf(doc);
    const list = groups.get(key);
    if (list) list.push(doc);
    else groups.set(key, [doc]);
  }
  const declared = new Map<string, number>();
  packSeries.forEach((name, index) => {
    const key = name.trim();
    if (key && !declared.has(key)) declared.set(key, index);
  });
  const keys = Array.from(groups.keys()).sort((a, b) => {
    if (a === UNSORTED_SERIES) return 1;
    if (b === UNSORTED_SERIES) return -1;
    const oa = declared.get(a) ?? Infinity;
    const ob = declared.get(b) ?? Infinity;
    if (oa !== ob) return oa - ob;
    return a.localeCompare(b, "zh-CN");
  });
  return keys.map((key) => [key, groups.get(key) ?? []]);
}

export class KnowledgePageController {
  private container: HTMLElement;

  private currentPack: PackInfoDto | null = null;
  private currentPackPath: string = "";
  private refreshSeq = 0;

  // DOM 元素引用
  private sideSubEl!: HTMLElement;
  private demoTag!: HTMLElement;
  private errorAlertBox!: HTMLDivElement;

  // ---- 右侧主区：两个面板（手册阅读 / 故障代码表），由左栏的入口切换 ----
  private mainEl!: HTMLElement;
  private activeTab: KnowledgeTab = "browse";
  private tabsPackId: string | null | undefined;
  private tabPanels = new Map<KnowledgeTab, HTMLElement>();

  // ---- 左栏：文档列表 + 故障代码表入口 ----
  private docFilterInput!: HTMLInputElement;
  private codesRowEl!: HTMLButtonElement;
  private docsListEl!: HTMLElement;
  /** 资料库按系列过滤（F61）：null = 全部；"未分系列"也是一个系列 */
  private seriesFilter: string | null = null;
  /** 系列胶囊行（D29 F67）：全部 + 各系列，选中的黑底白字 */
  private seriesBarEl!: HTMLElement;
  /** 概览用的资源包统计（pack_stats），按资源包缓存；读不到为 null，统计行就不显示 */
  private packStats: PackStats | null = null;
  private overviewSeq = 0;

  // ---- 手册阅读（右侧）：工具条 + 原文 + 浮出的章节目录 ----
  private browseEmptyEl!: HTMLElement;
  private readColEl!: HTMLElement;
  private outlineTitleEl!: HTMLSpanElement;
  private outlineBtn!: HTMLButtonElement;
  private outlinePopEl!: HTMLElement;
  private outlineOpen = false;
  private outlineSearchInput!: HTMLInputElement;
  private outlineTreeEl!: HTMLElement;
  private readScrollEl!: HTMLElement;
  /** 资源包故障代码表里的代码（正文里的代码据此显示成标签）；null = 还没读到 */
  private faultCodes: ReadonlySet<string> | null = null;
  private docs: DocumentInfo[] = [];
  private docRowEls = new Map<number, HTMLButtonElement>();
  private selectedDocId: number | null = null;
  private docsSeq = 0;
  private outlineSeq = 0;
  private outlineEntries: OutlineEntry[] | null = null;
  private outlineFilter = "";
  private activeOutlineNode: OutlineNode | null = null;

  // ---- F18：原文阅读状态 ----
  private readSeq = 0;
  private readingTerm = "";
  private readDocId: number | null = null;
  private readNextFrom: number | null = null;
  private readEnded = false;
  private readFooterEl: HTMLElement | null = null;
  private readErrorEl: HTMLElement | null = null;
  private lastReadSection: string | null = null;

  // ---- F18：故障代码表 ----
  private codesEmptyEl!: HTMLElement;
  private codesWrapEl!: HTMLElement;
  private fcProducts!: ReturnType<typeof createProductFilter>;
  private fcSeriesSelect!: SelectMenuHandle;
  private fcSeriesValue = "";
  private fcSearchInput!: HTMLInputElement;
  private fcCountEl!: HTMLElement;
  private fcHintEl!: HTMLElement;
  private fcHeaderEl!: HTMLElement;
  private fcListEl!: HTMLElement;
  private fcSeq = 0;
  private fcQueryTimer: number | null = null;

  constructor(container: HTMLElement, private readonly onSearchText?: (query: string, series: string | null, line: PackLine | null) => void) {
    this.container = container;
    this.buildDOM();
  }

  /**
   * 构建页面结构骨架
   */
  private buildDOM(): void {
    this.container.classList.add("view-knowledge");

    const wrapper = document.createElement("div");
    wrapper.className = "knowledge-page-wrapper kb-fill-height";

    // 内容区：错误提示条 + 两栏（左：资料列表；右：阅读 / 故障代码表）
    const body = document.createElement("div");
    body.className = "kb-body";

    this.errorAlertBox = document.createElement("div");
    this.errorAlertBox.className = "kb-error-alert";
    this.errorAlertBox.style.display = "none";
    body.appendChild(this.errorAlertBox);

    const split = document.createElement("div");
    split.className = "kb-browser";
    this.buildSide(split);
    this.buildMain(split);
    body.appendChild(split);

    wrapper.appendChild(body);
    this.container.appendChild(wrapper);

    // 初始渲染未打开状态
    this.renderHeader();
  }

  // ==========================================================================
  // 两栏框架（左列表 / 右主区）
  // ==========================================================================

  /** 左栏：标题（资料库）+ 资源包名称 / 版本 + 文档筛选框 + 故障代码表入口 + 文档列表 */
  private buildSide(parent: HTMLElement): void {
    const side = document.createElement("aside");
    side.className = "kb-side";
    side.setAttribute("aria-label", "资料列表");
    this.sideSubEl = document.createElement("p");
    this.sideSubEl.className = "manual-source";
    this.demoTag = document.createElement("span");
    this.demoTag.className = "tag tag-demo";
    this.demoTag.textContent = "演示";
    this.demoTag.hidden = true;
    side.append(this.sideSubEl, this.demoTag);

    const filterBox = document.createElement("div");
    filterBox.className = "kb-side-filter";
    this.docFilterInput = document.createElement("input");
    this.docFilterInput.type = "text";
    this.docFilterInput.className = "input kb-side-filter-input";
    this.docFilterInput.placeholder = "筛选文档名称";
    this.docFilterInput.setAttribute("aria-label", "筛选文档");
    this.docFilterInput.addEventListener("input", () => this.renderDocList());
    filterBox.appendChild(this.docFilterInput);
    side.appendChild(filterBox);

    // A single filter keeps the document list reachable even with a large catalog.
    this.seriesBarEl = document.createElement("div");
    this.seriesBarEl.className = "kb-series-bar";
    this.seriesBarEl.hidden = true;
    side.appendChild(this.seriesBarEl);

    // 故障代码表入口：和文档行同样式，放在列表最上面
    this.codesRowEl = document.createElement("button");
    this.codesRowEl.type = "button";
    this.codesRowEl.className = "kb-doc-row kb-codes-row";
    this.codesRowEl.hidden = true;
    const codesTop = document.createElement("div");
    codesTop.className = "kb-doc-row-top";
    const codesName = document.createElement("span");
    codesName.className = "kb-doc-name";
    codesName.textContent = "故障代码表";
    codesTop.appendChild(codesName);
    const codesMeta = document.createElement("div");
    codesMeta.className = "kb-doc-meta";
    const codesMetaText = document.createElement("span");
    codesMetaText.className = "kb-doc-meta-text";
    codesMetaText.textContent = "按代码或名称查找";
    codesMeta.appendChild(codesMetaText);
    this.codesRowEl.append(codesTop, codesMeta);
    this.codesRowEl.addEventListener("click", () => this.switchTab("codes"));
    side.appendChild(this.codesRowEl);

    this.docsListEl = document.createElement("div");
    this.docsListEl.className = "kb-pane-scroll kb-docs-list";
    side.appendChild(this.docsListEl);

    parent.appendChild(side);
  }

  /** 右栏：两个面板，只显示当前的一个 */
  private buildMain(parent: HTMLElement): void {
    this.mainEl = document.createElement("section");
    this.mainEl.className = "kb-main";
    const keys: KnowledgeTab[] = ["browse", "codes"];
    for (const key of keys) {
      const panel = document.createElement("div");
      panel.className = "kb-tab-panel";
      panel.setAttribute("role", "region");
      this.mainEl.appendChild(panel);
      this.tabPanels.set(key, panel);
    }
    parent.appendChild(this.mainEl);

    this.buildBrowsePanel(this.tabPanels.get("browse")!);
    this.buildCodesPanel(this.tabPanels.get("codes")!);

    this.applyActiveTab();
  }

  private applyActiveTab(): void {
    const keys: KnowledgeTab[] = ["browse", "codes"];
    for (const key of keys) {
      const panel = this.tabPanels.get(key);
      if (panel) {
        panel.hidden = key !== this.activeTab;
      }
    }
    this.codesRowEl.classList.toggle("is-active", this.activeTab === "codes");
    this.syncDocRowActive();
    if (this.activeTab !== "browse") {
      this.setOutlineOpen(false);
    }
  }

  /** 文档行的选中态：只有在"手册阅读"面板时，当前文档才高亮 */
  private syncDocRowActive(): void {
    for (const [id, rowEl] of this.docRowEls) {
      rowEl.classList.toggle("is-active", this.activeTab === "browse" && id === this.selectedDocId);
    }
  }

  private switchTab(tab: KnowledgeTab): void {
    this.activeTab = tab;
    this.applyActiveTab();
  }

  /**
   * Reload documents when the selected pack, version or file changes.
   */
  private syncTabs(): void {
    const packId = this.currentPack ? JSON.stringify([
      this.currentPack.pack_id, this.currentPack.pack_version, this.currentPack.built_at, this.currentPackPath, this.currentPack.filter, this.currentPack.members,
    ]) : null;
    if (packId === this.tabsPackId) {
      return;
    }
    this.tabsPackId = packId;
    this.resetTabsForPack();
  }

  private resetTabsForPack(): void {
    const hasPack = this.currentPack !== null;

    // 手册阅读：清空列表与阅读区
    this.browseEmptyEl.style.display = hasPack ? "none" : "flex";
    this.readColEl.style.display = hasPack ? "" : "none";
    this.codesRowEl.hidden = !hasPack;
    this.docs = [];
    this.docRowEls.clear();
    this.selectedDocId = null;
    this.setOutlineOpen(false);
    this.setOutlineTitle(null);
    this.outlineEntries = null;
    this.activeOutlineNode = null;
    this.docsSeq += 1;
    this.outlineSeq += 1;
    this.readSeq += 1;
    this.readDocId = null;
    this.readNextFrom = null;
    this.readEnded = false;
    this.readFooterEl = null;
    this.readErrorEl = null;
    this.lastReadSection = null;
    this.docsListEl.textContent = "";
    this.outlineTreeEl.textContent = "";
    this.readScrollEl.textContent = "";
    this.outlineSearchInput.value = "";
    // 按资源包重置系列筛选与概览（F61）
    this.seriesFilter = null;
    this.syncSeriesChip();
    this.packStats = null;
    this.overviewSeq += 1;
    if (hasPack) this.appendReadStatus("正在读取资源包概览…");

    // 故障代码表：清空列表，按新资源包重建系列下拉
    this.codesEmptyEl.style.display = hasPack ? "none" : "flex";
    this.codesWrapEl.style.display = hasPack ? "" : "none";
    this.fcSeq += 1;
    if (this.fcQueryTimer !== null) {
      window.clearTimeout(this.fcQueryTimer);
      this.fcQueryTimer = null;
    }
    this.fcListEl.textContent = "";
    this.fcCountEl.textContent = "";
    this.fcHintEl.style.display = "none";
    this.fcSeriesValue = "";
    this.fcProducts.setScope(this.currentPack, this.docs);
    this.setFaultSeries();
    // 正文里的故障代码标签按新资源包的代码表重算
    resetFaultCodeSet();
    this.faultCodes = null;
    if (hasPack && this.currentPack) {
      void this.ensureFaultCodes();
      void this.loadDocuments();
      void this.loadFaultCodes();
    }
  }

  /** 读资源包的故障代码表（按资源包缓存），正文里的故障代码据此显示成标签 */
  private async ensureFaultCodes(): Promise<void> {
    if (this.faultCodes) return;
    try {
      const version = this.tabsPackId;
      const codes = await loadFaultCodeSet();
      if (version === this.tabsPackId) this.faultCodes = codes;
    } catch {
      this.faultCodes = null;
    }
  }

  // ==========================================================================
  // F18：手册浏览（三栏）
  // ==========================================================================

  private buildBrowsePanel(panel: HTMLElement): void {
    // 未打开资源包的空状态（文字不变，换成统一空状态组件）
    this.browseEmptyEl = createEmptyState({
      icon: "package",
      title: "还没有打开资源包",
      description: "在系统设置 → 技术支持 → 资源包加载本机资料",
    });
    this.browseEmptyEl.classList.add("kb-tab-empty");
    panel.appendChild(this.browseEmptyEl);

    this.readColEl = document.createElement("div");
    this.readColEl.className = "kb-read-col";
    this.readColEl.style.display = "none";

    // 阅读工具条：当前手册名 + 右上角"目录"按钮
    const bar = document.createElement("div");
    bar.className = "kb-read-bar";
    this.outlineTitleEl = document.createElement("span");
    this.outlineTitleEl.className = "kb-read-bar-title";
    this.setOutlineTitle(null);
    this.outlineBtn = document.createElement("button");
    this.outlineBtn.type = "button";
    this.outlineBtn.className = "btn kb-outline-btn";
    this.outlineBtn.setAttribute("aria-haspopup", "true");
    this.outlineBtn.setAttribute("aria-expanded", "false");
    this.outlineBtn.append(icon(ListTree, 14), document.createTextNode("目录"));
    this.outlineBtn.addEventListener("click", () => this.setOutlineOpen(!this.outlineOpen));
    bar.append(this.outlineTitleEl, this.outlineBtn);
    this.readColEl.appendChild(bar);

    // 原文阅读（D24：只显示排版后的文字）
    this.readScrollEl = document.createElement("div");
    this.readScrollEl.className = "kb-pane-scroll kb-read-scroll";
    this.readColEl.appendChild(this.readScrollEl);

    // 章节目录：浮出面板，点外面或 Esc 收回，点章节后自动收回
    this.outlinePopEl = document.createElement("div");
    this.outlinePopEl.className = "kb-outline-pop";
    this.outlinePopEl.setAttribute("aria-label", "章节目录");
    this.outlinePopEl.hidden = true;
    const searchBox = document.createElement("div");
    searchBox.className = "kb-outline-search-box";
    this.outlineSearchInput = document.createElement("input");
    this.outlineSearchInput.type = "text";
    this.outlineSearchInput.className = "input kb-outline-search";
    this.outlineSearchInput.placeholder = "按章节名过滤";
    this.outlineSearchInput.addEventListener("input", () => this.applyOutlineFilter());
    searchBox.appendChild(this.outlineSearchInput);
    this.outlinePopEl.appendChild(searchBox);

    this.outlineTreeEl = document.createElement("div");
    this.outlineTreeEl.className = "kb-pane-scroll kb-outline-tree";
    this.outlinePopEl.appendChild(this.outlineTreeEl);
    this.readColEl.appendChild(this.outlinePopEl);

    panel.appendChild(this.readColEl);
  }

  /** 打开或收起章节目录浮层；打开时挂外部点击和 Esc，收起时摘掉 */
  private setOutlineOpen(open: boolean): void {
    if (open === this.outlineOpen) return;
    this.outlineOpen = open;
    this.outlinePopEl.hidden = !open;
    this.outlineBtn.classList.toggle("is-active", open);
    this.outlineBtn.setAttribute("aria-expanded", String(open));
    if (open) {
      document.addEventListener("mousedown", this.onOutlineOutside, true);
      document.addEventListener("keydown", this.onOutlineKey, true);
      this.outlineSearchInput.focus();
    } else {
      document.removeEventListener("mousedown", this.onOutlineOutside, true);
      document.removeEventListener("keydown", this.onOutlineKey, true);
    }
  }

  private onOutlineOutside = (e: MouseEvent): void => {
    const target = e.target as Node | null;
    if (target && (this.outlinePopEl.contains(target) || this.outlineBtn.contains(target))) return;
    this.setOutlineOpen(false);
  };

  private onOutlineKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") {
      e.preventDefault();
      this.setOutlineOpen(false);
    }
  };

  /** 阅读工具条显示当前手册名；没选手册时显示提示 */
  private setOutlineTitle(doc: DocumentInfo | null): void {
    this.outlineTitleEl.textContent = doc?.title ?? "手册索引";
    this.outlineTitleEl.classList.toggle("index-title", !doc);
    this.outlineTitleEl.title = doc?.title ?? "";
  }

  private async loadDocuments(): Promise<void> {
    const seq = ++this.docsSeq;
    this.docsListEl.textContent = "";
    this.docRowEls.clear();
    const status = document.createElement("div");
    status.className = "kb-list-status";
    status.textContent = "正在读取文档列表…";
    this.docsListEl.appendChild(status);

    try {
      const docs = await listDocuments();
      if (seq !== this.docsSeq) return;
      this.docs = docs;
      const priorLine = this.fcProducts.line();
      const priorSeries = this.fcSeriesValue;
      this.fcProducts.setScope(this.currentPack, docs);
      this.setFaultSeries();
      if (priorLine !== this.fcProducts.line() || priorSeries !== this.fcSeriesValue) void this.loadFaultCodes();
      this.renderDocList();
      // 没选手册时右侧显示资源包概览（F61），不再自动打开第一本
      if (this.selectedDocId === null) {
        void this.renderOverview();
      }
    } catch (err) {
      if (seq !== this.docsSeq) return;
      const msg = typeof err === "string" ? err : String(err);
      if (this.selectedDocId === null) {
        this.readScrollEl.textContent = "";
        this.appendReadStatus("资源包概览读取失败");
      }
      this.docsListEl.textContent = "";
      const fail = document.createElement("div");
      fail.className = "kb-list-status";
      fail.textContent = `文档列表读取失败：${msg}`;
      this.docsListEl.appendChild(fail);
    }
  }

  private renderDocList(): void {
    this.syncSeriesChip();
    this.docsListEl.textContent = "";
    this.docRowEls.clear();
    if (this.docs.length === 0) {
      const empty = document.createElement("div");
      empty.className = "kb-list-status";
      empty.textContent = "资源包里没有文档";
      this.docsListEl.appendChild(empty);
      return;
    }
    const keyword = this.docFilterInput.value.trim().toLowerCase();
    // 先按系列（F61），再按文字筛选
    const inSeries =
      this.seriesFilter === null
        ? this.docs
        : this.docs.filter((doc) => seriesKeyOf(doc) === this.seriesFilter);
    const shown = keyword
      ? inSeries.filter((doc) => doc.title.toLowerCase().includes(keyword))
      : inSeries;
    if (shown.length === 0) {
      const none = document.createElement("div");
      none.className = "kb-list-status";
      none.textContent = "没有匹配的文档";
      this.docsListEl.appendChild(none);
      return;
    }
    // D29 F67：按"手册 / 其他"分组，分组小字标题
    const manuals = shown.filter((doc) => doc.doc_type === "manual");
    const others = shown.filter((doc) => doc.doc_type !== "manual");
    for (const [label, group] of [["手册", manuals], ["其他", others]] as Array<[string, DocumentInfo[]]>) {
      if (group.length === 0) continue;
      const heading = document.createElement("div");
      heading.className = "kb-doc-group";
      heading.textContent = label;
      this.docsListEl.appendChild(heading);
      for (const doc of group) this.appendDocRow(doc);
    }
    this.syncDocRowActive();
  }

  // Only follow a hit in the same catalog. A fresh query can replace the reader while IPC is pending.
  async openDocument(documentId: number, chunkId?: number, source?: PackSource, term = ""): Promise<boolean> {
    const version = this.tabsPackId;
    const pack = this.currentPack;
    if (!pack || (source && !packMatches(pack, source))) return false;
    if (source && pack.filter && pack.filter !== "all" && pack.filter !== source.line) return false;
    try {
      if (!this.docs.some(d => d.document_id === documentId)) {
        const list = await listDocuments();
        if (version !== this.tabsPackId) return false;
        this.docs = list;
      }
      const doc = this.docs.find(d => d.document_id === documentId);
      if (!doc || (source && (doc.pack_source?.sha256 !== source.sha256 || doc.pack_source.line !== source.line))) return false;
      this.docFilterInput.value = "";
      this.seriesFilter = null;
      this.syncSeriesChip();
      this.renderDocList();
      this.switchTab("browse");
      const opening = this.selectDocument(documentId);
      const seq = this.outlineSeq;
      await opening;
      const current = () => version === this.tabsPackId && seq === this.outlineSeq && this.selectedDocId === documentId;
      if (!current()) return false;
      if (chunkId == null) return true;
      const readSeq = this.readSeq;
      const context = await chunkContext(chunkId, 0, 0, source ?? doc.pack_source);
      const target = context?.find(c => c.is_target && c.chunk_id === chunkId);
      if (!target || !current() || readSeq !== this.readSeq) return false;
      this.setOutlineOpen(false);
      await this.startReading(target.ordinal, term);
      return current();
    } catch {
      return false;
    }
  }

  /**
   * 点一个系列（工作台"资源包速览"、概览的"还有 N 份"）：切到手册阅读，列表只留该系列的文档；
   * 文字筛选在系列范围内继续生效。文档列表还没读到时只是显示空列表。
   */
  async showSeries(series: string): Promise<void> {
    this.seriesFilter = series;
    this.renderDocList();
    this.switchTab("browse");
  }

  /** Filter the list without changing the currently open page. */
  private syncSeriesChip(): void {
    this.seriesBarEl.textContent = "";
    const series = groupDocsBySeries(this.docs, this.currentPack?.product_series ?? []).map(([key]) => key);
    this.seriesBarEl.hidden = series.length === 0;
    const select = createNativeSelect();
    select.setAttribute("aria-label", "按手册系列筛选");
    replaceSelectOptions(select, new Option("全部系列", ""), ...series.map(name => new Option(name, name)));
    select.value = this.seriesFilter ?? "";
    select.addEventListener("change", () => {
      this.seriesFilter = select.value || null;
      this.renderDocList();
      this.seriesBarEl.querySelector("select")?.focus();
    });
    this.seriesBarEl.append(select);
  }

  /** 左栏文档行（手册 / 其他分组内共用） */
  private appendDocRow(doc: DocumentInfo): void {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "kb-doc-row";
    row.title = doc.title;

    const top = document.createElement("div");
    top.className = "kb-doc-row-top";

    const name = document.createElement("span");
    name.className = "kb-doc-name";
    name.textContent = doc.title;
    name.title = doc.title;
    top.appendChild(name);

    const type = document.createElement("span");
    type.className = "kb-doc-type";
    type.textContent = DOC_TYPE_LABELS[doc.doc_type] ?? doc.doc_type;
    row.appendChild(top);

    const metaParts: string[] = [];
    if (doc.pack_source) metaParts.push(sourceLabel(doc.pack_source));
    if (doc.doc_version) {
      metaParts.push(doc.doc_version);
    }
    metaParts.push(`${doc.chunk_count} 段`);
    if (doc.fault_code_count > 0) {
      metaParts.push(`${doc.fault_code_count} 条代码`);
    }
    const meta = document.createElement("div");
    meta.className = "kb-doc-meta";
    const metaText = document.createElement("span");
    metaText.className = "kb-doc-meta-text";
    metaText.textContent = metaParts.join(" · ");
    meta.append(metaText, type);
    row.appendChild(meta);

    row.addEventListener("click", () => {
      this.switchTab("browse");
      void this.selectDocument(doc.document_id);
    });
    this.docRowEls.set(doc.document_id, row);
    this.docsListEl.appendChild(row);
  }

  /**
   * 没选手册时右侧的资源包概览（F61）：标题与版本、统计行、按系列卡片、故障代码表入口。
   * 统计读不到时统计行不显示；文档列表为空时只留标题。
   */
  private async renderOverview(): Promise<void> {
    const pack = this.currentPack;
    if (!pack || this.selectedDocId !== null) return;
    const seq = ++this.overviewSeq;
    if (this.packStats === null) {
      try {
        const stats = await getPackStats();
        if (seq !== this.overviewSeq) return;
        this.packStats = stats;
      } catch {
        if (seq !== this.overviewSeq) return;
        this.packStats = null;
      }
    }
    // 等统计期间用户已经选了手册，或换了资源包，就不再覆盖
    if (this.selectedDocId !== null || this.currentPack?.pack_id !== pack.pack_id) return;
    this.readScrollEl.textContent = "";
    this.readScrollEl.appendChild(this.buildOverview(pack, this.packStats));
  }

  private buildOverview(pack: PackInfoDto, stats: PackStats | null): HTMLElement {
    const root = document.createElement("div");
    root.className = "kb-overview";

    // 标题：资源包名 + 版本（演示包加"演示"标签）
    const head = document.createElement("div");
    const titleRow = document.createElement("div");
    titleRow.className = "kb-ov-title-row";
    const title = document.createElement("h2");
    title.className = "kb-ov-title";
    title.textContent = pack.title;
    titleRow.appendChild(title);
    const ver = document.createElement("span");
    ver.className = "kb-ov-ver";
    ver.textContent = pack.pack_id === "multi-pack" ? packSummary(pack) : "版本 " + pack.pack_version;
    titleRow.appendChild(ver);
    if (pack.demo) {
      const demo = document.createElement("span");
      demo.className = "tag tag-demo";
      demo.textContent = "演示";
      titleRow.appendChild(demo);
    }
    head.appendChild(titleRow);

    // 统计行：来自 pack_stats，为 0 的项不显示
    if (stats) {
      const counts: Array<[string, number]> = [
        ["手册", stats.manuals],
        ["故障代码表", stats.fault_tables],
        ["应用文档", stats.app_notes],
        ["FAQ", stats.faqs],
      ];
      const parts = counts
        .filter(([, n]) => n > 0)
        .map(([label, n]) => `${label} ${n} 份`);
      if (parts.length > 0) {
        const meta = document.createElement("div");
        meta.className = "kb-ov-meta";
        meta.textContent = parts.join(" · ");
        head.appendChild(meta);
      }
    }
    root.appendChild(head);

    // 按系列：每个系列一张卡（数据来自文档列表）
    if (this.docs.length > 0) {
      const section = document.createElement("div");
      const label = document.createElement("div");
      label.className = "kb-ov-label";
      label.textContent = "按系列";
      const grid = document.createElement("div");
      grid.className = "kb-ov-grid";
      for (const [key, docs] of groupDocsBySeries(this.docs, pack.product_series)) {
        grid.appendChild(this.buildSeriesCard(key, docs));
      }
      section.append(label, grid);
      root.appendChild(section);
    }

    // 故障代码表入口：有代码表时显示，点击打开故障代码表
    if (stats && stats.fault_codes > 0) {
      const codes = document.createElement("button");
      codes.type = "button";
      codes.className = "kb-ov-codes";
      codes.appendChild(icon(Table, 16));
      const text = document.createElement("span");
      text.textContent = `故障代码表 · ${stats.fault_codes.toLocaleString()} 个代码`;
      codes.appendChild(text);
      codes.addEventListener("click", () => this.switchTab("codes"));
      root.appendChild(codes);
    }

    return root;
  }

  /** 一个系列一张卡：系列名、份数、前 3 份文档标题（点击打开），多于 3 份时"还有 N 份"按系列筛选 */
  private buildSeriesCard(series: string, docs: DocumentInfo[]): HTMLElement {
    const card = document.createElement("div");
    card.className = "kb-ov-card";

    const name = document.createElement("div");
    name.className = "kb-ov-card-name";
    name.textContent = series;
    name.title = series;
    card.appendChild(name);

    const manuals = docs.filter((doc) => doc.doc_type === "manual").length;
    const others = docs.length - manuals;
    const countParts: string[] = [];
    if (manuals > 0) countParts.push(`${manuals} 份手册`);
    if (others > 0) countParts.push(`${others} 份其他文档`);
    const count = document.createElement("div");
    count.className = "kb-ov-card-count";
    count.textContent = countParts.join(" · ");
    card.appendChild(count);

    for (const doc of docs.slice(0, OVERVIEW_DOC_LIMIT)) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "kb-ov-doc";
      row.textContent = doc.title;
      row.title = doc.title;
      row.addEventListener("click", () => void this.openDocument(doc.document_id));
      card.appendChild(row);
    }

    if (docs.length > OVERVIEW_DOC_LIMIT) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "kb-ov-more";
      more.textContent = `还有 ${docs.length - OVERVIEW_DOC_LIMIT} 份`;
      more.addEventListener("click", () => void this.showSeries(series));
      card.appendChild(more);
    }
    return card;
  }

  private async selectDocument(docId: number): Promise<void> {
    this.selectedDocId = docId;
    this.setOutlineTitle(this.docs.find(d => d.document_id === docId) ?? null);
    this.syncDocRowActive();
    this.setOutlineOpen(false);
    this.activeOutlineNode = null;
    this.outlineSearchInput.value = "";
    this.outlineEntries = null;
    this.renderOutlineMessage("正在读取章节目录…");
    this.resetReadPane("正在读取章节目录…");

    const seq = ++this.outlineSeq;
    try {
      const entries = await documentOutline(docId, this.docs.find(d => d.document_id === docId)?.pack_source);
      if (seq !== this.outlineSeq || this.selectedDocId !== docId) return;
      if (entries === null) {
        this.renderOutlineMessage("章节目录读取失败");
        this.resetReadPane("章节目录读取失败，请重试。");
        return;
      }
      this.outlineEntries = entries;
      this.applyOutlineFilter();
      if (this.selectedDocId === docId) {
        this.resetReadPane("在“目录”里选择一个章节开始阅读", true);
        // 刚选手册还没读章节时直接展开目录，省一次点击（F58 核对补）
        this.setOutlineOpen(true);
      }
    } catch (err) {
      if (seq !== this.outlineSeq || this.selectedDocId !== docId) return;
      const msg = typeof err === "string" ? err : String(err);
      this.renderOutlineMessage(`章节目录读取失败：${msg}`);
      this.resetReadPane("章节目录读取失败，请重试。");
    }
  }

  private renderOutlineMessage(message: string): void {
    this.outlineTreeEl.textContent = "";
    const msg = document.createElement("div");
    msg.className = "kb-list-status";
    msg.textContent = message;
    this.outlineTreeEl.appendChild(msg);
  }

  /** 把 OutlineEntry 列表按" / "拆层归组为树；section 为空的项显示"（无章节）" */
  private buildOutlineTree(entries: OutlineEntry[]): OutlineNode[] {
    const roots: OutlineNode[] = [];
    for (const entry of entries) {
      const section = trustedSection(entry.section);
      const segments = section
        ? section
            .split(" / ")
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
        : [];
      if (segments.length === 0) {
        // A table fragment taken for a heading: name the entry by its pages instead.
        segments.push((entry.section?.trim() && formatPageLabel(entry.page_start, entry.page_end,
          entry.print_page_start, entry.print_page_end)) || "（无章节）");
      }
      let level = roots;
      let node: OutlineNode | null = null;
      let path = "";
      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        path = path ? `${path} / ${seg}` : seg;
        let next = level.find((n) => n.name === seg) ?? null;
        if (!next) {
          next = {
            name: seg,
            fullPath: path,
            depth: i,
            entry: null,
            children: [],
            collapsed: i >= 2,
            rowEl: null,
            childBoxEl: null,
            twistEl: null,
          };
          level.push(next);
        }
        node = next;
        level = next.children;
      }
      if (node && !node.entry) {
        node.entry = entry;
      }
    }
    return roots;
  }

  private outlineNodeMatches(node: OutlineNode, query: string): boolean {
    if (node.fullPath.toLowerCase().includes(query)) {
      return true;
    }
    return node.children.some((child) => this.outlineNodeMatches(child, query));
  }

  private findOutlineNode(
    nodes: OutlineNode[],
    pred: (n: OutlineNode) => boolean
  ): OutlineNode | null {
    for (const n of nodes) {
      if (pred(n)) return n;
      const hit = this.findOutlineNode(n.children, pred);
      if (hit) return hit;
    }
    return null;
  }

  /** 按当前搜索框内容渲染目录树；过滤时匹配的子树强制展开 */
  private applyOutlineFilter(): void {
    this.outlineFilter = this.outlineSearchInput.value.trim().toLowerCase();
    this.outlineTreeEl.textContent = "";
    if (!this.outlineEntries) return;
    if (this.outlineEntries.length === 0) {
      this.renderOutlineMessage("该文档没有章节目录");
      return;
    }
    const roots = this.buildOutlineTree(this.outlineEntries);
    if (this.activeOutlineNode) {
      // 重建树后按路径找回当前阅读的章节，保持高亮
      const activePath = this.activeOutlineNode.fullPath;
      this.activeOutlineNode = this.findOutlineNode(
        roots,
        (n) => n.fullPath === activePath && n.entry !== null
      );
    }
    if (this.outlineFilter) {
      const matched = roots.filter((n) => this.outlineNodeMatches(n, this.outlineFilter));
      if (matched.length === 0) {
        this.renderOutlineMessage("没有匹配的章节");
        return;
      }
      this.renderOutlineLevel(matched, this.outlineTreeEl, true);
    } else {
      this.renderOutlineLevel(roots, this.outlineTreeEl, false);
    }
  }

  private renderOutlineLevel(
    nodes: OutlineNode[],
    container: HTMLElement,
    filterMode: boolean
  ): void {
    for (const node of nodes) {
      const hasKids = node.children.length > 0;
      const expanded = hasKids
        ? filterMode
          ? node.children.some((c) => this.outlineNodeMatches(c, this.outlineFilter))
          : !node.collapsed
        : false;

      const row = document.createElement("button");
      row.type = "button";
      row.className = "kb-outline-row";
      row.style.paddingLeft = `${8 + node.depth * 14}px`;
      row.title = node.fullPath;
      node.rowEl = row;

      const twist = document.createElement("span");
      if (hasKids) {
        twist.className = "kb-outline-twist";
        twist.appendChild(icon(expanded ? ChevronDown : ChevronRight, 14));
      } else {
        twist.className = "kb-outline-twist is-leaf";
      }
      node.twistEl = twist;
      row.appendChild(twist);

      const name = document.createElement("span");
      name.className = "kb-outline-name";
      name.textContent = node.name;
      name.title = node.fullPath;
      row.appendChild(name);

      if (node.entry) {
        const pageLabel = formatPageLabel(
          node.entry.page_start,
          node.entry.page_end,
          node.entry.print_page_start,
          node.entry.print_page_end
        );
        if (pageLabel) {
          const page = document.createElement("span");
          page.className = "kb-outline-page";
          page.textContent = pageLabel;
          row.appendChild(page);
        }
      }

      if (node === this.activeOutlineNode) {
        row.classList.add("is-active");
      }

      row.addEventListener("click", () => this.onOutlineRowClick(node));
      container.appendChild(row);

      if (hasKids) {
        const box = document.createElement("div");
        box.className = "kb-outline-kids";
        node.childBoxEl = box;
        if (!expanded) {
          box.style.display = "none";
        }
        container.appendChild(box);
        const kids = filterMode
          ? node.children.filter((c) => this.outlineNodeMatches(c, this.outlineFilter))
          : node.children;
        this.renderOutlineLevel(kids, box, filterMode);
      }
    }
  }

  private onOutlineRowClick(node: OutlineNode): void {
    if (node.children.length > 0) {
      this.toggleOutlineNode(node);
    }
    if (node.entry) {
      this.setActiveOutlineRow(node);
      this.setOutlineOpen(false);
      void this.startReading(node.entry.first_ordinal);
    }
  }

  private toggleOutlineNode(node: OutlineNode): void {
    node.collapsed = !node.collapsed;
    if (node.childBoxEl) {
      node.childBoxEl.style.display = node.collapsed ? "none" : "";
    }
    if (node.twistEl) {
      node.twistEl.textContent = "";
      node.twistEl.appendChild(icon(node.collapsed ? ChevronRight : ChevronDown, 14));
    }
  }

  private setActiveOutlineRow(node: OutlineNode): void {
    if (this.activeOutlineNode?.rowEl) {
      this.activeOutlineNode.rowEl.classList.remove("is-active");
    }
    this.activeOutlineNode = node;
    if (node.rowEl) {
      node.rowEl.classList.add("is-active");
      node.rowEl.scrollIntoView({ block: "nearest" });
    }
  }

  // ==========================================================================
  // F18：右栏原文阅读（按 ordinal 顺序读，一次 50 段，可继续）
  // ==========================================================================

  /** 清空阅读区并显示一句提示；empty 为 true 时用统一空状态组件（"还没选章节"这类情况） */
  private resetReadPane(message: string, empty = false): void {
    this.readSeq += 1;
    this.readDocId = null;
    this.readNextFrom = null;
    this.readEnded = false;
    this.readFooterEl = null;
    this.readErrorEl = null;
    this.lastReadSection = null;
    this.readScrollEl.textContent = "";
    if (empty) {
      this.readScrollEl.appendChild(createEmptyState({ icon: "inbox", title: message }));
      return;
    }
    const ph = document.createElement("div");
    ph.className = "kb-read-placeholder";
    ph.textContent = message;
    this.readScrollEl.appendChild(ph);
  }

  private async startReading(fromOrdinal: number, term = ""): Promise<void> {
    const docId = this.selectedDocId;
    if (docId === null) return;
    this.readDocId = docId;
    this.readingTerm = term.trim();
    this.readNextFrom = fromOrdinal;
    this.readEnded = false;
    const seq = ++this.readSeq;
    this.readFooterEl = null;
    this.readErrorEl = null;
    this.lastReadSection = null;
    this.readScrollEl.textContent = "";
    const status = document.createElement("div");
    status.className = "kb-read-status";
    status.textContent = "正在读取原文…";
    this.readScrollEl.appendChild(status);

    try {
      const chunks = await documentChunks(docId, fromOrdinal, READ_PAGE_SIZE, this.docs.find(d => d.document_id === docId)?.pack_source);
      if (seq !== this.readSeq) return;
      this.readScrollEl.textContent = "";
      if (chunks === null) {
        this.appendReadStatus("原文读取失败");
        return;
      }
      if (chunks.length === 0) {
        this.readNextFrom = null;
        this.appendReadStatus("该章节下没有段落。");
        return;
      }
      await this.ensureFaultCodes();
      if (seq !== this.readSeq) return;
      this.appendReadChunks(chunks);
      this.readNextFrom = chunks[chunks.length - 1].ordinal + 1;
      this.attachReadFooter();
      const mark = this.readingTerm && this.readScrollEl.firstElementChild?.querySelector("mark");
      if (mark) {
        const top = mark.getBoundingClientRect().top - this.readScrollEl.getBoundingClientRect().top;
        if (top > 150) this.readScrollEl.scrollTop += top - 70;
      }
    } catch (err) {
      if (seq !== this.readSeq) return;
      this.readScrollEl.textContent = "";
      const msg = typeof err === "string" ? err : String(err);
      this.appendReadStatus(`原文读取失败：${msg}`);
    }
  }

  private async continueReading(): Promise<void> {
    if (this.readDocId === null || this.readNextFrom === null || this.readEnded) return;
    const docId = this.readDocId;
    const from = this.readNextFrom;
    const seq = ++this.readSeq;
    const footerBtn = this.readFooterEl
      ? (this.readFooterEl.querySelector("button") as HTMLButtonElement | null)
      : null;
    if (footerBtn) {
      footerBtn.disabled = true;
      footerBtn.textContent = "正在读取…";
    }

    try {
      const chunks = await documentChunks(docId, from, READ_PAGE_SIZE, this.docs.find(d => d.document_id === docId)?.pack_source);
      if (seq !== this.readSeq) return;
      if (chunks === null) {
        this.rebuildReadFooterWithError("原文读取失败，请重试");
        return;
      }
      if (chunks.length === 0) {
        this.readEnded = true;
        this.attachReadFooter();
        return;
      }
      this.detachReadFooter();
      this.removeReadError();
      await this.ensureFaultCodes();
      if (seq !== this.readSeq) return;
      this.appendReadChunks(chunks);
      this.readNextFrom = chunks[chunks.length - 1].ordinal + 1;
      this.attachReadFooter();
    } catch {
      if (seq !== this.readSeq) return;
      this.rebuildReadFooterWithError("原文读取失败，请重试");
    }
  }

  private detachReadFooter(): void {
    if (this.readFooterEl && this.readFooterEl.parentNode === this.readScrollEl) {
      this.readScrollEl.removeChild(this.readFooterEl);
    }
    this.readFooterEl = null;
  }

  /** 按当前阅读状态重建底部区域：可继续显示按钮，读完显示"已到文档末尾" */
  private attachReadFooter(): void {
    this.detachReadFooter();
    if (this.readEnded) {
      const end = document.createElement("div");
      end.className = "kb-read-end";
      end.textContent = "已到文档末尾";
      this.readScrollEl.appendChild(end);
      this.readFooterEl = end;
      return;
    }
    if (this.readNextFrom === null) return;
    const footer = document.createElement("div");
    footer.className = "kb-read-footer";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn";
    btn.textContent = "继续读下面 50 段";
    btn.addEventListener("click", () => {
      void this.continueReading();
    });
    footer.appendChild(btn);
    this.readScrollEl.appendChild(footer);
    this.readFooterEl = footer;
  }

  private appendReadStatus(message: string): void {
    const el = document.createElement("div");
    el.className = "kb-read-status";
    el.textContent = message;
    this.readScrollEl.appendChild(el);
  }

  /** 继续读失败时：错误行插在底部按钮前面，按钮恢复可用 */
  private rebuildReadFooterWithError(message: string): void {
    this.detachReadFooter();
    this.appendReadError(message);
    this.attachReadFooter();
  }

  private appendReadError(message: string): void {
    this.removeReadError();
    const el = document.createElement("div");
    el.className = "kb-read-status";
    el.textContent = message;
    this.readErrorEl = el;
    this.readScrollEl.appendChild(el);
  }

  private removeReadError(): void {
    if (this.readErrorEl && this.readErrorEl.parentNode === this.readScrollEl) {
      this.readScrollEl.removeChild(this.readErrorEl);
    }
    this.readErrorEl = null;
  }

  /** 原文排版选项：故障代码词表 + 参数号 / 故障代码的点击跳转（F49） */
  private manualOptions(): ManualTextOptions {
    return {
      highlight: this.readingTerm ? [this.readingTerm] : [],
      faultCodes: this.faultCodes ?? undefined,
      onOpenParam: (code) => this.openParameter(code),
      onOpenFaultCode: (code) => this.openFaultCode(code),
    };
  }

  /** 一批原文段落：同一参数组连续的 param 合成一张表，其余一段一个块 */
  private appendReadChunks(chunks: ContextChunk[]): void {
    let i = 0;
    while (i < chunks.length) {
      const chunk = chunks[i];
      if (chunk.kind === "param" && chunk.param) {
        const group = chunk.param.group_name;
        let j = i + 1;
        if (group) {
          while (j < chunks.length) {
            const next = chunks[j];
            if (next.kind !== "param" || !next.param || next.param.group_name !== group) break;
            j++;
          }
        }
        this.readScrollEl.appendChild(this.buildReadBlock(chunks.slice(i, j)));
        i = j;
        continue;
      }
      this.readScrollEl.appendChild(this.buildReadBlock([chunk]));
      i++;
    }
  }

  /** 一段（或一组参数）原文：章节名 + 页码 + 正文；note 段按提示样式，无复制出处按钮 */
  private buildReadBlock(group: ContextChunk[]): HTMLElement {
    const chunk = group[0];
    const isNote = chunk.kind === "note";
    const chunkSection = sectionName(chunk.section, chunk.text);
    const isSameSection = chunkSection !== null && chunkSection === this.lastReadSection;
    this.lastReadSection = chunkSection;

    const block = document.createElement("div");
    block.className = isNote ? "kb-read-chunk is-note" : "kb-read-chunk";

    const head = document.createElement("div");
    head.className = "kb-read-chunk-head";

    if (isNote) {
      const tag = document.createElement("span");
      tag.className = "kb-read-note-tag";
      tag.textContent = "提示";
      head.appendChild(tag);
    }

    const pageLabel = formatPageLabel(
      chunk.page_start,
      chunk.page_end,
      chunk.print_page_start,
      chunk.print_page_end
    );
    const showSection = chunkSection && !isSameSection;
    const locText = [showSection ? chunkSection : null, pageLabel]
      .filter(Boolean)
      .join(" · ");

    const loc = document.createElement("span");
    loc.className = "kb-read-loc";
    loc.textContent = locText;
    loc.title = [chunkSection, pageLabel].filter(Boolean).join(" · ");
    head.appendChild(loc);

    if (!isNote) {
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "kb-mini-btn";
      copyBtn.textContent = "复制出处";
      const doc = this.docs.find((d) => d.document_id === this.readDocId);
      const docTitle = doc?.title ?? "";
      copyBtn.addEventListener("click", async () => {
        const text = [sourceLabel(chunk.pack_source ?? doc?.pack_source), docTitle, chunkSection, pageLabel].filter(Boolean).join(" · ");
        if (!text) return;
        try {
          await navigator.clipboard.writeText(text);
          showToast("已复制出处", "success");
        } catch {
          showToast("复制失败，请重试", "error");
        }
      });
      head.appendChild(copyBtn);
    }
    block.appendChild(head);

    const textEl = document.createElement("div");
    textEl.className = "kb-read-text";
    if (group.length > 1) {
      const params = group
        .map((item) => item.param)
        .filter((param): param is ParamHit => param !== null);
      textEl.appendChild(renderParamTable(params, this.manualOptions()));
    } else {
      textEl.appendChild(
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
          { ...this.manualOptions(), section: trustedSection(chunk.section) }
        )
      );
    }
    block.appendChild(textEl);
    return block;
  }

  /** 点参数号标签：跳到该参数的原文段落（同文档直接跳，跨文档先切文档） */
  async openParameter(code: string, documentId?: number): Promise<boolean> {
    try {
      const hits = await lookupParameter(code, null);
      if (hits.length === 0) {
        showToast(`资源包里没有 ${code}`, "info");
        return false;
      }
      const hit = documentId != null ? hits.find(item => item.document_id === documentId) : hits.find(item => item.document_id === this.selectedDocId) ?? (hits.length === 1 ? hits[0] : undefined);
      if (!hit) {
        showToast("存在多处出处或指定出处已不可用，请先选择手册核对。", "info");
        return false;
      }
      if (hit.document_id !== this.selectedDocId) {
        await this.selectDocument(hit.document_id);
      }
      const context = await chunkContext(hit.chunk_id, 0, 0, hit.pack_source);
      const target = context?.find((item) => item.is_target);
      if (!target) {
        showToast(`没有找到 ${code} 的原文段落`, "error");
        return false;
      }
      this.switchTab("browse");
      await this.startReading(target.ordinal);
      this.readScrollEl.scrollTop = 0;
      return true;
    } catch (err) {
      showToast(`打开参数失败：${err}`, "error");
      return false;
    }
  }

  /** 点故障代码标签：切到故障代码表并按代码搜索，展开第一条 */
  async openFaultCode(code: string, documentId?: number, source?: PackSource): Promise<boolean> {
    this.switchTab("codes");
    const preferred = documentId ?? (source ? null : this.selectedDocId);
    const origin = source ?? this.docs.find(doc => doc.document_id === preferred)?.pack_source;
    const inRange = this.fcProducts.select(origin?.line ?? null);
    this.fcSeriesValue = "";
    this.setFaultSeries();
    this.fcSearchInput.value = code;
    const pending = this.loadFaultCodes();
    if (!inRange) {
      showToast("原出处的产品类型不在当前范围，请切换顶部范围后再查看。", "info");
      return false;
    }
    const revision = this.fcSeq;
    await pending;
    if (revision !== this.fcSeq || this.activeTab !== "codes") return false;
    const rows = [...this.fcListEl.querySelectorAll<HTMLButtonElement>(".kb-fc-row")];
    const row = preferred != null ? rows.find(item => item.dataset.documentId === String(preferred)
      && (!origin?.sha256 || item.dataset.sourceHash === origin.sha256)) : rows.length === 1 ? rows[0] : undefined;
    if (!row && rows.length) {
      showToast("存在多处出处或指定出处已不可用，请选择对应手册核对。", "info");
      return false;
    }
    if (!row) {
      showToast(`没有找到故障代码 ${code}`, "info");
      return false;
    }
    row.click();
    row.scrollIntoView({ block: "nearest" });
    return true;
  }

  // ==========================================================================
  // F18：故障代码表
  // ==========================================================================

  private buildCodesPanel(panel: HTMLElement): void {
    this.codesEmptyEl = createEmptyState({
      icon: "package",
      title: "还没有打开资源包",
      description: "在系统设置 → 技术支持 → 资源包加载本机资料",
    });
    this.codesEmptyEl.classList.add("kb-tab-empty");
    panel.appendChild(this.codesEmptyEl);

    this.codesWrapEl = document.createElement("div");
    this.codesWrapEl.className = "kb-fc-wrap";
    this.codesWrapEl.style.display = "none";
    this.fcProducts = createProductFilter("故障代码表产品类型", () => {
      this.setFaultSeries();
      void this.loadFaultCodes();
    });
    this.codesWrapEl.appendChild(this.fcProducts.element);

    const toolbar = document.createElement("div");
    toolbar.className = "kb-fc-toolbar fault-code-toolbar";
    this.fcSeriesSelect = createSelectMenu({ ariaLabel: "按产品系列过滤", width: 150, value: "", options: [{ value: "", label: "全部系列" }], onChange: value => { this.fcSeriesValue = value; void this.loadFaultCodes(); } });
    toolbar.appendChild(this.fcSeriesSelect.element);

    this.fcSearchInput = document.createElement("input");
    this.fcSearchInput.type = "text";
    this.fcSearchInput.className = "input kb-fc-search";
    this.fcSearchInput.placeholder = "搜索代码或名称";
    this.fcSearchInput.setAttribute("aria-label", "搜索代码或名称");
    this.fcSearchInput.addEventListener("input", () => {
      this.fcSeq++;
      this.showFaultStatus("正在读取故障代码…");
      if (this.fcQueryTimer !== null) {
        window.clearTimeout(this.fcQueryTimer);
      }
      this.fcQueryTimer = window.setTimeout(() => {
        this.fcQueryTimer = null;
        void this.loadFaultCodes();
      }, 300);
    });
    toolbar.appendChild(this.fcSearchInput);

    this.fcCountEl = document.createElement("span");
    this.fcCountEl.className = "kb-fc-count";
    toolbar.appendChild(this.fcCountEl);
    this.codesWrapEl.appendChild(toolbar);

    this.fcHintEl = document.createElement("div");
    this.fcHintEl.className = "kb-fc-hint";
    this.fcHintEl.textContent = "最多显示 500 条，请缩小范围";
    this.fcHintEl.style.display = "none";
    this.codesWrapEl.appendChild(this.fcHintEl);

    this.fcHeaderEl = document.createElement("div");
    this.fcHeaderEl.className = "kb-fc-header";
    for (const headText of ["代码", "名称", "系列", "页码", ""]) {
      const cell = document.createElement("span");
      cell.textContent = headText;
      this.fcHeaderEl.appendChild(cell);
    }
    this.codesWrapEl.appendChild(this.fcHeaderEl);

    this.fcListEl = document.createElement("div");
    this.fcListEl.className = "kb-fc-list";
    this.codesWrapEl.appendChild(this.fcListEl);

    panel.appendChild(this.codesWrapEl);
  }

  private setFaultSeries(): void {
    const series = seriesForProduct(this.currentPack, this.docs, this.fcProducts.line());
    if (!series.includes(this.fcSeriesValue)) this.fcSeriesValue = "";
    this.fcSeriesSelect.setOptions([{ value: "", label: "全部系列" }, ...series.map(value => ({ value, label: value }))]);
    this.fcSeriesSelect.setValue(this.fcSeriesValue);
  }

  private showFaultStatus(text: string): void {
    this.fcCountEl.textContent = "";
    this.fcHintEl.style.display = "none";
    this.fcHeaderEl.style.display = "none";
    const status = document.createElement("div");
    status.className = "kb-fc-status";
    status.setAttribute("role", "status");
    status.textContent = text;
    this.fcListEl.replaceChildren(status);
  }

  private async loadFaultCodes(): Promise<void> {
    if (!this.currentPack) return;
    if (this.fcQueryTimer !== null) {
      window.clearTimeout(this.fcQueryTimer);
      this.fcQueryTimer = null;
    }
    const seq = ++this.fcSeq;
    const series = this.fcSeriesValue || null;
    const query = this.fcSearchInput.value.trim() || null;
    const line = this.fcProducts.line();
    this.showFaultStatus("正在读取故障代码…");

    try {
      const hits = await (line ? listFaultCodes(series, query, FAULT_CODE_LIMIT, line) : listFaultCodes(series, query, FAULT_CODE_LIMIT));
      if (seq !== this.fcSeq) return;
      this.renderFaultCodes(line ? hits.filter(hit => hit.pack_source?.line === line) : hits);
    } catch (err) {
      if (seq !== this.fcSeq) return;
      const msg = typeof err === "string" ? err : String(err);
      this.showFaultStatus(`故障代码读取失败：${msg}`);
    }
  }

  private renderFaultCodes(hits: FaultCodeHit[]): void {
    this.fcListEl.textContent = "";
    this.fcCountEl.textContent = `共 ${hits.length.toLocaleString()} 条`;
    this.fcHintEl.style.display = hits.length === FAULT_CODE_LIMIT ? "block" : "none";
    this.fcHeaderEl.style.display = hits.length ? "" : "none";
    if (hits.length === 0) {
      const empty = document.createElement("div");
      empty.className = "kb-fc-status fault-code-empty";
      const description = document.createElement("span");
      description.setAttribute("role", "status");
      description.textContent = emptyFaultCodes(this.fcProducts.line(), !!this.fcSearchInput.value.trim());
      empty.append(description);
      const searchText = this.onSearchText;
      if (searchText) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "kb-mini-btn";
        button.textContent = "转查资料全文";
        button.addEventListener("click", () => searchText(this.fcSearchInput.value.trim(), this.fcSeriesValue || null, this.fcProducts.line()));
        empty.append(button);
      }
      this.fcListEl.appendChild(empty);
      return;
    }
    for (const hit of hits) {
      const parts = this.buildFaultParts(hit);
      this.fcListEl.appendChild(parts.row);
      this.fcListEl.appendChild(parts.detail);
    }
  }

  private buildFaultParts(hit: FaultCodeHit): { row: HTMLElement; detail: HTMLElement } {
    const pageLabel = formatPageLabel(hit.page, hit.page, hit.print_page, hit.print_page);

    const row = document.createElement("button");
    row.type = "button";
    row.className = "kb-fc-row";
    if (hit.document_id != null) row.dataset.documentId = String(hit.document_id);
    if (hit.pack_source?.sha256) row.dataset.sourceHash = hit.pack_source.sha256;
    row.setAttribute("aria-expanded", "false");

    const code = document.createElement("span");
    code.className = "kb-fc-code";
    code.textContent = hit.code;
    row.appendChild(code);

    const name = document.createElement("span");
    name.className = "kb-fc-name";
    name.textContent = hit.name || "—";
    if (hit.name) {
      name.title = hit.name;
    }
    row.appendChild(name);

    const series = document.createElement("span");
    series.className = "kb-fc-series-cell";
    series.textContent = [sourceLabel(hit.pack_source), hit.product_series].filter(Boolean).join(" · ") || "—";
    row.appendChild(series);

    const page = document.createElement("span");
    page.className = "kb-fc-page";
    page.textContent = pageLabel || "—";
    row.appendChild(page);

    const caret = document.createElement("span");
    caret.className = "kb-fc-caret";
    caret.appendChild(icon(ChevronDown, 14));
    row.appendChild(caret);

    const detail = document.createElement("div");
    detail.className = "kb-fc-detail";
    detail.style.display = "none";
    let filled = false;
    row.addEventListener("click", () => {
      const open = detail.style.display === "none";
      row.classList.toggle("is-open", open);
      row.setAttribute("aria-expanded", String(open));
      detail.style.display = open ? "block" : "none";
      if (open && !filled) {
        this.fillFaultDetail(detail, hit, pageLabel);
        filled = true;
      }
    });

    return { row, detail };
  }

  private fillFaultDetail(
    detail: HTMLElement,
    hit: FaultCodeHit,
    pageLabel: string | null
  ): void {
    const desc = document.createElement("div");
    desc.className = "kb-fc-detail-desc";

    const rawDesc = hit.description ? hit.description.trim() : "";
    if (!rawDesc) {
      const emptyEl = document.createElement("div");
      emptyEl.className = "kb-fc-desc-empty";
      emptyEl.textContent = "暂无说明文字";
      desc.appendChild(emptyEl);
    } else {
      const parsed = parseFaultDescription(rawDesc);
      if (parsed) {
        if (parsed.causes.length > 0) {
          const causeGroup = document.createElement("div");
          causeGroup.className = "kb-fc-desc-group";
          const causeLabel = document.createElement("div");
          causeLabel.className = "kb-fc-desc-label";
          causeLabel.textContent = "可能的原因：";
          causeGroup.appendChild(causeLabel);

          const ul = document.createElement("ul");
          ul.className = "kb-fc-desc-list";
          for (const item of parsed.causes) {
            const li = createFaultItem(item);
            ul.appendChild(li);
          }
          causeGroup.appendChild(ul);
          desc.appendChild(causeGroup);
        }

        if (parsed.solutions.length > 0) {
          const solGroup = document.createElement("div");
          solGroup.className = "kb-fc-desc-group";
          const solLabel = document.createElement("div");
          solLabel.className = "kb-fc-desc-label";
          solLabel.textContent = "故障解决方法：";
          solGroup.appendChild(solLabel);

          const ul = document.createElement("ul");
          ul.className = "kb-fc-desc-list";
          for (const item of parsed.solutions) {
            const li = createFaultItem(item);
            ul.appendChild(li);
          }
          solGroup.appendChild(ul);
          desc.appendChild(solGroup);
        }
      } else {
        const manualEl = renderManualText(rawDesc);
        desc.appendChild(manualEl);
      }
    }
    detail.appendChild(desc);

    const sourceText = [sourceLabel(hit.pack_source), hit.document_title, hit.section, pageLabel]
      .filter(Boolean)
      .join(" · ");
    const src = document.createElement("div");
    src.className = "kb-fc-detail-src";
    src.textContent = sourceText ? `出处：${sourceText}` : "出处：—";
    detail.appendChild(src);

    const actions = document.createElement("div");
    actions.className = "kb-fc-detail-actions";
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "kb-mini-btn";
    copyBtn.textContent = "复制";
    copyBtn.addEventListener("click", async () => {
      const lines: string[] = [`代码：${hit.code}`];
      if (hit.name) {
        lines.push(`名称：${hit.name}`);
      }
      if (hit.description && hit.description.trim()) {
        lines.push(`说明：${hit.description}`);
      }
      if (sourceText) {
        lines.push(`出处：${sourceText}`);
      }
      try {
        await navigator.clipboard.writeText(lines.join("\n"));
        showToast("已复制故障代码信息", "success");
      } catch {
        showToast("复制失败，请重试", "error");
      }
    });
    actions.appendChild(copyBtn);
    detail.appendChild(actions);
    // 说明：按 F18 卡片，"去故障排查查这个代码"按钮需要 main.ts 增加回调才能跳转，
    // 本卡不改 main.ts，因此不提供该按钮（已写进交接记录）。
  }



  /**
   * 渲染统一页面头部（F45）：标题 = 资源包名称，副标题 = 版本，演示包显示"演示"标签
   */
  private renderHeader(): void {
    if (!this.currentPack) {
      this.sideSubEl.textContent = "未打开资源包";
      this.sideSubEl.title = "";
      this.demoTag.hidden = true;
      return;
    }
    const sub = packSummary(this.currentPack);
    this.sideSubEl.textContent = sub;
    this.sideSubEl.title = sub;
    this.demoTag.hidden = !this.currentPack.demo;
  }

  /**
   * 刷新页面状态（重新拉取 current_pack 并同步标签页）
   */
  public async refresh(forceReload = false): Promise<void> {
    const seq = ++this.refreshSeq;
    if (forceReload) {
      this.tabsPackId = undefined;
      ++this.docsSeq; ++this.readSeq; ++this.outlineSeq; ++this.fcSeq; ++this.overviewSeq;
      this.docsListEl.textContent = "正在读取资料…";
      this.readScrollEl.textContent = "正在读取资料…";
      this.fcListEl.textContent = "正在读取资料…";
    }
    try {
      const pack = await getCurrentPack();
      if (seq !== this.refreshSeq) return;
      this.currentPack = pack;
      this.renderHeader();
    } catch {
      if (seq !== this.refreshSeq) return;
      this.currentPack = null;
      this.renderHeader();
    }
    this.syncTabs();
  }

  /**
   * 在页面顶部显示错误提示条
   */
  public showError(msg: string): void {
    this.errorAlertBox.textContent = msg;
    this.errorAlertBox.style.display = "block";
  }

  /**
   * 隐藏页面错误提示条
   */
  public hideError(): void {
    this.errorAlertBox.textContent = "";
    this.errorAlertBox.style.display = "none";
  }

  /**
   * 记录当前路径
   */
  public setPathInput(path: string): void {
    this.currentPackPath = path;
  }
}
