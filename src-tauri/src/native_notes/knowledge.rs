use super::store::*;
use super::studio;
use serde_json::{json, Value as V};
use std::path::Path;

pub(super) fn snapshot(root: &Path, k: &V, st: &V) -> Result<V, String> {
    let mut out = k.clone();
    let mut notes: Vec<V> = list(k, "notes")
        .iter()
        .filter(|n| n["trashedAt"].is_null())
        .map(|n| overlay(n, st))
        .collect();
    notes.sort_by(|a, b| s(&b["createdAt"]).cmp(s(&a["createdAt"])));
    let dead: std::collections::HashSet<String> = list(k, "notes")
        .iter()
        .filter(|n| !n["trashedAt"].is_null())
        .map(|n| s(&n["id"]).to_string())
        .collect();
    out["notes"] = json!(notes);
    out["reviews"] = json!(list(k, "reviews")
        .iter()
        .filter(|r| r["status"] != "pending" || !dead.contains(s(&r["noteId"])))
        .cloned()
        .collect::<Vec<_>>());
    let p = path(root, "knowledge-store.json");
    let t = path(root, "knowledge-revision-trash.json");
    let trash = read(&t, json!({"version":1,"items":[]}))?;
    out["storeInfo"] = json!({"activeBytes":std::fs::metadata(p).map(|m|m.len()).unwrap_or(0),
      "revisionTrashBytes":std::fs::metadata(t).map(|m|m.len()).unwrap_or(0),"revisionTrashCount":list(&trash,"items").len()});
    Ok(out)
}
pub(super) fn publish(
    root: &Path,
    k: &mut V,
    st: &V,
    nid: &str,
    create: bool,
) -> Result<V, String> {
    let i = index(k, "notes", nid)?;
    let note = k["notes"][i].clone();
    if !note["trashedAt"].is_null() {
        return Err("활성 메모를 찾을 수 없습니다.".into());
    }
    if !create {
        if let Some(t) = list(k, "topics")
            .iter()
            .find(|t| list(t, "sourceNoteIds").iter().any(|x| s(x) == nid))
        {
            return Ok(t.clone());
        }
    }
    if list(k, "reviews")
        .iter()
        .any(|r| s(&r["noteId"]) == nid && r["status"] == "pending")
    {
        return Err("검토 대기 제안을 먼저 확인해 주세요.".into());
    }
    let cur = overlay(&note, st);
    let id_ = id();
    let t = now();
    let title = s(&cur["title"]).trim_start_matches('#').trim();
    let mut topic = json!({"id":id_,"slug":slug(title,&id_[..8]),"title":title,"summary":cur["summary"],"bodyMarkdown":cur["rawText"],
      "sourceNoteIds":[nid],"revision":1,"revisions":[],"createdAt":t,"updatedAt":t});
    if !note["provenance"].is_null() {
        topic["provenance"] = note["provenance"].clone();
    }
    let rev = revision(&topic, json!({"editedBy":"user"}));
    push(&mut topic, "revisions", rev)?;
    push(k, "topics", topic.clone())?;
    k["notes"][i]["status"] = json!("integrated");
    k["notes"][i]["updatedAt"] = json!(t);
    k["notes"][i]
        .as_object_mut()
        .ok_or("메모 형식 오류")?
        .remove("error");
    save_knowledge(root, k)?;
    Ok(topic)
}
pub(super) fn topic(root: &Path, k: &mut V, b: &V) -> Result<V, String> {
    let i = index(k, "topics", s(&b["topicId"]))?;
    let mut t = k["topics"][i].clone();
    match s(&b["action"]) {
        "request-review" => {
            let reason = if b["reason"] == "source_changed" {
                "source_changed"
            } else {
                "manual"
            };
            let mut trust = json!({"reviewRequestedAt":now(),"reviewReason":reason});
            if let Some(v) = t["trust"].get("lastReviewedAt") {
                trust["lastReviewedAt"] = v.clone();
            }
            t["trust"] = trust;
        }
        "complete-review" => {
            t["trust"] = json!({"lastReviewedAt":now()});
        }
        "edit" => {
            let u = &b["update"];
            let title = s(&u["title"]).trim();
            let body = s(&u["bodyMarkdown"]);
            let sum = s(&u["summary"]).trim();
            if title.is_empty() || body.trim().is_empty() {
                return Err("제목과 Markdown 본문이 필요합니다.".into());
            }
            if !u["expectedRevision"].is_null() && u["expectedRevision"] != t["revision"] {
                return Err("위키 revision이 변경되었습니다.".into());
            }
            if t["title"] == title && t["summary"] == sum && t["bodyMarkdown"] == body {
                return Err("변경된 내용이 없습니다.".into());
            }
            t["title"] = json!(title);
            t["summary"] = json!(sum);
            t["bodyMarkdown"] = json!(body);
            t["revision"] = json!(t["revision"].as_u64().unwrap_or(1) + 1);
            t["updatedAt"] = json!(now());
            let mut extra = json!({"editedBy":"user"});
            if !s(&u["changeNote"]).is_empty() {
                extra["changeNote"] = json!(s(&u["changeNote"]).trim());
            }
            let rev = revision(&t, extra);
            push(&mut t, "revisions", rev)?;
        }
        _ => {
            let rev = b["revision"]
                .as_u64()
                .ok_or("복원할 revision이 필요합니다.")?;
            if t["revision"].as_u64() != Some(rev) {
                let old = list(&t, "revisions")
                    .iter()
                    .find(|r| r["revision"].as_u64() == Some(rev))
                    .cloned()
                    .ok_or("revision을 찾을 수 없습니다.")?;
                for key in [
                    "title",
                    "summary",
                    "bodyMarkdown",
                    "sourceNoteIds",
                    "provenance",
                ] {
                    if let Some(v) = old.get(key) {
                        t[key] = v.clone();
                    }
                }
                t["revision"] = json!(t["revision"].as_u64().unwrap_or(1) + 1);
                t["updatedAt"] = json!(now());
                let r = revision(&t, json!({"restoredFromRevision":rev}));
                push(&mut t, "revisions", r)?;
            }
        }
    }
    k["topics"][i] = t.clone();
    save_knowledge(root, k)?;
    Ok(t)
}
pub(super) fn review(root: &Path, k: &mut V, st: &V, b: &V) -> Result<V, String> {
    let i = index(k, "reviews", s(&b["reviewId"]))?;
    let mut r = k["reviews"][i].clone();
    if r["status"] != "pending" {
        return Err("이미 처리된 검토 항목입니다.".into());
    }
    let ni = index(k, "notes", s(&r["noteId"]))?;
    let n = k["notes"][ni].clone();
    if !n["trashedAt"].is_null() {
        return Err("원본 메모를 먼저 복원해 주세요.".into());
    }
    if b["update"].is_object() {
        let u = &b["update"];
        for key in ["title", "proposedSummary", "proposedBodyMarkdown"] {
            if let Some(v) = u[key].as_str() {
                if key == "proposedSummary" || !v.trim().is_empty() {
                    r[key] = json!(v.trim());
                }
            }
        }
        k["reviews"][i] = r.clone();
        save_knowledge(root, k)?;
        return Ok(r);
    }
    let decision = s(&b["decision"]);
    if !matches!(decision, "accept" | "reject") {
        return Err("decision이 필요합니다.".into());
    }
    let mut out = json!({});
    let time = now();
    if decision == "accept" {
        if s(&r["sourceVersion"]).is_empty()
            || s(&r["sourceVersion"]) != note_version(&overlay(&n, st))
        {
            return Err(
                "근거 메모가 변경되었거나 비교 기준이 없습니다. 다시 분석해 주세요.".into(),
            );
        }
        let tid = s(&r["topicId"]);
        let existing = if tid.is_empty() {
            None
        } else {
            index(k, "topics", tid).ok()
        };
        if r["kind"] != "create" && existing.is_none() {
            return Err("대상 위키를 찾을 수 없습니다.".into());
        }
        if let Some(j) = existing {
            if k["topics"][j]["revision"] != r["baseRevision"] {
                return Err("대상 revision이 변경되었습니다.".into());
            }
            if r["kind"] == "conflict" {
                let c = json!({"id":id(),"topicId":tid,"noteId":r["noteId"],"reviewId":r["id"],"title":r["title"],
             "summary":if s(&r["conflictSummary"]).is_empty(){r["rationale"].clone()}else{r["conflictSummary"].clone()},
             "sourceClaims":r["sourceClaims"],"status":"open","resolutionNote":"","createdAt":time});
                push(k, "conflicts", c.clone())?;
                out["conflict"] = c;
            } else {
                let mut t = k["topics"][j].clone();
                t["title"] = r["title"].clone();
                t["summary"] = r["proposedSummary"].clone();
                t["bodyMarkdown"] = r["proposedBodyMarkdown"].clone();
                if !list(&t, "sourceNoteIds").iter().any(|x| x == &r["noteId"]) {
                    push(&mut t, "sourceNoteIds", r["noteId"].clone())?;
                }
                if t["provenance"].is_null() && !n["provenance"].is_null() {
                    t["provenance"] = n["provenance"].clone();
                }
                t["revision"] = json!(t["revision"].as_u64().unwrap_or(1) + 1);
                t["updatedAt"] = json!(time);
                let rev = revision(&t, json!({"reviewId":r["id"]}));
                push(&mut t, "revisions", rev)?;
                k["topics"][j] = t.clone();
                out["topic"] = t;
            }
        } else {
            let id_ = id();
            let mut t = json!({"id":id_,"slug":slug(s(&r["title"]),&id_[..8]),"title":r["title"],
          "summary":r["proposedSummary"],"bodyMarkdown":r["proposedBodyMarkdown"],"sourceNoteIds":[r["noteId"]],
          "revision":1,"revisions":[],"createdAt":time,"updatedAt":time});
            if !n["provenance"].is_null() {
                t["provenance"] = n["provenance"].clone();
            }
            let rev = revision(&t, json!({"reviewId":r["id"]}));
            push(&mut t, "revisions", rev)?;
            push(k, "topics", t.clone())?;
            out["topic"] = t;
        }
    }
    r["status"] = json!(if decision == "accept" {
        "accepted"
    } else {
        "rejected"
    });
    r["resolvedAt"] = json!(time);
    k["reviews"][i] = r.clone();
    let nid = s(&r["noteId"]);
    if !list(k, "reviews")
        .iter()
        .any(|x| s(&x["noteId"]) == nid && x["status"] == "pending")
    {
        let accepted = list(k, "reviews")
            .iter()
            .any(|x| s(&x["noteId"]) == nid && x["status"] == "accepted");
        k["notes"][ni]["status"] = json!(if accepted { "integrated" } else { "dismissed" });
        k["notes"][ni]["updatedAt"] = json!(time);
    }
    save_knowledge(root, k)?;
    out["review"] = r;
    let _ = studio::snapshot;
    Ok(out)
}
pub(super) fn conflict(root: &Path, k: &mut V, b: &V) -> Result<V, String> {
    let i = index(k, "conflicts", s(&b["conflictId"]))?;
    if !matches!(s(&b["status"]), "resolved" | "dismissed") {
        return Err("충돌 상태를 확인해 주세요.".into());
    }
    k["conflicts"][i]["status"] = b["status"].clone();
    k["conflicts"][i]["resolutionNote"] = json!(s(&b["resolutionNote"]).trim());
    k["conflicts"][i]["resolvedAt"] = json!(now());
    save_knowledge(root, k)?;
    Ok(k["conflicts"][i].clone())
}
pub(super) fn trash(root: &Path, k: &mut V, method: &str, b: &V) -> Result<V, String> {
    let p = path(root, "knowledge-revision-trash.json");
    let mut tr = read(&p, json!({"version":1,"items":[]}))?;
    if tr["version"] != 1 || !tr["items"].is_array() {
        return Err("revision 휴지통 형식 오류".into());
    }
    if method == "GET" {
        return Ok(tr);
    }
    if method == "POST" {
        let ti = index(k, "topics", s(&b["topicId"]))?;
        let topic = k["topics"][ti].clone();
        let rev = b["revision"].as_u64().ok_or("revision이 필요합니다.")?;
        if topic["revision"].as_u64() == Some(rev) {
            return Err("현재 revision은 휴지통으로 옮길 수 없습니다.".into());
        }
        let old = list(&topic, "revisions")
            .iter()
            .find(|r| r["revision"].as_u64() == Some(rev))
            .cloned()
            .ok_or("revision을 찾을 수 없습니다.")?;
        let existing = list(&tr, "items")
            .iter()
            .find(|r| r["topicId"] == topic["id"] && r["revision"]["revision"] == rev)
            .cloned();
        let item=existing.clone().unwrap_or_else(||json!({"id":id(),"topicId":topic["id"],"topicTitle":topic["title"],"sizeBytes":serde_json::to_vec(&old).unwrap_or_default().len(),"revision":old,"deletedAt":now()}));
        if existing.is_none() {
            push(&mut tr, "items", item.clone())?;
        }
        write(&p, &tr)?;
        k["topics"][ti]["revisions"]
            .as_array_mut()
            .ok_or("revision 형식 오류")?
            .retain(|r| r["revision"].as_u64() != Some(rev));
        save_knowledge(root, k)?;
        return Ok(json!({"item":item}));
    }
    let i = index(&tr, "items", s(&b["trashId"]))?;
    let item = tr["items"][i].clone();
    if method == "PATCH" {
        let j = index(k, "topics", s(&item["topicId"]))?;
        let old = item["revision"].clone();
        if !list(&k["topics"][j], "revisions")
            .iter()
            .any(|r| r["revision"] == old["revision"])
        {
            push(&mut k["topics"][j], "revisions", old.clone())?;
            k["topics"][j]["revisions"]
                .as_array_mut()
                .unwrap()
                .sort_by_key(|r| r["revision"].as_u64().unwrap_or(0));
            save_knowledge(root, k)?;
        }
        tr["items"].as_array_mut().unwrap().remove(i);
        write(&p, &tr)?;
        return Ok(json!({"revision":old}));
    }
    if method == "DELETE" {
        tr["items"].as_array_mut().unwrap().remove(i);
        write(&p, &tr)?;
        return Ok(json!({"ok":true}));
    }
    Err("지원하지 않는 작업입니다.".into())
}
