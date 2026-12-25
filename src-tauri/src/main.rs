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
const SIDE_CHAT: &str = "side-chat";
const PDF_CHAT: &str = "pdf-chat";
static SIDE_CHAT_OPEN_LOCK: Mutex<()> = Mutex::new(());
pub(crate) static LIBRARY_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone)]
struct PdfChatWindowRecord {
    session_id: String,
    document_id: Option<String>,
    folder_path: String,
    pdf_path: String,
    thread_id: Option<String>,
    parent_message_id: Option<String>,
    parent_thread_id: Option<String>,
    transfer_id: String,
    composer_owner: &'static str,
    transfer: Option<serde_json::Value>,
}

#[derive(Default)]
struct PdfChatWindowState(Mutex<Option<PdfChatWindowRecord>>);

impl PdfChatWindowRecord {
    fn public_state(&self) -> serde_json::Value {
        serde_json::json!({
            "sessionId": self.session_id,
            "composerOwner": self.composer_owner,
            "transferId": self.transfer_id,
            "threadId": self.thread_id,
            "parentMessageId": self.parent_message_id,
            "parentThreadId": self.parent_thread_id,
        })
    }

    fn handoff(&self) -> serde_json::Value {
        let mut value = serde_json::json!({ "sessionId": self.session_id });
        if let Some(document_id) = &self.document_id {
            value["documentId"] = serde_json::json!(document_id);
        }
        if let Some(thread_id) = &self.thread_id {
            value["threadId"] = serde_json::json!(thread_id);
        }
        if let Some(parent_message_id) = &self.parent_message_id {
            value["parentMessageId"] = serde_json::json!(parent_message_id);
        }
        if let Some(parent_thread_id) = &self.parent_thread_id {
            value["parentThreadId"] = serde_json::json!(parent_thread_id);
        }
        value
    }
}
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
    let ui_smoke = std::env::args().any(|arg| arg == "--native-ui-smoke-test");
    let smoke = ui_smoke || std::env::args().any(|arg| arg == "--native-smoke-test");
    let script = if smoke {
        format!(
            "{}\nwindow.__PAGEDOCK_NATIVE_UI_SMOKE__ = {};\n{}",
            script,
            ui_smoke,
            include_str!("smoke.js")
        )
    } else {
        script
    };
    let popup = features.is_some();
    let is_side_chat = label == SIDE_CHAT;
    let is_pdf_chat = label == PDF_CHAT;
    let builder = WebviewWindowBuilder::new(app, label, launch)
        .title(if is_side_chat {
            "PageDock 사이드채팅"
        } else if is_pdf_chat {
            "PageDock PDF 대화"
        } else {
            "PageDock Native Preview"
        })
        .visible(!smoke || ui_smoke)
        .inner_size(
            if is_side_chat || is_pdf_chat {
                1260.0
            } else {
                1440.0
            },
            if is_side_chat || is_pdf_chat {
                860.0
            } else {
                920.0
            },
        )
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

fn ensure_main_local_window(window: &WebviewWindow) -> Result<(), String> {
    let current = window.url().map_err(|_| "창 위치를 확인할 수 없습니다.")?;
    if window.label() != MAIN || current.origin().ascii_serialization() != "http://tauri.localhost"
    {
        return Err("PageDock 기본 창에서만 복구 ZIP을 사용할 수 있습니다.".into());
    }
    Ok(())
}

fn ensure_side_chat_caller(window: &WebviewWindow) -> Result<(), String> {
    let current = window.url().map_err(|_| "창 위치를 확인할 수 없습니다.")?;
    if window.label() != MAIN || current.origin().ascii_serialization() != "http://tauri.localhost"
    {
        return Err("PageDock 기본 창에서 사이드채팅을 열어 주세요.".into());
    }
    Ok(())
}

fn side_chat_launch_url(handoff: Option<&serde_json::Value>) -> Result<Url, String> {
    let mut url = Url::parse("http://tauri.localhost/index.html?route=%2Fside-chat")
        .map_err(|_| "사이드채팅 주소를 만들지 못했습니다.")?;
    if let Some(handoff) = handoff {
        let json =
            serde_json::to_string(handoff).map_err(|_| "선택 원문을 전달하지 못했습니다.")?;
        let encoded =
            percent_encoding::utf8_percent_encode(&json, percent_encoding::NON_ALPHANUMERIC);
        url.set_fragment(Some(&format!("handoff={encoded}")));
    }
    Ok(url)
}

