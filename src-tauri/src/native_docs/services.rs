use super::*;
mod backup;
mod mobile;
mod office;
fn config() -> Result<PathBuf> {
    std::env::var_os("PAGEDOCK_CONFIG_DIR")
        .map(PathBuf::from)
        .ok_or("설정 경로 오류".into())
}
pub(super) fn export_backup_file(
    root: &Path,
    destination: &Path,
    include_pdfs: bool,
) -> Result<Value> {
    backup::export_backup_file(root, destination, include_pdfs)
}
pub(super) fn inspect_backup_file(source: &Path) -> Result<Value> {
    backup::inspect_backup_file(source)
}
pub(super) fn import_backup_file(
    root: &Path,
    source: &Path,
    confirmed: bool,
    version: u64,
    digest: &str,
) -> Result<Value> {
    backup::import_backup_file(root, source, confirmed, version, digest)
}
pub(super) fn handle(req: &Request) -> Result<Reply> {
    if req.path == "/api/office" {
        return office::handle(req);
    }
    if req.path.starts_with("/api/mobile-bridge") {
        return mobile::handle(req);
    }
    let b = body(req)?;
    if req.method == "POST"
        && matches!(
            req.path.as_str(),
            "/api/papers/analyze" | "/api/papers/translations"
        )
        && b["provider"]
            .as_str()
            .is_some_and(|provider| provider != "codex")
    {
        return Ok(Reply::error(501, "이 미리보기는 Codex만 지원합니다."));
    }
    let q = |k: &str| req.query.get(k).map(String::as_str).unwrap_or("");
    match req.path.as_str() {
        "/api/library/backup" | "/api/library/import" => return backup::handle(req),
        "/api/library/info" => {
            if req.method == "PATCH" {
                let p = PathBuf::from(strv(&b["root"]));
                if !p.is_absolute() {
                    return Err("전체 경로가 필요합니다.".into());
                }
                fs::create_dir_all(&p).map_err(err)?;
                write_json(&config()?.join("config.json"), &json!({"workspaceRoot":p}))?;
                return Ok(Reply::json(json!({"ok":true,"restartRequired":true})));
            }
            let mut latest = Value::Null;
            let dir = req.root.join(".annot/backups");
            if dir.exists() {
                let mut arr = vec![];
                for e in fs::read_dir(dir).map_err(err)? {
                    let e = e.map_err(err)?;
                    if e.path().extension().and_then(|s| s.to_str()) == Some("zip") {
                        let st = e.metadata().map_err(err)?;
                        let ms = st.modified().map_err(err)?;
                        let dt: chrono::DateTime<chrono::Utc> = ms.into();
                        arr.push((ms,json!({"fileName":e.file_name().to_string_lossy(),"size":st.len(),"modifiedAt":dt.to_rfc3339()})));
                    }
                }
                arr.sort_by_key(|x| std::cmp::Reverse(x.0));
                if let Some((_, v)) = arr.first() {
                    latest = v.clone();
                }
            }
            return Ok(Reply::json(
                json!({"root":req.root,"oneDriveLikely":req.root.to_string_lossy().to_ascii_lowercase().contains("onedrive"),"backupRetention":3,"libraryExists":true,"latestBackup":latest}),
            ));
        }
        "/api/papers/search" => {
            let query = q("q").to_lowercase();
            let mut results = vec![];
            if query.len() >= 2 {
                fn walk(root: &Path, dir: &Path, query: &str, out: &mut Vec<Value>) -> Result<()> {
                    for e in fs::read_dir(dir).map_err(err)? {
                        let e = e.map_err(err)?;
                        let n = e.file_name().to_string_lossy().into_owned();
                        if n.starts_with('.') {
                            continue;
                        }
                        let ft = e.file_type().map_err(err)?;
                        if ft.is_dir() {
                            walk(root, &e.path(), query, out)?;
                        } else if ft.is_file() && n.to_ascii_lowercase().ends_with(".pdf") {
                            let p = e
                                .path()
                                .strip_prefix(root)
                                .map_err(err)?
                                .to_string_lossy()
                                .replace('\\', "/");
                            let m = workspace::metadata(root, &p)?;
                            let fields = [
                                ("파일명", n.clone()),
                                ("경로", p.clone()),
                                ("AI 키워드", m["aiKeywords"].to_string()),
                                ("개인 태그", m["personalTags"].to_string()),
                                ("AI 요약", strv(&m["summaryKo"]).into()),
                                ("개인 메모", strv(&m["noteMarkdown"]).into()),
                            ];
                            let matches = fields
                                .iter()
                                .filter(|(_, v)| v.to_lowercase().contains(query))
                                .map(|(k, _)| *k)
                                .collect::<Vec<_>>();
                            if !matches.is_empty() {
                                let d = research::ensure_doc(root, &p)?;
                                out.push(json!({"pdf":{"id":format!("document:{}",strv(&d["id"])),"documentId":d["id"],"name":n,"type":"pdf","path":p},"metadata":m,"matches":matches}));
                            }
                        }
                    }
                    Ok(())
                }
                walk(&req.root, &req.root, &query, &mut results)?;
                results.truncate(50);
            }
            return Ok(Reply::json(json!({"results":results})));
        }
        "/api/papers/translations" => {
            if req.method == "POST" {
                let kind = strv(&b["kind"]);
                if kind != "selection" {
                    return Ok(unsupported());
                }
                let text = strv(&b["sourceText"]).trim();
                if text.is_empty() {
                    return Err("원문이 필요합니다.".into());
                }
                let tr = crate::ai::complete(
                    strv(&b["model"]),
                    &format!(
                        "다음 원문을 정확한 한국어로 번역하세요. 번역문만 출력하세요.\n{}",
                        text
                    ),
                )?;
                return Ok(Reply::json(
                    json!({"kind":kind,"title":"선택 영역 번역","sourceMarkdown":text,"translatedMarkdown":tr,"bilingualMarkdown":format!("## 원문\n\n{}\n\n## 번역\n\n{}",text,tr),"model":b["model"]}),
                ));
            }
            let p = if req.method == "DELETE" {
                q("path")
            } else {
                strv(&b["pdfPath"])
            };
            let mut m = workspace::metadata(&req.root, p)?;
            let a = m["translations"].as_array_mut().ok_or("번역 형식 오류")?;
            if req.method == "PUT" {
                let mut t = b["translation"].clone();
                if !t.is_object() || strv(&t["bilingualMarkdown"]).is_empty() {
                    return Err("번역이 필요합니다.".into());
                }
                t["id"] = json!(id());
                t["createdAt"] = json!(now());
                a.push(t);
            } else if req.method == "DELETE" {
                a.retain(|t| t["id"] != q("id"));
            } else {
                return Ok(unsupported());
            }
            m["updatedAt"] = json!(now());
            workspace::save_metadata(&req.root, p, &m)?;
            return Ok(Reply::json(m));
        }
        "/api/papers/analyze" => {
            let p = strv(&b["pdfPath"]);
            let file = safe(&req.root, p)?;
            let text = pdf_extract::extract_text(&file).map_err(err)?;
            let excerpt: String = text.chars().take(24000).collect();
            let out=crate::ai::complete(strv(&b["model"]),&format!("논문을 한국어로 요약하고 키워드를 제시하세요. JSON 객체 {{\"summaryKo\":\"...\",\"aiKeywords\":[\"...\"]}} 형식만 출력하세요.\n{}",excerpt))?;
            let data: Value = serde_json::from_str(out.trim().trim_start_matches("^[").trim())
                .map_err(|_| "분석 결과 형식 오류")?;
            let mut m = workspace::metadata(&req.root, p)?;
            for k in ["summaryKo", "aiKeywords"] {
                if let Some(x) = data.get(k) {
                    m[k] = x.clone();
                }
            }
            m["analyzedAt"] = json!(now());
            m["updatedAt"] = json!(now());
            workspace::save_metadata(&req.root, p, &m)?;
            return Ok(Reply::json(m));
        }
        _ => {}
    }
    Ok(unsupported())
}
