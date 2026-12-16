// 使用指南页（F42，D19）
// 纯 DOM 操作：只用 createElement / textContent / appendChild，不拼 HTML 字符串、不联网。
// 内容只描述软件功能，不写型号、故障代码、参数、页码等技术数据（任务卡红线）。

import "./styles/help.css";
import { SHORTCUT_GROUPS } from "./shortcutsDialog";

/** 八个小节（与草图左侧目录一致） */
export type HelpSection =
  | "start"
  | "sessions"
  | "projects"
  | "library"
  | "cases"
  | "packs"
  | "shortcuts"
  | "faq";

export interface HelpPageHandle {
  element: HTMLElement;
  show(section?: HelpSection): void;
}

/** 目录顺序 */
const SECTION_ORDER: HelpSection[] = [
  "start",
  "sessions",
  "projects",
  "library",
  "cases",
  "packs",
  "shortcuts",
  "faq",
];

/** 目录与正文标题 */
const SECTION_TITLES: Record<HelpSection, string> = {
  start: "开始使用",
  sessions: "工单与资料",
  projects: "现场档案",
  library: "手册资料库",
  cases: "案例库",
  packs: "资源包",
  shortcuts: "键盘快捷键",
  faq: "常见问题",
};

// ==========================================================================
// DOM 小工具（只用 createElement / textContent）
// ==========================================================================

function div(className: string, text?: string): HTMLElement {
  const el = document.createElement("div");
  el.className = className;
  if (text !== undefined) {
    el.textContent = text;
  }
  return el;
}

function para(text: string): HTMLElement {
  const p = document.createElement("p");
  p.className = "help-p";
  p.textContent = text;
  return p;
}

function subhead(text: string): HTMLElement {
  const h = document.createElement("h3");
  h.className = "help-subhead";
  h.textContent = text;
  return h;
}

/** 编号步骤：圆形序号 + 一行说明 */
function step(index: number, text: string): HTMLElement {
  const row = div("help-step");
  const num = document.createElement("span");
  num.className = "help-step-num";
  num.textContent = String(index);
  row.appendChild(num);
  const body = document.createElement("p");
  body.className = "help-step-text";
  body.textContent = text;
  row.appendChild(body);
  return row;
}

/** 提示框（琥珀色）：用于安全提示与注意事项 */
function note(text: string): HTMLElement {
  return div("help-note", text);
}

/** 小标题 + 一条说明的条目（用于四种会话、常见问题） */
function item(titleText: string, descText: string): HTMLElement {
  const box = div("help-item");
  const title = div("help-item-title", titleText);
  const desc = div("help-item-desc", descText);
  box.append(title, desc);
  return box;
}

function bullets(items: string[]): HTMLElement {
  const ul = document.createElement("ul");
  ul.className = "help-ul";
  for (const text of items) {
    const li = document.createElement("li");
    li.textContent = text;
    ul.appendChild(li);
  }
  return ul;
}

// ==========================================================================
// 正文各节
// ==========================================================================

function buildStart(): HTMLElement {
  const box = div("help-section-body");
  box.append(
    para("第一次用，按下面四步走一遍就够了。"),
    step(1, "在“设置 → 资源包”中分别添加变频器、伺服和 PLC 的 .tskb 文件。只需加载一次，所有技术支持项目共用。"),
    step(2, "在“受理新工单”选择典型现象或填简述，可选发生阶段和出现规律。展开“数据对比与检查记录”，核对标准记录后点“建单并检索”。没有资源包时可直接建立工单，记录没有手册依据。"),
    step(3, "用受理页的手册速查核对代码。切换到知识与速查后，可用“继续受理”回到草稿。建单后按编号、标题或现场查找工单。"),
    step(4, "在工单中整理案例或客户答复，也可以进入“文档输出”制作 Word 文档和 PPT。"),
    subhead("技术支持项目"),
    para("每个项目有独立的工单、现场档案和设置，资源包由所有项目共用。技术支持项目的 MCP 连接保持关闭。"),
    subhead("计算结果"),
    para("打开画面工坊左侧的“常用工具”可换算量程和电机参数、计算 RTU 报文与 CRC、估算制动电阻。在受理表单或工单中打开工具时，可将结果带回输入框，确认后再提交。"),
    note("请核对原文出处，区分手册、提示和案例。涉及参数修改、带电操作的步骤，必须由工程师现场确认后执行。")
  );
  return box;
}

