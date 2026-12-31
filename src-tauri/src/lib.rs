mod config;
mod error;
mod export;
mod highlight;
mod search;
mod updater;
mod watcher;
mod workspace;

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use serde::Serialize;
use tauri::http::{Response, StatusCode};
#[cfg(any(target_os = "macos", target_os = "ios"))]
use tauri::RunEvent;
use tauri::{
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};

use crate::config::{ConfigStore, PinnedDirectory, UserPreferences};
use crate::error::AppError;
use crate::export::{export_window_to_pdf, read_asset_as_data_url, write_exported_html};
use crate::highlight::{get_highlight_css, highlight_blocks, CodeBlockInput};
use crate::search::{execute_search, SearchResponse};
use crate::updater::{
    check_for_update, download_and_install_update, PendingUpdate, UpdateInfo,
};
use crate::watcher::WatcherRegistry;
use crate::workspace::{
    display_path, image_mime_for_path, parse_asset_uri_path, resolve_safe_path,
    scan_workspace_snapshot, DocContent, WorkspaceRegistry, WorkspaceSnapshot,
};

static NEXT_WINDOW_ID: AtomicUsize = AtomicUsize::new(1);

#[derive(Default)]
struct PendingWindowPaths(Mutex<HashMap<String, String>>);

#[derive(Clone, Serialize)]
struct OpenRequestedPayload {
    path: String,
}

#[tauri::command]
fn take_startup_path(
    window: WebviewWindow,
    pending: State<'_, PendingWindowPaths>,
) -> Option<String> {
    pending
        .0
        .lock()
        .expect("pending path lock poisoned")
        .remove(window.label())
}

#[tauri::command]
async fn new_window(app: AppHandle, path: Option<String>) -> Result<String, AppError> {
    create_viewer_window(&app, path)
}

#[tauri::command]
async fn pick_open_target(window: WebviewWindow) -> Result<Option<String>, AppError> {
    #[cfg(target_os = "macos")]
    {
        let handle = rfd::AsyncFileDialog::new()
            .set_title("选择文件夹或 Markdown 文件")
            .add_filter("Markdown 文档", &["md", "markdown"])
            .set_parent(&window)
            .pick_file_or_folder()
            .await;
        return Ok(handle.map(|h| display_path(h.path())));
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        Err(AppError::InvalidPath(
            "UNSUPPORTED_COMBINED_PICKER".to_string(),
        ))
    }
}

#[tauri::command]
async fn scan_workspace(path: String) -> Result<WorkspaceSnapshot, AppError> {
    let (_canon_root, _single_file, snapshot) =
        scan_workspace_snapshot(PathBuf::from(&path).as_path())?;
    Ok(snapshot)
}

#[tauri::command]
async fn open_workspace(
    app: AppHandle,
    window: WebviewWindow,
    registry: State<'_, WorkspaceRegistry>,
    watcher_registry: State<'_, WatcherRegistry>,
    config: State<'_, ConfigStore>,
    path: String,
) -> Result<WorkspaceSnapshot, AppError> {
    let mut snapshot = registry.open(window.label(), PathBuf::from(&path).as_path())?;
    if snapshot.is_single_file {
        let _ = config.record_recent_file(&snapshot.root_path, &snapshot.root_name);
        if let Some(single_file) = registry.single_file(window.label()) {
            if let Err(err) =
                watcher_registry.watch_single_file(app, window.label().to_string(), single_file)
            {
                eprintln!("single-file watcher start warning: {err}");
            }
        }
    } else {
        if snapshot.initial_file.is_none() {
            snapshot.initial_file = config.last_file_for(&snapshot.root_path);
        }
        let _ = config.record_recent_workspace(&snapshot.root_path, &snapshot.root_name);

        if let Ok(canon_root) = registry.canonical_root(window.label()) {
            if let Err(err) = watcher_registry.watch(app, window.label().to_string(), canon_root) {
                eprintln!("watcher start warning: {err}");
            }
        }
    }

    let _ = window.set_title(&format!("{} · Spec 阅读器", snapshot.root_name));
    Ok(snapshot)
}

