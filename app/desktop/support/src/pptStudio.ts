import { createActionMenu } from "./actionMenu";
import { exportPpt, listProjects } from "./api";
import { draftChanged } from "./host";
import { icon } from "./icons";
import { Download, Play, Plus, X } from "./lucide";
import { createNativeSelect, replaceSelectOptions } from "./nativeSelect";
import { localOutline, RANGES, SCENARIOS, slide } from "./pptOutlines";
import { renderSlide } from "./slideView";
import { createExportFeedback, studioButton, studioEl, studioField, updateStudioTickets, type StudioOptions } from "./studioKit";
import { localIsoNow } from "./time";
import { showToast } from "./ui";
import type { AnalyticsRange, PptExportFormat, PptScenario, PptSlideDto, PptSlideLayout, PptTheme, SessionSummary } from "./types";

const THEMES = [
  { key: "cobalt", label: "钴蓝" },
  { key: "dark", label: "深色" },
  { key: "paper", label: "纸白" },
] as const;
const LAYOUTS: Record<PptSlideLayout, [name: string, hint: string]> = {
  cover: ["封面", "封面一般只写标题和副标题。"],
  section: ["过渡页", "只写标题和副标题，用来分隔章节或收尾。"],
  bullets: ["要点", "每行一条。"],
  metrics: ["指标", "每行一项，写成「名称 | 数值」。"],
  table: ["表格", "每行一条，用竖线分列，第一行是表头。例如「措施 | 负责人 | 日期」。"],
  chart: ["条形图", "每行一项，写成「名称 | 数值」，最多 12 项。"],
  steps: ["步骤", "每行一步，写成「步骤 | 说明」。"],
  compare: ["左右对比", "用单独一行 --- 分开左右两栏，每栏第一行写「# 栏标题」。"],
};
const spec = (scenario: PptScenario) => SCENARIOS.find(item => item.key === scenario)!;

export interface PptContext { sessionId?: number | null; range?: AnalyticsRange; siteId?: number | null }

