use crate::{Reply, Request};
use serde_json::{json, Value};
use std::{
    fs, os::windows::process::CommandExt, path::PathBuf, process::Command, sync::Mutex,
    time::Duration,
};

pub fn handle(req: &Request) -> Result<Reply, String> {
    match req.path.as_str() {
        "/api/health" => Ok(Reply::json(
            json!({"ok":true,"name":"PageDock","version":env!("CARGO_PKG_VERSION"),"desktop":true}),
        )),
        "/api/display-preferences" => display(req),
        "/api/runtime/desktop-update" => Ok(update().unwrap_or_else(|| {
            Reply::error(
                502,
                "최신 버전을 확인할 수 없습니다. GitHub에서 확인해 주세요.",
            )
        })),
        "/api/runtime/codex" => codex(req),
        "/api/runtime/pdf-engine" => Ok(Reply::json(
            json!({"ready":true,"pythonInstalled":false,"platform":"win32","canAutoInstall":false,"engine":"WebView2 PDF.js"}),
        )),
        _ => Ok(Reply::error(404, "지원하지 않는 작업입니다.")),
    }
}
fn display(req: &Request) -> Result<Reply, String> {
    static LOCK: Mutex<()> = Mutex::new(());
    let _guard = LOCK
        .lock()
        .map_err(|_| "화면 설정을 확인하지 못했습니다.")?;
    let path = PathBuf::from(std::env::var_os("PAGEDOCK_CONFIG_DIR").ok_or("설정 경로 오류")?)
        .join("display-preferences.json");
    let mut data = json!({"version":1,"theme":"system","noteFontSize":16,"noteLineHeight":1.75,"pdfPaperBrightness":100,"updatedAt":0});
    let old = fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .unwrap_or(Value::Null);
    let patch = if req.method == "PATCH" {
        req.json()?
    } else {
        Value::Null
    };
    for (key, values) in [
        ("theme", json!(["system", "light", "dark"])),
        ("noteFontSize", json!([14, 15, 16, 17, 18, 19, 20])),
        ("noteLineHeight", json!([1.5, 1.75, 2])),
        ("pdfPaperBrightness", json!([70, 85, 100])),
    ] {
        let allowed = values.as_array().unwrap();
        if allowed.contains(&old[key]) {
            data[key] = old[key].clone();
        }
        if let Some(value) = patch.get(key) {
            if !allowed.contains(value) {
                return Ok(Reply::error(400, "화면 설정 값이 올바르지 않습니다."));
            }
            data[key] = value.clone();
        }
    }
    let previous = old["updatedAt"].as_i64().unwrap_or_default();
    data["updatedAt"] = json!(previous);
    if req.method == "PATCH" {
        data["updatedAt"] = json!(chrono::Utc::now()
            .timestamp_millis()
            .max(previous.saturating_add(1)));
        let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        fs::write(&tmp, data.to_string())
            .and_then(|_| fs::rename(tmp, path))
            .map_err(|_| "화면 설정을 저장하지 못했습니다.")?;
    }
    Ok(Reply::json(data))
}
fn update() -> Option<Reply> {
    let release: Value = reqwest::blocking::Client::builder()
        .user_agent("PageDock")
        .timeout(Duration::from_secs(5))
        .build()
        .ok()?
        .get("https://api.github.com/repos/jjun369/PageDock-Releases/releases/latest")
        .send()
        .ok()?
        .error_for_status()
        .ok()?
        .json()
        .ok()?;
    let tag = release["tag_name"].as_str()?;
    let version = tag.strip_prefix('v')?;
    let parse = |v: &str| {
        v.split('.')
            .map(|s| s.parse::<u32>())
            .collect::<Result<Vec<_>, _>>()
            .ok()
    };
    let available = parse(version)?;
    if available.len() != 3
        || !release["assets"]
            .as_array()?
            .iter()
            .any(|a| a["name"] == format!("PageDock-Setup-{version}.exe"))
    {
        return None;
    }
    let info = if available > parse(env!("CARGO_PKG_VERSION"))? {
        json!({"version":version,"url":format!("https://github.com/jjun369/PageDock-Releases/releases/tag/{tag}")})
    } else {
        Value::Null
    };
    Some(Reply::json(json!({"update":info})))
}
fn codex(req: &Request) -> Result<Reply, String> {
    let home = dirs::home_dir().ok_or("홈 경로 오류")?;
    let exe = [
        home.join(".local/bin/codex.exe"),
        home.join(".codex/bin/codex.exe"),
    ]
    .into_iter()
    .chain(
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
            .filter(|p| p.is_absolute())
            .map(|p| p.join("codex.exe")),
    )
    .find(|p| p.is_file());
    let run = |args: &[&str]| {
        Command::new(exe.as_ref()?)
            .creation_flags(0x08000000)
            .args(args)
            .output()
            .ok()
            .filter(|out| out.status.success())
    };
    if req.method == "POST" {
        if req.json()?["action"] != "login" {
            return Ok(Reply::error(
                400,
                "공식 Codex 설치 페이지에서 설치하거나 업데이트해 주세요.",
            ));
        }
        if run(&["login"]).is_none() {
            return Ok(Reply::error(500, "Codex 로그인을 완료하지 못했습니다."));
        }
    }
    let version =
        run(&["--version"]).map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string());
    let cli = run(&["login", "status"]).is_some();
    let account = fs::read(
        std::env::var_os("CODEX_HOME")
            .map(PathBuf::from)
            .unwrap_or(home.join(".codex"))
            .join("auth.json"),
    )
    .ok()
    .and_then(|data| serde_json::from_slice::<Value>(&data).ok())
    .is_some_and(|auth| {
        auth["tokens"]["access_token"]
            .as_str()
            .is_some_and(|s| !s.is_empty())
    });
    Ok(Reply::json(
        json!({"installed":exe.is_some()||account,"authenticated":cli||account,"transport":if cli{"cli"}else{"account-api"},"version":version,"platform":"win32","canAutoInstall":false,"setupUrl":"https://chatgpt.com/codex"}),
    ))
}
