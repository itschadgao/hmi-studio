//! 资源包内容统计

use crate::error::PackError;
use crate::pack::Pack;

/// 资源包内容统计信息
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct PackStats {
    /// 文档总数
    pub documents: i64,
    /// 产品手册数
    pub manuals: i64,
    /// 故障代码表数
    pub fault_tables: i64,
    /// 应用文档数
    pub app_notes: i64,
    /// 常见问题数
    pub faqs: i64,
    /// 案例类文档数
    pub case_documents: i64,
    /// 入库案例条数
    pub cases: i64,
    /// 故障代码条数
    pub fault_codes: i64,
    /// 检索分块总数
    pub chunks: i64,
}

impl Pack {
    /// 统计当前资源包的文档分类及各项数据总数
    pub fn stats(&self) -> Result<PackStats, PackError> {
        let (documents, manuals, fault_tables, app_notes, faqs, case_documents): (
            i64,
            i64,
            i64,
            i64,
            i64,
            i64,
        ) = self.conn.query_row(
            r#"
            SELECT
                COUNT(*),
                COALESCE(SUM(CASE WHEN doc_type = 'manual' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN doc_type = 'fault_table' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN doc_type = 'app_note' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN doc_type = 'faq' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN doc_type = 'case' THEN 1 ELSE 0 END), 0)
            FROM documents
            "#,
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            },
        )?;

        let cases: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM cases", [], |row| row.get(0))?;

        let fault_codes: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM fault_codes", [], |row| row.get(0))?;

        let chunks: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM chunks", [], |row| row.get(0))?;

        Ok(PackStats {
            documents,
            manuals,
            fault_tables,
            app_notes,
            faqs,
            case_documents,
            cases,
            fault_codes,
            chunks,
        })
    }
}
