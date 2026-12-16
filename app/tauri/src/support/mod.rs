//! Embedded Tech Support Studio. Only the owning desktop can request a named operation.
//! Project identifiers, never caller-supplied database or output paths, select the local store.
//! An empty identifier opens the shared resource pack library, which needs no project.

mod commands;
mod openxml;
mod pack_library;
mod pack_queries;
mod packs;

use crate::DesktopSession;
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::Value;
use std::{
    fs, io,
    os::windows::fs::MetadataExt,
    path::{Component, Path, PathBuf, Prefix},
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tskb_core::UserDb;

const LIBRARY_COMMANDS: &[&str] = &[
    "restore_last_pack",
    "pack_slots",
    "install_pack",
    "remove_pack",
    "list_recent_packs",
    "remove_recent_pack",
    "restore_recent_pack",
];

pub(super) struct SupportProjects {
    root: PathBuf,
    active: Mutex<Option<AppState>>,
}

struct AppState {
    dir: PathBuf,
    /// Directory of all support projects. The shared pack library lives beside them.
    root: PathBuf,
    userdb: UserDb,
    packs: packs::PackLibrary,
}

#[derive(Deserialize)]
struct Registration {
    registered: bool,
    id: String,
    name: String,
    path: PathBuf,
}

#[derive(Deserialize)]
struct Marker {
    id: String,
    name: String,
}

fn plain_entry(path: &Path) -> Result<Option<fs::Metadata>, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_attributes() & 0x400 != 0 => {
            Err("技术支持目录或文件不能是链接或重解析点".into())
        }
        Ok(meta) => Ok(Some(meta)),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(format!("无法核对技术支持路径：{err}")),
    }
}

// Reject UNC/device paths, parent traversal, alternate streams and redirected parents.
fn local_path(path: &Path) -> Result<(), String> {
    let mut parts = path.components();
    if !matches!(parts.next(), Some(Component::Prefix(p)) if matches!(p.kind(), Prefix::Disk(_)))
        || !matches!(parts.next(), Some(Component::RootDir))
        || !parts
            .all(|c| matches!(c, Component::Normal(name) if !name.to_string_lossy().contains(':')))
    {
        return Err("请选择本机绝对路径".into());
    }
    let mut ancestors = path.ancestors().collect::<Vec<_>>();
    while let Some(part) = ancestors.pop() {
        plain_entry(part)?.ok_or("技术支持目录或文件不存在")?;
    }
    Ok(())
}

fn pack_path(path: &Path) -> Result<(), String> {
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("tskb"))
    {
        return Err("请选择 .tskb 资料包".into());
    }
    local_path(path)?;
    if !path.is_file() {
        return Err("请选择本机资料包文件".into());
    }
    Ok(())
}

fn read_identity<T: DeserializeOwned>(path: &Path) -> Result<T, String> {
    let meta = plain_entry(path)?.ok_or("项目登记或标记不存在，请核对项目目录")?;
    if !meta.is_file() || meta.len() > 64 * 1024 {
        return Err("技术支持项目标记格式错误".into());
    }
    let content = fs::read(path).map_err(|e| format!("无法读取项目标记：{e}"))?;
    serde_json::from_slice(&content).map_err(|_| "无法识别技术支持项目标记".into())
}

impl SupportProjects {
    pub(super) fn new(root: PathBuf) -> Arc<Self> {
        Arc::new(Self {
            root,
            active: Mutex::new(None),
        })
    }

    fn directory(&self, id: &str) -> Result<PathBuf, String> {
        if id.is_empty() {
            fs::create_dir_all(&self.root).map_err(|e| format!("无法建立资源包目录：{e}"))?;
            local_path(&self.root)?;
            return Ok(self.root.clone());
        }
        if id.len() != 32
            || !id
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        {
            return Err("技术支持项目编号无效".into());
        }
        let dir = self.root.join(id);
        local_path(&dir)?;
        let entry: Registration = read_identity(&dir.join("project.json"))?;
        if !entry.registered || entry.id != id {
            return Err("技术支持项目未登记或登记已变更".into());
        }
        local_path(&entry.path)?;
        let marker: Marker = read_identity(&entry.path.join("HMIStudio.support.json"))?;
        if marker.id != id || marker.name != entry.name {
            return Err("技术支持项目身份不一致，请刷新后核对".into());
        }
        for suffix in ["", "-journal", "-shm", "-wal"] {
            let file = dir.join(format!("userdata.db{suffix}"));
            if plain_entry(&file)?.is_some_and(|meta| !meta.is_file()) {
                return Err("技术支持数据库文件异常".into());
            }
        }
        Ok(dir)
    }

    fn check_active(&self, id: &str) -> Result<(), String> {
        let active = self.active.lock().map_err(|_| "技术支持服务不可用")?;
        let dir = self.directory(id)?;
        if active.as_ref().is_none_or(|project| project.dir != dir) {
            return Err("技术支持项目已切换，请在当前项目中重试".into());
        }
        Ok(())
    }

