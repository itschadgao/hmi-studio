import { sectionName, trustedSection } from './sectionTitle';
import { sourceLabel } from "./packSource";
// 会话轮内容组件（F28，D15）
// 渲染每一轮的消息视图：排查问答、查资料、关联轮
// 红线：
// 1. 回答一律标注"检索结果 · 来自资源包原文"；
// 2. 排版只改显示不改原文；
// 3. kind = "note" 的提示段落按提示样式、不当出处；页码一律用 formatPageLabel；
// 4. 纯 DOM 操作，不用 innerHTML / outerHTML / insertAdjacentHTML；
// 5. 不用 alert / confirm，不加载网络资源。

import "./styles/session.css";

import {
  Activity,
  Copy,
  FileText,
  icon,
  Info,
  Layers,
  Search,
  ThumbsDown,
  ThumbsUp,
} from "./icons";
import { createActionMenu } from "./actionMenu";
import { formatPageLabel } from "./pageLabel";
import { createFaultItem, manualTextSnippet, parseFaultDescription } from "./textFormat";
import { renderHighlightedText } from "./highlight";
import { formatShortDate } from "./time";
import { showToast } from "./ui";
import {
  ChunkHit,
  FaultCodeHit,
  Rating,
  RetrievalResult,
} from "./types";

export interface TurnActions {
  onOpenSource: (hit: ChunkHit | FaultCodeHit) => void; // 点原文 / 故障代码 → 右侧面板"原文"
  onRate?: (recordId: number, rating: Rating | null) => void;
  onStartReport?: (recordId: number) => void;
  onStartCase?: (recordId: number) => void;
  /** 在右侧"客户答复"生成草稿（F66）；检索版没有 AI 回答，草稿只有框架 */
  onStartReply?: (recordId: number) => void;
}