fn dispatch_local_event(
    window: &WebviewWindow,
    name: &str,
    payload: &serde_json::Value,
) -> Result<(), String> {
    let payload =
        serde_json::to_string(payload).map_err(|_| "창 간 자료를 전달하지 못했습니다.")?;
    window
        .eval(&format!(
            "window.dispatchEvent(new CustomEvent({:?},{{detail:{payload}}}));",
            name
        ))
        .map_err(|_| "다른 PageDock 창에 자료를 전달하지 못했습니다.".into())
}

#[tauri::command]
async fn open_side_chat(
    window: WebviewWindow,
    app: AppHandle,
    handoff: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    ensure_side_chat_caller(&window)?;
    let _guard = SIDE_CHAT_OPEN_LOCK
        .lock()
        .map_err(|_| "사이드채팅 창 상태를 확인하지 못했습니다.")?;
    if let Some(side_chat) = app.get_webview_window(SIDE_CHAT) {
        side_chat
            .show()
            .map_err(|_| "사이드채팅 창을 표시하지 못했습니다.")?;
        side_chat
            .unminimize()
            .map_err(|_| "사이드채팅 창을 복원하지 못했습니다.")?;
        side_chat
            .set_focus()
            .map_err(|_| "사이드채팅 창에 포커스를 줄 수 없습니다.")?;
        if let Some(handoff) = handoff.as_ref() {
            dispatch_local_event(&side_chat, "pagedock-side-chat-handoff", handoff)?;
        }
        return Ok(serde_json::json!({ "mode": "focused" }));
    }
    let origin = Url::parse("http://tauri.localhost/")
        .map_err(|_| "PageDock 로컬 주소를 확인할 수 없습니다.")?;
    let launch = WebviewUrl::External(side_chat_launch_url(handoff.as_ref())?);
    build_window(&app, SIDE_CHAT, launch, &origin, None)
        .map_err(|_| "사이드채팅 창을 열지 못했습니다.".to_string())?;
    Ok(serde_json::json!({ "mode": "window" }))
}

#[tauri::command]
async fn side_chat_source_jump(
    window: WebviewWindow,
    app: AppHandle,
    request: serde_json::Value,
) -> Result<bool, String> {
    let current = window.url().map_err(|_| "창 위치를 확인할 수 없습니다.")?;
    if window.label() != SIDE_CHAT
        || current.origin().ascii_serialization() != "http://tauri.localhost"
    {
        return Err("PageDock 사이드채팅 창에서만 원문을 열 수 있습니다.".into());
    }
    let Some(main) = app.get_webview_window(MAIN) else {
        return Ok(false);
    };
    main.show()
        .map_err(|_| "Reader 창을 표시하지 못했습니다.")?;
    main.unminimize()
        .map_err(|_| "Reader 창을 복원하지 못했습니다.")?;
    main.set_focus()
        .map_err(|_| "Reader 창에 포커스를 줄 수 없습니다.")?;
    dispatch_local_event(&main, "pagedock-side-chat-source-jump", &request)?;
    Ok(true)
}

fn ensure_local_window(window: &WebviewWindow, allowed_labels: &[&str]) -> Result<(), String> {
    let current = window.url().map_err(|_| "창 위치를 확인할 수 없습니다.")?;
    if !allowed_labels.contains(&window.label())
        || current.origin().ascii_serialization() != "http://tauri.localhost"
    {
        return Err("PageDock PDF 대화 창에서만 사용할 수 있습니다.".into());
    }
    Ok(())
}

fn resolve_pdf_chat_session(
    root: &Path,
    handoff: &serde_json::Value,
) -> Result<
    (
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
    ),
    String,
