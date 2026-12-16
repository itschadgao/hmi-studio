import { sectionName } from './sectionTitle';
import { renderPreview } from "./referencePreview";
import { Search, icon } from "./icons";
import { referenceType, searchReferences } from "./materialSearch";
import { createNativeSelect, replaceSelectOptions } from "./nativeSelect";
import { lineLabel, sourceLabel } from "./packSource";
import { formatPageLabel } from "./pageLabel";
import { createProductFilter } from "./faultCodeProductFilter";
import type { ChunkHit, DocumentInfo, PackInfoDto, PackLine } from "./types";
import "./styles/quick-fulltext.css";

const RESULT_LIMIT = 50;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createQuickFulltext(openText: (hit: ChunkHit, query: string) => void) {
  let revision = 0;
  let hasDocuments = false;
  let invalidSeries = false;
  let invalidProduct = false;
  let scopeDocs: readonly DocumentInfo[] = [];
  const element = el("section", "qk-pane qk-fulltext");
  element.setAttribute("role", "tabpanel");
  element.setAttribute("aria-label", "资料全文");
  const form = el("form", "qk-bar qk-fulltext-form");
  const search = el("label", "qk-search");
  const input = el("input");
  input.type = "search";
  input.placeholder = "输入代码、功能块或关键词";
  input.setAttribute("aria-label", "搜索资料全文");
  search.append(icon(Search, 14), input);
  const series = createNativeSelect("select qk-fulltext-series");
  series.setAttribute("aria-label", "资料全文系列");
  replaceSelectOptions(series, new Option("全部系列", ""));
  const submit = el("button", "qk-btn qk-btn-primary", "搜索");
  submit.type = "submit";
  form.append(search, series, submit);
  const products = createProductFilter("资料全文产品类型", () => {
    invalidSeries = invalidProduct = false;
    setSeriesOptions(false);
    void load();
  });

  const status = el("p", "qk-fulltext-status");
  status.setAttribute("role", "status");
  const results = el("ul", "qk-fulltext-results");
  results.setAttribute("aria-label", "资料全文搜索结果");
  element.append(products.element, form, status, results);

  function clear(message = ""): void {
    revision++;
    results.replaceChildren();
    status.textContent = message;
  }

  function resultRow(hit: ChunkHit, query: string): HTMLElement {
    const row = el("li", "qk-fulltext-result");
    const header = el("header", "qk-fulltext-head");
    const caption = el("div");
    const title = el("h3", "", hit.document_title);
    const pages = formatPageLabel(hit.page_start, hit.page_end, hit.print_page_start, hit.print_page_end);
    const metadata = [referenceType(hit.doc_type), hit.product_series, hit.doc_version,
      pages, sourceLabel(hit.pack_source), sectionName(hit.section, hit.text)].filter(Boolean).join(" · ");
    caption.append(title, el("p", "qk-fulltext-meta", metadata));
    const button = el("button", "qk-btn", "查看原文");
    button.type = "button";
    button.addEventListener("click", () => openText(hit, query));
    header.append(caption, button);
    const excerpt = el("p", "qk-fulltext-excerpt");
    renderPreview(excerpt, hit.text, query);
    row.append(header, excerpt);
    return row;
  }

  async function load(): Promise<void> {
    const query = input.value.trim();
    const line = products.line();
    if (invalidProduct) { clear("原选产品类型不在当前范围。按搜索改查当前产品范围。"); return; }
    if (!hasDocuments) { clear("当前产品范围内没有可检索的资料。请选择有资料的产品线。"); return; }
    if (invalidSeries) { clear("原选系列不在当前产品范围。请选择系列，或按搜索查询全部系列。"); return; }
    if (!query) { clear("输入代码、功能块或关键词后搜索。"); return; }
    clear("正在搜索资料全文…");
    const current = revision;
    try {
      const found = await (line ? searchReferences(query, series.value || null, RESULT_LIMIT, line)
        : searchReferences(query, series.value || null, RESULT_LIMIT));
      if (current !== revision) return;
      const hits = line ? found.filter(hit => hit.pack_source?.line === line) : found;
      if (!hits.length) {
        const scope = line ? lineLabel(line) : "当前产品范围";
        status.textContent = series.value ? `${scope}中的所选系列没有匹配的原文。可更换关键词或改查全部系列。`
          : `${scope}内没有匹配的原文。可更换关键词或检查产品范围。`;
        return;
      }
      status.textContent = hits.length === RESULT_LIMIT ? `显示前 ${RESULT_LIMIT} 条原文。可指定系列缩小范围。` : `找到 ${hits.length} 条原文`;
      results.replaceChildren(...hits.map(hit => resultRow(hit, query)));
      results.scrollTop = 0;
    } catch (err) {
      if (current !== revision) return;
      status.textContent = "搜索资料全文失败：" + (err instanceof Error ? err.message : String(err));
    }
  }

  input.addEventListener("input", () => {
    if (!hasDocuments) return;
    clear(input.value.trim() ? "按回车或点击搜索。" : "输入代码、功能块或关键词后搜索。");
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    invalidSeries = invalidProduct = false;
    void load();
  });
  series.addEventListener("change", () => { invalidSeries = invalidProduct = false; void load(); });

  function setSeriesOptions(reportInvalid: boolean): void {
    const line = products.line();
    const searchable = scopeDocs.filter(doc => doc.chunk_count > 0 && doc.doc_type !== "case" && doc.doc_type !== "note"
      && (!line || doc.pack_source?.line === line));
    const options = [...new Set(searchable.flatMap(doc => doc.product_series ? [doc.product_series] : []))];
    const previous = series.value;
    replaceSelectOptions(series, new Option("全部系列", ""), ...options.map(option => new Option(option, option)));
    if (previous && options.includes(previous)) series.value = previous;
    else if (previous && reportInvalid) invalidSeries = true;
    hasDocuments = searchable.length > 0;
    input.disabled = submit.disabled = !hasDocuments;
    series.disabled = !options.length;
  }

  function setScope(pack: PackInfoDto | null, docs: readonly DocumentInfo[]): void {
    clear();
    scopeDocs = docs;
    const previous = products.line();
    products.setScope(pack, docs);
    if (previous && previous !== products.line()) invalidProduct = true;
    setSeriesOptions(true);
  }

  function prefill(query: string, productSeries: string | null, line: PackLine | null): void {
    invalidProduct = !products.select(line);
    setSeriesOptions(false);
    const value = productSeries ?? "";
    const matches = Array.from(series.options).some(option => option.value === value);
    invalidSeries = !!productSeries && !matches;
    input.value = query;
    series.value = matches ? value : "";
    clear();
  }

  return { element, setScope, prefill, load, clear, focus: () => input.focus() };
}
