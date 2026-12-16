// 历史记录的只读渲染。保留原始引用和核对状态。

import "./styles/ai-answer.css";
import { Check, Loader2, Sparkles, ChevronDown, ChevronRight, ThumbsUp, ThumbsDown, X } from './lucide';
import { icon } from "./icons";
import { formatPageLabel } from "./pageLabel";
import { showToast } from "./ui";
import { createActionMenu } from "./actionMenu";
import { extractChecklistSteps, renderChecklist } from "./checklist";
import type { AiResult, AiSource, AiToolTrace, Rating, Record as LocalRecord } from "./types";

export interface AiCardActions {
  /** 点角标：在右侧"原文"打开这一段 */
  onCite: (source: AiSource, label: string, sourcePack: Pick<AiResult, "pack_id" | "pack_version">) => void;
  /** "只看原文"：把引用段落列在右侧 */
  onShowSources: (sources: AiSource[], labels: Map<number, number>, sourcePack: Pick<AiResult, "pack_id" | "pack_version">) => void;
  onRate: (recordId: number, rating: Rating | null) => void;
  onStartReport: (recordId: number) => void;
  onStartCase: (recordId: number) => void;
  /** 在右侧"客户答复"生成草稿（F66） */
  onStartReply: (recordId: number) => void;
  onFollowUpAi?: (prompt: string) => Promise<void>;
  onInsertComposer?: (prompt: string) => void;
}

