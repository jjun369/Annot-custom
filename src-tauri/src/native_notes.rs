mod assets;
mod folders;
mod knowledge;
pub mod processing;
mod search;
mod store;
mod studio;

use crate::{Reply, Request};
use serde_json::{json, Value as V};
use std::{
    path::{Path, PathBuf},
    sync::Mutex,
};
use store::*;

static LOCK: &Mutex<()> = &crate::LIBRARY_LOCK;
fn json_reply(v: V) -> Reply {
    Reply::json(v)
}
fn config() -> PathBuf {
    std::env::var_os("PAGEDOCK_CONFIG_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            dirs::config_dir()
                .unwrap_or_else(|| PathBuf::from("."))
                .join("PageDock")
        })
}
fn scope(root: &Path) -> String {
    hash(&root.to_string_lossy().to_lowercase())
}
fn recovery(root: &Path) -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| config())
        .join("PageDock")
        .join("Recovery")
        .join(scope(root))
}
fn valid_recovery(id: &str) -> bool {
    (8..=100).contains(&id.len())
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
}
fn valid_chat_source_anchor(source: &V) -> bool {
    let scope = s(&source["scope"]);
    let page = source["page"].as_u64().is_some_and(|value| value > 0);
    !s(&source["id"]).trim().is_empty()
        && s(&source["id"]).chars().count() <= 200
        && matches!(scope, "selection" | "page" | "pdf")
        && source["rects"]
            .as_array()
            .is_none_or(|rects| rects.len() <= 128)
        && match scope {
            "selection" => {
                page && !s(&source["text"]).trim().is_empty()
                    && s(&source["text"]).chars().count() <= 12_000
                    && source["rects"]
                        .as_array()
                        .is_some_and(|rects| !rects.is_empty())
            }
            "page" => page,
            "pdf" => true,
            _ => false,
        }
}
fn recovered(root: &Path) -> Vec<V> {
    let mut out = vec![];
    if let Ok(entries) = std::fs::read_dir(recovery(root)) {
        for e in entries.flatten() {
            let p = e.path();
            let key = p.file_stem().and_then(|x| x.to_str()).unwrap_or("");
            if p.extension().and_then(|x| x.to_str()) != Some("json") || !valid_recovery(key) {
                continue;
            }
            if let Ok(v) = read(&p, V::Null) {
                if v["id"] == key
                    && v["text"].is_string()
                    && v["title"].is_string()
                    && v["tags"].is_array()
                {
                    out.push(v);
                }
            }
        }
    }
    out
}
fn note_request(root: &Path, method: &str, q: &Request) -> Result<Reply, String> {
    let k = knowledge(root)?;
    let st = studio(root)?;
    if method == "GET" {
        if let Some(id_) = q.query.get("id").filter(|s| !s.is_empty()) {
            let mut detail = studio::detail(&k, &st, id_)?;
            if let Err(warning) = folders::snapshot(&k) {
                detail["source"]["folderId"] = V::Null;
                detail["note"]["folderId"] = V::Null;
                detail["folderWarning"] = json!(warning);
            }
            return Ok(json_reply(detail));
        }
        let (folders, folder_warning) = folders::read_projection(&k);
        let mut items = vec![];
        for n in list(&k, "notes")
            .iter()
            .filter(|n| n["trashedAt"].is_null())
        {
            let src = studio::source(n, &st);
            items.push(json!({"kind":"memo","id":n["id"],"title":src["title"],"updatedAt":src["updatedAt"],"tags":src["tags"],"folderId":if folder_warning.is_some(){V::Null}else{n["folderId"].clone()}}));
        }
        for t in list(&k, "topics") {
            items.push(json!({"kind":"topic","id":t["id"],"title":t["title"],"updatedAt":t["updatedAt"],"tags":[]}));
        }
        for d in list(&st, "drafts")
            .iter()
            .filter(|d| d["trashedAt"].is_null())
        {
            items.push(json!({"kind":"draft","id":d["id"],"title":d["title"],"updatedAt":d["updatedAt"],"revision":d["revision"],"tags":[]}));
        }
        items.sort_by(|a, b| s(&b["updatedAt"]).cmp(s(&a["updatedAt"])));
        let mut result =
            json!({"scope":scope(root),"items":items,"folders":folders,"recovery":recovered(root)});
        if let Some(warning) = folder_warning {
            result["folderWarning"] = json!(warning);
        }
        return Ok(json_reply(result));
    }
    if method != "POST" {
        return Err("지원하지 않는 메모 작업입니다.".into());
    }
    if q.body.len() > 2_097_152 {
        return Ok(Reply::error(413, "요청이 너무 큽니다."));
    }
    let b = q.json()?;
    let key = s(&b["id"]);
    if !valid_recovery(key) {
        return Err("복구 ID가 올바르지 않습니다.".into());
    }
    let file = recovery(root).join(format!("{}.json", key));
    if b["action"] == "discard" {
        match std::fs::remove_file(file) {
            Ok(()) => (),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.to_string()),
        }
        return Ok(json_reply(json!({"ok":true})));
    }
    let tags = if b["tags"].is_array() {
        b["tags"].clone()
    } else {
        json!([])
    };
    if b["action"] == "recover" {
        let v = json!({"id":key,"title":s(&b["title"]),"text":s(&b["text"]),"tags":tags,
        "noteId":s(&b["noteId"]),"expectedUpdatedAt":s(&b["expectedUpdatedAt"]),"folderId":folders::requested_id(&b, "folderId")?,"updatedAt":now()});
        write(&file, &v)?;
        return Ok(json_reply(v));
    }
    if b["action"] != "save" || s(&b["text"]).trim().is_empty() {
        return Err("본문을 입력해 주세요.".into());
    }
    if list(&b, "tags").len() > 40 || list(&b, "tags").iter().any(|x| s(x).chars().count() > 80) {
        return Err("태그 저장 한도를 넘었습니다.".into());
    }
    let title = if s(&b["title"]).trim().is_empty() {
        s(&b["text"])
            .trim()
            .lines()
            .next()
            .unwrap_or("")
            .trim_start_matches('#')
            .trim()
            .chars()
            .take(80)
            .collect::<String>()
    } else {
        s(&b["title"]).trim().into()
    };
    if title.chars().count() > 300 {
        return Err("제목 저장 한도를 넘었습니다.".into());
    }
    if !s(&b["noteId"]).is_empty() {
        let mut st = st;
        let mut edit = b.clone();
        edit["id"] = json!(format!(
            "knowledge:{}",
            s(&b["noteId"]).trim_start_matches("knowledge:")
        ));
        edit["title"] = json!(title);
        let source = studio::edit_source(root, &k, &mut st, &edit)?;
        return Ok(json_reply(
            json!({"folderId":source["folderId"],"source":source,"duplicate":false}),
        ));
    }
    let source_anchors = if b.get("sourceAnchors").is_some() {
        let anchors = list(&b, "sourceAnchors");
        if anchors.len() > 16
            || anchors
                .iter()
                .any(|anchor| !valid_chat_source_anchor(anchor))
        {
            return Err("메모 원문 출처를 확인해 주세요.".into());
        }
        json!(anchors)
    } else {
        json!([])
    };
    let provenance = if b.get("provenance").is_some() {
        let p = &b["provenance"];
        let ai = &p["ai"];
        if p["kind"] != "ai_inference"
            || !ai.is_object()
            || ["answerId", "sessionId"]
                .iter()
                .any(|key| s(&ai[*key]).is_empty() || s(&ai[*key]).chars().count() > 200)
            || ["provider", "model"].iter().any(|key| {
                ai.get(*key).is_some_and(|value| {
                    !value.is_null() && (!value.is_string() || s(value).chars().count() > 160)
                })
            })
        {
            return Err("AI 답변 출처를 확인해 주세요.".into());
        }
        json!({"kind":"ai_inference","ai":{"answerId":ai["answerId"],"sessionId":ai["sessionId"],
            "provider":ai.get("provider"),"model":ai.get("model"),"generatedAt":ai.get("generatedAt")}})
    } else {
        V::Null
    };
    let mut k = k;
    let (n, dup) = capture(
        &mut k,
        &json!({"text":b["text"],"title":title,"initialTags":tags,"requestId":format!("memo:{}",key),
            "sourceName":if provenance.is_null(){"개인 메모"}else{"AI 답변"},"sourceAnchors":source_anchors,"provenance":provenance,"folderId":b["folderId"]}),
    )?;
    if dup.as_ref().map(|x| x["trashed"] == true).unwrap_or(false) {
        return Ok(Reply::error(
            409,
            "같은 메모가 휴지통에 있습니다. 먼저 복원해 주세요.",
        ));
    }
    let nid = n
        .as_ref()
        .map(|x| s(&x["id"]))
        .or_else(|| dup.as_ref().map(|x| s(&x["existingNoteId"])))
        .ok_or("저장 결과 오류")?
        .to_string();
    if n.is_some() {
        save_knowledge(root, &k)?;
    }
    let d = studio::detail(&k, &st, &nid)?;
    let duplicate = dup.is_some() && s(&d["note"]["requestId"]) != format!("memo:{}", key);
    Ok(json_reply(
        json!({"source":d["source"],"folderId":d["note"]["folderId"],"duplicate":duplicate}),
    ))
}
fn view(root: &Path, method: &str, q: &Request) -> Result<Reply, String> {
    let file = config()
        .join("notes-view")
        .join(format!("{}.json", scope(root)));
    if method == "GET" {
        let exists = path(root, "knowledge-store.json").exists()
            || path(root, "sources-studio.json").exists();
        return Ok(json_reply(read(&file, json!({"existing":exists}))?));
    }
    if method != "POST" {
        return Err("지원하지 않는 작업입니다.".into());
    }
    let b = q.json()?;
    let prior = read(&file, json!({}))?;
    let mut v = prior.clone();
    for key in ["pinned", "recent"] {
        if b.get(key).is_some() {
            let mut keys = vec![];
            for x in list(&b, key) {
                let t = s(x);
                if !t.is_empty()
                    && t.len() <= 220
                    && t.bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b":_-".contains(&c))
                    && !keys.contains(x)
                {
                    keys.push(x.clone());
                }
                if keys.len() >= if key == "recent" { 40 } else { 1000 } {
                    break;
                }
            }
            v[key] = json!(keys);
        }
    }
    if matches!(s(&b["mode"]), "recent" | "pinned" | "all") {
        v["mode"] = b["mode"].clone();
    }
    if matches!(s(&b["last"]), "library" | "notes") {
        v["last"] = b["last"].clone();
    }
    write(&file, &v)?;
    Ok(json_reply(json!({"ok":true})))
}
fn trash_records(root: &Path, method: &str, q: &Request) -> Result<Reply, String> {
    let mut k = knowledge(root)?;
    let mut st = studio(root)?;
    if method == "GET" {
        let mut items = vec![];
        for (key, kind, src) in [("notes", "note", &k), ("drafts", "draft", &st)] {
            for n in list(src, key).iter().filter(|n| !n["trashedAt"].is_null()) {
                items.push(
                    json!({"id":n["id"],"title":n["title"],"trashedAt":n["trashedAt"],"kind":kind}),
                );
            }
        }
        items.sort_by(|a, b| s(&b["trashedAt"]).cmp(s(&a["trashedAt"])));
        return Ok(json_reply(json!({"items":items})));
    }
    let b = q.json()?;
    let trash = match s(&b["action"]) {
        "trash" => true,
        "restore" => false,
        _ => return Err("휴지통 요청을 확인해 주세요.".into()),
    };
    match s(&b["kind"]) {
        "note" => {
            let i = index(&k, "notes", s(&b["id"]))?;
            if trash {
                if k["notes"][i]["trashedAt"].is_null() {
                    k["notes"][i]["trashedAt"] = json!(now());
                }
            } else {
                k["notes"][i]
                    .as_object_mut()
                    .ok_or("메모 형식 오류")?
                    .remove("trashedAt");
            }
            save_knowledge(root, &k)?;
        }
        "draft" => {
            if trash && b["revision"].as_u64().unwrap_or(0) < 1 {
                return Err("revision이 필요합니다.".into());
            }
            studio::trash_draft(root, &mut st, s(&b["id"]), trash, b["revision"].as_u64())?;
        }
        _ => return Err("휴지통 요청을 확인해 주세요.".into()),
    }
    Ok(json_reply(json!({"ok":true})))
}
fn studio_request(root: &Path, method: &str, q: &Request) -> Result<Reply, String> {
    let k = knowledge(root)?;
    let mut st = studio(root)?;
    if method == "GET" {
        if let Some(key) = q.query.get("history") {
            return Ok(json_reply(
                json!({"textRevisions":find(&st,"sources",key).and_then(|m|m.get("textRevisions").cloned()).unwrap_or(json!([]))}),
            ));
        }
        return Ok(json_reply(studio::snapshot_with_research(root, &k, &st)));
    }
    if method == "DELETE" {
        let key = q.query.get("draftId").map(String::as_str).unwrap_or("");
        studio::trash_draft(root, &mut st, key, true, None)?;
        return Ok(json_reply(json!({"ok":true})));
    }
    if q.body.len() > 2 * 1024 * 1024 {
        return Ok(Reply::error(413, "요청은 2MB 이하로 보내 주세요."));
    }
    let b = q.json()?;
    if method == "PATCH" && b["action"] == "source" {
        return Ok(json_reply(
            json!({"source":studio::edit_source(root,&k,&mut st,&b)?}),
        ));
    }
    if method != "POST" {
        return Err("지원하지 않는 작업입니다.".into());
    }
    match s(&b["action"]) {
        "memo" | "clip" => {
            let text = s(&b["text"]).trim();
            let title = if s(&b["title"]).trim().is_empty() {
                text.lines()
                    .next()
                    .unwrap_or("")
                    .chars()
                    .take(300)
                    .collect::<String>()
            } else {
                s(&b["title"]).trim().chars().take(300).collect()
            };
            if text.is_empty() || title.is_empty() || text.chars().count() > 200000 {
                return Err("제목과 본문을 확인해 주세요.".into());
            }
            let kind = if s(&b["kind"]).is_empty() {
                if b["action"] == "clip" {
                    "web_clip"
                } else {
                    "memo"
                }
            } else {
                s(&b["kind"])
            };
            if !matches!(
                kind,
                "memo" | "paper" | "official_article" | "web_clip" | "patent"
            ) {
                return Err("자료 유형이 올바르지 않습니다.".into());
            }
            if !s(&b["url"]).trim().is_empty()
                && !url::Url::parse(s(&b["url"]).trim())
                    .map(|u| matches!(u.scheme(), "http" | "https"))
                    .unwrap_or(false)
            {
                return Err("URL 형식이 올바르지 않습니다.".into());
            }
            let mut k = k;
            let (n, d) = capture(
                &mut k,
                &json!({"text":text,"title":title,"sourceName":format!("Sources 개인 메모 · {}",title),"folderId":b["folderId"]}),
            )?;
            if d.as_ref().map(|d| d["trashed"] == true).unwrap_or(false) {
                return Err("같은 자료가 휴지통에 있습니다. 먼저 복원해 주세요.".into());
            }
            let nid = n
                .as_ref()
                .map(|x| s(&x["id"]))
                .or_else(|| d.as_ref().map(|x| s(&x["existingNoteId"])))
                .ok_or("저장 결과 오류")?
                .to_string();
            if n.is_some() {
                save_knowledge(root, &k)?;
                let t = now();
                let mut meta = json!({"id":format!("knowledge:{}",nid),"kind":kind,"title":title,"tags":b["tags"].as_array().cloned().unwrap_or_default(),"ownsText":true,"textRevisions":[],"createdAt":t,"updatedAt":t});
                if b["url"].is_string() {
                    meta["url"] = b["url"].clone();
                }
                push(&mut st, "sources", meta)?;
                save_studio(root, &st)?;
            }
            let mut src = studio::detail(&k, &st, &nid)?["source"].clone();
            if d.is_some() {
                src["duplicate"] = json!(true);
            }
            Ok(json_reply(json!({"source":src})))
        }
        "draft" => Ok(json_reply(
            json!({"draft":studio::create_draft(root,&mut st,&b)?}),
        )),
        "save-draft" => Ok(json_reply(
            json!({"draft":studio::save_draft(root,&mut st,&b)?}),
        )),
        "copy-source-to-draft" => Ok(json_reply(
            json!({"draft":studio::copy_draft(root,&k,&mut st,s(&b["id"]))?}),
        )),
        "link-memo" => {
            let d = studio::detail(&k, &st, s(&b["noteId"]))?;
            let src = &d["source"];
            let i = index(&st, "drafts", s(&b["draftId"]))?;
            let draft = st["drafts"][i].clone();
            if draft["revision"] != b["revision"] {
                return Err("초안이 변경되었습니다.".into());
            }
            if list(&draft, "references")
                .iter()
                .any(|r| r["sourceId"] == src["id"])
            {
                return Ok(json_reply(json!({"draft":draft})));
            }
            let mut edit = draft.clone();
            push(
                &mut edit,
                "references",
                json!({"sourceId":src["id"],"title":src["title"],"kind":src["kind"],"originLabel":src["originLabel"],"sourceUpdatedAt":src["updatedAt"],"excerpt":s(&src["text"]).chars().take(4000).collect::<String>(),"includeInRequest":false}),
            )?;
            edit["expectedRevision"] = draft["revision"].clone();
            let d = studio::save_draft(root, &mut st, &edit)?;
            Ok(json_reply(json!({"draft":d})))
        }
        "publish-draft" => {
            let d = find(&st, "drafts", s(&b["id"])).ok_or("초안을 찾을 수 없습니다.")?;
            if d["revision"] != b["expectedRevision"] || !d["trashedAt"].is_null() {
                return Err("초안이 변경되었습니다.".into());
            }
            let mut k = k;
            let mut input = json!({"text":d["text"],"title":d["title"],"sourceName":format!("Studio · {}",s(&d["title"])),
          "requestId":format!("draft:{}:{}",s(&d["id"]),d["revision"]),"folderId":b["folderId"],"studioDraft":{"id":d["id"],"revision":d["revision"],"references":d["references"]}});
            let anchors: Vec<V> = list(&d, "references")
                .iter()
                .filter_map(|r| r["evidenceSnapshot"].get("anchor").cloned())
                .collect();
            if !anchors.is_empty() {
                input["sourceAnchors"] = json!(anchors);
            }
            if list(&d, "references")
                .iter()
                .any(|r| s(&r["evidenceSnapshot"]["provenanceLabel"]).starts_with("AI 합성 제안"))
            {
                input["provenance"] = json!({"kind":"ai_inference"});
            }
            let (n, dup) = capture(&mut k, &input)?;
            if dup.as_ref().map(|x| x["trashed"] == true).unwrap_or(false) {
                return Err("같은 메모가 휴지통에 있습니다.".into());
            }
            let nid = n
                .as_ref()
                .map(|x| s(&x["id"]))
                .or_else(|| dup.as_ref().map(|x| s(&x["existingNoteId"])))
                .ok_or("저장 결과 오류")?
                .to_string();
            if n.is_some() {
                save_knowledge(root, &k)?;
            }
            Ok(json_reply(
                json!({"noteId":nid,"captured":n.is_some(),"href":format!("/knowledge?note={}",nid)}),
            ))
        }
        _ => Err("지원하지 않는 Sources/Studio 작업입니다.".into()),
    }
}
fn dispatch(q: &Request) -> Result<Reply, String> {
    let root = &q.root;
    let method = q.method.as_str();
    match q.path.as_str() {
        "/api/notes" => note_request(root, method, q),
        "/api/notes/folders" if method == "GET" => {
            let (folders, warning) = folders::read_projection(&knowledge(root)?);
            let mut result = json!({"folders":folders});
            if let Some(warning) = warning {
                result["folderWarning"] = json!(warning);
            }
            Ok(json_reply(result))
        }
        "/api/notes/folders" if method == "POST" => {
            if q.body.len() > 2_097_152 {
                return Ok(Reply::error(413, "요청이 너무 큽니다."));
            }
            let mut k = knowledge(root)?;
            let (result, changed) = folders::mutate(&mut k, &q.json()?)?;
            if changed {
                save_knowledge(root, &k)?;
            }
            Ok(json_reply(result))
        }
        "/api/notes/view" => view(root, method, q),
        "/api/record-trash" => trash_records(root, method, q),
        "/api/sources-studio" => studio_request(root, method, q),
        "/api/knowledge" => {
            let mut k = knowledge(root)?;
            let st = studio(root)?;
            if method == "GET" {
                return Ok(json_reply(knowledge::snapshot(root, &k, &st)?));
            }
            if method != "POST" {
                return Err("지원하지 않는 작업입니다.".into());
            }
            if q.body.len() > 2 * 1024 * 1024 {
                return Ok(Reply::error(413, "메모 요청은 2MB 이하로 보내 주세요."));
            }
            let b = q.json()?;
            let inputs = if b["notes"].is_array() {
                arr(&b["notes"])
            } else {
                vec![b]
            };
            if inputs.len() > 100 {
                return Err("한 번에 메모 100개 이하만 수집할 수 있습니다.".into());
            }
            let mut captured = vec![];
            let mut duplicates = vec![];
            for input in inputs {
                let (n, d) = capture(&mut k, &input)?;
                if let Some(n) = n {
                    captured.push(n);
                }
                if let Some(d) = d {
                    duplicates.push(d);
                }
            }
            if !captured.is_empty() {
                save_knowledge(root, &k)?;
            }
            Ok(json_reply(
                json!({"captured":captured,"duplicates":duplicates}),
            ))
        }
        "/api/knowledge/topics" => {
            let mut k = knowledge(root)?;
            let b = q.json()?;
            if method == "POST" {
                let t = knowledge::publish(
                    root,
                    &mut k,
                    &studio(root)?,
                    s(&b["noteId"]),
                    b["createNew"] == true,
                )?;
                return Ok(json_reply(json!({"topic":t})));
            }
            if method == "PATCH" {
                let t = knowledge::topic(root, &mut k, &b)?;
                return Ok(json_reply(json!({"topic":t})));
            }
            Err("지원하지 않는 작업입니다.".into())
        }
        "/api/knowledge/reviews" if method == "PATCH" => {
            let mut k = knowledge(root)?;
            Ok(json_reply(knowledge::review(
                root,
                &mut k,
                &studio(root)?,
                &q.json()?,
            )?))
        }
        "/api/knowledge/conflicts" if method == "PATCH" => {
            let mut k = knowledge(root)?;
            Ok(json_reply(
                json!({"conflict":knowledge::conflict(root,&mut k,&q.json()?)?}),
            ))
        }
        "/api/knowledge/revision-trash" => {
            let mut k = knowledge(root)?;
            let b = if method == "GET" { V::Null } else { q.json()? };
            Ok(json_reply(knowledge::trash(root, &mut k, method, &b)?))
        }
        "/api/knowledge/image-asset" | "/api/knowledge/image-note" => assets::image(q),
        "/api/local-search" | "/api/records" | "/api/knowledge/links" => search::handle(q),
        "/api/knowledge/export" => assets::export(q),
        "/api/knowledge/import-folder" => assets::import_folder(q),
        _ => Err("지원하지 않는 작업입니다.".into()),
    }
}
pub fn handle(req: &Request) -> Result<Reply, String> {
    if req.path == "/api/records" && req.method == "POST" && req.json()?["action"] == "synthesize" {
        return search::synthesize(req);
    }
    let _guard = LOCK.lock().map_err(|_| "저장 잠금 오류")?;
    Ok(match dispatch(req) {
        Ok(reply) => reply,
        Err(e) => Reply::error(409, e),
    })
}
