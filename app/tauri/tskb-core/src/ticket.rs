//! 将工单记录和对应的会话轮作为一个事务提交。
use crate::{NewRecord, SessionKind, SessionTurn, UserDb, UserDbError};
use rusqlite::{params, Transaction};

impl UserDb {
    pub fn append_troubleshoot(
        &self,
        ticket: i64,
        rec: &NewRecord,
    ) -> Result<(i64, SessionTurn), UserDbError> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        let result = Self::append_troubleshoot_tx(&tx, ticket, rec)?;
        tx.commit()?;
        Ok(result)
    }

    pub(crate) fn append_troubleshoot_tx(
        tx: &Transaction<'_>,
        ticket: i64,
        rec: &NewRecord,
    ) -> Result<(i64, SessionTurn), UserDbError> {
        if rec.mode != "retrieval" || rec.symptom.trim().is_empty() {
            return Err(UserDbError::InvalidInput("请输入排查现象或实测记录".into()));
        }
        // 工单与查资料会话都允许在同一会话中追加排查记录。
        let changed = tx.execute(
            "UPDATE sessions SET updated_at=?1 WHERE id=?2 AND kind IN ('troubleshoot','lookup')",
            params![rec.created_at, ticket],
        )?;
        if changed != 1 {
            return Err(UserDbError::InvalidInput("找不到指定的支持工单".into()));
        }
        tx.execute(
            "INSERT INTO records(created_at,mode,pack_id,pack_version,model,fault_code,load_type,symptom,result_json)
             VALUES(?1,'retrieval',?2,?3,?4,?5,?6,?7,?8)",
            params![rec.created_at,rec.pack_id,rec.pack_version,rec.model,rec.fault_code,rec.load_type,rec.symptom,rec.result_json]
        )?;
        let record = tx.last_insert_rowid();
        let (id,seq) = tx.query_row(
            "INSERT INTO session_turns(session_id,seq,kind,record_id,created_at)
             SELECT ?1,COALESCE(MAX(seq),0)+1,'troubleshoot',?2,?3 FROM session_turns WHERE session_id=?1
             RETURNING id,seq",
            params![ticket,record,rec.created_at], |row| Ok((row.get(0)?,row.get(1)?))
        )?;
        Ok((
            record,
            SessionTurn {
                id,
                seq,
                kind: SessionKind::Troubleshoot,
                record_id: Some(record),
                created_at: rec.created_at.clone(),
                query: None,
                params_json: None,
                payload_json: None,
            },
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn append_is_atomic_and_never_replaces_the_previous_record() {
        let db = UserDb::open(std::path::Path::new(":memory:")).unwrap();
        let rec = NewRecord {
            created_at: "2026-12-15T12:00:00+08:00".into(),
            mode: "retrieval".into(),
            model: None,
            fault_code: None,
            load_type: None,
            symptom: "演示输入".into(),
            result_json: "{}".into(),
            pack_id: None,
            pack_version: None,
        };
        assert!(db.append_troubleshoot(123, &rec).is_err());
        assert!(db.list_records(10).unwrap().is_empty());
        let ticket = db
            .create_session(SessionKind::Troubleshoot, None, "演示工单", &rec.created_at)
            .unwrap()
            .id;
        let (first, _) = db.append_troubleshoot(ticket, &rec).unwrap();
        let (next, _) = db.append_troubleshoot(ticket, &rec).unwrap();
        assert_ne!(first, next);
        assert_eq!(db.get_session(ticket).unwrap().unwrap().turns.len(), 2);
        db.conn.lock().unwrap().execute_batch("CREATE TRIGGER fail BEFORE INSERT ON session_turns BEGIN SELECT RAISE(ABORT,'test'); END;").unwrap();
        assert!(db.append_troubleshoot(ticket, &rec).is_err());
        assert_eq!(db.list_records(10).unwrap().len(), 2);
        assert_eq!(db.list_sessions(None, 10).unwrap().len(), 1);
    }
    #[test]
    fn weekly_and_review_include_the_same_external_opinions() {
        let db = UserDb::open(std::path::Path::new(":memory:")).unwrap();
        let rec = NewRecord {
            created_at: "2026-12-15T12:00:00+08:00".into(),
            mode: "retrieval".into(),
            model: None,
            fault_code: None,
            load_type: None,
            symptom: "演示".into(),
            result_json: r#"{"external":{"channel":"mcp","steps":["演示待核对"]}}"#.into(),
            pack_id: None,
            pack_version: None,
        };
        let ticket = db
            .create_session(SessionKind::Troubleshoot, None, "演示", &rec.created_at)
            .unwrap()
            .id;
        let (record, _) = db.append_troubleshoot(ticket, &rec).unwrap();
        db.set_rating(record, Some(crate::Rating::Up)).unwrap();
        let week = db.workbench_stats(&rec.created_at).unwrap().week;
        assert_eq!(week.pending_confirm, 1);
        assert_eq!(week.useful_rate, Some(1.0));
        assert_eq!(
            db.analytics_report("all", &rec.created_at)
                .unwrap()
                .overview
                .pending_confirm_records,
            1
        );
    }
}
