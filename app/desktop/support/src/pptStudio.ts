import { confirmedSymptom } from './intakeRecord';
import { packSummary, sourceLabel } from "./packSource";
import { draftChanged } from "./host";
import { createNativeSelect, replaceSelectOptions } from "./nativeSelect";
import { Download, Play, Plus, X } from './lucide';
import { analyticsReport, exportPpt, listFaultCodes, listPackCases } from "./api";
import { icon } from "./icons";
import { formatPageLabel } from "./pageLabel";
import { createExportFeedback, readStudioTicket, sourceLine, studioButton, studioEl, studioField, updateStudioTickets } from "./reportStudio";
import { localIsoNow } from "./time";
import { showToast } from "./ui";
import type { AnalyticsRange, PackInfoDto, PptExportFormat, PptScenario, PptSlideDto, PptSlideLayout, PptTheme, SessionSummary } from "./types";

const SCENARIOS = [
  { key: "monthly", label: "月度/验收成果汇报" },
  { key: "8d", label: "重大故障复盘 (8D)" },
  { key: "training", label: "客户现场培训课件" },
] as const;
const RANGES: Record<AnalyticsRange, string> = { "7d": "近 7 天", "30d": "近 30 天", month: "本月", all: "全部" };
const THEMES = [
  { key: "cobalt", label: "精密钴蓝" },
  { key: "dark", label: "深墨商务" },
  { key: "paper", label: "极简白纸" },
] as const;
const LAYOUTS: Record<PptSlideLayout, string> = { cover: "封面", metrics: "指标", bullets: "要点", compare: "对比" };

interface StudioOptions {
  getPack: () => PackInfoDto | null;
  confirmReplace: (message: string) => Promise<boolean>;
}
interface LocalDeck {
  slides: PptSlideDto[];
  demo: boolean;
  warnings: string[];
}

function scenarioTitle(scenario: PptScenario): string {
  return SCENARIOS.find(item => item.key === scenario)!.label;
}

function slide(layout: PptSlideLayout, title: string, bullets: string[] = [], subtitle = "", meta = ""): PptSlideDto {
  return { layout, title, subtitle, meta, bullets };
}

