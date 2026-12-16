// 速查页：故障代码、参数及跨系列对比，直接查只读资源包。
// 数据只来自现有命令：list_fault_codes、list_parameters、lookup_parameter、list_documents、get_current_pack，以及 ui.quick_tab 设置。
import { createNativeSelect, replaceSelectOptions } from "./nativeSelect";
// 红线：代码含义、参数范围、出厂值等只原样显示资源包里的文字，不补写、不推测；读不到显示"—"。只用 textContent，不拼 innerHTML。

import "./styles/quick.css";
import "./styles/support-workspace.css";
import { sourceLabel } from "./packSource";

import { ArrowRight } from './lucide';

import { documentChunks, getCurrentPack, getSettings, listDocuments, listFaultCodes, listParameters, lookupParameter, setSetting } from "./api";
import { Copy, FolderOpen, Search, TriangleAlert, icon } from "./icons";
import { formatPageLabel } from "./pageLabel";
import { createProductFilter, emptyFaultCodes, seriesForProduct } from "./faultCodeProductFilter";
import { createQuickFulltext } from "./quickFulltext";
import { createSelectMenu, type SelectMenuHandle } from "./selectMenu";
import { showToast } from "./ui";
import type { ChunkHit, DocumentInfo, FaultCodeHit, ParamHit, PackInfoDto, PackLine, PackSource } from "./types";

// ==================== 对外接口 ====================

export type QuickTab = "code" | "param" | "text" | "compare";

export interface QuickPageOptions {
  /** 以资源包中的原始故障码和系列预填新工单。 */
  onTroubleshoot: (code: string, series: string, line?: PackLine) => void;
  /** 故障代码详情："看手册原文" */
  onOpenFaultCode: (code: string, documentId?: number, source?: PackSource) => void;
  /** 参数详情："看手册原文" */
  onOpenParam: (code: string, documentId?: number) => void;
  onOpenText(hit: ChunkHit, query: string): void;
}

export interface QuickPageHandle {
  element: HTMLElement;
  /** 切换标签并记住（设置键 ui.quick_tab） */
  showTab(tab: QuickTab): void;
  showFaultCode(code: string): void;
  showText(query: string, series?: string | null, line?: PackLine | null): void;
  /** 进入页面、资源包打开或切换后调用 */
  refresh(): Promise<void>;
}

// ==================== 内部 ====================

const TAB_SETTING = "ui.quick_tab";
/** 列表上限：与后端返回条数对齐；正好这么多条时提示缩小范围 */
const LIMIT = 500;
const SEARCH_DELAY = 200;
const SYMPTOMS = [
  ["全部", null], ["过流", /过(?:电)?流/], ["过压", /过(?:电)?压/], ["过载", /过(?:负)?载/],
  ["通讯", /通讯|通信/], ["欠压", /欠(?:电)?压|低电压/],
] as const;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** 空值显示"—"，有内容则原样返回 */
function dash(value: string | null | undefined): string {
  return value && value.length > 0 ? value : "—";
}

/** 说明摘要：第一行非空文字 */
function firstLine(text: string | null): string {
  if (!text) return "—";
  const line = text.split("\n").map(s => s.trim()).find(s => s.length > 0);
  return line ?? "—";
}

/** 出处：手册标题 · 页码（有印刷页码用印刷页码，否则用 PDF 页序） */
function sourceLine(hit: { document_title: string | null; page: number | null; print_page: number | null; pack_source?: PackSource }): string {
  const label = formatPageLabel(hit.page, hit.page, hit.print_page, hit.print_page);
  const title = hit.document_title || "资源包";
  return [sourceLabel(hit.pack_source), title, label].filter(Boolean).join(" · ");
}

/** 像参数号：含数字且没有中文，才按参数号精确查 */
function looksLikeParamCode(text: string): boolean {
  return /\d/.test(text) && !/[一-鿿]/.test(text);
}

function distinctGroups(hits: ParamHit[]): string[] {
  const seen = new Set<string>();
  for (const h of hits) if (h.group_name) seen.add(h.group_name);
  return [...seen];
}

function kvList(rows: Array<[string, string]>): HTMLElement {
  const dl = el("dl", "qk-kv");
  for (const [k, v] of rows) dl.append(el("dt", "", k), el("dd", "", v));
  return dl;
}

/** 表格里上下键移动选中行，并把焦点移到新行 */
function onRowKey(e: KeyboardEvent, body: HTMLTableSectionElement, count: number, current: number, select: (i: number) => void): void {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  if (count === 0) return;
  e.preventDefault();
  const next = Math.max(0, Math.min(count - 1, current + (e.key === "ArrowDown" ? 1 : -1)));
  select(next); // select 会同步重建行
  (body.rows[next] as HTMLTableRowElement | undefined)?.focus();
}

