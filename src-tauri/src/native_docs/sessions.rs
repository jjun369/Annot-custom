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
fn items(value: &Value, key: &str) -> Vec<Value> {
    value
        .get(key)
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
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
fn valid_side_chat_source(source: &Value) -> bool {
    let scope = strv(&source["scope"]);
    let page = source["page"].as_u64().is_some_and(|page| page > 0);
    if strv(&source["id"]).trim().is_empty()
        || !matches!(scope, "selection" | "page" | "pdf")
        || source["rects"]
            .as_array()
            .is_some_and(|rects| rects.len() > 128)
    {
        return false;
    }
    match scope {
        "selection" => {
            page && !strv(&source["text"]).trim().is_empty()
                && strv(&source["text"]).chars().count() <= 12_000
                && source["rects"]
                    .as_array()
                    .is_some_and(|rects| !rects.is_empty())
        }
        "page" => page,
        "pdf" => true,
        _ => false,
    }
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
        "/api/sessions/follow-ups/draft" if req.method == "POST" => {
            let sid = strv(&b["sessionId"]);
            let tid = strv(&b["threadId"]);
            let draft = strv(&b["draft"]);
            let owner_id = strv(&b["ownerId"]);
            let action = strv(&b["action"]);
            if sid.is_empty()
                || tid.is_empty()
                || owner_id.chars().count() < 8
                || owner_id.chars().count() > 200
                || !matches!(action, "claim" | "save" | "release")
                || draft.chars().count() > 20_000
            {
                return Ok(Reply::error(400, "질문 초안을 확인해 주세요."));
            }
            let (mut all, index) = get(root, f, sid)?;
            let Some(item) = all[index]["followUpThreads"]
                .as_array_mut()
                .and_then(|threads| threads.iter_mut().find(|t| t["id"] == tid))
            else {
                return Ok(Reply::error(404, "이어진 질문을 찾을 수 없습니다."));
            };
            match action {
                // Claiming the same branch in another WebView transfers edit ownership.
                "claim" => item["draftOwnerId"] = json!(owner_id),
                "save" => {
                    if item["draftOwnerId"] != owner_id {
                        return Ok(Reply::error(
                            409,
                            "이 갈래 초안이 다른 창에서 열렸습니다. 다시 열어 주세요.",
                        ));
                    }
                    item["draft"] = json!(draft);
                }
                "release" => {
                    if item["draftOwnerId"] == owner_id {
                        item.as_object_mut()
                            .ok_or("이어진 질문 형식 오류")?
                            .remove("draftOwnerId");
                    }
                }
                _ => unreachable!(),
            }
            let saved = update(root, f, sid, all, index)?;
            json!({"session":saved})
        }
        "/api/sessions/follow-ups" if req.method == "POST" => {
            let sid = strv(&b["sessionId"]);
            let parent_id = strv(&b["parentMessageId"]);
            let parent_thread_id = strv(&b["parentThreadId"]);
            let quote = strv(&b["quote"]).trim();
            if sid.is_empty()
                || parent_id.is_empty()
                || quote.is_empty()
                || quote.chars().count() > 12_000
            {
                return Ok(Reply::error(400, "인용할 답변을 확인해 주세요."));
            }
            let (mut all, index) = get(root, f, sid)?;
            if !matches!(all[index]["sessionKind"].as_str(), Some("pdf" | "sidechat")) {
                return Ok(Reply::error(
                    400,
                    "PDF 또는 사이드채팅에서만 이어서 질문할 수 있습니다.",
                ));
            }
            let parent = if parent_thread_id.is_empty() {
                items(&all[index], "messages")
                    .iter()
                    .find(|m| m["id"] == parent_id && m["role"] == "assistant")
                    .cloned()
            } else {
                items(&all[index], "followUpThreads")
                    .iter()
                    .find(|t| t["id"] == parent_thread_id)
                    .and_then(|t| {
                        items(t, "messages")
                            .iter()
                            .find(|m| m["id"] == parent_id && m["role"] == "assistant")
                            .cloned()
                    })
            };
            let Some(parent) = parent else {
                return Ok(Reply::error(404, "인용한 답변을 찾을 수 없습니다."));
            };
            let parent_question_id = strv(&parent["replyToMessageId"]);
            if parent_question_id.is_empty() {
                return Ok(Reply::error(400, "답변에 연결된 질문을 찾을 수 없습니다."));
            }
            let parent_source = if !parent["sourceContext"].is_null() {
                parent["sourceContext"].clone()
            } else if parent_thread_id.is_empty() {
                items(&all[index], "messages")
                    .iter()
                    .find(|m| m["id"] == parent_question_id)
                    .map(|m| m["sourceContext"].clone())
                    .unwrap_or(Value::Null)
            } else {
                items(&all[index], "followUpThreads")
                    .iter()
                    .find(|t| t["id"] == parent_thread_id)
                    .and_then(|t| {
                        items(t, "messages")
                            .into_iter()
                            .find(|m| m["id"] == parent_question_id)
                    })
                    .map(|m| m["sourceContext"].clone())
                    .unwrap_or(Value::Null)
            };
            if !parent_source.is_null() && !valid_side_chat_source(&parent_source) {
                return Ok(Reply::error(400, "원문 연결 정보가 올바르지 않습니다."));
            }
            let thread_id = id();
            let mut thread = json!({"id":thread_id,"parentMessageId":parent_id,
                "parentQuestionMessageId":parent_question_id,"quote":quote,"createdAt":now(),"updatedAt":now(),"messages":[]});
            if !parent_thread_id.is_empty() {
                thread["parentThreadId"] = json!(parent_thread_id);
            }
            if !parent_source.is_null() {
                thread["sourceContext"] = parent_source;
            }
            if !all[index]["followUpThreads"].is_array() {
                all[index]["followUpThreads"] = json!([]);
            }
            let threads = all[index]["followUpThreads"]
                .as_array_mut()
                .ok_or("이어진 질문 저장 형식 오류")?;
            if threads.len() >= 500 {
                return Ok(Reply::error(
                    413,
                    "이어진 질문 수가 저장 한도를 넘었습니다.",
                ));
            }
            threads.push(thread.clone());
            let saved = update(root, f, sid, all, index)?;
            json!({"thread":thread,"session":saved})
        }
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
            let source = b.get("sourceContext").filter(|source| !source.is_null());
            if source.is_some_and(|source| !valid_side_chat_source(source)) {
                return Ok(Reply::error(400, "원문 연결 정보가 올바르지 않습니다."));
            }
            let source_pdf_path = match b["sourcePdfPath"]
                .as_str()
                .filter(|path| !path.trim().is_empty())
            {
                Some(path) => Some(rel(path)?),
                None => None,
            };
            let rid = if strv(&b["requestId"]).is_empty() {
                id()
            } else {
                if strv(&b["requestId"]).chars().count() > 200 {
                    return Ok(Reply::error(400, "질문 요청 ID가 너무 깁니다."));
                }
                strv(&b["requestId"]).into()
            };
            let msgs = a[i]["messages"].as_array_mut().ok_or("메시지 형식 오류")?;
            let m = if let Some(m) = msgs.iter().find(|m| m["sideChatQuestionRequestId"] == rid) {
                if m["content"] != prompt
                    || m.get("sourceContext") != source
                    || m["sourcePdfPath"].as_str() != source_pdf_path.as_deref()
                {
                    return Ok(Reply::error(409, "같은 요청 ID에 다른 질문이 있습니다."));
                }
                m.clone()
            } else {
                let mut m = json!({"id":format!("u-sidechat-{}",rid),"role":"user","content":prompt,"timestamp":now(),"sideChatQuestionRequestId":rid});
                if let Some(source) = source {
                    m["sourceContext"] = source.clone();
                }
                if let Some(path) = source_pdf_path {
                    m["sourcePdfPath"] = json!(path);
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
