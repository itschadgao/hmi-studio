//! 基于用户数据库记录的复盘统计。
use crate::{UserDb, UserDbError};
use rusqlite::{params, Connection};
use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct AnalyticsReport {
    pub overview: AnalyticsOverview,
    pub daily_trend: Vec<DailyTrend>,
    pub top_fault_codes: Vec<FaultCodeFrequency>,
    pub load_type_dist: Vec<Distribution>,
    pub model_dist: Vec<Distribution>,
    pub review_items: Vec<ReviewItem>,
}

#[derive(Debug, Serialize)]
pub struct AnalyticsOverview {
    pub total_troubleshoots: i64,
    pub ai_troubleshoots: i64,
    pub retrieval_troubleshoots: i64,
    pub rated_count: i64,
    pub up_count: i64,
    pub down_count: i64,
    pub ai_rated_count: i64,
    pub ai_up_count: i64,
    pub ai_avg_total_ms: Option<f64>,
    pub ai_avg_first_token_ms: Option<f64>,
    pub pending_confirm_records: i64,
    pub case_drafts_count: i64,
    pub case_exported_count: i64,
    pub report_exported_count: i64,
    pub projects_count: i64,
    pub sessions_count: i64,
    pub demo_record_count: i64,
}

#[derive(Debug, Serialize)]
pub struct DailyTrend {
    pub date: String,
    pub total: i64,
    pub ai_count: i64,
    pub up_count: i64,
    pub down_count: i64,
}

#[derive(Debug, Serialize)]
pub struct FaultCodeFrequency {
    pub code: String,
    pub count: i64,
    pub up_count: i64,
    pub down_count: i64,
}

#[derive(Debug, Serialize)]
pub struct Distribution {
    pub label: String,
    pub count: i64,
}

#[derive(Debug, Serialize)]
pub struct ReviewItem {
    pub record_id: i64,
    pub session_id: Option<i64>,
    pub created_at: String,
    pub fault_code: Option<String>,
    pub symptom: String,
    pub rating: Option<String>,
    pub needs_confirmation: bool,
    pub is_demo: bool,
}

// 沿用工作台的本地日期口径。第 2 版已有记录的时间偏移不影响当地日期。
pub(crate) const RECORDS: &str = "
WITH RECURSIVE scoped AS (
    SELECT *, date(substr(created_at,1,10)) AS day,
           CASE WHEN json_valid(result_json) THEN result_json ELSE '{}' END AS result,
           COALESCE(CASE WHEN json_valid(result_json) THEN json_extract(result_json, '$.pack_demo') END,
                    pack_id LIKE '%demo%',0) AS is_demo
    FROM records
    WHERE date(substr(created_at,1,10)) BETWEEN ?1 AND ?2
), checked AS (
    SELECT *, (mode='ai' AND EXISTS (
        SELECT 1 FROM json_each(result,'$.segments') AS segment
        WHERE json_extract(CASE WHEN segment.type='object' THEN segment.value ELSE '{}' END,
                           '$.needs_confirmation')=1
    )) OR COALESCE(
        json_extract(result,'$.external.channel')='mcp' AND
        (json_extract(result,'$.external.note') IS NOT NULL OR json_array_length(result,'$.external.steps')>0)
    ,0) AS pending
    FROM scoped
)
";