const CITE_RE = /\[#(\d+)\]/g;
const BOLD_RE = /\*\*(.+?)\*\*/g;

/** 回答里一行的版式：列表项 / 引用 / 表格行 / 普通段落（只影响显示，原文不动） */
type LineKind = "li" | "quote" | "row" | "p";

interface AnswerLine {
  kind: LineKind;
  text: string;
  seg: AiResult["segments"][number];
  last: boolean;
}

function classifyLine(raw: string, segKind: string): { kind: LineKind; text: string } {
  if (segKind === "heading") return { kind: "p", text: raw };
  const line = raw.trim();
  const li = /^[-*•]\s+(.*)$/.exec(line);
  if (li) return { kind: "li", text: li[1] };
  const quote = /^>\s?(.*)$/.exec(line);
  if (quote) return { kind: "quote", text: quote[1] };
  if (line.length > 1 && line.startsWith("|") && line.endsWith("|")) return { kind: "row", text: line };
  return { kind: "p", text: raw };
}

function splitCells(row: string): string[] {
  return row.slice(1, -1).split("|").map((c) => c.trim());
}

function isSeparatorRow(row: string): boolean {
  return splitCells(row).every((c) => /^:?-{2,}:?$/.test(c) || c === "");
}

function segClass(kind: string): string {
  return kind === "heading" ? "ai-seg-heading" : kind === "question" ? "ai-seg-question" : kind === "safety" ? "ai-seg-safety" : "ai-seg-claim";
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function btn(cls: string, text: string, handler: () => void): HTMLButtonElement {
  const b = el("button", cls, text);
  b.type = "button";
  b.addEventListener("click", handler);
  return b;
}

/** 去掉模型常带的 Markdown 记号（只影响显示；原文本不变） */
function plain(text: string): string {
  return text.replace(/\*\*/g, "").replace(/^[ \t]*#{1,6}[ \t]+/gm, "");
}

/** 按首次出现给引用编号 */
export function citationNumbers(result: AiResult): Map<number, number> {
  const map = new Map<number, number>();
  const add = (id: number) => {
    if (!map.has(id)) map.set(id, map.size + 1);
  };
  for (const seg of result.segments) {
    for (const m of seg.text.matchAll(CITE_RE)) add(Number(m[1]));
    for (const id of seg.chunk_ids) add(id);
  }
  for (const s of result.cited_sources) add(s.chunk_id);
  return map;
}

/** 把含 [#id] 的文字拆成文本节点 + 角标按钮；rich 时 **加粗** 显示成粗体（否则只去掉记号） */
function appendCitedText(
  parent: HTMLElement,
  text: string,
  numbers: Map<number, number>,
  onCite: ((id: number, n: number, node: HTMLElement) => void) | null,
  rich = false
): void {
  if (rich && text.includes("**")) {
    let at = 0;
    for (const m of text.matchAll(BOLD_RE)) {
      const idx = m.index ?? 0;
      if (idx > at) appendCitedText(parent, text.slice(at, idx), numbers, onCite, false);
      const strong = document.createElement("strong");
      appendCitedText(strong, m[1], numbers, onCite, false);
      parent.appendChild(strong);
      at = idx + m[0].length;
    }
    if (at < text.length) appendCitedText(parent, text.slice(at), numbers, onCite, false);
    return;
  }
  let last = 0;
  for (const m of text.matchAll(CITE_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) parent.append(plain(text.slice(last, idx)));
    const id = Number(m[1]);
    let n = numbers.get(id);
    if (n === undefined) {
      n = numbers.size + 1;
      numbers.set(id, n);
    }
    const sup = el("button", "ai-cite", String(n));
    sup.type = "button";
    sup.dataset.chunkId = String(id);
    sup.title = "在右侧查看引用的原文";
    if (onCite) {
      const num = n;
      sup.addEventListener("click", () => onCite(id, num, sup));
    } else {
      sup.disabled = true;
    }
    parent.appendChild(sup);
    last = idx + m[0].length;
  }
  if (last < text.length) parent.append(plain(text.slice(last)));
}

/** 解析记录里的 AiResult；结构不对返回 null */
export function parseAiResult(json: string): AiResult | null {
  try {
    const raw = JSON.parse(json) as AiResult | null;
    if (raw && typeof raw === "object" && Array.isArray(raw.segments) && Array.isArray(raw.cited_sources) && Array.isArray(raw.tool_trace)) return raw;
  } catch {
    /* 由调用方提示 */
  }
  return null;
}

/** 报告"排查依据"用的出处行（文档 · 章节 · 页码） */
export function aiBasisLines(result: AiResult): string[] {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const s of result.cited_sources) {
    const line = [s.document_title, s.section, formatPageLabel(s.page_start, s.page_end, s.print_page_start, s.print_page_end)]
      .filter((p) => p && String(p).trim())
      .join(" · ");
    if (line && !seen.has(line)) {
      seen.add(line);
      lines.push(line);
    }
  }
  return lines;
}

/** 复制用的纯文本：角标换成 [n] */
function copyText(result: AiResult, numbers: Map<number, number>): string {
  const body = result.segments
    .map((s) => plain(s.text).replace(CITE_RE, (_m, id: string) => `[${numbers.get(Number(id)) ?? "?"}]`))
    .join("\n");
  const sources = result.cited_sources
    .map((s) => `[${numbers.get(s.chunk_id) ?? "?"}] ${[s.document_title, s.section, formatPageLabel(s.page_start, s.page_end, s.print_page_start, s.print_page_end)].filter(Boolean).join(" · ")}`)
    .join("\n");
  return [body, sources ? `\n出处：\n${sources}` : "", `\n${result.safety_notice}`].join("\n").trim();
}

function secs(ms: number): string {
  return `${(ms / 1000).toFixed(1)} 秒`;
}

// ---------- 用户问题气泡、助手抬头 ----------

function userRow(question: string): HTMLElement {
  const row = el("div", "turn-user-row");
  const bubble = el("div", "turn-user-bubble");
  bubble.append(el("h2", "record-question-title", "问题记录"), el("div", "turn-user-text", question));
  row.appendChild(bubble);
  return row;
}

// ---------- 查阅过程 ----------

interface TraceItem {
  name: string;
  li: HTMLElement;
  mark: HTMLElement;
  summary: HTMLElement;
  done: boolean;
}

class TraceCard {
  readonly element = el("div", "ai-trace");
  private head = el("button", "ai-trace-head");
  private caret = el("span", "ai-trace-caret");
  private meta = el("span", "ai-trace-meta");
  private list = el("ol", "ai-trace-list");
  private items: TraceItem[] = [];
  private open = false;

  constructor() {
    this.head.type = "button";
    const title = el("span", "ai-trace-title", "查阅过程");
    this.head.append(this.caret, title, this.meta);
    this.head.addEventListener("click", () => this.setOpen(!this.open));
    this.element.append(this.head, this.list);
    this.setOpen(false);
  }

  setOpen(open: boolean): void {
    this.open = open;
    this.list.hidden = !open;
    this.caret.replaceChildren(icon(open ? ChevronDown : ChevronRight, 14));
    this.head.setAttribute("aria-expanded", open ? "true" : "false");
  }

  setMeta(text: string): void {
    this.meta.textContent = text;
  }

  start(name: string, label: string): void {
    const li = el("li", "ai-trace-item is-running");
    const mark = el("span", "ai-trace-mark");
    mark.appendChild(icon(Loader2, 13));
    const text = el("span", "ai-trace-label", label);
    const summary = el("span", "ai-trace-summary");
    li.append(mark, text, summary);
    this.list.appendChild(li);
    this.items.push({ name, li, mark, summary, done: false });
    this.setMeta(`已查阅 ${this.items.length} 次`);
  }

  end(name: string, summaryText: string): void {
    const item = this.items.find((i) => !i.done && i.name === name) ?? this.items.find((i) => !i.done);
    if (!item) return;
    item.done = true;
    item.li.classList.remove("is-running");
    item.mark.replaceChildren(icon(Check, 13));
    item.summary.textContent = summaryText;
  }

  /** 停止 / 出错时，把还在转的标成未完成 */
  abort(): void {
    for (const i of this.items) {
      if (i.done) continue;
      i.done = true;
      i.li.classList.remove("is-running");
      i.li.classList.add("is-aborted");
      i.mark.replaceChildren(icon(X, 13));
    }
  }

  count(): number {
    return this.items.length;
  }

  static fromTrace(trace: AiToolTrace[], totalMs: number): TraceCard {
    const card = new TraceCard();
    for (const t of trace) {
      card.start(t.name, t.label);
      card.end(t.name, t.summary);
    }
    card.setMeta(`${trace.length} 次查阅 · 用时 ${secs(totalMs)}`);
    card.setOpen(false);
    return card;
  }
}

// ---------- 完成后的回答卡片 ----------

/** 同一本手册的同章节同页只显示一次，正文角标仍各自定位到原段落。 */
function renderSourceStrip(
  sources: AiSource[],
  numbers: Map<number, number>,
  open: (id: number, num: number, card: HTMLElement) => void,
): HTMLElement | null {
  if (!sources.length) return null;
  const section = el("section", "ai-source-strip");
  section.setAttribute("aria-label", "依据来源");
  const title = el("h3", "ai-source-title", "依据来源");
  const cards = el("div", "ai-source-cards");
  const seen = new Set<string>();
  const ordered = [...sources].sort((a, b) => (numbers.get(a.chunk_id) ?? 0) - (numbers.get(b.chunk_id) ?? 0));
  for (const source of ordered) {
    const page = formatPageLabel(source.page_start, source.page_end, source.print_page_start, source.print_page_end);
    const key = JSON.stringify([source.document_title, source.section ?? "", page]);
    if (seen.has(key)) continue;
    seen.add(key);
    const number = numbers.get(source.chunk_id) ?? 0;
    const link = btn("ai-source-card", "", () => open(source.chunk_id, number, link));
    link.dataset.chunkId = String(source.chunk_id);
    const meta = el("span", "ai-source-meta");
    meta.append(el("span", "ai-source-index", "[" + number + "]"), el("span", "ai-source-page", page ?? "页码未标注"));
    link.title = [source.document_title, source.section, page].filter(Boolean).join(" · ");
    link.append(meta, el("strong", "ai-source-doc", source.document_title));
    if (source.section) link.append(el("span", "ai-source-section", source.section));
    cards.append(link);
  }
  section.append(title, cards);
  return section;
}

function renderAnswer(
  result: AiResult,
  record: { id: number; rating: Rating | null } | null,
  actions: AiCardActions,
  trace?: HTMLElement,
): HTMLElement {
  const card = el("div", "ai-answer");
  const numbers = citationNumbers(result);
  const sourceById = new Map(result.cited_sources.map((s) => [s.chunk_id, s] as const));

  const tag = el("span", "ai-tag");
  tag.append(icon(Sparkles, 12), ` 历史归纳 · 依据 ${result.cited_sources.length} 段原文`);
  const heading = el("header", "record-answer-head");
  heading.append(el("h2", "record-answer-title", "排查建议"), tag);
  card.appendChild(heading);

  const onCite = (id: number, n: number, node: HTMLElement) => {
    card.querySelectorAll(":is(.ai-cite,.ai-source-card).is-active").forEach((x) => x.classList.remove("is-active"));
    card.querySelectorAll<HTMLElement>(`:is(.ai-cite,.ai-source-card)[data-chunk-id="${id}"]`).forEach((x) => x.classList.add("is-active"));
    node.classList.add("is-active");
    const source = sourceById.get(id);
    if (source) actions.onCite(source, `引用 [${n}]`, result);
    else showToast("这条引用的出处没有记录", "info");
  };

  const sourceStrip = renderSourceStrip(result.cited_sources, numbers, onCite);
  if (sourceStrip) card.append(sourceStrip);
  if (trace) card.append(trace);

  if (result.no_valid_sources) {
    card.appendChild(el("div", "ai-notice", result.no_sources_notice ?? "没有找到可以引用的原文，下面的内容不能当作依据"));
  }
  if (result.metrics?.exceeded_limit) {
    card.appendChild(el("div", "ai-notice ai-notice-soft", "已达到查阅上限，回答只基于已查到的资料"));
  }

  const confirmFlag = (line: AnswerLine): HTMLElement | null => {
    if (!line.last || !line.seg.needs_confirmation) return null;
    const flag = el("span", "ai-confirm", "待确认");
    flag.title = line.seg.reason ?? "引用的原文里找不到这里提到的参数号或故障代码，请核对手册";
    return flag;
  };
  const fill = (target: HTMLElement, line: AnswerLine, text = line.text) => {
    appendCitedText(target, text, numbers, onCite, line.seg.kind !== "heading");
    const flag = confirmFlag(line);
    if (flag) target.appendChild(flag);
  };

  // 逐行展开，再把连续的列表项 / 引用 / 表格行并成一个块
  const lines: AnswerLine[] = [];
  for (const seg of result.segments) {
    const parts = seg.text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    parts.forEach((raw, i) => {
      const c = classifyLine(raw, seg.kind);
      lines.push({ kind: c.kind, text: c.text, seg, last: i === parts.length - 1 });
    });
  }

  const body = el("div", "ai-body");
  for (let i = 0; i < lines.length; ) {
    const first = lines[i];
    let j = i;
    while (j < lines.length && lines[j].kind === first.kind) j++;
    const group = lines.slice(i, j);
    i = j;

    if (first.kind === "li") {
      const ul = el("ul", "ai-list");
      for (const line of group) {
        const li = el("li", `ai-li ${segClass(line.seg.kind)}`);
        fill(li, line);
        ul.appendChild(li);
      }
      body.appendChild(ul);
    } else if (first.kind === "quote") {
      const q = el("blockquote", "ai-quote");
      for (const line of group) {
        const p = el("div", `ai-quote-line ${segClass(line.seg.kind)}`);
        fill(p, line);
        q.appendChild(p);
      }
      body.appendChild(q);
    } else if (first.kind === "row") {
      const rows = group.map((l) => ({ line: l, cells: splitCells(l.text) }));
      const hasHead = rows.length > 1 && isSeparatorRow(rows[1].line.text);
      const wrap = el("div", "mt-table ai-table");
      const scroll = el("div", "mt-table-scroll");
      const table = el("table", "mt-table-grid");
      const parameterTable = /参数/.test(lines[i - group.length - 1]?.text ?? "")
        || group.some(row => /参数|功能码|出厂|\bp\d{2}\.\d{2}\b/i.test(row.text));
      wrap.classList.toggle("ai-parameter-table", parameterTable);
      rows.forEach((row, idx) => {
        if (hasHead && idx === 1) return;
        const tr = document.createElement("tr");
        const head = hasHead && idx === 0;
        row.cells.forEach((cell, ci) => {
          const td = document.createElement(head ? "th" : "td");
          appendCitedText(td, cell, numbers, onCite, true);
          if (ci === row.cells.length - 1) {
            const flag = confirmFlag(row.line);
            if (flag) td.appendChild(flag);
          }
          tr.appendChild(td);
        });
        table.appendChild(tr);
      });
      scroll.appendChild(table);
      wrap.appendChild(scroll);
      if (parameterTable) wrap.append(el("p", "ai-param-note", "仅对照手册核对，软件不下发参数。"));
      body.appendChild(wrap);
    } else {
      for (const line of group) {
        const p = el("div", `ai-seg ${segClass(line.seg.kind)}`);
        fill(p, line);
        body.appendChild(p);
      }
    }
  }
  card.appendChild(body);

  card.appendChild(el("div", "ai-safety", result.safety_notice || "涉及参数修改、带电操作的步骤，必须由工程师现场确认后执行。"));
  const steps = record ? extractChecklistSteps(result) : [];
  if (record && steps.length > 0) {
    card.append(renderChecklist(record.id, steps, { followUp: actions.onFollowUpAi, insert: actions.onInsertComposer }));
  }

  if (record) {
    const bar = el("div", "ai-actions");
    const up = btn(`ai-btn${record.rating === "up" ? " is-on" : ""}`, "", () => actions.onRate(record.id, record.rating === "up" ? null : "up"));
    up.append(icon(ThumbsUp, 13), " 有用");
    const down = btn(`ai-btn${record.rating === "down" ? " is-on" : ""}`, "", () => actions.onRate(record.id, record.rating === "down" ? null : "down"));
    down.append(icon(ThumbsDown, 13), " 没用");
    const copyBtn = btn("ai-btn", "复制", () => {
      void navigator.clipboard.writeText(copyText(result, numbers)).then(
        () => showToast("已复制回答和出处", "success"),
        () => showToast("复制失败，请重试", "error")
      );
    });
    const sourcesBtn = btn("ai-btn", "查看出处", () => actions.onShowSources(result.cited_sources, numbers, result));
    if (result.cited_sources.length === 0) sourcesBtn.disabled = true;

    const outputs = createActionMenu("整理结果", [
      { label: "客户答复", run: () => actions.onStartReply(record.id) },
      { label: "故障排查报告", run: () => actions.onStartReport(record.id) },
      { label: "编写案例", run: () => actions.onStartCase(record.id) },
    ]);
    outputs.classList.add("record-output-menu");
    bar.append(up, down, copyBtn, sourcesBtn, outputs);
    card.appendChild(bar);
  }

  card.appendChild(el("div", "ai-foot", `历史记录 · 资源包 ${result.pack_id} ${result.pack_version}，点角标在右侧查看`));
  return card;
}

/** 历史会话里的 AI 记录（mode = 'ai'） */
export function renderAiRecord(rec: LocalRecord, result: AiResult, actions: AiCardActions): HTMLElement {
  const root = el("div", "turn-item ai-turn");
  root.appendChild(userRow(result.question || rec.symptom));
  const trace = result.tool_trace.length
    ? TraceCard.fromTrace(result.tool_trace, result.metrics?.total_ms ?? 0).element
    : undefined;
  root.appendChild(renderAnswer(result, { id: rec.id, rating: rec.rating }, actions, trace));
  root.dataset.recordId = String(rec.id);
  return root;
}