> {
    let session_id = handoff["sessionId"].as_str().unwrap_or_default().trim();
    let document_id = handoff["documentId"]
        .as_str()
        .map(str::trim)
        .filter(|id| !id.is_empty());
    let thread_id = handoff["threadId"]
        .as_str()
        .map(str::trim)
        .filter(|id| !id.is_empty());
    let parent_message_id = handoff["parentMessageId"]
        .as_str()
        .map(str::trim)
        .filter(|id| !id.is_empty());
    let expected_parent_thread_id = handoff["parentThreadId"]
        .as_str()
        .map(str::trim)
        .filter(|id| !id.is_empty());
    if session_id.is_empty() || session_id.len() > 128 {
        return Err("PDF 대화 ID를 확인해 주세요.".into());
    }
    if thread_id.is_some_and(|id| id.len() > 128)
        || parent_message_id.is_some_and(|id| id.len() > 128)
        || expected_parent_thread_id.is_some_and(|id| id.len() > 128)
        || document_id.is_some_and(|id| id.len() > 128)
    {
        return Err("PDF 대화 연결 ID를 확인해 주세요.".into());
    }
    if thread_id.is_some() != parent_message_id.is_some() {
        return Err("이어진 질문의 대화 ID를 확인해 주세요.".into());
    }

    let root = root
        .canonicalize()
        .map_err(|_| "Library 위치를 확인할 수 없습니다.")?;
    let walker = walkdir::WalkDir::new(&root)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| {
            entry.depth() == 0
                || !entry.file_type().is_dir()
                || !entry.file_name().to_string_lossy().starts_with('.')
        });
    let mut matched: Option<(String, serde_json::Value)> = None;
    for entry in walker {
        let entry = entry.map_err(|_| "Library 폴더를 확인하지 못했습니다.")?;
        if !entry.file_type().is_dir() {
            continue;
        }
        let sessions_path = entry.path().join(".annot/sessions.json");
        if !sessions_path.is_file() {
            continue;
        }
        let Ok(contents) = std::fs::read_to_string(&sessions_path) else {
            continue;
        };
        let Ok(sessions) = serde_json::from_str::<serde_json::Value>(&contents) else {
            continue;
        };
        let Some(sessions) = sessions.as_array() else {
            continue;
        };
        for session in sessions
            .iter()
            .filter(|session| session["id"] == session_id)
        {
            if matched.is_some() {
                return Err("같은 ID의 대화가 여러 폴더에 있어 안전하게 열 수 없습니다.".into());
            }
            let relative_folder = entry
                .path()
                .strip_prefix(&root)
                .map_err(|_| "대화 폴더를 확인할 수 없습니다.")?;
            let folder_path = if relative_folder.as_os_str().is_empty() {
                ".".to_owned()
            } else {
                relative_folder.to_string_lossy().replace('\\', "/")
            };
            matched = Some((folder_path, session.clone()));
        }
    }
    let (folder_path, session) = matched.ok_or("PDF 대화를 찾을 수 없습니다.")?;
    if session["sessionKind"] != "pdf" {
        return Err("PDF 대화만 별도 창에서 열 수 있습니다.".into());
    }
    let pdf_path = session["pdfPath"].as_str().unwrap_or_default().trim();
    if pdf_path.is_empty() {
        return Err("연결된 PDF 위치를 확인할 수 없습니다.".into());
    }
    let saved_document_id = session["documentId"]
        .as_str()
        .map(str::trim)
        .filter(|id| !id.is_empty());
    if document_id.is_some_and(|expected| saved_document_id != Some(expected)) {
        return Err("PDF 대화의 문서 ID가 달라졌습니다. Reader에서 다시 열어 주세요.".into());
    }
    let parent_thread_id =
        if let (Some(thread_id), Some(parent_id)) = (thread_id, parent_message_id) {
            let thread = session["followUpThreads"]
                .as_array()
                .and_then(|threads| threads.iter().find(|thread| thread["id"] == thread_id))
                .ok_or("이어진 질문을 찾을 수 없습니다.")?;
            if thread["parentMessageId"] != parent_id {
                return Err("이어진 질문의 원본 답변이 달라졌습니다.".into());
            }
            let parent_thread_id = thread["parentThreadId"]
                .as_str()
                .filter(|id| !id.trim().is_empty());
            let parent_messages = if let Some(parent_thread_id) = parent_thread_id {
                session["followUpThreads"]
                    .as_array()
                    .and_then(|threads| threads.iter().find(|item| item["id"] == parent_thread_id))
                    .and_then(|item| item["messages"].as_array())
            } else {
                session["messages"].as_array()
            };
            let exists = parent_messages.is_some_and(|messages| {
                messages
                    .iter()
                    .any(|message| message["id"] == parent_id && message["role"] == "assistant")
            });
            if !exists {
                return Err("이어진 질문의 원본 답변을 찾을 수 없습니다.".into());
            }
            parent_thread_id.map(str::to_owned)
        } else {
            None
        };
    if expected_parent_thread_id
        .is_some_and(|expected| parent_thread_id.as_deref() != Some(expected))
    {
        return Err("이어진 질문의 상위 갈래가 달라졌습니다.".into());
    }
    Ok((
        folder_path,
        pdf_path.to_owned(),
        saved_document_id.map(str::to_owned),
        thread_id.map(str::to_owned),
        parent_thread_id,
    ))
}