/** 提取章节最后一级标题（按 > 分割） */
function lastSectionTitle(section: string | null | undefined): string {
  if (!section) return "相关段落";
  const trimmed = section.trim();
  if (!trimmed) return "相关段落";
  const slashParts = trimmed.split(" / ");
  const last = slashParts[slashParts.length - 1].trim() || trimmed;
  const parts = last.split(">");
  return parts[parts.length - 1].trim() || last;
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
 * 组装排查结果复制文本（按 F15 格式）
 */
function buildTroubleshootCopyText(rec: {
  id: number;
  created_at: string;
  model: string | null;
  fault_code: string | null;
  load_type: string | null;
  symptom: string;
  pack_id: string | null;
  result: RetrievalResult;
}): string {
  const timeStr = rec.created_at
    ? rec.created_at.slice(0, 19).replace("T", " ")
    : "";
  const modelStr = rec.model && rec.model.trim() ? rec.model.trim() : "未指定";
  const codeStr =
    rec.fault_code && rec.fault_code.trim() ? rec.fault_code.trim() : "未指定";
  const loadStr =
    rec.load_type && rec.load_type.trim() ? rec.load_type.trim() : "不限";
  const symptomStr =
    rec.symptom && rec.symptom.trim() ? rec.symptom.trim() : "未填写";

  const header = [
    `【排查结果】${timeStr}`,
    `型号：${modelStr} / 故障代码：${codeStr} / 负载类型：${loadStr} / 现象：${symptomStr}`,
  ].join("\n");

  const sections: string[] = [];

  // 一、故障代码
  if (rec.result.fault_codes && rec.result.fault_codes.length > 0) {
    const fcLines: string[] = [];
    for (const fc of rec.result.fault_codes) {
      const itemLines: string[] = [];
      const codeLine = [fc.code, fc.name].filter(Boolean).join(" ");
      itemLines.push(codeLine);
      if (fc.description && fc.description.trim()) {
        itemLines.push(fc.description.trim());
      }
      const pageLabel = formatPageLabel(
        fc.page,
        fc.page,
        fc.print_page,
        fc.print_page
      );
      const sourceText = [sourceLabel(fc.pack_source), fc.document_title, fc.section, pageLabel]
        .filter(Boolean)
        .join(" ");
      if (sourceText) {
        itemLines.push(`出处：${sourceText}`);
      }
      fcLines.push(itemLines.join("\n"));
    }
    if (fcLines.length > 0) {
      sections.push(`一、故障代码\n${fcLines.join("\n\n")}`);
    }
  }

  // 没有资料提示
  if (rec.result.pack_demo) sections.push("演示资源包记录，仅用于演示。");
  if (rec.result.no_material) {
    sections.push(rec.pack_id ? "资源包中未找到相关资料，请补充现象描述或联系资深工程师" : "记录时未打开资源包，无手册依据。");
  }

  // 二、命中原文（N 条），排除 kind === "note"
  const regularMaterials = (rec.result.materials || []).filter(
    (m) => m.kind !== "note"
  );
  if (regularMaterials.length > 0) {
    const matLines: string[] = [];
    regularMaterials.forEach((m, idx) => {
      const pageLabel = formatPageLabel(
        m.page_start,
        m.page_end,
        m.print_page_start,
        m.print_page_end
      );
      const docHeader = [sourceLabel(m.pack_source), m.document_title, sectionName(m.section, m.text), pageLabel]
        .filter(Boolean)
        .join(" · ");
      matLines.push(`${idx + 1}. ${docHeader}\n${m.text}`);
    });
    sections.push(
      `二、命中原文（${regularMaterials.length} 条）\n${matLines.join("\n\n")}`
    );
  }

  // 三、相似案例
  if (
    rec.result.similar_cases &&
    rec.result.similar_cases.length > 0
  ) {
    const caseLines = rec.result.similar_cases.map((c) => `- ${[c.title, sourceLabel(c.pack_source)].filter(Boolean).join(" · ")}`);
    sections.push(`三、相似案例\n${caseLines.join("\n")}`);
  }

  // 安全提示
  if (rec.result.safety_notice && rec.result.safety_notice.trim()) {
    sections.push(rec.result.safety_notice.trim());
  }

  return `${header}\n\n${sections.join("\n\n")}`;
}

/** 创建故障代码卡片 DOM */
function createFaultCodeCard(
  fc: FaultCodeHit,
  onOpenSource: (hit: FaultCodeHit) => void
): HTMLElement {
  const card = document.createElement("div");
  card.className = "turn-fc-card";

  // 标题行：代码 + 名称
  const head = document.createElement("div");
  head.className = "turn-fc-head";

  const codeEl = document.createElement("span");
  codeEl.className = "turn-fc-code";
  codeEl.textContent = fc.code;
  head.appendChild(codeEl);

  if (fc.name && fc.name.trim()) {
    const nameEl = document.createElement("span");
    nameEl.className = "turn-fc-name";
    nameEl.textContent = fc.name.trim();
    head.appendChild(nameEl);
  }
  card.appendChild(head);

  // 说明拆解（可能的原因 / 处理方法）
  const desc = fc.description ? fc.description.trim() : "";
  const parsed = desc ? parseFaultDescription(desc) : null;

  if (parsed) {
    const groups: Array<{ label: string; items: string[] }> = [
      { label: "可能的原因", items: parsed.causes },
      { label: "处理方法", items: parsed.solutions },
    ];

    for (const group of groups) {
      if (group.items.length === 0) continue;

      const groupEl = document.createElement("div");
      groupEl.className = "turn-fc-group";

      const title = document.createElement("div");
      title.className = "turn-fc-group-title";
      title.textContent = `${group.label}：`;
      groupEl.appendChild(title);

      const list = document.createElement("ul");
      list.className = "turn-fc-list";

      const initialCount = Math.min(group.items.length, 4);
      for (let i = 0; i < initialCount; i++) {
        const li = createFaultItem(group.items[i]);
        list.appendChild(li);
      }

      if (group.items.length > 4) {
        const extraList = document.createElement("div");
        extraList.hidden = true;

        for (let i = 4; i < group.items.length; i++) {
          const li = createFaultItem(group.items[i]);
          list.appendChild(li);
          extraList.appendChild(li);
        }

        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = "turn-fc-toggle-btn";
        let expanded = false;
        toggleBtn.textContent = `展开更多 (共 ${group.items.length} 条)`;

        toggleBtn.addEventListener("click", () => {
          expanded = !expanded;
          for (const li of Array.from(extraList.children)) {
            (li as HTMLElement).hidden = !expanded;
          }
          toggleBtn.textContent = expanded
            ? "收起"
            : `展开更多 (共 ${group.items.length} 条)`;
        });

        // 初始将超出 4 条的隐藏
        for (const li of Array.from(extraList.children)) {
          (li as HTMLElement).hidden = true;
        }

        groupEl.appendChild(list);
        groupEl.appendChild(toggleBtn);
      } else {
        groupEl.appendChild(list);
      }

      card.appendChild(groupEl);
    }
  } else if (desc) {
    const rawBody = document.createElement("div");
    rawBody.className = "turn-fc-body";
    rawBody.textContent = desc;
    card.appendChild(rawBody);
  }

  // 底部：出处 + 在右侧查看按钮
  const footer = document.createElement("div");
  footer.className = "turn-fc-footer";

  const pageLabel = formatPageLabel(
    fc.page,
    fc.page,
    fc.print_page,
    fc.print_page
  );
  const sourceText = [sourceLabel(fc.pack_source), fc.document_title, fc.section, pageLabel]
    .filter(Boolean)
    .join(" · ");

  const sourceEl = document.createElement("span");
  sourceEl.className = "turn-fc-source";
  sourceEl.textContent = sourceText || "出处详见手册";
  footer.appendChild(sourceEl);

  const viewBtn = document.createElement("button");
  viewBtn.type = "button";
  viewBtn.className = "turn-fc-view-btn";
  viewBtn.textContent = "在右侧查看 →";
  viewBtn.addEventListener("click", () => {
    onOpenSource(fc);
  });
  footer.appendChild(viewBtn);

  card.appendChild(footer);
  return card;
}

/** 创建命中原文卡片 DOM */
function createChunkCard(
  chunk: ChunkHit,
  index: number,
  highlightQuery: string,
  onOpenSource: (hit: ChunkHit) => void
): HTMLElement {
  const card = document.createElement("div");
  card.className = "turn-chunk-card";
  card.setAttribute("role", "button");
  card.setAttribute("tabindex", "0");

  // 标题行：[1] 章节末级标题
  const head = document.createElement("div");
  head.className = "turn-chunk-head";
  head.textContent = `[${index}] ${trustedSection(chunk.section) ? lastSectionTitle(chunk.section) : sectionName(null, chunk.text) ?? "相关段落"}`;
  card.appendChild(head);

  // 摘要行：带关键词高亮
  const snippet = manualTextSnippet(chunk.text, 120);
  const snippetEl = document.createElement("div");
  snippetEl.className = "turn-chunk-snippet";
  renderHighlightedText(snippetEl, snippet, highlightQuery);
  card.appendChild(snippetEl);

  // 底部出处信息
  const footer = document.createElement("div");
  footer.className = "turn-chunk-footer";
  const pageLabel = formatPageLabel(
    chunk.page_start,
    chunk.page_end,
    chunk.print_page_start,
    chunk.print_page_end
  );
  const docTitle = chunk.document_title || "未知文档";
  footer.textContent = [sourceLabel(chunk.pack_source), docTitle, pageLabel].filter(Boolean).join(" · ");
  card.appendChild(footer);

  // 点击与键盘回车打开原文
  card.addEventListener("click", () => {
    onOpenSource(chunk);
  });
  card.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onOpenSource(chunk);
    }
  });

  return card;
}

