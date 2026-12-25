use super::{config, folders, store::*};
use crate::{Reply, Request};
use serde_json::{json, Value as V};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use unicode_normalization::UnicodeNormalization;

fn asset_path(root: &Path, h: &str, mime: &str) -> Result<PathBuf, String> {
    if h.len() != 64
        || !h
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return Err("이미지 식별자가 올바르지 않습니다.".into());
    }
    let ext = match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        _ => return Err("PNG 또는 JPEG가 필요합니다.".into()),
    };
    Ok(path(
        root,
        &format!("knowledge-assets/{}/{}.{}", &h[..2], h, ext),
    ))
}
fn valid_image(b: &[u8]) -> Option<&'static str> {
    if b.len() < 12 || b.len() > 10 * 1024 * 1024 {
        return None;
    }
    if b.starts_with(&[137, 80, 78, 71, 13, 10, 26, 10]) {
        let mut at = 8;
        let mut first = true;
        let mut data = false;
        while at + 12 <= b.len() {
            let len = u32::from_be_bytes(b[at..at + 4].try_into().ok()?) as usize;
            if len > b.len().saturating_sub(at + 12) {
                return None;
            }
            let typ = &b[at + 4..at + 8];
            if first && (typ != b"IHDR" || len != 13) {
                return None;
            }
            first = false;
            let mut crc = 0xffff_ffffu32;
            for byte in &b[at + 4..at + 8 + len] {
                crc ^= *byte as u32;
                for _ in 0..8 {
                    crc = (crc >> 1) ^ if crc & 1 != 0 { 0xedb8_8320 } else { 0 };
                }
            }
            if !crc != u32::from_be_bytes(b[at + 8 + len..at + 12 + len].try_into().ok()?) {
                return None;
            }
            if typ == b"IDAT" {
                data = true;
            }
            at += len + 12;
            if typ == b"IEND" {
                return if len == 0 && data && at == b.len() {
                    Some("image/png")
                } else {
                    None
                };
            }
        }
        return None;
    }
    if b.starts_with(&[0xff, 0xd8]) && b.ends_with(&[0xff, 0xd9]) {
        let mut i = 2;
        let mut frame = false;
        while i + 3 < b.len() {
            if b[i] != 0xff {
                return None;
            }
            while i < b.len() && b[i] == 0xff {
                i += 1;
            }
            if i + 2 >= b.len() {
                return None;
            }
            let m = b[i];
            i += 1;
            if m == 0xda {
                return if frame { Some("image/jpeg") } else { None };
            }
            let n = u16::from_be_bytes([b[i], b[i + 1]]) as usize;
            if n < 2 || i + n > b.len() {
                return None;
            }
            if matches!(
                m,
                0xc0 | 0xc1
                    | 0xc2
                    | 0xc3
                    | 0xc5
                    | 0xc6
                    | 0xc7
                    | 0xc9
                    | 0xca
                    | 0xcb
                    | 0xcd
                    | 0xce
                    | 0xcf
            ) {
                frame = true
            }
            i += n;
        }
    }
    None
}
pub(super) fn image(q: &Request) -> Result<Reply, String> {
    if q.path == "/api/knowledge/image-asset" && q.method == "GET" {
        let nid = q.query.get("noteId").map(String::as_str).unwrap_or("");
        let h = q
            .query
            .get("assetId")
            .map(String::as_str)
            .unwrap_or("")
            .to_lowercase();
        let k = knowledge(&q.root)?;
        let n = find(&k, "notes", nid)
            .filter(|n| n["trashedAt"].is_null())
            .ok_or("이미지 메모를 찾을 수 없습니다.")?;
        let a = list(&n, "attachments")
            .iter()
            .find(|a| s(&a["id"]) == h)
            .ok_or("이미지를 찾을 수 없습니다.")?;
        if a["sha256"] != h {
            return Err("이미지 식별자 오류".into());
        }
        let mime = s(&a["mime"]);
        let p = asset_path(&q.root, &h, mime)?;
        let bytes = fs::read(p).map_err(|e| e.to_string())?;
        if hash_bytes(&bytes) != h
            || a["byteLength"].as_u64() != Some(bytes.len() as u64)
            || valid_image(&bytes) != Some(mime)
        {
            return Err("이미지 파일 검증에 실패했습니다.".into());
        }
        return Ok(Reply::bytes(bytes, mime));
    }
    if q.path != "/api/knowledge/image-note" || q.method != "POST" {
        return Err("지원하지 않는 작업입니다.".into());
    }
    let upload = q
        .files
        .iter()
        .find(|f| f.field == "image")
        .ok_or("이미지를 선택해 주세요.")?;
    let mime = valid_image(&upload.data).ok_or("유효한 10MB 이하 PNG 또는 JPEG가 필요합니다.")?;
    let b = q.json()?;
    let mut k = knowledge(&q.root)?;
    let folder = folders::checked_id(&k, &b, "folderId")?;
    let text = s(&b["text"]).trim();
    if text.is_empty() || text.chars().count() > 100000 {
        return Err("이미지 설명을 입력해 주세요.".into());
    }
    let h = hash_bytes(&upload.data);
    let p = asset_path(&q.root, &h, mime)?;
    fs::create_dir_all(p.parent().ok_or("경로 오류")?).map_err(|e| e.to_string())?;
    match fs::OpenOptions::new().write(true).create_new(true).open(&p) {
        Ok(mut f) => {
            f.write_all(&upload.data)
                .and_then(|_| f.sync_all())
                .map_err(|e| e.to_string())?;
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
        Err(e) => return Err(e.to_string()),
    }
    if hash_bytes(&fs::read(&p).map_err(|e| e.to_string())?) != h {
        return Err("이미지 저장 검증 실패".into());
    }
    let attachment = json!({"id":h,"sha256":h,"mime":mime,"byteLength":upload.data.len()});
    let ch = hash_bytes(
        format!(
            "pagedock-knowledge-image-note\0{}\0{}",
            unicode_normalization::UnicodeNormalization::nfc(text).collect::<String>(),
            h
        )
        .as_bytes(),
    );
    let duplicate = list(&k, "notes")
        .iter()
        .find(|n| n["contentHash"] == ch)
        .cloned();
    if let Some(n) = duplicate {
        let mut d =
            json!({"sourceName":format!("이미지 메모 · {}",upload.name),"existingNoteId":n["id"]});
        if !n["trashedAt"].is_null() {
            d["trashed"] = json!(true);
        }
        return Ok(Reply::json(json!({"captured":[],"duplicates":[d]})));
    }
    let t = now();
    let mut n = json!({"id":id(),"rawText":text,"sourceName":format!("이미지 메모 · {}",upload.name),
      "contentHash":ch,"title":text.lines().next().unwrap_or("").chars().take(80).collect::<String>(),"summary":"","status":"inbox",
      "attachments":[attachment],"createdAt":t,"updatedAt":t});
    if let Some(folder) = folder {
        n["folderId"] = json!(folder);
    }
    if let Some(p) = b.get("provenance") {
        let p = if p.is_string() {
            serde_json::from_str::<V>(s(p)).unwrap_or(V::Null)
        } else {
            p.clone()
        };
        if p.is_object() {
            n["provenance"] = p;
        }
    }
    push(&mut k, "notes", n.clone())?;
    save_knowledge(&q.root, &k)?;
    Ok(Reply::json(json!({"captured":[n],"duplicates":[]})))
}
fn export_text(t: &V) -> String {
    format!(
        "---\ntopic_id: {}\nrevision: {}\nupdated_at: {}\n---\n\n# {}\n\n{}\n\n{}\n",
        t["id"],
        t["revision"],
        t["updatedAt"],
        s(&t["title"]),
        if s(&t["summary"]).is_empty() {
            String::new()
        } else {
            format!("> {}", s(&t["summary"]))
        },
        s(&t["bodyMarkdown"])
    )
}
fn safe_name(t: &str) -> String {
    let name: String = t
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '-'
            } else {
                c
            }
        })
        .take(120)
        .collect();
    let n = name.trim().trim_end_matches([' ', '.']);
    if n.is_empty() {
        "topic".into()
    } else {
        n.into()
    }
}
fn create_file(p: &Path, text: &str) -> Result<(), String> {
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(p)
        .map_err(|e| e.to_string())?;
    f.write_all(text.as_bytes())
        .and_then(|_| f.sync_all())
        .map_err(|e| e.to_string())
}
pub(super) fn export(q: &Request) -> Result<Reply, String> {
    let b = q.json()?;
    match s(&b["mode"]) {
        "merged-preview" => {
            let k = knowledge(&q.root)?;
            let st = studio(&q.root)?;
            let merged = merged_markdown(&k, &st, &b)?;
            return Ok(Reply::json(json!({
                "markdown": merged.markdown,
                "previewHash": hash(&merged.markdown),
                "noteCount": merged.note_count,
                "sensitiveExcludedCount": merged.sensitive_excluded_count,
                "filterExcludedCount": merged.filter_excluded_count
            })));
        }
        "merged" => {
            let expected = s(&b["expectedPreviewHash"]);
            if expected.len() != 64 {
                return Err("미리 보기를 다시 만든 뒤 저장해 주세요.".into());
            }
            let k = knowledge(&q.root)?;
            let st = studio(&q.root)?;
            let merged = merged_markdown(&k, &st, &b)?;
            if merged.note_count == 0 {
                return Err("선택한 조건에 맞는 메모가 없습니다.".into());
            }
            if hash(&merged.markdown) != expected {
                return Err(
                    "저장 전에 메모가 바뀌었습니다. 미리 보기를 다시 생성해 주세요.".into(),
                );
            }
            let dest = PathBuf::from(s(&b["destination"]));
            if !dest.is_absolute() || !dest.is_dir() {
                return Err("내보내기 목적지 폴더를 선택하세요.".into());
            }
            let settings = read(&config().join("knowledge-import.json"), json!({}))?;
            if let Ok(d) = fs::canonicalize(&dest) {
                if let Ok(input) = fs::canonicalize(s(&settings["directory"])) {
                    if d.starts_with(input) {
                        return Err("연결된 메모 폴더 밖을 선택하세요.".into());
                    }
                }
            }
            let file_name = format!(
                "PageDock-Knowledge-merged-{}.md",
                chrono::Local::now().format("%Y%m%d-%H%M%S")
            );
            create_file(&dest.join(&file_name), &merged.markdown)?;
            return Ok(Reply::json(json!({
                "fileName": file_name,
                "noteCount": merged.note_count,
                "sensitiveExcludedCount": merged.sensitive_excluded_count,
                "filterExcludedCount": merged.filter_excluded_count
            })));
        }
        _ => {}
    }
    let dest = PathBuf::from(s(&b["destination"]));
    if !dest.is_absolute() || !dest.is_dir() {
        return Err("내보내기 목적지 폴더를 선택하세요.".into());
    }
    let settings = read(&config().join("knowledge-import.json"), json!({}))?;
    if let Ok(d) = fs::canonicalize(&dest) {
        if let Ok(input) = fs::canonicalize(s(&settings["directory"])) {
            if d.starts_with(input) {
                return Err("연결된 메모 폴더 밖을 선택하세요.".into());
            }
        }
    }
    if b["mode"] == "mirror" {
        return Err(
            "기존 미러의 안전한 갱신을 지원하지 않습니다. 스냅샷 내보내기를 사용해 주세요.".into(),
        );
    }
    let k = knowledge(&q.root)?;
    let out = dest.join(format!(
        "PageDock-Knowledge-{}",
        chrono::Local::now().format("%Y%m%d-%H%M%S")
    ));
    fs::create_dir(&out).map_err(|e| e.to_string())?;
    create_file(
        &out.join(".pagedock-knowledge-export"),
        "PageDock knowledge export. Do not auto-import this folder.\n",
    )?;
    let mut used = std::collections::HashSet::new();
    let mut files = vec!["INDEX.md".to_string()];
    let mut index_text = "# PageDock 지식 내보내기\n\n".to_string();
    for t in list(&k, "topics") {
        let base = safe_name(if s(&t["slug"]).is_empty() {
            s(&t["title"])
        } else {
            s(&t["slug"])
        });
        let mut name = format!("{}.md", base);
        let mut n = 2;
        while !used.insert(name.to_lowercase()) {
            name = format!("{} ({}).md", base, n);
            n += 1;
        }
        create_file(&out.join(&name), &export_text(t))?;
        index_text.push_str(&format!("- [{}]({})\n", s(&t["title"]), name));
        files.push(name);
    }
    create_file(&out.join("INDEX.md"), &index_text)?;
    Ok(Reply::json(
        json!({"directory":out,"topicCount":list(&k,"topics").len(),"files":files}),
    ))
}

