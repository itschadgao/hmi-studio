// 原文排版组件（F21 建立，F49 按 D24 重做）
//
// 资源包里的手册原文来自 PDF 提取。本组件只整理“显示”：
// 章节号标题分层、列表、选项、提示框、自动强调、参数号 / 故障代码标签、数值等宽，
// 以及 v3 的 param / table / figure 三种段落。
//
// 红线（F49）：只改显示，不改字。渲染出来的文字去掉装饰（列表圆点、标签外框、
// 提示框标题前的警示记号）后，必须和资源包原文逐字一致；私用区列表符号不显示。
// 资源包文字一律走 textContent / 文本节点，不拼 innerHTML。

import "./styles/reader.css";
import { normalizeText } from "./highlight";
import { formatPageLabel } from "./pageLabel";
import type { ParamHit } from "./types";

/** 自动强调词表（D24 第 2 条；以后增减只改这里） */
export const EMPHASIS_WORDS = [
  "必须",
  "不能",
  "严禁",
  "禁止",
  "不得",
  "务必",
  "切勿",
  "注意",
];

/** renderManualText / renderManualChunk 的可选项 */
export interface ManualTextOptions {
  /** 段落所属章节；只有匹配该章节及其下级的编号才显示为标题。 */
  section?: string | null;
  /** 需要高亮的关键词（不区分大小写）；用 <mark> 包住，元素用 createElement 生成 */
  highlight?: string[];
  /** true 时字号小一档、段距更紧，用于侧栏 */
  compact?: boolean;
  /** 资源包故障代码表里的代码；给了才把正文里的故障代码显示成标签 */
  faultCodes?: ReadonlySet<string>;
  /** 点击参数号标签；不传则标签不可点。返回 false 表示资源包里没有这个参数 */
  onOpenParam?: (code: string) => boolean | Promise<boolean>;
  /** 点击故障代码标签；不传则标签不可点。返回 false 表示没找到详情 */
  onOpenFaultCode?: (code: string) => boolean | Promise<boolean>;
}

/** 一段原文的显示输入（text / param / figure / table / note） */
export interface ManualChunkInput {
  kind: string;
  text: string;
  param?: ParamHit | null;
  page_start?: number | null;
  page_end?: number | null;
  print_page_start?: number | null;
  print_page_end?: number | null;
}

/** 句末标点：以这些字符结尾的行视为一句话结束 */
const SENTENCE_END = new Set(["。", "；", "！", "？", "：", ".", ";", "!", "?"]);
/** 标题判定里额外的句内标点：标题里出现这些字符说明是“标题 + 正文”粘在一行 */
const SENTENCE_INNER = /[。；！？]/;
/** 常规列表符号（不含私用区，私用区统一按 U+E000–U+F8FF 判断） */
const BULLET_CHARS = new Set(["•", "·", "●", "■", "◆", "○", "◇", "▪", "▫"]);
/** 数字编号：1、 / （1） / ① */
const NUMBER_MARKER_RE = /^(\d{1,2}、|（\d{1,2}）|\(\d{1,2}\))/;
const CIRCLE_MARKER_RE = /^([\u2460-\u2473])/;
/** 选项行：0： / 1: */
const OPTION_RE = /^(\d{1,2})\s*([：:])\s*(.*)$/;
/** 提示框标签行：注意： / 注： / 提示： / 警告： / 危险： */
const CALLOUT_RE = /^(注意|注|提示|警告|危险)\s*[：:]\s*(.*)$/;
/** 参数号：P04.03（区间 P04.03~P04.08 里的两个号都会被识别） */
const PARAM_RE = /P\d{2}\.\d{2}/g;
/** 数值 + 单位（长的单位写在前面，避免 Hz 抢先匹配 kHz） */
const VALUE_RE =
  /(?<![A-Za-z0-9.])(\d+(?:\.\d+)?)(%|kHz|Hz|kV|V|mA|A|kW|W|ms|min|MΩ|Ω|rpm|℃|°C|s)(?![A-Za-z0-9])/g;