function buildSessions(): HTMLElement {
  const box = div("help-section-body");
  box.append(
    para("在支持工单中整理排查过程，通过知识与速查核对依据。"),
    item(
      "排查故障",
      "填型号、故障代码、负载类型和现象，返回资源包里的原文依据、故障代码说明和相似案例，同时留下一条排查记录。"
    ),
    item(
      "查资料",
      "只输入关键词，也可以再选文档类型和产品系列，返回资源包里的原文片段；不写排查记录，适合先看看资料里怎么说。"
    ),
    item(
      "生成文档",
      "在工单上方点“生成文档”，选故障排查报告、8D 报告或故障复盘 8D。现象、实测和已写明的原因会自动带入。早前的排查记录可用它自己的菜单生成。"
    ),
    item(
      "整理案例",
      "点工单上方的“案例沉淀”，在右侧整理案例草稿，确认脱敏后可以导出案例文件。"
    ),
    para(
      "请核对产品系列、文档版本和原文页码。"
    ),
    subhead("结果下面的按钮"),
    bullets([
      "“有用 / 没用”：给这一轮结果评价，再点一次可以取消。",
      "“生成文档”“案例沉淀”“客户答复”：在工单上方，默认使用最近一次排查。",
      "“复制”：把这一轮结果按文字复制出来，可以直接贴进邮件或工单。",
      "“在右侧查看 →”：在右侧面板打开对应的原文段落。",
    ])
  );
  return box;
}

function buildProjects(): HTMLElement {
  const box = div("help-section-body");
  box.append(
    para("现场档案用来归组同一个现场的工单、设备和备注。它只属于当前技术支持项目。"),
    subhead("新建与归组"),
    bullets([
      "在顶部点“现场档案”，再点“新建现场档案”。",
      "按名称、客户或型号搜索档案。进入现场后受理的工单会归入相应档案。",
      "从工单菜单选择“移到现场档案…”，可更改归属现场。",
    ]),
    subhead("默认条件"),
    bullets([
      "项目里可以设默认型号、负载类型和客户 / 现场。",
      "在项目里新建会话时，这些条件会自动带进输入框，不需要每次重填；也可以临时去掉。",
      "改完自动保存，下次进来还在。",
    ]),
    subhead("项目备注"),
    para("项目备注用于记录现场情况和注意事项，MCP 不提供读取项目备注的工具。"),
    subhead("待反馈"),
    para("支持工单的队列会标出待反馈记录。进入排查后，点击结果下方的「有用」或「没用」保存评价。")
  );
  return box;
}

function buildLibrary(): HTMLElement {
  const box = div("help-section-body");
  box.append(
    para("从顶部进入「知识与速查」，在「手册资料」中浏览资源包内的文档原文。"),
    subhead("资料全文"),
    para("在「故障码与参数 → 资料全文」查报警主码和子码、PLC 指令、型号或现象。手册、常见问题和应用说明可以按产品线与系列筛选。选中结果可定位原文。"),
    para("故障代码表和参数表只显示资源包内已整理的条目。表里找不到时可转为全文搜索，按手册版本、适用系列和页码核对。"),
    subhead("手册浏览"),
    bullets([
      "三栏：左边选文档，中间选章节（可以按章节名过滤），右边读原文。",
      "原文一次读 50 段，读到按钮处可以点“继续读下面 50 段”。",
      "每段右上角的“复制出处”，复制的是文档名 · 章节 · 页码，方便贴给同事或写进报告。",
    ]),
    subhead("故障代码"),
    bullets([
      "在「故障码与参数」查询，先选变频器、伺服或 PLC，再按系列、代码或名称筛选。上方选定单类资源包时只查该类，查其他类型请先切回全部资源包。",
      "点一行展开，看到这个代码的说明、可能的原因、处理方法和出处。",
      "一次最多列 500 条，范围太大时先用系列或关键词缩小。",
    ]),
    para("接线指导已移到画面工坊左侧的“常用工具 → 接线指导”。"),
    note("在「设置 → 资源包」加载本机资料。没有资料时可以先记录工单。")
  );
  return box;
}