fn valid_pdf_chat_source_context(source: &serde_json::Value, document_id: Option<&str>) -> bool {
    let scope = source["scope"].as_str().unwrap_or_default();
    let page = source["page"].as_u64().filter(|page| *page > 0);
    let source_document_id = source["documentId"]
        .as_str()
        .filter(|id| !id.trim().is_empty());
    if source["id"]
        .as_str()
        .is_none_or(|id| id.trim().is_empty() || id.len() > 128)
        || !matches!(scope, "selection" | "page" | "pdf")
        || source["rects"]
            .as_array()
            .is_some_and(|rects| rects.len() > 128)
        || document_id.is_some_and(|expected| source_document_id != Some(expected))
    {
        return false;
    }
    match scope {
        "selection" => {
            page.is_some()
                && source["text"]
                    .as_str()
                    .is_some_and(|text| !text.trim().is_empty() && text.chars().count() <= 12_000)
                && source["rects"]
                    .as_array()
                    .is_some_and(|rects| !rects.is_empty())
        }
        "page" => page.is_some(),
        "pdf" => true,
        _ => false,
    }
}

fn validate_pdf_chat_transfer(
    transfer: Option<serde_json::Value>,
    document_id: Option<&str>,
    thread_id: Option<&str>,
    parent_message_id: Option<&str>,
) -> Result<Option<serde_json::Value>, String> {
    let Some(transfer) = transfer else {
        return Ok(None);
    };
    if serde_json::to_vec(&transfer)
        .map_err(|_| "초안을 창으로 전달하지 못했습니다.")?
        .len()
        > 256 * 1024
    {
        return Err("초안이 너무 길어 창을 이동할 수 없습니다.".into());
    }
    for key in ["composer", "thread"] {
        if transfer.get(key).is_some_and(|value| !value.is_object()) {
            return Err("대화 초안 형식이 올바르지 않습니다.".into());
        }
    }
    if let Some(composer) = transfer.get("composer") {
        if composer["input"]
            .as_str()
            .is_none_or(|input| input.chars().count() > 64_000)
            || (composer
                .get("sourceContext")
                .is_some_and(|source| !source.is_null())
                && !valid_pdf_chat_source_context(&composer["sourceContext"], document_id))
        {
            return Err("PDF 대화 초안을 확인해 주세요.".into());
        }
    }
    if let Some(thread) = transfer.get("thread") {
        if thread_id.is_none_or(|id| thread["threadId"] != id)
            || parent_message_id.is_none_or(|id| thread["parentMessageId"] != id)
            || thread["input"]
                .as_str()
                .is_none_or(|input| input.chars().count() > 64_000)
            || (thread
                .get("sourceContext")
                .is_some_and(|source| !source.is_null())
                && !valid_pdf_chat_source_context(&thread["sourceContext"], document_id))
        {
            return Err("이어진 질문 초안을 확인해 주세요.".into());
        }
    }
    if transfer.get("composer").is_none() && transfer.get("thread").is_none() {
        return Err("대화 초안 형식이 올바르지 않습니다.".into());
    }
    Ok(Some(transfer))
}