/** 标题行：章节号 + 空白（或直接接中文） */
const HEADING_RE = /^(\d+(?:\.\d+){0,4})(?:[ \t]+|(?=[\u4e00-\u9fff（(“"【]))(.+)$/;

const ASCII_ALNUM = /[A-Za-z0-9]/;
const PUA_RE = /[\uE000-\uF8FF]/;

/** 行是否以句末标点结尾 */
function endsWithPunct(s: string): boolean {
  return s.length > 0 && SENTENCE_END.has(s[s.length - 1]);
}

/** 去掉全部空白后的字符数（判断“很短”和标题长度用） */
function compactLen(s: string): number {
  return s.replace(/\s+/g, "").length;
}

/**
 * 像表格里的行：数字多、汉字少（如"单相220V 0.2kW-2.2kW 5分钟"）。
 * 这类行不参与软换行合并，否则 v2 资源包里的表格会被连成一大段。
 */
function looksLikeTableRow(s: string): boolean {
  const cjk = (s.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const digits = (s.match(/\d+/g) ?? []).length;
  return digits >= 2 && cjk <= 6;
}

/**
 * 两段文字拼接：中文之间不加空格，英文/数字之间加一个空格。
 * 中文与英文/数字的交界不加空格，保持和原文一致（如"V/F曲线"、"P04.27设定"）。
 */
function joinText(a: string, b: string): string {
  if (ASCII_ALNUM.test(a[a.length - 1]) && ASCII_ALNUM.test(b[0])) {
    return a + " " + b;
  }
  return a + b;
}

/** 私用区列表符号换成空格（行首的另外处理成列表圆点） */
function dropPrivateUse(text: string): string {
  return PUA_RE.test(text) ? text.replace(/[\uE000-\uF8FF]/g, " ").replace(/ {2,}/g, " ").trim() : text;
}

// ============================================================================
// 行分类
// ============================================================================

interface ListItem {
  /** bullet 圆点；number 数字 / 圆圈编号；option 选项行 */
  kind: "bullet" | "number" | "option";
  /** 编号原样（"1、" "（1）" "①"），圆点项为空 */
  marker: string;
  /** 选项行数字（"0"），其他为空 */
  optionNum: string;
  /** 选项行冒号（"：" 或 ":"） */
  optionColon: string;
  /** 去掉行首符号后的正文 */
  text: string;
}

/** 判断是否列表行（含选项行） */
function listItemOf(raw: string): ListItem | null {
  const line = raw.trim();
  if (!line) return null;
  // 私用区符号：Symbol 字体的项目符号，显示成列表圆点
  if (PUA_RE.test(line[0])) {
    return { kind: "bullet", marker: "", optionNum: "", optionColon: "", text: dropPrivateUse(line.slice(1)).trim() };
  }
  if (BULLET_CHARS.has(line[0])) {
    return { kind: "bullet", marker: "", optionNum: "", optionColon: "", text: line.slice(1).trim() };
  }
  if (line[0] === "-" && line.length > 1 && /\s/.test(line[1])) {
    return { kind: "bullet", marker: "", optionNum: "", optionColon: "", text: line.slice(1).trim() };
  }
  const num = NUMBER_MARKER_RE.exec(line);
  if (num) {
    return { kind: "number", marker: num[1], optionNum: "", optionColon: "", text: line.slice(num[1].length).trim() };
  }
  const circle = CIRCLE_MARKER_RE.exec(line);
  if (circle) {
    return { kind: "number", marker: circle[1], optionNum: "", optionColon: "", text: line.slice(circle[1].length).trim() };
  }
  const opt = OPTION_RE.exec(line);
  if (opt && opt[3]) {
    return { kind: "option", marker: "", optionNum: opt[1], optionColon: opt[2], text: opt[3].trim() };
  }
  return null;
}

function isListLine(raw: string): boolean {
  return listItemOf(raw) !== null;
}

/** 判断是否标题行：章节号 + 不超过 30 字、不含句内标点、不以句末标点结尾 */
function matchHeading(line: string): { type: "h"; num: string; title: string; level: number } | null {
  if (PUA_RE.test(line)) {
    // 标题和正文粘在同一行（中间夹着列表符号）：按普通段落显示，不猜着拆
    return null;
  }
  const m = HEADING_RE.exec(line);
  if (!m) return null;
  const num = m[1];
  const title = m[2].trim();
  if (!title || compactLen(title) > 30) return null;
  if (SENTENCE_INNER.test(title) || endsWithPunct(title)) return null;
  const dots = (num.match(/\./g) ?? []).length;
  return { type: "h", num, title, level: Math.min(dots, 2) };
}

type CalloutTone = "note" | "warn" | "danger";

function calloutToneOf(label: string): CalloutTone {
  if (label === "危险") return "danger";
  if (label === "警告") return "warn";
  return "note";
}

// ============================================================================
// 块组装
// ============================================================================

type Block =
  | { type: "p"; text: string; short: boolean }
  | { type: "h"; num: string; title: string; level: number }
  | { type: "list"; items: ListItem[] }
  | { type: "options"; items: ListItem[] }
  | { type: "callout"; tone: CalloutTone; label: string | null; body: Block[] };

/** 提示框里的内容：只可能是段落 / 列表 / 选项，不再嵌套提示框 */
function buildBodyBlocks(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    if (!line) {
      i++;
      continue;
    }
    const item = listItemOf(line);
    if (item) {
      const items = [item];
      let j = i + 1;
      while (j < lines.length) {
        const next = listItemOf(lines[j]);
        if (!next || next.kind !== item.kind) break;
        items.push(next);
        j++;
      }
      blocks.push(item.kind === "option" ? { type: "options", items } : { type: "list", items });
      i = j;
      continue;
    }
    blocks.push({ type: "p", text: line, short: compactLen(line) <= 14 });
    i++;
  }
  return blocks;
}

/**
 * 把一段原文切成块。顺序：提示框 → 严禁句 → 标题 → 列表 / 选项 → 普通段落。
 * 只在普通段落之间做软换行合并（空行会打断合并），保证 v2 资源包里被 PDF
 * 换行打断的句子仍能接回去。
 */
function buildBlocks(text: string, section?: string | null): Block[] {
  const lines = text.split(/\r\n|\r|\n/).map((l) => l.trim());
  const blocks: Block[] = [];
  let i = 0;
  let prevBlank = false;

  const pushParagraph = (line: string): void => {
    const short = compactLen(line) <= 14 && !endsWithPunct(line);
    const row = looksLikeTableRow(line);
    const prev = blocks[blocks.length - 1];
    if (
      !prevBlank &&
      prev &&
      prev.type === "p" &&
      !prev.short &&
      !short &&
      !row &&
      !looksLikeTableRow(prev.text) &&
      !endsWithPunct(prev.text)
    ) {
      prev.text = joinText(prev.text, line);
      return;
    }
    blocks.push({ type: "p", text: line, short });
  };

  while (i < lines.length) {
    const line = lines[i];
    if (!line) {
      prevBlank = true;
      i++;
      continue;
    }

    // 1. 提示框：标签行 + 紧跟的列表项
    const call = CALLOUT_RE.exec(line);
    if (call) {
      const label = call[1];
      const rest = call[2].trim();
      const bodyLines: string[] = [];
      if (rest) bodyLines.push(rest);
      let j = i + 1;
      while (j < lines.length && isListLine(lines[j])) {
        bodyLines.push(lines[j]);
        j++;
      }
      blocks.push({
        type: "callout",
        tone: calloutToneOf(label),
        label,
        body: buildBodyBlocks(bodyLines),
      });
      prevBlank = false;
      i = j;
      continue;
    }

    // 2. 以"严禁"开头的整句：红色框，整句原样显示
    if (line.startsWith("严禁")) {
      blocks.push({
        type: "callout",
        tone: "danger",
        label: null,
        body: [{ type: "p", text: line, short: false }],
      });
      prevBlank = false;
      i++;
      continue;
    }

    // 3. 标题
    const heading = matchHeading(line);
    const sectionNumbers = section?.match(/\d+(?:\.\d+)*/g) ?? [];
    if (heading && sectionNumbers.some(num => heading.num === num || heading.num.startsWith(`${num}.`))) {
      blocks.push(heading);
      prevBlank = false;
      i++;
      continue;
    }

    // 4. 列表 / 选项（同类连续行合成一个列表）
    const item = listItemOf(line);
    if (item) {
      // 列表项里以"严禁"开头的整句也按红色框显示（"严禁"是句子的开头，圆点只是装饰）
      if (item.kind === "bullet" && item.text.startsWith("严禁")) {
        blocks.push({
          type: "callout",
          tone: "danger",
          label: null,
          body: [{ type: "p", text: item.text, short: false }],
        });
        prevBlank = false;
        i++;
        continue;
      }
      const items = [item];
      let j = i + 1;
      while (j < lines.length) {
        const next = listItemOf(lines[j]);
        if (!next || next.kind !== item.kind) break;
        items.push(next);
        j++;
      }
      blocks.push(item.kind === "option" ? { type: "options", items } : { type: "list", items });
      prevBlank = false;
      i = j;
      continue;
    }

    // 5. 普通段落
    pushParagraph(line);
    prevBlank = false;
    i++;
  }
  return blocks;
}

// ============================================================================
// 行内标记：参数号 / 故障代码 / 数值 / 自动强调
// ============================================================================

type InlineKind = "param" | "code" | "value" | "em";

interface InlineToken {
  start: number;
  end: number;
  kind: InlineKind;
  text: string;
}

const codeRegexCache = new WeakMap<ReadonlySet<string>, RegExp | null>();

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 用资源包的故障代码表拼一个词表正则；同一个 Set 只拼一次 */
function codeRegExp(codes?: ReadonlySet<string>): RegExp | null {
  if (!codes || codes.size === 0) return null;
  const cached = codeRegexCache.get(codes);
  if (cached !== undefined) return cached;
  const parts = Array.from(codes)
    .filter((c) => c.trim().length > 0)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp);
  const re = parts.length
    ? new RegExp(`(?<![A-Za-z0-9])(${parts.join("|")})(?![A-Za-z0-9])`, "g")
    : null;
  codeRegexCache.set(codes, re);
  return re;
}

/** 收集一行里的所有行内标记，按优先级去掉重叠 */
function findInlineTokens(text: string, opts: ManualTextOptions): InlineToken[] {
  const found: Array<InlineToken & { prio: number }> = [];
  const push = (start: number, end: number, kind: InlineKind, value: string, prio: number): void => {
    found.push({ start, end, kind, text: value, prio });
  };

  for (const m of text.matchAll(PARAM_RE)) {
    const start = m.index ?? 0;
    push(start, start + m[0].length, "param", m[0], 0);
  }

  const codeRe = codeRegExp(opts.faultCodes);
  if (codeRe) {
    codeRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = codeRe.exec(text)) !== null) {
      push(m.index, m.index + m[0].length, "code", m[0], 1);
      if (m.index === codeRe.lastIndex) codeRe.lastIndex++;
    }
  }

  for (const m of text.matchAll(VALUE_RE)) {
    const start = m.index ?? 0;
    push(start, start + m[0].length, "value", m[0], 2);
  }

  for (const word of EMPHASIS_WORDS) {
    let pos = text.indexOf(word);
    while (pos !== -1) {
      // "注意事项"是名词，不在词表本意里，跳过
      if (!(word === "注意" && text.startsWith("事项", pos + word.length))) {
        push(pos, pos + word.length, "em", word, 3);
      }
      pos = text.indexOf(word, pos + 1);
    }
  }

  found.sort((a, b) => a.start - b.start || a.prio - b.prio || b.end - a.end);
  const tokens: InlineToken[] = [];
  let reach = 0;
  for (const t of found) {
    if (t.start < reach) continue;
    tokens.push({ start: t.start, end: t.end, kind: t.kind, text: t.text });
    reach = t.end;
  }
  return tokens;
}

interface MarkSegment {
  text: string;
  hit: boolean;
}

/** 在一段文字里找出所有关键词命中的区间，合并重叠后切成普通/高亮片段。
 * 用 highlight.ts 的归一化（长度保持不变），位置能 1:1 映射回原文 */
function markSegments(text: string, keywords: string[]): MarkSegment[] {
  if (!keywords.length || !text) {
    return [{ text, hit: false }];
  }
  const norm = normalizeText(text);
  const intervals: Array<[number, number]> = [];
  for (const keyword of keywords) {
    const nk = normalizeText(keyword);
    if (!nk) continue;
    let pos = norm.indexOf(nk);
    while (pos !== -1) {
      intervals.push([pos, pos + nk.length]);
      pos = norm.indexOf(nk, pos + 1);
    }
  }
  if (!intervals.length) {
    return [{ text, hit: false }];
  }
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const [start, end] of intervals) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  const segments: MarkSegment[] = [];
  let curr = 0;
  for (const [start, end] of merged) {
    if (start > curr) segments.push({ text: text.slice(curr, start), hit: false });
    segments.push({ text: text.slice(start, end), hit: true });
    curr = end;
  }
  if (curr < text.length) segments.push({ text: text.slice(curr), hit: false });
  return segments;
}

