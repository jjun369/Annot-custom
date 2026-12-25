use super::*;

pub(super) fn metadata(root: &Path, path: &str) -> Result<Value> {
    let p = rel(path)?;
    let f = root
        .join(".annot/papers")
        .join(format!("{}.json", &hash(p.as_bytes())[..24]));
    let mut v = read_json(
        &f,
        json!({"version":1,"pdfPath":p,"aiKeywords":[],"personalTags":[],"summaryKo":"","noteMarkdown":"","readingStatus":"unread","rating":0,"importance":0,"updatedAt":"1970-01-01T00:00:00.000Z","translations":[]}),
    )?;
    if let Some(o) = v.as_object_mut() {
        o.insert("pdfPath".into(), json!(p));
    }
    Ok(v)
}
fn meta_file(root: &Path, p: &str) -> Result<PathBuf> {
    Ok(root
        .join(".annot/papers")
        .join(format!("{}.json", &hash(rel(p)?.as_bytes())[..24])))
}
pub(super) fn side(root: &Path, p: &str) -> Result<(PathBuf, Value)> {
    let p = rel(p)?;
    let doc = research::doc_by_path(root, &p)?;
    let did = doc
        .as_ref()
        .map(|d| strv(&d["id"]))
        .filter(|s| !s.is_empty());
    let legacy = root
        .join(".annot/annotations")
        .join(format!("{}.json", &hash(p.as_bytes())[..24]));
    let primary = did
        .map(|s| root.join(".annot/annotations").join(format!("{}.json", s)))
        .unwrap_or_else(|| legacy.clone());
    let fallback = json!({"version":1,"pdfPath":p,"highlights":[]});
    let mut v = if primary.exists() {
        read_json(&primary, fallback)?
    } else {
        read_json(&legacy, fallback)?
    };
    if !v.is_object() {
        return Err("주석 파일 형식이 올바르지 않습니다.".into());
    }
    if let Some(d) = did {
        v["documentId"] = json!(d);
    }
    v["pdfPath"] = json!(p);
    Ok((primary, v))
}
fn name(s: &str) -> Result<String> {
    let s = s.trim();
    if s.is_empty()
        || s == "."
        || s == ".."
        || s.ends_with(['.', ' '])
        || s.chars().any(|c| "<>:\"/\\|?*".contains(c) || c < ' ')
    {
        return Err("이름이 올바르지 않습니다.".into());
    }
    let stem = s.split('.').next().unwrap_or("").to_ascii_uppercase();
    if ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && matches!(stem.as_bytes()[3], b'1'..=b'9'))
    {
        return Err("예약된 이름입니다.".into());
    }
    Ok(s.to_owned())
}
fn join(p: &str, n: &str) -> String {
    if p.is_empty() {
        n.into()
    } else {
        format!("{}/{}", p, n)
    }
}
fn parent(p: &str) -> &str {
    p.rsplit_once('/').map(|x| x.0).unwrap_or("")
}
fn basename(p: &str) -> &str {
    p.rsplit('/').next().unwrap_or(p)
}
fn tree(root: &Path, p: &str) -> Result<Value> {
    let dir = safe(root, p)?;
    let mut folders = vec![];
    let mut pdfs = vec![];
    for e in fs::read_dir(&dir).map_err(err)? {
        let e = e.map_err(err)?;
        let n = e.file_name().to_string_lossy().into_owned();
        if n.starts_with('.') {
            continue;
        }
        let ft = e.file_type().map_err(err)?;
        let child = join(p, &n);
        if ft.is_dir() {
            folders.push((n, child));
        } else if ft.is_file() && n.to_ascii_lowercase().ends_with(".pdf") {
            pdfs.push((n, child));
        }
    }
    folders.sort();
    pdfs.sort();
    let mut children = vec![];
    for (_, c) in folders {
        children.push(tree(root, &c)?);
    }
    for (n, c) in pdfs {
        let d = research::ensure_doc(root, &c)?;
        children.push(json!({"id":format!("document:{}",strv(&d["id"])),"documentId":d["id"],"name":n,"type":"pdf","path":c}));
    }
    let n = if p.is_empty() {
        root.file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    } else {
        basename(p).into()
    };
    Ok(
        json!({"id":if p.is_empty(){"root".into()}else{format!("folder:{}",p)},"name":n,"type":"folder","path":p,"children":children}),
    )
}
fn rename_pdf(root: &Path, old: &str, new: &str) -> Result<Value> {
    let old = rel(old)?;
    let new = rel(new)?;
    let d = research::ensure_doc(root, &old)?;
    let from = safe(root, &old)?;
    let to = safe(root, &new)?;
    if old == new {
        return Ok(
            json!({"id":format!("document:{}",strv(&d["id"])),"documentId":d["id"],"name":basename(&new),"type":"pdf","path":new}),
        );
    }
    if to.exists() {
        return Err("같은 이름의 파일이 있습니다.".into());
    }
    let oldmeta = meta_file(root, &old)?;
    let newmeta = meta_file(root, &new)?;
    let mut m = metadata(root, &old)?;
    m["pdfPath"] = json!(new);
    let (sp, mut sv) = side(root, &old)?;
    sv["pdfPath"] = json!(new);
    fs::rename(&from, &to).map_err(err)?;
    let result = (|| {
        research::change_path(root, &old, &new)?;
        if oldmeta.exists() {
            write_json(&newmeta, &m)?;
            if oldmeta != newmeta {
                fs::remove_file(&oldmeta).map_err(err)?;
            }
        }
        if sp.exists() {
            write_json(&sp, &sv)?;
        }
        sessions::rewrite_pdf(root, &old, &new)?;
        Ok(())
    })();
    if let Err(e) = result {
        let _ = fs::rename(&to, &from);
        let _ = research::change_path(root, &new, &old);
        return Err(e);
    }
    Ok(
        json!({"id":format!("document:{}",strv(&d["id"])),"documentId":d["id"],"name":basename(&new),"type":"pdf","path":new}),
    )
}
fn trash(root: &Path, p: &str, kind: &str) -> Result<()> {
    let p = rel(p)?;
    if p.is_empty() {
        return Err("루트는 삭제할 수 없습니다.".into());
    }
    let src = safe(root, &p)?;
    let tid = id();
    let n = basename(&p);
    let dst = root.join(".annot/trash/items").join(&tid).join(n);
    fs::create_dir_all(dst.parent().unwrap()).map_err(err)?;
    let mut rec = json!({"id":tid,"kind":kind,"name":n,"originalPath":p,"storedPath":dst,"deletedAt":now(),"expiresAt":(chrono::Utc::now()+chrono::Duration::days(30)).to_rfc3339_opts(chrono::SecondsFormat::Millis,true)});
    if kind == "pdf" {
        rec["metadata"] = metadata(root, &p)?;
        rec["sessions"] = sessions::pdf_sessions(root, &p)?;
    }
    let rf = root
        .join(".annot/trash/records")
        .join(format!("{}.json", tid));
    write_json(&rf, &rec)?;
    if let Err(e) = fs::rename(&src, &dst) {
        let _ = fs::remove_file(&rf);
        return Err(err(e));
    }
    if kind == "pdf" {
        let _ = fs::remove_file(meta_file(root, &p)?);
        sessions::remove_pdf(root, &p)?;
    }
    Ok(())
}
fn trash_record(root: &Path, tid: &str) -> Result<(PathBuf, Value)> {
    if Uuid::parse_str(tid).is_err() {
        return Err("잘못된 휴지통 ID입니다.".into());
    }
    let f = root
        .join(".annot/trash/records")
        .join(format!("{}.json", tid));
    let v = read_json(&f, Value::Null)?;
    if v.is_null() {
        return Err("휴지통 항목을 찾을 수 없습니다.".into());
    }
    Ok((f, v))
}
fn trash_handle(root: &Path, req: &Request, b: &Value) -> Result<Value> {
    if req.method == "GET" {
        let dir = root.join(".annot/trash/records");
        let mut out = vec![];
        if dir.exists() {
            for e in fs::read_dir(dir).map_err(err)? {
                let f = e.map_err(err)?.path();
                if f.extension().and_then(|s| s.to_str()) == Some("json") {
                    out.push(read_json(&f, Value::Null)?);
                }
            }
        }
        out.sort_by(|a, b| strv(&b["deletedAt"]).cmp(strv(&a["deletedAt"])));
        return Ok(json!(out));
    }
    let tid = if req.method == "DELETE" {
        req.query.get("id").map(String::as_str).unwrap_or("")
    } else {
        strv(&b["id"])
    };
    let (rf, v) = trash_record(root, tid)?;
    let stored = root
        .join(".annot/trash/items")
        .join(tid)
        .join(name(strv(&v["name"]))?);
    if req.method == "DELETE" {
        if stored.is_dir() {
            fs::remove_dir_all(&stored).map_err(err)?;
        } else {
            fs::remove_file(&stored).map_err(err)?;
        }
        fs::remove_file(rf).map_err(err)?;
        return Ok(json!({"ok":true}));
    }
    let old = rel(strv(&v["originalPath"]))?;
    let mut p = old.clone();
    let mut i = 1;
    while safe(root, &p)?.exists() {
        let path = Path::new(basename(&old));
        let stem = path.file_stem().unwrap_or_default().to_string_lossy();
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| format!(".{}", s))
            .unwrap_or_default();
        p = join(parent(&old), &format!("{}-복원-{}{}", stem, i, ext));
        i += 1;
    }
    let dst = safe(root, &p)?;
    fs::create_dir_all(dst.parent().unwrap()).map_err(err)?;
    fs::rename(&stored, &dst).map_err(err)?;
    if v["kind"] == "pdf" {
        if v["metadata"].is_object() {
            let mut m = v["metadata"].clone();
            m["pdfPath"] = json!(p);
            write_json(&meta_file(root, &p)?, &m)?;
        }
        sessions::restore_pdf(root, &p, &v["sessions"])?;
    }
    fs::remove_file(rf).map_err(err)?;
    Ok(json!({"restoredPath":p}))
}
fn annotation(req: &Request, b: &Value, root: &Path) -> Result<Value> {
    let p = if req.method == "GET" {
        req.query.get("path").map(String::as_str).unwrap_or("")
    } else {
        strv(&b["pdfPath"])
    };
    if p.is_empty() {
        return Err("PDF 경로가 필요합니다.".into());
    }
    let (file, mut v) = side(root, p)?;
    if req.method == "GET" {
        return Ok(
            json!({"highlights":v["highlights"],"embedded":false,"partial":true,"nativeAnnotationsRead":false,"warning":"PDF 원본 주석을 확인하지 못했습니다. PageDock 기록만 표시합니다."}),
        );
    }
    let arr = v["highlights"].as_array_mut().ok_or("주석 형식 오류")?;
    match req.method.as_str() {
        "POST" => {
            for mut h in b["highlights"]
                .as_array()
                .ok_or("highlights required")?
                .clone()
            {
                h["pdfPath"] = json!(p);
                if !v_id_present(&h) {
                    h["id"] = json!(id());
                }
                if let Some(old) = arr.iter_mut().find(|x| x["id"] == h["id"]) {
                    *old = h;
                } else {
                    arr.push(h);
                }
            }
        }
        "PATCH" => {
            for u in b["updates"].as_array().ok_or("updates required")? {
                for h in arr.iter_mut().filter(|h| {
                    h["annotationId"] == u["annotationId"] || h["id"] == u["annotationId"]
                }) {
                    if let Some(o) = u.as_object() {
                        for (k, val) in o {
                            if k != "annotationId" {
                                if val.is_null() {
                                    h.as_object_mut().map(|m| m.remove(k));
                                } else {
                                    h[k] = val.clone();
                                }
                            }
                        }
                    }
                }
            }
        }
        "DELETE" => {
            let ids: Vec<&Value> = ["annotationIds", "highlightIds"]
                .iter()
                .flat_map(|k| b[*k].as_array().into_iter().flatten())
                .collect();
            arr.retain(|h| {
                !ids.iter()
                    .any(|x| **x == h["id"] || **x == h["annotationId"])
            });
        }
        _ => return Err("지원하지 않는 요청입니다.".into()),
    }
    write_json(&file, &v)?;
    Ok(
        json!({"highlights":v["highlights"],"embedded":false,"warning":"주석을 PageDock에 저장했습니다. PDF 원본은 변경하지 않았습니다."}),
    )
}
fn v_id_present(v: &Value) -> bool {
    !strv(&v["id"]).is_empty()
}
fn collection(req: &Request, b: &Value, root: &Path, region: bool) -> Result<Value> {
    let p = if req.method == "GET" {
        req.query.get("path").map(String::as_str).unwrap_or("")
    } else {
        strv(&b["pdfPath"])
    };
    if p.is_empty() {
        return Err("PDF 경로가 필요합니다.".into());
    }
    let (file, mut v) = side(root, p)?;
    let key = if region { "visualRegions" } else { "cards" };
    if !region && !v["study"].is_object() {
        v["study"] = json!({"version":1,"cards":[]});
    }
    let coll = if region {
        &mut v[key]
    } else {
        &mut v["study"][key]
    };
    if !coll.is_array() {
        *coll = json!([]);
    }
    let arr = coll.as_array_mut().unwrap();
    let idkey = if region { "regionId" } else { "cardId" };
    let singular = if region { "region" } else { "card" };
    if req.method == "GET" {
        return Ok(json!({(key):arr}));
    }
    let result = match req.method.as_str() {
        "POST" => {
            let mut item = b.clone();
            let o = item.as_object_mut().ok_or("Invalid body")?;
            o.remove("pdfPath");
            item["id"] = json!(id());
            item["documentId"] = v_null_doc(root, p)?;
            item["createdAt"] = json!(now());
            item["updatedAt"] = json!(now());
            if !region {
                item["reviewCount"] = json!(0);
            }
            arr.push(item.clone());
            json!({(singular):item})
        }
        "PATCH" => {
            let target = strv(&b[idkey]);
            let item = arr
                .iter_mut()
                .find(|x| strv(&x["id"]) == target)
                .ok_or("항목을 찾을 수 없습니다.")?;
            for k in if region {
                vec!["kind", "memo"]
            } else {
                vec!["front", "back", "cloze"]
            } {
                if let Some(val) = b.get(k) {
                    item[k] = val.clone();
                }
            }
            if !region && b["reviewResult"].is_string() {
                item["lastResult"] = b["reviewResult"].clone();
                item["lastReviewedAt"] = json!(now());
                item["reviewCount"] = json!(item["reviewCount"].as_u64().unwrap_or(0) + 1);
            }
            item["updatedAt"] = json!(now());
            json!({(singular):item})
        }
        "PUT" if region => {
            let records = b["regions"].as_array().ok_or("regions required")?;
            let document_id = v_null_doc(root, p)?;
            for record in records {
                let record_id = strv(&record["id"]);
                if record_id.is_empty() || !record["page"].is_u64() || !record["rect"].is_object() {
                    return Err("복원할 영역 기록이 올바르지 않습니다.".into());
                }
                let mut restored = record.clone();
                restored["documentId"] = document_id.clone();
                if let Some(existing) = arr.iter_mut().find(|item| strv(&item["id"]) == record_id) {
                    *existing = restored;
                } else {
                    arr.push(restored);
                }
            }
            json!({(key):arr})
        }
        "DELETE" => {
            let mut targets: Vec<&str> = b[if region { "regionIds" } else { "cardIds" }]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect();
            let single = strv(&b[idkey]);
            if !single.is_empty() {
                targets.push(single);
            }
            if targets.is_empty() {
                return Err("삭제할 항목이 없습니다.".into());
            }
            arr.retain(|x| !targets.iter().any(|target| strv(&x["id"]) == *target));
            json!({(key):arr})
        }
        _ => return Err("지원하지 않는 요청입니다.".into()),
    };
    write_json(&file, &v)?;
    Ok(result)
}
fn v_null_doc(root: &Path, p: &str) -> Result<Value> {
    Ok(research::ensure_doc(root, p)?["id"].clone())
}
pub(super) fn handle(req: &Request) -> Result<Reply> {
    if req.path == "/api/workspace/export" && req.method == "GET" {
        return export_markdown(req);
    }
    let root = &req.root;
    fs::create_dir_all(root).map_err(err)?;
    let b = body(req)?;
    let p = req.path.as_str();
    let method = req.method.as_str();
    let val = match p {
        "/api/workspace/tree" if method == "GET" => tree(root, "")?,
        "/api/workspace/file" if method == "GET" => {
            let f = safe(
                root,
                req.query.get("path").map(String::as_str).unwrap_or(""),
            )?;
            return match fs::read(f) {
                Ok(b) => Ok(Reply::bytes(b, "application/pdf")),
                Err(e) => Ok(Reply::error(404, err(e))),
            };
        }
        "/api/workspace/folders" => match method {
            "POST" => {
                let parent = rel(strv(&b["parentPath"]))?;
                let n = name(strv(&b["name"]))?;
                let p = join(&parent, &n);
                fs::create_dir(safe(root, &p)?).map_err(err)?;
                json!({"id":format!("folder:{}",p),"name":n,"type":"folder","path":p,"children":[]})
            }
            "PATCH" => {
                let old = rel(strv(&b["path"]))?;
                if old.is_empty() {
                    return Err("루트 이름은 변경할 수 없습니다.".into());
                }
                let n = name(strv(&b["name"]))?;
                let new = join(parent(&old), &n);
                let dst = safe(root, &new)?;
                if dst.exists() {
                    return Err("같은 폴더가 있습니다.".into());
                }
                fs::rename(safe(root, &old)?, dst).map_err(err)?;
                research::sync_paths_after_folder(root, &old, &new)?;
                sessions::rewrite_folder(root, &old, &new)?;
                json!({"id":format!("folder:{}",new),"name":n,"type":"folder","path":new,"children":[]})
            }
            "DELETE" => {
                trash(
                    root,
                    req.query.get("path").map(String::as_str).unwrap_or(""),
                    "folder",
                )?;
                json!({"ok":true})
            }
            _ => return Ok(unsupported()),
        },
        "/api/papers" => match method {
            "GET" => json!([]),
            "POST" => {
                let f = req
                    .files
                    .iter()
                    .find(|f| f.field == "file")
                    .ok_or("파일이 필요합니다.")?;
                let n = name(&f.name)?;
                if !n.to_ascii_lowercase().ends_with(".pdf") {
                    return Err("PDF 파일이 필요합니다.".into());
                }
                let digest = hash(&f.data);
                if let Some(d) = research::doc_by_hash(root, &digest)? {
                    let path = strv(&d["currentPath"]);
                    if !path.is_empty() && safe(root, path)?.exists() {
                        return Ok(Reply::json(
                            json!({"id":format!("document:{}",strv(&d["id"])),"documentId":d["id"],"name":basename(path),"type":"pdf","path":path,"duplicate":true}),
                        ));
                    }
                }
                let folder = rel(strv(&b["folderPath"]))?;
                let mut path = join(&folder, &n);
                let mut i = 1;
                while safe(root, &path)?.exists() {
                    let stem = &n[..n.len() - 4];
                    path = join(&folder, &format!("{}-{}.pdf", stem, i));
                    i += 1;
                }
                let dst = safe(root, &path)?;
                if let Some(par) = dst.parent() {
                    fs::create_dir_all(par).map_err(err)?;
                }
                fs::write(dst, &f.data).map_err(err)?;
                let d = research::ensure_doc(root, &path)?;
                json!({"id":format!("document:{}",strv(&d["id"])),"documentId":d["id"],"name":basename(&path),"type":"pdf","path":path})
            }
            "PATCH" => {
                let old = rel(strv(&b["path"]))?;
                let new = if b["action"] == "move" {
                    join(&rel(strv(&b["targetFolderPath"]))?, basename(&old))
                } else {
                    let mut n = name(strv(&b["name"]))?;
                    if !n.to_ascii_lowercase().ends_with(".pdf") {
                        n.push_str(".pdf");
                    }
                    join(parent(&old), &n)
                };
                rename_pdf(root, &old, &new)?
            }
            "DELETE" => {
                trash(
                    root,
                    req.query.get("path").map(String::as_str).unwrap_or(""),
                    "pdf",
                )?;
                json!({"ok":true})
            }
            _ => return Ok(unsupported()),
        },
        "/api/workspace/annotations" => annotation(req, &b, root)?,
        "/api/workspace/study-cards" => collection(req, &b, root, false)?,
        "/api/workspace/visual-regions" => collection(req, &b, root, true)?,
        "/api/library/trash" => trash_handle(root, req, &b)?,
        "/api/library/preferences" => {
            let f = root.join(".annot/settings.json");
            let mut v = read_json(&f, json!({}))?;
            if method == "PATCH" {
                let o = b.as_object().ok_or("Invalid settings")?;
                for (k, x) in o {
                    v[k] = x.clone();
                }
                v["updatedAt"] = json!(now());
                for (k, min, max) in [("chatFontSize", 11, 20), ("chatPanelWidth", 320, 720)] {
                    if let Some(n) = v[k].as_i64() {
                        v[k] = json!(n.clamp(min, max));
                    }
                }
                write_json(&f, &v)?;
            }
            v
        }
        "/api/papers/metadata" if method == "POST" => {
            let mut out = serde_json::Map::new();
            for p in b["paths"].as_array().into_iter().flatten() {
                if !strv(p).is_empty() {
                    out.insert(strv(p).into(), metadata(root, strv(p))?);
                }
            }
            Value::Object(out)
        }
        "/api/papers/metadata" => {
            let path = if method == "GET" {
                req.query.get("path").map(String::as_str).unwrap_or("")
            } else {
                strv(&b["pdfPath"])
            };
            let mut v = metadata(root, path)?;
            if method != "GET" {
                let updates = b
                    .get("updates")
                    .unwrap_or(&b)
                    .as_object()
                    .ok_or("Invalid metadata")?;
                for (k, x) in updates {
                    if k != "pdfPath" && k != "version" {
                        v[k] = x.clone();
                    }
                }
                v["updatedAt"] = json!(now());
                write_json(&meta_file(root, path)?, &v)?;
            }
            v
        }
        "/api/workspace/reader-summary" => {
            let mut m = serde_json::Map::new();
            for path in b["paths"].as_array().into_iter().flatten().take(500) {
                let p = strv(path);
                let md = metadata(root, p)?;
                let (_, s) = side(root, p)?;
                let hs = s["highlights"].as_array().cloned().unwrap_or_default();
                let unresolved = hs
                    .iter()
                    .filter(|h| {
                        h["resolvedAt"].is_null()
                            && (h["type"] == "unknown"
                                || h["studyKind"] == "unclear"
                                || h["studyKind"] == "question")
                    })
                    .count();
                let work = hs
                    .iter()
                    .filter(|h| {
                        ["verify", "discuss", "try"].contains(&strv(&h["workKind"]))
                            && h["workDoneAt"].is_null()
                    })
                    .count();
                m.insert(p.into(),json!({"page":md["readingPosition"]["page"],"unresolvedCount":unresolved,"openWorkCount":work,"lastOpenedAt":md["lastOpenedAt"]}));
            }
            json!({"summaries":m})
        }
        _ => return Ok(unsupported()),
    };
    Ok(Reply::json(val))
}

