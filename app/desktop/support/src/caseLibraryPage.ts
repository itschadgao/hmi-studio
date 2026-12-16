import { createSelectMenu, type SelectMenuHandle } from "./selectMenu";
// 案例库（D16，F35）：浏览随资源包发布、已审核的应用案例。
//
// 数据只来自当前资源包（T42 的 list_pack_cases / get_pack_case 两个命令）：
// 工程师自己整理的案例草稿不在这里（草稿只留在各自的"整理案例"会话里）。
// 内容不编造：资源包里没有案例就显示空状态，字段为空就不显示对应的行。
// 纯 DOM 操作：节点一律用 createElement + textContent 组装，不使用原生弹窗，不加载网络资源。
// 本模块只做页面本身，装配（左栏"案例库"入口、页面容器）在第 2 轮 F34 里做。

import "./styles/case-library.css";
import "./styles/support-workspace.css";
import { sourceLabel } from "./packSource";

import { getPackCase, listPackCases } from "./api";
import { Copy, Search, icon } from "./icons";
import { renderManualText } from "./textFormat";
import { PackCase, PackInfoDto } from "./types";
import { showToast } from "./ui";
import { createEmptyState } from "./emptyState";

// ==================== 对外接口 ====================

export interface CaseLibraryHandle {
  element: HTMLElement;
  /** 进入页面时调用：按当前筛选条件重新读取案例 */
  refresh(): Promise<void>;
  /** 外壳打开或关闭资源包后调用（null 表示没有打开） */
  updatePack(pack: PackInfoDto | null): void;
  /** 在案例库里打开一个案例（工作台用）：清掉筛选，选中并显示它；资源包里没有时返回 false */
  openCase(caseId: number): Promise<boolean>;
}

// ==================== 常量 ====================

/** 一次最多取多少条案例（T42 的 limit 上限是 500） */
const CASE_LIMIT = 500;
/** 搜索框输入停顿多久后查询 */
const SEARCH_DEBOUNCE_MS = 300;
/** 负载类型的取值（和资源包 cases.load_type 一致，D9） */
const LOAD_TYPES = ["风机水泵", "传送带", "提升起重", "其他"];
/** 下拉框"全部"选项的值 */
const ALL_VALUE = "";

/** 详情里的三段：字段名与资源包 cases 表一致 */
const DETAIL_SECTIONS: Array<{ label: string; pick: (item: PackCase) => string | null }> = [
  { label: "故障现象", pick: (item) => item.symptom },
  { label: "最终原因", pick: (item) => item.root_cause },
  { label: "处理过程", pick: (item) => item.resolution },
];

// ==================== 工具 ====================

function div(className: string): HTMLElement {
  const el = document.createElement("div");
  el.className = className;
  return el;
}

function span(className: string): HTMLElement {
  const el = document.createElement("span");
  el.className = className;
  return el;
}

/** 按值计数（trim 后为空的不计），按件数倒序、同数按名称 */
function countValues(values: Array<string | null>): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const raw of values) {
    const value = raw ? raw.trim() : "";
    if (!value) continue;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return Array.from(counts.entries()).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN")
  );
}

/** reviewed_at（ISO 8601）取日期部分；没有或认不出来返回空串（不猜日期） */
function reviewDate(reviewedAt: string | null): string {
  if (!reviewedAt) return "";
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(reviewedAt.trim());
  return m ? m[1] : "";
}

/** 卡片和详情上的小标签：型号（系列 / 具体型号）、故障代码、负载类型；没有的不显示 */
function caseTags(item: PackCase): string[] {
  const tags: string[] = [];
  const push = (value: string | null): void => {
    const text = value ? value.trim() : "";
    if (text && !tags.includes(text)) tags.push(text);
  };
  push(sourceLabel(item.pack_source));
  push(item.product_series);
  push(item.model);
  push(item.fault_code);
  push(item.load_type);
  return tags;
}

// ==================== 页面实现 ====================

class CaseLibraryController implements CaseLibraryHandle {
  readonly element: HTMLElement;

  // ---- DOM ----
  private readonly demoBannerEl: HTMLElement;
  private readonly searchInput: HTMLInputElement;
  private readonly seriesSelect: SelectMenuHandle;
  private seriesOptionCount = 1;
  private readonly loadSelect: SelectMenuHandle;
  private readonly countEl: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly detailScrollEl: HTMLElement;
  private readonly copyBtn: HTMLButtonElement;
  /** 列表卡片的 DOM，按 case_id 索引（切换选中时只改 class，不重建） */
  private readonly cardEls = new Map<number, HTMLElement>();