struct MergedMarkdown {
    markdown: String,
    note_count: usize,
    sensitive_excluded_count: usize,
    filter_excluded_count: usize,
}

fn string_filter(b: &V, key: &str, limit: usize, max_len: usize) -> Result<Vec<String>, String> {
    let values = b[key]
        .as_array()
        .ok_or_else(|| format!("{} 선택 형식이 올바르지 않습니다.", key))?;
    if values.len() > limit {
        return Err("선택 항목이 너무 많습니다.".into());
    }
    let mut out = Vec::new();
    for value in values {
        let item = value
            .as_str()
            .ok_or_else(|| format!("{} 선택 형식이 올바르지 않습니다.", key))?
            .trim();
        if item.is_empty() || item.chars().count() > max_len {
            return Err("선택 항목이 올바르지 않습니다.".into());
        }
        if !out.iter().any(|seen: &String| seen.as_str() == item) {
            out.push(item.to_string());
        }
    }
    Ok(out)
}

fn normalized_tag(tag: &str) -> String {
    tag.nfkc().collect::<String>().trim().to_lowercase()
}

fn note_tags(note: &V, studio: &V) -> Vec<String> {
    let source_key = format!("knowledge:{}", s(&note["id"]));
    let source = find(studio, "sources", &source_key).unwrap_or(V::Null);
    let mut out = Vec::new();
    let mut values = arr(&note["initialTags"]);
    values.extend_from_slice(list(&source, "tags"));
    for value in &values {
        if let Some(tag) = value.as_str() {
            let tag = tag.trim();
            if !tag.is_empty() && !out.iter().any(|seen: &String| seen.as_str() == tag) {
                out.push(tag.to_string());
            }
        }
    }
    out
}