/** 创建细长提示条（kind === "note"） */
function createNoteBar(text: string): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "turn-note-bar";

  const iconEl = document.createElement("span");
  iconEl.className = "turn-note-icon";
  iconEl.appendChild(icon(Info, 14));
  bar.appendChild(iconEl);

  const textEl = document.createElement("span");
  textEl.className = "turn-note-text";
  textEl.textContent = text;
  bar.appendChild(textEl);

  return bar;
}

/**
 * 渲染排查故障的一轮视图（User + Assistant）
 */
export function renderTroubleshootTurn(
  rec: {
    id: number;
    created_at: string;
    model: string | null;
    fault_code: string | null;
    load_type: string | null;
    symptom: string;
    rating: Rating | null;
    pack_id: string | null;
    result: RetrievalResult;
  },
  actions: TurnActions
): HTMLElement {
  const container = document.createElement("div");
  container.className = "turn-item turn-troubleshoot";

  // ================= 1. 用户消息（右侧气泡） =================
  const userRow = document.createElement("div");
  userRow.className = "turn-user-row";

  const userBubble = document.createElement("div");
  userBubble.className = "turn-user-bubble";

  const userText = document.createElement("div");
  userText.className = "turn-user-text";
  userText.textContent =
    rec.symptom && rec.symptom.trim()
      ? rec.symptom.trim()
      : rec.fault_code
        ? `排查故障代码 ${rec.fault_code}`
        : "（未填写现象）";
  const questionTitle = document.createElement("h2");
  questionTitle.className = "record-question-title";
  questionTitle.textContent = "排查记录";
  const recorded = document.createElement("time");
  recorded.dateTime = rec.created_at;
  recorded.textContent = formatShortDate(rec.created_at);
  questionTitle.append(recorded);
  userBubble.append(questionTitle, userText);

  // 条件小标签（型号、代码、负载）
  const tagsRow = document.createElement("div");
  tagsRow.className = "turn-user-tags";

  if (rec.model && rec.model.trim()) {
    const t = document.createElement("span");
    t.className = "turn-tag";
    t.textContent = rec.model.trim();
    tagsRow.appendChild(t);
  }
  if (rec.fault_code && rec.fault_code.trim()) {
    const t = document.createElement("span");
    t.className = "turn-tag";
    t.textContent = rec.fault_code.trim();
    tagsRow.appendChild(t);
  }
  if (rec.load_type && rec.load_type.trim() && rec.load_type.trim() !== "不限") {
    const t = document.createElement("span");
    t.className = "turn-tag";
    t.textContent = rec.load_type.trim();
    tagsRow.appendChild(t);
  }

  if (tagsRow.childElementCount > 0) {
    userBubble.appendChild(tagsRow);
  }

  userRow.appendChild(userBubble);
  container.appendChild(userRow);

  // ================= 2. 助手消息（左侧卡片） =================
  const asstRow = document.createElement("div");
  asstRow.className = "turn-assistant-row";

  const avatar = document.createElement("div");
  avatar.className = "turn-assistant-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.appendChild(icon(Activity, 16));
  asstRow.appendChild(avatar);

  const content = document.createElement("div");
  content.className = "turn-assistant-content";

  // 标注行（红线要求）
  const disclaimer = document.createElement("div");
  disclaimer.className = "turn-disclaimer";
  disclaimer.textContent = rec.pack_id ? "检索结果 · 来自资源包原文" : "现场记录 · 无手册依据";
  const head = document.createElement("header");
  head.className = "record-answer-head";
  const evidenceTitle = document.createElement("h2");
  evidenceTitle.className = "record-answer-title";
  evidenceTitle.textContent = rec.pack_id ? "排查依据" : "排查记录";
  head.append(evidenceTitle, disclaimer);
  if (rec.result.pack_demo) {
    disclaimer.classList.add("turn-demo");
    disclaimer.textContent = "演示 · 不可作为现场依据";
  }
  content.append(head);

  // 故障代码卡片
  if (rec.result.fault_codes && rec.result.fault_codes.length > 0) {
    for (const fc of rec.result.fault_codes) {
      content.appendChild(createFaultCodeCard(fc, actions.onOpenSource));
    }
  } else if (rec.pack_id && rec.fault_code && rec.fault_code.trim()) {
    const emptyNotice = document.createElement("div");
    emptyNotice.className = "turn-notice-empty";
    emptyNotice.textContent = `资源包中未找到故障码「${rec.fault_code.trim()}」`;
    content.appendChild(emptyNotice);
  }

  // 命中原文（区分 note 与 regular）
  const materials = rec.result.materials || [];
  const notes = materials.filter((m) => m.kind === "note");
  const regular = materials.filter((m) => m.kind !== "note");

  for (const n of notes) {
    content.appendChild(createNoteBar(n.text));
  }

  const highlightQuery = [rec.fault_code || "", rec.symptom || ""]
    .filter(Boolean)
    .join(" ");

  if (regular.length > 0) {
    const countTitle = document.createElement("div");
    countTitle.className = "turn-section-title";
    countTitle.textContent = `相关原文 ${regular.length} 条`;
    content.appendChild(countTitle);

    const chunkList = document.createElement("div");
    chunkList.className = "turn-chunk-list";

    regular.forEach((chunk, idx) => {
      chunkList.appendChild(
        createChunkCard(chunk, idx + 1, highlightQuery, actions.onOpenSource)
      );
    });
    content.appendChild(chunkList);
  }

  // 没有资料提示
  if (
    rec.result.no_material ||
    (regular.length === 0 && (!rec.result.fault_codes || rec.result.fault_codes.length === 0))
  ) {
    const noMat = document.createElement("div");
    noMat.className = "turn-no-material";
    noMat.textContent = rec.pack_id ? "没有找到相关资料，请核对系列和关键词。" : "本次仅记录现场情况。加载适用手册后，可继续追加排查。";
    content.appendChild(noMat);
  }

  // 相似案例
  if (rec.result.similar_cases && rec.result.similar_cases.length > 0) {
    const caseTitle = document.createElement("div");
    caseTitle.className = "turn-section-title";
    caseTitle.textContent = `相似案例（${rec.result.similar_cases.length}）`;
    content.appendChild(caseTitle);

    const caseList = document.createElement("ul");
    caseList.className = "turn-case-list";
    for (const sc of rec.result.similar_cases) {
      const li = document.createElement("li");
      li.className = "turn-case-item";
      li.textContent = [sc.title, sourceLabel(sc.pack_source)].filter(Boolean).join(" · ");
      caseList.appendChild(li);
    }
    content.appendChild(caseList);
  }

  // 安全提示
  if (rec.result.safety_notice && rec.result.safety_notice.trim()) {
    const safety = document.createElement("div");
    safety.className = "turn-safety-notice";
    safety.textContent = rec.result.safety_notice.trim();
    content.appendChild(safety);
  }

  // 底部操作行
  let currentRating: Rating | null = rec.rating;
  const actionBar = document.createElement("div");
  actionBar.className = "turn-action-bar";

  const upBtn = document.createElement("button");
  upBtn.type = "button";
  upBtn.className = "turn-action-btn";
  upBtn.append(icon(ThumbsUp, 13), document.createTextNode("有用"));
  if (currentRating === "up") upBtn.classList.add("is-active-up");

  const downBtn = document.createElement("button");
  downBtn.type = "button";
  downBtn.className = "turn-action-btn";
  downBtn.append(icon(ThumbsDown, 13), document.createTextNode("没用"));
  if (currentRating === "down") downBtn.classList.add("is-active-down");

  const syncRatingState = () => {
    upBtn.classList.toggle("is-active-up", currentRating === "up");
    downBtn.classList.toggle("is-active-down", currentRating === "down");
  };

  upBtn.addEventListener("click", () => {
    currentRating = currentRating === "up" ? null : "up";
    syncRatingState();
    actions.onRate?.(rec.id, currentRating);
  });

  downBtn.addEventListener("click", () => {
    currentRating = currentRating === "down" ? null : "down";
    syncRatingState();
    actions.onRate?.(rec.id, currentRating);
  });

  actionBar.append(upBtn, downBtn);

  // 复制结果
  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "turn-action-btn";
  copyBtn.append(icon(Copy, 13), document.createTextNode("复制"));
  copyBtn.addEventListener("click", async () => {
    const text = buildTroubleshootCopyText(rec);
    const ok = await copyToClipboard(text);
    if (ok) {
      showToast("已复制排查结果", "success");
    } else {
      showToast("复制失败，请重试", "error");
    }
  });
  actionBar.appendChild(copyBtn);
  const outputs = [
    { label: "客户答复", open: actions.onStartReply },
    { label: "故障排查报告", open: actions.onStartReport },
    { label: "编写案例", open: actions.onStartCase },
  ].flatMap(({ label, open }) => open ? [{ label, run: () => open(rec.id) }] : []);
  if (outputs.length) {
    const outputMenu = createActionMenu("整理结果", outputs);
    outputMenu.classList.add("record-output-menu");
    actionBar.append(outputMenu);
  }

  content.appendChild(actionBar);
  asstRow.appendChild(content);
  container.appendChild(asstRow);

  return container;
}

