/**
 * 统一的出处页码格式化工具
 *
 * 格式规则：
 * - 两种页码都有：
 *   - 单页：`第 {print} 页（PDF 第 {page} 页）`
 *   - 跨页：`第 {a}–{b} 页（PDF 第 {c}–{d} 页）`
 * - 只有 PDF 页序：
 *   - 单页：`PDF 第 {page} 页`
 *   - 跨页：`PDF 第 {c}–{d} 页`
 * - 只有印刷页码（容错）：
 *   - 单页：`第 {print} 页`
 *   - 跨页：`第 {a}–{b} 页`
 * - 都没有：返回 null
 */
export function formatPageLabel(
  pageStart?: number | null,
  pageEnd?: number | null,
  printStart?: number | null,
  printEnd?: number | null
): string | null {
  const hasPrint = printStart != null;
  const hasPdf = pageStart != null;

  if (!hasPrint && !hasPdf) {
    return null;
  }

  const printPart = hasPrint
    ? printEnd != null && printEnd !== printStart
      ? `第 ${printStart}–${printEnd} 页`
      : `第 ${printStart} 页`
    : null;

  const pdfPart = hasPdf
    ? pageEnd != null && pageEnd !== pageStart
      ? `PDF 第 ${pageStart}–${pageEnd} 页`
      : `PDF 第 ${pageStart} 页`
    : null;

  if (printPart && pdfPart) {
    return `${printPart}（${pdfPart}）`;
  }

  return printPart || pdfPart;
}
