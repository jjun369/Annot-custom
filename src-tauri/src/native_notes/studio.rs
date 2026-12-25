use super::store::*;
use serde_json::{json, Value as V};
use std::path::Path;

fn origin(n: &V) -> String {
    match s(&n["provenance"]["kind"]) {
        "general_note" => "일반 메모",
        "literature_claim" => "자료에서 읽은 내용",
        "work_observation" => "직접 관찰·실험",
        "personal_hypothesis" => "생각·아이디어",
        "learned_from_others" => "전해 들은 내용",
        "practical_knowhow" => "경험·노하우",
        "ai_inference" => "AI 답변",
        _ => return s(&n["sourceName"]).into(),
    }
    .into()
}
fn targets(n: &V) -> Vec<V> {
    let mut out: Vec<V> = vec![];
    for a in list(n, "sourceAnchors") {
        let doc = s(&a["documentId"]);
        let page = a["page"].as_u64().unwrap_or(0);
        if !doc.is_empty() && page > 0 && !out.iter().any(|x| s(&x["documentId"]) == doc) {
            let mut t = json!({"documentId":doc,"page":page});
            if let Some(r) = a.get("rects") {
                t["rects"] = r.clone();
            }
            out.push(t);
            if out.len() == 3 {
                break;
            }
        }
    }
    out
}
pub(super) fn source(n: &V, st: &V) -> V {
    let meta = find(st, "sources", &format!("knowledge:{}", s(&n["id"]))).unwrap_or(V::Null);
    let cur = overlay(n, st);
    let time = if meta["updatedAt"].is_string() {
        meta["updatedAt"].clone()
    } else {
        n["updatedAt"].clone()
    };
    let mut out = json!({"id":format!("knowledge:{}",s(&n["id"])),"recordId":n["id"],"origin":"knowledge",
        "kind":meta.get("kind").cloned().unwrap_or(json!("memo")),"title":cur["title"],"folderId":n["folderId"],
        "originalText":n["rawText"],"text":cur["rawText"],"tags":meta.get("tags").cloned().or_else(||n.get("initialTags").cloned()).unwrap_or(json!([])),
        "originLabel":origin(n),"sourceUpdatedAt":time,"updatedAt":time,"ownsText":true});
    if let Some(url) = meta.get("url") {
        out["url"] = url.clone();
    }
    let t = targets(n);
    if !t.is_empty() {
        out["readerTargets"] = json!(t);
    }
    out
}
pub(super) fn detail(k: &V, st: &V, id_: &str) -> Result<V, String> {
    let id_ = id_.strip_prefix("knowledge:").unwrap_or(id_);
    let n = find(k, "notes", id_)
        .filter(|n| n["trashedAt"].is_null())
        .ok_or("메모를 찾을 수 없습니다.")?;
    let meta = find(st, "sources", &format!("knowledge:{}", id_)).unwrap_or(V::Null);
    let topics: Vec<V> = list(k, "topics")
        .iter()
        .filter(|t| list(t, "sourceNoteIds").iter().any(|v| s(v) == id_))
        .map(|t| json!({"id":t["id"],"title":t["title"]}))
        .collect();
    Ok(
        json!({"note":overlay(&n,st),"source":source(&n,st),"history":meta.get("textRevisions").cloned().unwrap_or(json!([])),"topics":topics}),
    )
}
pub(super) fn snapshot(k: &V, st: &V) -> V {
    let mut sources: Vec<V> = list(k, "notes")
        .iter()
        .filter(|n| n["trashedAt"].is_null())
        .map(|n| source(n, st))
        .collect();
    for t in list(k, "topics") {
        let key = format!("wiki:{}", s(&t["id"]));
        let m = find(st, "sources", &key).unwrap_or(V::Null);
        sources.push(json!({"id":key,"recordId":t["id"],"origin":"wiki","kind":m.get("kind").cloned().unwrap_or(json!("memo")),
          "title":m.get("title").cloned().unwrap_or(t["title"].clone()),"originalText":t["bodyMarkdown"],"text":t["bodyMarkdown"],
          "tags":m.get("tags").cloned().unwrap_or(json!([])),"originLabel":format!("지식 위키 · revision {}",t["revision"]),
          "sourceUpdatedAt":t["updatedAt"],"updatedAt":m.get("updatedAt").cloned().unwrap_or(t["updatedAt"].clone()),"ownsText":false}));
    }
    sources.sort_by(|a, b| s(&b["updatedAt"]).cmp(s(&a["updatedAt"])));
    let mut drafts: Vec<V> = list(st, "drafts")
        .iter()
        .filter(|d| d["trashedAt"].is_null())
        .cloned()
        .collect();
    drafts.sort_by(|a, b| s(&b["updatedAt"]).cmp(s(&a["updatedAt"])));
    json!({"sources":sources,"drafts":drafts,"warnings":[]})
}
fn valid_kind(kind: &str) -> bool {
    matches!(
        kind,
        "memo" | "paper" | "official_article" | "web_clip" | "patent"
    )
}
fn tags(v: &V) -> Vec<String> {
    use unicode_normalization::UnicodeNormalization;
    let mut out = vec![];
    for t in v.as_array().into_iter().flatten().filter_map(V::as_str) {
        let t: String = t
            .nfkc()
            .collect::<String>()
            .trim()
            .chars()
            .take(80)
            .collect();
        if !t.is_empty() && !out.contains(&t) {
            out.push(t);
        }
        if out.len() >= 40 {
            break;
        }
    }
    out
}
pub(super) fn edit_source(root: &Path, k: &V, st: &mut V, b: &V) -> Result<V, String> {
    let key = s(&b["id"]);
    let current = if let Some(id_) = key.strip_prefix("knowledge:") {
        detail(k, st, id_)?["source"].clone()
    } else {
        list(&snapshot_with_research(root, k, st), "sources")
            .iter()
            .find(|x| s(&x["id"]) == key)
            .cloned()
            .ok_or("자료를 찾을 수 없습니다.")?
    };
    if s(&current["updatedAt"]) != s(&b["expectedUpdatedAt"]) {
        return Err("자료가 갱신되었습니다. 다시 불러온 뒤 수정해 주세요.".into());
    }
    if let Some(t) = b["text"].as_str() {
        if current["ownsText"] != true || t.trim().is_empty() || t.chars().count() > 200000 {
            return Err("자료 본문을 수정할 수 없거나 저장 한도를 넘었습니다.".into());
        }
    }
    if let Some(kind) = b["kind"].as_str() {
        if !valid_kind(kind) {
            return Err("자료 유형이 올바르지 않습니다.".into());
        }
    }
    if let Some(url) = b["url"].as_str() {
        if !url.trim().is_empty()
            && !url::Url::parse(url.trim())
                .map(|u| matches!(u.scheme(), "http" | "https"))
                .unwrap_or(false)
        {
            return Err("URL 형식이 올바르지 않습니다.".into());
        }
    }
    let newtags = if b["tags"].is_array() {
        json!(tags(&b["tags"]))
    } else {
        current["tags"].clone()
    };
    let title = b["title"]
        .as_str()
        .map(str::trim)
        .unwrap_or(s(&current["title"]));
    let changed_text = b["text"]
        .as_str()
        .map(|t| t != s(&current["text"]))
        .unwrap_or(false);
    let changed_meta = title != s(&current["title"]) || newtags != current["tags"];
    let changed_other = b["kind"]
        .as_str()
        .map(|t| t != s(&current["kind"]))
        .unwrap_or(false)
        || b["url"]
            .as_str()
            .map(|t| t.trim() != s(&current["url"]))
            .unwrap_or(false);
    if !changed_text && !changed_meta && !changed_other {
        return Ok(current);
    }
    let mut meta=find(st,"sources",key).unwrap_or_else(||json!({"id":key,"tags":current["tags"],"textRevisions":[],"createdAt":current["updatedAt"],"updatedAt":current["updatedAt"]}));
    let time = now();
    if current["ownsText"] == true {
        meta["ownsText"] = json!(true);
    }
    if changed_text || (current["ownsText"] == true && changed_meta) {
        let session = s(&b["session"]);
        let boundary = session.is_empty()
            || session != s(&meta["editSession"])
            || chrono::DateTime::parse_from_rfc3339(s(&current["updatedAt"]))
                .map(|t| {
                    (chrono::Utc::now() - t.with_timezone(&chrono::Utc)).num_milliseconds()
                        >= 900000
                })
                .unwrap_or(true);
        if boundary {
            if list(&meta, "textRevisions").len() >= 100 {
                return Err("편집 이력이 최대 100 revision에 도달했습니다.".into());
            }
            push(
                &mut meta,
                "textRevisions",
                json!({"text":current["text"],"title":current["title"],"tags":current["tags"],"savedAt":time}),
            )?;
        }
        if b["text"].is_string() {
            meta["textOverride"] = b["text"].clone();
        }
    }
    if b["title"].is_string() {
        meta["title"] = json!(title.chars().take(300).collect::<String>());
    }
    if b["kind"].is_string() {
        meta["kind"] = b["kind"].clone();
    }
    if b["url"].is_string() {
        meta["url"] = json!(s(&b["url"]).trim().chars().take(2000).collect::<String>());
    }
    meta["tags"] = newtags;
    meta["updatedAt"] = json!(time);
    if b["session"].is_string() {
        meta["editSession"] = b["session"].clone();
    } else {
        meta.as_object_mut().unwrap().remove("editSession");
    }
    if let Ok(i) = index(st, "sources", key) {
        st["sources"][i] = meta.clone();
    } else {
        push(st, "sources", meta.clone())?;
    }
    save_studio(root, st)?;
    if let Some(id_) = key.strip_prefix("knowledge:") {
        return Ok(source(&find(k, "notes", id_).ok_or("메모 없음")?, st));
    }
    let mut out = current;
    for field in ["title", "kind", "url", "tags"] {
        if let Some(v) = meta.get(field) {
            out[field] = v.clone();
        }
    }
    out["updatedAt"] = json!(time);
    Ok(out)
}
pub(super) fn create_draft(root: &Path, st: &mut V, b: &V) -> Result<V, String> {
    if list(st, "drafts")
        .iter()
        .filter(|x| x["trashedAt"].is_null())
        .count()
        >= 200
    {
        return Err("활성 초안 보관 한도를 넘었습니다.".into());
    }
    let title = if s(&b["title"]).trim().is_empty() {
        "새 글"
    } else {
        s(&b["title"]).trim()
    };
    let text = s(&b["text"]);
    if title.chars().count() > 300 || text.chars().count() > 200000 {
        return Err("초안 저장 한도를 넘었습니다.".into());
    }
    let refs = validate_refs(&b["references"])?;
    let t = now();
    let draft = json!({"id":id(),"title":title,"text":text,"references":refs,"revision":1,"createdAt":t,"updatedAt":t});
    push(st, "drafts", draft.clone())?;
    save_studio(root, st)?;
    Ok(draft)
}
fn validate_refs(v: &V) -> Result<Vec<V>, String> {
    if !v.is_null() && !v.is_array() {
        return Err("참조 형식 오류".into());
    }
    let refs = arr(v);
    let mut seen = std::collections::HashSet::new();
    if refs.len() > 40 {
        return Err("참조 보관 한도를 넘었습니다.".into());
    }
    for r in &refs {
        let id_ = s(&r["sourceId"]);
        if id_.is_empty()
            || id_.len() > 220
            || !seen.insert(id_.to_string())
            || !valid_kind(s(&r["kind"]))
            || !r["title"].is_string()
            || s(&r["title"]).chars().count() > 300
            || !r["originLabel"].is_string()
            || !r["sourceUpdatedAt"].is_string()
            || !r["excerpt"].is_string()
            || s(&r["excerpt"]).chars().count() > 4000
            || !r["includeInRequest"].is_boolean()
        {
            return Err("참조 정보가 올바르지 않습니다.".into());
        }
    }
    Ok(refs)
}
pub(super) fn save_draft(root: &Path, st: &mut V, b: &V) -> Result<V, String> {
    let i = index(st, "drafts", s(&b["id"]))?;
    let mut d = st["drafts"][i].clone();
    if !d["trashedAt"].is_null() {
        return Err("휴지통의 초안을 먼저 복원해 주세요.".into());
    }
    if d["revision"] != b["expectedRevision"] {
        return Err("초안이 갱신되었습니다. 다시 불러온 뒤 저장해 주세요.".into());
    }
    let title = s(&b["title"]).trim();
    let text = s(&b["text"]);
    if title.chars().count() > 300 || text.chars().count() > 200000 {
        return Err("초안 저장 한도를 넘었습니다.".into());
    }
    let refs = validate_refs(&b["references"])?;
    d["title"] = json!(if title.is_empty() {
        "제목 없는 초안"
    } else {
        title
    });
    d["text"] = json!(text);
    d["references"] = json!(refs);
    d["revision"] = json!(d["revision"].as_u64().unwrap_or(0) + 1);
    d["updatedAt"] = json!(now());
    st["drafts"][i] = d.clone();
    save_studio(root, st)?;
    Ok(d)
}
pub(super) fn trash_draft(
    root: &Path,
    st: &mut V,
    id_: &str,
    trash: bool,
    rev: Option<u64>,
) -> Result<(), String> {
    let i = index(st, "drafts", id_)?;
    if trash && rev.is_some() && st["drafts"][i]["revision"].as_u64() != rev {
        return Err("초안이 갱신되었습니다.".into());
    }
    if !trash
        && list(st, "drafts")
            .iter()
            .filter(|x| x["trashedAt"].is_null())
            .count()
            >= 200
    {
        return Err("활성 초안 보관 한도를 넘었습니다.".into());
    }
    if trash {
        if st["drafts"][i]["trashedAt"].is_null() {
            st["drafts"][i]["trashedAt"] = json!(now());
        }
    } else {
        st["drafts"][i]
            .as_object_mut()
            .ok_or("저장 형식 오류")?
            .remove("trashedAt");
    }
    save_studio(root, st)
}
pub(super) fn copy_draft(root: &Path, k: &V, st: &mut V, key: &str) -> Result<V, String> {
    let src = list(&snapshot_with_research(root, k, st), "sources")
        .iter()
        .find(|x| s(&x["id"]) == key)
        .cloned()
        .ok_or("자료를 찾을 수 없습니다.")?;
    let excerpt: String = s(&src["text"]).chars().take(4000).collect();
    let refs = json!([{"sourceId":src["id"],"title":src["title"],"kind":src["kind"],"originLabel":src["originLabel"],"sourceUpdatedAt":src["updatedAt"],"excerpt":excerpt,"includeInRequest":false}]);
    create_draft(
        root,
        st,
        &json!({"title":src["title"],"text":src["text"],"references":refs}),
    )
}

