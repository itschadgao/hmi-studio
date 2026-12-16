//! 资源包分词与故障码规范化模块
//!
//! 规则参见 `docs/TSKB_FORMAT.md` 第 4 节：
//! 1. 全角转半角：U+FF01–U+FF5E 减去 0xFEE0；U+3000（全角空格）转成 U+0020。
//! 2. 大写转小写：只转 ASCII 的 A–Z。
//! 3. 按字符分类扫描：
//!    - ASCII 词字符：[a-z0-9]。连续的词字符组成一段，整段作为一个词。
//!    - CJK 字符：U+3400–U+4DBF、U+4E00–U+9FFF、U+F900–U+FAFF。连续的 CJK 字符组成一段：
//!      只有 1 个字时，这个字就是一个词；2 个字及以上时，切成重叠的二字词（ABCD → AB BC CD）。
//!    - 其他字符：包括标点、空白、其他文字和符号，都只起分隔作用，不产生词。
//! 4. 输出：按原文顺序排列的词列表。存入 chunks.tokens 时用单个空格连接。
//!
//! `normalize_code(code)`：先做第 1、2 步，再删掉所有不属于 [a-z0-9] 的字符。例如 `E.OC1` → `eoc1`。

/// 对单个字符执行规范化处理：
/// 1. 全角字符（U+FF01–U+FF5E）转为半角（减去 0xFEE0）；全角空格（U+3000）转为半角空格（U+0020）。
/// 2. ASCII 大写字符（A–Z）转换为小写。
#[inline]
fn normalize_char(c: char) -> char {
    let c = match c {
        '\u{FF01}'..='\u{FF5E}' => char::from_u32(c as u32 - 0xFEE0).unwrap_or(c),
        '\u{3000}' => ' ',
        _ => c,
    };
    c.to_ascii_lowercase()
}

/// 判断字符是否为 ASCII 词字符：[a-z0-9]
#[inline]
fn is_ascii_word(c: char) -> bool {
    matches!(c, 'a'..='z' | '0'..='9')
}

/// 判断字符是否为 CJK 汉字字符
/// 覆盖范围：
/// - U+3400–U+4DBF（CJK Unified Ideographs Extension A）
/// - U+4E00–U+9FFF（CJK Unified Ideographs）
/// - U+F900–U+FAFF（CJK Compatibility Ideographs）
#[inline]
fn is_cjk(c: char) -> bool {
    matches!(
        c,
        '\u{3400}'..='\u{4DBF}' | '\u{4E00}'..='\u{9FFF}' | '\u{F900}'..='\u{FAFF}'
    )
}

/// 将 CJK 字符缓冲区冲刷为分词结果：
/// - 只有 1 个字时，该字单独作为一个词；
/// - 2 个字及以上时，切为重叠二字词（bigram）。
fn flush_cjk(buffer: &mut Vec<char>, tokens: &mut Vec<String>) {
    if buffer.is_empty() {
        return;
    }
    if buffer.len() == 1 {
        tokens.push(buffer[0].to_string());
    } else {
        for window in buffer.windows(2) {
            tokens.push(window.iter().collect());
        }
    }
    buffer.clear();
}

/// 将 ASCII 词字符缓冲区冲刷为分词结果
fn flush_ascii(buffer: &mut String, tokens: &mut Vec<String>) {
    if !buffer.is_empty() {
        tokens.push(std::mem::take(buffer));
    }
}

/// 对文本进行分词处理
///
/// 按照 `docs/TSKB_FORMAT.md` 第 4 节规范执行分词，返回词切片列表。
pub fn tokenize(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cjk_buffer = Vec::new();
    let mut ascii_buffer = String::new();

    for raw_char in text.chars() {
        let c = normalize_char(raw_char);
        if is_cjk(c) {
            flush_ascii(&mut ascii_buffer, &mut tokens);
            cjk_buffer.push(c);
        } else if is_ascii_word(c) {
            flush_cjk(&mut cjk_buffer, &mut tokens);
            ascii_buffer.push(c);
        } else {
            flush_cjk(&mut cjk_buffer, &mut tokens);
            flush_ascii(&mut ascii_buffer, &mut tokens);
        }
    }

    flush_cjk(&mut cjk_buffer, &mut tokens);
    flush_ascii(&mut ascii_buffer, &mut tokens);

    tokens
}