export function createQuickPage(container: HTMLElement, opts: QuickPageOptions): QuickPageHandle {
  let tab: QuickTab = "code";
  let tabChosen = false; // 用户已经点过标签：之后不再用设置里的值覆盖
  let prefsRead = false;
  let refreshSeq = 0;
  let packOpen = false;
  let errorMsg = "";
  let pack: PackInfoDto | null = null;
  let docs: DocumentInfo[] = [];

  // ---- 页面骨架 ----
  const page = el("section", "qk-page");
  page.setAttribute("aria-label", "故障码与参数");

  const tabBar = el("div", "qk-tabs");
  tabBar.setAttribute("role", "tablist");
  const tabBtns = new Map<QuickTab, HTMLButtonElement>();
  for (const [key, label] of [["code", "故障代码"], ["param", "参数"], ["text", "资料全文"], ["compare", "跨系列参数对比"]] as Array<[QuickTab, string]>) {
    const b = el("button", "qk-tab", label);
    b.type = "button";
    b.setAttribute("role", "tab");
    b.addEventListener("click", () => showTab(key));
    tabBar.append(b);
    tabBtns.set(key, b);
  }

  const errorLine = el("p", "qk-error");
  errorLine.setAttribute("role", "status");
  errorLine.hidden = true;

  const emptyBox = el("section", "qk-empty");
  const emptyIcon = el("div", "qk-empty-icon");
  emptyIcon.setAttribute("aria-hidden", "true");
  emptyIcon.append(icon(FolderOpen, 28));
  emptyBox.append(emptyIcon, el("p", "qk-empty-text", "在系统设置 → 技术支持 → 资源包加载本机资料"));

  const body = el("div", "qk-body");
  const fulltext = createQuickFulltext(opts.onOpenText);

  function textFallback(message: HTMLElement, query: () => string, series: () => string | null, line: () => PackLine | null): HTMLElement {
    const block = el("div", "qk-no-quick-hits");
    block.hidden = true;
    const button = el("button", "qk-btn", "转为资料全文搜索");
    button.type = "button";
    button.addEventListener("click", () => showText(query(), series(), line()));
    block.append(message, button);
    return block;
  }

  function setError(message: string): void {
    errorMsg = message;
    errorLine.textContent = message;
    errorLine.hidden = message === "";
  }

  // ==================== 故障代码标签 ====================
  let codeSeries: string | null = null;
  let codeHits: FaultCodeHit[] = [];
  let rawCodeHits: FaultCodeHit[] = [];
  let symptom: (typeof SYMPTOMS)[number][1] = null;
  let codeSel = 0;
  let codeSeq = 0;
  let codeTimer = 0;
  let codeSearching = false;

  const codePane = el("div", "qk-pane");
  const codeMain = el("div", "qk-main");
  const codeBar = el("div", "qk-bar");
  const codeSearch = el("label", "qk-search");
  const codeInput = el("input");
  codeInput.type = "search";
  codeInput.placeholder = "输入代码或名称，例如过流";
  codeInput.setAttribute("aria-label", "输入代码或名称");
  codeInput.addEventListener("input", () => {
    codeSeq++;
    clearCodeResults();
    window.clearTimeout(codeTimer);
    codeTimer = window.setTimeout(() => void loadCodes(), SEARCH_DELAY);
  });
  codeSearch.append(icon(Search, 14), codeInput);
  const codeSeriesMenu: SelectMenuHandle = createSelectMenu({
    options: [{ value: "", label: "全部系列" }],
    value: "",
    width: 160,
    ariaLabel: "系列",
    onChange: v => { codeSeries = v || null; void loadCodes(); },
  });
  codeBar.append(codeSearch, codeSeriesMenu.element);
  const codeProducts = createProductFilter("故障代码产品类型", () => {
    setCodeSeries();
    void loadCodes();
  });

  function setCodeSeries(): void {
    const series = seriesForProduct(pack, docs, codeProducts.line());
    codeSeriesMenu.setOptions([{ value: "", label: "全部系列" }, ...series.map(s => ({ value: s, label: s }))]);
    if (codeSeries !== null && !series.includes(codeSeries)) codeSeries = null;
    codeSeriesMenu.setValue(codeSeries ?? "");
  }

  const symptomBar = el("div", "qk-symptoms");
  symptomBar.setAttribute("role", "group");
  symptomBar.setAttribute("aria-label", "常见症状");
  const symptomButtons = SYMPTOMS.map(([label, pattern]) => {
    const button = el("button", "qk-symptom", label);
    button.type = "button";
    button.addEventListener("click", () => {
      symptom = pattern;
      filterCodes();
    });
    return button;
  });
  symptomBar.append(...symptomButtons);

  function filterCodes(): void {
    const selected = codeHits[codeSel];
    const pattern = symptom;
    codeHits = pattern ? rawCodeHits.filter(hit => pattern.test((hit.name ?? "") + "\n" + (hit.description ?? ""))) : rawCodeHits;
    codeSel = Math.max(0, codeHits.indexOf(selected));
    symptomButtons.forEach((button, index) => button.setAttribute("aria-pressed", String(SYMPTOMS[index][1] === symptom)));
    renderCodes();
  }

  const codeWrap = el("div", "qk-table");
  const codeTable = el("table", "qk-tbl");
  const codeHeadRow = el("tr");
  for (const [label, width] of [["代码", "96px"], ["名称", "140px"], ["说明摘要", ""], ["系列与来源", "29%"]] as Array<[string, string]>) {
    const th = el("th", "", label);
    if (width) th.style.width = width;
    codeHeadRow.append(th);
  }
  const codeHead = el("thead");
  codeHead.append(codeHeadRow);
  const codeBody = el("tbody");
  codeTable.append(codeHead, codeBody);
  codeTable.addEventListener("keydown", e => onRowKey(e, codeBody, codeHits.length, codeSel, selectCode));
  codeWrap.append(codeTable);

  const codeNone = el("p", "qk-none", "没有找到");
  const codeEmpty = textFallback(codeNone, () => codeInput.value.trim(), () => codeSeries, codeProducts.line);
  const codeStatus = el("p", "qk-none", "正在读取故障代码…");
  codeStatus.setAttribute("role", "status");
  codeStatus.hidden = true;
  codeMain.append(codeProducts.element, codeBar, symptomBar, codeWrap, codeEmpty, codeStatus);

  const codeDetail = el("aside", "qk-detail");
  const codeDetailIn = el("div", "qk-detail-in");
  const codeDetailFoot = el("div", "qk-detail-foot");
  codeDetail.append(codeDetailIn, codeDetailFoot);
  codePane.append(codeMain, codeDetail);

  function selectCode(i: number): void {
    codeSel = i;
    renderCodes();
  }

  function renderCodes(): void {
    const rows = codeHits.map((hit, i) => {
      const tr = el("tr", i === codeSel ? "is-selected" : "");
      tr.tabIndex = 0;
      tr.setAttribute("aria-selected", String(i === codeSel));
      const product = el("td", "qk-product", dash(hit.product_series));
      if (hit.pack_source) product.append(el("span", "qk-muted", sourceLabel(hit.pack_source)));
      product.title = [hit.product_series, sourceLabel(hit.pack_source), hit.document_title].filter(Boolean).join(" · ");
      tr.append(
        el("td", "qk-mono", hit.code),
        el("td", "", dash(hit.name)),
        el("td", "qk-muted qk-clip", firstLine(hit.description)),
        product,
      );
      tr.addEventListener("click", () => selectCode(i));
      tr.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); selectCode(i); } });
      return tr;
    });
    codeBody.replaceChildren(...rows);
    const none = codeHits.length === 0;
    codeWrap.hidden = none;
    codeStatus.hidden = !codeSearching;
    codeNone.textContent = emptyFaultCodes(codeProducts.line(), !!codeInput.value.trim() || !!symptom);
    codeEmpty.hidden = !none || codeSearching || errorMsg !== "";

    codeDetailIn.replaceChildren();
    codeDetailFoot.replaceChildren();
    const hit = codeHits[codeSel];
    codeDetailFoot.hidden = !hit;
    if (!hit) return;
    const title = el("div", "qk-fault-title");
    title.append(
      el("p", "qk-src", sourceLine(hit)),
      el("div", "qk-big", hit.code),
      el("div", "qk-name", dash(hit.name)),
    );
    const header = el("header", "qk-fault-head");
    const trouble = el("button", "qk-btn qk-btn-primary");
    trouble.type = "button";
    trouble.classList.add("qk-ticket-action");
    trouble.append(el("span", "", "以此代码受理新工单"), icon(ArrowRight, 14));
    trouble.addEventListener("click", () => opts.onTroubleshoot(hit.code, hit.product_series, hit.pack_source?.line));
    header.append(title, trouble);
    codeDetailIn.append(header, el("h4", "qk-h", "说明"), el("p", "qk-desc", dash(hit.description)));
    const manual = el("button", "qk-btn", "看手册原文");
    manual.type = "button";
    manual.addEventListener("click", () => opts.onOpenFaultCode(hit.code, hit.document_id ?? undefined, hit.pack_source));
    codeDetailFoot.append(manual);
  }

  function clearCodeResults(): void {
    codeSearching = true;
    rawCodeHits = [];
    codeHits = [];
    codeSel = 0;
    renderCodes();
  }

  async function loadCodes(): Promise<void> {
    if (!packOpen) return;
    window.clearTimeout(codeTimer);
    const mine = ++codeSeq;
    clearCodeResults();
    const line = codeProducts.line();
    const query = codeInput.value.trim() || null;
    try {
      const hits = await (line ? listFaultCodes(codeSeries, query, LIMIT, line) : listFaultCodes(codeSeries, query, LIMIT));
      if (mine !== codeSeq) return;
      rawCodeHits = line ? hits.filter(hit => hit.pack_source?.line === line) : hits;
      setError("");
    } catch (err) {
      if (mine !== codeSeq) return;
      rawCodeHits = [];
      setError(`读取故障代码失败：${err}`);
    }
    codeSearching = false;
    filterCodes();
  }

  // ==================== 参数标签 ====================
  let manuals: DocumentInfo[] = [];
  let paramDocId: number | null = null;
  let paramGroup: string | null = null;
  let paramGroups: string[] = [];
  let groupsDocId: number | null = null;
  let paramHits: ParamHit[] = [];
  let paramSel = 0;
  let paramSeq = 0;
  let paramTimer = 0;
  /** 非空时代替表格显示的提示（没有手册 / 手册没有参数表） */
  let paramBlock = "";
  /** 最近一次列表正好 LIMIT 条：显示"只显示前 500 条" */
  let paramLimited = false;

  const paramPane = el("div", "qk-pane");
  const paramMain = el("div", "qk-main");
  const paramBar = el("div", "qk-bar");
  const paramSearch = el("label", "qk-search");
  const paramInput = el("input");
  paramInput.type = "search";
  paramInput.placeholder = "输入参数号或名称，例如 P01.02、加速时间";
  paramInput.setAttribute("aria-label", "输入参数号或名称");
  paramInput.addEventListener("input", () => {
    paramSeq++;
    paramEmpty.hidden = true;
    window.clearTimeout(paramTimer);
    paramTimer = window.setTimeout(() => void loadParams(), SEARCH_DELAY);
  });
  paramSearch.append(icon(Search, 14), paramInput);
  const manualMenu: SelectMenuHandle = createSelectMenu({
    options: [],
    value: "",
    width: 240,
    ariaLabel: "手册",
    onChange: v => {
      paramDocId = Number(v) || null;
      paramGroup = null;
      groupMenu.setValue("");
      void loadParams();
    },
  });
  const groupMenu: SelectMenuHandle = createSelectMenu({
    options: [{ value: "", label: "全部参数组" }],
    value: "",
    width: 200,
    ariaLabel: "参数组",
    onChange: v => { paramGroup = v || null; void loadParams(); },
  });
  paramBar.append(paramSearch, manualMenu.element, groupMenu.element);

  const paramWrap = el("div", "qk-table");
  const paramTable = el("table", "qk-tbl");
  const paramHeadRow = el("tr");
  for (const [label, width] of [["参数号", "96px"], ["名称", "160px"], ["设定范围", ""], ["出厂值", "120px"]] as Array<[string, string]>) {
    const th = el("th", "", label);
    if (width) th.style.width = width;
    paramHeadRow.append(th);
  }
  const paramHead = el("thead");
  paramHead.append(paramHeadRow);
  const paramBody = el("tbody");
  paramTable.append(paramHead, paramBody);
  paramTable.addEventListener("keydown", e => onRowKey(e, paramBody, paramHits.length, paramSel, selectParam));
  paramWrap.append(paramTable);

  const paramNone = el("p", "qk-none", "没有找到");
  const paramEmpty = textFallback(paramNone, () => paramInput.value.trim(),
    () => manuals.find(doc => doc.document_id === paramDocId)?.product_series ?? null,
    () => manuals.find(doc => doc.document_id === paramDocId)?.pack_source?.line ?? null);
  const paramNote = el("p", "qk-note", `只显示前 ${LIMIT} 条，可以选参数组缩小范围`);
  paramNote.hidden = true;
  paramMain.append(paramBar, paramWrap, paramEmpty, paramNote);

  const paramDetail = el("aside", "qk-detail");
  const paramDetailIn = el("div", "qk-detail-in");
  const paramDetailFoot = el("div", "qk-detail-foot");
  paramDetail.append(paramDetailIn, paramDetailFoot);
  paramPane.append(paramMain, paramDetail);

  function selectParam(i: number): void {
    paramSel = i;
    renderParams();
  }

  function renderParams(): void {
    const blocked = paramBlock !== "";
    const none = !blocked && paramHits.length === 0;
    paramNone.textContent = blocked ? paramBlock : "没有找到";
    paramWrap.hidden = blocked || none;
    paramEmpty.hidden = !(blocked || (none && errorMsg === ""));
    paramNote.hidden = blocked || !paramLimited;

    const rows = blocked ? [] : paramHits.map((hit, i) => {
      const tr = el("tr", i === paramSel ? "is-selected" : "");
      tr.tabIndex = 0;
      tr.setAttribute("aria-selected", String(i === paramSel));
      tr.append(
        el("td", "qk-mono", hit.code),
        el("td", "", dash(hit.name)),
        el("td", "qk-muted qk-clip", dash(hit.setting_range)),
        el("td", "qk-muted", dash(hit.default_value)),
      );
      tr.addEventListener("click", () => selectParam(i));
      tr.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); selectParam(i); } });
      return tr;
    });
    paramBody.replaceChildren(...rows);

    paramDetailIn.replaceChildren();
    paramDetailFoot.replaceChildren();
    const hit = blocked ? undefined : paramHits[paramSel];
    paramDetailFoot.hidden = !hit;
    if (!hit) return;
    const safety = el("div", "qk-safety");
    safety.append(icon(TriangleAlert, 14), el("span", "", "只查不改。参数调整由工程师现场核对后执行。"));
    paramDetailIn.append(
      el("p", "qk-src", sourceLine(hit)),
      el("div", "qk-big", hit.code),
      el("div", "qk-name", dash(hit.name)),
      kvList([
        ["设定范围", dash(hit.setting_range)],
        ["出厂值", dash(hit.default_value)],
        ["更改", dash(hit.change_mark)],
        ["参数组", dash(hit.group_name)],
      ]),
      el("h4", "qk-h", "说明"),
      el("p", "qk-desc", dash(hit.description)),
      safety,
    );
    const manual = el("button", "qk-btn", "看手册原文");
    manual.type = "button";
    manual.addEventListener("click", () => opts.onOpenParam(hit.code, hit.document_id));
    const copy = el("button", "qk-btn");
    copy.type = "button";
    copy.append(icon(Copy, 14), el("span", "", "复制"));
    copy.addEventListener("click", () => {
      const text = [hit.code, hit.name, dash(hit.setting_range), dash(hit.default_value)].join(" ");
      void navigator.clipboard.writeText(text).then(
        () => showToast("已复制", "success"),
        () => showToast("复制失败，请重试", "error"),
      );
    });
    paramDetailFoot.append(manual, copy);
  }

  function setGroupOptions(): void {
    groupMenu.setOptions([{ value: "", label: "全部参数组" }, ...paramGroups.map(g => ({ value: g, label: g }))]);
    groupMenu.setValue(paramGroup ?? "");
  }

  async function loadParams(): Promise<void> {
    if (!packOpen) return;
    window.clearTimeout(paramTimer);
    const mine = ++paramSeq;
    paramEmpty.hidden = true;
    const doc = manuals.find(d => d.document_id === paramDocId);
    if (!doc) {
      paramBlock = "资源包里没有手册";
      paramHits = [];
      paramLimited = false;
      renderParams();
      return;
    }
    if (doc.param_count === 0) {
      // v1 / v2 资源包或手册里没有参数表
      paramBlock = "这份手册没有结构化参数表。";
      paramHits = [];
      paramLimited = false;
      renderParams();
      return;
    }
    paramBlock = "";
    const group = paramGroup;
    const query = paramInput.value.trim();
    const byCode = query !== "" && looksLikeParamCode(query);
    try {
      // 参数号精确查：lookup_parameter 不分组，这里按参数组再过滤；否则读整本手册（或当前参数组）后按名称过滤
      const base = byCode ? null : await listParameters(doc.document_id, group, doc.pack_source);
      if (mine !== paramSeq) return;
      if (groupsDocId !== doc.document_id) {
        const source = group === null && base ? base : await listParameters(doc.document_id, null, doc.pack_source);
        if (mine !== paramSeq) return;
        paramGroups = distinctGroups(source);
        groupsDocId = doc.document_id;
        setGroupOptions();
      }
      let hits: ParamHit[];
      if (base) {
        const q = query.toLowerCase();
        hits = q ? base.filter(h => h.name.toLowerCase().includes(q)) : base;
      } else {
        const found = await lookupParameter(query, doc.product_series);
        if (mine !== paramSeq) return;
        hits = found.filter(h => h.document_id === doc.document_id && (group === null || h.group_name === group));
      }
      paramLimited = base !== null && base.length === LIMIT;
      paramHits = hits;
      paramSel = 0;
      setError("");
    } catch (err) {
      if (mine !== paramSeq) return;
      paramHits = [];
      paramLimited = false;
      paramSel = 0;
      setError(`读取参数失败：${err}`);
    }
    renderParams();
  }

  // ==================== 跨系列参数对比 ====================
  type CompareRow = { code: string; a: ParamHit[]; b: ParamHit[]; differences: string[] };
  let compareDocs: DocumentInfo[] = [];
  let compareRows: CompareRow[] = [];
  let compareRevision = 0;
  let compareStatus = "";
  let compareCache = new Map<number, Promise<ParamHit[]>>();
  const comparePane = el("section", "qk-pane qk-compare-pane");
  comparePane.setAttribute("role", "tabpanel");
  const controls = el("div", "qk-compare-controls");
  const sourceControls = el("div", "qk-compare-sources");
  const selectA = createNativeSelect();
  const selectB = createNativeSelect();
  for (const [label, select] of [["系列/手册 A", selectA], ["系列/手册 B", selectB]] as const) {
    const field = el("label", "qk-compare-field");
    field.append(el("span", "", label), select);
    sourceControls.append(field);
  }
  const filterBar = el("div", "qk-compare-filters");
  const compareSearch = el("label", "qk-search");
  const compareInput = el("input");
  compareInput.type = "search";
  compareInput.setAttribute("aria-label", "筛选功能码或参数名称");
  compareInput.placeholder = "筛选功能码或参数名称";
  compareSearch.append(icon(Search, 14), compareInput);
  const diffLabel = el("label", "qk-only-difference");
  const diffInput = el("input");
  diffInput.type = "checkbox";
  diffLabel.append(diffInput, el("span", "", "仅显示差异项"));
  filterBar.append(compareSearch, diffLabel);
  const compareSummary = el("p", "qk-compare-summary");
  compareSummary.setAttribute("role", "status");
  controls.append(sourceControls, filterBar);
  const compareWrap = el("div", "qk-table");
  const compareTable = el("table", "qk-compare-table");
  compareTable.setAttribute("aria-label", "跨系列参数对比");
  const compareHead = compareTable.createTHead().insertRow();
  for (const label of ["功能码", "手册 A", "手册 B", "差异"]) {
    const th = el("th", "", label);
    th.scope = "col";
    compareHead.append(th);
  }
  const compareBody = compareTable.createTBody();
  compareWrap.append(compareTable);
  comparePane.append(controls, compareSummary, compareWrap);

  function compareLabel(doc: DocumentInfo): string {
    return [sourceLabel(doc.pack_source), doc.product_series, doc.title, doc.doc_version].filter(Boolean).join(" · ");
  }

  function compareOptions(): void {
    const previousA = Number(selectA.value);
    const previousB = Number(selectB.value);
    compareDocs = docs.filter(doc => doc.doc_type === "manual" && doc.param_count > 0);
    const a = compareDocs.find(doc => doc.document_id === previousA) ?? compareDocs[0];
    replaceSelectOptions(selectA, ...compareDocs.map(doc => new Option(compareLabel(doc), String(doc.document_id))));
    if (a) selectA.value = String(a.document_id);
    setRightManual(previousB);
  }

  function setRightManual(previousB: number): void {
    const a = compareDocs.find(doc => String(doc.document_id) === selectA.value);
    const alternatives = compareDocs.filter(doc => doc !== a);
    const b = alternatives.find(doc => doc.document_id === previousB)
      ?? alternatives.find(doc => doc.product_series !== a?.product_series)
      ?? alternatives[0];
    replaceSelectOptions(selectB, ...alternatives.map(doc => new Option(compareLabel(doc), String(doc.document_id))));
    if (b) selectB.value = String(b.document_id);
  }

  function parametersFor(doc: DocumentInfo): Promise<ParamHit[]> {
    const cache = compareCache;
    const cached = cache.get(doc.document_id);
    if (cached) return cached;
    const pending = (async () => {
      const base = await listParameters(doc.document_id, null, doc.pack_source);
      if (base.length >= doc.param_count) return base;
      // list_parameters 最多 500 条。分页读取原文附带的同一 params 表行，避免误判缺项。
      const all = new Map(base.map(item => [item.id, item]));
      const pageSize = 50;
      let ordinal = 0;
      while (all.size < doc.param_count) {
        if (cache !== compareCache) return [];
        const page = await documentChunks(doc.document_id, ordinal, pageSize, doc.pack_source);
        if (!page?.length) break;
        for (const chunk of page) {
          if (chunk.param) all.set(chunk.param.id, chunk.param);
        }
        const next = page[page.length - 1].ordinal + 1;
        if (next <= ordinal || page.length < pageSize) break;
        ordinal = next;
      }
      if (all.size < doc.param_count) throw new Error("参数未能完整读取，暂无法可靠比较。");
      return [...all.values()];
    })().catch(err => {
      cache.delete(doc.document_id);
      throw err;
    });
    cache.set(doc.document_id, pending);
    return pending;
  }

  function pairParameters(a: ParamHit[], b: ParamHit[]): CompareRow[] {
    const rows = new Map<string, CompareRow>();
    // 同功能码可能出现多条原文记录。保留所有条目，避免把某个型号的适用值当作全系列值。
    for (const [side, hits] of [["a", a], ["b", b]] as const) {
      for (const hit of hits) {
        let row = rows.get(hit.code);
        if (!row) {
          row = { code: hit.code, a: [], b: [], differences: [] };
          rows.set(hit.code, row);
        }
        row[side].push(hit);
      }
    }

    const values = (items: ParamHit[], key: "default_value" | "setting_range") =>
      JSON.stringify([...new Set(items.map(item => item[key] || ""))].sort());
    const pairs = (items: ParamHit[]) =>
      JSON.stringify([...new Set(items.map(item => JSON.stringify([item.default_value || "", item.setting_range || ""])))].sort());
    for (const row of rows.values()) {
      if (!row.a.length || !row.b.length) {
        row.differences.push(row.a.length ? "仅 A 有记录" : "仅 B 有记录");
        continue;
      }
      if (values(row.a, "default_value") !== values(row.b, "default_value")) row.differences.push("出厂值不同");
      if (values(row.a, "setting_range") !== values(row.b, "setting_range")) row.differences.push("设定范围不同");
      if (!row.differences.length && pairs(row.a) !== pairs(row.b)) row.differences.push("值与范围组合不同");
    }
    return [...rows.values()].sort((left, right) => left.code.localeCompare(right.code, "zh-CN", { numeric: true }));
  }

  function paramCell(items: ParamHit[]): HTMLTableCellElement {
    const cell = el("td", "qk-compare-params");
    if (!items.length) {
      cell.textContent = "—";
      return cell;
    }
    for (const item of items) {
      const details = el("dl", "qk-compare-values");
      details.append(
        el("dt", "", "出厂值"), el("dd", "", dash(item.default_value)),
        el("dt", "", "设定范围"), el("dd", "", dash(item.setting_range)),
      );
      const block = el("div", "qk-compare-item");
      block.append(el("div", "qk-compare-name", dash(item.name)), details);
      if (items.length > 1) block.append(el("div", "qk-compare-origin", sourceLine(item)));
      cell.append(block);
    }
    return cell;
  }

  function renderComparison(): void {
    const query = compareInput.value.trim().toLowerCase();
    const totalDiff = compareRows.filter(row => row.differences.length).length;
    const results = compareRows.filter(row => (!diffInput.checked || row.differences.length)
      && (!query || row.code.toLowerCase().includes(query)
        || [...row.a, ...row.b].some(item => item.name.toLowerCase().includes(query))));
    compareSummary.textContent = compareStatus || (results.length
      ? "显示 " + results.length + " / " + compareRows.length + " 个功能码 · 共 " + totalDiff + " 个差异项"
      : "没有匹配的参数。");
    compareWrap.hidden = !results.length || !!compareStatus;
    compareInput.disabled = diffInput.disabled = !!compareStatus;
    const fragment = document.createDocumentFragment();
    for (const row of results) {
      const tr = el("tr", row.differences.length ? "is-different" : "");
      const heading = el("th", "qk-compare-code", dash(row.code));
      heading.scope = "row";
      const changes = el("td", "qk-compare-diff");
      for (const detail of row.differences) changes.append(el("span", "", detail));
      if (!row.differences.length) changes.textContent = "—";
      tr.append(heading, paramCell(row.a), paramCell(row.b), changes);
      fragment.append(tr);
    }
    compareBody.replaceChildren(fragment);
  }

  async function loadComparison(): Promise<void> {
    if (!packOpen) return;
    const mine = ++compareRevision;
    compareRows = [];
    selectA.disabled = selectB.disabled = compareDocs.length < 2;
    const a = compareDocs.find(doc => String(doc.document_id) === selectA.value);
    const b = compareDocs.find(doc => String(doc.document_id) === selectB.value);
    if (!a || !b) {
      compareStatus = compareDocs.length === 0 ? "当前资源包不含参数表" : "当前资源包只有一本含参数表的手册。";
      renderComparison();
      return;
    }
    compareStatus = "正在读取两份手册的参数…";
    renderComparison();
    try {
      const [left, right] = await Promise.all([parametersFor(a), parametersFor(b)]);
      if (mine !== compareRevision) return;
      compareRows = pairParameters(left, right);
      compareStatus = "";
    } catch (err) {
      if (mine !== compareRevision) return;
      compareStatus = "读取参数对比失败：" + (err instanceof Error ? err.message : String(err));
    }
    renderComparison();
  }

  selectA.addEventListener("change", () => {
    setRightManual(Number(selectB.value));
    void loadComparison();
  });
  selectB.addEventListener("change", () => { void loadComparison(); });
  compareInput.addEventListener("input", renderComparison);
  diffInput.addEventListener("change", renderComparison);

  // ==================== 资源包、标签切换 ====================

  function applyDocs(): void {
    codeProducts.setScope(pack, docs);
    setCodeSeries();
    fulltext.setScope(pack, docs);

    compareOptions();
    manuals = docs.filter(d => d.doc_type === "manual");
    manualMenu.setOptions(manuals.map(d => ({ value: String(d.document_id), label: d.title, hint: [sourceLabel(d.pack_source), d.doc_version].filter(Boolean).join(" · ") || undefined })));
    if (!manuals.some(d => d.document_id === paramDocId)) {
      paramDocId = manuals[0]?.document_id ?? null;
      paramGroup = null;
    }
    manualMenu.setValue(paramDocId === null ? "" : String(paramDocId));
  }

  function applyTab(): void {
    for (const [key, b] of tabBtns) {
      const on = key === tab;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
    }
    codePane.hidden = tab !== "code";
    paramPane.hidden = tab !== "param";
    fulltext.element.hidden = tab !== "text";
    comparePane.hidden = tab !== "compare";
  }

  function renderCurrent(): void {
    if (!packOpen) return;
    if (tab === "code") void loadCodes();
    else if (tab === "param") void loadParams();
    else if (tab === "text") void fulltext.load();
    else void loadComparison();
  }

  function showTab(next: QuickTab): void {
    if (next !== tab) {
      if (tab === "text") fulltext.clear();
      else if (tab === "code") { codeSeq++; window.clearTimeout(codeTimer); }
      else if (tab === "param") { paramSeq++; window.clearTimeout(paramTimer); }
      else compareRevision++;
      if (packOpen) setError("");
    }
    tab = next;
    tabChosen = true;
    applyTab();
    void setSetting(TAB_SETTING, next).catch(() => undefined);
    renderCurrent();
  }

  async function readPrefs(): Promise<void> {
    if (prefsRead) return;
    prefsRead = true;
    try {
      const values = await getSettings(TAB_SETTING);
      const saved = values[TAB_SETTING];
      if (!tabChosen && (saved === "code" || saved === "param" || saved === "text" || saved === "compare")) tab = saved;
    } catch {
      // 读不到设置就用默认标签
    }
    applyTab();
  }

  async function refresh(): Promise<void> {
    const mine = ++refreshSeq;
    codeSeq++;
    paramSeq++;
    compareRevision++;
    fulltext.clear();
    compareCache = new Map();
    packOpen = false;
    body.hidden = true;
    setError("");
    window.clearTimeout(codeTimer);
    window.clearTimeout(paramTimer);
    await readPrefs();
    let loadedPack: PackInfoDto | null = null;
    let list: DocumentInfo[] = [];
    let failure = "";
    try {
      loadedPack = await getCurrentPack();
      if (loadedPack) list = await listDocuments();
    } catch (err) {
      failure = `读取资源包失败：${err}`;
    }
    if (mine !== refreshSeq) return;
    pack = loadedPack;
    packOpen = pack !== null;
    docs = list;
    emptyBox.hidden = packOpen;
    body.hidden = !packOpen;
    setError(failure);
    if (!packOpen) {
      rawCodeHits = [];
      codeHits = [];
      paramHits = [];
      return;
    }
    groupsDocId = null; // 资源包可能变了：参数组重新读取
    applyDocs();
    renderCurrent();
  }

  page.append(tabBar, errorLine, emptyBox, body);
  body.append(codePane, paramPane, fulltext.element, comparePane);
  container.append(page);
  applyTab();
  emptyBox.hidden = true;
  body.hidden = true;

  function showFaultCode(code: string): void {
    window.clearTimeout(codeTimer);
    codeSeries = null;
    codeProducts.select(null);
    setCodeSeries();
    symptom = null;
    codeInput.value = code;
    showTab("code");
  }

  function showText(query: string, series: string | null = null, line: PackLine | null = null): void {
    fulltext.prefill(query, series, line);
    showTab("text");
    fulltext.focus();
  }

  return { element: page, showTab, showFaultCode, showText, refresh };
}