  // ---- 状态 ----
  private pack: PackInfoDto | null = null;
  private cases: PackCase[] = [];
  /** 当前详情里的案例（复制时用它）；null 表示没选中 */
  private detail: PackCase | null = null;
  private selectedId: number | null = null;
  private query = "";
  private series: string | null = null;
  private loadType: string | null = null;
  private searchTimer: number | null = null;
  /** 请求序号：筛选条件连续变化时丢掉旧结果 */
  private listSeq = 0;
  private detailSeq = 0;
  /** 列表状态：loading 读取中 / ready 有结果 / error 读取失败 */
  private listState: "loading" | "ready" | "error" = "ready";

  constructor() {

    this.element = div("cl-page");
    this.element.setAttribute("aria-label", "已审核案例");

    // ---- 演示资源包横幅（默认隐藏，按 pack.demo 显示） ----
    this.demoBannerEl = div("cl-demo-banner");
    this.demoBannerEl.textContent = "演示资源包 · 内容为虚构示例";
    this.demoBannerEl.hidden = true;

    // ---- 主体（D27：和资料库统一为两栏）：左边列表（顶部是标题和筛选），右边阅读 ----
    const body = div("cl-body");
    const listPane = div("cl-list-pane");

    // 筛选条：搜索框 + 型号 + 负载类型 + 共 N 条
    const filters = div("cl-filters");
    const searchWrap = div("cl-search");
    searchWrap.appendChild(icon(Search, 14));
    this.searchInput = document.createElement("input");
    this.searchInput.type = "text";
    this.searchInput.className = "input cl-search-input";
    this.searchInput.placeholder = "搜索案例标题、现象、原因";
    this.searchInput.setAttribute("aria-label", "搜索案例");
    this.searchInput.addEventListener("input", () => this.onSearchInput());
    searchWrap.appendChild(this.searchInput);

    this.seriesSelect = createSelectMenu({ ariaLabel: "按型号筛选", width: "full", value: ALL_VALUE, options: [], onChange: value => { this.series = value || null; void this.reloadList(); } });
    this.loadSelect = createSelectMenu({ ariaLabel: "按负载类型筛选", width: "full", value: ALL_VALUE, options: [{ value: ALL_VALUE, label: "全部负载类型" }, ...LOAD_TYPES.map(type => ({ value: type, label: type }))], onChange: value => { this.loadType = value || null; void this.reloadList(); } });

    this.countEl = span("cl-count");
    filters.append(searchWrap, this.seriesSelect.element, this.loadSelect.element, this.countEl);

    this.listEl = div("cl-grid");
    listPane.append(filters, this.listEl);

    // 详情：单独滚动的内容 + 底部固定操作条（D16）
    const detail = document.createElement("aside");
    detail.className = "cl-detail";
    detail.setAttribute("aria-label", "案例详情");
    this.detailScrollEl = div("cl-detail-scroll");
    const actions = div("cl-detail-actions");
    this.copyBtn = document.createElement("button");
    this.copyBtn.type = "button";
    this.copyBtn.className = "btn cl-copy-btn";
    this.copyBtn.append(icon(Copy, 14), document.createTextNode("复制"));
    this.copyBtn.disabled = true;
    this.copyBtn.addEventListener("click", () => void this.copyCase());
    actions.appendChild(this.copyBtn);
    detail.append(this.detailScrollEl, actions);

    body.append(listPane, detail);
    this.element.append(this.demoBannerEl, body);

    // 首屏：还没拿到资源包，先按"没打开"显示
    this.syncFilterEnabled();
    this.renderList();
    this.renderDetailPlaceholder();
  }

  // ==================== 对外方法 ====================

  /** 进入页面时调用：按当前筛选条件重新读取（筛选条件保留） */
  async refresh(): Promise<void> {
    if (!this.pack) {
      this.cases = [];
      this.listState = "ready";
      this.renderList();
      this.renderDetailPlaceholder();
      return;
    }
    await this.reloadList();
  }