fn has_sensitive_tag(tags: &[String]) -> bool {
    const SENSITIVE_MARKERS: [&str; 11] = [
        "sensitive",
        "confidential",
        "secret",
        "restricted",
        "private",
        "internal",
        "민감",
        "기밀",
        "대외비",
        "비밀",
        "내부전용",
    ];
    tags.iter().any(|tag| {
        let value = normalized_tag(tag);
        SENSITIVE_MARKERS
            .iter()
            .any(|marker| value.contains(marker))
            || value.contains("보안")
    })
}

fn provenance_label(note: &V) -> &'static str {
    match s(&note["provenance"]["kind"]) {
        "general_note" => "일반 메모",
        "literature_claim" => "자료에서 읽은 내용",
        "work_observation" => "직접 관찰·실험",
        "personal_hypothesis" => "생각·아이디어",
        "learned_from_others" => "전해 들은 내용",
        "practical_knowhow" => "경험·노하우",
        "ai_inference" => "AI 답변",
        _ => "출처 유형 미지정",
    }
}

fn export_date(value: &V) -> Option<&str> {
    let value = value.as_str()?;
    let date = value.get(..10)?;
    if date.len() == 10
        && date.as_bytes()[4] == b'-'
        && date.as_bytes()[7] == b'-'
        && date[..4].bytes().all(|b| b.is_ascii_digit())
        && date[5..7].bytes().all(|b| b.is_ascii_digit())
        && date[8..10].bytes().all(|b| b.is_ascii_digit())
    {
        Some(date)
    } else {
        None
    }
}