#[tauri::command]
fn close_workspace(
    window: WebviewWindow,
    registry: State<'_, WorkspaceRegistry>,
    watcher_registry: State<'_, WatcherRegistry>,
) {
    watcher_registry.stop(window.label());
    registry.remove(window.label());
    let _ = window.set_title("Spec 阅读器 · Markdown 研发文档");
}

#[tauri::command]
async fn read_doc(
    app: AppHandle,
    window: WebviewWindow,
    registry: State<'_, WorkspaceRegistry>,
    rel_path: String,
) -> Result<DocContent, AppError> {
    let doc = registry.read_doc(window.label(), &rel_path)?;
    if registry.single_file(window.label()).is_none() {
        if let Ok(root) = registry.canonical_root(window.label()) {
            let root_path = display_path(&root);
            let rel = doc.rel_path.clone();
            std::thread::spawn(move || {
                if let Some(cfg) = app.try_state::<ConfigStore>() {
                    let _ = cfg.update_last_file(&root_path, &rel);
                }
            });
        }
    }
    Ok(doc)
}

#[tauri::command]
async fn save_doc(
    window: WebviewWindow,
    registry: State<'_, WorkspaceRegistry>,
    rel_path: String,
    text: String,
) -> Result<DocContent, AppError> {
    registry.save_doc(window.label(), &rel_path, &text)
}

#[tauri::command]
async fn search_docs(
    window: WebviewWindow,
    registry: State<'_, WorkspaceRegistry>,
    query: String,
) -> Result<SearchResponse, AppError> {
    let (root, files) = registry.snapshot_for_search(window.label())?;
    execute_search(&root, &files, &query)
}

#[tauri::command]
fn get_highlight_css_cmd() -> &'static str {
    get_highlight_css()
}

#[tauri::command]
fn highlight_code_blocks(blocks: Vec<CodeBlockInput>) -> Vec<String> {
    highlight_blocks(blocks)
}

#[tauri::command]
fn read_asset_data_url(
    window: WebviewWindow,
    registry: State<'_, WorkspaceRegistry>,
    rel_path: String,
) -> Result<String, AppError> {
    let root = registry.canonical_root(window.label())?;
    read_asset_as_data_url(&root, &rel_path)
}

#[tauri::command]
async fn export_html(target_path: String, html_content: String) -> Result<(), AppError> {
    write_exported_html(PathBuf::from(target_path).as_path(), &html_content)
}

#[tauri::command]
async fn export_pdf(window: WebviewWindow, target_path: String) -> Result<(), AppError> {
    export_window_to_pdf(window, PathBuf::from(target_path)).await
}

#[tauri::command]
fn print_doc(window: WebviewWindow) -> Result<(), AppError> {
    window
        .print()
        .map_err(|e| AppError::InvalidPath(format!("调起系统打印失败: {e}")))
}

#[tauri::command]
fn get_preferences(config: State<'_, ConfigStore>) -> UserPreferences {
    config.get()
}

#[tauri::command]
fn save_preferences(
    config: State<'_, ConfigStore>,
    prefs: UserPreferences,
) -> Result<(), AppError> {
    config.save(prefs)
}

#[tauri::command]
fn remove_recent_workspace(
    config: State<'_, ConfigStore>,
    path: String,
) -> Result<UserPreferences, AppError> {
    config.remove_recent_workspace(&path)
}

#[tauri::command]
fn remove_recent_file(
    config: State<'_, ConfigStore>,
    path: String,
) -> Result<UserPreferences, AppError> {
    config.remove_recent_file(&path)
}

#[tauri::command]
fn clear_recent_files(config: State<'_, ConfigStore>) -> Result<UserPreferences, AppError> {
    config.clear_recent_files()
}

#[tauri::command]
fn clear_recent_workspaces(config: State<'_, ConfigStore>) -> Result<UserPreferences, AppError> {
    config.clear_recent_workspaces()
}