impl UserDb {
    pub fn analytics_report(&self, range: &str, now: &str) -> Result<AnalyticsReport, UserDbError> {
        if !matches!(range, "7d" | "30d" | "month" | "all") {
            return Err(UserDbError::InvalidInput("统计时间范围无效".into()));
        }
        let conn = self.conn.lock().unwrap();
        let (since, today): (Option<String>, Option<String>) = conn.query_row(
            "SELECT CASE ?1 WHEN '7d' THEN date(?2,'-6 days') WHEN '30d' THEN date(?2,'-29 days')
                 WHEN 'month' THEN date(?2,'start of month') ELSE '0000-01-01' END, date(?2)",
            params![range, now.get(..10).unwrap_or("")], |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let (Some(since), Some(today)) = (since, today) else {
            return Err(UserDbError::InvalidInput("统计日期无效".into()));
        };
        let bounds = params![since, today];
        let overview = conn.query_row(&format!("{RECORDS}
            SELECT COUNT(*), COUNT(*) FILTER (WHERE mode='ai'),
                   COUNT(*) FILTER (WHERE mode='retrieval' AND COALESCE(pack_id, '') <> ''),
                   COUNT(rating), COUNT(*) FILTER (WHERE rating='up'), COUNT(*) FILTER (WHERE rating='down'),
                   COUNT(rating) FILTER (WHERE mode='ai'), COUNT(*) FILTER (WHERE mode='ai' AND rating='up'),
                   AVG(json_extract(result,'$.metrics.total_ms')) FILTER (
                       WHERE mode='ai' AND json_type(result,'$.metrics.total_ms') IN ('integer','real')
                         AND json_extract(result,'$.metrics.total_ms') >= 0),
                   AVG(json_extract(result,'$.metrics.first_token_ms')) FILTER (
                       WHERE mode='ai' AND json_type(result,'$.metrics.first_token_ms') IN ('integer','real')
                         AND json_extract(result,'$.metrics.first_token_ms') >= 0),
                   COUNT(*) FILTER (WHERE pending),
                   (SELECT COUNT(*) FROM scoped JOIN settings ON key='case_draft:' || scoped.id),
                   (SELECT COUNT(*) FROM records JOIN settings ON key='case_exported:' || records.id
                      WHERE date(substr(value,1,10)) BETWEEN ?1 AND ?2 AND julianday(value) >= julianday(records.created_at)),
                   (SELECT COUNT(*) FROM records JOIN settings ON key='report_exported:' || records.id
                      WHERE date(substr(value,1,10)) BETWEEN ?1 AND ?2 AND julianday(value) >= julianday(records.created_at)),
                   (SELECT COUNT(*) FROM projects WHERE date(substr(created_at,1,10)) BETWEEN ?1 AND ?2),
                   (SELECT COUNT(*) FROM sessions WHERE date(substr(created_at,1,10)) BETWEEN ?1 AND ?2),
                   COUNT(*) FILTER (WHERE is_demo)
            FROM checked"), bounds, |r| Ok(AnalyticsOverview {
                total_troubleshoots: r.get(0)?, ai_troubleshoots: r.get(1)?, retrieval_troubleshoots: r.get(2)?,
                rated_count: r.get(3)?, up_count: r.get(4)?, down_count: r.get(5)?, ai_rated_count: r.get(6)?,
                ai_up_count: r.get(7)?, ai_avg_total_ms: r.get(8)?, ai_avg_first_token_ms: r.get(9)?,
                pending_confirm_records: r.get(10)?, case_drafts_count: r.get(11)?, case_exported_count: r.get(12)?,
                report_exported_count: r.get(13)?, projects_count: r.get(14)?, sessions_count: r.get(15)?,
                demo_record_count: r.get(16)?,
            }))?;

        let daily = "
            , daily AS (
                SELECT day, COUNT(*) AS total, COUNT(*) FILTER (WHERE mode='ai') AS ai,
                    COUNT(*) FILTER (WHERE rating='up') AS up, COUNT(*) FILTER (WHERE rating='down') AS down
                FROM scoped GROUP BY day
            )
        ";
        let days = if range == "all" {
            "SELECT day,total,ai,up,down FROM (SELECT * FROM daily ORDER BY day DESC LIMIT 30) ORDER BY day"
        } else {
            ", calendar(day) AS (SELECT ?1 UNION ALL SELECT date(day,'+1 day') FROM calendar WHERE day < ?2)
            SELECT calendar.day, COALESCE(total,0), COALESCE(ai,0), COALESCE(up,0), COALESCE(down,0)
            FROM calendar LEFT JOIN daily ON calendar.day=daily.day
            WHERE EXISTS (SELECT 1 FROM daily)
            ORDER BY calendar.day"
        };
        let daily_trend = select(&conn, &since, &today, &format!("{daily}{days}"),
            |r| Ok(DailyTrend { date: r.get(0)?, total: r.get(1)?, ai_count: r.get(2)?, up_count: r.get(3)?, down_count: r.get(4)? }))?;
        let top_fault_codes = select(&conn, &since, &today, "
            SELECT trim(fault_code) AS code, COUNT(*) AS n,
                   COUNT(*) FILTER (WHERE rating='up'), COUNT(*) FILTER (WHERE rating='down')
            FROM scoped WHERE trim(fault_code) <> '' GROUP BY trim(fault_code) ORDER BY n DESC, code LIMIT 10
        ", |r| Ok(FaultCodeFrequency { code: r.get(0)?, count: r.get(1)?, up_count: r.get(2)?, down_count: r.get(3)? }))?;
        let load_type_dist = select(&conn, &since, &today, "
            SELECT trim(load_type) AS label, COUNT(*) AS n FROM scoped WHERE trim(load_type) <> ''
              AND lower(trim(load_type)) NOT LIKE 'deepseek%' AND lower(trim(load_type)) NOT LIKE 'gpt-%'
              AND lower(trim(load_type)) NOT LIKE 'claude%' AND lower(trim(load_type)) NOT LIKE 'qwen%'
              AND lower(trim(load_type)) NOT LIKE 'gemini%'
            GROUP BY trim(load_type) ORDER BY n DESC, label
        ", |r| Ok(Distribution { label: r.get(0)?, count: r.get(1)? }))?;
        let model_dist = select(&conn, &since, &today, "
            SELECT trim(model) AS label, COUNT(*) AS n FROM scoped WHERE mode='retrieval' AND trim(model) <> ''
              AND lower(trim(model)) NOT LIKE 'deepseek%' AND lower(trim(model)) NOT LIKE 'gpt-%'
              AND lower(trim(model)) NOT LIKE 'claude%' AND lower(trim(model)) NOT LIKE 'qwen%'
              AND lower(trim(model)) NOT LIKE 'gemini%'
            GROUP BY trim(model) ORDER BY n DESC, label LIMIT 8
        ", |r| Ok(Distribution { label: r.get(0)?, count: r.get(1)? }))?;
        let review_items = select(&conn, &since, &today, "
            SELECT checked.id, turn.session_id, checked.created_at, checked.fault_code,
                   checked.symptom, checked.rating, checked.pending, checked.is_demo
            FROM checked LEFT JOIN session_turns AS turn ON turn.id=(
                SELECT st.id FROM session_turns AS st WHERE st.record_id=checked.id
                ORDER BY st.kind='troubleshoot' DESC, st.id LIMIT 1
            )
            WHERE checked.rating='down' OR checked.pending
            ORDER BY checked.created_at DESC, checked.id DESC LIMIT 30
        ", |r| Ok(ReviewItem {
            record_id: r.get(0)?, session_id: r.get(1)?, created_at: r.get(2)?, fault_code: r.get(3)?,
            symptom: r.get(4)?, rating: r.get(5)?, needs_confirmation: r.get(6)?, is_demo: r.get(7)?,
        }))?;

        Ok(AnalyticsReport { overview, daily_trend, top_fault_codes, load_type_dist, model_dist, review_items })
    }
}

fn select<T>(
    conn: &Connection, since: &str, today: &str, query: &str,
    map: impl FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
) -> Result<Vec<T>, UserDbError> {
    let mut statement = conn.prepare(&format!("{RECORDS}{query}"))?;
    let rows = statement.query_map(params![since, today], map)?;
    Ok(rows.collect::<Result<_, _>>()?)
}