/**
 * 渲染查资料的一轮视图（User + Assistant）
 */
export function renderLookupTurn(
  turn: {
    query: string;
    created_at: string;
    params: {
      doc_type: string | null;
      product_series: string | null;
    };
    hits: ChunkHit[];
    demo?: boolean;
  },
  actions: TurnActions
): HTMLElement {
  const container = document.createElement("div");
  container.className = "turn-item turn-lookup";

  // ================= 1. 用户消息（右侧气泡） =================
  const userRow = document.createElement("div");
  userRow.className = "turn-user-row";

  const userBubble = document.createElement("div");
  userBubble.className = "turn-user-bubble";

  const userText = document.createElement("div");
  userText.className = "turn-user-text";
  userText.textContent = turn.query || "（空查询）";
  userBubble.appendChild(userText);

  const tagsRow = document.createElement("div");
  tagsRow.className = "turn-user-tags";

  if (turn.params.product_series && turn.params.product_series.trim()) {
    const t = document.createElement("span");
    t.className = "turn-tag";
    t.textContent = turn.params.product_series.trim();
    tagsRow.appendChild(t);
  }
  if (turn.params.doc_type && turn.params.doc_type.trim()) {
    const t = document.createElement("span");
    t.className = "turn-tag";
    t.textContent = turn.params.doc_type.trim();
    tagsRow.appendChild(t);
  }

  if (tagsRow.childElementCount > 0) {
    userBubble.appendChild(tagsRow);
  }

  userRow.appendChild(userBubble);
  container.appendChild(userRow);

  // ================= 2. 助手消息（左侧列表） =================
  const asstRow = document.createElement("div");
  asstRow.className = "turn-assistant-row";

  const avatar = document.createElement("div");
  avatar.className = "turn-assistant-avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.appendChild(icon(Search, 16));
  asstRow.appendChild(avatar);

  const content = document.createElement("div");
  content.className = "turn-assistant-content";

  // 标注行
  const disclaimer = document.createElement("div");
  disclaimer.className = "turn-disclaimer";
  disclaimer.textContent = turn.demo ? "演示 · 不可作为现场依据" : "检索结果 · 来自资源包原文";
  if (turn.demo) disclaimer.classList.add("turn-demo");
  content.appendChild(disclaimer);

  const hits = turn.hits || [];
  const notes = hits.filter((h) => h.kind === "note");
  const regular = hits.filter((h) => h.kind !== "note");

  for (const n of notes) {
    content.appendChild(createNoteBar(n.text));
  }

  if (regular.length > 0) {
    const countTitle = document.createElement("div");
    countTitle.className = "turn-section-title";
    countTitle.textContent = `找到 ${regular.length} 条原文`;
    content.appendChild(countTitle);

    const chunkList = document.createElement("div");
    chunkList.className = "turn-chunk-list";

    regular.forEach((chunk, idx) => {
      chunkList.appendChild(
        createChunkCard(chunk, idx + 1, turn.query, actions.onOpenSource)
      );
    });
    content.appendChild(chunkList);
  } else if (notes.length === 0) {
    const emptyNotice = document.createElement("div");
    emptyNotice.className = "turn-no-material";
    emptyNotice.textContent =
      "没有找到相关资料。可以尝试缩短关键词，或换用手册常用词（如「端子功能」「参数表」「接线」）再试一次。";
    content.appendChild(emptyNotice);
  }

  asstRow.appendChild(content);
  container.appendChild(asstRow);

  return container;
}