async function localOutline(scenario: PptScenario, range: AnalyticsRange, sessionId: number | null, pack: PackInfoDto | null): Promise<LocalDeck> {
  const now = localIsoNow();
  const title = scenarioTitle(scenario);
  if (scenario === "monthly") {
    const data = await analyticsReport(range, now);
    const overview = data.overview;
    const counts = [
      "排查记录：" + overview.total_troubleshoots,
      "已评价：" + overview.rated_count,
      "本地检索：" + overview.retrieval_troubleshoots,
      "已导出服务报告：" + overview.report_exported_count,
      "已导出案例：" + overview.case_exported_count,
      "待确认记录：" + overview.pending_confirm_records,
    ];
    return {
      demo: overview.demo_record_count > 0,
      warnings: overview.total_troubleshoots === 0 ? ["所选范围内没有排查记录。"] : [],
      slides: [
        slide("cover", title, [], RANGES[range] + " · 截至 " + now.slice(0, 10), "本机复盘统计"),
        slide("metrics", "支持工作概览", counts),
        slide("bullets", "高频故障代码", data.top_fault_codes.slice(0, 6).map(item => item.code + " · " + item.count + " 次")),
        slide("compare", "排查趋势与待复盘问题", [
          ...data.daily_trend.filter(item => item.total > 0).slice(-3).map(item => item.date + " · " + item.total + " 次排查"),
          ...data.review_items.slice(0, 3).map(item => sourceLine([item.created_at.slice(0, 10), item.fault_code, item.needs_confirmation ? "待确认" : "待复盘"])),
        ]),
      ],
    };
  }
  if (scenario === "8d") {
    const data = sessionId === null ? null : await readStudioTicket(sessionId, null, pack);
    const record = data?.record;
    const tests = data?.checklist.filter(item => item.status !== "pending").map(item =>
      (item.status === "normal" ? "正常 · " : "异常 · ") + item.text + (item.note ? " · " + item.note : "")) ?? [];
    return {
      demo: data?.demo ?? false,
      warnings: [...(data?.warnings ?? []), "根因、纠正措施与验证结论由工程师核对补全。"],
      slides: [
        slide("cover", title, [], data?.detail.session.title ?? "", data?.packLine),
        slide("bullets", "故障现象与问题范围", [record?.fault_code ? "故障代码：" + record.fault_code : "", confirmedSymptom(record?.symptom ?? "")].filter(Boolean)),
        slide("bullets", "现场实测与依据", [...tests.slice(0, 4), ...(data?.basis.slice(0, 3) ?? [])]),
        slide("compare", "根因、措施与效果验证", ["根因待核对", "纠正措施待补充", "效果验证待确认"]),
      ],
    };
  }
  if (!pack) throw new Error("请先在系统设置中加载资源包，再生成培训大纲。");
  const [cases, stats] = await Promise.all([
    listPackCases(null, null, null, 8),
    analyticsReport("30d", now).catch(() => null),
  ]);
  const reviewed = cases.filter(item => item.reviewed_at?.trim());
  const codes = await Promise.all((stats?.top_fault_codes ?? []).slice(0, 5).map(async item => {
    const hits = await listFaultCodes(null, item.code, 12).catch(() => []);
    const exact = hits.filter(value => value.code.trim().toUpperCase() === item.code.trim().toUpperCase() && value.document_title);
    const reference = exact.length > 1
      ? '多处命中，请核对产品系列和手册'
      : exact.map(hit => sourceLine([sourceLabel(hit.pack_source), hit.document_title, hit.section, formatPageLabel(hit.page, hit.page, hit.print_page, hit.print_page)])).join('');
    return item.code + " · " + item.count + " 次" + (reference ? " · " + reference : "");
  }));
  return {
    demo: pack.demo || !!stats?.overview.demo_record_count,
    warnings: stats ? [] : ["未读取到本机故障频次，课件保留资源包与案例内容。"],
    slides: [
      slide("cover", title, [], pack.title, pack.pack_id === "multi-pack" ? packSummary(pack) : "资源包 v" + pack.pack_version),
      slide("bullets", "资源包覆盖系列", pack.product_series.slice(0, 8)),
      slide("bullets", "近 30 天常见故障与手册出处", codes),
      slide("bullets", "已审核案例", reviewed.slice(0, 6).map(item =>
        sourceLine([sourceLabel(item.pack_source), item.title, item.product_series, item.fault_code, item.reviewed_at?.slice(0, 10)]))),
    ],
  };
}

function slideList(items: string[], cls: string): HTMLElement {
  const list = studioEl("ul", cls);
  for (const item of items) list.append(studioEl("li", "", item));
  return list;
}

function renderSlide(data: PptSlideDto, theme: PptTheme, index: number, total: number, demo: boolean): HTMLElement {
  const frame = studioEl("div", "studio-slide-frame");
  const paper = studioEl("article", "studio-slide");
  paper.dataset.theme = theme;
  paper.dataset.layout = data.layout;
  const top = studioEl("header", "studio-slide-top");
  top.append(studioEl("span", "", "技术支持平台"));
  if (demo) top.append(studioEl("strong", "studio-slide-demo", "演示数据"));

  const heading = studioEl("div", "studio-slide-heading");
  heading.append(studioEl("h2", "", data.title || "未命名幻灯片"));
  if (data.subtitle) heading.append(studioEl("p", "", data.subtitle));

  const body = studioEl("div", "studio-slide-body");
  if (data.layout === "compare") {
    const middle = Math.ceil(data.bullets.length / 2);
    const columns = studioEl("div", "studio-slide-columns");
    columns.append(slideList(data.bullets.slice(0, middle), "studio-slide-points"),
      slideList(data.bullets.slice(middle), "studio-slide-points"));
    body.append(columns);
  } else {
    body.append(slideList(data.bullets, data.layout === "metrics" ? "studio-slide-metrics" : "studio-slide-points"));
  }
  const foot = studioEl("footer", "studio-slide-footer");
  foot.append(studioEl("span", "studio-slide-meta", data.meta), studioEl("span", "", (index + 1) + " / " + total));
  paper.append(top, heading, body, foot);
  frame.append(paper);
  return frame;
}