pub(super) fn save_metadata(root: &Path, p: &str, v: &Value) -> Result<()> {
    write_json(&meta_file(root, p)?, v)
}

fn export_markdown(req: &Request) -> Result<Reply> {
    let p = req
        .query
        .get("path")
        .map(String::as_str)
        .unwrap_or("")
        .trim();
    let format = req
        .query
        .get("format")
        .map(String::as_str)
        .unwrap_or("markdown");
    if p.is_empty() {
        return Ok(Reply::error(400, "path is required"));
    }
    if format != "markdown" && format != "evidence-brief" {
        return Ok(Reply::error(400, "Unsupported export format"));
    }
    let (sidecar_path, sidecar) = side(&req.root, p)?;
    if !sidecar_path.exists()
        && sidecar["highlights"]
            .as_array()
            .map(Vec::is_empty)
            .unwrap_or(true)
    {
        return Ok(Reply::error(
            500,
            "PDF 주석을 확인하지 못해 내보내기를 완료하지 않았습니다.",
        ));
    }
    let highlights = sidecar["highlights"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let mut unique: Vec<Value> = Vec::new();
    for h in highlights {
        let same = unique.iter().position(|old| {
            if !strv(&h["annotationId"]).is_empty() && !strv(&old["annotationId"]).is_empty() {
                return h["annotationId"] == old["annotationId"];
            }
            if !strv(&h["id"]).is_empty() && h["id"] == old["id"] {
                return true;
            }
            h["page"] == old["page"]
                && strv(&h["text"])
                    .trim()
                    .eq_ignore_ascii_case(strv(&old["text"]).trim())
                && h["rects"] == old["rects"]
                && h["position"] == old["position"]
        });
        if let Some(i) = same {
            if let Some(obj) = h.as_object() {
                for (k, v) in obj {
                    if !v.is_null() {
                        unique[i][k] = v.clone();
                    }
                }
            }
        } else {
            unique.push(h);
        }
    }
    let mut highlights = unique;
    highlights.sort_by(|a, b| {
        let page = a["page"]
            .as_i64()
            .unwrap_or(0)
            .cmp(&b["page"].as_i64().unwrap_or(0));
        if page != std::cmp::Ordering::Equal {
            return page;
        }
        let ar = a["rects"]
            .as_array()
            .and_then(|r| r.first())
            .unwrap_or(&a["position"]);
        let br = b["rects"]
            .as_array()
            .and_then(|r| r.first())
            .unwrap_or(&b["position"]);
        let ay = ar["y"].as_f64().unwrap_or(0.0);
        let by = br["y"].as_f64().unwrap_or(0.0);
        if (ay - by).abs() > 0.0005 {
            return ay.total_cmp(&by);
        }
        ar["x"]
            .as_f64()
            .unwrap_or(0.0)
            .total_cmp(&br["x"].as_f64().unwrap_or(0.0))
    });
    fn heading(s: &str) -> String {
        s.split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .replace('#', "\\#")
    }
    fn quote(s: &str) -> String {
        s.replace('\r', "")
            .split('\n')
            .map(|line| {
                line.strip_prefix('>')
                    .map(|rest| format!("\\>{}", rest))
                    .unwrap_or_else(|| line.into())
            })
            .collect::<Vec<_>>()
            .join("\n")
    }
    let title = basename(p);
    let title = if title.to_ascii_lowercase().ends_with(".pdf") {
        &title[..title.len() - 4]
    } else {
        title
    };
    let evidence = format == "evidence-brief";
    let mut lines = vec![
        if evidence {
            format!("# Evidence Brief — {}", title)
        } else {
            format!("# {} Highlights", title)
        },
        String::new(),
        format!("Source PDF: {0}{1}{0}", char::from(96), p),
        format!("Generated: {}", now()),
        String::new(),
    ];
    let sections = if evidence {
        vec!["Findings", "Open Follow-ups", "Completed Follow-ups"]
    } else {
        vec!["Yellow Highlights", "Red Highlights"]
    };
    for (si, section) in sections.iter().enumerate() {
        let selected = highlights
            .iter()
            .filter(|h| {
                if !evidence {
                    return if si == 0 {
                        h["type"] == "important"
                    } else {
                        h["type"] == "unknown"
                    };
                }
                let kind = strv(&h["workKind"]);
                if si == 0 {
                    return kind == "finding";
                }
                if !["verify", "discuss", "try"].contains(&kind) {
                    return false;
                }
                let done = chrono::DateTime::parse_from_rfc3339(strv(&h["workDoneAt"])).is_ok();
                if si == 1 {
                    !done
                } else {
                    done
                }
            })
            .collect::<Vec<_>>();
        lines.push(format!("## {}", section));
        lines.push(String::new());
        if selected.is_empty() {
            lines.push("None.".into());
            lines.push(String::new());
            continue;
        }
        for (i, h) in selected.iter().enumerate() {
            let page = h["page"].as_u64().unwrap_or(1);
            if evidence {
                let kind = strv(&h["workKind"]).to_ascii_uppercase();
                let done = kind != "FINDING"
                    && chrono::DateTime::parse_from_rfc3339(strv(&h["workDoneAt"])).is_ok();
                let prefix = if done { format!("✓ {}", kind) } else { kind };
                let note = heading(strv(&h["note"]));
                let fallback = heading(strv(&h["text"]));
                let fallback = if fallback.chars().count() > 100 {
                    format!("{}...", fallback.chars().take(97).collect::<String>())
                } else {
                    fallback
                };
                let label = if !note.is_empty() {
                    note
                } else if !fallback.is_empty() {
                    fallback
                } else {
                    "원문 근거".into()
                };
                lines.push(format!("### {}. {} — {}", i + 1, prefix, label));
            } else {
                lines.push(format!("### {}. Page {}", i + 1, page));
            }
            lines.push(String::new());
            lines.push(format!("> {}", quote(strv(&h["text"]))));
            if evidence {
                let enc =
                    percent_encoding::utf8_percent_encode(p, percent_encoding::NON_ALPHANUMERIC);
                lines.push(String::new());
                lines.push(format!("[p. {}](/?pdf={}&page={})", page, enc, page));
            } else if !strv(&h["note"]).trim().is_empty() {
                lines.push(String::new());
                lines.push(format!("Memo: {}", strv(&h["note"]).trim()));
            }
            lines.push(String::new());
        }
    }
    let markdown = format!("{}\n", lines.join("\n").trim_end());
    let name = if evidence {
        format!("{}.evidence-brief.md", title)
    } else {
        format!("{}.highlights.md", title)
    };
    let encoded = percent_encoding::utf8_percent_encode(&name, percent_encoding::NON_ALPHANUMERIC)
        .to_string();
    let mut reply = Reply::bytes(markdown.into_bytes(), "text/markdown; charset=utf-8");
    reply.headers.insert(
        "content-disposition".into(),
        format!("attachment; filename=\"{}\"", encoded),
    );
    reply
        .headers
        .insert("cache-control".into(), "no-store".into());
    Ok(reply)
}