#[tauri::command]
fn reorder_recent_workspaces(
    config: State<'_, ConfigStore>,
    ordered_paths: Vec<String>,
) -> Result<UserPreferences, AppError> {
    config.reorder_recent_workspaces(&ordered_paths)
}

#[tauri::command]
fn save_folder_order(
    config: State<'_, ConfigStore>,
    key: String,
    ordered_dirs: Vec<String>,
) -> Result<UserPreferences, AppError> {
    config.save_folder_order(key, ordered_dirs)
}

#[tauri::command]
fn toggle_pinned_dir(
    config: State<'_, ConfigStore>,
    entry: PinnedDirectory,
) -> Result<UserPreferences, AppError> {
    config.toggle_pinned_dir(entry)
}

#[tauri::command]
fn reorder_pinned_dirs(
    config: State<'_, ConfigStore>,
    ordered: Vec<PinnedDirectory>,
) -> Result<UserPreferences, AppError> {
    config.reorder_pinned_dirs(&ordered)
}

#[tauri::command]
fn get_app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
async fn check_update(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
) -> Result<Option<UpdateInfo>, AppError> {
    check_for_update(&app, &pending).await
}

#[tauri::command]
async fn install_update(
    app: AppHandle,
    window: WebviewWindow,
    pending: State<'_, PendingUpdate>,
) -> Result<(), AppError> {
    download_and_install_update(app, window, &pending).await
}

fn create_viewer_window(app: &AppHandle, path: Option<String>) -> Result<String, AppError> {
    let id = NEXT_WINDOW_ID.fetch_add(1, Ordering::Relaxed);
    let label = format!("win-{id}");

    if let Some(p) = path {
        if let Some(pending) = app.try_state::<PendingWindowPaths>() {
            pending
                .0
                .lock()
                .expect("pending path lock poisoned")
                .insert(label.clone(), p);
        }
    }

    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("index.html".into()))
        .title("Spec 阅读器 · Markdown 研发文档")
        .inner_size(1320.0, 860.0)
        .min_inner_size(760.0, 540.0);

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(16.0, 21.0));
    }

    builder
        .build()
        .map_err(|e| AppError::InvalidPath(format!("创建窗口失败: {e}")))?;

    Ok(label)
}

fn route_external_open_path(app: &AppHandle, raw_path: String) {
    let has_main_ws = app
        .try_state::<WorkspaceRegistry>()
        .map(|reg| reg.has_workspace("main"))
        .unwrap_or(false);

    if !has_main_ws {
        if let Some(pending) = app.try_state::<PendingWindowPaths>() {
            pending
                .0
                .lock()
                .expect("pending path lock poisoned")
                .insert("main".to_string(), raw_path.clone());
        }
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.set_focus();
            let _ = app.emit_to("main", "workspace://open-requested", OpenRequestedPayload { path: raw_path });
        }
        return;
    }

    let _ = create_viewer_window(app, Some(raw_path));
}

fn handle_asset_protocol(
    app: &AppHandle,
    request: tauri::http::Request<Vec<u8>>,
) -> Response<Vec<u8>> {
    let text_response = |status: StatusCode, msg: &str| {
        Response::builder()
            .status(status)
            .header("Content-Type", "text/plain; charset=utf-8")
            .header("X-Content-Type-Options", "nosniff")
            .body(msg.as_bytes().to_vec())
            .unwrap()
    };

    let Some((window_label, rel_path)) = parse_asset_uri_path(request.uri().path()) else {
        return text_response(StatusCode::BAD_REQUEST, "Invalid asset path");
    };

    let Some(registry) = app.try_state::<WorkspaceRegistry>() else {
        return text_response(StatusCode::INTERNAL_SERVER_ERROR, "Registry unavailable");
    };

    let Ok(root) = registry.canonical_root(&window_label) else {
        return text_response(StatusCode::FORBIDDEN, "Workspace not open");
    };

    let Ok(target) = resolve_safe_path(&root, &rel_path) else {
        return text_response(StatusCode::FORBIDDEN, "Access denied");
    };

    let Some(mime) = image_mime_for_path(&target) else {
        return text_response(StatusCode::FORBIDDEN, "Unsupported asset type");
    };

    match fs::read(&target) {
        Ok(bytes) => Response::builder()
            .status(StatusCode::OK)
            .header("Content-Type", mime)
            .header("X-Content-Type-Options", "nosniff")
            .header("Cache-Control", "no-store")
            .body(bytes)
            .unwrap(),
        Err(_) => text_response(StatusCode::NOT_FOUND, "Asset not found"),
    }
}

