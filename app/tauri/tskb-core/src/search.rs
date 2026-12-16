//! 资源包检索模块：故障码查找与基于 FTS5 的全文检索

use std::collections::HashSet;

use rusqlite::OptionalExtension;

use crate::error::PackError;
use crate::pack::Pack;
use crate::params::ParamHit;
use crate::tokenizer::{
    is_compound_identifier, is_exact_identifier, normalize_code, same_identifier, tokenize,
    LiteralMatch,
};

/// 单侧最大获取相邻段落数
pub const MAX_CONTEXT_CHUNKS: usize = 5;

/// "参数号优先"命中的得分
///
/// 问题里出现参数号时，对应的 `param` 段会排在检索结果最前面。`score` 只是内部排序用的
/// 标记（正常 bm25 得分在个位数量级），界面上不显示分数。
pub const PARAM_PRIORITY_SCORE: f64 = 1.0e9;
const LITERAL_PRIORITY_SCORE: f64 = 5.0e8;
const MAX_FTS_TERMS: usize = 128;

#[derive(Clone, Copy, Default)]
pub(crate) struct SearchScope<'a> {
    pub series: Option<&'a str>,
    pub document: Option<i64>,
    pub doc_type: Option<&'a str>,
}

pub struct TextPages {
    pub pdf: (i64, i64),
    pub printed: Option<(i64, i64)>,
}

/// 相邻段落（原文，不做任何改写）
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct ContextChunk {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pack_source: Option<crate::pack::PackSource>,
    pub chunk_id: i64,
    /// 段落在文档内的顺序（chunks.ordinal）
    pub ordinal: i64,
    pub section: Option<String>,
    pub page_start: Option<i64>,
    pub page_end: Option<i64>,
    pub print_page_start: Option<i64>,
    pub print_page_end: Option<i64>,
    pub kind: String,
    pub text: String,
    /// `kind = 'param'` 时附带的结构化参数（v3；其他类型和 v1/v2 包为 None）
    pub param: Option<ParamHit>,
    /// 是否是请求的那一段
    pub is_target: bool,
}

/// 故障码匹配结果
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct FaultCodeHit {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pack_source: Option<crate::pack::PackSource>,
    /// 产品系列
    pub product_series: String,
    /// 故障代码（原始形式，如 "D.OC1"）
    pub code: String,
    /// 故障名称
    pub name: Option<String>,
    /// 故障说明（来自手册原文）
    pub description: Option<String>,
    /// 所属文档标题（用于显示出处）
    pub document_title: Option<String>,
    /// 对应文档 ID（不存在来源时为空）
    pub document_id: Option<i64>,
    /// 所属章节
    pub section: Option<String>,
    /// 手册页码（PDF 实际页序）
    pub page: Option<i64>,
    /// 手册印刷页码
    pub print_page: Option<i64>,
    /// 是否为规范化后完全相等（true = 精确匹配，false = 部分包含匹配）
    pub exact: bool,
}

/// 全文检索段落匹配结果
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct ChunkHit {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pack_source: Option<crate::pack::PackSource>,
    /// 段落 ID
    pub chunk_id: i64,
    /// 文档标题（用于显示出处）
    pub document_title: String,
    /// 文档类型（manual, fault_table, app_note, faq, case）
    pub doc_type: String,
    /// 文档版本号
    pub doc_version: Option<String>,
    /// 资料类别（public, internal, demo）
    pub source_class: String,
    /// 章节名称
    pub section: Option<String>,
    /// 起始页码（PDF 实际页序）
    pub page_start: Option<i64>,
    /// 结束页码（PDF 实际页序）
    pub page_end: Option<i64>,
    /// 手册印刷起始页码
    pub print_page_start: Option<i64>,
    /// 手册印刷结束页码
    pub print_page_end: Option<i64>,
    /// 段落类型（v2：text = 资料原文，note = 提示；v3 起还有 param / figure / table，都是原文）
    pub kind: String,
    /// 正文内容
    pub text: String,
    /// 相关度得分（越大越相关，由 -bm25 计算得到；"参数号优先"命中为 PARAM_PRIORITY_SCORE）
    pub score: f64,
    /// 所属文档 ID（documents.id）
    pub document_id: i64,
    /// 所属文档的产品系列（来自 documents 表）
    pub product_series: Option<String>,
    /// `kind = 'param'` 时附带的结构化参数（v3；其他类型和 v1/v2 包为 None）
    pub param: Option<ParamHit>,
}