#[tauri::command]
async fn open_pdf_chat(
    window: WebviewWindow,
    app: AppHandle,
    library: State<'_, transport::Library>,
    state: State<'_, PdfChatWindowState>,
    handoff: serde_json::Value,
    transfer: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    ensure_local_window(&window, &[MAIN])?;
    let session_id = handoff["sessionId"]
        .as_str()
        .unwrap_or_default()
        .trim()
        .to_owned();
    let parent_message_id = handoff["parentMessageId"]
        .as_str()
        .map(str::trim)
        .filter(|id| !id.is_empty());
    let (folder_path, pdf_path, document_id, thread_id, parent_thread_id) =
        resolve_pdf_chat_session(&library.0, &handoff)?;
    let transfer = validate_pdf_chat_transfer(
        transfer,
        document_id.as_deref(),
        thread_id.as_deref(),
        parent_message_id,
    )?;
    let transfer_id;
    let public_state;
    let current_handoff;
    let replaced_state;
    {
        let mut active = state
            .0
            .lock()
            .map_err(|_| "PDF 대화 창 상태를 확인하지 못했습니다.")?;
        if active.as_ref().is_some_and(|previous| {
            previous.composer_owner == "popup"
                && (previous.session_id != session_id
                    || previous.thread_id.as_deref() != thread_id.as_deref()
                    || previous.parent_message_id.as_deref() != parent_message_id)
        }) {
            return Err("현재 PDF 대화 창의 초안을 먼저 Reader로 돌려 주세요.".into());
        }
        replaced_state = active
            .as_ref()
            .filter(|previous| previous.session_id != session_id)
            .map(|previous| {
                let mut returned = previous.clone();
                returned.composer_owner = "main";
                returned.public_state()
            });
        let reuse_transfer = active
            .as_ref()
            .filter(|previous| {
                previous.session_id == session_id
                    && previous.thread_id.as_deref() == thread_id.as_deref()
                    && previous.parent_message_id.as_deref() == parent_message_id
                    && previous.composer_owner == "popup"
            })
            .map(|previous| previous.transfer_id.clone());
        transfer_id = reuse_transfer.unwrap_or_else(|| Uuid::new_v4().to_string());
        let previous_transfer = active
            .as_ref()
            .filter(|previous| {
                previous.session_id == session_id
                    && previous.thread_id.as_deref() == thread_id.as_deref()
                    && previous.parent_message_id.as_deref() == parent_message_id
            })
            .and_then(|previous| previous.transfer.clone());
        let record = PdfChatWindowRecord {
            session_id,
            document_id,
            folder_path,
            pdf_path,
            thread_id,
            parent_message_id: parent_message_id.map(str::to_owned),
            parent_thread_id,
            transfer_id,
            composer_owner: "popup",
            transfer: transfer.or(previous_transfer),
        };
        public_state = record.public_state();
        current_handoff = record.handoff();
        *active = Some(record);
    }

    let origin = Url::parse("http://tauri.localhost/")
        .map_err(|_| "PageDock 로컬 주소를 확인할 수 없습니다.")?;
    let (popup, mode) = if let Some(popup) = app.get_webview_window(PDF_CHAT) {
        popup
            .show()
            .map_err(|_| "PDF 대화 창을 표시하지 못했습니다.")?;
        popup
            .unminimize()
            .map_err(|_| "PDF 대화 창을 복원하지 못했습니다.")?;
        popup
            .set_focus()
            .map_err(|_| "PDF 대화 창에 포커스를 줄 수 없습니다.")?;
        (popup, "focused")
    } else {
        let launch = WebviewUrl::External(
            Url::parse("http://tauri.localhost/index.html?route=%2Fchat-window")
                .map_err(|_| "PDF 대화 주소를 만들지 못했습니다.")?,
        );
        (
            build_window(&app, PDF_CHAT, launch, &origin, None)
                .map_err(|_| "PDF 대화 창을 열지 못했습니다.")?,
            "window",
        )
    };
    if let Some(previous) = replaced_state {
        dispatch_local_event(&window, "pagedock-pdf-chat-state-changed", &previous)?;
    }
    dispatch_local_event(&popup, "pagedock-pdf-chat-handoff", &current_handoff)?;
    dispatch_local_event(&window, "pagedock-pdf-chat-state-changed", &public_state)?;
    Ok(serde_json::json!({
        "mode": mode,
        "state": public_state,
    }))
}