fn first_cli_path<'a, I>(args: I) -> Option<String>
where
    I: IntoIterator<Item = &'a str>,
{
    args.into_iter()
        .skip(1)
        .find(|s| !s.is_empty() && !s.starts_with('-'))
        .map(|s| s.to_string())
}

fn setup_app(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let config_dir = app
        .path()
        .app_config_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("spec-viewer"));
    app.manage(ConfigStore::load_or_default(config_dir));
    app.manage(WorkspaceRegistry::default());
    app.manage(WatcherRegistry::default());
    app.manage(PendingUpdate::default());

    let pending = PendingWindowPaths::default();
    let owned_args: Vec<String> = std::env::args_os()
        .map(|s| s.to_string_lossy().into_owned())
        .collect();
    if let Some(cli_arg) = first_cli_path(owned_args.iter().map(|s| s.as_str())) {
        pending
            .0
            .lock()
            .expect("pending path lock poisoned")
            .insert("main".to_string(), cli_arg);
    }
    app.manage(pending);

    Ok(())
}

fn handle_window_event(window: &tauri::Window, event: &WindowEvent) {
    if let WindowEvent::Destroyed = event {
        let app: &AppHandle = window.app_handle();
        if let Some(watcher_reg) = app.try_state::<WatcherRegistry>() {
            watcher_reg.stop(window.label());
        }
        if let Some(reg) = app.try_state::<WorkspaceRegistry>() {
            reg.remove(window.label());
        }
        if let Some(pending) = app.try_state::<PendingWindowPaths>() {
            pending
                .0
                .lock()
                .expect("pending path lock poisoned")
                .remove(window.label());
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init());

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder
            .plugin(tauri_plugin_process::init())
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_window_state::Builder::default().build())
            .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
                let str_args: Vec<&str> = argv.iter().map(|s| s.as_str()).collect();
                if let Some(path) = first_cli_path(str_args) {
                    route_external_open_path(app, path);
                } else if let Some(win) = app.webview_windows().values().next() {
                    let _ = win.set_focus();
                }
            }));
    }

    let app = builder
        .register_uri_scheme_protocol("spec-asset", |ctx, request| {
            handle_asset_protocol(ctx.app_handle(), request)
        })
        .setup(setup_app)
        .on_window_event(handle_window_event)
        .invoke_handler(tauri::generate_handler![
            take_startup_path,
            new_window,
            pick_open_target,
            scan_workspace,
            open_workspace,
            close_workspace,
            read_doc,
            save_doc,
            search_docs,
            get_highlight_css_cmd,
            highlight_code_blocks,
            read_asset_data_url,
            export_html,
            export_pdf,
            print_doc,
            get_preferences,
            save_preferences,
            remove_recent_workspace,
            remove_recent_file,
            clear_recent_files,
            clear_recent_workspaces,
            reorder_recent_workspaces,
            save_folder_order,
            toggle_pinned_dir,
            reorder_pinned_dirs,
            get_app_version,
            check_update,
            install_update
        ])
        .build(tauri::generate_context!())
        .expect("error while building spec-viewer");

    app.run(|app_handle, event| {
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        if let RunEvent::Opened { urls } = event {
            for url in urls {
                if let Ok(path) = url.to_file_path() {
                    route_external_open_path(app_handle, display_path(&path));
                }
            }
        }
        #[cfg(not(any(target_os = "macos", target_os = "ios")))]
        let _ = (app_handle, event);
    });
}