impl ChunkHit {
    /// Compare only evidence classes across packs. BM25 scores come from separate indexes.
    pub fn match_priority(&self) -> u8 {
        if self.score >= PARAM_PRIORITY_SCORE {
            0
        } else if self.score >= LITERAL_PRIORITY_SCORE {
            1
        } else {
            2
        }
    }
}

/// 判断字符是否为 CJK 汉字字符
#[inline]
fn is_cjk_char(c: char) -> bool {
    matches!(
        c,
        '\u{3400}'..='\u{4DBF}' | '\u{4E00}'..='\u{9FFF}' | '\u{F900}'..='\u{FAFF}'
    )
}

/// 判断词切片是否为单个 CJK 汉字
#[inline]
fn is_single_cjk(s: &str) -> bool {
    let mut chars = s.chars();
    if let Some(c) = chars.next() {
        if chars.next().is_none() {
            return is_cjk_char(c);
        }
    }
    false
}

/// 根据分词结果构造 FTS5 MATCH 表达式：
/// 每个词加双引号；单个 CJK 字写成 `"字"*` 前缀查询；词与词之间用 `OR` 连接
pub(crate) fn build_fts_query(toks: &[String]) -> String {
    let mut seen = HashSet::new();
    toks.iter()
        .filter(|tok| seen.insert(tok.as_str()))
        .take(MAX_FTS_TERMS)
        .map(|tok| {
            if is_single_cjk(tok) {
                format!("\"{}\"*", tok)
            } else {
                format!("\"{}\"", tok)
            }
        })
        .collect::<Vec<_>>()
        .join(" OR ")
}

/// 将形如 "pe5" 的规范化代码拆分成 (字母前缀, 数字)
pub(crate) fn split_prefix_number(s: &str) -> Option<(&str, u64)> {
    if s.is_empty() {
        return None;
    }
    let num_start = s.find(|c: char| c.is_ascii_digit())?;
    // 数字必须延伸到末尾
    if !s[num_start..].chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let prefix = &s[..num_start];
    // 前缀必须全是字母
    if !prefix.chars().all(|c| c.is_ascii_alphabetic()) {
        return None;
    }
    let num: u64 = s[num_start..].parse().ok()?;
    Some((prefix, num))
}

/// 检查原始 code 是否为区间代码且包含 norm_query
pub(crate) fn check_range_match(raw_code: &str, q_prefix: &str, q_num: u64) -> bool {
    let parts: Vec<&str> = if raw_code.contains('~') {
        raw_code.split('~').collect()
    } else if raw_code.contains('～') {
        raw_code.split('～').collect()
    } else {
        return false;
    };
    if parts.len() != 2 {
        return false;
    }
    let left_norm = normalize_code(parts[0]);
    let right_norm = normalize_code(parts[1]);

    let (l_prefix, l_num) = match split_prefix_number(&left_norm) {
        Some(pair) => pair,
        None => return false,
    };
    let (r_prefix, r_num) = match split_prefix_number(&right_norm) {
        Some(pair) => pair,
        None => return false,
    };

    if l_prefix == r_prefix && l_prefix == q_prefix {
        let (min_num, max_num) = if l_num <= r_num {
            (l_num, r_num)
        } else {
            (r_num, l_num)
        };
        q_num >= min_num && q_num <= max_num
    } else {
        false
    }
}

