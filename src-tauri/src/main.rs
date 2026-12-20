#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai;
mod native_docs;
mod native_notes;
mod runtime;
mod transport;
use std::{collections::HashSet, path::Path, sync::Mutex};
use tauri::{
    ipc::CapabilityBuilder,
    webview::{NewWindowFeatures, NewWindowResponse},
    AppHandle, Manager, State, Theme, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
pub use transport::{Reply, Request, Upload};
use uuid::Uuid;

const MAIN: &str = "main";
#[derive(Clone, Copy, PartialEq, Eq)]
enum DisplayTheme {
    System,
    Light,
    Dark,
}

impl DisplayTheme {
    fn parse(value: &str) -> Self {
        match value {
            "light" => Self::Light,
            "dark" => Self::Dark,
            _ => Self::System,
        }
    }
    fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Light => "light",
            Self::Dark => "dark",
        }
    }
    fn native(self) -> Option<Theme> {
        match self {
            Self::System => None,
            Self::Light => Some(Theme::Light),
            Self::Dark => Some(Theme::Dark),
        }
    }
}

#[derive(Default)]
struct CloseApproval(Mutex<HashSet<String>>);

fn read_display_theme(config: &Path) -> DisplayTheme {
    let file = config.join("display-preferences.json");
    let Ok(contents) = std::fs::read_to_string(file) else {
        return DisplayTheme::System;
    };
    // The settings writer stores compact JSON with a validated theme field.
    if contents.contains("\"theme\":\"dark\"") {
        DisplayTheme::Dark
    } else if contents.contains("\"theme\":\"light\"") {
        DisplayTheme::Light
    } else {
        DisplayTheme::System
    }
}

fn same_origin(url: &Url, origin: &Url) -> bool {
    url.origin() == origin.origin() && url.username().is_empty() && url.password().is_none()
}

fn build_window(
    app: &AppHandle,
    label: &str,
    launch: WebviewUrl,
    origin: &Url,
    features: Option<NewWindowFeatures>,
) -> tauri::Result<WebviewWindow> {
    let nav_origin = origin.clone();
    let popup_origin = origin.clone();
    let popup_app = app.clone();
    let origin_js = format!("{:?}", origin.origin().ascii_serialization());
    let theme = app
        .path()
        .app_config_dir()
        .ok()
        .map(|path| read_display_theme(&path))
        .unwrap_or(DisplayTheme::System);
    let script = include_str!("bridge.js")
        .replace("__PAGEDOCK_ORIGIN__", &origin_js)
        .replace("__PAGEDOCK_THEME__", theme.as_str());
    let smoke = std::env::args().any(|a| a == "--native-smoke-test");
    let script = if smoke {
        format!("{}\n{}", script, include_str!("smoke.js"))
    } else {
        script
    };
    let popup = features.is_some();
    let builder = WebviewWindowBuilder::new(app, label, launch)
        .title("PageDock Native Preview")
        .visible(!smoke)
        .inner_size(1440.0, 920.0)
        .min_inner_size(960.0, 640.0)
        .theme(theme.native())
        .initialization_script(script)
        .on_navigation(move |url| {
            same_origin(url, &nav_origin) || (popup && url.as_str() == "about:blank")
        })
        .on_new_window(move |url, features| {
            if same_origin(&url, &popup_origin) {
                let label = format!("local-{}", Uuid::new_v4());
                let blank = Url::parse("about:blank").expect("valid blank window URL");
                match build_window(
                    &popup_app,
                    &label,
                    WebviewUrl::External(blank),
                    &popup_origin,
                    Some(features),
                ) {
                    Ok(window) => return NewWindowResponse::Create { window },
                    Err(error) => eprintln!("PageDock source window creation failed: {error}"),
                }
            } else if matches!(url.scheme(), "https" | "http")
                && !url.host_str().is_some_and(|host| {
                    host == "localhost"
                        || host.ends_with(".localhost")
                        || host
                            .parse::<std::net::IpAddr>()
                            .is_ok_and(|ip| ip.is_loopback())
                })
            {
                let _ = popup_app.opener().open_url(url.as_str(), None::<&str>);
            }
            NewWindowResponse::Deny
        });
    let builder = match theme {
        DisplayTheme::Dark => builder.background_color(tauri::webview::Color(21, 25, 28, 255)),
        DisplayTheme::Light => builder.background_color(tauri::webview::Color(248, 247, 244, 255)),
        DisplayTheme::System => builder,
    };
    match features {
        Some(features) => builder.window_features(features).build(),
        None => builder.build(),
    }
}