function buildCases(): HTMLElement {
  const box = div("help-section-body");
  box.append(
    para("在「知识与速查」切换到「案例库」。「本机案例」是当前技术支持项目里整理的案例，「资源包案例」随资源包发布并经过审核，两者分开显示。"),
    bullets([
      "本机案例可以按故障码、型号、现象、原因和处理过程搜索，多个词用空格隔开。",
      "资源包案例可以搜索标题、现象和原因，也可以按负载类型、型号筛选。",
      "受理新工单时填写故障码，右侧会列出本机处理过的同码案例。",
      "点一条案例，右侧显示故障现象、最终原因和处理过程。",
      "这里的案例可以作为排查时的参考，也可以直接引用给同事。",
    ]),
    subhead("怎样把工单变成案例"),
    para(
      "问题处理好后，在工单标题右侧点「标记已解决」，右侧会打开案例草稿。写全现象、最终原因和处理过程并保存，就会出现在「本机案例」。已解决但还没整理的工单会列在本机案例下方。问题复发时点「重新打开」。工单列表里的「待闭环」指已导出服务报告、还没标记解决。导出的案例审核通过后，可随下一版资源包发布。"
    )
  );
  return box;
}

function buildPacks(): HTMLElement {
  const box = div("help-section-body");
  box.append(
    para("资源包是一个 .tskb 文件，装着手册、故障代码表、应用文档、常见问题和已审核案例。打开后在本机检索。"),
    subhead("打开与切换"),
    bullets([
      "设置 → 资源包。变频器、伺服和 PLC 各用一个本地版本。已有的英威腾 invt-gd 可在变频器区域使用。",
      "多个包同时加载时默认检索全部产品。可在顶部选择产品线，按条目上的产品线、版本和手册页码核对同号结果。",
      "更新时先把新版另存为新文件，在对应区域更换本地版本。其他两类不受影响。保留旧文件，便于在最近版本中恢复旧版。",
      "移除登记只会停止在本项目使用该包。再次进入会分别恢复其余各包，缺失的文件可重新选择。",
    ]),
    subhead("打开前请注意"),
    bullets([
      "资源包由管理员提供。建议先复制到本机再打开，不要直接从网络共享盘打开。",
      "换资源包不会影响已经存在的会话、项目、反馈和案例草稿，它们存在本机，与资源包分开。",
    ]),
    subhead("演示资源包"),
    para(
      "演示资源包的内容是虚构示例，只用来熟悉界面，不能用于实际排查。演示包须单独加载，界面顶部会显示“演示”标记。"
    )
  );
  return box;
}

/** 第 7 节：按 shortcutsDialog 的同一份数据渲染成表格 */
function buildShortcuts(): HTMLElement {
  const box = div("help-section-body");
  box.appendChild(para("下面这些快捷键在软件的任意页面都能用。"));

  const table = document.createElement("table");
  table.className = "help-keytable";

  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const label of ["组", "快捷键", "作用"]) {
    const th = document.createElement("th");
    th.textContent = label;
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  for (const group of SHORTCUT_GROUPS) {
    // 组名独占第一列，用 rowspan 合并这一组的所有行
    group.items.forEach((item, index) => {
      const row = document.createElement("tr");

      if (index === 0) {
        const groupCell = document.createElement("th");
        groupCell.className = "help-keytable-groupcell";
        groupCell.rowSpan = group.items.length;
        groupCell.scope = "rowgroup";
        groupCell.textContent = group.group;
        row.appendChild(groupCell);
      }

      const keysCell = document.createElement("td");
      keysCell.className = "help-keytable-keys";
      for (const key of item.keys) {
        const cap = document.createElement("kbd");
        cap.className = "help-keycap";
        cap.textContent = key;
        keysCell.appendChild(cap);
      }
      const actionCell = document.createElement("td");
      actionCell.className = "help-keytable-action";
      actionCell.textContent = item.action;
      row.append(keysCell, actionCell);
      tbody.appendChild(row);
    });
  }
  table.appendChild(tbody);
  box.appendChild(table);

  box.appendChild(para("输入框里 Enter 换行、Ctrl + Enter 发送；弹窗里按 Esc 关闭。"));
  return box;
}

