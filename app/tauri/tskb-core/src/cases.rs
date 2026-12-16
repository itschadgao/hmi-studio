//! 只读资源包案例浏览。
use rusqlite::{params, OptionalExtension, Row};
use crate::{Pack, PackError};

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct PackCase {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pack_source: Option<crate::pack::PackSource>,
    pub case_id: i64,
    pub title: String,
    pub product_series: Option<String>,
    pub model: Option<String>,
    pub fault_code: Option<String>,
    pub load_type: Option<String>,
    pub symptom: Option<String>,
    pub root_cause: Option<String>,
    pub resolution: Option<String>,
    pub reviewed_at: Option<String>,
}

fn read_case(row: &Row<'_>) -> rusqlite::Result<PackCase> {
    Ok(PackCase {
        pack_source: None,
        case_id: row.get(0)?, title: row.get(1)?, product_series: row.get(2)?,
        model: row.get(3)?, fault_code: row.get(4)?, load_type: row.get(5)?,
        symptom: row.get(6)?, root_cause: row.get(7)?, resolution: row.get(8)?,
        reviewed_at: row.get(9)?,
    })
}

impl Pack {
    /// 按标题、故障代码、现象、原因或处理过程包含查询，并按系列和负载类型精确筛选。
    pub fn list_cases(&self, query: Option<&str>, product_series: Option<&str>, load_type: Option<&str>, limit: usize) -> Result<Vec<PackCase>, PackError> {
        let query = query.filter(|q| !q.is_empty());
        let mut stmt = self.conn.prepare(
            "SELECT id, title, product_series, model, fault_code, load_type, symptom, root_cause, resolution, reviewed_at FROM cases \
             WHERE (?1 IS NULL OR instr(lower(title), lower(?1)) > 0 OR instr(lower(fault_code), lower(?1)) > 0 \
                 OR instr(lower(symptom), lower(?1)) > 0 OR instr(lower(root_cause), lower(?1)) > 0 OR instr(lower(resolution), lower(?1)) > 0) \
               AND (?2 IS NULL OR product_series = ?2) AND (?3 IS NULL OR load_type = ?3) \
             ORDER BY reviewed_at IS NULL, reviewed_at DESC, id ASC LIMIT ?4"
        )?;
        let rows = stmt.query_map(params![query, product_series, load_type, limit.clamp(1, 500) as i64], read_case)?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    pub fn get_case(&self, case_id: i64) -> Result<Option<PackCase>, PackError> {
        Ok(self.conn.query_row(
            "SELECT id, title, product_series, model, fault_code, load_type, symptom, root_cause, resolution, reviewed_at FROM cases WHERE id = ?1",
            params![case_id], read_case,
        ).optional()?)
    }
}