impl Pack {
    /// 按故障码查找
    ///
    /// 1. 先计算 `n = normalize_code(code)`，为空时直接返回空列表。
    /// 2. 先精确查找 `code_norm = n`（`exact = true`）。
    /// 3. 若无结果，再进行区间匹配：原始 `code` 含 `~` 的条目（`exact = false`）。
    /// 4. 若仍无结果，再进行部分匹配：`code_norm` 包含 `n`（`exact = false`）。
    /// 5. 传了 `product_series` 时按它过滤。
    /// 6. 结果按 `code` 排序。
    pub fn lookup_fault_code(
        &self,
        code: &str,
        product_series: Option<&str>,
    ) -> Result<Vec<FaultCodeHit>, PackError> {
        let n = normalize_code(code);
        if n.is_empty() {
            return Ok(Vec::new());
        }

        // 1. 精确匹配
        let mut exact_hits = self.query_fault_codes(&n, product_series, true)?;
        if is_compound_identifier(code) {
            exact_hits.retain(|hit| same_identifier(&hit.code, code));
            return Ok(exact_hits);
        }
        if !exact_hits.is_empty() {
            return Ok(exact_hits);
        }

        // 2. 区间匹配：原始 code 含 ~ 的条目
        let range_hits = self.query_range_fault_codes(&n, product_series)?;
        if !range_hits.is_empty() {
            return Ok(range_hits);
        }

        // 3. 部分包含匹配
        let partial_hits = self.query_fault_codes(&n, product_series, false)?;
        Ok(partial_hits)
    }

    /// 执行区间故障码匹配
    fn query_range_fault_codes(
        &self,
        norm_code: &str,
        product_series: Option<&str>,
    ) -> Result<Vec<FaultCodeHit>, PackError> {
        let (q_prefix, q_num) = match split_prefix_number(norm_code) {
            Some(pair) => pair,
            None => return Ok(Vec::new()),
        };

        let is_v1 = self.meta().format_version == 1;
        let sql = if is_v1 {
            "SELECT fc.product_series, fc.code, fc.name, fc.description, d.title, fc.section, fc.page, d.id \
             FROM fault_codes fc \
             LEFT JOIN documents d ON fc.document_id = d.id \
             WHERE (instr(fc.code, '~') > 0 OR instr(fc.code, '～') > 0) AND (?1 IS NULL OR fc.product_series = ?1) \
             ORDER BY fc.code ASC"
        } else {
            "SELECT fc.product_series, fc.code, fc.name, fc.description, d.title, fc.section, fc.page, fc.print_page, d.id \
             FROM fault_codes fc \
             LEFT JOIN documents d ON fc.document_id = d.id \
             WHERE (instr(fc.code, '~') > 0 OR instr(fc.code, '～') > 0) AND (?1 IS NULL OR fc.product_series = ?1) \
             ORDER BY fc.code ASC"
        };

        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt.query_map(rusqlite::params![product_series], |row| {
            let code: String = row.get(1)?;
            let is_match = check_range_match(&code, q_prefix, q_num);
            if is_match {
                Ok(Some(FaultCodeHit {
                    pack_source: None,
                    product_series: row.get(0)?,
                    code,
                    name: row.get(2)?,
                    description: row.get(3)?,
                    document_title: row.get(4)?,
                    document_id: row.get(if is_v1 { 7 } else { 8 })?,
                    section: row.get(5)?,
                    page: row.get(6)?,
                    print_page: if is_v1 { None } else { row.get(7)? },
                    exact: false,
                }))
            } else {
                Ok(None)
            }
        })?;

        let mut hits = Vec::new();
        for row in rows {
            if let Some(hit) = row? {
                hits.push(hit);
            }
        }
        Ok(hits)
    }