function buildFaq(): HTMLElement {
  const box = div("help-section-body");
  box.append(
    item(
      "资源包打不开",
      "先确认选的是 .tskb 文件，文件已经复制到本机，也没有被别的程序占用。还打不开，就在“画面工坊设置 → 资源包”里重新打开一次；仍然不行，找管理员要一份新的资源包。"
    ),
    item(
      "检索不到想要的内容",
      "换个说法，尽量用资料里的词；有故障代码就直接填故障代码；再确认当前资源包里有没有这个系列的文档。也可以到资料库里翻原文，确认资料本身有没有写到这个问题。"
    ),
    item(
      "数据存在哪里，会不会上传",
      "进入“画面工坊设置 → 技术支持 → 数据与关于”可查看本项目的数据库位置和大小。工单、反馈和案例草稿保存在本机。资料包只读打开。"
    ),
    item(
      "复制项目文件夹会带走工单吗",
      "项目文件夹仅登记身份。工单、设置与导出文件保存在画面工坊的本机数据目录。"
    ),
    item(
      "换了资源包，以前的会话还在吗",
      "在。会话、反馈和案例草稿存在本机，与资源包分开；换资源包只影响能检索到的资料范围。"
    )
  );
  return box;
}

const SECTION_BUILDERS: Record<HelpSection, () => HTMLElement> = {
  start: buildStart,
  sessions: buildSessions,
  projects: buildProjects,
  library: buildLibrary,
  cases: buildCases,
  packs: buildPacks,
  shortcuts: buildShortcuts,
  faq: buildFaq,
};

// ==========================================================================
// 页面装配
// ==========================================================================

/**
 * 创建使用指南页。
 * 组件本身只管自己这一块 DOM，导航切换由第 2 轮 F44 装配（F1 / 菜单“帮助 → 使用指南”）。
 */
export function createHelpPage(): HelpPageHandle {
  const root = div("help-page");

  // 页面头部：52px，衬线标题 + 右侧灰字提示
  const head = document.createElement("header");
  head.className = "help-head";
  const title = document.createElement("h1");
  title.className = "help-title";
  title.textContent = "使用指南";
  head.appendChild(title);
  const hint = div("help-head-hint", "F1 随时打开");
  head.appendChild(hint);
  root.appendChild(head);

  const body = div("help-body");

  // 左侧目录 200px
  const toc = document.createElement("nav");
  toc.className = "help-toc";
  toc.setAttribute("aria-label", "使用指南目录");

  // 右侧正文：单独滚动，最大宽 760px
  const scroll = div("help-scroll");
  const article = document.createElement("article");
  article.className = "help-article";
  scroll.appendChild(article);
  body.append(toc, scroll);
  root.appendChild(body);

  const tocButtons = new Map<HelpSection, HTMLButtonElement>();
  const sectionEls = new Map<HelpSection, HTMLElement>();

  for (const key of SECTION_ORDER) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "help-toc-item";
    btn.textContent = SECTION_TITLES[key];
    btn.addEventListener("click", () => {
      show(key);
    });
    toc.appendChild(btn);
    tocButtons.set(key, btn);

    const section = document.createElement("section");
    section.className = "help-section";
    section.id = `help-section-${key}`;

    const sectionTitle = document.createElement("h2");
    sectionTitle.className = "help-section-title";
    sectionTitle.textContent = SECTION_TITLES[key];
    section.appendChild(sectionTitle);
    section.appendChild(SECTION_BUILDERS[key]());

    article.appendChild(section);
    sectionEls.set(key, section);
  }

  let active: HelpSection = "start";

  function applyActive(): void {
    for (const key of SECTION_ORDER) {
      const btn = tocButtons.get(key);
      const section = sectionEls.get(key);
      const isActive = key === active;
      if (btn) {
        btn.classList.toggle("is-active", isActive);
        if (isActive) {
          btn.setAttribute("aria-current", "page");
        } else {
          btn.removeAttribute("aria-current");
        }
      }
      if (section) {
        section.hidden = !isActive;
      }
    }
  }

  /**
   * 切到某一节；不传参数时保持当前节（首次为“开始使用”）。
   * 每次切换都把右侧正文滚回顶部。
   */
  function show(section?: HelpSection): void {
    if (section) {
      active = section;
    }
    applyActive();
    scroll.scrollTop = 0;
    const btn = tocButtons.get(active);
    if (btn) {
      btn.scrollIntoView({ block: "nearest" });
    }
  }

  show("start");

  return { element: root, show };
}
