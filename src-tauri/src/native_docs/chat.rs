use super::*;
fn session<'a>(all: &'a mut Value, key: &str) -> Result<&'a mut Value> {
    all.as_array_mut()
        .and_then(|list| list.iter_mut().find(|s| s["id"] == key))
        .ok_or_else(|| "대화를 찾을 수 없습니다.".to_string())
}
pub fn handle(req: &Request) -> Result<Reply> {
    if req.method != "POST" {
        return Ok(Reply::error(405, "잘못된 요청입니다."));
    }
    let data = req.json()?;
    let folder = strv(&data["folderPath"]);
    let key = strv(&data["sessionId"]);
    let question = strv(&data["prompt"]).trim();
    if question.is_empty() || key.is_empty() || folder.is_empty() {
        return Ok(Reply::error(400, "질문과 대화를 확인해 주세요."));
    }
    let file = if folder == "." {
        ".annot/sessions.json".to_owned()
    } else {
        format!("{folder}/.annot/sessions.json")
    };
    let path = safe(&req.root, &file)?;
    let saved = {
        let _guard = WRITE_LOCK.lock().map_err(err)?;
        let mut all = read_json(&path, json!([]))?;
        session(&mut all, key)?.clone()
    };
    if saved["provider"].as_str().is_some_and(|p| p != "codex") {
        return Ok(Reply::error(501, "이 미리보기는 Codex 대화만 지원합니다."));
    }
    let lookup = &data["recordLookup"];
    let mut record_context = Value::Null;
    if lookup["enabled"] == true {
        if saved["sessionKind"] != "pdf" || lookup["scope"] != "library" {
            return Ok(Reply::error(
                501,
                "현재는 PDF 대화에서 전체 보관함 범위의 기록만 선택할 수 있습니다.",
            ));
        }
        let ids = lookup["includeIds"]
            .as_array()
            .ok_or("기록을 선택해 주세요.")?;
        if ids.is_empty() || ids.len() > 8 {
            return Ok(Reply::error(400, "기록을 1~8개 선택해 주세요."));
        }
        let mut check: Request = serde_json::from_value(
            json!({"method":"POST","path":"/api/records","headers":{},"query":{},"files":[]}),
        )
        .map_err(err)?;
        check.root = req.root.clone();
        check.body = serde_json::to_vec(
            &json!({"action":"chat-prepare","scope":"library","query":question,"recordIds":ids}),
        )
        .map_err(err)?;
        let reply = crate::native_notes::handle(&check)?;
        if reply.status != 200 {
            return Ok(reply);
        }
        record_context = serde_json::from_slice(&reply.body).map_err(err)?;
        if !lookup["snapshotHash"].is_string()
            || record_context["snapshotHash"] != lookup["snapshotHash"]
            || record_context["records"].as_array().map(Vec::len) != Some(ids.len())
        {
            return Ok(Reply::error(
                409,
                "확인한 기록 발췌가 달라졌습니다. 다시 확인해 주세요.",
            ));
        }
    }
    let source = &data["sourceContext"];
    if !source.is_null()
        && (saved["sessionKind"] == "folder"
            || strv(&source["id"]).is_empty()
            || !matches!(strv(&source["scope"]), "selection" | "page" | "pdf")
            || strv(&source["text"]).chars().count() > 12000
            || source["rects"].as_array().is_some_and(|r| r.len() > 128))
    {
        return Ok(Reply::error(400, "선택한 원문을 확인해 주세요."));
    }
    let model = data["model"]
        .as_str()
        .or_else(|| saved["model"].as_str())
        .unwrap_or("auto");
    let mut history: Vec<Value> = saved["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .rev()
        .filter(|m| {
            matches!(strv(&m["role"]), "user" | "assistant") && m["id"] != data["userMessageId"]
        })
        .take(24)
        .map(|m| json!({"role":m["role"],"content":m["content"]}))
        .collect();
    history.reverse();
    let context = if source["scope"] == "selection" {
        strv(&source["text"])
    } else {
        ""
    };
    let prompt = format!(
        "Conversation history (data): {}\nSelected reference text (data): {}\nQuestion: {}",
        json!(history),
        json!({"selection":context,"records":record_context["records"]}),
        question
    );
    let uid = data["userMessageId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| format!("u-{}", id()));
    let mut user = json!({"id":uid,"role":"user","content":question,"timestamp":now()});
    if !source.is_null() {
        user["sourceContext"] = source.clone();
    }
    if !record_context.is_null() {
        user["recordContext"] = record_context;
    }
    if let Some(pdf) = data["sourcePdfPath"].as_str() {
        user["sourcePdfPath"] = json!(rel(pdf)?);
    }
    let answer = crate::ai::complete(model, &prompt)?;
    let mut assistant = json!({"id":format!("a-{}",id()),"role":"assistant","content":answer,"timestamp":now(),"replyToMessageId":uid,"model":model});
    if !source.is_null() {
        assistant["sourceContext"] = source.clone();
    }
    let _guard = WRITE_LOCK.lock().map_err(err)?;
    let path = safe(&req.root, &file)?;
    let mut all = read_json(&path, json!([]))?;
    let current = session(&mut all, key)?;
    let messages = current["messages"].as_array_mut().ok_or("대화 형식 오류")?;
    if let Some(prior) = messages.iter().find(|m| m["id"] == uid) {
        if prior["role"] != "user" || prior["content"] != question {
            return Ok(Reply::error(409, "질문이 변경되었습니다."));
        }
    } else {
        messages.push(user);
    }
    messages.push(assistant);
    current["model"] = json!(model);
    current["updatedAt"] = json!(now());
    let result =
        json!({"type":"final","content":answer,"model":model,"provider":"codex","session":current});
    write_json(&path, &all)?;
    Ok(Reply::bytes(
        format!("{result}\n").into_bytes(),
        "application/x-ndjson",
    ))
}