    /// 执行故障码 SQL 查询
    fn query_fault_codes(
        &self,
        norm_code: &str,
        product_series: Option<&str>,
        exact: bool,
    ) -> Result<Vec<FaultCodeHit>, PackError> {
        let is_v1 = self.meta().format_version == 1;
        let sql = match (exact, is_v1) {
            (true, true) => {
                "SELECT fc.product_series, fc.code, fc.name, fc.description, d.title, fc.section, fc.page, d.id \
                 FROM fault_codes fc \
                 LEFT JOIN documents d ON fc.document_id = d.id \
                 WHERE fc.code_norm = ?1 AND (?2 IS NULL OR fc.product_series = ?2) \
                 ORDER BY fc.code ASC"
            }
            (true, false) => {
                "SELECT fc.product_series, fc.code, fc.name, fc.description, d.title, fc.section, fc.page, fc.print_page, d.id \
                 FROM fault_codes fc \
                 LEFT JOIN documents d ON fc.document_id = d.id \
                 WHERE fc.code_norm = ?1 AND (?2 IS NULL OR fc.product_series = ?2) \
                 ORDER BY fc.code ASC"
            }
            (false, true) => {
                "SELECT fc.product_series, fc.code, fc.name, fc.description, d.title, fc.section, fc.page, d.id \
                 FROM fault_codes fc \
                 LEFT JOIN documents d ON fc.document_id = d.id \
                 WHERE instr(fc.code_norm, ?1) > 0 AND (?2 IS NULL OR fc.product_series = ?2) \
                 ORDER BY fc.code ASC"
            }
            (false, false) => {
                "SELECT fc.product_series, fc.code, fc.name, fc.description, d.title, fc.section, fc.page, fc.print_page, d.id \
                 FROM fault_codes fc \
                 LEFT JOIN documents d ON fc.document_id = d.id \
                 WHERE instr(fc.code_norm, ?1) > 0 AND (?2 IS NULL OR fc.product_series = ?2) \
                 ORDER BY fc.code ASC"
            }
        };

        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt.query_map(rusqlite::params![norm_code, product_series], |row| {
            Ok(FaultCodeHit {
                pack_source: None,
                product_series: row.get(0)?,
                code: row.get(1)?,
                name: row.get(2)?,
                description: row.get(3)?,
                document_title: row.get(4)?,
                document_id: row.get(if is_v1 { 7 } else { 8 })?,
                section: row.get(5)?,
                page: row.get(6)?,
                print_page: if is_v1 { None } else { row.get(7)? },
                exact,
            })
        })?;

        let mut hits = Vec::new();
        for row in rows {
            hits.push(row?);
        }
        Ok(hits)
    }

    /// Exact identifiers only return matching original text or real structured parameters.
    /// Natural language ranks literal phrases before fuzzy FTS matches.
    pub fn search(&self, query: &str, limit: usize) -> Result<Vec<ChunkHit>, PackError> {
        self.search_filtered(query, query, limit, SearchScope::default())
    }

