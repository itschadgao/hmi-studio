#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod service;
mod support;
mod webview;

use service::{LocalService, McpConfig};
use std::{
    env,
    error::Error,
    path::PathBuf,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::{
    AppHandle, Manager, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
    webview::NewWindowResponse,
};
use tauri_plugin_dialog::DialogExt;

type AppResult<T> = Result<T, Box<dyn Error>>;

struct DesktopSession {
    origin: Url,
    mcp_config: McpConfig,
    closing: AtomicBool,
    approved: AtomicBool,
    service: Mutex<Option<LocalService>>,
}

impl DesktopSession {
    fn owns(&self, window: &WebviewWindow) -> bool {
        window.label() == "main"
            && window
                .url()
                .is_ok_and(|url| url.origin() == self.origin.origin())
    }
}

#[tauri::command]
fn get_mcp_config(
    window: WebviewWindow,
    session: State<'_, DesktopSession>,
) -> Result<McpConfig, String> {
    if !session.owns(&window) {
        return Err("MCP 配置仅在画面工坊窗口可用".into());
    }
    Ok(session.mcp_config.clone())
}

/// Actions for the app-drawn title bar and full-window scene viewer.
/// Returns whether the window is maximized after the action.
#[tauri::command]
fn window_control(
    window: WebviewWindow,
    session: State<'_, DesktopSession>,
    action: String,
) -> Result<bool, String> {
    if !session.owns(&window) {
        return Err("窗口操作仅在画面工坊窗口可用".into());
    }
    let result = match action.as_str() {
        "minimize" => window.minimize(),
        "toggle-maximize" => {
            if window.is_maximized().unwrap_or(false) {
                window.unmaximize()
            } else {
                window.maximize()
            }
        }
        "enter-fullscreen" => window.set_fullscreen(true),
        "exit-fullscreen" => window.set_fullscreen(false),
        // Goes through CloseRequested, so unsaved work is flushed first.
        "close" => window.close(),
        "drag" => window.start_dragging(),
        "state" => Ok(()),
        _ => return Err("未知的窗口操作".into()),
    };
    result.map_err(|error| error.to_string())?;
    window.is_maximized().map_err(|error| error.to_string())
}

#[tauri::command]
async fn pick_workspace(
    window: WebviewWindow,
    app: AppHandle,
    session: State<'_, DesktopSession>,
) -> Result<Option<String>, String> {
    if !session.owns(&window) {
        return Err("工作区选择仅在画面工坊窗口可用".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_parent(&window)
            .set_title("选择 HMI 工作区文件夹")
            .blocking_pick_folder()
            .map(|path| {
                path.into_path()
                    .map(|path| path.to_string_lossy().into_owned())
            })
            .transpose()
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Asks where to save, then prints the page (its print layout) to that PDF.
#[tauri::command]
async fn save_pdf(
    window: WebviewWindow,
    app: AppHandle,
    session: State<'_, DesktopSession>,
    name: String,
) -> Result<Option<String>, String> {
    if !session.owns(&window) {
        return Err("PDF 导出仅在画面工坊窗口可用".into());
    }
    let name: String = name
        .chars()
        .map(|c| if c.is_control() || "\\/:*?\"<>|".contains(c) { '_' } else { c })
        .take(80)
        .collect();
    let parent = window.clone();
    let path = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_parent(&parent)
            .set_title("导出 PDF")
            .set_file_name(format!("{}.pdf", name.trim()))
            .add_filter("PDF", &["pdf"])
            .blocking_save_file()
            .map(|path| path.into_path())
            .transpose()
            .map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())??;
    let Some(path) = path else { return Ok(None) };
    let target = path.to_string_lossy().into_owned();
    let (done, printed) = std::sync::mpsc::channel();
    let file = target.clone();
    window
        .with_webview(move |view| webview::print_to_pdf(view, &file, done))
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        printed
            .recv_timeout(std::time::Duration::from_secs(60))
            .unwrap_or_else(|_| Err("等待 PDF 生成超时".into()))
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(Some(target))
}

#[tauri::command]
fn finish_close(
    window: WebviewWindow,
    session: State<'_, DesktopSession>,
    ready: bool,
) -> Result<(), String> {
    if !session.owns(&window) {
        return Err("关闭请求来源不正确".into());
    }
    if session.closing.swap(false, Ordering::AcqRel) && ready {
        session.approved.store(true, Ordering::Release);
        window.close().map_err(|error| error.to_string())?;
    }
    Ok(())
}

fn flag(name: &str) -> Option<String> {
    let prefix = format!("--{name}=");
    env::args()
        .skip(1)
        .find_map(|argument| argument.strip_prefix(&prefix).map(str::to_owned))
}

fn window(app: &mut tauri::App) -> AppResult<()> {
    let root = PathBuf::from(flag("root").ok_or("请使用 Tauri 预览启动脚本")?);
    let data = PathBuf::from(flag("data").ok_or("缺少预览数据目录")?);
    let port = flag("port").map_or(Ok(18878), |value| value.parse::<u16>())?;
    let debug_port = flag("debug-port")
        .map(|value| value.parse::<u16>())
        .transpose()?;
    let (service, connection) = LocalService::start(&root, &data, port)?;
    let origin = Url::parse(&connection.origin)?;
    let init = format!(
        "const HMI_PREVIEW_ORIGIN = {};\n{}",
        serde_json::to_string(&connection.origin)?,
        include_str!("bridge.js")
    );
    let allowed = origin.origin();
    let loaded_origin = allowed.clone();
    let title = if env::args().any(|argument| argument == "--preview") {
        "画面工坊 · HMI Studio (Tauri 预览)"
    } else {
        "画面工坊 · HMI Studio"
    };
    let ready_path = data.join("tauri-ready.json");
    app.manage(support::SupportProjects::new(data.join("support")));
    app.manage(DesktopSession {
        origin: origin.clone(),
        mcp_config: connection.mcp_config,
        approved: AtomicBool::new(false),
        closing: AtomicBool::new(false),
        service: Mutex::new(Some(service)),
    });
    let mut builder =
        WebviewWindowBuilder::new(app, "main", WebviewUrl::External("about:blank".parse()?))
            .title(title)
            .inner_size(1440.0, 940.0)
            .min_inner_size(760.0, 560.0)
            // The app draws its own title bar (brand, toolbar and caption buttons in one row).
            .decorations(false)
            .shadow(true)
            .data_directory(data.join("tauri-userdata"))
            .initialization_script(init)
            .disable_drag_drop_handler()
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .on_page_load(move |_, payload| {
                if payload.event() == tauri::webview::PageLoadEvent::Finished
                    && payload.url().origin() == loaded_origin
                {
                    let value = serde_json::json!({ "pid": std::process::id(), "port": port });
                    if let Err(error) = std::fs::write(&ready_path, value.to_string()) {
                        eprintln!("无法写入窗口就绪状态：{error}");
                    }
                }
            })
            .on_navigation(move |url| url.as_str() == "about:blank" || url.origin() == allowed);
    if let Some(port) = debug_port {
        builder = builder
            .devtools(true)
            .additional_browser_args(&format!("--remote-debugging-port={port}"));
    } else {
        builder = builder.devtools(false);
    }

    let window = builder.build()?;
    let handle = app.handle().clone();
    let closing_window = window.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            let state = handle.state::<DesktopSession>();
            if state.approved.load(Ordering::Acquire) || !state.owns(&closing_window) {
                return;
            }
            api.prevent_close();
            if !state.closing.swap(true, Ordering::AcqRel) {
                if let Err(error) =
                    closing_window.eval("window.dispatchEvent(new Event('hmi-prepare-close'))")
                {
                    state.closing.store(false, Ordering::Release);
                    eprintln!("无法请求工作台保存：{error}");
                }
            }
        }
    });

    let handle = app.handle().clone();
    window.with_webview(move |view| {
        if let Err(error) = webview::attach(view, &origin, connection.renderer_token) {
            eprintln!("无法初始化 WebView2：{error}");
            handle.exit(1);
        }
    })?;
    Ok(())
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            support::support_call,
            get_mcp_config,
            pick_workspace,
            finish_close,
            window_control,
            save_pdf
        ])
        .setup(window)
        .build(tauri::generate_context!());
    match app {
        Ok(app) => app.run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(state) = app.try_state::<DesktopSession>() {
                    if let Some(mut service) = state.service.lock().expect("desktop service lock").take() {
                        if state.approved.load(Ordering::Acquire) {
                            service.confirm_exit();
                        }
                    }
                }
            }
        }),
        Err(error) => {
            eprintln!("{error}");
            std::process::exit(1);
        }
    }
}
