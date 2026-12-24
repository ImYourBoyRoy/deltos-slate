mod acceptance;
mod asset_ops;
mod assistant;
mod default_app;
mod display_path;
mod document_lint;
mod drag_open;
#[cfg(test)]
mod github_host_oracle;
mod markdown;
mod markdown_incremental;
mod markdown_source_map;
mod media_stream;
mod mobile_chrome;
mod mobile_files;
mod mobile_intents;
mod model;
mod performance;
#[cfg(test)]
mod phase0_benchmark;
mod reading_state;
mod reference_validation;
mod remote_tls;
mod render_frame;
mod security;
mod settings;
mod source_format;
mod store;
mod watch;
mod workspace_scan;

use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(desktop)]
use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_log::log;

/// Event delivery can fail while a window is closing; record it instead of
/// silently discarding the error.
fn log_result<T>(result: tauri::Result<T>, what: &str) {
    if let Err(error) = result {
        log::warn!("{what} failed: {error}");
    }
}

#[derive(Default)]
struct ShutdownApproval(AtomicBool);

#[tauri::command]
fn set_update_shutdown_approval(approval: State<'_, ShutdownApproval>, approved: bool) {
    approval.0.store(approved, Ordering::SeqCst);
}

#[tauri::command]
fn complete_shutdown(app: AppHandle, approval: State<'_, ShutdownApproval>) {
    approval.0.store(true, Ordering::SeqCst);
    app.exit(0);
}

#[tauri::command]
async fn startup_paths(app: AppHandle) -> Result<Vec<store::PathGrant>, store::CommandError> {
    // Canonicalising launch arguments can touch slow (network) paths.
    store::run_blocking(move || {
        let state = app.state::<store::SharedState>();
        #[allow(unused_mut)] // only mobile appends documents delivered by "Open with"
        let mut paths: Vec<String> = std::env::args().skip(1).collect();
        // Documents another app opened or shared into the app before the
        // webview was listening (mobile only). From here on they are pushed by
        // the `startup-paths` event instead.
        #[cfg(mobile)]
        if let Some(incoming) = app.try_state::<mobile_intents::IncomingDocuments>() {
            paths.extend(
                incoming
                    .mark_ready_and_take()
                    .into_iter()
                    .map(|path| path.to_string_lossy().into_owned()),
            );
        }
        Ok(store::startup_path_grants(state.inner(), paths))
    })
    .await
}

