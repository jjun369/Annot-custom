use super::*;
fn file() -> Result<PathBuf> {
    Ok(config()?.join("mobile-bridge.json"))
}
fn settings() -> Result<Value> {
    read_json(
        &file()?,
        json!({"version":1,"shelfDocumentIds":[],"shelfTopicIds":[],"shelfNoteIds":[],"autoPublishEnabled":false,"mobileExportDirty":false,"mobileExportRevision":0}),
    )
}
fn info(root: &Path, s: &Value) -> Result<Value> {
    let docs = research::all_docs(root)?;
    let mut shelf = vec![];
    for d in s["shelfDocumentIds"].as_array().into_iter().flatten() {
        let doc = docs.iter().find(|x| x["id"] == *d);
        shelf.push(json!({"documentId":d,"title":doc.map(|x|x["displayTitle"].clone()).unwrap_or(json!("원본을 찾을 수 없는 문서")),"path":doc.map(|x|x["currentPath"].clone()),"missing":doc.map(|x|x["missing"]==true || x["currentPath"].is_null()).unwrap_or(true)}));
    }
    let mut out = json!({"shelf":shelf,"knowledgeShelf":[],"conflict":false,"autoPublishEnabled":s["autoPublishEnabled"],"dirty":s["mobileExportDirty"],"status":if s["mobileExportDirty"]==true{"manual-required"}else{"up-to-date"}});
    if !s["bridgeRoot"].is_null() {
        out["bridgeRoot"] = s["bridgeRoot"].clone();
    }
    Ok(out)
}
pub(super) fn handle(req: &Request) -> Result<Reply> {
    let b = body(req)?;
    let q = |k: &str| req.query.get(k).map(String::as_str).unwrap_or("");
    let mut s = settings()?;
    let mut changed = false;
    let mut added = false;
    let mut did = String::new();
    match req.path.as_str() {
        "/api/mobile-bridge" if req.method == "GET" => {
            return Ok(Reply::json(info(&req.root, &s)?))
        }
        "/api/mobile-bridge" if req.method == "PATCH" => {
            if let Some(v) = b.get("bridgeRoot") {
                if !v.is_null() && !Path::new(strv(v)).is_absolute() {
                    return Err("연결 폴더는 전체 경로여야 합니다.".into());
                }
                s["bridgeRoot"] = v.clone();
                changed = true;
            }
            if let Some(v) = b.get("autoPublishEnabled") {
                if !v.is_boolean() {
                    return Err("자동 발행 설정 오류".into());
                }
                if v == true {
                    return Ok(Reply::error(
                        501,
                        "자동 모바일 발행은 아직 지원하지 않습니다.",
                    ));
                }
                s["autoPublishEnabled"] = v.clone();
            }
        }
        "/api/mobile-bridge/shelf" => {
            let docs = research::all_docs(&req.root)?;
            did = if req.method == "POST" {
                let p = rel(strv(&b["pdfPath"]))?;
                docs.iter()
                    .find(|d| d["currentPath"] == p)
                    .map(|d| strv(&d["id"]).to_owned())
                    .ok_or("등록된 PDF가 필요합니다.")?
            } else {
                q("documentId").into()
            };
            let arr = s["shelfDocumentIds"]
                .as_array_mut()
                .ok_or("보관함 형식 오류")?;
            if req.method == "POST" {
                if !arr.iter().any(|x| x == &did) {
                    arr.push(json!(did));
                    added = true;
                    changed = true;
                }
            } else if req.method == "DELETE" {
                let old = arr.len();
                arr.retain(|x| x != &did);
                changed = old != arr.len();
            } else {
                return Ok(unsupported());
            }
        }
        _ => return Ok(unsupported()),
    }
    if changed {
        s["mobileExportDirty"] = json!(true);
        s["mobileExportDirtyAt"] = json!(now());
        s["mobileExportRevision"] = json!(s["mobileExportRevision"].as_u64().unwrap_or(0) + 1);
        s["updatedAt"] = json!(now());
        write_json(&file()?, &s)?;
    }
    let bridge = info(&req.root, &s)?;
    if req.path == "/api/mobile-bridge/shelf" && req.method == "POST" {
        Ok(Reply::json(
            json!({"documentId":did,"added":added,"bridge":bridge}),
        ))
    } else {
        Ok(Reply::json(bridge))
    }
}
