//! 工作台统计；沿用用户数据库第 2 版。
use crate::{UserDb, UserDbError};
use serde::{Deserialize, Serialize};
#[derive(Debug, Serialize, Deserialize)]
pub struct WorkbenchStats {
    pub week: WeekStats,
    pub top_fault_codes: Vec<FaultCount>,
    pub todo: TodoStats,
}
#[derive(Debug, Serialize, Deserialize)]
pub struct WeekStats {
    pub troubleshoot_count: i64,
    pub ai_count: i64,
    pub useful_rate: Option<f64>,
    pub pending_confirm: i64,
}
#[derive(Debug, Serialize, Deserialize)]
pub struct FaultCount {
    pub code: String,
    pub count: i64,
}
#[derive(Debug, Serialize, Deserialize)]
pub struct TodoStats {
    pub case_drafts: i64,
    pub ai_down_rated: i64,
}
impl UserDb {
    /// 按调用方传入的本地日期统计，周一作为一周起点，含当天且排除未来记录。
    pub fn workbench_stats(&self, now: &str) -> Result<WorkbenchStats, UserDbError> {
        let conn = self.conn.lock().unwrap();
        let (monday, today): (Option<String>,Option<String>)=conn.query_row(
            "SELECT date(day, '-' || ((CAST(strftime('%w',day) AS INTEGER)+6)%7) || ' days'),day FROM (SELECT date(substr(?1,1,10)) AS day)",
            [now],|r|Ok((r.get(0)?,r.get(1)?)))?;
        if today.is_none() {
            return Err(UserDbError::InvalidInput("日期无效".into()));
        }
        // 设置页和成果复盘共用待确认规则。旧记录计入总量，有用率按所有已评价记录计算。
        let sql = format!(
            "{} SELECT COUNT(*),COALESCE(SUM(mode='ai'),0),
            CAST(SUM(rating='up') AS REAL)/NULLIF(COUNT(rating),0),COALESCE(SUM(pending),0)
            FROM checked",
            crate::analytics::RECORDS
        );
        let week = conn.query_row(&sql, [monday, today], |r| {
            Ok(WeekStats {
                troubleshoot_count: r.get(0)?,
                ai_count: r.get(1)?,
                useful_rate: r.get(2)?,
                pending_confirm: r.get(3)?,
            })
        })?;
        let mut stmt=conn.prepare("SELECT fault_code,COUNT(*) AS n FROM records WHERE date(substr(created_at,1,10))>=date(substr(?1,1,10),'-29 days') AND date(substr(created_at,1,10))<=date(substr(?1,1,10)) AND fault_code IS NOT NULL AND trim(fault_code)<>'' GROUP BY fault_code ORDER BY n DESC,fault_code LIMIT 5")?;
        let top_fault_codes = stmt
            .query_map([now], |r| {
                Ok(FaultCount {
                    code: r.get(0)?,
                    count: r.get(1)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let case_drafts = conn.query_row(
            "SELECT COUNT(*) FROM settings WHERE key LIKE 'case_draft:%'",
            [],
            |r| r.get(0),
        )?;
        let ai_down_rated = conn.query_row(
            "SELECT COUNT(*) FROM records WHERE mode='ai' AND rating='down'",
            [],
            |r| r.get(0),
        )?;
        Ok(WorkbenchStats {
            week,
            top_fault_codes,
            todo: TodoStats {
                case_drafts,
                ai_down_rated,
            },
        })
    }
}