/// The native menu bar exists only on desktop; phones use the in-app toolbar.
#[cfg(desktop)]
fn build_menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let file = SubmenuBuilder::new(app, "File")
        .item(&MenuItemBuilder::with_id("new-document", "New Document").build(app)?)
        .item(&MenuItemBuilder::with_id("open-file", "Open File…").build(app)?)
        .item(&MenuItemBuilder::with_id("open-recent", "Open Recent…").build(app)?)
        .item(&MenuItemBuilder::with_id("open-folder", "Open Folder…").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("save", "Save").build(app)?)
        .item(&MenuItemBuilder::with_id("save-as", "Save As…").build(app)?)
        .item(&MenuItemBuilder::with_id("reload", "Reload from Disk").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("print", "Print").build(app)?)
        .item(&MenuItemBuilder::with_id("quit", "Quit").build(app)?)
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .item(&MenuItemBuilder::with_id("undo", "Undo").build(app)?)
        .item(&MenuItemBuilder::with_id("redo", "Redo").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("cut", "Cut").build(app)?)
        .item(&MenuItemBuilder::with_id("copy", "Copy").build(app)?)
        .item(&MenuItemBuilder::with_id("paste", "Paste").build(app)?)
        .item(&MenuItemBuilder::with_id("select-all", "Select All").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("command-palette", "Command Palette").build(app)?)
        .build()?;
    let view = SubmenuBuilder::new(app, "View")
        .item(&MenuItemBuilder::with_id("mode-rendered", "Rendered").build(app)?)
        .item(&MenuItemBuilder::with_id("mode-source", "Source").build(app)?)
        .item(&MenuItemBuilder::with_id("mode-split", "Split").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("toggle-left", "Toggle Left Sidebar").build(app)?)
        .item(&MenuItemBuilder::with_id("toggle-right", "Toggle Right Sidebar").build(app)?)
        .build()?;
    let navigate = SubmenuBuilder::new(app, "Navigate")
        .item(&MenuItemBuilder::with_id("back", "Back").build(app)?)
        .item(&MenuItemBuilder::with_id("forward", "Forward").build(app)?)
        .item(&MenuItemBuilder::with_id("quick-open", "Quick Open").build(app)?)
        .item(&MenuItemBuilder::with_id("go-heading", "Go to Heading").build(app)?)
        .build()?;
    let tools = SubmenuBuilder::new(app, "Tools")
        .item(&MenuItemBuilder::with_id("check-links", "Check Links").build(app)?)
        .item(&MenuItemBuilder::with_id("reindex", "Reindex Workspace").build(app)?)
        .item(&MenuItemBuilder::with_id("settings", "Settings").build(app)?)
        .build()?;
    let help = SubmenuBuilder::new(app, "Help")
        .item(&MenuItemBuilder::with_id("check-for-updates", "Check for Updates…").build(app)?)
        .separator()
        .item(&MenuItemBuilder::with_id("about", "About Markdown Desktop").build(app)?)
        .build()?;
    MenuBuilder::new(app)
        .item(&file)
        .item(&edit)
        .item(&view)
        .item(&navigate)
        .item(&tools)
        .item(&help)
        .build()
}