#[tauri::command]
fn get_pdf_chat_state(
    window: WebviewWindow,
    state: State<'_, PdfChatWindowState>,
    session_id: String,
) -> Result<serde_json::Value, String> {
    ensure_local_window(&window, &[MAIN, PDF_CHAT])?;
    if session_id.trim().is_empty() || session_id.len() > 128 {
        return Err("PDF 대화 ID를 확인해 주세요.".into());
    }
    let active = state
        .0
        .lock()
        .map_err(|_| "PDF 대화 창 상태를 확인하지 못했습니다.")?;
    if let Some(record) = active
        .as_ref()
        .filter(|record| record.session_id == session_id)
    {
        Ok(record.public_state())
    } else {
        Ok(
            serde_json::json!({ "sessionId": session_id, "composerOwner": "main", "transferId": "" }),
        )
    }
}

#[tauri::command]
fn get_pdf_chat_bootstrap(
    window: WebviewWindow,
    state: State<'_, PdfChatWindowState>,
) -> Result<Option<serde_json::Value>, String> {
    ensure_local_window(&window, &[PDF_CHAT])?;
    let active = state
        .0
        .lock()
        .map_err(|_| "PDF 대화 창 상태를 확인하지 못했습니다.")?;
    Ok(active
        .as_ref()
        .filter(|record| record.composer_owner == "popup")
        .map(|record| {
            serde_json::json!({
                "sessionId": record.session_id,
                "documentId": record.document_id,
                "folderPath": record.folder_path,
                "pdfPath": record.pdf_path,
                "threadId": record.thread_id,
                "parentMessageId": record.parent_message_id,
                "parentThreadId": record.parent_thread_id,
                "state": record.public_state(),
            })
        }))
}

#[tauri::command]
fn take_pdf_chat_transfer(
    window: WebviewWindow,
    state: State<'_, PdfChatWindowState>,
    session_id: String,
    transfer_id: String,
) -> Result<Option<serde_json::Value>, String> {
    ensure_local_window(&window, &[MAIN, PDF_CHAT])?;
    let mut active = state
        .0
        .lock()
        .map_err(|_| "PDF 대화 창 상태를 확인하지 못했습니다.")?;
    let is_owner = active.as_ref().is_some_and(|record| {
        record.session_id == session_id
            && record.transfer_id == transfer_id
            && ((record.composer_owner == "popup" && window.label() == PDF_CHAT)
                || (record.composer_owner == "main" && window.label() == MAIN))
    });
    if !is_owner {
        return Ok(None);
    }
    Ok(active.as_mut().and_then(|record| record.transfer.take()))
}

#[tauri::command]
fn return_pdf_chat_to_reader(
    window: WebviewWindow,
    app: AppHandle,
    state: State<'_, PdfChatWindowState>,
    handoff: serde_json::Value,
    transfer: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    ensure_local_window(&window, &[PDF_CHAT])?;
    let session_id = handoff["sessionId"].as_str().unwrap_or_default();
    let transfer_id = handoff["transferId"].as_str().unwrap_or_default();
    let mut changed = None;
    {
        let mut active = state
            .0
            .lock()
            .map_err(|_| "PDF 대화 창 상태를 확인하지 못했습니다.")?;
        if let Some(record) = active.as_mut().filter(|record| {
            record.session_id == session_id
                && record.transfer_id == transfer_id
                && record.composer_owner == "popup"
        }) {
            let transfer = validate_pdf_chat_transfer(
                transfer,
                record.document_id.as_deref(),
                record.thread_id.as_deref(),
                record.parent_message_id.as_deref(),
            )?;
            if transfer.is_some() {
                record.transfer = transfer;
            }
            record.composer_owner = "main";
            changed = Some(record.public_state());
        }
    }
    let Some(changed) = changed else {
        return Ok(serde_json::json!({ "delivered": false }));
    };
    if let Some(main) = app.get_webview_window(MAIN) {
        main.show()
            .map_err(|_| "Reader 창을 표시하지 못했습니다.")?;
        main.unminimize()
            .map_err(|_| "Reader 창을 복원하지 못했습니다.")?;
        main.set_focus()
            .map_err(|_| "Reader 창에 포커스를 줄 수 없습니다.")?;
        dispatch_local_event(&main, "pagedock-pdf-chat-state-changed", &changed)?;
        dispatch_local_event(&main, "pagedock-pdf-chat-return", &changed)?;
    }
    window
        .hide()
        .map_err(|_| "PDF 대화 창을 숨기지 못했습니다.")?;
    Ok(serde_json::json!({ "delivered": true }))
}

