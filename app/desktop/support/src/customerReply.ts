import { isDemoRecord } from "./recordSource";
import { draftChanged } from "./host";
// 客户答复草稿（F66，D29 第 6 条）
// 用模板把本轮 AI 回答里已有的内容拼成给客户的答复草稿：只在本机拼装、复制到剪贴板。
// 不调大模型、不保存、不发送。只用 textContent，不用 innerHTML / confirm / alert。
// 红线：草稿顶部提示"核对后再发给客户"；不写入参数修改和带电操作要求（靠工程师勾选条目，默认全部不勾）。

import "./styles/customer-reply.css";

import { icon, TriangleAlert, Copy } from "./icons";
import { getRecord, getSettings, setSetting } from "./api";
import { parseAiResult } from "./aiAnswer";
import { showToast } from "./ui";
import type { AiResult, Record as LocalRecord } from "./types";

export type ReplyTone = "formal" | "brief" | "wechat";

const TONE_LABEL: Record<ReplyTone, string> = {
  formal: "正式",
  brief: "简洁",
  wechat: "微信口吻",
};
const TONES: ReplyTone[] = ["formal", "brief", "wechat"];
const TONE_SETTING = "reply.tone";

export interface CustomerReplyHandle {
  element: HTMLElement;
  /** recordId 为 null 时显示空状态 */
  load(recordId: number | null): Promise<void>;
}

/** 一条可勾选的内容；group 是 AI 回答里的小标题，只用于分组显示 */
interface ReplyItem {
  text: string;
  group: string | null;
}