/// The log plugin defaults to TRACE, and the HTML parser used to sanitize rendered
/// Markdown (html5ever) emits one TRACE record per token. Formatting and writing every one
/// of them (logcat on Android, stdout and a log file on desktop) made rendering large
/// documents take minutes. Keep the app at Info (Debug in debug builds) and silence the
/// parser crates below Warn.
fn app_log_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    use tauri_plugin_log::log::LevelFilter;
    let app_level = if cfg!(debug_assertions) {
        LevelFilter::Debug
    } else {
        LevelFilter::Info
    };
    tauri_plugin_log::Builder::new()
        .level(app_level)
        .level_for("html5ever", LevelFilter::Warn)
        .level_for("markup5ever", LevelFilter::Warn)
        .level_for("selectors", LevelFilter::Warn)
        .level_for("notify", LevelFilter::Info)
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // The single-instance plugin must be initialized before later plugins.
    // Desktop only: a phone has exactly one activity per app.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
        // Relative arguments belong to the second instance's directory.
        let paths = store::resolve_launch_args(std::path::Path::new(&cwd), argv)
            .into_iter()
            .filter(|arg| !arg.starts_with('-'))
            .collect::<Vec<_>>();
        let state = app.state::<store::SharedState>();
        let grants = store::startup_path_grants(state.inner(), paths);
        log_result(app.emit("startup-paths", grants), "emit startup-paths");
        if let Some(window) = app.get_webview_window("main") {
            log_result(window.show(), "show window");
            log_result(window.set_focus(), "focus window");
        }
    }));
    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(app_log_plugin())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init());
    // Mobile pickers return content URIs; the fs plugin is registered only so
    // its Rust API can open them through the Android plugin (see
    // mobile_files.rs). No `fs:*` permission is granted to the webview.
    #[cfg(mobile)]
    let builder = builder
        .plugin(tauri_plugin_fs::init())
        .manage(mobile_files::PendingExports::default())
        .manage(mobile_intents::IncomingDocuments::default());
    // "Open with" / "Share to": the Kotlin half forwards intent references,
    // Rust imports them (see mobile_intents.rs).
    #[cfg(target_os = "android")]
    let builder = builder
        .plugin(mobile_intents::init())
        .plugin(mobile_chrome::init());
    // The signed Tauri updater and window-state restoration are desktop
    // features; mobile updates come from the store.
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_window_state::Builder::default().build());
    #[cfg(desktop)]
    let builder = builder.on_menu_event(|app, event| {
        if event.id().as_ref() == "quit" {
            log_result(app.emit("shutdown-request", ()), "emit shutdown-request");
        } else {
            log_result(
                app.emit("menu-action", event.id().as_ref()),
                "emit menu-action",
            );
        }
    });
    builder
        .manage(store::initial_state())
        .manage(ShutdownApproval::default())
        .manage(settings::SettingsStore::default())
        .manage(reading_state::ReadingStateStore::default())
        .register_asynchronous_uri_scheme_protocol(
            "markdown-media",
            |context, request, responder| {
                let app = context.app_handle().clone();
                tauri::async_runtime::spawn_blocking(move || {
                    responder.respond(media_stream::respond(&app, request))
                });
            },
        )
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event
                && !window.state::<ShutdownApproval>().0.load(Ordering::SeqCst)
            {
                api.prevent_close();
                log_result(window.emit("shutdown-request", ()), "emit shutdown-request");
            }
        })
        .on_webview_event(|webview, event| {
            if let tauri::WebviewEvent::DragDrop(drag) = event {
                drag_open::on_drag_drop(webview, drag);
            }
        })
        .setup(|app| {
            #[cfg(desktop)]
            app.set_menu(build_menu(app.handle())?)?;
            #[cfg(mobile)]
            mobile_files::spawn_stale_import_cleanup(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            startup_paths,
            mobile_chrome::set_system_chrome,
            mobile_chrome::set_immersive,
            reference_validation::validate_reference_edit,
            complete_shutdown,
            set_update_shutdown_approval,
            acceptance::acceptance_context,
            acceptance::write_acceptance_result,
            assistant::assistant_ollama_discover,
            assistant::assistant_ollama_test_model,
            assistant::assistant_ollama_feedback,
            default_app::request_default_markdown_app,
            settings::get_app_setting,
            settings::set_app_setting,
            settings::get_recent_documents,
            settings::set_recent_documents,
            settings::get_pinned_documents,
            settings::set_document_pinned,
            store::pin_workspace_document,
            store::reopen_last_workspace,
            store::resume_last_document,
            settings::set_resume_document,
            reading_state::get_reading_state,
            reading_state::set_reading_state,
            reading_state::touch_reading_state,
            reading_state::get_opened_times,
            store::pick_markdown_path,
            store::pick_workspace_path,
            store::pick_import_path,
            store::pick_image_path,
            store::pick_save_path,
            store::validate_recent_document_paths,
            store::issue_recent_document_grant,
            store::open_document_grant,
            store::create_untitled_document,
            store::open_workspace_grant,
            store::read_import_grant,
            store::open_workspace_document,
            store::open_document_link,
            store::read_document,
            store::render_source,
            document_lint::lint_document_references,
            store::save_document,
            store::check_document_revision,
            store::search_workspace,
            store::document_backlinks,
            store::resolve_asset,
            store::resolve_media_asset,
            store::reveal_asset,
            store::fetch_remote_asset,
            store::fetch_remote_media,
            store::save_recovery,
            store::clear_recovery,
            store::list_recovery,
            store::read_recovery,
            store::restore_recovery,
            store::discard_recovery,
            store::save_document_as,
            store::close_document,
            store::inspect_document,
            store::adopt_disk_revision,
            store::refresh_workspace,
            store::save_clipboard_image,
            store::copy_dropped_image,
            store::copy_selected_image,
            store::commit_staged_asset,
            store::discard_staged_asset,
            store::inspect_dropped_image,
            store::link_dropped_image,
            store::discard_dropped_image,
            store::consolidate_referenced_images
        ])
        .build(tauri::generate_context!())
        .expect("error while building Markdown Desktop")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event
                && !app.state::<ShutdownApproval>().0.load(Ordering::SeqCst)
            {
                api.prevent_exit();
                log_result(app.emit("shutdown-request", ()), "emit shutdown-request");
            }
        });
}