  /** 资源包变化：更新型号下拉的来源、演示横幅，并重置筛选和选中 */
  updatePack(pack: PackInfoDto | null): void {
    const changed = JSON.stringify(this.pack) !== JSON.stringify(pack);
    ++this.detailSeq;
    this.pack = pack;
    this.demoBannerEl.hidden = !(pack !== null && pack.demo);
    this.rebuildSeriesOptions();
    this.syncFilterEnabled();

    if (changed) {
      // 换了资源包：旧的筛选条件可能已经不适用，回到全部并清空搜索
      this.series = null;
      this.loadType = null;
      this.seriesSelect.setValue(ALL_VALUE);
      this.loadSelect.setValue(ALL_VALUE);
      this.selectedId = null;
      this.renderDetailPlaceholder();
    }

    void this.reloadList();
  }

  /**
   * 在案例库里打开一个案例（工作台的"最新审核案例"用）：清掉搜索和筛选，读出它，选中并显示详情。
   * 资源包里找不到这条案例时返回 false，不改动选中状态以外的内容。
   */
  async openCase(caseId: number): Promise<boolean> {
    if (!this.pack) return false;

    if (this.searchTimer !== null) {
      window.clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    this.query = "";
    this.searchInput.value = "";
    this.series = null;
    this.loadType = null;
    this.seriesSelect.setValue(ALL_VALUE);
    this.loadSelect.setValue(ALL_VALUE);

    let exists = false;
    try {
      exists = (await getPackCase(caseId)) !== null;
    } catch {
      return false;
    }
    if (!exists) return false;

    // 先把它标成选中，列表重读时不会把它清掉
    this.selectedId = caseId;
    await this.reloadList();
    await this.select(caseId);
    return this.selectedId === caseId;
  }

  // ==================== 筛选条 ====================

  /** 型号候选随资源包变化更新。 */
  private rebuildSeriesOptions(): void {
    const series = Array.from(new Set((this.pack?.product_series ?? []).map(name => name.trim()).filter(Boolean)));
    this.seriesOptionCount = series.length + 1;
    this.seriesSelect.setOptions([{ value: ALL_VALUE, label: "全部型号" }, ...series.map(name => ({ value: name, label: name }))]);
    if (this.series !== null && series.includes(this.series)) this.seriesSelect.setValue(this.series);
    else { this.series = null; this.seriesSelect.setValue(ALL_VALUE); }
  }

  private syncFilterEnabled(): void {
    const enabled = this.pack !== null;
    this.searchInput.disabled = !enabled;
    this.seriesSelect.setDisabled(!enabled || this.seriesOptionCount <= 1);
    this.loadSelect.setDisabled(!enabled);
  }

  /** 搜索框输入：停顿 300ms 再查，避免每敲一个字就发一次命令 */
  private onSearchInput(): void {
    if (this.searchTimer !== null) {
      window.clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    this.searchTimer = window.setTimeout(() => {
      this.searchTimer = null;
      this.query = this.searchInput.value;
      void this.reloadList();
    }, SEARCH_DEBOUNCE_MS);
  }

  /** 有没有生效的筛选条件（用来区分"资源包里没有案例"和"筛选后为空"） */
  private hasFilter(): boolean {
    return this.query.trim() !== "" || this.series !== null || this.loadType !== null;
  }

  // ==================== 列表 ====================

  /** 按当前条件读取案例列表（请求序号保证只渲染最后一次的结果） */
  private async reloadList(): Promise<void> {
    const seq = ++this.listSeq;

    if (!this.pack) {
      this.cases = [];
      this.listState = "ready";
      this.renderList();
      return;
    }

    this.listState = "loading";
    this.renderList();

    const keyword = this.query.trim();
    let items: PackCase[] = [];
    try {
      items = await listPackCases(
        keyword === "" ? null : keyword,
        this.series,
        this.loadType,
        CASE_LIMIT
      );
    } catch (err) {
      if (seq !== this.listSeq) return;
      console.warn("案例库：读取资源包案例失败", err);
      this.cases = [];
      this.listState = "error";
      this.renderList();
      return;
    }
    if (seq !== this.listSeq) return;

    this.cases = items;
    this.listState = "ready";

    // 选中的案例不在新结果里：详情回到"没选中"
    if (this.selectedId !== null && !items.some((item) => item.case_id === this.selectedId)) {
      this.selectedId = null;
    }
    this.renderList();

    // 没选中时右侧显示概览（F61）；不再自动打开第一条
    if (this.selectedId === null) {
      this.renderDetailEmpty();
    }
  }

  /** 渲染列表区：空状态 / 读取中 / 读取失败 / 卡片网格 */
  private renderList(): void {
    this.listEl.replaceChildren();
    this.cardEls.clear();
    this.renderCount();

    if (!this.pack) {
      this.listEl.appendChild(
        this.buildEmptyBlock("还没有打开资源包", "在系统设置 → 技术支持 → 资源包加载本机资料")
      );
      return;
    }
    if (this.listState === "loading") {
      this.listEl.appendChild(this.buildTip("正在读取案例…"));
      return;
    }
    if (this.listState === "error") {
      this.listEl.appendChild(this.buildTip("案例列表读取失败"));
      return;
    }
    if (this.cases.length === 0) {
      if (this.hasFilter()) {
        this.listEl.appendChild(this.buildTip("没有符合条件的案例"));
      } else {
        this.listEl.appendChild(
          this.buildEmptyBlock(
            "这个资源包还没有收录案例。",
            "工程师在会话里整理的案例，审核通过后会随下一版资源包发布。"
          )
        );
      }
      return;
    }

    for (const item of this.cases) {
      const card = this.buildCard(item);
      this.cardEls.set(item.case_id, card);
      this.listEl.appendChild(card);
    }
    this.highlightSelection();
  }

  /** 右侧"共 N 条"；条数被上限截断时如实标"+" */
  private renderCount(): void {
    if (!this.pack || this.listState !== "ready") {
      this.countEl.textContent = "";
      return;
    }
    const count = this.cases.length;
    this.countEl.textContent =
      count >= CASE_LIMIT ? `共 ${CASE_LIMIT}+ 条` : `共 ${count} 条`;
  }

  /** 构造一张案例卡：衬线标题、小标签、现象两行、审核日期 */
  private buildCard(item: PackCase): HTMLElement {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "cl-card";
    card.setAttribute("aria-pressed", "false");

    const titleEl = div("cl-card-title");
    titleEl.textContent = item.title;
    card.appendChild(titleEl);

    const tags = caseTags(item);
    if (tags.length > 0) {
      const tagsEl = div("cl-card-tags");
      for (const tag of tags) {
        const tagEl = span("cl-tag");
        tagEl.textContent = tag;
        tagsEl.appendChild(tagEl);
      }
      card.appendChild(tagsEl);
    }

    const symptom = item.symptom ? item.symptom.trim() : "";
    if (symptom) {
      const symptomEl = div("cl-card-symptom");
      symptomEl.textContent = `现象：${symptom}`;
      card.appendChild(symptomEl);
    }

    const date = reviewDate(item.reviewed_at);
    if (date) {
      const dateEl = div("cl-card-date");
      dateEl.textContent = `审核于 ${date}`;
      card.appendChild(dateEl);
    }

    card.addEventListener("click", () => void this.select(item.case_id));
    return card;
  }

  /** 选中状态只改 class，不重建卡片（滚动位置和焦点不丢） */
  private highlightSelection(): void {
    for (const [caseId, card] of this.cardEls) {
      const selected = caseId === this.selectedId;
      card.classList.toggle("is-selected", selected);
      card.setAttribute("aria-pressed", selected ? "true" : "false");
    }
  }

  // ==================== 详情 ====================

  /** 选中一个案例：先用列表里的数据画出来，再回读一次最新内容 */
  private async select(caseId: number): Promise<void> {
    this.selectedId = caseId;
    this.highlightSelection();

    const fromList = this.cases.find((item) => item.case_id === caseId) ?? null;
    if (fromList) this.renderDetail(fromList);

    const seq = ++this.detailSeq;
    try {
      const fresh = await getPackCase(caseId, fromList?.pack_source);
      if (seq !== this.detailSeq) return;
      if (!fresh) {
        this.selectedId = null;
        this.highlightSelection();
        this.renderDetailPlaceholder("这个案例已经不在当前资源包里");
        return;
      }
      this.renderDetail(fresh);
    } catch (err) {
      if (seq !== this.detailSeq) return;
      console.warn("案例库：读取案例详情失败", err);
      // 列表里的数据已经画出来了就保留；没有的话给一句提示
      if (!fromList) this.renderDetailPlaceholder("案例详情读取失败");
    }
  }

  /** 把一条案例画进详情区（原文三段交给 renderManualText，只改显示不改字） */
  private renderDetail(item: PackCase): void {
    this.detail = item;
    this.detailScrollEl.replaceChildren();

    const titleEl = document.createElement("h2");
    titleEl.className = "cl-detail-title";
    titleEl.textContent = item.title;
    this.detailScrollEl.appendChild(titleEl);

    const tags = caseTags(item);
    if (tags.length > 0) {
      const tagsEl = div("cl-detail-tags");
      for (const tag of tags) {
        const tagEl = span("cl-tag");
        tagEl.textContent = tag;
        tagsEl.appendChild(tagEl);
      }
      this.detailScrollEl.appendChild(tagsEl);
    }

    for (const section of DETAIL_SECTIONS) {
      const text = section.pick(item);
      if (!text || !text.trim()) continue;
      const block = div("cl-detail-section");
      const labelEl = div("cl-detail-label");
      labelEl.textContent = section.label;
      block.append(labelEl, renderManualText(text));
      this.detailScrollEl.appendChild(block);
    }

    // 底部一行：审核日期 + 资源包名称和版本（没有审核日期就不显示日期那半句）
    const parts: string[] = [];
    const date = reviewDate(item.reviewed_at);
    if (date) parts.push(`审核于 ${date}`);
    if (item.pack_source) parts.push(`资源包 ${item.pack_source.title} · ${sourceLabel(item.pack_source)}`);
    else if (this.pack && this.pack.pack_id !== "multi-pack") parts.push(`资源包 ${this.pack.title} v${this.pack.pack_version}`);
    if (parts.length > 0) {
      const metaEl = div("cl-detail-meta");
      metaEl.textContent = parts.join(" · ");
      this.detailScrollEl.appendChild(metaEl);
    }

    this.copyBtn.disabled = false;
    this.detailScrollEl.scrollTop = 0;
  }

  /** 没选中（或没有可显示内容）时的详情占位：文字不变，样式换成统一空状态 */
  private renderDetailPlaceholder(text = "在左边选择一个案例查看"): void {
    this.detail = null;
    this.detailScrollEl.replaceChildren();
    const placeholder = div("cl-detail-placeholder");
    placeholder.appendChild(createEmptyState({ icon: "inbox", title: text }));
    this.detailScrollEl.appendChild(placeholder);
    this.copyBtn.disabled = true;
  }

  // ==================== 概览（没选中时的右侧，F61） ====================

  /** 右侧没选中：有案例且没有筛选条件时显示概览；否则是一句占位文字 */
  private renderDetailEmpty(): void {
    if (this.pack && this.listState === "ready" && this.cases.length > 0 && !this.hasFilter()) {
      this.renderOverview();
      return;
    }
    this.renderDetailPlaceholder();
  }

  /** 把概览画进详情区（数据只用已读到的案例列表，不另外请求） */
  private renderOverview(): void {
    this.detail = null;
    this.detailScrollEl.replaceChildren(this.buildOverview());
    this.copyBtn.disabled = true;
    this.detailScrollEl.scrollTop = 0;
  }

  private buildOverview(): HTMLElement {
    const root = div("cl-overview");

    // 标题与总数（取到上限时如实标 +）
    const head = div("cl-ov-head");
    const title = div("cl-ov-title");
    title.textContent = "案例库";
    const meta = div("cl-ov-meta");
    const total = this.cases.length;
    meta.textContent = `共 ${total >= CASE_LIMIT ? `${CASE_LIMIT}+` : total} 个已审核案例`;
    head.append(title, meta);
    root.appendChild(head);

    // 按故障代码：最多 8 个，按案例数倒序
    const codes = countValues(this.cases.map((item) => item.fault_code)).slice(0, 8);
    if (codes.length > 0) {
      root.appendChild(
        this.buildCapsuleSection("按故障代码", codes, "cl-ov-cap-code", (code) => this.filterByCode(code))
      );
    }

    // 按负载类型：为空的不显示
    const loads = countValues(this.cases.map((item) => item.load_type));
    if (loads.length > 0) {
      root.appendChild(
        this.buildCapsuleSection("按负载类型", loads, "cl-ov-cap-load", (type) => this.filterByLoadType(type))
      );
    }

    // 最近审核：按审核日期倒序 3 条，点击选中
    const recent = this.cases
      .filter((item) => reviewDate(item.reviewed_at) !== "")
      .sort((a, b) => reviewDate(b.reviewed_at).localeCompare(reviewDate(a.reviewed_at)))
      .slice(0, 3);
    if (recent.length > 0) {
      const section = div("cl-ov-section");
      const label = div("cl-ov-label");
      label.textContent = "最近审核";
      const list = div("cl-ov-recent");
      for (const item of recent) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "cl-ov-recent-row";
        const rowTitle = span("cl-ov-recent-title");
        rowTitle.textContent = item.title;
        rowTitle.title = item.title;
        const rowDate = span("cl-ov-recent-date");
        rowDate.textContent = reviewDate(item.reviewed_at);
        row.append(rowTitle, rowDate);
        row.addEventListener("click", () => void this.select(item.case_id));
        list.appendChild(row);
      }
      section.append(label, list);
      root.appendChild(section);
    }

    return root;
  }

  /** 一段胶囊：标题 + 若干"值 · 件数"按钮 */
  private buildCapsuleSection(
    label: string,
    entries: Array<[string, number]>,
    capClass: string,
    onPick: (value: string) => void
  ): HTMLElement {
    const section = div("cl-ov-section");
    const labelEl = div("cl-ov-label");
    labelEl.textContent = label;
    const caps = div("cl-ov-caps");
    for (const [value, count] of entries) {
      const cap = document.createElement("button");
      cap.type = "button";
      cap.className = `cl-ov-cap ${capClass}`;
      cap.textContent = `${value} · ${count}`;
      cap.title = `${value}：${count} 个案例`;
      cap.addEventListener("click", () => onPick(value));
      caps.appendChild(cap);
    }
    section.append(labelEl, caps);
    return section;
  }

  /** 概览里点故障代码：搜索框设为该代码并刷新列表 */
  private filterByCode(code: string): void {
    if (this.searchTimer !== null) {
      window.clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    this.query = code;
    this.searchInput.value = code;
    void this.reloadList();
  }

  /** 概览里点负载类型：按负载类型筛选 */
  private filterByLoadType(type: string): void {
    this.loadType = type;
    this.loadSelect.setValue(type);
    void this.reloadList();
  }

  // ==================== 复制 ====================

  /** 整理成纯文本复制（用原始字段，不复制排版后的 DOM） */
  private buildCopyText(item: PackCase): string {
    const lines: string[] = [item.title];

    const tags = caseTags(item);
    if (tags.length > 0) lines.push(tags.join(" · "));

    for (const section of DETAIL_SECTIONS) {
      const text = section.pick(item);
      if (!text || !text.trim()) continue;
      lines.push("", `${section.label}：`, text.trim());
    }

    const footer: string[] = [];
    const date = reviewDate(item.reviewed_at);
    if (date) footer.push(`审核于 ${date}`);
    if (item.pack_source) footer.push(`资源包 ${item.pack_source.title} · ${sourceLabel(item.pack_source)}`);
    else if (this.pack && this.pack.pack_id !== "multi-pack") footer.push(`资源包 ${this.pack.title} v${this.pack.pack_version}`);
    if (footer.length > 0) lines.push("", footer.join(" · "));

    return lines.join("\n");
  }

  private async copyCase(): Promise<void> {
    const item = this.detail;
    if (!item) return;
    try {
      await navigator.clipboard.writeText(this.buildCopyText(item));
      showToast("案例已复制到剪贴板", "success");
    } catch (err) {
      console.warn("案例库：复制失败", err);
      showToast("复制失败，请重试", "error");
    }
  }

  // ==================== 空状态 ====================

  /** 空状态：一句说明 + 可有可无的下一步按钮（跨满两列，样式来自 emptyState.ts） */
  private buildEmptyBlock(
    title: string,
    hint: string
  ): HTMLElement {
    return createEmptyState({
      icon: "inbox",
      title,
      description: hint,
    });
  }

  /** 一行灰色提示（读取中 / 读取失败 / 筛选后为空） */
  private buildTip(text: string): HTMLElement {
    const tip = div("cl-grid-tip");
    tip.textContent = text;
    return tip;
  }
}

/**
 * 创建案例库页面
 */
export function createCaseLibraryPage(): CaseLibraryHandle {
  return new CaseLibraryController();
}