fn isolated_smoke_instance() -> bool {
    let Some(token) = std::env::var("PAGEDOCK_ISOLATED_SMOKE_TOKEN").ok() else {
        return false;
    };
    std::env::args().any(|arg| {
        arg.strip_prefix("--pagedock-isolated-smoke-instance=")
            .is_some_and(|provided| provided == token)
    })
}

#[tauri::command]
async fn select_directory(window: WebviewWindow, app: AppHandle) -> Result<Option<String>, String> {
    ensure_main_local_window(&window)?;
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

#[tauri::command]
async fn export_backup_zip(
    window: WebviewWindow,
    app: AppHandle,
    library: State<'_, transport::Library>,
) -> Result<Option<serde_json::Value>, String> {
    ensure_main_local_window(&window)?;
    let selected = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_parent(&window)
            .add_filter("PageDock 복구 ZIP", &["zip"])
            .set_file_name("pagedock-backup.zip")
            .blocking_save_file()
    })
    .await
    .map_err(|_| "복구 ZIP 저장 창을 열지 못했습니다.".to_string())?;
    let Some(destination) = selected else {
        return Ok(None);
    };
    let destination = destination
        .into_path()
        .map_err(|_| "저장 위치를 확인할 수 없습니다.")?;
    let root = library.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::native_docs::export_full_snapshot_file(&root, &destination)
    })
    .await
    .map_err(|_| "복구 ZIP을 저장하지 못했습니다.".to_string())?
    .map(Some)
}

#[tauri::command]
async fn inspect_backup_zip(
    window: WebviewWindow,
    app: AppHandle,
    selections: State<'_, transport::BackupSelection>,
) -> Result<Option<serde_json::Value>, String> {
    ensure_main_local_window(&window)?;
    let selected = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_parent(&window)
            .add_filter("PageDock 복구 ZIP", &["zip"])
            .blocking_pick_file()
    })
    .await
    .map_err(|_| "복구 ZIP 선택 창을 열지 못했습니다.".to_string())?;
    let Some(source) = selected else {
        return Ok(None);
    };
    let source = source
        .into_path()
        .map_err(|_| "선택한 파일 위치를 확인할 수 없습니다.")?;
    let summary = tauri::async_runtime::spawn_blocking({
        let source = source.clone();
        move || crate::native_docs::inspect_backup_file(&source)
    })
    .await
    .map_err(|_| "복구 ZIP을 확인하지 못했습니다.".to_string())??;
    let version = summary["formatVersion"]
        .as_u64()
        .ok_or("복구 ZIP 버전을 확인할 수 없습니다.")?;
    let digest = summary["sha256"]
        .as_str()
        .ok_or("복구 ZIP 해시를 확인할 수 없습니다.")?
        .to_owned();
    let selection_id = selections.store(source, version, digest)?;
    let mut summary = summary;
    summary["selectionId"] = serde_json::json!(selection_id);
    Ok(Some(summary))
}

#[tauri::command]
async fn restore_legacy_backup(
    window: WebviewWindow,
    library: State<'_, transport::Library>,
    selections: State<'_, transport::BackupSelection>,
    selection_id: String,
    confirmed: bool,
) -> Result<serde_json::Value, String> {
    ensure_main_local_window(&window)?;
    if !confirmed {
        return Err("복구를 확인해 주세요.".into());
    }
    let (source, version, digest) = selections.take(&selection_id)?;
    if version > 2 {
        return Err("v3 전체 백업은 별도 Library 폴더로 복원해 주세요.".into());
    }
    let root = library.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        crate::native_docs::import_backup_file(&root, &source, true, version, &digest)
    })
    .await
    .map_err(|_| "복구 ZIP을 가져오지 못했습니다.".to_string())?
}