    pub(crate) fn search_filtered(
        &self,
        query: &str,
        phrase: &str,
        limit: usize,
        scope: SearchScope<'_>,
    ) -> Result<Vec<ChunkHit>, PackError> {
        let tokens = tokenize(query);
        if limit == 0 || tokens.is_empty() {
            return Ok(Vec::new());
        }
        let mut hits =
            self.param_chunk_hits(query, limit, scope.series, scope.document, scope.doc_type)?;
        let mut seen: HashSet<i64> = hits.iter().map(|hit| hit.chunk_id).collect();

        let words = tokenize(phrase);
        if hits.len() < limit && (1..=MAX_FTS_TERMS).contains(&words.len()) {
            let expression = if words.len() == 1 && is_single_cjk(&words[0]) {
                build_fts_query(&words)
            } else {
                format!(r#""{}""#, words.join(" "))
            };
            let literal = LiteralMatch::new(phrase);
            hits.extend(self.search_fts(
                &expression,
                scope,
                limit - hits.len(),
                &mut seen,
                Some(&literal),
            )?);
        }
        if !is_exact_identifier(query) && hits.len() < limit {
            let expression = build_fts_query(&tokens);
            hits.extend(self.search_fts(
                &expression,
                scope,
                limit - hits.len(),
                &mut seen,
                None,
            )?);
        }
        self.attach_params_to_hits(&mut hits)?;
        Ok(hits)
    }

    fn search_fts(
        &self,
        expression: &str,
        scope: SearchScope<'_>,
        limit: usize,
        seen: &mut HashSet<i64>,
        literal: Option<&LiteralMatch>,
    ) -> Result<Vec<ChunkHit>, PackError> {
        let is_v1 = self.meta().format_version == 1;
        let sql = if is_v1 {
            "SELECT \
             c.id, \
             d.title, \
             d.doc_type, \
             d.doc_version, \
             d.source_class, \
             c.section, \
             c.page_start, \
             c.page_end, \
             c.text, \
             bm25(chunks_fts) AS rank, \
             d.id, \
             d.product_series \
             FROM chunks_fts \
             JOIN chunks c ON c.id = chunks_fts.rowid \
             JOIN documents d ON d.id = c.document_id \
             WHERE chunks_fts MATCH ?1 \
               AND (?2 IS NULL OR d.product_series = ?2) \
               AND (?3 IS NULL OR d.id = ?3) \
               AND (?4 IS NULL OR d.doc_type = ?4) \
             ORDER BY rank ASC"
        } else {
            "SELECT \
             c.id, \
             d.title, \
             d.doc_type, \
             d.doc_version, \
             d.source_class, \
             c.section, \
             c.page_start, \
             c.page_end, \
             c.print_page_start, \
             c.print_page_end, \
             c.kind, \
             c.text, \
             bm25(chunks_fts) AS rank, \
             d.id, \
             d.product_series \
             FROM chunks_fts \
             JOIN chunks c ON c.id = chunks_fts.rowid \
             JOIN documents d ON d.id = c.document_id \
             WHERE chunks_fts MATCH ?1 \
               AND (?2 IS NULL OR d.product_series = ?2) \
               AND (?3 IS NULL OR d.id = ?3) \
               AND (?4 IS NULL OR d.doc_type = ?4) \
             ORDER BY rank ASC"
        };

        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt.query_map(
            rusqlite::params![expression, scope.series, scope.document, scope.doc_type],
            |row| {
                if is_v1 {
                    let rank: f64 = row.get(9)?;
                    Ok(ChunkHit {
                        pack_source: None,
                        chunk_id: row.get(0)?,
                        document_title: row.get(1)?,
                        doc_type: row.get(2)?,
                        doc_version: row.get(3)?,
                        source_class: row.get(4)?,
                        section: row.get(5)?,
                        page_start: row.get(6)?,
                        page_end: row.get(7)?,
                        print_page_start: None,
                        print_page_end: None,
                        kind: "text".to_string(),
                        text: row.get(8)?,
                        score: -rank,
                        document_id: row.get(10)?,
                        product_series: row.get(11)?,
                        param: None,
                    })
                } else {
                    let rank: f64 = row.get(12)?;
                    Ok(ChunkHit {
                        pack_source: None,
                        chunk_id: row.get(0)?,
                        document_title: row.get(1)?,
                        doc_type: row.get(2)?,
                        doc_version: row.get(3)?,
                        source_class: row.get(4)?,
                        section: row.get(5)?,
                        page_start: row.get(6)?,
                        page_end: row.get(7)?,
                        print_page_start: row.get(8)?,
                        print_page_end: row.get(9)?,
                        kind: row.get(10)?,
                        text: row.get(11)?,
                        score: -rank,
                        document_id: row.get(13)?,
                        product_series: row.get(14)?,
                        param: None,
                    })
                }
            },
        )?;

        let mut hits = Vec::new();
        for row in rows {
            let mut hit = row?;
            if let Some(literal) = literal {
                if !literal.occurs_in(&hit.text) {
                    continue;
                }
                hit.score += LITERAL_PRIORITY_SCORE;
            }
            if seen.insert(hit.chunk_id) {
                hits.push(hit);
                if hits.len() == limit {
                    break;
                }
            }
        }
        Ok(hits)
    }

    /// Locate an original phrase or identifier using only the selected document's
    /// own page metadata. A multi-page chunk verifies its range, not an individual page.
    pub fn verified_text_pages(
        &self,
        document_id: i64,
        query: &str,
        selected_page: Option<i64>,
    ) -> Result<Option<TextPages>, PackError> {
        if query.trim().is_empty() {
            return Ok(None);
        }
        let sql = if self.meta().format_version == 1 {
            "SELECT page_start, page_end, NULL, NULL, text FROM chunks WHERE document_id = ?1"
        } else {
            "SELECT page_start, page_end, print_page_start, print_page_end, text FROM chunks
             WHERE document_id = ?1 AND kind <> 'note'"
        };
        let mut stmt = self.conn.prepare(sql)?;
        let mut rows = stmt.query([document_id])?;
        let literal = LiteralMatch::new(query);
        let mut candidates = Vec::new();
        fn page_span(start: Option<i64>, end: Option<i64>) -> Option<(i64, i64)> {
            start
                .zip(end)
                .filter(|(start, end)| *start > 0 && start <= end)
        }
        while let Some(row) = rows.next()? {
            let text: String = row.get(4)?;
            if !literal.occurs_in(&text) {
                continue;
            }
            let Some(pdf) = page_span(row.get(0)?, row.get(1)?) else {
                if selected_page.is_none() {
                    return Ok(None);
                }
                continue;
            };
            if selected_page.is_none_or(|page| (pdf.0..=pdf.1).contains(&page)) {
                let printed = page_span(row.get(2)?, row.get(3)?);
                candidates.push(TextPages { pdf, printed });
            }
        }
        if let Some(page) =
            selected_page.filter(|page| candidates.iter().any(|item| item.pdf == (*page, *page)))
        {
            candidates.retain(|item| item.pdf == (page, page));
        }
        let Some(first) = candidates.first() else {
            return Ok(None);
        };
        if candidates.iter().any(|item| item.pdf != first.pdf) {
            return Ok(None);
        }
        let printed = first
            .printed
            .filter(|span| candidates.iter().all(|item| item.printed == Some(*span)));
        Ok(Some(TextPages {
            pdf: first.pdf,
            printed,
        }))
    }

    /// 取 chunk_id 所在文档中，ordinal 在 [目标-before, 目标+after] 范围内的段落，按 ordinal 升序
    pub fn chunk_context(
        &self,
        chunk_id: i64,
        before: usize,
        after: usize,
    ) -> Result<Option<Vec<ContextChunk>>, PackError> {
        let before = before.min(MAX_CONTEXT_CHUNKS);
        let after = after.min(MAX_CONTEXT_CHUNKS);

        let target_info: Option<(i64, i64)> = self
            .conn
            .query_row(
                "SELECT document_id, ordinal FROM chunks WHERE id = ?1",
                rusqlite::params![chunk_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;

        let (document_id, target_ordinal) = match target_info {
            Some(info) => info,
            None => return Ok(None),
        };

        let min_ordinal = target_ordinal.saturating_sub(before as i64).max(0);
        let max_ordinal = target_ordinal.saturating_add(after as i64);

        let is_v1 = self.meta().format_version == 1;
        let sql = if is_v1 {
            "SELECT id, ordinal, section, page_start, page_end, text \
             FROM chunks \
             WHERE document_id = ?1 AND ordinal >= ?2 AND ordinal <= ?3 \
             ORDER BY ordinal ASC"
        } else {
            "SELECT id, ordinal, section, page_start, page_end, print_page_start, print_page_end, kind, text \
             FROM chunks \
             WHERE document_id = ?1 AND ordinal >= ?2 AND ordinal <= ?3 \
             ORDER BY ordinal ASC"
        };

        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt.query_map(
            rusqlite::params![document_id, min_ordinal, max_ordinal],
            |row| {
                let id: i64 = row.get(0)?;
                if is_v1 {
                    Ok(ContextChunk {
                        pack_source: None,
                        chunk_id: id,
                        ordinal: row.get(1)?,
                        section: row.get(2)?,
                        page_start: row.get(3)?,
                        page_end: row.get(4)?,
                        print_page_start: None,
                        print_page_end: None,
                        kind: "text".to_string(),
                        text: row.get(5)?,
                        param: None,
                        is_target: id == chunk_id,
                    })
                } else {
                    Ok(ContextChunk {
                        pack_source: None,
                        chunk_id: id,
                        ordinal: row.get(1)?,
                        section: row.get(2)?,
                        page_start: row.get(3)?,
                        page_end: row.get(4)?,
                        print_page_start: row.get(5)?,
                        print_page_end: row.get(6)?,
                        kind: row.get(7)?,
                        text: row.get(8)?,
                        param: None,
                        is_target: id == chunk_id,
                    })
                }
            },
        )?;

        let mut chunks = Vec::new();
        for row in rows {
            chunks.push(row?);
        }
        self.attach_params_to_context(&mut chunks)?;
        Ok(Some(chunks))
    }
}
