use super::*;
fn folder(s: &str) -> Result<String> {
    if s == "." {
        Ok(String::new())
    } else {
        rel(s)
    }
}
fn file(root: &Path, f: &str) -> Result<PathBuf> {
    Ok(safe(root, &folder(f)?)?.join(".annot/sessions.json"))
}
fn list(root: &Path, f: &str) -> Result<Vec<Value>> {
    let v = read_json(&file(root, f)?, json!([]))?;
    v.as_array().cloned().ok_or("세션 파일 형식 오류".into())
}
pub(super) fn save(root: &Path, f: &str, arr: &Vec<Value>) -> Result<()> {
    write_json(&file(root, f)?, &json!(arr))
}
pub(super) fn pdf_sessions(root: &Path, p: &str) -> Result<Value> {
    let f = p.rsplit_once('/').map(|v| v.0).unwrap_or("");
    Ok(json!(list(root, f)?
        .into_iter()
        .filter(|s| s["sessionKind"] == "pdf" && s["pdfPath"] == p)
        .collect::<Vec<_>>()))
}
pub(super) fn remove_pdf(root: &Path, p: &str) -> Result<()> {
    let f = p.rsplit_once('/').map(|v| v.0).unwrap_or("");
    let mut a = list(root, f)?;
    a.retain(|s| !(s["sessionKind"] == "pdf" && s["pdfPath"] == p));
    save(root, f, &a)
}
pub(super) fn restore_pdf(root: &Path, p: &str, v: &Value) -> Result<()> {
    let f = p.rsplit_once('/').map(|v| v.0).unwrap_or("");
    let mut a = list(root, f)?;
    for mut s in v.as_array().cloned().unwrap_or_default() {
        s["folderPath"] = json!(f);
        s["pdfPath"] = json!(p);
        if a.iter().any(|x| x["id"] == s["id"]) {
            s["id"] = json!(id());
        }
        a.push(s);
    }
    save(root, f, &a)
}
pub(super) fn rewrite_pdf(root: &Path, old: &str, new: &str) -> Result<()> {
    let a = pdf_sessions(root, old)?;
    if a.as_array().map(Vec::is_empty).unwrap_or(true) {
        return Ok(());
    }
    let from = old.rsplit_once('/').map(|v| v.0).unwrap_or("");
    let to = new.rsplit_once('/').map(|v| v.0).unwrap_or("");
    if from == to {
        let mut all = list(root, from)?;
        for s in &mut all {
            if s["sessionKind"] == "pdf" && s["pdfPath"] == old {
                s["pdfPath"] = json!(new);
                s["updatedAt"] = json!(now());
            }
        }
        save(root, from, &all)
    } else {
        restore_pdf(root, new, &a)?;
        remove_pdf(root, old)
    }
}
pub(super) fn rewrite_folder(root: &Path, old: &str, new: &str) -> Result<()> {
    fn walk(root: &Path, f: &str, old: &str, new: &str) -> Result<()> {
        let path = file(root, f)?;
        if path.exists() {
            let mut a = list(root, f)?;
            for s in &mut a {
                for key in ["folderPath", "pdfPath"] {
                    if let Some(v) = s.get(key).and_then(Value::as_str) {
                        if v == old || v.starts_with(&format!("{}/", old)) {
                            let n = format!("{}{}", new, &v[old.len()..]);
                            s[key] = json!(n);
                        }
                    }
                }
            }
            save(root, f, &a)?;
        }
        for e in fs::read_dir(safe(root, f)?).map_err(err)? {
            let e = e.map_err(err)?;
            let n = e.file_name().to_string_lossy().into_owned();
            if !n.starts_with('.') && e.file_type().map_err(err)?.is_dir() {
                let c = if f.is_empty() {
                    n
                } else {
                    format!("{}/{}", f, n)
                };
                walk(root, &c, old, new)?;
            }
        }
        Ok(())
    }
    walk(root, new, old, new)
}
pub(super) fn get(root: &Path, f: &str, sid: &str) -> Result<(Vec<Value>, usize)> {
    let a = list(root, f)?;
    let i = a
        .iter()
        .position(|s| s["id"] == sid)
        .ok_or("세션을 찾을 수 없습니다.")?;
    Ok((a, i))
}
fn update(root: &Path, f: &str, sid: &str, mut a: Vec<Value>, i: usize) -> Result<Value> {
    if a[i]["id"] != sid {
        return Err("세션 ID 오류".into());
    }
    a[i]["updatedAt"] = json!(now());
    let s = a[i].clone();
    save(root, f, &a)?;
    Ok(s)
}
pub(super) fn handle(req: &Request) -> Result<Reply> {
    if req.path == "/api/sessions/export" && req.method == "POST" {
        return export_session(&req.root, &body(req)?);
    }
    let root = &req.root;
    let b = body(req)?;
    let q = |k: &str| req.query.get(k).map(String::as_str).unwrap_or("");
    if req.path == "/api/side-chat/requests" && req.method == "GET" {
        return Ok(Reply::json(
            json!({"namespace":hash(root.to_string_lossy().to_ascii_lowercase().as_bytes())}),
        ));
    }
    let f = if req.method == "GET" {
        q("folderPath")
    } else {
        strv(&b["folderPath"])
    };
    let f = if req.path.starts_with("/api/side-chat/") && req.path.ends_with("/requests") {
        "."
    } else {
        f
    };
    if f.is_empty() && !req.query.contains_key("folderPath") && b.get("folderPath").is_none() {
        return Err("folderPath가 필요합니다.".into());
    }
    let v = match req.path.as_str() {
        "/api/sessions" if req.method == "GET" => {
            let a = list(root, f)?;
            if !q("sessionId").is_empty() {
                a.into_iter()
                    .find(|s| s["id"] == q("sessionId"))
                    .ok_or("세션을 찾을 수 없습니다.")?
            } else {
                let mut a = a
                    .into_iter()
                    .filter(|s| {
                        (q("sessionKind").is_empty() || s["sessionKind"] == q("sessionKind"))
                            && (q("pdfPath").is_empty() || s["pdfPath"] == q("pdfPath"))
                            && (q("provider").is_empty() || s["provider"] == q("provider"))
                    })
                    .collect::<Vec<_>>();
                a.sort_by(|a, b| strv(&b["updatedAt"]).cmp(strv(&a["updatedAt"])));
                json!(a)
            }
        }
        "/api/sessions" if req.method == "POST" => {
            let kind = match strv(&b["sessionKind"]) {
                "pdf" => "pdf",
                "sidechat" => "sidechat",
                "library-evidence" => "library-evidence",
                _ => "folder",
            };
            let pdf = strv(&b["pdfPath"]);
            let mut s = json!({"id":id(),"folderPath":folder(f)?,"sessionKind":kind,"provider":if b["provider"]=="claude"{"claude"}else{"codex"},"title":if strv(&b["title"]).is_empty(){if kind=="pdf"{format!("{} 대화",pdf.rsplit('/').next().unwrap_or(pdf).trim_end_matches(".pdf"))}else{"PageDock 연구 대화".into()}}else{strv(&b["title"]).into()},"createdAt":now(),"updatedAt":now(),"messages":[],"turnSummaries":[]});
            if kind == "pdf" {
                if pdf.is_empty() {
                    return Err("PDF 경로가 필요합니다.".into());
                }
                s["pdfPath"] = json!(pdf);
                s["documentId"] = research::ensure_doc(root, pdf)?["id"].clone();
            }
            for k in ["model", "reasoningEffort"] {
                if let Some(x) = b.get(k) {
                    s[k] = x.clone();
                }
            }
            let mut a = list(root, f)?;
            a.push(s.clone());
            save(root, f, &a)?;
            s
        }
        "/api/sessions" if req.method == "PUT" => {
            let sid = strv(&b["id"]);
            let (mut a, i) = get(root, f, sid)?;
            for k in [
                "messages",
                "title",
                "provider",
                "providerSessionId",
                "model",
                "reasoningEffort",
                "turnSummaries",
            ] {
                if let Some(x) = b.get(k) {
                    a[i][k] = x.clone();
                }
            }
            update(root, f, sid, a, i)?
        }
        "/api/side-chat/questions" => {
            let sid = strv(&b["sessionId"]);
            let (mut a, i) = get(root, f, sid)?;
            if a[i]["sessionKind"] != "sidechat" {
                return Err("독립 사이드채팅이 필요합니다.".into());
            }
            let prompt = strv(&b["prompt"]).trim();
            if prompt.is_empty() {
                return Err("질문이 필요합니다.".into());
            }
            let rid = if strv(&b["requestId"]).is_empty() {
                id()
            } else {
                strv(&b["requestId"]).into()
            };
            let msgs = a[i]["messages"].as_array_mut().ok_or("메시지 형식 오류")?;
            let m = if let Some(m) = msgs.iter().find(|m| m["sideChatQuestionRequestId"] == rid) {
                if m["content"] != prompt || m.get("sourceContext") != b.get("sourceContext") {
                    return Ok(Reply::error(409, "같은 요청 ID에 다른 질문이 있습니다."));
                }
                m.clone()
            } else {
                let mut m = json!({"id":format!("u-sidechat-{}",rid),"role":"user","content":prompt,"timestamp":now(),"sideChatQuestionRequestId":rid});
                for k in ["sourceContext", "sourcePdfPath"] {
                    if let Some(x) = b.get(k) {
                        m[k] = x.clone();
                    }
                }
                msgs.push(m.clone());
                m
            };
            let s = update(root, f, sid, a, i)?;
            json!({"session":s,"questionMessage":m})
        }
        "/api/side-chat/reflections" => {
            let sid = strv(&b["sessionId"]);
            let (mut a, i) = get(root, f, sid)?;
            if a[i]["sessionKind"] != "sidechat" {
                return Err("독립 사이드채팅이 필요합니다.".into());
            }
            let text = strv(&b["text"])
                .replace("\r\n", "\n")
                .replace('\r', "\n")
                .trim()
                .to_owned();
            if text.encode_utf16().count() > 4000 {
                return Err("메모가 너무 깁니다.".into());
            }
            let qid = strv(&b["questionMessageId"]);
            let m = a[i]["messages"]
                .as_array_mut()
                .ok_or("메시지 형식 오류")?
                .iter_mut()
                .find(|m| m["id"] == qid && m["role"] == "user")
                .ok_or("질문을 찾을 수 없습니다.")?;
            let refl = if text.is_empty() {
                m.as_object_mut().unwrap().remove("sideChatReflection");
                Value::Null
            } else {
                let r = json!({"text":text,"updatedAt":now()});
                m["sideChatReflection"] = r.clone();
                r
            };
            update(root, f, sid, a, i)?;
            let mut out = json!({"sessionId":sid,"questionMessageId":qid});
            if !refl.is_null() {
                out["reflection"] = refl;
            }
            out
        }
        _ => return Ok(unsupported()),
    };
    Ok(Reply::json(v))
}