/**
 * 渲染关联轮（服务报告 / 案例草稿的第一轮提示卡片）
 */
export function renderLinkTurn(
  kind: "report" | "case",
  rec: {
    id: number;
    created_at: string;
    model: string | null;
    fault_code: string | null;
    symptom: string;
  },
  openReport: () => void
): HTMLElement {
  const container = document.createElement("div");
  container.className = "turn-item turn-link";

  const card = document.createElement("div");
  card.className = "turn-link-card";

  const head = document.createElement("div");
  head.className = "turn-link-head";

  const iconEl = document.createElement("span");
  iconEl.className = "turn-link-icon";
  iconEl.appendChild(icon(kind === "report" ? FileText : Layers, 16));
  head.appendChild(iconEl);

  const title = document.createElement("span");
  title.className = "turn-link-title";
  const dateStr = rec.created_at ? formatShortDate(rec.created_at) : "";
  title.textContent = `基于 ${dateStr} 的排查`;
  head.appendChild(title);
  card.appendChild(head);

  const summary = [rec.model, rec.fault_code, rec.symptom]
    .filter((s) => s && s.trim())
    .join(" · ");

  if (summary) {
    const meta = document.createElement("div");
    meta.className = "turn-link-meta";
    meta.textContent = summary;
    card.appendChild(meta);
  }

  if (kind === "report") {
    const open = document.createElement("button");
    open.type = "button";
    open.className = "btn";
    open.textContent = "在文档输出中编辑";
    open.addEventListener("click", openReport);
    card.appendChild(open);
  } else {
    const hint = document.createElement("div");
    hint.className = "turn-link-hint";
    hint.textContent = "在右侧面板编辑案例草稿";
    card.appendChild(hint);
  }

  container.appendChild(card);
  return container;
}
