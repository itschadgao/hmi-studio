use super::*;
use serde_json::json;
use std::sync::atomic::{AtomicUsize, Ordering};

const FIRST: &str = "11112222333344445555666677778888";
const SECOND: &str = "aaaabbbbccccddddeeeeffffaaaabbbb";
const NOW: &str = "2026-12-15T13:30:00+08:00";

fn local_pack_id(value: &Value) -> i64 {
    value.as_i64().unwrap() % (1 << 32)
}

struct Fixture {
    root: PathBuf,
    projects: Arc<SupportProjects>,
}

impl Fixture {
    fn new() -> Self {
        // Each test owns a fresh directory under Cargo's disposable test output.
        static NUMBER: AtomicUsize = AtomicUsize::new(0);
        let exe = std::env::current_exe().unwrap();
        let root = exe.parent().unwrap().join(format!(
            "support-{}-{}",
            std::process::id(),
            NUMBER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        let projects = SupportProjects::new(root.join("support"));
        let fixture = Self { root, projects };
        for id in [FIRST, SECOND] {
            fs::create_dir_all(fixture.projects.root.join(id)).unwrap();
            fs::create_dir(fixture.root.join(id)).unwrap();
            fixture.register(id, true);
        }
        fixture
    }

    fn register(&self, id: &str, registered: bool) {
        let folder = self.root.join(id);
        let name = "同名支持项目";
        fs::write(
            self.projects.root.join(id).join("project.json"),
            json!({"id":id, "name":name, "path":folder, "registered":registered}).to_string(),
        )
        .unwrap();
        fs::write(
            folder.join("HMIStudio.support.json"),
            json!({"id":id,"name":name}).to_string(),
        )
        .unwrap();
    }

    fn run(&self, id: &str, command: &str, args: Value) -> Value {
        self.projects
            .call(id, command, args)
            .unwrap_or_else(|e| panic!("{command}: {e}"))
    }

    fn ticket(&self) -> i64 {
        let site = self.run(
            FIRST,
            "create_project",
            json!({"name":"隔离测试现场","createdAt":NOW}),
        );
        let session = self.run(
            FIRST,
            "create_session",
            json!({
                "title":"离线测试工单","kind":"troubleshoot","projectId":site["id"],"createdAt":NOW,
            }),
        );
        session["id"].as_i64().unwrap()
    }
}

#[test]
fn rejects_missing_or_modified_identity_and_external_commands() {
    let f = Fixture::new();
    let p = &f.projects;
    assert!(p.call("../", "open_project", json!({})).is_err());
    let dir = p.root.join(FIRST);
    f.register(FIRST, false);
    assert!(p.call(FIRST, "open_project", json!({})).is_err());
    assert!(!dir.join("userdata.db").exists());
    f.register(FIRST, true);
    f.run(FIRST, "open_project", json!({}));
    f.run(FIRST, "userdb_status", json!({}));
    for command in ["mcp_enable", "mcp_record", "set_zoom", "sql", "ai_ask"] {
        assert!(p.call(FIRST, command, json!({})).is_err());
    }
    assert!(
        p.call(
            FIRST,
            "set_setting",
            json!({"key":"last_pack_path","value":"x"})
        )
        .is_err()
    );
    assert!(
        p.call(FIRST, "open_pack", json!({"path":dir.join("userdata.db")}))
            .is_err()
    );
    assert!(
        p.call(FIRST, "open_pack", json!({"path":"../untrusted.tskb"}))
            .is_err()
    );
    fs::write(
        f.root.join(FIRST).join("HMIStudio.support.json"),
        json!({"id":SECOND,"name":"同名支持项目"}).to_string(),
    )
    .unwrap();
    assert!(
        p.call(
            FIRST,
            "create_session",
            json!({"kind":"troubleshoot","title":"拒绝","createdAt":NOW})
        )
        .is_err()
    );
    f.register(FIRST, false);
    assert!(p.call(FIRST, "list_sessions", json!({"limit":10})).is_err());
    f.run(FIRST, "close_project", json!({}));
}

#[test]
fn no_pack_records_and_settings_stay_in_one_project() {
    let f = Fixture::new();
    f.run(FIRST, "open_project", json!({}));
    let session = f.ticket();
    for (ix, symptom) in ["离线受理", "复测记录"].iter().enumerate() {
        let item = f.run(
            FIRST,
            "session_troubleshoot",
            json!({"sessionId":session,"createdAt":NOW,"req":{"symptom":symptom}}),
        );
        assert_eq!(item["turn"]["seq"], ix + 1);
        assert_eq!(item["result"]["no_material"], true);
        assert_eq!(item["result"]["materials"], json!([]));
        let record = f.run(FIRST, "get_record", json!({"id":item["record_id"]}));
        assert!(record["pack_id"].is_null());
        assert_eq!(record["symptom"], *symptom);
    }
    f.run(
        FIRST,
        "set_setting",
        json!({"key":"ui.theme","value":"dark"}),
    );
    f.run(FIRST, "set_rating", json!({"id":1,"rating":"up"}));
    let report = f.run(FIRST, "analytics_report", json!({"range":"all","now":NOW}));
    assert_eq!(report["overview"]["up_count"], 1);
    assert_eq!(report["overview"]["total_troubleshoots"], 2);
    assert_eq!(report["overview"]["retrieval_troubleshoots"], 0);
    f.run(FIRST, "close_project", json!({}));
    assert!(f.projects.check_active(FIRST).is_err());
    f.run(SECOND, "open_project", json!({}));
    assert!(
        f.projects
            .call(FIRST, "delete_session", json!({"id":session}))
            .is_err()
    );
    f.run(FIRST, "close_project", json!({}));
    assert!(f.projects.check_active(SECOND).is_ok());
    assert_eq!(
        f.run(SECOND, "list_sessions", json!({"limit":20})),
        json!([])
    );
    assert_eq!(f.run(SECOND, "list_projects", json!({})), json!([]));
    assert_eq!(
        f.run(SECOND, "get_settings", json!({"prefix":"ui."})),
        json!({})
    );
    assert!(f.run(SECOND, "get_record", json!({"id":1})).is_null());
    f.run(FIRST, "open_project", json!({}));
    assert_eq!(
        f.run(FIRST, "get_settings", json!({"prefix":"ui."}))["ui.theme"],
        "dark"
    );
    let reopened = f.run(FIRST, "get_session", json!({"id":session}));
    assert_eq!(reopened["turns"].as_array().unwrap().len(), 2);
    assert_eq!(reopened["session"]["title"], "离线测试工单");
}

#[test]
fn draft_needs_review_and_all_exports_are_local_and_unique() {
    let f = Fixture::new();
    f.run(FIRST, "open_project", json!({}));
    let ticket = f.ticket();
    let record = f.run(
        FIRST,
        "session_troubleshoot",
        json!({"sessionId":ticket,"createdAt":NOW,"req":{"symptom":"演示输入"}}),
    );
    let id = &record["record_id"];
    let mut draft = json!({"title":"演示","symptom":"测试","root_cause":"待确认","resolution":"待确认","desensitized":false,
        "fault_code":null,"load_type":null,"model":null});
    f.run(
        FIRST,
        "save_case_draft",
        json!({"recordId":id,"draft":draft}),
    );
    assert_eq!(
        f.run(FIRST, "load_case_draft", json!({"recordId":id})),
        draft
    );
    assert!(
        f.projects
            .call(
                FIRST,
                "export_case",
                json!({"recordId":id,"draft":draft,"exportedAt":NOW})
            )
            .is_err()
    );
    draft["desensitized"] = true.into();
    let report = json!({
        "title":"演示/目录","template":"troubleshoot","info":[["设备型号",""]],
        "sections":[{"title":"故障现象","body":"测试"}],"is_demo":true
    });
    let deck = json!({"title":"演示","theme":"paper","is_demo":true,"slides":[{"title":"演示首页","layout":"cover"}]});
    for (command, args, ext) in [
        (
            "export_case",
            json!({"recordId":id,"draft":draft,"exportedAt":NOW}),
            "json",
        ),
        (
            "export_report",
            json!({"recordId":id,"report":report,"format":"docx","exportedAt":NOW}),
            "docx",
        ),
        (
            "export_ppt",
            json!({"deck":deck,"format":"pptx","exportedAt":NOW}),
            "pptx",
        ),
        (
            "export_analytics_csv",
            json!({"range":"all","now":NOW,"exportedAt":NOW}),
            "csv",
        ),
    ] {
        let out = f.run(FIRST, command, args.clone());
        assert_ne!(out, f.run(FIRST, command, args));
        let file = Path::new(out.as_str().unwrap());
        assert_eq!(file.extension().unwrap(), ext);
        assert!(file.starts_with(f.projects.root.join(FIRST).join("导出")));
        assert!(fs::metadata(file).unwrap().len() > 64);
        f.run(SECOND, "open_project", json!({}));
        assert!(
            f.projects
                .call(SECOND, "reveal_export_file", json!({"path":file}))
                .is_err()
        );
        f.run(FIRST, "open_project", json!({}));
    }
}

#[test]
fn solved_tickets_become_searchable_cases_only_after_cause_and_remedy_are_written() {
    let f = Fixture::new();
    f.run(FIRST, "open_project", json!({}));
    let local = || f.run(FIRST, "list_local_cases", json!({}));
    let ticket = f.ticket();
    let turn = |symptom: &str| {
        f.run(FIRST, "session_troubleshoot",
            json!({"sessionId":ticket,"createdAt":NOW,"req":{"symptom":symptom,"fault_code":"Er02-0"}}))["record_id"].clone()
    };
    let first = turn("上电报警");
    let second = turn("更换线缆后复测");
    assert_eq!(local(), json!({"cases":[],"waiting":[]}));
    f.run(FIRST, "set_rating", json!({"id":second,"rating":"up"}));
    assert_eq!(local()["waiting"], json!([]), "a useful result is not a solved ticket");
    let solve = |time: Value| f.run(FIRST, "set_ticket_solved", json!({"sessionId":ticket,"solvedAt":time}));
    solve(json!(NOW));
    solve(Value::Null);
    assert_eq!(local()["waiting"], json!([]));
    solve(json!(NOW));
    let marks = || f.run(FIRST, "get_settings", json!({"prefix":"ticket_solved:"}));
    assert_eq!(marks().as_object().unwrap().len(), 1);
    // One reminder per ticket, for its latest round.
    let waiting = local()["waiting"].clone();
    assert_eq!(waiting.as_array().unwrap().len(), 1);
    assert_eq!(waiting[0]["record_id"], second);
    assert_eq!(waiting[0]["session_id"], ticket);

    let mut draft = json!({"title":"编码器线缆破损","model":"DA200系列","fault_code":"Er02-0","load_type":null,
        "symptom":"上电报警","root_cause":"","resolution":"更换线缆","desensitized":false});
    f.run(FIRST, "save_case_draft", json!({"recordId":first,"draft":draft}));
    assert_eq!(local()["cases"], json!([]));
    assert_eq!(local()["waiting"].as_array().unwrap().len(), 1);
    draft["root_cause"] = "拖链处线缆断线".into();
    f.run(FIRST, "save_case_draft", json!({"recordId":first,"draft":draft}));
    let done = local();
    assert_eq!(done["waiting"], json!([]));
    assert_eq!(done["cases"][0]["root_cause"], "拖链处线缆断线");
    assert_eq!(done["cases"][0]["session_id"], ticket);
    assert_eq!(done["cases"][0]["is_demo"], false);
    f.run(SECOND, "open_project", json!({}));
    assert_eq!(f.run(SECOND, "list_local_cases", json!({})), json!({"cases":[],"waiting":[]}));
    f.run(FIRST, "open_project", json!({}));
    f.run(FIRST, "delete_session", json!({"id":ticket}));
    assert_eq!(local(), json!({"cases":[],"waiting":[]}));
    assert_eq!(marks(), json!({}));
}

#[test]
#[ignore = "Set HMI_TEST_SERVO_PACK to the released 2026.12.2 servo pack"]
fn servo_pack_serves_structured_alarms_per_series() {
    let path = PathBuf::from(std::env::var_os("HMI_TEST_SERVO_PACK").unwrap());
    let before = fs::read(&path).unwrap();
    let f = Fixture::new();
    f.run(FIRST, "open_project", json!({}));
    f.run(FIRST, "install_pack", json!({"line":"servo","path":path}));
    let codes = |query: &str, series: Option<&str>| {
        f.run(FIRST, "list_fault_codes", json!({"query":query,"productSeries":series,"limit":500}))
    };
    for (series, count) in [("DA180系列", 86), ("DA200系列", 72), ("DA200A系列", 108)] {
        assert_eq!(codes("", Some(series)).as_array().unwrap().len(), count, "{series}");
    }
    let hit = codes("ER02-9", Some("DA180系列"));
    assert_eq!(hit[0]["code"], "Er02-9");
    assert_eq!(hit[0]["page"], 236);
    assert_eq!(hit[0]["print_page"], 230);
    let found = f.run(FIRST, "search_materials", json!({"query":"Er25-c","productSeries":"DA200A系列","limit":5}));
    assert_eq!(found[0]["page_start"], 105);
    assert_eq!(fs::read(&path).unwrap(), before);
}

const DEVICE: &str = "0987654321ab";
fn device_request() -> Value {
    json!({
        "source":{
            "workspaceId":SECOND, "workspaceName":"隔离项目", "deviceId":DEVICE,
            "revision":"1234567890abcdef12345678","code":"演示编号", "name":"演示设备",
            "brand":"", "model":"台账型号", "evidence":"内部证据甲", "reference":"内部出处乙"
        },
        "req":{"model":null,"fault_code":null,"load_type":null,"symptom":"演示输入"},
        "title":"演示工单", "createdAt":NOW
    })
}

#[test]
fn device_history_uses_both_stable_keys_and_never_exports_internal_context() {
    let f = Fixture::new();
    f.run(FIRST, "open_project", json!({}));
    let req = device_request();
    let key = json!({"workspaceId":SECOND,"deviceId":DEVICE});
    let ticket = f.run(FIRST, "create_device_ticket", req.clone());
    let session = json!({"sessionId":ticket["id"]});
    assert_eq!(ticket["turn_count"], 1);
    assert_eq!(ticket["kind"], "troubleshoot");
    assert_eq!(ticket["pending_feedback"], true);
    let detail = f.run(FIRST, "get_session", json!({"id":ticket["id"]}));
    let rid = &detail["turns"][0]["record_id"];
    let record = f.run(FIRST, "get_record", json!({"id":rid}));
    assert!(record["pack_id"].is_null());
    assert!(record["model"].is_null());
    let retrieval: Value = serde_json::from_str(record["result_json"].as_str().unwrap()).unwrap();
    assert_eq!(retrieval["no_material"], true);
    let report = json!({
        "title":"演示报告","template":"troubleshoot","info":[["设备型号",""]],
        "sections":[{"title":"故障现象","body":"测试"}],"is_demo":true
    });
    let file = f.run(
        FIRST,
        "export_report",
        json!({"recordId":rid,"report":report,"format":"md","exportedAt":NOW}),
    );
    let content = fs::read_to_string(file.as_str().unwrap()).unwrap();
    for internal in ["台账型号", "内部证据甲", "内部出处乙"] {
        assert!(!record.to_string().contains(internal));
        assert!(!content.contains(internal));
        assert!(!detail.to_string().contains(internal));
    }
    for (field, value) in [("workspaceId", "local"), ("deviceId", "aaaaaaaaaaaa")] {
        let mut other = req.clone();
        other["source"][field] = value.into();
        f.run(FIRST, "create_device_ticket", other);
    }
    assert_eq!(
        f.run(FIRST, "list_device_tickets", key.clone()),
        json!([ticket])
    );
    let mut changed = req.clone();
    changed["source"]["revision"] = "b".repeat(24).into();
    changed["source"]["code"] = "更新后的编号".into();
    changed["source"]["name"] = "更新后的名称".into();
    let newer = f.run(FIRST, "create_device_ticket", changed);
    f.run(SECOND, "open_project", json!({}));
    assert_eq!(f.run(SECOND, "list_device_tickets", key.clone()), json!([]));
    assert!(f.run(SECOND, "ticket_source", session.clone()).is_null());
    assert!(
        f.projects
            .call(FIRST, "create_device_ticket", req.clone())
            .is_err()
    );
    f.run(FIRST, "open_project", json!({}));
    assert_eq!(f.run(FIRST, "ticket_source", session), req["source"]);
    assert_eq!(
        f.run(FIRST, "list_device_tickets", key),
        json!([newer, ticket])
    );
}

#[test]
fn invalid_source_cannot_create_any_partial_records() {
    let f = Fixture::new();
    f.run(FIRST, "open_project", json!({}));
    for (field, value) in [
        ("workspaceId", "wrong".into()),
        ("deviceId", "000".into()),
        ("revision", "r1".into()),
        ("evidence", "字".repeat(4001)),
        ("reference", "字".repeat(2201)),
        ("name", " ".into()),
        ("brand", "字".repeat(81)),
        ("model", "字".repeat(81)),
        ("unexpected", "extra".into()),
    ] {
        let mut request = device_request();
        request["source"][field] = value.into();
        assert!(
            f.projects
                .call(FIRST, "create_device_ticket", request)
                .is_err(),
            "{field}"
        );
    }
    assert_eq!(
        f.run(FIRST, "list_sessions", json!({"limit":10})),
        json!([])
    );
    assert_eq!(f.run(FIRST, "list_records", json!({"limit":10})), json!([]));
    let mut request = device_request();
    request["source"]["evidence"] = "字".repeat(4000).into();
    request["source"]["reference"] = "字".repeat(2200).into();
    let ticket = f.run(FIRST, "create_device_ticket", request.clone());
    assert_eq!(
        f.run(FIRST, "ticket_source", json!({"sessionId":ticket["id"]})),
        request["source"]
    );
}

#[test]
#[ignore = "Set HMI_TEST_SUPPORT_PACK to a local public .tskb file for read-only validation"]
fn public_pack_search_and_reopen() {
    let path = PathBuf::from(std::env::var_os("HMI_TEST_SUPPORT_PACK").unwrap());
    let before = fs::read(&path).unwrap();
    let f = Fixture::new();
    f.run(FIRST, "open_project", json!({}));
    let pack = f.run(FIRST, "open_pack", json!({"path":path}));
    let docs = f.run(FIRST, "list_documents", json!({}));
    assert!(!docs.as_array().unwrap().is_empty());
    let bad = f.root.join("bad.tskb");
    fs::write(&bad, "invalid").unwrap();
    assert!(
        f.projects
            .call(FIRST, "open_pack", json!({"path":bad}))
            .is_err()
    );
    assert_eq!(f.run(FIRST, "current_pack", json!({})), pack);
    let ticket = f.ticket();
    let lookup = f.run(
        FIRST,
        "session_lookup",
        json!({
            "sessionId":ticket, "query":"P00.00", "limit":10, "createdAt":NOW
        }),
    );
    let source: Value =
        serde_json::from_str(lookup["turn"]["params_json"].as_str().unwrap()).unwrap();
    for key in ["pack_id", "pack_version", "demo"] {
        assert_eq!(source[key], pack[key]);
    }
    let record = f.run(
        FIRST,
        "session_troubleshoot",
        json!({"sessionId":ticket,"createdAt":NOW,"req":{"symptom":"P00.00"}}),
    );
    let stored = f.run(FIRST, "get_record", json!({"id":record["record_id"]}));
    assert_eq!(stored["pack_version"], pack["pack_version"]);
    let review = f.run(FIRST, "analytics_report", json!({"range":"all","now":NOW}));
    if pack["demo"] == true {
        assert_eq!(review["overview"]["demo_record_count"], 1);
        let file = f.run(FIRST,"export_case",json!({
            "recordId":record["record_id"],"exportedAt":NOW,
            "draft":{"title":"演示","symptom":"测试","root_cause":"待确认","resolution":"待确认","desensitized":true}
        }));
        let data: Value =
            serde_json::from_slice(&fs::read(file.as_str().unwrap()).unwrap()).unwrap();
        assert_eq!(data["demo"], true);
        assert_eq!(data["document"]["source_class"], "demo");
    }
    if pack["pack_version"] == "2026.10.8" {
        assert_eq!(docs.as_array().unwrap().len(), 13);
        let params = f.run(FIRST, "lookup_parameter", json!({"code":"P00.00"}));
        assert!(params.as_array().unwrap().len() >= 2);
        let text = f.run(
            FIRST,
            "search_materials",
            json!({"query":"P00.00","limit":10}),
        );
        assert!(!text.as_array().unwrap().is_empty());
        let detail = f.run(
            FIRST,
            "chunk_context",
            json!({"chunkId":text[0]["chunk_id"],"before":1,"after":1}),
        );
        assert!(!detail.as_array().unwrap().is_empty());
        assert_eq!(record["result"]["no_material"], false);
        let mut request = device_request();
        request["query"] = "P00.00".into();
        request["req"]["model"] = "Goodrive350A系列".into();
        request["req"]["fault_code"] = "CE".into();
        request["req"]["symptom"] = "演示现象".into();
        request["documentId"] = 10.into();
        request["page"] = 41.into();
        let item = f.run(FIRST, "create_device_ticket", request.clone());
        let detail = f.run(FIRST, "get_session", json!({"id":item["id"]}));
        let linked = f.run(
            FIRST,
            "get_record",
            json!({"id":detail["turns"][0]["record_id"]}),
        );
        let snapshot: Value =
            serde_json::from_str(linked["result_json"].as_str().unwrap()).unwrap();
        assert_eq!(linked["pack_id"], pack["pack_id"]);
        assert_eq!(linked["pack_version"], pack["pack_version"]);
        assert_eq!(linked["model"], "Goodrive350A系列");
        assert_eq!(linked["symptom"], "演示现象");
        assert_eq!(snapshot["query"], "P00.00");
        assert_eq!(snapshot["materials"][0]["param"]["code"], "P00.00");
        assert_eq!(snapshot["materials"][0]["print_page_start"], 31);
        assert_eq!(snapshot["materials"][0]["page_start"], 41);
        assert_eq!(snapshot["materials"][0]["doc_version"], "V1.1");
        assert!(
            snapshot["materials"][0]["document_title"]
                .as_str()
                .unwrap()
                .contains("GD350A-S")
        );
        for key in ["materials", "fault_codes"] {
            let hits = snapshot[key].as_array().unwrap();
            assert!(!hits.is_empty());
            assert!(
                hits.iter()
                    .all(|hit| hit["product_series"] == "Goodrive350A系列"
                        && local_pack_id(&hit["document_id"]) == 10)
            );
        }
        assert_eq!(snapshot["no_material"], false);
        assert!(!linked.to_string().contains("台账型号"));
        assert!(!linked.to_string().contains("内部出处乙"));
        let mut source = f.run(FIRST, "ticket_source", json!({"sessionId":item["id"]}));
        let basis = source.as_object_mut().unwrap().remove("basis").unwrap();
        assert_eq!(source, request["source"]);
        for field in [
            "GD350A-S",
            "V1.1",
            "P00.00",
            "印刷第 31 页",
            "PDF 第 41 页",
            "2026.10.8",
        ] {
            assert!(
                basis.as_str().unwrap().contains(field),
                "{field} absent from {basis}"
            );
        }
        for field in ["台账型号", "内部出处乙", "内部证据甲", "演示现象"] {
            assert!(!basis.as_str().unwrap().contains(field));
        }
        request["page"] = 999999.into();
        let uncertain = f.run(FIRST, "create_device_ticket", request.clone());
        let citation = f.run(FIRST, "ticket_source", json!({"sessionId":uncertain["id"]}));
        assert!(!citation["basis"].as_str().unwrap().contains("页"));
        request["documentId"] = 1.into();
        assert!(
            f.projects
                .call(FIRST, "create_device_ticket", request.clone())
                .is_err()
        );
        request["documentId"] = Value::Null;
        let initial_result = |data: Value| {
            let item = f.run(FIRST, "create_device_ticket", data);
            let detail = f.run(FIRST, "get_session", json!({"id":item["id"]}));
            let linked = f.run(
                FIRST,
                "get_record",
                json!({"id":detail["turns"][0]["record_id"]}),
            );
            serde_json::from_str::<Value>(linked["result_json"].as_str().unwrap()).unwrap()
        };
        let series_only = initial_result(request.clone());
        assert_eq!(series_only["materials"][0]["param"]["code"], "P00.00");
        for key in ["materials", "fault_codes"] {
            let hits = series_only[key].as_array().unwrap();
            assert!(!hits.is_empty());
            assert!(
                hits.iter()
                    .all(|hit| hit["product_series"] == "Goodrive350A系列")
            );
        }
        request["req"]["model"] = "未收录系列".into();
        assert_eq!(initial_result(request.clone())["no_material"], true);
        request["req"]["model"] = Value::Null;
        let unrestricted = initial_result(request);
        for key in ["materials", "fault_codes"] {
            assert!(
                unrestricted[key]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|hit| hit["product_series"] == "Goodrive10系列")
            );
        }
    }
    f.run(FIRST, "close_project", json!({}));
    f.run(SECOND, "open_project", json!({}));
    assert!(f.run(SECOND, "restore_last_pack", json!({}))["info"].is_object());
    f.run(FIRST, "open_project", json!({}));
    assert_eq!(f.run(FIRST, "restore_last_pack", json!({}))["info"], pack);
    f.run(FIRST, "close_project", json!({}));
    assert_eq!(fs::read(path).unwrap(), before);
}

#[test]
#[ignore = "Requires the local public invt-gd-2026.10.8 pack"]
fn ordinary_ticket_uses_the_exact_selected_series() {
    const SERIES: &str = "Goodrive350系列";
    let path = PathBuf::from(std::env::var_os("HMI_TEST_SUPPORT_PACK").unwrap());
    let before = fs::read(&path).unwrap();
    let f = Fixture::new();
    f.run(FIRST, "open_project", json!({}));
    let pack = f.run(FIRST, "open_pack", json!({"path":path}));
    assert_eq!(pack["pack_version"], "2026.10.8");
    assert!(
        pack["product_series"]
            .as_array()
            .unwrap()
            .contains(&json!(SERIES))
    );
    let ticket = f.ticket();
    let add = |model: Option<&str>, code: Option<&str>, symptom: &str| {
        let turn = f.run(
            FIRST,
            "session_troubleshoot",
            json!({
                "sessionId":ticket,"createdAt":NOW,
                "req":{"model":model,"symptom":symptom,"fault_code":code}
            }),
        );
        let stored = f.run(FIRST, "get_record", json!({"id":turn["record_id"]}));
        assert_eq!(stored["model"], json!(model));
        let snapshot: Value =
            serde_json::from_str(stored["result_json"].as_str().unwrap()).unwrap();
        for key in ["materials", "fault_codes", "similar_cases"] {
            assert_eq!(snapshot[key], turn["result"][key]);
        }
        snapshot
    };

    let first = add(Some(SERIES), None, "P00.00");
    assert_eq!(first["materials"][0]["param"]["code"], "P00.00");
    assert_eq!(first["materials"][0]["page_start"], 85);
    let second = add(Some(SERIES), Some("CE"), "复核故障码");
    assert!(!second["fault_codes"].as_array().unwrap().is_empty());
    for snapshot in [&first, &second] {
        for key in ["materials", "fault_codes", "similar_cases"] {
            assert!(
                snapshot[key]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|hit| hit["product_series"] == SERIES)
            );
        }
    }
    for model in [None, Some("Goodrive350"), Some(" Goodrive350系列 ")] {
        let unscoped = add(model, Some("CE"), "P00.00");
        assert!(
            unscoped["fault_codes"]
                .as_array()
                .unwrap()
                .iter()
                .any(|hit| hit["product_series"] != SERIES)
        );
    }
    f.run(FIRST, "close_project", json!({}));
    assert_eq!(fs::read(path).unwrap(), before);
}