fn export_session(root: &Path, b: &Value) -> Result<Reply> {
    let f = strv(&b["folderPath"]);
    let sid = strv(&b["sessionId"]);
    if f.is_empty() || sid.is_empty() {
        return Ok(Reply::error(400, "folderPath and sessionId are required"));
    }
    let (mut all, index) = match get(root, f, sid) {
        Ok(v) => v,
        Err(_) => return Ok(Reply::error(404, "Session not found")),
    };
    let session = &all[index];
    if session["provider"]
        .as_str()
        .is_some_and(|provider| provider != "codex")
    {
        return Ok(Reply::error(
            501,
            "이 미리보기는 Codex 대화 내보내기만 지원합니다.",
        ));
    }
    let messages = session["messages"].as_array().cloned().unwrap_or_default();
    let mut pairs = vec![];
    let mut i = 0;
    while i < messages.len() {
        if messages[i]["role"] == "user" {
            if let Some(offset) = messages[i + 1..]
                .iter()
                .position(|m| m["role"] == "assistant")
            {
                let j = i + 1 + offset;
                pairs.push((messages[i].clone(), messages[j].clone()));
                i = j;
            }
        }
        i += 1;
    }
    let model = b
        .get("model")
        .and_then(Value::as_str)
        .or_else(|| session["model"].as_str())
        .unwrap_or("auto");
    let mut generated = serde_json::Map::new();
    if !pairs.is_empty() && (session["provider"].is_null() || session["provider"] == "codex") {
        let transcript = pairs
            .iter()
            .enumerate()
            .map(|(i, (q, a))| {
                format!(
                    "Turn {}\nQuestion: {}\nAnswer: {}",
                    i + 1,
                    strv(&q["content"]),
                    strv(&a["content"])
                )
            })
            .collect::<Vec<_>>()
            .join("\n\n");
        let prompt=format!("Summarize this chat history turn by turn. Return only a JSON array with turnNumber and answerSummary (1-3 factual sentences). Preserve turn numbers.\n\nTranscript:\n{}",transcript);
        if let Ok(response) = crate::ai::complete(model, &prompt) {
            let raw = response
                .trim()
                .trim_start_matches("~~~json")
                .trim_start_matches("~~~")
                .trim_end_matches("~~~")
                .trim();
            let raw = raw
                .trim_matches(char::from(96))
                .trim()
                .strip_prefix("json")
                .unwrap_or(raw)
                .trim();
            if let Ok(Value::Array(items)) = serde_json::from_str::<Value>(raw) {
                for item in items {
                    if let (Some(n), Some(text)) =
                        (item["turnNumber"].as_u64(), item["answerSummary"].as_str())
                    {
                        if n > 0 && n <= pairs.len() as u64 && !text.trim().is_empty() {
                            generated.insert(n.to_string(), json!(text.trim()));
                        }
                    }
                }
            }
        }
    }
    let mut summaries = vec![];
    for (i, (q, a)) in pairs.iter().enumerate() {
        let answer = strv(&a["content"]).replace('\r', "");
        let first = answer.split("\n\n").next().unwrap_or("").trim();
        let paragraph = if first.is_empty() {
            answer.trim()
        } else {
            first
        };
        let fallback = if paragraph.chars().count() > 260 {
            format!(
                "{}...",
                paragraph.chars().take(257).collect::<String>().trim_end()
            )
        } else {
            paragraph.into()
        };
        let summary = generated
            .get(&(i + 1).to_string())
            .cloned()
            .unwrap_or(json!(fallback));
        summaries.push(json!({"id":id(),"questionMessageId":q["id"],"assistantMessageId":a["id"],"question":strv(&q["content"]).trim(),"answerSummary":summary,"createdAt":now(),"model":format!("{}:{}",session["provider"].as_str().unwrap_or("codex"),model)}));
    }
    let title = if strv(&session["title"]).is_empty() {
        "Session"
    } else {
        strv(&session["title"])
    };
    let tick = char::from(96);
    let source = if !strv(&session["pdfPath"]).is_empty() {
        format!("Source PDF: {0}{1}{0}", tick, strv(&session["pdfPath"]))
    } else {
        format!("Source Folder: {0}{1}{0}", tick, f)
    };
    let mut lines = vec![
        format!("# {} Summaries", title),
        String::new(),
        source,
        format!("Generated: {}", now()),
        String::new(),
    ];
    if summaries.is_empty() {
        lines.push("No saved summaries yet.".into());
    }
    for (i, s) in summaries.iter().enumerate() {
        let question = strv(&s["question"])
            .replace('\r', "")
            .replace("\n>", "\n\\>");
        lines.extend([
            format!("## Turn {}", i + 1),
            String::new(),
            "### User Question".into(),
            String::new(),
            format!("> {}", question),
            String::new(),
            "### Assistant Summary".into(),
            String::new(),
            strv(&s["answerSummary"]).into(),
            String::new(),
        ]);
    }
    let markdown = format!("{}\n", lines.join("\n").trim_end());
    all[index]["turnSummaries"] = json!(summaries);
    all[index]["updatedAt"] = json!(now());
    save(root, f, &all)?;
    Ok(Reply::json(
        json!({"session":all[index],"markdown":markdown}),
    ))
}