function el(tag: string, className: string): HTMLElement {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

/** 纯文字（没有行内标记）写进元素，命中关键词的用 <mark class="mt-mark"> 包住 */
function appendPlain(parent: HTMLElement, text: string, keywords: string[]): void {
  for (const seg of markSegments(text, keywords)) {
    if (seg.hit) {
      const mark = document.createElement("mark");
      mark.className = "mt-mark";
      mark.textContent = seg.text;
      parent.appendChild(mark);
    } else {
      parent.appendChild(document.createTextNode(seg.text));
    }
  }
}

/** 标签样式的小元素：参数号 / 故障代码。有回调时用 button，可点 */
function createTag(kind: "param" | "code", code: string, opts: ManualTextOptions): HTMLElement {
  const handler = kind === "param" ? opts.onOpenParam : opts.onOpenFaultCode;
  const tag = document.createElement(handler ? "button" : "code");
  tag.className = kind === "param" ? "mt-tag mt-tag-param" : "mt-tag mt-tag-code";
  tag.textContent = code;
  if (!handler) return tag;

  const btn = tag as HTMLButtonElement;
  btn.type = "button";
  btn.title = kind === "param" ? `查看参数 ${code}` : `查看故障代码 ${code}`;
  btn.addEventListener("click", (event) => {
    event.stopPropagation();
    void (async () => {
      let ok = false;
      try {
        ok = await handler(code);
      } catch {
        ok = false;
      }
      if (!ok) {
        btn.classList.add("is-unknown");
        btn.disabled = true;
        btn.title = kind === "param" ? `资源包里没有参数 ${code}` : `没有找到故障代码 ${code}`;
      }
    })();
  });
  return tag;
}

/** 把一行文字写进元素：参数号、故障代码、数值、强调词按规则包成小元素 */
function appendInline(parent: HTMLElement, raw: string, opts: ManualTextOptions): void {
  // 私用区符号是 Symbol 字体的列表符号，一律不显示（和原文只差这一个装饰字符）
  const text = dropPrivateUse(raw);
  const keywords = normalizedKeywords(opts.highlight);
  const tokens = findInlineTokens(text, opts);
  let pos = 0;
  for (const token of tokens) {
    if (token.start > pos) appendPlain(parent, text.slice(pos, token.start), keywords);
    if (token.kind === "param" || token.kind === "code") {
      parent.appendChild(createTag(token.kind, token.text, opts));
    } else if (token.kind === "value") {
      const value = el("span", "mt-val");
      value.textContent = token.text;
      parent.appendChild(value);
    } else {
      const em = el("strong", "mt-em");
      em.textContent = token.text;
      parent.appendChild(em);
    }
    pos = token.end;
  }
  if (pos < text.length) appendPlain(parent, text.slice(pos), keywords);
}

function normalizedKeywords(list?: string[]): string[] {
  return (list ?? []).map((k) => k.trim()).filter((k) => k.length > 0);
}

// ============================================================================
// 块渲染
// ============================================================================

function renderList(items: ListItem[], opts: ManualTextOptions, className: string): HTMLElement {
  const ul = el("ul", className);
  for (const item of items) {
    if (item.kind === "bullet") {
      const li = el("li", "mt-li");
      const body = el("span", "mt-li-body");
      appendInline(body, item.text, opts);
      li.appendChild(body);
      ul.appendChild(li);
      continue;
    }
    if (item.kind === "number") {
      const li = el("li", "mt-li mt-li-num");
      const marker = el("span", "mt-num");
      marker.textContent = item.marker;
      const body = el("span", "mt-li-body");
      appendInline(body, item.text, opts);
      li.append(marker, body);
      ul.appendChild(li);
      continue;
    }
    const li = el("li", "mt-li mt-li-opt");
    const num = el("span", "mt-opt-num");
    num.textContent = item.optionNum;
    const body = el("span", "mt-li-body");
    body.appendChild(document.createTextNode(item.optionColon));
    appendInline(body, item.text, opts);
    li.append(num, body);
    ul.appendChild(li);
  }
  return ul;
}

function renderBlocks(blocks: Block[], root: HTMLElement, opts: ManualTextOptions): void {
  for (const block of blocks) {
    if (block.type === "p") {
      const p = el("p", "mt-p");
      appendInline(p, block.text, opts);
      root.appendChild(p);
      continue;
    }
    if (block.type === "h") {
      const h = el("p", `mt-h mt-h${block.level + 1}`);
      const num = el("span", "mt-h-num");
      num.textContent = block.num;
      const title = el("span", "mt-h-text");
      appendInline(title, block.title, opts);
      h.append(num, title);
      root.appendChild(h);
      continue;
    }
    if (block.type === "list") {
      root.appendChild(renderList(block.items, opts, "mt-list"));
      continue;
    }
    if (block.type === "options") {
      root.appendChild(renderList(block.items, opts, "mt-options"));
      continue;
    }
    const box = el("div", `mt-callout is-${block.tone}`);
    if (block.label) {
      const title = el("div", "mt-callout-title");
      title.textContent = block.label;
      box.appendChild(title);
    }
    const body = el("div", "mt-callout-body");
    renderBlocks(block.body, body, opts);
    box.appendChild(body);
    root.appendChild(box);
  }
}

/** 把一段手册原文排成可读的 DOM（只改显示，不改文字） */
export function renderManualText(text: string, opts?: ManualTextOptions): HTMLElement {
  const options = opts ?? {};
  const root = el("div", "mt-root");
  if (options.compact) root.classList.add("mt-compact");
  if (!text || !text.trim()) return root;
  renderBlocks(buildBlocks(text, options.section), root, options);
  return root;
}

// ============================================================================
// v3：参数、表格、图
// ============================================================================

/** 说明里 PackBuilder 加的那句旧提示（“此处有示意图，见…”），改成图占位块后不再显示 */
const FIGURE_HINT_RE = /^（此处有示意图，见[^）]*）$/;

function paramFigure(params: ParamHit[], opts: ManualTextOptions): HTMLElement {
  const first = params[0];
  return renderFigureBlock(
    "图（手册此处有示意图，原文无图名）",
    null,
    first.page,
    first.page,
    first.print_page,
    first.print_page,
    opts,
  );
}

function renderParamRow(param: ParamHit, opts: ManualTextOptions): DocumentFragment {
  const frag = document.createDocumentFragment();

  const main = document.createElement("tr");
  main.className = "mt-param-main";

  const codeCell = document.createElement("td");
  codeCell.className = "mt-param-code";
  codeCell.appendChild(createTag("param", param.code, opts));

  const nameCell = document.createElement("td");
  nameCell.className = "mt-param-name";
  if (param.name) appendInline(nameCell, param.name, opts);

  const defCell = document.createElement("td");
  defCell.className = "mt-param-default";
  if (param.default_value) {
    const v = el("span", "mt-val");
    v.textContent = param.default_value;
    defCell.appendChild(v);
  }

  const markCell = document.createElement("td");
  markCell.className = "mt-param-change";
  markCell.textContent = param.change_mark ?? "";

  main.append(codeCell, nameCell, defCell, markCell);
  frag.appendChild(main);

  const desc = document.createElement("tr");
  desc.className = "mt-param-desc";
  const cell = document.createElement("td");
  cell.colSpan = 4;

  const lines = param.description
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !FIGURE_HINT_RE.test(l));
  if (lines.length) renderBlocks(buildBlocks(lines.join("\n")), cell, opts);

  if (param.setting_range) {
    const range = el("div", "mt-param-range");
    appendInline(range, param.setting_range, opts);
    cell.appendChild(range);
  }
  if (param.has_figure) cell.appendChild(paramFigure([param], opts));

  if (!cell.childNodes.length) {
    const empty = el("div", "mt-param-range");
    empty.textContent = "—";
    cell.appendChild(empty);
  }
  desc.appendChild(cell);
  frag.appendChild(desc);
  return frag;
}