fn export_title(note: &V) -> String {
    let raw = s(&note["title"]).lines().next().unwrap_or("").trim();
    let path_like = raw.starts_with('/')
        || raw.starts_with("\\\\")
        || raw.contains('/')
        || raw.contains('\\')
        || raw
            .as_bytes()
            .get(1)
            .map(|c| *c == b':' && raw.as_bytes()[0].is_ascii_alphabetic())
            .unwrap_or(false);
    if raw.is_empty() || path_like {
        return "메모".into();
    }
    raw.chars()
        .filter(|c| !c.is_control())
        .take(180)
        .collect::<String>()
}

fn merged_markdown(k: &V, studio: &V, request: &V) -> Result<MergedMarkdown, String> {
    let note_ids = string_filter(request, "noteIds", 500, 100)?;
    if note_ids.is_empty() {
        return Err("병합할 메모를 하나 이상 선택하세요.".into());
    }
    let tag_filters = string_filter(request, "tagFilters", 40, 80)?
        .iter()
        .map(|tag| normalized_tag(tag))
        .collect::<Vec<_>>();
    let topic_ids = string_filter(request, "topicIds", 100, 100)?;
    let topics = list(k, "topics");
    let mut topic_note_ids = std::collections::HashSet::new();
    for topic_id in &topic_ids {
        let topic = topics
            .iter()
            .find(|topic| s(&topic["id"]) == topic_id.as_str())
            .ok_or("선택한 주제 목록이 바뀌었습니다. 목록을 새로고침해 주세요.")?;
        for source_id in list(topic, "sourceNoteIds") {
            if let Some(source_id) = source_id.as_str() {
                topic_note_ids.insert(source_id.to_string());
            }
        }
    }

    let mut markdown = String::from("# PageDock 선택 메모\n\n");
    let mut note_count = 0;
    let mut sensitive_excluded_count = 0;
    let mut filter_excluded_count = 0;
    for note_id in &note_ids {
        let note = list(k, "notes")
            .iter()
            .find(|note| s(&note["id"]) == note_id && note["trashedAt"].is_null())
            .ok_or("선택한 메모가 사라졌거나 휴지통에 있습니다. 목록을 새로고침해 주세요.")?;
        let tags = note_tags(note, studio);
        if has_sensitive_tag(&tags) {
            sensitive_excluded_count += 1;
            continue;
        }
        if (!tag_filters.is_empty()
            && !tags.iter().any(|tag| {
                tag_filters
                    .iter()
                    .any(|filter| normalized_tag(tag) == *filter)
            }))
            || (!topic_ids.is_empty() && !topic_note_ids.contains(note_id))
        {
            filter_excluded_count += 1;
            continue;
        }

        let current = overlay(note, studio);
        if s(&current["rawText"]).trim().is_empty() {
            filter_excluded_count += 1;
            continue;
        }
        if note_count == 0 {
            markdown.push_str("선택한 원본 메모를 한 파일로 병합했습니다. 출처 유형은 기록 당시의 표시이며 사실 검증을 뜻하지 않습니다.\n\n");
        }
        markdown.push_str("---\n\n## ");
        markdown.push_str(&export_title(&current));
        markdown.push_str("\n\n");
        if let Some(date) = export_date(&note["createdAt"]) {
            markdown.push_str(&format!("- 작성일: {}\n", date));
        }
        if let Some(date) = export_date(&current["updatedAt"]) {
            markdown.push_str(&format!("- 최근 수정일: {}\n", date));
        }
        markdown.push_str(&format!("- 출처 유형: {}\n", provenance_label(&current)));
        if let Some(date) = export_date(&current["provenance"]["originDate"]) {
            markdown.push_str(&format!("- 원본 기준일: {}\n", date));
        }
        markdown.push_str("\n");
        markdown.push_str(s(&current["rawText"]).trim());
        markdown.push_str("\n\n");
        note_count += 1;
    }
    Ok(MergedMarkdown {
        markdown,
        note_count,
        sensitive_excluded_count,
        filter_excluded_count,
    })
}