/// 对故障代码进行规范化
///
/// 先执行全角转半角、大写转小写，再过滤移除非 [a-z0-9] 字符。例如 `E.OC1` -> `eoc1`。
pub fn normalize_code(code: &str) -> String {
    code.chars()
        .map(normalize_char)
        .filter(|&c| is_ascii_word(c))
        .collect()
}

fn normalize_literal(text: &str) -> String {
    text.chars()
        .map(|c| match normalize_char(c) {
            '‐' | '‑' | '‒' | '–' | '−' => '-',
            c => c,
        })
        .collect()
}

pub fn is_exact_identifier(query: &str) -> bool {
    let query = normalize_literal(query.trim());
    let marked = |c: char| matches!(c, '.' | '-' | '_');
    query.starts_with(is_ascii_word)
        && query.ends_with(is_ascii_word)
        && query.chars().all(|c| is_ascii_word(c) || marked(c))
        && !query
            .chars()
            .zip(query.chars().skip(1))
            .any(|(a, b)| marked(a) && marked(b))
}

pub(crate) fn is_compound_identifier(query: &str) -> bool {
    is_exact_identifier(query) && normalize_literal(query).contains(['.', '-', '_'])
}

pub(crate) fn same_identifier(a: &str, b: &str) -> bool {
    normalize_literal(a.trim()) == normalize_literal(b.trim())
}

pub(crate) struct LiteralMatch {
    needle: String,
    identifier: bool,
}

impl LiteralMatch {
    pub(crate) fn new(query: &str) -> Self {
        Self {
            needle: normalize_literal(query.trim()),
            identifier: is_exact_identifier(query),
        }
    }

    pub(crate) fn occurs_in(&self, text: &str) -> bool {
        if self.needle.is_empty() {
            return false;
        }
        let text = normalize_literal(text);
        if !self.identifier {
            return text.contains(&self.needle);
        }
        // An identifier cannot be a prefix or suffix of a longer ASCII code.
        // Standalone sentence punctuation is still allowed.
        fn continued(mut adjacent: impl Iterator<Item = char>) -> bool {
            match adjacent.next() {
                Some(c) if is_ascii_word(c) => true,
                Some('.' | '-' | '_') => adjacent.next().is_some_and(is_ascii_word),
                _ => false,
            }
        }
        text.match_indices(&self.needle).any(|(start, found)| {
            !continued(text[..start].chars().rev())
                && !continued(text[start + found.len()..].chars())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_basic_tokenize() {
        assert_eq!(tokenize(""), Vec::<String>::new());
        assert_eq!(tokenize("流"), vec!["流"]);
        assert_eq!(tokenize("过流"), vec!["过流"]);
        assert_eq!(tokenize("OC1"), vec!["oc1"]);
    }

    #[test]
    fn test_basic_normalize_code() {
        assert_eq!(normalize_code("E.OC1"), "eoc1");
        assert_eq!(normalize_code("Ｅ．ＯＣ１"), "eoc1");
        assert_eq!(normalize_code("Err-07"), "err07");
        assert_eq!(normalize_code(" oc 1 "), "oc1");
    }

    #[test]
    fn technical_literals_require_the_entire_original_identifier() {
        for (query, positive, negative) in [
            (
                "Er01-0",
                "编码 EＲ０１－０：故障。",
                "Er01-00 Er01-0-1 bEr01-0 Er010",
            ),
            ("P00.00", "参数 P00.00。", "P00.000 AP00.00 P00.00-1"),
            (
                "MC_MoveVelocity",
                "调用 MC_MoveVelocity();",
                "MC_MoveVelocityExt MC.MoveVelocity",
            ),
            ("0x603F", "(0x603f).", "X0x603F 0x603FF"),
        ] {
            assert!(is_exact_identifier(query), "{query}");
            let literal = LiteralMatch::new(query);
            assert!(literal.occurs_in(positive), "{query}");
            assert!(!literal.occurs_in(negative), "{query}");
        }
        assert!(!is_exact_identifier("UV欠压"));
        assert!(LiteralMatch::new("UV欠压").occurs_in("显示 ＵＶ欠压。"));
    }
}