#[test]
#[ignore = "Requires public invt-gd-2026.10.8 and a different local demo pack"]
fn bound_device_followup_preserves_scope_and_rejects_reused_document_ids() {
    let public = PathBuf::from(std::env::var_os("HMI_TEST_SUPPORT_PACK").unwrap());
    let demo = PathBuf::from(std::env::var_os("HMI_TEST_SUPPORT_OTHER").unwrap());
    let f = Fixture::new();
    f.run(FIRST, "open_project", json!({}));
    let unbound = f.run(FIRST, "create_device_ticket", device_request());
    let pack = f.run(FIRST, "open_pack", json!({"path":public}));
    assert_eq!(pack["pack_version"], "2026.10.8");
    let mut req = device_request();
    req["query"] = "P00.00".into();
    req["req"]["model"] = "Goodrive350系列".into();
    req["documentId"] = 13.into();
    req["page"] = 85.into();
    let ticket = f.run(FIRST, "create_device_ticket", req.clone());
    let key = json!({"sessionId":ticket["id"]});
    let basis = f.run(FIRST, "ticket_source", key.clone())["basis"].clone();
    assert!(basis.as_str().unwrap().contains("印刷第 75 页"));
    assert!(basis.as_str().unwrap().contains("PDF 第 85 页"));
    req["documentId"] = Value::Null;
    let series = f.run(FIRST, "create_device_ticket", req);
    let add = |id: &Value, symptom: &str| {
        f.run(
            FIRST,
            "session_troubleshoot",
            json!({
                "sessionId":id, "createdAt":NOW,
                "req":{"symptom":symptom,"model":"Goodrive10系列","fault_code":"CE"}
            }),
        )
    };
    let check_unverified = |id: &Value| {
        let turn = add(id, "P00.00");
        let record = f.run(FIRST, "get_record", json!({"id":turn["record_id"]}));
        assert!(record["pack_id"].is_null());
        assert!(record["pack_version"].is_null());
        assert_eq!(record["symptom"], "P00.00");
        assert_eq!(turn["result"]["no_material"], true);
        assert_eq!(turn["result"]["fault_codes"], json!([]));
        assert_eq!(turn["result"]["materials"], json!([]));
    };
    check_unverified(&unbound["id"]);
    let check_bound = |id: &Value| {
        let turn = add(id, "仿真复核，等待核对反馈来源");
        let record = f.run(FIRST, "get_record", json!({"id":turn["record_id"]}));
        assert_eq!(record["pack_version"], "2026.10.8");
        assert_eq!(record["model"], "Goodrive350系列");
        assert!(!turn["result"]["query"].as_str().unwrap().contains("P00.00"));
        for key in ["materials", "fault_codes"] {
            let hits = turn["result"][key].as_array().unwrap();
            assert!(!hits.is_empty());
            assert!(
                hits.iter()
                    .all(|hit| hit["product_series"] == "Goodrive350系列"
                        && local_pack_id(&hit["document_id"]) == 13)
            );
        }
    };
    check_bound(&ticket["id"]);
    check_bound(&series["id"]);
    let feedback = f.run(FIRST,"session_troubleshoot",json!({
        "sessionId":ticket["id"], "createdAt":NOW,
        "req":{"symptom":"仿真复核，等待核对反馈来源","model":null,"fault_code":null,"load_type":null}
    }));
    assert!(
        feedback["result"]["fault_codes"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert!(
        feedback["result"]["materials"]
            .as_array()
            .unwrap()
            .iter()
            .all(|m| local_pack_id(&m["document_id"]) == 13
                && m["product_series"] == "Goodrive350系列")
    );
    f.run(FIRST, "close_project", json!({}));
    f.run(FIRST, "open_project", json!({}));
    check_unverified(&ticket["id"]);
    f.run(FIRST, "restore_last_pack", json!({}));
    check_bound(&ticket["id"]);
    // Simulate changed file contents even though pack identity metadata is unchanged.
    f.projects
        .active
        .lock()
        .unwrap()
        .as_mut()
        .unwrap()
        .packs
        .invalidate_digest_for_test(super::packs::Line::Vfd);
    check_unverified(&ticket["id"]);
    let other = f.run(FIRST, "install_pack", json!({"line":"vfd","path":demo}));
    assert_eq!(other["demo"], true);
    check_unverified(&ticket["id"]);
    assert_eq!(f.run(FIRST, "ticket_source", key)["basis"], basis);
    let doc = f.run(FIRST, "list_documents", json!({}))[0].clone();
    let mut demo_request = device_request();
    demo_request["documentId"] = doc["document_id"].clone();
    demo_request["req"]["model"] = doc["product_series"].clone();
    let demo_item = f.run(FIRST, "create_device_ticket", demo_request);
    assert!(
        f.run(FIRST, "ticket_source", json!({"sessionId":demo_item["id"]}))
            .get("basis")
            .is_none()
    );
    f.run(FIRST, "open_pack", json!({"path":public}));
    check_bound(&ticket["id"]);
}

fn synthetic_pack(path: &Path, pack_id: &str, version: &str, series: &str, text: &str, demo: bool) {
    use rusqlite::{Connection, params};
    let db = Connection::open(path).unwrap();
    db.execute_batch(
        "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         CREATE TABLE documents (id INTEGER PRIMARY KEY, title TEXT, doc_type TEXT,
            product_series TEXT, doc_version TEXT, source_class TEXT, file_name TEXT);
         CREATE TABLE chunks (id INTEGER PRIMARY KEY, document_id INTEGER, ordinal INTEGER,
            section TEXT, page_start INTEGER, page_end INTEGER, print_page_start INTEGER,
            print_page_end INTEGER, kind TEXT, text TEXT);
         CREATE VIRTUAL TABLE chunks_fts USING fts5(text);
         CREATE TABLE fault_codes (id INTEGER PRIMARY KEY, document_id INTEGER, product_series TEXT,
            code TEXT, code_norm TEXT, name TEXT, description TEXT, section TEXT, page INTEGER, print_page INTEGER);
         CREATE TABLE cases (id INTEGER PRIMARY KEY, document_id INTEGER, title TEXT, product_series TEXT,
            model TEXT, fault_code TEXT, load_type TEXT, symptom TEXT, root_cause TEXT, resolution TEXT,
            reviewed_at TEXT);
         CREATE TABLE params (id INTEGER PRIMARY KEY, chunk_id INTEGER, document_id INTEGER,
            product_series TEXT, code TEXT, code_norm TEXT, name TEXT, default_value TEXT, change_mark TEXT,
            setting_range TEXT, description TEXT, group_name TEXT, has_figure INTEGER, page INTEGER,
            print_page INTEGER);",
    ).unwrap();
    let series_json = json!([series]).to_string();
    for (key, value) in [
        ("format_version", "3"),
        ("pack_id", pack_id),
        ("pack_version", version),
        ("title", text),
        ("product_series", &series_json),
        ("built_at", NOW),
        ("builder", "Synthetic test fixture"),
        ("demo", if demo { "true" } else { "false" }),
    ] {
        db.execute("INSERT INTO meta VALUES (?1, ?2)", [key, value])
            .unwrap();
    }
    let source = if demo { "demo" } else { "public" };
    db.execute(
        "INSERT INTO documents VALUES
        (13, ?1, 'manual', ?2, ?3, ?4, NULL), (14, ?1, 'case', ?2, ?3, ?4, NULL)",
        params![text, series, version, source],
    )
    .unwrap();
    db.execute(
        "INSERT INTO chunks VALUES
        (101, 13, 0, 'Parameters', 85, 85, 75, 75, 'param', ?1),
        (102, 14, 0, 'Case', 1, 1, 1, 1, 'text', ?1)",
        [text],
    )
    .unwrap();
    db.execute("INSERT INTO chunks_fts(rowid,text) VALUES (101, 'p0000 p00 00 ce synthetic'), (102, 'ce synthetic case')", []).unwrap();
    db.execute("INSERT INTO fault_codes VALUES (55,13,?1,'CE','ce',?2,'Synthetic fault','Parameters',85,75)",
        [series, text]).unwrap();
    db.execute(
        "INSERT INTO cases VALUES
        (40,14,?1,?2,NULL,'CE',NULL,'Synthetic case','Sample','Sample','2026-12-15')",
        [text, series],
    )
    .unwrap();
    db.execute(
        "INSERT INTO params VALUES
        (53,101,13,?1,'P00.00','p0000',?2,NULL,NULL,NULL,'Synthetic parameter','P00',0,85,75)",
        [series, text],
    )
    .unwrap();
}

#[test]
fn simultaneous_packs_keep_colliding_ids_and_historical_device_sources_distinct() {
    let f = Fixture::new();
    f.run(FIRST, "open_project", json!({}));
    let vfd = f.root.join("vfd.tskb");
    let servo = f.root.join("servo.tskb");
    let plc = f.root.join("plc.tskb");
    let servo_two = f.root.join("servo-two.tskb");
    let vfd_two = f.root.join("vfd-two.tskb");
    let conflict = f.root.join("conflict.tskb");
    synthetic_pack(&vfd, "invt-vfd", "1", "Sample VFD", "VFD old", false);
    synthetic_pack(
        &servo,
        "invt-servo",
        "1",
        "Sample Servo",
        "Servo old",
        false,
    );
    synthetic_pack(&plc, "invt-plc", "1", "Sample PLC", "PLC old", false);
    synthetic_pack(
        &servo_two,
        "invt-servo",
        "2",
        "Sample Servo",
        "Servo new",
        false,
    );
    synthetic_pack(&vfd_two, "invt-vfd", "2", "Sample VFD", "VFD new", false);
    synthetic_pack(
        &conflict,
        "invt-vfd",
        "1",
        "Sample VFD",
        "VFD conflicting bytes",
        false,
    );
    let require_error = |name, args| assert!(f.projects.call(FIRST, name, args).is_err(), "{name}");
    require_error("install_pack", json!({"line":"servo","path":vfd}));
    for (line, path) in [("vfd", &vfd), ("servo", &servo), ("plc", &plc)] {
        f.run(FIRST, "install_pack", json!({"line":line,"path":path}));
    }
    let info = f.run(FIRST, "current_pack", json!({}));
    assert_eq!(info["pack_id"], "multi-pack");
    assert_eq!(info["members"].as_array().unwrap().len(), 3);
    assert_eq!(info["filter"], "all");
    assert_eq!(f.run(FIRST, "pack_stats", json!({}))["manuals"], 3);
    for (name, params, id) in [
        ("lookup_parameter", json!({"code":"P00.00"}), "id"),
        (
            "list_fault_codes",
            json!({"query":"CE","limit":30}),
            "document_id",
        ),
        ("list_pack_cases", json!({"limit":30}), "case_id"),
    ] {
        let response = f.run(FIRST, name, params);
        let hits = response.as_array().unwrap();
        assert_eq!(hits.len(), 3, "{name}");
        assert_eq!(
            hits.iter()
                .map(|hit| hit[id].as_i64().unwrap())
                .collect::<std::collections::BTreeSet<_>>()
                .len(),
            3
        );
        assert!(
            hits.iter()
                .all(|hit| hit["pack_source"]["sha256"].as_str().unwrap().len() == 64)
        );
    }
    let materials = f.run(
        FIRST,
        "search_materials",
        json!({"query":"P00.00","limit":30}),
    );
    let by_line = |line: &str| {
        materials
            .as_array()
            .unwrap()
            .iter()
            .find(|hit| hit["pack_source"]["line"] == line && hit["param"].is_object())
            .unwrap()
    };
    let first = by_line("vfd");
    let second = by_line("servo");
    assert_eq!(
        local_pack_id(&first["chunk_id"]),
        local_pack_id(&second["chunk_id"])
    );
    assert_ne!(first["chunk_id"], second["chunk_id"]);
    assert_eq!(first["param"]["pack_source"], first["pack_source"]);
    let narrow = f.run(FIRST, "select_pack_line", json!({"line":"plc"}));
    assert_eq!(narrow["pack_id"], "invt-plc");
    assert_eq!(narrow["members"].as_array().unwrap().len(), 3);
    let plc_params = f.run(FIRST, "lookup_parameter", json!({"code":"P00.00"}));
    assert_eq!(plc_params[0]["pack_source"]["line"], "plc");
    assert_eq!(plc_params.as_array().unwrap().len(), 1);
    let ctx = f.run(
        FIRST,
        "chunk_context",
        json!({
            "chunkId":first["chunk_id"], "packSource":first["pack_source"], "before":1, "after":1
        }),
    );
    assert_eq!(ctx[0]["text"], "VFD old");
    require_error(
        "chunk_context",
        json!({
            "chunkId":first["chunk_id"], "packSource":second["pack_source"], "before":1, "after":1
        }),
    );
    require_error("document_outline", json!({"documentId":13}));
    require_error("install_pack", json!({"line":"vfd","path":conflict}));
    assert_eq!(f.run(FIRST, "current_pack", json!({})), narrow);
    let mut device = device_request();
    device["req"]["model"] = "Sample VFD".into();
    device["req"]["fault_code"] = "CE".into();
    device["documentId"] = first["document_id"].clone();
    device["query"] = "P00.00".into();
    let ticket = f.run(FIRST, "create_device_ticket", device);
    let append = || {
        f.run(FIRST, "session_troubleshoot", json!({
        "sessionId":ticket["id"],"createdAt":NOW,"req":{"symptom":"P00.00","fault_code":"CE"}
    }))
    };
    let first_turn = append();
    assert_eq!(
        first_turn["result"]["materials"][0]["pack_source"],
        first["pack_source"]
    );
    f.run(
        FIRST,
        "install_pack",
        json!({"line":"servo","path":servo_two}),
    );
    assert_eq!(
        append()["result"]["materials"][0]["pack_source"],
        first["pack_source"]
    );
    f.run(FIRST, "install_pack", json!({"line":"vfd","path":vfd_two}));
    assert_eq!(append()["result"]["no_material"], true);
    require_error(
        "chunk_context",
        json!({"chunkId":first["chunk_id"],"before":1,"after":1}),
    );
    let lookup = f.run(
        FIRST,
        "session_lookup",
        json!({
            "sessionId":ticket["id"],"createdAt":NOW,"query":"P00.00","limit":20
        }),
    );
    assert!(
        lookup["hits"]
            .as_array()
            .unwrap()
            .iter()
            .all(|hit| hit["pack_source"].is_object())
    );
    f.run(FIRST, "install_pack", json!({"line":"vfd","path":vfd}));
    assert_eq!(
        append()["result"]["materials"][0]["chunk_id"],
        first["chunk_id"]
    );
    f.run(FIRST, "close_project", json!({}));
    let plc_displaced = f.root.join("plc-displaced.tskb");
    fs::rename(&plc, &plc_displaced).unwrap();
    f.run(SECOND, "open_project", json!({}));
    // Packs belong to this computer, not to the project that added them.
    let shared = f.run(SECOND, "restore_last_pack", json!({}));
    assert!(shared["info"]["members"].as_array().is_some_and(|items| items.len() >= 2));
    f.run(FIRST, "open_project", json!({}));
    assert_eq!(
        f.run(FIRST, "restore_last_pack", json!({}))["info"]["members"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let slots = f.run(FIRST, "pack_slots", json!({}));
    assert_eq!(slots[2]["line"], "plc");
    assert!(slots[2]["info"].is_null());
    assert!(slots[2]["error"].is_string());
    require_error("select_pack_line", json!({"line":"plc"}));
    assert_eq!(f.run(FIRST, "current_pack", json!({}))["filter"], "all");
    f.run(FIRST, "remove_pack", json!({"line":"plc"}));
    assert_eq!(
        f.run(FIRST, "pack_slots", json!({}))
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        append()["result"]["materials"][0]["chunk_id"],
        first["chunk_id"]
    );
}

#[test]
fn product_line_limits_search_before_truncation_and_intersects_the_workbench_filter() {
    let f = Fixture::new();
    f.run(FIRST, "open_project", json!({}));
    for line in ["vfd", "servo", "plc"] {
        let path = f.root.join(format!("line-{line}.tskb"));
        synthetic_pack(
            &path,
            &format!("invt-{line}"),
            "1",
            "合成共用系列",
            line,
            false,
        );
        f.run(FIRST, "install_pack", json!({"line":line,"path":path}));
    }
    for (command, query) in [("list_fault_codes", "CE"), ("search_materials", "P00.00")] {
        let args = json!({"query":query,"productSeries":"合成共用系列","limit":1});
        let all = f.run(FIRST, command, args.clone());
        assert_eq!(all[0]["pack_source"]["line"], "vfd");
        let mut explicit = args.clone();
        explicit["line"] = Value::Null;
        assert_eq!(f.run(FIRST, command, explicit.clone()), all);
        for line in ["servo", "plc"] {
            explicit["line"] = line.into();
            let hits = f.run(FIRST, command, explicit.clone());
            assert_eq!(hits.as_array().unwrap().len(), 1);
            assert_eq!(hits[0]["pack_source"]["line"], line);
            assert_eq!(hits[0]["product_series"], "合成共用系列");
        }
        explicit["line"] = "unknown".into();
        assert!(f.projects.call(FIRST, command, explicit.clone()).is_err());
        assert_eq!(f.run(FIRST, "current_pack", json!({}))["filter"], "all");
        f.run(FIRST, "select_pack_line", json!({"line":"servo"}));
        assert_eq!(
            f.run(FIRST, command, args.clone())[0]["pack_source"]["line"],
            "servo"
        );
        explicit["line"] = "plc".into();
        assert_eq!(f.run(FIRST, command, explicit.clone()), json!([]));
        explicit["line"] = "servo".into();
        assert_eq!(
            f.run(FIRST, command, explicit.clone())[0]["pack_source"]["line"],
            "servo"
        );
        explicit["productSeries"] = "不存在的系列".into();
        assert_eq!(f.run(FIRST, command, explicit), json!([]));
        assert_eq!(f.run(FIRST, "current_pack", json!({}))["filter"], "servo");
        f.run(FIRST, "select_pack_line", json!({"line":"all"}));
    }
    f.run(FIRST, "remove_pack", json!({"line":"plc"}));
    assert_eq!(
        f.run(
            FIRST,
            "list_fault_codes",
            json!({"query":"CE","limit":1,"line":"plc"})
        ),
        json!([])
    );
    assert_eq!(
        f.run(
            FIRST,
            "search_materials",
            json!({"query":"P00.00","limit":1,"line":"plc"})
        ),
        json!([])
    );
}

#[test]
fn intake_preserves_the_full_symptom_and_uses_the_separate_search_text() {
    let f = Fixture::new();
    let path = f.root.join("intake-vfd.tskb");
    synthetic_pack(&path, "invt-vfd", "1", "合成系列", "合成测试原文", false);
    f.run(FIRST, "open_project", json!({}));
    f.run(FIRST, "install_pack", json!({"line":"vfd","path":path}));
    let formatted = "现场现象\n合成样例\n发生阶段：P00.00\n设备状态：合成测试\n";
    let ticket = f.ticket();
    let mut args = json!({"sessionId":ticket, "createdAt":NOW,"req":{"symptom":formatted}});
    let baseline = f.run(FIRST, "session_troubleshoot", args.clone());
    assert_eq!(
        baseline["result"]["materials"][0]["param"]["code"],
        "P00.00"
    );
    args["searchSymptom"] = "UNRELATED_CODE".into();
    let turn = f.run(FIRST, "session_troubleshoot", args.clone());
    let saved = f.run(FIRST, "get_record", json!({"id":turn["record_id"]}));
    assert_eq!(saved["symptom"], formatted);
    assert_eq!(turn["result"]["query"], "UNRELATED_CODE");
    assert_eq!(turn["result"]["no_material"], true);
    assert_eq!(turn["result"]["materials"], json!([]));
    args["searchSymptom"] = Value::Null;
    let legacy = f.run(FIRST, "session_troubleshoot", args.clone());
    assert_eq!(legacy["result"]["materials"][0]["param"]["code"], "P00.00");
    args["searchSymptom"] = "字".repeat(12001).into();
    assert!(
        f.projects
            .call(FIRST, "session_troubleshoot", args.clone())
            .is_err()
    );
    args["searchSymptom"] = "P00.00".into();
    args["req"]["symptom"] = "".into();
    assert!(
        f.projects
            .call(FIRST, "session_troubleshoot", args)
            .is_err()
    );

    let documents = f.run(FIRST, "list_documents", json!({}));
    let mut device = device_request();
    device["req"]["model"] = "合成系列".into();
    device["req"]["symptom"] = formatted.into();
    device["documentId"] = documents[0]["document_id"].clone();
    device["query"] = "P00.00".into();
    device["page"] = 85.into();
    device["searchSymptom"] = "UNRELATED_CODE".into();
    let item = f.run(FIRST, "create_device_ticket", device.clone());
    let session = f.run(FIRST, "get_session", json!({"id":item["id"]}));
    let saved = f.run(
        FIRST,
        "get_record",
        json!({"id":session["turns"][0]["record_id"]}),
    );
    let result: Value = serde_json::from_str(saved["result_json"].as_str().unwrap()).unwrap();
    assert_eq!(saved["symptom"], formatted);
    assert_eq!(result["query"], "P00.00");
    assert_eq!(result["materials"][0]["pack_source"]["line"], "vfd");
    let source = f.run(FIRST, "ticket_source", json!({"sessionId":item["id"]}));
    assert!(source["basis"].as_str().unwrap().contains("PDF 第 85 页"));
    device["query"] = Value::Null;
    let unqueried = f.run(FIRST, "create_device_ticket", device);
    let session = f.run(FIRST, "get_session", json!({"id":unqueried["id"]}));
    let saved = f.run(
        FIRST,
        "get_record",
        json!({"id":session["turns"][0]["record_id"]}),
    );
    let result: Value = serde_json::from_str(saved["result_json"].as_str().unwrap()).unwrap();
    assert_eq!(saved["symptom"], formatted);
    assert_eq!(result["query"], "UNRELATED_CODE");
    assert_eq!(result["no_material"], true);
    let followup = f.run(
        FIRST,
        "session_troubleshoot",
        json!({
            "sessionId":item["id"],"createdAt":NOW,"req":{"symptom":"P00.00"}
        }),
    );
    assert_eq!(
        followup["result"]["materials"][0]["document_id"],
        documents[0]["document_id"]
    );
}

#[test]
fn legacy_slot_migrates_and_demo_or_unsealed_packs_do_not_change_the_active_filter() {
    let f = Fixture::new();
    f.run(FIRST, "open_project", json!({}));
    let legacy = f.root.join("legacy.tskb");
    let demo = f.root.join("demo.tskb");
    let servo = f.root.join("servo.tskb");
    synthetic_pack(
        &legacy,
        "legacy-pack",
        "1",
        "Sample legacy",
        "Legacy",
        false,
    );
    synthetic_pack(&demo, "invt-plc", "1", "Sample demo", "Demo", true);
    synthetic_pack(&servo, "invt-servo", "1", "Sample Servo", "Servo", false);
    f.projects
        .active
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .userdb
        .set_setting("last_pack_path", legacy.to_str().unwrap())
        .unwrap();
    let restored = f.run(FIRST, "restore_last_pack", json!({}));
    assert_eq!(restored["info"]["members"][0]["line"], "vfd");
    assert_eq!(restored["info"]["pack_id"], "legacy-pack");
    assert_eq!(
        f.run(FIRST, "document_outline", json!({"documentId":13}))[0]["pack_source"]["line"],
        "vfd"
    );
    f.run(FIRST, "select_pack_line", json!({"line":"vfd"}));
    let install = |line: &str, path: &Path| {
        f.projects
            .call(FIRST, "install_pack", json!({"line":line,"path":path}))
    };
    assert!(install("plc", &demo).is_err());
    let sidecar = f.root.join("servo.tskb-wal");
    fs::write(&sidecar, "").unwrap();
    assert!(install("servo", &servo).is_err());
    assert_eq!(f.run(FIRST, "current_pack", json!({}))["filter"], "vfd");
    f.run(FIRST, "remove_pack", json!({"line":"vfd"}));
    assert!(f.run(FIRST, "restore_last_pack", json!({}))["info"].is_null());
    let demo_info = install("plc", &demo).unwrap();
    assert_eq!(demo_info["demo"], true);
    let ticket = f.ticket();
    let trial = f.run(
        FIRST,
        "session_troubleshoot",
        json!({
            "sessionId":ticket,"createdAt":NOW,"req":{"symptom":"P00.00","fault_code":"CE"}
        }),
    );
    assert_eq!(trial["result"]["materials"][0]["pack_source"]["demo"], true);
    assert_eq!(
        f.run(FIRST, "analytics_report", json!({"range":"all","now":NOW}))["overview"]["demo_record_count"],
        1
    );
    fs::remove_file(sidecar).unwrap();
    assert!(install("servo", &servo).is_err());
    assert_eq!(f.run(FIRST, "pack_slots", json!({}))[0]["line"], "plc");
}

#[test]
fn unclassified_packs_require_an_explicit_slot_and_cannot_duplicate_or_reuse_a_version() {
    let f = Fixture::new();
    let unclassified = f.root.join("unclassified.tskb");
    let conflict = f.root.join("unclassified-conflict.tskb");
    synthetic_pack(
        &unclassified,
        "custom-package",
        "1",
        "Series S",
        "Original",
        false,
    );
    synthetic_pack(
        &conflict,
        "custom-package",
        "1",
        "Series S",
        "Changed bytes",
        false,
    );
    f.run(FIRST, "open_project", json!({}));
    let call = |command, args| f.projects.call(FIRST, command, args);
    assert!(call("open_pack", json!({"path":unclassified})).is_err());
    f.run(
        FIRST,
        "install_pack",
        json!({"line":"servo","path":unclassified}),
    );
    assert!(call("install_pack", json!({"line":"plc","path":unclassified})).is_err());
    assert!(call("install_pack", json!({"line":"servo","path":conflict})).is_err());
    let query = || f.run(FIRST, "lookup_parameter", json!({"code":"P00.00"}));
    let before = query();
    assert_eq!(before[0]["pack_source"]["line"], "servo");
    f.run(FIRST, "close_project", json!({}));
    f.run(FIRST, "open_project", json!({}));
    assert_eq!(
        f.run(FIRST, "restore_last_pack", json!({}))["info"]["members"][0]["line"],
        "servo"
    );
    assert_eq!(query(), before);
    f.run(FIRST, "remove_pack", json!({"line":"servo"}));
    assert!(call("install_pack", json!({"line":"plc","path":conflict})).is_err());
    f.run(
        FIRST,
        "install_pack",
        json!({"line":"plc","path":unclassified}),
    );
    let after = query();
    assert_eq!(after[0]["pack_source"]["line"], "plc");
    assert_ne!(after[0]["id"], before[0]["id"]);
}

#[test]
fn recent_history_retains_each_line_and_will_not_restore_replaced_files() {
    let f = Fixture::new();
    f.run(FIRST, "open_project", json!({}));
    let servo = f.root.join("recent-servo.tskb");
    let plc = f.root.join("recent-plc.tskb");
    let install =
        |line, path: &Path| f.run(FIRST, "install_pack", json!({"line":line,"path":path}));
    for (path, line, pack_id) in [(&servo, "servo", "invt-servo"), (&plc, "plc", "invt-plc")] {
        synthetic_pack(path, pack_id, "1", "Series S", line, false);
        install(line, path);
    }
    let mut drives = Vec::new();
    let mut unknown = Vec::new();
    for version in 1..=9 {
        let unknown_path = f.root.join(format!("unknown-{version}.tskb"));
        let drive_path = f.root.join(format!("drive-{version}.tskb"));
        let drive_id = if version % 2 == 0 {
            "invt-gd"
        } else {
            "invt-vfd"
        };
        synthetic_pack(
            &unknown_path,
            "legacy-unclassified",
            &version.to_string(),
            "Series S",
            "Unknown",
            false,
        );
        synthetic_pack(
            &drive_path,
            drive_id,
            &version.to_string(),
            "Series S",
            "Drive",
            false,
        );
        install("vfd", &unknown_path);
        install("vfd", &drive_path);
        drives.push(drive_path);
        unknown.push(unknown_path);
    }
    let recent = f.run(FIRST, "list_recent_packs", json!({}));
    let recent = recent.as_array().unwrap();
    assert_eq!(recent.len(), 18);
    assert!(
        recent
            .windows(2)
            .all(|pair| pair[0]["opened_at"].as_str() >= pair[1]["opened_at"].as_str())
    );
    for (created, key) in [(&servo, "invt-servo"), (&plc, "invt-plc")] {
        assert!(
            recent
                .iter()
                .any(|entry| entry["pack_id"] == key && entry["path"] == json!(created))
        );
    }
    for items in [&drives, &unknown] {
        assert!(!recent.iter().any(|entry| entry["path"] == json!(items[0])));
        for path in &items[1..] {
            assert!(recent.iter().any(|entry| entry["path"] == json!(path)
                && entry["sha256"].as_str().unwrap().len() == 64));
        }
    }
    let current = f.run(FIRST, "current_pack", json!({}));
    let restore = |path: &Path, pack_id, pack_version| {
        f.projects.call(
            FIRST,
            "restore_recent_pack",
            json!({"line":"vfd","path":path,"packId":pack_id,"packVersion":pack_version}),
        )
    };
    fs::copy(&drives[3], &drives[1]).unwrap();
    assert!(
        restore(&drives[1], "invt-gd", "2")
            .unwrap_err()
            .contains("文件")
    );
    assert!(
        restore(&drives[1], "invt-gd", "4")
            .unwrap_err()
            .contains("记录")
    );
    let conflicting = f.root.join("drive-same-version.tskb");
    synthetic_pack(
        &conflicting,
        "invt-vfd",
        "3",
        "Series S",
        "Changed bytes",
        false,
    );
    fs::copy(&conflicting, &drives[2]).unwrap();
    assert!(
        restore(&drives[2], "invt-vfd", "3")
            .unwrap_err()
            .contains("文件")
    );
    assert_eq!(f.run(FIRST, "current_pack", json!({})), current);
    let restored = restore(&drives[4], "invt-vfd", "5").unwrap();
    assert_eq!(restored["members"][0]["pack_version"], "5");
    assert_eq!(restored["members"].as_array().unwrap().len(), 3);
}

#[test]
fn technical_search_filters_nearby_codes_and_report_pages_come_from_original_metadata() {
    let f = Fixture::new();
    let path = f.root.join("precision.tskb");
    synthetic_pack(&path, "invt-servo", "1", "Servo S", "公開 FAQ", false);
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute_batch(
        "UPDATE documents SET doc_type='faq' WHERE id=13;
         INSERT INTO chunks VALUES
           (103,13,1,'Multiple pages',11,13,NULL,NULL,'text','Er01-0. 伺服报警'),
           (104,13,2,'Different suffix',14,14,NULL,NULL,'text','Er01-00 Er01-0-1'),
           (105,13,3,'Complete wording',10,10,NULL,NULL,'text','上电无显示'),
           (106,13,4,'Other wording',9,9,NULL,NULL,'text','上电，显示正常'),
           (107,13,5,'Note',99,99,80,80,'note','Er01-0 PRIVATE-NOTE');
         INSERT INTO chunks_fts(rowid,text) VALUES
           (103,'er01 0 伺服 服报 报警'),(104,'er01 00 er01 0 1'),
           (105,'上电 电无 无显 显示'),(106,'上电 显示 示正 正常'),
           (107,'er01 0 private note');",
    )
    .unwrap();
    drop(db);
    f.run(FIRST, "open_project", json!({}));
    f.run(FIRST, "install_pack", json!({"line":"servo","path":path}));
    let search = |query| f.run(FIRST, "search_materials", json!({"query":query,"limit":20}));
    let matches = search("Er01-0");
    let hits = matches.as_array().unwrap();
    assert!(
        hits.iter()
            .all(|hit| local_pack_id(&hit["chunk_id"]) != 104)
    );
    let hit = hits.iter().find(|hit| hit["kind"] == "text").unwrap();
    assert_eq!(hit["page_start"], 11);
    assert!(hit["param"].is_null());
    assert!(search("Er01-2").as_array().unwrap().is_empty());
    assert!(search("OTHER_P00.00").as_array().unwrap().is_empty());
    let phrase = search("上电无显示");
    assert_eq!(phrase[0]["page_start"], 10);
    assert!(
        phrase
            .as_array()
            .unwrap()
            .iter()
            .any(|hit| hit["page_start"] == 9)
    );
    let ticket = f.ticket();
    let turn = f.run(
        FIRST,
        "session_troubleshoot",
        json!({
            "sessionId":ticket,"createdAt":NOW,"req":{
                "fault_code":"Er01-0","symptom":"上电无显示"
            }
        }),
    );
    assert_eq!(turn["result"]["materials"].as_array().unwrap().len(), 1);
    assert_eq!(turn["result"]["materials"][0]["page_start"], 11);
    assert_eq!(turn["result"]["fault_codes"], json!([]));
    let make_reference = |page: i64, query: &str| {
        let mut args = device_request();
        args["req"]["model"] = "Servo S".into();
        args["req"]["symptom"] = "客户现象与内部连接信息 SECRET-MARKER".into();
        args["query"] = query.into();
        args["documentId"] = hit["document_id"].clone();
        args["page"] = page.into();
        let created = f.run(FIRST, "create_device_ticket", args);
        let source = f.run(FIRST, "ticket_source", json!({"sessionId":created["id"]}));
        source["basis"].as_str().unwrap().to_owned()
    };
    let range = make_reference(11, "Er01-0");
    assert!(range.contains("PDF 第 11–13 页"));
    assert!(!range.contains("印刷"));
    assert!(!range.contains("Er01-0"));
    assert!(!range.contains("SECRET-MARKER"));
    assert!(!make_reference(99, "Er01-0").contains("PDF 第"));
    assert!(!make_reference(85, "P00-00").contains("PDF 第"));
    let one = make_reference(10, "上电无显示");
    assert!(one.contains("PDF 第 10 页"));
    assert!(!one.contains("上电无显示"));
    assert!(!make_reference(9, "上电无显示").contains("PDF 第"));
}

#[test]
#[ignore = "Set HMI_TEST_T114_PACKS to the three read-only OpenCode acceptance packs"]
fn released_packs_keep_exact_queries_and_public_sources_in_their_original_range() {
    let root = PathBuf::from(std::env::var_os("HMI_TEST_T114_PACKS").unwrap());
    let f = Fixture::new();
    f.run(FIRST, "open_project", json!({}));
    let mut originals = Vec::new();
    for line in ["vfd", "servo", "plc"] {
        let path = root.join(format!("invt-{line}-2026.12.1.tskb"));
        originals.push((path.clone(), fs::read(&path).unwrap()));
        f.run(FIRST, "install_pack", json!({"line":line,"path":path}));
    }
    let search = |line, query, series: Option<&str>, limit| {
        f.run(FIRST, "select_pack_line", json!({"line":line}));
        f.run(
            FIRST,
            "search_materials",
            json!({"query":query,"productSeries":series,"limit":limit}),
        )
    };
    for (line, query, series) in [
        ("vfd", "Er01-0", None),
        ("servo", "MC_MoveVelocity", None),
        ("vfd", "MC_GetCamTableVelRatio", None),
        ("plc", "MC_GetCamTableVelRatio", Some("IVC系列")),
        ("servo", "Er24-8", Some("DA200A系列")),
    ] {
        assert!(
            search(line, query, series, 50)
                .as_array()
                .unwrap()
                .is_empty(),
            "{line} {query}"
        );
    }
    let has_page = |hits: &Value, page| {
        hits.as_array()
            .unwrap()
            .iter()
            .any(|hit| hit["page_start"] == page)
    };
    let servo = search("all", "Er01-0", None, 2);
    assert_eq!(servo.as_array().unwrap().len(), 1);
    assert_eq!(servo[0]["pack_source"]["line"], "servo");
    assert_eq!(servo[0]["doc_type"], "faq");
    assert!(servo[0]["param"].is_null());
    assert!(has_page(
        &search("servo", "Er01-5", Some("通用伺服"), 50),
        13
    ));
    let faq = search("servo", "上电无显示", Some("通用伺服"), 12);
    assert_eq!(faq[0]["page_start"], 10);
    assert_eq!(search("all", "UV欠压", None, 3)[0]["page_start"], 5);
    assert_eq!(
        search("plc", "双稳态", Some("AX系列"), 15)[0]["page_start"],
        9
    );
    let instruction = search("all", "MC_GetCamTableVelRatio", None, 12);
    assert!(
        instruction
            .as_array()
            .unwrap()
            .iter()
            .all(|hit| hit["pack_source"]["line"] == "plc")
    );
    let instruction = instruction
        .as_array()
        .unwrap()
        .iter()
        .find(|hit| hit["page_start"] == 280)
        .unwrap();
    assert!(has_page(
        &search("plc", "0x603F", Some("TS600系列"), 12),
        198
    ));
    assert!(
        !search("plc", "MC_MoveVelocity", Some("AX系列"), 12)
            .as_array()
            .unwrap()
            .is_empty()
    );
    for (series, page) in [("Goodrive350系列", 85), ("Goodrive350A系列", 41)] {
        let matches = search("vfd", "P00.00", Some(series), 20);
        assert_eq!(matches[0]["param"]["code"], "P00.00");
        assert!(has_page(&matches, page));
        assert!(
            matches
                .as_array()
                .unwrap()
                .iter()
                .all(|hit| hit["product_series"] == series)
        );
    }
    let make_reference = |hit: &Value, page: Option<i64>, query: &str| {
        let mut args = device_request();
        args["req"]["model"] = hit["product_series"].clone();
        args["documentId"] = hit["document_id"].clone();
        args["query"] = query.into();
        args["page"] = page.into();
        let created = f.run(FIRST, "create_device_ticket", args);
        let source = f.run(FIRST, "ticket_source", json!({"sessionId":created["id"]}));
        source["basis"].as_str().unwrap().to_owned()
    };
    let faq_span = make_reference(&servo[0], Some(11), "Er01-0");
    assert!(faq_span.contains("PDF 第 11–13 页"));
    assert!(!faq_span.contains("印刷"));
    assert!(make_reference(&faq[0], Some(10), "上电无显示").contains("PDF 第 10 页"));
    let plc_page = make_reference(instruction, Some(280), "MC_GetCamTableVelRatio");
    assert!(plc_page.contains("印刷第 268 页") && plc_page.contains("PDF 第 280 页"));
    assert!(!make_reference(instruction, None, "MC_GetCamTableVelRatio").contains("PDF 第"));
    assert!(!make_reference(instruction, Some(999), "MC_GetCamTableVelRatio").contains("PDF 第"));
    let ticket = f.ticket();
    let submit_fault = || {
        f.run(FIRST, "session_troubleshoot", json!({
        "sessionId":ticket,"createdAt":NOW,"req":{"fault_code":"Er01-0","symptom":"上电后显示报警"}
    }))
    };
    let wrong = submit_fault();
    assert!(wrong["result"]["materials"].as_array().unwrap().is_empty());
    f.run(FIRST, "select_pack_line", json!({"line":"all"}));
    let right = submit_fault();
    assert_eq!(right["result"]["materials"].as_array().unwrap().len(), 1);
    assert_eq!(
        right["result"]["materials"][0]["pack_source"]["line"],
        "servo"
    );
    assert_eq!(right["result"]["fault_codes"], json!([]));
    f.run(FIRST, "close_project", json!({}));
    for (path, original) in originals {
        assert_eq!(fs::read(path).unwrap(), original);
    }
}

#[test]
fn packs_load_without_a_project_and_every_project_uses_them() {
    let f = Fixture::new();
    let servo = f.root.join("servo.tskb");
    synthetic_pack(&servo, "invt-servo", "1", "Sample Servo", "Servo", false);
    let library = |command: &str, args: Value| f.run("", command, args);
    assert!(f.projects.call("", "pack_slots", json!({})).is_err());
    library("open_project", json!({}));
    assert!(library("restore_last_pack", json!({}))["info"].is_null());
    library("install_pack", json!({"line":"servo","path":servo}));
    assert_eq!(library("pack_slots", json!({}))[0]["info"]["pack_id"], "invt-servo");
    assert_eq!(library("list_recent_packs", json!({}))[0]["path"], json!(servo));
    for command in ["list_sessions", "create_session", "set_setting", "app_info", "search_materials"] {
        assert!(f.projects.call("", command, json!({})).is_err());
    }
    // A late close of the library must not end the project opened after it.
    f.run(FIRST, "open_project", json!({}));
    library("close_project", json!({}));
    for id in [FIRST, SECOND] {
        f.run(id, "open_project", json!({}));
        assert_eq!(f.run(id, "restore_last_pack", json!({}))["info"]["pack_id"], "invt-servo");
    }
    f.run(SECOND, "remove_pack", json!({"line":"servo"}));
    f.run(FIRST, "open_project", json!({}));
    assert!(f.run(FIRST, "restore_last_pack", json!({}))["info"].is_null());
    assert!(servo.is_file());
    assert!(!f.projects.root.join("userdata.db").exists());
}

#[test]
fn packs_registered_per_project_are_gathered_once_and_old_references_still_resolve() {
    let f = Fixture::new();
    let vfd = f.root.join("vfd.tskb");
    let servo = f.root.join("servo.tskb");
    let stray = f.root.join("vfd-gone.tskb");
    synthetic_pack(&vfd, "invt-vfd", "1", "Sample VFD", "Drive", false);
    synthetic_pack(&servo, "invt-servo", "1", "Sample Servo", "Servo", false);
    synthetic_pack(&stray, "invt-vfd", "2", "Sample VFD", "Moved", false);
    let shared = f.projects.root.join("packs.json");
    // Build the old layout: each project holds its own slots and numbers, nothing is shared.
    let register = |id: &str, packs: &[(&str, &Path)]| {
        let _ = fs::remove_file(&shared);
        f.run(id, "open_project", json!({}));
        for (line, path) in packs {
            f.run(id, "install_pack", json!({"line":line,"path":path}));
        }
        let saved: Value = serde_json::from_slice(&fs::read(&shared).unwrap()).unwrap();
        let active = f.projects.active.lock().unwrap();
        let db = &active.as_ref().unwrap().userdb;
        db.set_setting("pack.slots", &saved["catalog"].to_string()).unwrap();
        db.set_setting("pack.recent", &saved["recent"].to_string()).unwrap();
    };
    register(FIRST, &[("servo", &servo), ("vfd", &vfd)]);
    let before = f.run(FIRST, "search_materials", json!({"query":"P00.00","limit":10}));
    register(SECOND, &[("vfd", &stray)]);
    f.run(SECOND, "close_project", json!({}));
    fs::remove_file(&shared).unwrap();
    fs::remove_file(&stray).unwrap();

    f.run("", "open_project", json!({}));
    let info = f.run("", "restore_last_pack", json!({}));
    assert_eq!(info["info"]["members"].as_array().unwrap().len(), 2);
    let slots = f.run("", "pack_slots", json!({}));
    assert_eq!(slots[0]["path"], json!(vfd));
    assert_eq!(f.run("", "list_recent_packs", json!({})).as_array().unwrap().len(), 3);
    f.run(FIRST, "open_project", json!({}));
    f.run(FIRST, "restore_last_pack", json!({}));
    assert_eq!(f.run(FIRST, "search_materials", json!({"query":"P00.00","limit":10})), before);

    // Removing a pack is final: the old project records are not read again.
    f.run(FIRST, "remove_pack", json!({"line":"vfd"}));
    f.run(SECOND, "open_project", json!({}));
    f.run(SECOND, "restore_last_pack", json!({}));
    assert_eq!(f.run(SECOND, "pack_slots", json!({})).as_array().unwrap().len(), 1);
}