#[tauri::command]
fn set_display_theme(window: WebviewWindow, theme: String) -> Result<(), String> {
    if !matches!(theme.as_str(), "system" | "light" | "dark") {
        return Err("화면 테마 값이 올바르지 않습니다.".into());
    }
    window
        .set_theme(DisplayTheme::parse(&theme).native())
        .map_err(|_| "창 테마를 적용하지 못했습니다.".into())
}

#[tauri::command]
fn finish_window_close(
    window: WebviewWindow,
    approved: State<'_, CloseApproval>,
) -> Result<(), String> {
    approved
        .0
        .lock()
        .map_err(|_| "창 닫기 상태를 확인하지 못했습니다.".to_string())?
        .insert(window.label().to_string());
    window.close().map_err(|_| "창을 닫지 못했습니다.".into())
}

#[tauri::command]
async fn select_directory(window: WebviewWindow, app: AppHandle) -> Result<Option<String>, String> {
    let current = window.url().map_err(|_| "창 위치를 확인할 수 없습니다.")?;

    if window.label() != MAIN || current.origin().ascii_serialization() != "http://tauri.localhost"
    {
        return Err("PageDock 기본 창에서 폴더를 선택해 주세요.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_parent(&window)
            .blocking_pick_folder()
            .and_then(|folder| folder.into_path().ok())
            .map(|folder| folder.to_string_lossy().into_owned())
    })
    .await
    .map_err(|_| "폴더 선택 창을 열지 못했습니다.".into())
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window(MAIN) {
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        // Let the native window handler decide how to open links from the webview.
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .invoke_handler(tauri::generate_handler![transport::native_request, select_directory, set_display_theme, finish_window_close])
        .setup(|app| {
            let paths = app.path();
            let config = paths.app_config_dir()?;
            std::fs::create_dir_all(&config)?;
            app.manage(CloseApproval::default());
            let origin = Url::parse("http://tauri.localhost/")?;
            let root=if std::env::args().any(|a|a=="--native-smoke-test"){std::env::temp_dir().join(format!("pagedock-smoke-{}",Uuid::new_v4()))}else{transport::library(&config,&paths.document_dir()?)};
            std::fs::create_dir_all(&root)?;
            std::env::set_var("PAGEDOCK_CONFIG_DIR", &config);
            std::env::set_var("PAGEDOCK_ROOT", &root);
            app.manage(transport::Library(root));
            app.add_capability(CapabilityBuilder::new("pagedock-local-directory")
                .local(true).window(MAIN).permission("allow-select-directory"))?;
            app.add_capability(CapabilityBuilder::new("pagedock-display-controls")
                .local(true).windows([MAIN, "local-*"]).permission("allow-native-request")
                .permission("allow-set-display-theme").permission("allow-finish-window-close"))?;
            build_window(app.handle(), MAIN, WebviewUrl::App("index.html".into()), &origin, None)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let approved = window.app_handle().try_state::<CloseApproval>()
                    .and_then(|state| state.0.lock().ok().map(|mut labels| labels.remove(window.label())))
                    .unwrap_or(false);
                if !approved {
                    if let Some(webview) = window.app_handle().get_webview_window(window.label()) {
                        if webview.eval("(()=>{const e=new Event('pagedock-close',{cancelable:true});if(window.dispatchEvent(e))window.dispatchEvent(new Event('pagedock-close-ready'));})();").is_ok() { api.prevent_close(); }
                    }
                }
            }
            if window.label() == MAIN && matches!(event, WindowEvent::Destroyed) {
                window.app_handle().exit(0);
            }
        })
        .build(tauri::generate_context!());
    match app {
        Ok(app) => app.run(|_, _| {}),
        Err(error) => {
            eprintln!("PageDock initialization failed: {error}");
            std::process::exit(1);
        }
    }
}
