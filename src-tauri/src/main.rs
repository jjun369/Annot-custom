#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    collections::HashSet,
    io::{BufRead, BufReader},
    net::TcpListener,
    os::windows::process::CommandExt,
    path::Path,
    process::{Child, Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
    time::Duration,
};

use tauri::{
    ipc::CapabilityBuilder,
    webview::{Cookie, NewWindowFeatures, NewWindowResponse},
    AppHandle, Manager, RunEvent, State, Theme, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

const MAIN: &str = "main";
const COOKIE: &str = "pagedock_tauri";
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Copy, PartialEq, Eq)]
enum DisplayTheme { System, Light, Dark }

impl DisplayTheme {
    fn parse(value: &str) -> Self {
        match value { "light" => Self::Light, "dark" => Self::Dark, _ => Self::System }
    }
    fn as_str(self) -> &'static str {
        match self { Self::System => "system", Self::Light => "light", Self::Dark => "dark" }
    }
    fn native(self) -> Option<Theme> {
        match self { Self::System => None, Self::Light => Some(Theme::Light), Self::Dark => Some(Theme::Dark) }
    }
}

#[derive(Default)]
struct CloseApproval(Mutex<HashSet<String>>);

fn read_display_theme(config: &Path) -> DisplayTheme {
    let file = config.join("display-preferences.json");
    let Ok(contents) = std::fs::read_to_string(file) else { return DisplayTheme::System; };
    // The settings writer stores compact JSON with a validated theme field.
    if contents.contains("\"theme\":\"dark\"") { DisplayTheme::Dark }
    else if contents.contains("\"theme\":\"light\"") { DisplayTheme::Light }
    else { DisplayTheme::System }
}

struct LocalServer {
    child: Mutex<Child>,
    origin: Url,
}

