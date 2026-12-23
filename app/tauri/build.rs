fn main() {
    let permissions = tauri_build::AppManifest::new().commands(&[
        "support_call",
        "get_mcp_config",
        "pick_workspace",
        "finish_close",
        "window_control",
        "save_pdf",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(permissions))
        .expect("failed to configure HMI Studio desktop permissions");
}
