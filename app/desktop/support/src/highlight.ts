// 关键词高亮模块（纯函数，遵循 TSKB_FORMAT 分词规则与字符级归一化）

export interface TextSegment {
  text: string;
  hit: boolean;
}

/**
 * 单字符全角转半角与 ASCII 大写转小写
 * 保持逐字符映射（长度严格保持不变，使得索引与原文本 1:1 对应）
 */
function normalizeChar(ch: string): string {
  const code = ch.charCodeAt(0);
  // 全角 ASCII (U+FF01–U+FF5E) -> 半角 (减 0xFEE0)
  if (code >= 0xff01 && code <= 0xff5e) {
    const halfCode = code - 0xfee0;
    if (halfCode >= 65 && halfCode <= 90) {
      return String.fromCharCode(halfCode + 32);
    }
    return String.fromCharCode(halfCode);
  }
  // 全角空格 U+3000 -> 半角空格 U+0020
  if (code === 0x3000) {
    return " ";
  }
  // ASCII 大写 A-Z -> 小写 a-z
  if (code >= 65 && code <= 90) {
    return String.fromCharCode(code + 32);
  }
  return ch;
}

/**
 * 对整段文本逐字符归一化，返回与原文本长度完全相同的字符串
 */
export function normalizeText(text: string): string {
  let result = "";
  for (let i = 0; i < text.length; i++) {
    result += normalizeChar(text[i]);
  }
  return result;
}

/**
 * 判断字符编码是否为 ASCII 字母或数字 [a-z0-9]
 */
function isAsciiAlphanumeric(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 97 && code <= 122);
}

/**
 * 判断字符编码是否为 CJK 统一表意字符
 * U+3400–U+4DBF, U+4E00–U+9FFF, U+F900–U+FAFF
 */
function isCjk(code: number): boolean {
  return (
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff)
  );
}

/**
 * 从查询词中提取参与高亮的关键词：
 * - 连续 [a-z0-9]，长度至少 2
 * - 连续 CJK 字符，切成重叠的二字词；只有 1 个字的段不参与高亮
 * - 其他字符只起分隔作用
 */
export function extractHighlightKeywords(query: string): string[] {
  const normQuery = normalizeText(query);
  const keywords: string[] = [];
  const seen = new Set<string>();

  let i = 0;
  while (i < normQuery.length) {
    const code = normQuery.charCodeAt(i);

    if (isAsciiAlphanumeric(code)) {
      const start = i;
      while (i < normQuery.length && isAsciiAlphanumeric(normQuery.charCodeAt(i))) {
        i++;
      }
      const token = normQuery.slice(start, i);
      if (token.length >= 2 && !seen.has(token)) {
        seen.add(token);
        keywords.push(token);
      }
    } else if (isCjk(code)) {
      const start = i;
      while (i < normQuery.length && isCjk(normQuery.charCodeAt(i))) {
        i++;
      }
      const cjkLen = i - start;
      if (cjkLen >= 2) {
        for (let j = start; j <= i - 2; j++) {
          const bigram = normQuery.slice(j, j + 2);
          if (!seen.has(bigram)) {
            seen.add(bigram);
            keywords.push(bigram);
          }
        }
      }
    } else {
      i++;
    }
  }

  return keywords;
}

/**
 * 纯函数：将文本按高亮关键词切分为普通片段与高亮片段
 * 不使用正则表达式，避免正则特殊字符解析错误
 */
export function highlightSegments(text: string, query: string): TextSegment[] {
  if (!text) {
    return [];
  }
  if (!query || !query.trim()) {
    return [{ text, hit: false }];
  }

  const keywords = extractHighlightKeywords(query);
  if (keywords.length === 0) {
    return [{ text, hit: false }];
  }

  const normText = normalizeText(text);

  // 收集所有关键词在归一化正文中的出现区间 [start, end)
  const intervals: [number, number][] = [];
  for (const kw of keywords) {
    let pos = normText.indexOf(kw, 0);
    while (pos !== -1) {
      intervals.push([pos, pos + kw.length]);
      pos = normText.indexOf(kw, pos + 1);
    }
  }

  if (intervals.length === 0) {
    return [{ text, hit: false }];
  }

  // 按起始索引升序排序
  intervals.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  // 合并重叠或相邻的区间
  const merged: [number, number][] = [];
  for (const [start, end] of intervals) {
    if (merged.length === 0) {
      merged.push([start, end]);
    } else {
      const last = merged[merged.length - 1];
      if (start <= last[1]) {
        last[1] = Math.max(last[1], end);
      } else {
        merged.push([start, end]);
      }
    }
  }

  // 切割原文本（利用归一化文本与原文本 1:1 的位置映射）
  const segments: TextSegment[] = [];
  let curr = 0;
  for (const [start, end] of merged) {
    if (start > curr) {
      segments.push({ text: text.slice(curr, start), hit: false });
    }
    segments.push({ text: text.slice(start, end), hit: true });
    curr = end;
  }

  if (curr < text.length) {
    segments.push({ text: text.slice(curr), hit: false });
  }

  return segments;
}

/**
 * 纯 DOM 渲染函数：将高亮片段渲染到指定容器中
 * hit 片段使用 <mark class="kw-highlight"> 包裹
 */
export function renderHighlightedText(container: HTMLElement, text: string, query: string): void {
  container.textContent = "";
  const segments = highlightSegments(text, query);
  for (const seg of segments) {
    if (seg.hit) {
      const mark = document.createElement("mark");
      mark.className = "kw-highlight";
      mark.textContent = seg.text;
      container.appendChild(mark);
    } else {
      container.appendChild(document.createTextNode(seg.text));
    }
  }
}