/**
 * 同一参数组连续的参数合成一张表：功能码 / 名称 / 缺省值 / 更改，
 * 说明在下一行（选项按规则 3），设定范围浅色，有示意图时放图占位块。
 */
export function renderParamTable(params: ParamHit[], opts?: ManualTextOptions): HTMLElement {
  const options = opts ?? {};
  const wrap = el("div", "mt-root mt-params");
  if (options.compact) wrap.classList.add("mt-compact");
  const table = document.createElement("table");
  table.className = "mt-param-table";

  const colgroup = document.createElement("colgroup");
  for (const cls of ["c-code", "c-name", "c-def", "c-change"]) {
    const col = document.createElement("col");
    col.className = cls;
    colgroup.appendChild(col);
  }
  table.appendChild(colgroup);

  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const label of ["功能码", "名称", "缺省值", "更改"]) {
    const th = document.createElement("th");
    th.textContent = label;
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  for (const param of params) tbody.appendChild(renderParamRow(param, options));
  table.appendChild(tbody);
  wrap.appendChild(table);
  return wrap;
}

interface ParsedTable {
  name: string | null;
  header: string[];
  rows: string[][];
}

function parseTable(text: string): ParsedTable {
  const lines = text
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  let name: string | null = null;
  if (lines.length && !lines[0].includes("|")) {
    const first = lines.shift() as string;
    if (!/^表（无表名）$/.test(first)) name = first;
  }
  const rows = lines.map((line) => line.split("|").map((cell) => cell.trim()));
  const header = rows.shift() ?? [];
  const cols = Math.max(header.length, ...rows.map((r) => r.length), 0);
  while (header.length < cols) header.push("");
  for (const row of rows) {
    while (row.length < cols) row.push("");
  }
  return { name, header, rows };
}