pub(super) fn research_docs(root: &Path) -> Result<Vec<V>, String> {
    let p = path(root, "pagedock.sqlite");
    if !p.exists() {
        return Ok(vec![]);
    }
    let db = rusqlite::Connection::open_with_flags(p, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| e.to_string())?;
    let mut stmt=db.prepare("SELECT id,display_title,kind,doi,source_url,source_provider,abstract_text,current_path,updated_at,tags_json,sha256,indexed_at,missing FROM documents").map_err(|e|e.to_string())?;
    let rows=stmt.query_map([],|r|Ok(json!({"id":r.get::<_,String>(0)?,"displayTitle":r.get::<_,String>(1)?,
      "kind":r.get::<_,String>(2)?,"doi":r.get::<_,Option<String>>(3)?,"sourceUrl":r.get::<_,Option<String>>(4)?,
      "sourceProvider":r.get::<_,Option<String>>(5)?,"abstractText":r.get::<_,String>(6)?,
      "currentPath":r.get::<_,Option<String>>(7)?,"updatedAt":r.get::<_,String>(8)?,
      "tags":serde_json::from_str::<V>(&r.get::<_,String>(9)?).unwrap_or(json!([])),
      "sha256":r.get::<_,Option<String>>(10)?,"indexedAt":r.get::<_,Option<String>>(11)?,"missing":r.get::<_,i64>(12)?!=0
    }))).map_err(|e|e.to_string())?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}