impl Drop for LocalServer {
    fn drop(&mut self) {
        if let Ok(child) = self.child.get_mut() {
            child.stdin.take();
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn same_origin(url: &Url, origin: &Url) -> bool {
    url.origin() == origin.origin() && url.username().is_empty() && url.password().is_none()
}

fn start_server(
    runtime: &Path,
    config: &Path,
    documents: &Path,
    version: &str,
    token: &str,
) -> Result<(LocalServer, mpsc::Receiver<()>), Box<dyn std::error::Error>> {
    let reservation = TcpListener::bind(("127.0.0.1", 0))?;
    let port = reservation.local_addr()?.port();
    let origin = Url::parse(&format!("http://127.0.0.1:{port}/"))?;
    let server = runtime.join("app");
    let mut command = Command::new(runtime.join("node.exe"));
    command
        .args(["--require", "./desktop-parent.cjs", "server.js"])
        .current_dir(&server)
        .env("NODE_ENV", "production")
        .env("HOSTNAME", "127.0.0.1")
        .env("PORT", port.to_string())
        .env("NEXT_TELEMETRY_DISABLED", "1")
        .env("PAGEDOCK_DESKTOP", "1")
        .env("PAGEDOCK_DESKTOP_TOKEN", token)
        .env("PAGEDOCK_TAURI_ORIGIN", origin.origin().ascii_serialization())
        .env("PAGEDOCK_CONFIG_DIR", config)
        .env("PAGEDOCK_DOCUMENTS_DIR", documents)
        .env("PAGEDOCK_PDF_TEXT_ENGINE", "node")
        .env("PAGEDOCK_APP_VERSION", version)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("ELECTRON_RUN_AS_NODE")
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    drop(reservation);

    let mut child = command.spawn()?;
    let stdout = child.stdout.take().expect("server stdout is piped");
    let (ready, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut ready = Some(ready);
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if line.contains("Ready in") {
                if let Some(sender) = ready.take() {
                    let _ = sender.send(());
                }
            }
        }
    });
    Ok((LocalServer { child: Mutex::new(child), origin }, receiver))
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
    let theme = app.path().app_config_dir().ok().map(|path| read_display_theme(&path)).unwrap_or(DisplayTheme::System);
    let script = include_str!("bridge.js")
        .replace("__PAGEDOCK_ORIGIN__", &origin_js)
        .replace("__PAGEDOCK_THEME__", theme.as_str());
    let popup = features.is_some();
    let builder = WebviewWindowBuilder::new(app, label, launch)
        .title("PageDock")
        .inner_size(1440.0, 920.0)
        .min_inner_size(960.0, 640.0)
        .theme(theme.native())
        .initialization_script(script)
        .on_navigation(move |url| {
            same_origin(url, &nav_origin)
                || (!popup && label_is_startup(url))
                || (popup && url.as_str() == "about:blank")
        })
        .on_new_window(move |url, features| {
            if same_origin(&url, &popup_origin) {
                let label = format!("local-{}", Uuid::new_v4());
                let blank = Url::parse("about:blank").expect("valid blank window URL");
                match build_window(&popup_app, &label, WebviewUrl::External(blank), &popup_origin, Some(features)) {
                    Ok(window) => return NewWindowResponse::Create { window },
                    Err(error) => eprintln!("PageDock source window creation failed: {error}"),
                }
            } else if matches!(url.scheme(), "https" | "http") && !url.host_str().is_some_and(|host| {
                host == "localhost" || host.ends_with(".localhost") || host.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback())
            }) {
                let _ = popup_app.opener().open_url(url.as_str(), None::<&str>);
            }
            NewWindowResponse::Deny
        });
    let builder = match theme {
        DisplayTheme::Dark => builder.background_color(tauri::webview::Color(21,25,28,255)),
        DisplayTheme::Light => builder.background_color(tauri::webview::Color(248,247,244,255)),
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
    window.set_theme(DisplayTheme::parse(&theme).native()).map_err(|_| "창 테마를 적용하지 못했습니다.".into())
}

#[tauri::command]
fn finish_window_close(window: WebviewWindow, approved: State<'_, CloseApproval>) -> Result<(), String> {
    approved.0.lock().map_err(|_| "창 닫기 상태를 확인하지 못했습니다.".to_string())?.insert(window.label().to_string());
    window.close().map_err(|_| "창을 닫지 못했습니다.".into())
}

fn label_is_startup(url: &Url) -> bool {
    url.as_str() == "http://tauri.localhost/" || url.as_str() == "http://tauri.localhost/index.html"
}

#[tauri::command]
async fn select_directory(window: WebviewWindow, app: AppHandle) -> Result<Option<String>, String> {
    let current = window.url().map_err(|_| "창 위치를 확인할 수 없습니다.")?;
    let server = app.state::<LocalServer>();
    if window.label() != MAIN || !same_origin(&current, &server.origin) {
        return Err("PageDock 기본 창에서 폴더를 선택해 주세요.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        app.dialog().file().set_parent(&window).blocking_pick_folder()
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
        .invoke_handler(tauri::generate_handler![select_directory, set_display_theme, finish_window_close])
        .setup(|app| {
            let paths = app.path();
            let config = paths.app_config_dir()?;
            std::fs::create_dir_all(&config)?;
            app.manage(CloseApproval::default());
            let runtime = paths.resource_dir()?.join("runtime");
            let documents = paths.document_dir()?;
            let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
            let (server, ready) = start_server(&runtime, &config, &documents, &app.package_info().version.to_string(), &token)?;
            let origin = server.origin.clone();
            app.manage(server);
            app.add_capability(CapabilityBuilder::new("pagedock-local-directory")
                .local(false).remote(format!("{}/*", origin.origin().ascii_serialization()))
                .window(MAIN).permission("allow-select-directory"))?;
            app.add_capability(CapabilityBuilder::new("pagedock-display-controls")
                .local(true).remote(format!("{}/*", origin.origin().ascii_serialization()))
                .windows([MAIN, "local-*"]).permission("allow-set-display-theme").permission("allow-finish-window-close"))?;
            let handle = app.handle().clone();
            let window = build_window(&handle, MAIN, WebviewUrl::App("index.html".into()), &origin, None)?;
            thread::spawn(move || {
                let result = (|| -> Result<(), Box<dyn std::error::Error>> {
                    ready.recv_timeout(Duration::from_secs(45))?;
                    let cookie = Cookie::build((COOKIE, token)).domain("127.0.0.1").path("/")
                        .http_only(true).same_site(tauri::webview::cookie::SameSite::Strict).build();
                    window.set_cookie(cookie)?;
                    window.navigate(origin)?;
                    Ok(())
                })();
                if result.is_err() {
                    handle.dialog().message("PageDock 내부 서비스를 시작하지 못했습니다.")
                        .title("PageDock 실행 오류").blocking_show();
                    handle.exit(1);
                }
            });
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
        Ok(app) => app.run(|handle, event| {
            if matches!(event, RunEvent::Exit) {
                if let Some(server) = handle.try_state::<LocalServer>() {
                    if let Ok(mut child) = server.child.lock() {
                        child.stdin.take();
                        let _ = child.kill();
                        let _ = child.wait();
                    }
                }
            }
        }),
        Err(error) => {
            eprintln!("PageDock initialization failed: {error}");
            std::process::exit(1);
        }
    }
}
