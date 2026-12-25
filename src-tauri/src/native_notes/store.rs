use chrono::{SecondsFormat, Utc};
use serde_json::{json, Value as V};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

pub(super) fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}
pub(super) fn id() -> String {
    Uuid::new_v4().to_string()
}
pub(super) fn hash_bytes(b: &[u8]) -> String {
    format!("{:x}", Sha256::digest(b))
}
pub(super) fn hash(s: &str) -> String {
    hash_bytes(s.nfc().collect::<String>().as_bytes())
}
pub(super) fn s(v: &V) -> &str {
    v.as_str().unwrap_or("")
}
pub(super) fn arr(v: &V) -> Vec<V> {
    v.as_array().cloned().unwrap_or_default()
}
pub(super) fn list<'a>(v: &'a V, k: &str) -> &'a [V] {
    v[k].as_array().map(Vec::as_slice).unwrap_or(&[])
}
pub(super) fn find(v: &V, k: &str, id: &str) -> Option<V> {
    list(v, k).iter().find(|x| s(&x["id"]) == id).cloned()
}
pub(super) fn index(v: &V, k: &str, id: &str) -> Result<usize, String> {
    list(v, k)
        .iter()
        .position(|x| s(&x["id"]) == id)
        .ok_or_else(|| "기록을 찾을 수 없습니다.".into())
}
pub(super) fn push(v: &mut V, k: &str, item: V) -> Result<(), String> {
    v[k].as_array_mut()
        .ok_or("저장 형식이 올바르지 않습니다.")?
        .push(item);
    Ok(())
}
pub(super) fn path(root: &Path, file: &str) -> PathBuf {
    root.join(".annot").join(file)
}
pub(super) fn read(p: &Path, default: V) -> Result<V, String> {
    match fs::read(p) {
        Ok(b) => serde_json::from_slice(&b)
            .map_err(|_| "저장 파일을 해석할 수 없습니다. 원본은 보존했습니다.".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(default),
        Err(e) => Err(e.to_string()),
    }
}
pub(super) fn write(p: &Path, v: &V) -> Result<(), String> {
    let dir = p.parent().ok_or("저장 경로 오류")?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let temp = dir.join(format!(".{}.tmp", id()));
    let bytes = serde_json::to_vec_pretty(v).map_err(|e| e.to_string())?;
    let result = (|| {
        let mut f = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp)
            .map_err(|e| e.to_string())?;
        f.write_all(&bytes)
            .and_then(|_| f.sync_all())
            .map_err(|e| e.to_string())?;
        fs::rename(&temp, p).map_err(|e| e.to_string())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}
pub(super) fn knowledge(root: &Path) -> Result<V, String> {
    let v = read(
        &path(root, "knowledge-store.json"),
        json!({"version":2,"notes":[],"topics":[],"reviews":[],"conflicts":[]}),
    )?;
    let ver = v["version"].as_u64().unwrap_or(1);
    if ver != 1 && ver != 2 {
        return Err("지원하지 않는 지식 저장소 버전입니다.".into());
    }
    for k in ["notes", "topics", "reviews", "conflicts"] {
        if !v[k].is_array() && !(ver == 1 && v.get(k).is_none()) {
            return Err("지식 저장 파일 형식이 올바르지 않습니다.".into());
        }
    }
    let mut v = v;
    for k in ["notes", "topics", "reviews", "conflicts"] {
        if v.get(k).is_none() {
            v[k] = json!([]);
        }
    }
    Ok(v)
}
pub(super) fn save_knowledge(root: &Path, v: &V) -> Result<(), String> {
    let p = path(root, "knowledge-store.json");
    if p.exists() {
        let b = fs::read(&p).map_err(|e| e.to_string())?;
        let prior: V = serde_json::from_slice(&b).map_err(|e| e.to_string())?;
        if prior["version"].as_u64().unwrap_or(1) == 1 {
            let backup = path(
                root,
                &format!("knowledge-store.v1-backup-{}.json", &hash_bytes(&b)[..12]),
            );
            if backup.exists() {
                if fs::read(&backup).map_err(|e| e.to_string())? != b {
                    return Err("v1 백업 내용이 다릅니다.".into());
                }
            } else {
                let mut f = fs::OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(&backup)
                    .map_err(|e| e.to_string())?;
                f.write_all(&b)
                    .and_then(|_| f.sync_all())
                    .map_err(|e| e.to_string())?;
                if fs::read(&backup).map_err(|e| e.to_string())? != b {
                    return Err("v1 백업 검증 실패".into());
                }
            }
        }
    }
    let mut v = v.clone();
    v["version"] = json!(2);
    write(&p, &v)
}
pub(super) fn studio(root: &Path) -> Result<V, String> {
    let v = read(
        &path(root, "sources-studio.json"),
        json!({"version":1,"sources":[],"drafts":[]}),
    )?;
    if v["version"] != 1 || !v["sources"].is_array() || !v["drafts"].is_array() {
        return Err("Sources/Studio 저장 형식이 올바르지 않습니다. 원본은 보존했습니다.".into());
    }
    Ok(v)
}
pub(super) fn save_studio(root: &Path, v: &V) -> Result<(), String> {
    if serde_json::to_vec_pretty(v)
        .map_err(|e| e.to_string())?
        .len()
        > 12 * 1024 * 1024
    {
        return Err("Sources/Studio 저장 한도를 넘었습니다.".into());
    }
    write(&path(root, "sources-studio.json"), v)
}
pub(super) fn overlay(note: &V, studio: &V) -> V {
    let mut n = note.clone();
    let key = format!("knowledge:{}", s(&n["id"]));
    if let Some(meta) = find(studio, "sources", &key) {
        if !s(&meta["title"]).is_empty() {
            n["title"] = meta["title"].clone();
        }
        if meta["textOverride"].is_string() {
            n["rawText"] = meta["textOverride"].clone();
        }
        if s(&meta["updatedAt"]) > s(&n["updatedAt"]) {
            n["updatedAt"] = meta["updatedAt"].clone();
        }
    }
    let version = note_version(&n);
    n["currentVersion"] = json!(version);
    if !s(&n["summary"]).is_empty() && n["summaryVersion"] != n["currentVersion"] {
        n["summary"] = json!("");
    }
    n
}
pub(super) fn note_version(n: &V) -> String {
    let a = json!([
        n.get("id"),
        n.get("title"),
        n.get("rawText"),
        n.get("attachments"),
        n.get("sourceAnchors"),
        n.get("studioDraft")
    ]);
    hash(&serde_json::to_string(&a).unwrap_or_default())
}
pub(super) fn capture(k: &mut V, input: &V) -> Result<(Option<V>, Option<V>), String> {
    let folder = super::folders::checked_id(k, input, "folderId")?;
    let text = s(&input["text"]);
    let text = if input["requestId"].is_string() {
        text
    } else {
        text.trim()
    };
    if text.trim().is_empty() || text.chars().count() > 200000 {
        return Err("메모 본문이 비어 있거나 저장 한도를 넘었습니다.".into());
    }
    let h = hash(text.trim());
    let req = s(&input["requestId"]);
    if let Some(old) = list(k, "notes").iter().find(|n| {
        (!req.is_empty() && s(&n["requestId"]) == req)
            || (s(&n["contentHash"]) == h && list(n, "attachments").is_empty())
    }) {
        let mut d = json!({"sourceName":if s(&input["sourceName"]).is_empty() {"직접 입력"} else {s(&input["sourceName"])},"existingNoteId":old["id"]});
        if !old["trashedAt"].is_null() {
            d["trashed"] = json!(true);
        }
        return Ok((None, Some(d)));
    }
    let t = now();
    let mut n = json!({"id":id(),"rawText":text,"sourceName":if s(&input["sourceName"]).trim().is_empty() {"직접 입력"} else {s(&input["sourceName"]).trim()},"contentHash":h,"title":if s(&input["title"]).trim().is_empty() {text.lines().next().unwrap_or("").chars().take(80).collect::<String>()} else {s(&input["title"]).trim().to_string()},"summary":"","status":"inbox","createdAt":t,"updatedAt":t});
    if let Some(folder) = folder {
        n["folderId"] = json!(folder);
    }
    for key in [
        "requestId",
        "initialTags",
        "studioDraft",
        "provenance",
        "sourceAnchors",
    ] {
        if let Some(v) = input.get(key) {
            if !v.is_null() {
                n[key] = v.clone();
            }
        }
    }
    push(k, "notes", n.clone())?;
    Ok((Some(n), None))
}
pub(super) fn revision(t: &V, extra: V) -> V {
    let mut r = json!({"revision":t["revision"],"title":t["title"],"summary":t["summary"],"bodyMarkdown":t["bodyMarkdown"],"sourceNoteIds":t["sourceNoteIds"],"createdAt":t["updatedAt"]});
    if !t["provenance"].is_null() {
        r["provenance"] = t["provenance"].clone();
    }
    if let Some(o) = extra.as_object() {
        for (k, v) in o {
            r[k] = v.clone();
        }
    }
    r
}
pub(super) fn slug(t: &str, fallback: &str) -> String {
    let mut out = String::new();
    let mut sep = false;
    for c in t.nfkc().flat_map(char::to_lowercase) {
        if c.is_alphanumeric() {
            if sep && !out.is_empty() {
                out.push('-');
            }
            out.push(c);
            sep = false;
        } else {
            sep = true;
        }
        if out.chars().count() >= 80 {
            break;
        }
    }
    if out.is_empty() {
        fallback.into()
    } else {
        out
    }
}
