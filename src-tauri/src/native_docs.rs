use crate::{Reply, Request};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;

mod chat;
mod research;
mod services;
mod sessions;
mod workspace;

static WRITE_LOCK: &std::sync::Mutex<()> = &crate::LIBRARY_LOCK;
type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn id() -> String {
    Uuid::new_v4().to_string()
}
fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
fn hash(b: &[u8]) -> String {
    format!("{:x}", Sha256::digest(b))
}
fn strv(v: &Value) -> &str {
    v.as_str().unwrap_or("")
}
fn rel(s: &str) -> Result<String> {
    let s = s.replace('\\', "/");
    if s.starts_with('/')
        || s.contains(':')
        || s.split('/').any(|p| p == ".." || p == ".")
        || s.contains('\0')
    {
        return Err("잘못된 라이브러리 경로입니다.".into());
    }
    Ok(s.split('/')
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join("/"))
}
fn safe(root: &Path, s: &str) -> Result<PathBuf> {
    let r = rel(s)?;
    let target = root.join(&r);
    // Reject links along the path, including junctions that resolve outside the library.
    let base = root.canonicalize().map_err(err)?;
    let mut current = root.to_path_buf();
    for part in r.split('/').filter(|p| !p.is_empty()) {
        current.push(part);
        if current.exists() {
            let resolved = current.canonicalize().map_err(err)?;
            if !resolved.starts_with(&base) {
                return Err("라이브러리 밖의 경로입니다.".into());
            }
        }
    }
    Ok(target)
}
fn read_json(p: &Path, fallback: Value) -> Result<Value> {
    match fs::read(p) {
        Ok(b) => serde_json::from_slice(&b).map_err(err),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(fallback),
        Err(e) => Err(err(e)),
    }
}
fn write_json(p: &Path, v: &Value) -> Result<()> {
    let parent = p.parent().ok_or("Invalid path")?;
    fs::create_dir_all(parent).map_err(err)?;
    let tmp = parent.join(format!(".{}.tmp", id()));
    let b = serde_json::to_vec_pretty(v).map_err(err)?;
    fs::write(&tmp, b).map_err(err)?;
    if let Err(e) = fs::rename(&tmp, p) {
        let _ = fs::remove_file(&tmp);
        return Err(err(e));
    }
    Ok(())
}
fn body(r: &Request) -> Result<Value> {
    if r.body.is_empty() {
        Ok(json!({}))
    } else {
        r.json()
    }
}
fn unsupported() -> Reply {
    Reply::error(501, "이 기능은 현재 네이티브 환경에서 사용할 수 없습니다.")
}
pub fn export_full_snapshot_file(root: &Path, destination: &Path) -> Result<Value> {
    let _guard = WRITE_LOCK.lock().map_err(err)?;
    services::export_backup_file(root, destination, true)
}
pub fn inspect_backup_file(source: &Path) -> Result<Value> {
    services::inspect_backup_file(source)
}
pub fn import_backup_file(
    root: &Path,
    source: &Path,
    confirmed: bool,
    version: u64,
    digest: &str,
) -> Result<Value> {
    if !matches!(version, 1 | 2) {
        return Err("기존 백업 버전을 확인해 주세요.".into());
    }
    let _guard = WRITE_LOCK.lock().map_err(err)?;
    services::import_backup_file(root, source, confirmed, version, digest)
}
fn normalized_path_key(path: &Path) -> String {
    path.to_string_lossy()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_lowercase()
}
fn paths_overlap(left: &Path, right: &Path) -> bool {
    let left = normalized_path_key(left);
    let right = normalized_path_key(right);
    left == right
        || left.starts_with(&format!("{right}/"))
        || right.starts_with(&format!("{left}/"))
}
pub fn restore_full_snapshot_file(
    target: &Path,
    source: &Path,
    active_root: &Path,
    confirmed: bool,
    digest: &str,
) -> Result<Value> {
    if !confirmed {
        return Err("전체 복구를 확인해 주세요.".into());
    }
    let _guard = WRITE_LOCK.lock().map_err(err)?;
    let metadata = fs::symlink_metadata(target).map_err(err)?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err("복원 폴더는 일반적인 로컬 폴더여야 합니다.".into());
    }
    let target = target.canonicalize().map_err(err)?;
    let active = active_root.canonicalize().map_err(err)?;
    if paths_overlap(&target, &active) {
        return Err("현재 Library와 겹치지 않는 별도 빈 폴더를 선택해 주세요.".into());
    }
    if fs::read_dir(&target).map_err(err)?.next().is_some() {
        return Err("v3 전체 복원 대상 폴더는 비어 있어야 합니다.".into());
    }
    services::import_backup_file(&target, source, true, 3, digest)
}
pub fn handle(req: &Request) -> Result<Reply> {
    if req.path == "/api/chat" {
        return chat::handle(req);
    }
    let _guard = WRITE_LOCK.lock().map_err(err)?;
    match req.path.as_str() {
        "/api/library/info"
        | "/api/library/backup"
        | "/api/library/import"
        | "/api/office"
        | "/api/papers/search"
        | "/api/papers/translations"
        | "/api/papers/analyze" => services::handle(req),
        p if p.starts_with("/api/workspace/")
            || p == "/api/library/trash"
            || p == "/api/library/preferences"
            || p == "/api/papers"
            || p == "/api/papers/metadata" =>
        {
            workspace::handle(req)
        }
        p if p.starts_with("/api/research/") => research::handle(req),
        p if p.starts_with("/api/sessions") || p.starts_with("/api/side-chat/") => {
            sessions::handle(req)
        }
        _ => services::handle(req),
    }
}