/** v3：普通表格。按管道符布局，第一行是表头，表名作标题，宽表横向滚动 */
export function renderTableBlock(
  text: string,
  opts?: ManualTextOptions
): HTMLElement {
  const options = opts ?? {};
  const wrap = el("div", "mt-root mt-table");
  if (options.compact) wrap.classList.add("mt-compact");
  const parsed = parseTable(text);
  if (parsed.name) {
    const caption = el("div", "mt-table-name");
    appendInline(caption, parsed.name, options);
    wrap.appendChild(caption);
  }
  const scroll = el("div", "mt-table-scroll");
  const table = document.createElement("table");
  table.className = "mt-table-grid";

  // 功能参数表占绝大多数：读者页固定前四列宽度，名称和说明不再被挤成两三个字一行；
  // 侧栏（compact）不固定宽度，让说明列自己换行，避免横向滚动把说明截掉
  if (parsed.header[0] === "功能码" && parsed.header.length >= 4) {
    table.classList.add("is-codes");
    if (parsed.header.length >= 5) table.classList.add("is-5col");
    if (!options.compact) {
      const widths = parsed.header.length >= 5
        ? ["13%", "21%", "12%", "18%"]
        : ["13%", "21%", "52%", "14%"];
      const colgroup = document.createElement("colgroup");
      for (const width of widths) {
        const col = document.createElement("col");
        col.style.width = width;
        colgroup.appendChild(col);
      }
      table.appendChild(colgroup);
    }
  }

  if (parsed.header.some((c) => c.length > 0)) {
    const thead = document.createElement("thead");
    const tr = document.createElement("tr");
    for (const cell of parsed.header) {
      const th = document.createElement("th");
      appendInline(th, cell, options);
      tr.appendChild(th);
    }
    thead.appendChild(tr);
    table.appendChild(thead);
  }

  const tbody = document.createElement("tbody");
  for (const row of parsed.rows) {
    const tr = document.createElement("tr");
    for (const cell of row) {
      const td = document.createElement("td");
      appendInline(td, cell.replace(/\r?\n/g, " "), options);
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  scroll.appendChild(table);
  wrap.appendChild(scroll);
  return wrap;
}

/** 图占位块：虚线框 + 图名 + 页码 */
function renderFigureBlock(
  name: string,
  body: string | null,
  pageStart: number | null | undefined,
  pageEnd: number | null | undefined,
  printStart: number | null | undefined,
  printEnd: number | null | undefined,
  opts: ManualTextOptions
): HTMLElement {
  const wrap = el("div", "mt-root mt-figure");
  if (opts.compact) wrap.classList.add("mt-compact");

  const head = el("div", "mt-figure-head");
  const nameEl = el("span", "mt-figure-name");
  appendInline(nameEl, name, opts);
  head.appendChild(nameEl);

  const label = formatPageLabel(pageStart, pageEnd, printStart, printEnd);
  if (label) {
    const page = el("span", "mt-figure-page");
    page.textContent = `手册${label}`;
    head.appendChild(page);
  }
  wrap.appendChild(head);

  if (body) {
    const details = document.createElement("details");
    details.className = "mt-figure-more";
    const summary = document.createElement("summary");
    summary.textContent = "图中文字";
    const content = el("div", "mt-figure-body");
    renderBlocks(buildBlocks(body), content, opts);
    details.append(summary, content);
    wrap.appendChild(details);
  }
  return wrap;
}

/** v3：一张图 = 图名 + 图中文字（折叠） */
export function renderFigure(text: string, opts?: ManualTextOptions, chunk?: ManualChunkInput): HTMLElement {
  const lines = text
    .split(/\r\n|\r|\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const name = lines.shift() ?? "图（无图名）";
  let body = lines.join("\n");
  const prefix = /^图中文字[：:]\s*/;
  if (prefix.test(body)) body = body.replace(prefix, "");
  return renderFigureBlock(
    name,
    body.trim() ? body.trim() : null,
    chunk?.page_start,
    chunk?.page_end,
    chunk?.print_page_start,
    chunk?.print_page_end,
    opts ?? {},
  );
}

/** v3 段落按 kind 分派；v1 / v2 只有 text / note，走 renderManualText */
export function renderManualChunk(
  chunk: ManualChunkInput,
  opts?: ManualTextOptions
): HTMLElement {
  if (chunk.kind === "param" && chunk.param) {
    return renderParamTable([chunk.param], opts);
  }
  if (chunk.kind === "figure") {
    return renderFigure(chunk.text, opts, chunk);
  }
  if (chunk.kind === "table") {
    return renderTableBlock(chunk.text, opts);
  }
  return renderManualText(chunk.text, opts);
}

// ============================================================================
// 其它
// ============================================================================

/** 列表摘要用：合并成一行，去掉私用区符号和圆点，超过 maxChars 截断并加"…" */
export function manualTextSnippet(text: string, maxChars: number): string {
  if (!text || maxChars <= 0) return "";
  let s = text.replace(/\s+/g, " ").trim();
  s = s.replace(/[\uE000-\uF8FF]/g, " ");
  s = s.replace(/[•●·◆■]/g, " · ").replace(/ {2,}/g, " ").trim();
  const chars = Array.from(s);
  if (chars.length > maxChars) {
    return chars.slice(0, maxChars).join("") + "…";
  }
  return s;
}

const FAULT_DESC_LABEL_RE = /^(可能的原因|故障解决方法)\s*[:：]\s*(.*)$/;

/**
 * 故障代码说明拆成"可能的原因 / 故障解决方法"两组；识别不出来返回 null（调用方按普通原文显示）。
 * 支持两种写法：带列表符号（可能的原因：• 加减速太快）和直接跟文字（可能的原因：加速时间设置过短；）。
 * 第一条组标签之前的正文无法归组，遇到时整体返回 null。
 */
export function parseFaultDescription(desc: string): { causes: string[]; solutions: string[] } | null {
  if (!desc) return null;
  const lines = desc.split(/\r\n|\r|\n/).map((l) => l.trim());
  let firstLabel = -1;
  for (let i = 0; i < lines.length; i++) {
    if (FAULT_DESC_LABEL_RE.test(lines[i])) {
      firstLabel = i;
      break;
    }
  }
  if (firstLabel === -1) return null;
  for (let i = 0; i < firstLabel; i++) {
    if (lines[i]) return null;
  }
  const causes: string[] = [];
  const solutions: string[] = [];
  let current: string[] | null = null;
  for (let i = firstLabel; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const m = FAULT_DESC_LABEL_RE.exec(line);
    if (m) {
      current = m[1] === "可能的原因" ? causes : solutions;
      pushFaultItem(current, m[2], false);
    } else if (current) {
      pushFaultItem(current, line, true);
    }
  }
  if (!causes.length && !solutions.length) return null;
  return { causes, solutions };
}

/** One cause or remedy. An item the manual already numbers gets no bullet in front of its number. */
export function createFaultItem(text: string): HTMLLIElement {
  const li = document.createElement("li");
  li.textContent = text;
  if (/^\d{1,2}[.、)）](?!\d)/.test(text)) li.style.listStyle = "none";
  return li;
}

/** 往组里放一条：列表符号开头的行是新的一条；上一条没以句末标点结尾时，
 * 不带符号的行视为它的续行，合并进上一条（保持文字顺序不变） */
function pushFaultItem(group: string[], raw: string, allowContinuation: boolean): void {
  const hasBullet = raw.length > 0 && (BULLET_CHARS.has(raw[0]) || PUA_RE.test(raw[0]));
  const text = hasBullet ? dropPrivateUse(raw.slice(1)).trim() : raw;
  if (!text) return;
  const last = group[group.length - 1];
  if (allowContinuation && !hasBullet && last !== undefined && !endsWithPunct(last)) {
    group[group.length - 1] = joinText(last, text);
  } else {
    group.push(text);
  }
}