    fn call(&self, id: &str, command: &str, args: Value) -> Result<Value, String> {
        // SQLite and pack operations are serialized off the WebView thread. A closed frame
        // can never use a different project's handle, even if its last request arrived late.
        let mut active = self.active.lock().map_err(|_| "技术支持服务不可用")?;
        if command == "close_project" {
            // Joining an empty identifier leaves the root itself, the library session.
            if active.as_ref().is_some_and(|s| s.dir == self.root.join(id)) {
                *active = None;
            }
            return Ok(Value::Null);
        }
        if command == "open_project" {
            *active = None;
            let dir = self.directory(id)?;
            let path = if id.is_empty() {
                PathBuf::from(":memory:")
            } else {
                dir.join("userdata.db")
            };
            let userdb = UserDb::open(&path).map_err(|e| format!("无法打开本项目工单库：{e}"))?;
            *active = Some(AppState {
                dir,
                root: self.root.clone(),
                userdb,
                packs: packs::PackLibrary::default(),
            });
            return Ok(Value::Null);
        }
        if id.is_empty() && !LIBRARY_COMMANDS.contains(&command) {
            return Err("请先打开技术支持项目".into());
        }
        let dir = self.directory(id)?;
        let state = active
            .as_mut()
            .filter(|s| s.dir == dir)
            .ok_or("技术支持项目已切换，请在当前项目中重试")?;
        dispatch(state, command, args)
    }
}

fn dispatch(state: &mut AppState, command: &str, mut args: Value) -> Result<Value, String> {
    // Keep the externally visible argument keys aligned with the embedded api.ts adapter.
    // Serde infers each argument's concrete type from the named Rust function.
    macro_rules! route {
        ($($name:ident($($arg:ident),*)),* $(,)?) => {
            match command {
                "userdb_status" => Ok(Value::Null),
                $(stringify!($name) => {
                    let reply = commands::$name(state, $(
                        serde_json::from_value(args[stringify!($arg)].take())
                            .map_err(|_| concat!("参数格式错误：", stringify!($arg)))?,
                    )*)?;
                    serde_json::to_value(reply).map_err(|e| e.to_string())
                },)*
                _ => Err("不支持的技术支持操作".into()),
            }
        };
    }
    if !args.is_object() {
        return Err("请提供技术支持操作参数".into());
    }
    route! {
        open_pack(path), restore_last_pack(), current_pack(), pack_stats(),
        pack_slots(), install_pack(line, path), remove_pack(line), select_pack_line(line),
        list_recent_packs(), remove_recent_pack(path), restore_recent_pack(line, path, packId, packVersion),
        retrieve(req, createdAt), list_records(limit), get_record(id), delete_record(id),
        set_rating(id, rating), usage_stats(prefix), workbench_stats(now),
        load_case_draft(recordId), save_case_draft(recordId, draft), list_case_drafts(),
        list_local_cases(), set_ticket_solved(sessionId, solvedAt),
        export_case(recordId, draft, exportedAt),
        export_report(recordId, report, format, exportedAt), export_ppt(deck, format, exportedAt),
        analytics_report(range, now), export_analytics_csv(range, now, exportedAt),
        reveal_export_file(path), chunk_context(chunkId, before, after, packSource),
        list_documents(), document_outline(documentId, packSource), document_chunks(documentId, fromOrdinal, limit, packSource),
        list_fault_codes(productSeries, query, limit, line), lookup_parameter(code, productSeries),
        list_parameters(documentId, groupName, packSource), search_materials(query, docType, productSeries, limit, line),
        list_pack_cases(query, productSeries, loadType, limit), get_pack_case(caseId, packSource),
        list_projects(), create_project(name, model, loadType, site, notes, createdAt),
        update_project(id, name, model, loadType, site, notes, updatedAt), delete_project(id),
        list_sessions(projectId, limit), get_session(id), create_session(kind, projectId, title, createdAt),
        rename_session(id, title), move_session(id, projectId), delete_session(id),
        session_troubleshoot(sessionId, req, createdAt, searchSymptom),
        create_device_ticket(source, req, createdAt, title, query, documentId, page, searchSymptom),
        list_device_tickets(workspaceId, deviceId), ticket_source(sessionId),
        session_lookup(sessionId, query, docType, productSeries, limit, createdAt),
        session_link_record(sessionId, kind, recordId, createdAt),
        get_settings(prefix), set_setting(key, value), app_info(), open_data_dir(),
    }
}

#[tauri::command]
pub(super) async fn support_call(
    window: WebviewWindow,
    app: AppHandle,
    session: State<'_, DesktopSession>,
    projects: State<'_, Arc<SupportProjects>>,
    project_id: String,
    command: String,
    args: Value,
) -> Result<Value, String> {
    if !session.owns(&window) {
        return Err("请在画面工坊窗口中打开技术支持项目".into());
    }
    let projects = Arc::clone(projects.inner());
    tauri::async_runtime::spawn_blocking(move || {
        if command == "pick_pack" {
            projects.check_active(&project_id)?;
            let choice = app
                .dialog()
                .file()
                .set_parent(&window)
                .set_title("选择本机技术支持资料包")
                .add_filter("技术支持资料包", &["tskb"])
                .blocking_pick_file();
            projects.check_active(&project_id)?;
            return match choice {
                None => Ok(Value::Null),
                Some(choice) => {
                    let path = choice.into_path().map_err(|e| e.to_string())?;
                    pack_path(&path)?;
                    Ok(Value::String(path.to_string_lossy().into_owned()))
                }
            };
        }
        projects.call(&project_id, &command, args)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests;
