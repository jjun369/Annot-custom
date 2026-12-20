use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};
use tauri::{
    ipc::{InvokeBody, Response},
    Manager, WebviewWindow,
};
pub struct Library(pub PathBuf);
pub fn library(config: &Path, documents: &Path) -> PathBuf {
    let configured = std::fs::read(config.join("config.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|v| v["workspaceRoot"].as_str().map(PathBuf::from));
    std::env::var_os("PAGEDOCK_ROOT")
        .map(PathBuf::from)
        .or(configured)
        .filter(|path| path.is_absolute())
        .unwrap_or_else(|| documents.join("PageDock Native Preview"))
}
#[derive(Deserialize)]
pub struct Upload {
    pub field: String,
    pub name: String,
    pub mime: String,
    #[serde(skip)]
    pub data: Vec<u8>,
    #[serde(default)]
    pub size: usize,
}
#[derive(Deserialize)]
pub struct Request {
    pub method: String,
    pub path: String,
    pub query: HashMap<String, String>,
    pub headers: HashMap<String, String>,
    pub files: Vec<Upload>,
    #[serde(skip)]
    pub body: Vec<u8>,
    #[serde(skip)]
    pub root: PathBuf,
    #[serde(default)]
    pub size: usize,
}
impl Request {
    pub fn json(&self) -> Result<Value, String> {
        serde_json::from_slice(&self.body).map_err(|_| "요청 형식이 올바르지 않습니다.".into())
    }
    fn decode(data: &[u8], root: PathBuf) -> Result<Self, String> {
        let split = data
            .iter()
            .position(|b| *b == 10)
            .ok_or("Missing metadata")?;
        let mut req: Self =
            serde_json::from_slice(&data[..split]).map_err(|_| "Invalid metadata")?;
        let mut rest = &data[split + 1..];
        let mut take = |size: usize| -> Result<Vec<u8>, String> {
            let (part, remaining) = rest.split_at_checked(size).ok_or("Invalid size")?;
            rest = remaining;
            Ok(part.to_vec())
        };
        req.body = take(req.size)?;
        for file in &mut req.files {
            file.data = take(file.size)?;
        }
        if !rest.is_empty() || !req.path.starts_with("/api/") {
            return Err("Invalid request".into());
        }
        req.root = root;
        Ok(req)
    }
}
pub struct Reply {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body: Vec<u8>,
}
impl Reply {
    pub fn json(value: Value) -> Self {
        Self::bytes(
            value.to_string().into_bytes(),
            "application/json; charset=utf-8",
        )
    }
    pub fn error(status: u16, message: impl Into<String>) -> Self {
        Self {
            status,
            ..Self::json(json!({"error":message.into()}))
        }
    }
    pub fn bytes(data: Vec<u8>, mime: &str) -> Self {
        Self {
            status: 200,
            headers: HashMap::from([("content-type".into(), mime.into())]),
            body: data,
        }
    }
    fn encode(self) -> Response {
        let mut data = json!({"status":self.status,"headers":self.headers})
            .to_string()
            .into_bytes();
        data.push(10);
        data.extend(self.body);
        Response::new(data)
    }
}
fn dispatch(req: &Request) -> Result<Reply, String> {
    if req.path == "/api/sources-studio/proposal" {
        return crate::native_notes::processing::proposal(req);
    }
    if matches!(
        req.path.as_str(),
        "/api/knowledge/auth" | "/api/knowledge/models" | "/api/knowledge/process"
    ) {
        return crate::native_notes::processing::handle(req);
    }
    match req.path.split('/').nth(2).unwrap_or_default() {
        "auth" | "providers" | "models" => crate::ai::handle(req),
        "runtime" | "health" | "display-preferences" => crate::runtime::handle(req),
        "knowledge" | "notes" | "sources-studio" | "local-search" | "records" | "record-trash" => {
            crate::native_notes::handle(req)
        }
        _ => crate::native_docs::handle(req),
    }
}
#[tauri::command]
pub async fn native_request(
    window: WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<Response, String> {
    if window
        .url()
        .map_err(|_| "Window unavailable")?
        .origin()
        .ascii_serialization()
        != "http://tauri.localhost"
    {
        return Err("Invalid origin".into());
    }
    let InvokeBody::Raw(data) = request.body() else {
        return Err("Expected binary request".into());
    };
    let req = Request::decode(data, window.state::<Library>().0.clone())?;
    if req.path == "/api/smoke-finish" && std::env::args().any(|a| a == "--native-smoke-test") {
        let status = if req.query.get("result").is_some_and(|s| s == "ok") {
            0
        } else {
            2
        };
        let _ = std::fs::write(req.root.join("smoke-status.json"), &req.body);
        window.app_handle().exit(status);
        return Ok(Reply::json(json!({})).encode());
    }
    tauri::async_runtime::spawn_blocking(move || {
        dispatch(&req)
            .unwrap_or_else(|message| Reply::error(500, message))
            .encode()
    })
    .await
    .map_err(|_| "요청을 처리하지 못했습니다.".into())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn framed_upload() {
        let req=Request::decode(b"{\"path\":\"/api/notes\",\"method\":\"POST\",\"query\":{},\"headers\":{},\"size\":2,\"files\":[{\"field\":\"image\",\"name\":\"a\",\"mime\":\"image/png\",\"size\":3}]}\n{}\x00\xff\n",PathBuf::new()).unwrap();
        assert_eq!(req.files[0].data, [0, 255, 10]);
        assert_eq!(req.json().unwrap(), json!({}));
    }
}

#[cfg(test)]
mod persistence_tests {
    use super::*;
    fn call(
        root: &Path,
        method: &str,
        path: &str,
        body: Value,
        query: HashMap<String, String>,
    ) -> Value {
        let mut req: Request = serde_json::from_value(
            json!({"method":method,"path":path,"query":query,"headers":{},"files":[]}),
        )
        .unwrap();
        req.root = root.to_path_buf();
        req.body = serde_json::to_vec(&body).unwrap();
        let reply = dispatch(&req).unwrap();
        assert_eq!(
            reply.status,
            200,
            "{}",
            String::from_utf8_lossy(&reply.body)
        );
        serde_json::from_slice(&reply.body).unwrap()
    }
    #[test]
    fn save_edit_reopen_note() {
        let root = std::env::temp_dir().join(format!("pagedock-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let first = call(
            &root,
            "POST",
            "/api/notes",
            json!({"action":"save","id":"native-test-001","title":"테스트","text":"first","tags":[]}),
            HashMap::new(),
        );
        let item = &first["source"];
        let id = item["recordId"].as_str().unwrap();
        call(
            &root,
            "POST",
            "/api/notes",
            json!({"action":"save","id":"native-test-002","noteId":id,"title":"수정","text":"edited","tags":[],"expectedUpdatedAt":item["updatedAt"]}),
            HashMap::new(),
        );
        let detail = call(
            &root,
            "GET",
            "/api/notes",
            Value::Null,
            HashMap::from([("id".into(), id.into())]),
        );
        assert_eq!(detail["note"]["rawText"], "edited");
        assert_eq!(detail["note"]["title"], "수정");
        std::fs::remove_dir_all(root).unwrap();
    }
}