#[cfg(test)]
mod merged_export_tests {
    use super::*;

    #[test]
    fn merged_preview_uses_latest_note_text_and_omits_storage_metadata() {
        let k = json!({
            "topics": [{"id": "private-topic-id", "sourceNoteIds": ["private-note-id"]}],
            "notes": [{
                "id": "private-note-id",
                "title": "Captured title",
                "rawText": "captured text",
                "sourceName": "C:\\private\\notes\\capture.md",
                "initialTags": ["public"],
                "createdAt": "2026-12-01T08:00:00Z",
                "updatedAt": "2026-12-01T08:00:00Z",
                "provenance": {"kind": "literature_claim", "originDate": "2025-11-30"},
                "trashedAt": null
            }]
        });
        let st = json!({"sources": [{
            "id": "knowledge:private-note-id",
            "title": "Edited title",
            "textOverride": "latest edited text",
            "tags": ["public"],
            "updatedAt": "2026-12-03T09:00:00Z"
        }]});
        let request = json!({"noteIds": ["private-note-id"], "tagFilters": ["PUBLIC"], "topicIds": ["private-topic-id"]});

        let result = merged_markdown(&k, &st, &request).expect("export preview");

        assert_eq!(result.note_count, 1);
        assert!(result.markdown.contains("latest edited text"));
        assert!(!result.markdown.contains("captured text"));
        assert!(result.markdown.contains("Edited title"));
        assert!(result.markdown.contains("자료에서 읽은 내용"));
        assert!(!result.markdown.contains("private-note-id"));
        assert!(!result.markdown.contains("private-topic-id"));
        assert!(!result.markdown.contains("C:\\private"));
        assert!(!result.markdown.contains("capture.md"));
    }