/** 去掉角标、Markdown 记号，只影响拼进答复的文字 */
function cleanText(raw: string): string {
  return raw
    .replace(/\[#?\d+\]/g, "")
    .replace(/\*\*/g, "")
    .replace(/^[ \t]*#{1,6}[ \t]+/, "")
    .replace(/^[ \t]*>\s?/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** 把 answer_text 拆成条目：列表行一行一条，其他非空段落一段一条；小标题只作分组 */
export function splitAnswerItems(answerText: string): ReplyItem[] {
  const items: ReplyItem[] = [];
  let group: string | null = null;
  for (const raw of answerText.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    // 表格分隔行（|---|---|）和 Markdown 分隔线不是内容
    if (/^-{3,}$/.test(line) || /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(line)) continue;

    // 小标题：# 开头，或以中文冒号结尾且很短
    const heading = /^#{1,6}\s+/.test(line) || (/[：:]$/.test(line) && line.replace(/\*\*/g, "").length < 20 && !/^[-*•]\s/.test(line) && !/^\d+[.、]/.test(line));
    if (heading) {
      const t = cleanText(line).replace(/[：:]$/, "");
      group = t || null;
      continue;
    }

    // 表格行：单元格用"；"连接成一条
    if (line.startsWith("|") && line.endsWith("|")) {
      const cells = line.slice(1, -1).split("|").map(c => cleanText(c)).filter(Boolean);
      if (cells.length > 0) items.push({ text: cells.join("；"), group });
      continue;
    }

    const li = /^([-*•]|\d+[.、])\s+(.*)$/.exec(line);
    const body = cleanText(li ? li[2] : line);
    if (body) items.push({ text: body, group });
  }
  return items;
}

/** 拼装草稿：只用记录里已有的型号、故障代码和勾选的条目 */
export function buildReplyText(tone: ReplyTone, model: string | null, code: string | null, picked: string[]): string {
  const modelPart = model ?? "";
  const codePart = code ? `“报 ${code}”` : "";
  const prefix = [model, code].filter(Boolean).join(" ");
  const list = picked.map((t, i) => `${i + 1}. ${t}`);
  const parts: string[] = [];

  if (tone === "formal") {
    parts.push(`您好，关于贵司${modelPart}设备${codePart}的问题：`);
    if (list.length > 0) {
      parts.push("经初步分析，可能与以下方面有关：");
      parts.push(list.join("\n"));
    }
    parts.push("建议贵司安排专业人员在确认安全的前提下检查上述项目，并将结果反馈给我们，我们会据此给出下一步建议。");
    parts.push("如有疑问请随时联系。");
  } else if (tone === "brief") {
    parts.push(prefix ? `关于${prefix}：` : "关于您咨询的问题：");
    if (list.length > 0) parts.push(list.join("\n"));
    parts.push("请检查后反馈结果。");
  } else {
    parts.push(prefix ? `您好～关于${prefix}的情况，初步看可能是这几个方面：` : "您好～关于这次的情况，初步看可能是这几个方面：");
    if (list.length > 0) parts.push(list.join("\n"));
    parts.push("麻烦安排检查一下，有结果跟我说一声哈。");
  }
  return parts.join("\n");
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function toneButton(tone: ReplyTone, onPick: (t: ReplyTone) => void): HTMLButtonElement {
  const b = el("button", "cr-tone", TONE_LABEL[tone]);
  b.type = "button";
  b.dataset.tone = tone;
  b.setAttribute("aria-pressed", "false");
  b.addEventListener("click", () => onPick(tone));
  return b;
}

/**
 * 创建客户答复面板内容（挂在右侧面板的"客户答复"标签里）
 */
export function createCustomerReply(): CustomerReplyHandle {
  const root = el("div", "cr-root");

  // ---- 状态 ----
  let loadSeq = 0;
  /** 当前草稿对应的记录编号（同一轮再次点击时不覆盖手改的内容） */
  let loadedId: number | null = null;
  let tone: ReplyTone = "formal";
  /** 本条草稿的上下文（型号、故障代码、是否 AI 回答、条目） */
  let model: string | null = null;
  let code: string | null = null;
  let items: ReplyItem[] = [];
  let hasAi = false;
  const picked = new Set<number>();
  /** 用户手动改过文本框后为 true；之后换勾选 / 口吻要先确认 */
  let edited = false;
  let pendingRegen = false;

  // ---- 顶部提示 ----
  const warn = el("div", "cr-warn");
  const warnIcon = el("span", "cr-warn-icon");
  warnIcon.appendChild(icon(TriangleAlert, 15));
  const warnText = el("div", "cr-warn-text");
  const warnStrong = el("strong", "", "草稿，核对后再发给客户。");
  warnText.append(warnStrong, document.createTextNode("只用本轮回答里已有的内容；不要写入参数修改和带电操作要求。"));
  warn.append(warnIcon, warnText);

  // ---- 空状态 ----
  const empty = el("div", "cr-empty", "在回答下方点“客户答复”生成草稿");

  // ---- 主体（有记录时显示） ----
  const body = el("div", "cr-body");
  body.hidden = true;

  const scroll = el("div", "cr-scroll");

  // 口吻
  const toneRow = el("div", "cr-tones");
  toneRow.setAttribute("role", "radiogroup");
  toneRow.setAttribute("aria-label", "答复口吻");
  const toneButtons = new Map<ReplyTone, HTMLButtonElement>();
  for (const t of TONES) {
    const b = toneButton(t, pickTone);
    toneButtons.set(t, b);
    toneRow.appendChild(b);
  }

  // 条目
  const pickHead = el("div", "cr-section", "选择要写进答复的内容");
  const pickNote = el("div", "cr-muted");
  const pickList = el("div", "cr-items");

  // 覆盖确认条（页面内，不用 confirm）
  const confirmBar = el("div", "cr-confirm");
  confirmBar.hidden = true;
  const confirmText = el("span", "cr-confirm-text", "会覆盖你改过的内容。");
  const confirmOk = el("button", "cr-confirm-btn is-primary", "覆盖");
  confirmOk.type = "button";
  const confirmKeep = el("button", "cr-confirm-btn", "保留我的修改");
  confirmKeep.type = "button";
  confirmBar.append(confirmText, confirmOk, confirmKeep);

  // 草稿文本框
  const draftLabel = el("div", "cr-section", "答复草稿");
  const area = el("textarea", "cr-draft");
  area.rows = 8;
  area.setAttribute("aria-label", "答复草稿");
  area.spellcheck = false;
  area.addEventListener("input", () => {
    edited = true;
    area.dataset.edited = "true";
    fitArea();
  });

  scroll.append(toneRow, pickHead, pickNote, pickList, confirmBar, draftLabel, area);

  // 底部操作条
  const foot = el("div", "cr-foot");
  const regenBtn = el("button", "cr-btn", "重新生成");
  regenBtn.type = "button";
  const copyBtn = el("button", "cr-btn is-primary");
  copyBtn.type = "button";
  copyBtn.append(icon(Copy, 13), document.createTextNode("核对无误，复制"));
  foot.append(regenBtn, copyBtn);

  body.append(scroll, foot);
  root.append(warn, empty, body);

  function fitArea(): void {
    area.style.height = "auto";
    area.style.height = `${Math.max(area.scrollHeight, 8 * 22)}px`;
  }

  /** 勾选 / 口吻 / 重新生成：已改过文本框时先问一下 */
  function requestRegen(action: () => void): void {
    if (!edited) {
      action();
      return;
    }
    pendingRegen = true;
    confirmBar.hidden = false;
    confirmOk.onclick = () => {
      confirmBar.hidden = true;
      edited = false;
      delete area.dataset.edited;
      pendingRegen = false;
      action();
    };
    confirmKeep.onclick = () => {
      confirmBar.hidden = true;
      pendingRegen = false;
    };
  }

  function currentPicked(): string[] {
    return items.filter((_, i) => picked.has(i)).map(it => it.text);
  }

  function regenerate(): void {
    area.value = buildReplyText(tone, model, code, currentPicked());
    fitArea();
  }

  function paintTones(): void {
    for (const [t, b] of toneButtons) {
      const on = t === tone;
      b.classList.toggle("is-on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    }
  }

  function pickTone(t: ReplyTone): void {
    if (t === tone) return;
    requestRegen(() => {
      tone = t;
      paintTones();
      regenerate();
      void setSetting(TONE_SETTING, t).catch(() => undefined);
    });
  }

  /** 条目列表：按小标题分组，每条前面一个复选框，默认全部不勾 */
  function renderItems(): void {
    pickList.replaceChildren();
    if (!hasAi) {
      pickNote.textContent = "已准备答复模板，请根据工单与原文填写。";
      pickNote.hidden = false;
      return;
    }
    if (items.length === 0) {
      pickNote.textContent = "这一轮的回答里没有可以拆出来的条目。";
      pickNote.hidden = false;
      return;
    }
    pickNote.textContent = "默认都不勾选，只把确认要告诉客户的内容勾上。";
    pickNote.hidden = false;

    let lastGroup: string | null | undefined = undefined;
    items.forEach((item, i) => {
      if (item.group !== lastGroup && item.group) {
        pickList.appendChild(el("div", "cr-group", item.group));
      }
      lastGroup = item.group;
      const row = el("label", "cr-item");
      const box = el("input", "cr-check");
      box.type = "checkbox";
      box.checked = picked.has(i);
      box.addEventListener("change", () => {
        const next = box.checked;
        // 先把复选框恢复成当前真实状态，等确认后再改
        requestRegen(() => {
          if (next) picked.add(i);
          else picked.delete(i);
          renderItems();
          regenerate();
        });
        if (edited && pendingRegen) box.checked = !next;
      });
      row.append(box, el("span", "cr-item-text", item.text));
      pickList.appendChild(row);
    });
  }

  regenBtn.addEventListener("click", () => requestRegen(regenerate));

  copyBtn.addEventListener("click", async () => {
    const text = area.value;
    if (!text.trim()) {
      showToast("草稿是空的，先写一点内容", "info");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      if (area.value === text) { delete area.dataset.edited; draftChanged(); }
      showToast("已复制，请再核对一遍", "success");
    } catch {
      showToast("复制失败，请重试", "error");
    }
  });

  function showEmpty(message?: string): void {
    body.hidden = true;
    empty.hidden = false;
    empty.textContent = message ?? "在回答下方点“客户答复”生成草稿";
  }

  /** 读取一条记录，拆出条目并拼出草稿 */
  async function load(id: number | null): Promise<void> {
    if (id === null) {
      showEmpty();
      return;
    }
    // 同一轮再次点"客户答复"：手动改过的草稿不重置
    if (id === loadedId && edited) return;
    loadedId = id;
    const seq = ++loadSeq;
    let rec: LocalRecord | null = null;
    try {
      rec = await getRecord(id);
    } catch {
      rec = null;
    }
    if (seq !== loadSeq) return;
    if (!rec) {
      showEmpty("这条排查记录读不到了，换一次试试");
      return;
    }

    warnStrong.textContent = isDemoRecord(rec) ? "仅作演示，请勿发送给客户。" : "草稿，核对后再发给客户。";
    const isAi = rec.mode === "ai";
    const ai: AiResult | null = isAi ? parseAiResult(rec.result_json) : null;
    hasAi = ai !== null;
    // AI 记录的 model 是大模型名，不是产品型号（见 sessionView 的 productRecord）
    model = isAi ? null : (rec.model?.trim() || null);
    code = rec.fault_code?.trim() || null;
    items = ai ? splitAnswerItems(ai.answer_text ?? "") : [];
    picked.clear();
    edited = false;
    delete area.dataset.edited;
    draftChanged();
    confirmBar.hidden = true;

    // 记住的口吻（读不到就用默认正式）
    try {
      const s = await getSettings(TONE_SETTING);
      const saved = s[TONE_SETTING];
      tone = TONES.includes(saved as ReplyTone) ? (saved as ReplyTone) : "formal";
    } catch {
      tone = "formal";
    }
    if (seq !== loadSeq) return;

    empty.hidden = true;
    body.hidden = false;
    paintTones();
    renderItems();
    regenerate();
    scroll.scrollTop = 0;
  }

  // 初始状态：空状态
  showEmpty();

  return {
    element: root,
    load,
  };
}