export function createPptStudio(opts: StudioOptions) {
  const element = studioEl("section", "doc-studio ppt-studio");
  element.setAttribute("aria-label", "PPT 编辑");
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
  themeGroup.setAttribute("aria-label", "配色");
  const presentAction = studioButton("全屏演示", present);
  presentAction.prepend(icon(Play, 15));
  stageTop.append(pageCounter, themeGroup, presentAction);
  stage.append(stageTop, center, strip);
  element.append(sidebar, stage);

  let scenario: PptScenario = "monthly";
  let opened = false;
  let range: AnalyticsRange = "30d";
  let siteId: number | null = null;
  let sessionId: number | null = null;
  let tickets: SessionSummary[] = [];
  let theme: PptTheme = "cobalt";
  let slides: PptSlideDto[] = [slide("cover", "")];
  let selected = 0;
  let isDemo = false;
  let edited = false;
  let generating = false;
  let exporting = false;
  let presentingIndex = 0;

  const themeButtons = THEMES.map(item => studioButton(item.label, () => {
    if (item.key !== theme) edited = true;
    theme = item.key;
    renderSlides();
  }, "studio-segment"));
  themeGroup.append(...themeButtons);

  const rangeSelect = createNativeSelect();
  replaceSelectOptions(rangeSelect, ...Object.entries(RANGES).map(([key, label]) => new Option(label, key)));
  const siteSelect = createNativeSelect();
  const ticketSelect = createNativeSelect();
  const sources = {
    range: studioField("统计时间", rangeSelect),
    site: studioField("现场", siteSelect),
    ticket: studioField("内容来自工单", ticketSelect),
    pack: studioEl("p", "studio-notice", "内容取自已加载的资源包和本机故障记录。"),
  };
  rangeSelect.addEventListener("change", () => { void open(scenario, { range: rangeSelect.value as AnalyticsRange }); });
  siteSelect.addEventListener("change", () => { void open(scenario, { siteId: siteSelect.value ? Number(siteSelect.value) : null }); });
  ticketSelect.addEventListener("change", () => { void open(scenario, { sessionId: ticketSelect.value ? Number(ticketSelect.value) : null }); });
  const regenerate = studioButton("重新生成", () => { void generate({}); }, "btn btn-ghost");
  const status = studioEl("p", "studio-notice");
  status.setAttribute("role", "status");
  const warnings = studioEl("ul", "studio-warnings");
  warnings.hidden = true;
  warnings.setAttribute("aria-label", "大纲核对提示");

  const titleField = studioEl("input", "input");
  titleField.name = "ppt-title";
  const subtitleField = studioEl("input", "input");
  subtitleField.name = "ppt-subtitle";
  const layoutField = createNativeSelect();
  layoutField.name = "ppt-layout";
  replaceSelectOptions(layoutField, ...Object.entries(LAYOUTS).map(([key, [label]]) => new Option(label, key)));
  const bulletsField = studioEl("textarea", "textarea");
  bulletsField.name = "ppt-bullets";
  bulletsField.rows = 8;
  const layoutHint = studioEl("small", "studio-hint");
  const contentField = studioField("内容", bulletsField);
  contentField.append(layoutHint);
  const editorTitle = studioEl("h2", "studio-control-title");
  const pageActions = studioEl("div", "ppt-page-actions");
  pageActions.setAttribute("role", "group");
  pageActions.setAttribute("aria-label", "页面操作");
  const change = (run: () => number) => () => { edited = true; selectSlide(run()); };
  const move = (step: number) => change(() => {
    slides.splice(selected + step, 0, ...slides.splice(selected, 1));
    return selected + step;
  });
  const add = studioButton("新增", change(() => { slides.splice(selected + 1, 0, slide("bullets", "")); return selected + 1; }), "btn");
  add.addEventListener("click", () => titleField.focus());
  add.prepend(icon(Plus, 14));
  const copy = studioButton("复制", change(() => { slides.splice(selected + 1, 0, structuredClone(slides[selected])); return selected + 1; }), "btn");
  const before = studioButton("前移", move(-1), "btn");
  const after = studioButton("后移", move(1), "btn");
  const remove = studioButton("删除", change(() => { slides.splice(selected, 1); return selected; }), "btn");
  pageActions.append(add, copy, before, after, remove);
  const editor = studioEl("div", "ppt-editor");
  editor.append(editorTitle, pageActions, studioField("标题", titleField), studioField("副标题", subtitleField),
    studioField("版式", layoutField), contentField);
  titleField.addEventListener("input", () => { slides[selected].title = titleField.value; markEdited(); });
  subtitleField.addEventListener("input", () => { slides[selected].subtitle = subtitleField.value; markEdited(); });
  layoutField.addEventListener("change", () => { slides[selected].layout = layoutField.value as PptSlideLayout; showHint(); markEdited(); });
  bulletsField.addEventListener("input", () => {
    slides[selected].bullets = bulletsField.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    markEdited();
  });
  sidebar.append(...Object.values(sources), regenerate, status, warnings, editor);

  const feedback = createExportFeedback();
  const actions = studioEl("div", "studio-actions");
  const primary = studioButton("导出 PPT", () => { void exportCurrent("pptx"); }, "btn btn-primary");
  primary.prepend(icon(Download, 15));
  actions.append(createActionMenu("其他格式", [
    { label: "离线网页演示", run: () => { void exportCurrent("html"); } },
  ]), primary);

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

  function syncControls(): void {
    const { source } = spec(scenario);
    for (const [key, field] of Object.entries(sources)) field.hidden = key !== source;
    rangeSelect.value = range;
    siteSelect.value = siteId === null ? "" : String(siteId);
    const ticket = tickets.find(item => item.id === sessionId) ?? (sessionId === null ? null : { id: sessionId, title: "" });
    updateStudioTickets(ticketSelect, tickets, ticket, "不带入，空白框架");
    sidebar.inert = generating;
    presentAction.disabled = generating;
    primary.disabled = generating || exporting;
  }

  function showHint(): void {
    const { layout, bullets } = slides[selected];
    layoutHint.textContent = LAYOUTS[layout][1];
    // 封面和过渡页只有标题。已有正文时仍显示，避免内容看不见却被导出。
    contentField.hidden = (layout === "cover" || layout === "section") && !bullets.length;
  }

  function selectSlide(index: number): void {
    selected = Math.min(slides.length - 1, Math.max(0, index));
    const data = slides[selected];
    editorTitle.textContent = "第 " + (selected + 1) + " 页";
    titleField.value = data.title;
    subtitleField.value = data.subtitle;
    layoutField.value = data.layout;
    bulletsField.value = data.bullets.join("\n");
    showHint();
    before.disabled = selected === 0;
    after.disabled = selected === slides.length - 1;
    remove.disabled = slides.length === 1;
    renderSlides();
  }

  const deckTitle = () => slides[0].title.trim() || spec(scenario).title;

  function renderSlides(): void {
    draftChanged();
    themeButtons.forEach((button, index) => button.setAttribute("aria-pressed", String(THEMES[index].key === theme)));
    pageCounter.textContent = "第 " + (selected + 1) + " / " + slides.length + " 页";
    center.replaceChildren(renderSlide(slides[selected], deckTitle(), theme, selected, slides.length, isDemo));
    const focused = strip.contains(document.activeElement);
    strip.replaceChildren(...slides.map((data, index) => {
      const button = studioButton("", () => selectSlide(index), "ppt-thumbnail");
      button.setAttribute("aria-label", "第 " + (index + 1) + " 页：" + (data.title || "未命名幻灯片"));
      button.setAttribute("aria-pressed", String(index === selected));
      const preview = renderSlide(data, deckTitle(), theme, index, slides.length, isDemo);
      preview.inert = true;
      preview.setAttribute("aria-hidden", "true");
      button.append(preview);
      return button;
    }));
    const active = strip.children[selected] as HTMLElement;
    if (focused) active.focus({ preventScroll: true });
    const item = active.getBoundingClientRect();
    const region = strip.getBoundingClientRect();
    if (item.right > region.right) strip.scrollLeft += item.right - region.right;
    else if (item.left < region.left) strip.scrollLeft += item.left - region.left;
  }

  function markEdited(): void {
    edited = true;
    renderSlides();
  }

  async function updateSites(): Promise<void> {
    const sites = await listProjects().catch(() => []);
    replaceSelectOptions(siteSelect, new Option(sites.length ? "请选择现场" : "还没有现场档案", ""),
      ...sites.map(item => new Option(item.name, String(item.id))));
    if (!sites.some(item => item.id === siteId)) siteId = sites[0]?.id ?? null;
  }

  /** 打开一种演示文稿。返回 false 表示用户选择保留现有草稿。 */
  async function open(next: PptScenario, context: PptContext = {}): Promise<boolean> {
    const same = opened && next === scenario && (context.sessionId === undefined || context.sessionId === sessionId)
      && (context.range === undefined || context.range === range) && (context.siteId === undefined || context.siteId === siteId);
    if (same && edited) return true;
    return await generate(context, next);
  }

  async function generate(context: PptContext, next = scenario): Promise<boolean> {
    if (generating) return false;
    if (edited && !await opts.confirmReplace("当前演示文稿还没有导出，重新生成会替换它。")) {
      syncControls();
      return false;
    }
    if (generating) return false;
    generating = true;
    feedback.clear();
    scenario = next;
    if (context.range) range = context.range;
    if (context.siteId !== undefined) siteId = context.siteId;
    if (context.sessionId !== undefined) sessionId = context.sessionId;
    status.textContent = "正在读取本机资料…";
    setWarnings([]);
    try {
      if (spec(scenario).source === "site") await updateSites();
      syncControls();
      const result = await localOutline(scenario, { range, siteId, sessionId, pack: opts.getPack() });
      slides = result.slides;
      isDemo = result.demo;
      setWarnings(result.warnings);
      status.textContent = "";
    } catch (err) {
      slides = [slide("cover", spec(scenario).title)];
      isDemo = false;
      status.textContent = err instanceof Error ? err.message : String(err);
    } finally {
      opened = true;
      edited = generating = false;
      sidebar.scrollTop = 0;
      syncControls();
      selectSlide(0);
    }
    return true;
  }

  function setWarnings(items: string[]): void {
    warnings.replaceChildren(...items.map(item => studioEl("li", "", item)));
    warnings.hidden = !items.length;
  }

  async function exportCurrent(format: PptExportFormat): Promise<void> {
    if (exporting || generating) return;
    exporting = true;
    syncControls();
    try {
      const sent = JSON.stringify([theme, slides]);
      feedback.show(await exportPpt({ title: deckTitle(), theme, is_demo: isDemo, slides }, format, localIsoNow()));
      if (sent === JSON.stringify([theme, slides])) { edited = false; draftChanged(); }
    } catch (err) {
      showToast("导出演示文稿失败：" + String(err), "error");
    } finally {
      exporting = false;
      syncControls();
    }
  }

  function renderPresentation(): void {
    presentationStage.replaceChildren(renderSlide(slides[presentingIndex], deckTitle(), theme, presentingIndex, slides.length, isDemo));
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

  syncControls();
  selectSlide(0);
  return {
    element, actions, feedback, open,
    isDirty: () => edited,
    current: () => opened ? { name: spec(scenario).name, title: deckTitle(), dirty: edited } : null,
    updateTickets(items: SessionSummary[]): void { tickets = items; syncControls(); },
  };
}