    #[test]
    fn merged_preview_excludes_sensitive_tagged_notes_even_when_selected() {
        let k = json!({
            "topics": [],
            "notes": [{
                "id": "sensitive-note-id",
                "title": "Confidential draft",
                "rawText": "do not export this body",
                "initialTags": ["CONFIDENTIAL"],
                "createdAt": "2026-12-01T08:00:00Z",
                "updatedAt": "2026-12-01T08:00:00Z",
                "trashedAt": null
            }]
        });
        let request = json!({"noteIds": ["sensitive-note-id"], "tagFilters": [], "topicIds": []});

        let result =
            merged_markdown(&k, &json!({"sources": []}), &request).expect("export preview");

        assert_eq!(result.note_count, 0);
        assert_eq!(result.sensitive_excluded_count, 1);
        assert!(!result.markdown.contains("do not export this body"));
    }
}
fn settings() -> Result<V, String> {
    read(
        &config().join("knowledge-import.json"),
        json!({"version":1,"directory":null,"files":{}}),
    )
}
fn summary(v: &V) -> V {
    let mut o = json!({"version":1,"directory":v["directory"]});
    if let Some(t) = v.get("lastScanAt") {
        o["lastScanAt"] = t.clone();
    }
    o
}
fn walk(root: &Path, dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 12 || out.len() >= 2000 || dir.join(".pagedock-knowledge-export").exists() {
        return;
    }
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        if out.len() >= 2000 {
            return;
        }
        let p = e.path();
        let ty = match e.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        if ty.is_symlink() {
            continue;
        }
        if ty.is_dir() {
            if !matches!(
                e.file_name().to_str(),
                Some(".git" | ".annot" | "node_modules")
            ) {
                walk(root, &p, depth + 1, out);
            }
        } else if ty.is_file()
            && p.extension()
                .and_then(|e| e.to_str())
                .map(|x| matches!(x.to_lowercase().as_str(), "txt" | "md" | "markdown"))
                .unwrap_or(false)
        {
            if p.starts_with(root) {
                out.push(p);
            }
        }
    }
}
fn split(text: &str) -> Vec<String> {
    if text.chars().count() <= 20000 {
        return vec![text.into()];
    }
    let mut out = vec![];
    let mut cur = String::new();
    for line in text.lines() {
        if cur.chars().count() + line.chars().count() > 20000 && !cur.is_empty() {
            out.push(cur.trim().into());
            cur.clear();
        }
        for c in line.chars() {
            cur.push(c);
            if cur.chars().count() >= 60000 {
                out.push(cur.trim().into());
                cur.clear();
            }
        }
        cur.push('\n');
    }
    if !cur.trim().is_empty() {
        out.push(cur.trim().into());
    }
    out
}
fn file_info(root: &Path, rel: &str) -> Result<(PathBuf, String, u64, u128), String> {
    let p = root.join(rel);
    let canon = fs::canonicalize(&p).map_err(|e| e.to_string())?;
    let base = fs::canonicalize(root).map_err(|e| e.to_string())?;
    if canon == base || !canon.starts_with(&base) || !canon.is_file() {
        return Err("메모 경로가 올바르지 않습니다.".into());
    }
    let m = fs::metadata(&canon).map_err(|e| e.to_string())?;
    if m.len() > 500000 {
        return Err("파일 크기가 500KB를 초과했습니다.".into());
    }
    let text = fs::read_to_string(&canon).map_err(|_| "UTF-8 텍스트 파일이 필요합니다.")?;
    let ms = m
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    Ok((
        canon,
        text.trim_start_matches('\u{feff}').trim().into(),
        m.len(),
        ms,
    ))
}
pub(super) fn import_folder(q: &Request) -> Result<Reply, String> {
    let file = config().join("knowledge-import.json");
    let mut setting = settings()?;
    if q.method == "GET" {
        return Ok(Reply::json(summary(&setting)));
    }
    let b = q.json()?;
    if q.method == "PATCH" {
        if b["directory"].is_null() {
            setting = json!({"version":1,"directory":null,"files":{}});
        } else {
            let d = PathBuf::from(s(&b["directory"]));
            if !d.is_absolute() || !d.is_dir() {
                return Err("메모 폴더를 선택해 주세요.".into());
            }
            if setting["directory"] != b["directory"] {
                setting = json!({"version":1,"directory":d,"files":{}});
            }
        }
        write(&file, &setting)?;
        return Ok(Reply::json(summary(&setting)));
    }
    let root = PathBuf::from(s(&setting["directory"]));
    let action = s(&b["action"]);
    if action == "scan" {
        let mut result = json!({"directory":setting["directory"],"available":root.is_dir(),"captured":[],"duplicates":[],"pending":[],"skipped":[],"hasMore":false});
        if let Some(t) = setting.get("lastScanAt") {
            result["lastScanAt"] = t.clone();
        }
        if !root.is_dir() {
            return Ok(Reply::json(result));
        }
        let mut files = vec![];
        walk(&root, &root, 0, &mut files);
        let mut k = knowledge(&q.root)?;
        let mut count = 0;
        for p in files {
            let rel = p
                .strip_prefix(&root)
                .unwrap_or(&p)
                .to_string_lossy()
                .replace('\\', "/");
            let (_, text, size, ms) = match file_info(&root, &rel) {
                Ok(x) => x,
                Err(e) => {
                    push(
                        &mut result,
                        "skipped",
                        json!({"relativePath":rel,"reason":e}),
                    )?;
                    continue;
                }
            };
            let h = hash(&text);
            let parts = split(&text);
            let rec = json!({"sizeBytes":size,"mtimeMs":ms,"contentHash":h,"charCount":text.chars().count(),"suggestedSegments":parts.len(),"updatedAt":now()});
            let pending = text.chars().count() > 20000;
            let old = &setting["files"][&rel];
            if old["sizeBytes"] == size
                && old["mtimeMs"].as_u64() == Some(ms as u64)
                && old["status"] != "pending-split"
            {
                continue;
            }
            let mut rec = rec;
            if text.is_empty() {
                rec["status"] = json!("skipped");
                push(
                    &mut result,
                    "skipped",
                    json!({"relativePath":rel,"reason":"빈 메모"}),
                )?;
            } else if pending {
                rec["status"] = json!("pending-split");
                push(
                    &mut result,
                    "pending",
                    json!({"relativePath":rel,"sizeBytes":size,"charCount":text.chars().count(),"contentHash":h,"suggestedSegments":parts.len()}),
                )?;
            } else if count >= 100 {
                result["hasMore"] = json!(true);
                continue;
            } else {
                let (n, d) = capture(&mut k, &json!({"text":text,"sourceName":rel}))?;
                if let Some(n) = n {
                    push(&mut result, "captured", n)?;
                }
                if let Some(d) = d {
                    push(&mut result, "duplicates", d)?;
                }
                rec["status"] = json!("captured");
                count += 1;
            }
            setting["files"][&rel] = rec;
        }
        save_knowledge(&q.root, &k)?;
        setting["lastScanAt"] = json!(now());
        write(&file, &setting)?;
        result["lastScanAt"] = setting["lastScanAt"].clone();
        return Ok(Reply::json(result));
    }
    if !matches!(action, "preview" | "import") || !root.is_dir() {
        return Err("메모 폴더 작업을 확인해 주세요.".into());
    }
    let rel = s(&b["relativePath"]);
    let (_, text, size, _) = file_info(&root, rel)?;
    let h = hash(&text);
    let parts = split(&text);
    if action == "preview" {
        let seg:Vec<V>=parts.iter().map(|p|json!({"title":p.lines().next().unwrap_or("").trim_start_matches('#').trim().chars().take(80).collect::<String>(),
         "charCount":p.chars().count(),"preview":p.chars().take(420).collect::<String>(),"hardSplit":false})).collect();
        return Ok(Reply::json(
            json!({"relativePath":rel,"sizeBytes":size,"charCount":text.chars().count(),"contentHash":h,"segments":seg,"warnings":[]}),
        ));
    }
    if h != s(&b["expectedHash"]) {
        return Err("파일이 변경되었습니다. 다시 미리 보세요.".into());
    }
    let mode = s(&b["mode"]);
    if !matches!(mode, "single" | "split") {
        return Err("수입 방식을 선택하세요.".into());
    }
    let mut k = knowledge(&q.root)?;
    let mut captured = vec![];
    let mut duplicates = vec![];
    let pieces = if mode == "split" { parts } else { vec![text] };
    for p in &pieces {
        let (n, d) = capture(&mut k, &json!({"text":p,"sourceName":rel}))?;
        if let Some(n) = n {
            captured.push(n);
        }
        if let Some(d) = d {
            duplicates.push(d);
        }
    }
    save_knowledge(&q.root, &k)?;
    Ok(Reply::json(
        json!({"relativePath":rel,"mode":mode,"captured":captured,"duplicates":duplicates,"segmentCount":pieces.len()}),
    ))
}