pub(super) fn snapshot_with_research(root: &Path, k: &V, st: &V) -> V {
    let mut snap = snapshot(k, st);
    match research_docs(root) {
        Ok(docs) => {
            for d in docs {
                let key = format!("research:{}", s(&d["id"]));
                let m = find(st, "sources", &key).unwrap_or(V::Null);
                let original = [
                    s(&d["abstractText"]).to_string(),
                    if s(&d["doi"]).is_empty() {
                        String::new()
                    } else {
                        format!("DOI: {}", s(&d["doi"]))
                    },
                ]
                .into_iter()
                .filter(|x| !x.is_empty())
                .collect::<Vec<_>>()
                .join("\n\n");
                let kind = if d["kind"] == "patent" {
                    "patent"
                } else if matches!(s(&d["kind"]), "paper" | "conference") {
                    "paper"
                } else {
                    "official_article"
                };
                let label = if s(&d["sourceProvider"]).is_empty() {
                    "리서치 문서".into()
                } else {
                    format!("리서치 · {}", s(&d["sourceProvider"]))
                };
                let mut src = json!({"id":key,"recordId":d["id"],"origin":"research","kind":m.get("kind").cloned().unwrap_or(json!(kind)),
           "title":m.get("title").cloned().unwrap_or(d["displayTitle"].clone()),"originalText":original,
           "text":m.get("textOverride").cloned().unwrap_or(json!(original)),"tags":d["tags"],"originLabel":label,
           "sourceUpdatedAt":d["updatedAt"],"updatedAt":m.get("updatedAt").cloned().unwrap_or(d["updatedAt"].clone()),
           "documentId":d["id"],"ownsText":false});
                if let Some(url) = m
                    .get("url")
                    .filter(|v| v.is_string())
                    .or_else(|| d.get("sourceUrl").filter(|v| v.is_string()))
                {
                    src["url"] = url.clone();
                }
                if !d["currentPath"].is_null() {
                    src["relativePath"] = d["currentPath"].clone();
                }
                if let Some(a) = snap["sources"].as_array_mut() {
                    a.push(src);
                }
            }
        }
        Err(_) => {
            snap["warnings"] = json!(["리서치 문서 목록을 읽지 못했습니다."]);
        }
    }
    snap
}