#[tauri::command]
async fn restore_snapshot_backup(
    window: WebviewWindow,
    library: State<'_, transport::Library>,
    selections: State<'_, transport::BackupSelection>,
    selection_id: String,
    target_path: String,
    confirmed: bool,
) -> Result<serde_json::Value, String> {
    ensure_main_local_window(&window)?;
    if !confirmed {
        return Err("복구를 확인해 주세요.".into());
    }
    let (source, version, digest) = selections.take(&selection_id)?;
    if version != 3 {
        return Err("v3 전체 백업만 별도 Library 폴더로 복원할 수 있습니다.".into());
    }
    let active_root = library.0.clone();
    let target = Path::new(&target_path).to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        crate::native_docs::restore_full_snapshot_file(
            &target,
            &source,
            &active_root,
            true,
            &digest,
        )
    })
    .await
    .map_err(|_| "전체 복구를 완료하지 못했습니다.".to_string())?
}

fn main() {
    let builder = tauri::Builder::default();
    let builder = if isolated_smoke_instance() {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window(MAIN) {
                let _ = window.set_focus();
            }
        }))
    };
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        // Let the native window handler decide how to open links from the webview.
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .invoke_handler(tauri::generate_handler![transport::native_request, select_directory, export_backup_zip, inspect_backup_zip, restore_legacy_backup, restore_snapshot_backup, open_side_chat, side_chat_source_jump, open_pdf_chat, get_pdf_chat_state, get_pdf_chat_bootstrap, take_pdf_chat_transfer, return_pdf_chat_to_reader, set_display_theme, finish_window_close])
        .setup(|app| {
            let paths = app.path();
            let config = std::env::var_os("PAGEDOCK_CONFIG_DIR")
                .map(std::path::PathBuf::from)
                .map(Ok)
                .unwrap_or_else(|| paths.app_config_dir())?;
            std::fs::create_dir_all(&config)?;
            app.manage(CloseApproval::default());
            app.manage(transport::BackupSelection::default());
            app.manage(PdfChatWindowState::default());
            let origin = Url::parse("http://tauri.localhost/")?;
            let root = if let Some(root) = std::env::var_os("PAGEDOCK_ROOT") {
                std::path::PathBuf::from(root)
            } else if std::env::args().any(|arg| {
                arg == "--native-smoke-test" || arg == "--native-ui-smoke-test"
            }) {
                std::env::temp_dir().join(format!("pagedock-smoke-{}", Uuid::new_v4()))
            } else {
                transport::library(&config, &paths.document_dir()?)
            };
            std::fs::create_dir_all(&root)?;
            std::env::set_var("PAGEDOCK_CONFIG_DIR", &config);
            std::env::set_var("PAGEDOCK_ROOT", &root);
            app.manage(transport::Library(root));
            app.add_capability(CapabilityBuilder::new("pagedock-local-directory")
                .local(true).window(MAIN).permission("allow-select-directory")
                .permission("allow-export-backup-zip").permission("allow-inspect-backup-zip")
                .permission("allow-restore-legacy-backup").permission("allow-restore-snapshot-backup"))?;
            app.add_capability(CapabilityBuilder::new("pagedock-display-controls")
                .local(true).windows([MAIN, "local-*", SIDE_CHAT, PDF_CHAT]).permission("allow-native-request")
                .permission("allow-open-side-chat").permission("allow-side-chat-source-jump")
                .permission("allow-open-pdf-chat").permission("allow-get-pdf-chat-state")
                .permission("allow-get-pdf-chat-bootstrap").permission("allow-return-pdf-chat-to-reader")
                .permission("allow-take-pdf-chat-transfer")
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
            if window.label() == PDF_CHAT && matches!(event, WindowEvent::Destroyed) {
                let changed = window.app_handle().try_state::<PdfChatWindowState>()
                    .and_then(|state| state.0.lock().ok().and_then(|mut active| {
                        let record = active.as_mut()?;
                        if record.composer_owner != "popup" { return None; }
                        record.composer_owner = "main";
                        Some(record.public_state())
                    }));
                if let (Some(changed), Some(main)) = (changed, window.app_handle().get_webview_window(MAIN)) {
                    let _ = dispatch_local_event(&main, "pagedock-pdf-chat-state-changed", &changed);
                    let _ = dispatch_local_event(&main, "pagedock-pdf-chat-return", &changed);
                }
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