export function createPptStudio(opts: StudioOptions) {
  const element = studioEl("section", "doc-studio ppt-studio");
  element.setAttribute("aria-label", "PPT 生成");
  const sidebar = studioEl("aside", "studio-controls");
  const stage = studioEl("div", "studio-stage ppt-stage");
  const stageTop = studioEl("div", "ppt-stage-top");
  const center = studioEl("div", "ppt-stage-center");
  const strip = studioEl("div", "ppt-filmstrip");
  strip.setAttribute("role", "group");
  strip.setAttribute("aria-label", "幻灯片缩略图");
  const pageCounter = studioEl("span", "ppt-page-counter");
  const themeGroup = studioEl("div", "studio-segments ppt-themes");
  themeGroup.setAttribute("role", "group");
  themeGroup.setAttribute("aria-label", "商务主题");
  stageTop.append(pageCounter, themeGroup);
  stage.append(stageTop, center, strip);
  element.append(sidebar, stage);

  let scenario: PptScenario = "monthly";
  let range: AnalyticsRange = "30d";
  let sessionId: number | null = null;
  let tickets: SessionSummary[] = [];
  let selectedTicket: Pick<SessionSummary, "id" | "title"> | null = null;
  let theme: PptTheme = "cobalt";
  let slides = [slide("cover", scenarioTitle(scenario))];
  let selected = 0;
  let isDemo = false;
  let edited = false;
  let generating = false;
  let exporting = false;
  let presentingIndex = 0;
  let selectionRevision = 0;

  const themeButtons = THEMES.map(item => studioButton(item.label, () => {
    if (item.key !== theme) edited = true;
    theme = item.key;
    renderSlides();
  }, "studio-segment"));
  themeGroup.append(...themeButtons);

  const scenes = studioEl("div", "ppt-scenes");
  scenes.setAttribute("role", "group");
  scenes.setAttribute("aria-label", "大纲场景");
  const sceneButtons = SCENARIOS.map(item => studioButton(item.label, () => {
    void openContext(item.key);
  }, "ppt-scene"));
  scenes.append(...sceneButtons);
  const rangeSelect = createNativeSelect();
  replaceSelectOptions(rangeSelect, ...Object.entries(RANGES).map(([key, label]) => new Option(label, key)));
  rangeSelect.addEventListener("change", () => { range = rangeSelect.value as AnalyticsRange; });
  const rangeField = studioField("统计范围", rangeSelect);
  const ticketSelect = createNativeSelect();
  ticketSelect.addEventListener("change", () => {
    void openContext("8d", { sessionId: ticketSelect.value ? Number(ticketSelect.value) : null });
  });
  const ticketField = studioField("关联工单", ticketSelect);
  const fallback = studioButton("用本地数据生成基础大纲", () => { void generate(); });
  const generationActions = studioEl("div", "ppt-generation-actions");
  generationActions.append(fallback);
  const status = studioEl("p", "studio-notice");
  status.setAttribute("role", "status");
  const warnings = studioEl("ul", "studio-warnings");
  warnings.hidden = true;
  warnings.setAttribute("aria-label", "大纲核对提示");

  const editor = studioEl("div", "ppt-editor");
  const editorTitle = studioEl("h2", "studio-control-title");
  const titleField = studioEl("input", "input");
  titleField.name = "ppt-title";
  const subtitleField = studioEl("input", "input");
  subtitleField.name = "ppt-subtitle";
  const layoutField = createNativeSelect();
  layoutField.name = "ppt-layout";
  replaceSelectOptions(layoutField, ...Object.entries(LAYOUTS).map(([key, label]) => new Option(label, key)));
  const bulletsField = studioEl("textarea", "textarea");
  bulletsField.name = "ppt-bullets";
  bulletsField.rows = 5;
  bulletsField.placeholder = "每行一条要点";
  const editorHead = studioEl("div", "ppt-editor-head");
  const add = studioButton("添加一页", () => {
    slides.push(slide("bullets", ""));
    edited = true;
    selectSlide(slides.length - 1);
    titleField.focus();
  }, "btn btn-ghost");
  add.prepend(icon(Plus, 14));
  editorHead.append(editorTitle, add);
  editor.append(editorHead, studioField("主标题", titleField), studioField("副标题", subtitleField),
    studioField("版式", layoutField), studioField("核心要点", bulletsField));
  titleField.addEventListener("input", () => { slides[selected].title = titleField.value; markEdited(); });
  subtitleField.addEventListener("input", () => { slides[selected].subtitle = subtitleField.value; markEdited(); });
  layoutField.addEventListener("change", () => { slides[selected].layout = layoutField.value as PptSlideLayout; markEdited(); });
  bulletsField.addEventListener("input", () => {
    slides[selected].bullets = bulletsField.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    markEdited();
  });
  sidebar.append(studioEl("h2", "studio-control-title", "汇报场景"), scenes, rangeField, ticketField, generationActions, status, warnings, editor);

  const actions = studioEl("div", "studio-actions");
  const feedback = createExportFeedback();
  const presentAction = studioButton("全屏演示", present);
  presentAction.prepend(icon(Play, 15));
  const pptxAction = studioButton("导出 .pptx", () => { void exportCurrent("pptx"); }, "btn btn-primary");
  pptxAction.prepend(icon(Download, 15));
  const htmlAction = studioButton("导出离线 HTML 演示", () => { void exportCurrent("html"); });
  actions.append(presentAction, pptxAction, htmlAction);

  const show = studioEl("dialog", "ppt-presentation");
  show.setAttribute("aria-label", "全屏放映");
  const presentationStage = studioEl("div", "ppt-present-stage");
  const presentationControls = studioEl("div", "ppt-present-controls");
  const prev = studioButton("上一页", () => step(-1));
  const next = studioButton("下一页", () => step(1));
  const position = studioEl("span", "ppt-present-position");
  position.setAttribute("role", "status");
  const close = studioButton("退出放映", () => show.close());
  close.prepend(icon(X, 15));
  presentationControls.append(prev, position, next, close);
  show.append(presentationStage, presentationControls);
  document.body.append(show);

  function updateTicketOptions(): void {
    updateStudioTickets(ticketSelect, tickets, selectedTicket, "不关联工单");
  }

  function setWarnings(items: string[]): void {
    warnings.replaceChildren(...items.map(item => studioEl("li", "", item)));
    warnings.hidden = !items.length;
  }

  function syncControls(): void {
    sceneButtons.forEach((button, index) => {
      button.setAttribute("aria-pressed", String(SCENARIOS[index].key === scenario));
      button.disabled = generating;
    });
    rangeField.hidden = scenario !== "monthly";
    ticketField.hidden = scenario !== "8d";
    rangeSelect.value = range;
    for (const control of [rangeSelect, ticketSelect, fallback, add, titleField, subtitleField, layoutField, bulletsField]) {
      control.disabled = generating;
    }
    presentAction.disabled = generating;
    pptxAction.disabled = htmlAction.disabled = generating || exporting;
    fallback.textContent = generating ? "正在生成…" : "用本地数据生成基础大纲";
  }

  function selectSlide(index: number): void {
    selected = Math.min(slides.length - 1, Math.max(0, index));
    const data = slides[selected];
    editorTitle.textContent = "编辑第 " + (selected + 1) + " 页";
    titleField.value = data.title;
    subtitleField.value = data.subtitle;
    layoutField.value = data.layout;
    bulletsField.value = data.bullets.join("\n");
    renderSlides();
  }

  function renderSlides(): void {
    draftChanged();
    themeButtons.forEach((button, index) => button.setAttribute("aria-pressed", String(THEMES[index].key === theme)));
    pageCounter.textContent = "第 " + (selected + 1) + " / " + slides.length + " 页";
    center.replaceChildren(renderSlide(slides[selected], theme, selected, slides.length, isDemo));
    const focused = strip.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.slideIndex : null;
    const thumbnails = slides.map((data, index) => {
      const cell = studioEl("div", "ppt-thumbnail-cell");
      const button = studioButton("", () => selectSlide(index), "ppt-thumbnail");
      button.dataset.slideIndex = String(index);
      button.setAttribute("aria-label", "第 " + (index + 1) + " 页：" + (data.title || "未命名幻灯片"));
      button.setAttribute("aria-pressed", String(index === selected));
      const preview = renderSlide(data, theme, index, slides.length, isDemo);
      preview.inert = true;
      preview.setAttribute("aria-hidden", "true");
      button.append(preview);
      cell.append(button);
      if (slides.length > 1 && data.layout !== "cover") {
        const remove = studioButton("", () => {
          if (generating) return;
          slides.splice(index, 1);
          edited = true;
          selectSlide(index < selected ? selected - 1 : selected);
          strip.querySelector<HTMLButtonElement>('[data-slide-index="' + selected + '"]')?.focus();
        }, "ppt-remove-slide");
        remove.setAttribute("aria-label", "删除第 " + (index + 1) + " 页");
        remove.title = "删除本页";
        remove.append(icon(X, 12));
        cell.append(remove);
      }
      return cell;
    });
    strip.replaceChildren(...thumbnails);
    if (focused !== null && /^\d+$/.test(focused ?? "")) {
      strip.querySelector<HTMLButtonElement>('[data-slide-index="' + focused + '"]')?.focus({ preventScroll: true });
    }
    const active = strip.querySelector<HTMLElement>(".ppt-thumbnail[aria-pressed=true]");
    if (active) {
      const item = active.getBoundingClientRect();
      const region = strip.getBoundingClientRect();
      if (item.right > region.right) strip.scrollLeft += item.right - region.right;
      else if (item.left < region.left) strip.scrollLeft += item.left - region.left;
    }
  }

  function markEdited(): void {
    edited = true;
    renderSlides();
  }

  async function openContext(nextScenario: PptScenario, context: { sessionId?: number | null; range?: AnalyticsRange } = {}): Promise<void> {
    const revision = ++selectionRevision;
    const nextId = context.sessionId === undefined ? sessionId : context.sessionId;
    if (generating) { updateTicketOptions(); return; }
    if (nextScenario === scenario && (scenario !== "8d" || nextId === sessionId)) {
      if (context.range) range = context.range;
      syncControls();
      return;
    }
    updateTicketOptions();
    if (edited && !await opts.confirmReplace("切换大纲场景或关联工单会替换当前幻灯片。")) return;
    if (revision !== selectionRevision || generating) return;
    scenario = nextScenario;
    if (context.range) range = context.range;
    sessionId = nextId;
    selectedTicket = tickets.find(item => item.id === sessionId) ?? null;
    if (!selectedTicket && sessionId !== null) {
      selectedTicket = { id: sessionId, title: "工单 #" + sessionId };
    }
    updateTicketOptions();
    edited = false;
    isDemo = false;
    slides = [slide("cover", scenarioTitle(scenario))];
    status.textContent = "";
    setWarnings([]);
    syncControls();
    selectSlide(0);
  }

  async function generate(): Promise<void> {
    if (generating) return;
    if (scenario === "training" && !opts.getPack()) {
      status.textContent = "请先在系统设置中加载资源包，再生成培训大纲。";
      return;
    }
    if (edited && !await opts.confirmReplace("生成大纲会覆盖当前幻灯片的手工修改。")) return;
    if (generating) return;
    generating = true;
    status.textContent = "正在读取本地资料…";
    syncControls();
    try {
      const result = await localOutline(scenario, range, sessionId, opts.getPack());
      slides = result.slides;
      isDemo = result.demo;
      edited = false;
      setWarnings(result.warnings);
      status.textContent = "已从本地资料生成基础大纲。";
      selectSlide(0);
    } catch (err) {
      status.textContent = "未能生成基础大纲：" + (err instanceof Error ? err.message : String(err));
    } finally {
      generating = false;
      syncControls();
    }
  }

  async function exportCurrent(format: PptExportFormat): Promise<void> {
    if (exporting || generating) return;
    const title = slides[0].title.trim() || scenarioTitle(scenario);
    exporting = true;
    syncControls();
    try {
      const sent = JSON.stringify([theme, slides]);
      feedback.show(await exportPpt({ title, theme, is_demo: isDemo, slides }, format, localIsoNow()));
      if (sent === JSON.stringify([theme, slides])) { edited = false; draftChanged(); }
    } catch (err) {
      showToast("导出演示文稿失败：" + String(err), "error");
    } finally {
      exporting = false;
      syncControls();
    }
  }

  function renderPresentation(): void {
    presentationStage.replaceChildren(renderSlide(slides[presentingIndex], theme, presentingIndex, slides.length, isDemo));
    position.textContent = (presentingIndex + 1) + " / " + slides.length;
    prev.disabled = presentingIndex === 0;
    next.disabled = presentingIndex === slides.length - 1;
  }

  function step(direction: number): void {
    presentingIndex = Math.max(0, Math.min(slides.length - 1, presentingIndex + direction));
    renderPresentation();
  }

  function present(): void {
    if (show.open) return;
    presentingIndex = selected;
    renderPresentation();
    show.showModal();
    close.focus();
    void show.requestFullscreen?.().catch(() => { /* WebView 可用全窗口放映层。 */ });
  }

  show.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault();
      show.close();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight" || event.key === " ") {
      event.preventDefault();
      step(event.key === "ArrowLeft" ? -1 : 1);
    }
  });
  document.addEventListener("fullscreenchange", () => {
    if (show.open && !document.fullscreenElement) show.close();
  });
  show.addEventListener("close", () => {
    if (document.fullscreenElement === show) void document.exitFullscreen().catch(() => undefined);
    presentAction.focus();
  });

  updateTicketOptions();
  syncControls();
  selectSlide(0);
  return {
    element, actions, feedback: feedback.element, openContext,
    isDirty: () => edited,
    async applyExternal(id: number, recordId: number, title: string, pages: PptSlideDto[]): Promise<void> {
      if (edited || generating || exporting) throw new Error("演示文稿正在编辑，请先处理已有草稿");
      const revision = ++selectionRevision;
      const data = await readStudioTicket(id, recordId, opts.getPack());
      if (revision !== selectionRevision || edited || generating || exporting) throw new Error("演示文稿已切换或有未保存修改");
      sessionId = id;
      selectedTicket = data.detail.session;
      scenario = "8d";
      slides = pages.map(page => ({ layout: page.layout ?? "bullets", title: page.title,
        subtitle: page.subtitle ?? "", meta: page.meta ?? "", bullets: page.bullets ?? [] }));
      if (slides[0].layout !== "cover" && slides[0].title !== title) slides.unshift(slide("cover", title));
      isDemo = data.demo;
      edited = true;
      updateTicketOptions();
      setWarnings(data.warnings);
      status.textContent = "MCP 草稿 · 请核对内容后再导出";
      syncControls();
      selectSlide(0);
    },
    updateTickets(items: SessionSummary[]): void {
      tickets = items;
      selectedTicket = tickets.find(item => item.id === sessionId) ?? selectedTicket;
      updateTicketOptions();
    },
  };
}
