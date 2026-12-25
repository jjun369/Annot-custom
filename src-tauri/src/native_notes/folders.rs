use super::store::*;
use serde_json::{json, Value as V};
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;

const MAX_FOLDERS: usize = 500;
const MAX_DEPTH: usize = 8;

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 100
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn name_key(name: &str) -> String {
    name.nfkc()
        .flat_map(char::to_lowercase)
        .collect::<String>()
        .trim()
        .to_string()
}

fn checked_name(v: &V) -> Result<String, String> {
    let name: String = v
        .as_str()
        .ok_or("폴더 이름을 입력해 주세요.")?
        .trim()
        .nfc()
        .collect();
    if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
        return Err("폴더 이름은 1~80자로 입력해 주세요.".into());
    }
    Ok(name)
}

// FormData represents an empty optional folder as an empty string.
pub(super) fn requested_id(v: &V, key: &str) -> Result<Option<String>, String> {
    match v.get(key) {
        None | Some(V::Null) => Ok(None),
        Some(V::String(id)) if id.is_empty() => Ok(None),
        Some(V::String(id)) if valid_id(id) => Ok(Some(id.clone())),
        _ => Err("폴더 식별자가 올바르지 않습니다.".into()),
    }
}

fn required_parent(v: &V) -> Result<Option<String>, String> {
    if v.get("parentId").is_none() {
        return Err("상위 폴더를 지정해 주세요.".into());
    }
    requested_id(v, "parentId")
}

pub(super) fn snapshot(k: &V) -> Result<Vec<V>, String> {
    let folders = match k.get("noteFolders") {
        None => vec![],
        Some(V::Array(items)) => items.clone(),
        _ => return Err("폴더 저장 형식이 올바르지 않습니다. 원본은 보존했습니다.".into()),
    };
    if folders.len() > MAX_FOLDERS {
        return Err("폴더 보관 한도를 넘었습니다.".into());
    }
    let mut parents: HashMap<&str, Option<&str>> = HashMap::new();
    let mut names = HashSet::new();
    for f in &folders {
        let id = s(&f["id"]);
        if !valid_id(id) || parents.contains_key(id) {
            return Err("폴더 식별자가 올바르지 않습니다.".into());
        }
        let parent = match f.get("parentId") {
            Some(V::Null) => None,
            Some(V::String(id)) if valid_id(id) => Some(id.as_str()),
            _ => return Err("상위 폴더 형식이 올바르지 않습니다.".into()),
        };
        let name = checked_name(&f["name"])?;
        if !names.insert((parent, name_key(&name))) {
            return Err("같은 위치에 동일한 이름의 폴더가 있습니다.".into());
        }
        parents.insert(id, parent);
    }
    for id in parents.keys() {
        let mut cursor = Some(*id);
        let mut depth = 0;
        while let Some(current) = cursor {
            depth += 1;
            if depth > MAX_DEPTH {
                return Err("폴더 순환 또는 깊이 한도 오류입니다.".into());
            }
            cursor = *parents
                .get(current)
                .ok_or("상위 폴더를 찾을 수 없습니다.")?;
        }
    }
    for n in list(k, "notes") {
        if let Some(id) = requested_id(n, "folderId")? {
            if !parents.contains_key(id.as_str()) {
                return Err("메모의 폴더를 찾을 수 없습니다. 원본은 보존했습니다.".into());
            }
        }
    }
    Ok(folders)
}

pub(super) fn read_projection(k: &V) -> (Vec<V>, Option<String>) {
    match snapshot(k) {
        Ok(folders) => (folders, None),
        Err(_) => (vec![], Some("폴더 정보를 읽을 수 없어 메모를 전체 목록에 표시합니다. 원본을 보존했으며 폴더 변경은 중지했습니다.".into())),
    }
}

pub(super) fn checked_id(k: &V, v: &V, key: &str) -> Result<Option<String>, String> {
    let id = requested_id(v, key)?;
    if let Some(id) = &id {
        if !snapshot(k)?.iter().any(|f| s(&f["id"]) == id) {
            return Err("폴더가 변경되었거나 삭제되었습니다. 다시 선택해 주세요.".into());
        }
    }
    Ok(id)
}

fn folder_index(folders: &[V], id: &str) -> Result<usize, String> {
    if !valid_id(id) {
        return Err("폴더 식별자가 올바르지 않습니다.".into());
    }
    folders
        .iter()
        .position(|f| s(&f["id"]) == id)
        .ok_or_else(|| "폴더가 변경되었거나 삭제되었습니다. 다시 불러와 주세요.".into())
}

pub(super) fn mutate(k: &mut V, b: &V) -> Result<(V, bool), String> {
    let mut folders = snapshot(k)?;
    let mut next = k.clone();
    let mut created = None;
    match s(&b["action"]) {
        "create" => {
            if folders.len() >= MAX_FOLDERS {
                return Err("폴더 보관 한도를 넘었습니다.".into());
            }
            let name = checked_name(&b["name"])?;
            let parent = required_parent(b)?;
            if let Some(id) = &parent {
                folder_index(&folders, id)?;
            }
            let folder = json!({"id":id(),"name":name,"parentId":parent});
            folders.push(folder.clone());
            created = Some(folder);
        }
        "rename" => {
            let i = folder_index(&folders, s(&b["id"]))?;
            folders[i]["name"] = json!(checked_name(&b["name"])?);
        }
        "move" => {
            let i = folder_index(&folders, s(&b["id"]))?;
            let parent = required_parent(b)?;
            if let Some(id) = &parent {
                folder_index(&folders, id)?;
            }
            folders[i]["parentId"] = json!(parent);
        }
        "delete" => {
            let i = folder_index(&folders, s(&b["id"]))?;
            let removed = folders.remove(i);
            let id = s(&removed["id"]);
            let parent = removed["parentId"].clone();
            for f in &mut folders {
                if f["parentId"] == id {
                    f["parentId"] = parent.clone();
                }
            }
            if let Some(notes) = next["notes"].as_array_mut() {
                for n in notes {
                    if n["folderId"] == id {
                        n["folderId"] = parent.clone();
                    }
                }
            }
        }
        "assign" => {
            if b.get("folderId").is_none() {
                return Err("대상 폴더를 지정해 주세요.".into());
            }
            let folder = checked_id(k, b, "folderId")?;
            let ids = b["noteIds"].as_array().ok_or("메모를 선택해 주세요.")?;
            if ids.is_empty() || ids.len() > 1000 {
                return Err("메모 선택 한도를 확인해 주세요.".into());
            }
            let mut seen = HashSet::new();
            for id in ids {
                let id = id
                    .as_str()
                    .filter(|id| valid_id(id))
                    .ok_or("메모 식별자가 올바르지 않습니다.")?;
                if !seen.insert(id) {
                    return Err("중복된 메모 식별자입니다.".into());
                }
                let i = index(&next, "notes", id)?;
                if !next["notes"][i]["trashedAt"].is_null() {
                    return Err("휴지통의 메모를 먼저 복원해 주세요.".into());
                }
                next["notes"][i]["folderId"] = json!(folder);
            }
        }
        _ => return Err("폴더 작업을 확인해 주세요.".into()),
    }
    next["noteFolders"] = json!(folders);
    // Validate the entire proposed tree before changing the caller's copy.
    snapshot(&next)?;
    let changed = *k != next;
    *k = next;
    let mut result = json!({"folders":folders});
    if let Some(folder) = created {
        result["folder"] = folder;
    }
    Ok((result, changed))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Request;
    use std::{collections::HashMap, fs, path::PathBuf};

    struct TempRoot(PathBuf);
    impl TempRoot {
        fn new() -> Self {
            let p = std::env::temp_dir().join(format!("pagedock-folders-test-{}", id()));
            fs::create_dir(&p).unwrap();
            Self(p)
        }
    }
    impl Drop for TempRoot {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn request(root: &TempRoot, method: &str, path: &str, body: V, id: Option<&str>) -> (u16, V) {
        let q = Request {
            method: method.into(),
            path: path.into(),
            query: id
                .map(|id| HashMap::from([("id".into(), id.into())]))
                .unwrap_or_default(),
            headers: HashMap::new(),
            files: vec![],
            body: serde_json::to_vec(&body).unwrap(),
            root: root.0.clone(),
            size: 0,
        };
        let reply = super::super::handle(&q).unwrap();
        (reply.status, serde_json::from_slice(&reply.body).unwrap())
    }
    fn post(root: &TempRoot, b: V) -> V {
        let (status, result) = request(root, "POST", "/api/notes/folders", b, None);
        assert_eq!(status, 200, "{result}");
        result
    }
    fn create(root: &TempRoot, name: &str, parent: Option<&str>) -> String {
        s(&post(
            root,
            json!({"action":"create","name":name,"parentId":parent}),
        )["folder"]["id"])
        .into()
    }
    fn save(root: &TempRoot, text: &str, folder: &str, key: &str) -> V {
        let (status, result) = request(
            root,
            "POST",
            "/api/notes",
            json!({
                "action":"save","id":key,"text":text,"folderId":folder
            }),
            None,
        );
        assert_eq!(status, 200, "{result}");
        result
    }

    #[test]
    fn tree_capture_duplicates_trash_and_reparent_are_persisted() {
        let root = TempRoot::new();
        let parent = create(&root, "부모", None);
        let child = create(&root, "자식", Some(&parent));
        let grandchild = create(&root, "손자", Some(&child));
        let first = save(&root, "첫 메모", &child, "request-001");
        let note = s(&first["source"]["recordId"]).to_string();
        assert_eq!(first["folderId"], child);
        let duplicate = save(&root, "첫 메모", &parent, "request-002");
        assert_eq!(duplicate["folderId"], child);
        assert_eq!(duplicate["duplicate"], true);
        let (status, _) = request(
            &root,
            "POST",
            "/api/record-trash",
            json!({"action":"trash","kind":"note","id":note}),
            None,
        );
        assert_eq!(status, 200);
        post(&root, json!({"action":"delete","id":child}));
        let k = knowledge(&root.0).unwrap();
        assert_eq!(find(&k, "notes", &note).unwrap()["folderId"], parent);
        assert_eq!(
            snapshot(&k)
                .unwrap()
                .iter()
                .find(|f| f["id"] == grandchild)
                .unwrap()["parentId"],
            parent
        );
        let (status, _) = request(
            &root,
            "POST",
            "/api/record-trash",
            json!({"action":"restore","kind":"note","id":note}),
            None,
        );
        assert_eq!(status, 200);
        let (status, detail) = request(&root, "GET", "/api/notes", V::Null, Some(&note));
        assert_eq!(status, 200);
        assert_eq!(detail["source"]["folderId"], parent);
    }

    #[test]
    fn rejects_invalid_tree_and_partial_assignment_without_writing() {
        let root = TempRoot::new();
        let a = create(&root, "Alpha", None);
        let b = create(&root, "Beta", Some(&a));
        let saved = save(&root, "내용", &a, "request-003");
        let note = s(&saved["source"]["recordId"]);
        let original = fs::read(path(&root.0, "knowledge-store.json")).unwrap();
        for input in [
            json!({"action":"move","id":a,"parentId":b}),
            json!({"action":"create","name":"alpha","parentId":null}),
            json!({"action":"move","id":b,"parentId":"missing"}),
            json!({"action":"assign","noteIds":[note,"missing"],"folderId":b}),
            json!({"action":"assign","noteIds":[note,note],"folderId":b}),
            json!({"action":"assign","noteIds":[note],"folderId":42}),
        ] {
            assert_eq!(
                request(&root, "POST", "/api/notes/folders", input, None).0,
                409
            );
            assert_eq!(
                fs::read(path(&root.0, "knowledge-store.json")).unwrap(),
                original
            );
        }
        // Deletion must not create a sibling-name collision.
        create(&root, "Beta", None);
        let original = fs::read(path(&root.0, "knowledge-store.json")).unwrap();
        assert_eq!(
            request(
                &root,
                "POST",
                "/api/notes/folders",
                json!({"action":"delete","id":a}),
                None
            )
            .0,
            409
        );
        assert_eq!(
            fs::read(path(&root.0, "knowledge-store.json")).unwrap(),
            original
        );
    }

    #[test]
    fn legacy_reads_do_not_migrate_and_bad_metadata_is_readable() {
        let root = TempRoot::new();
        let legacy = json!({"version":1,"notes":[{"id":"legacy","rawText":"원문","title":"제목","updatedAt":"2020"}],"topics":[],"reviews":[],"conflicts":[]});
        write(&path(&root.0, "knowledge-store.json"), &legacy).unwrap();
        let bytes = fs::read(path(&root.0, "knowledge-store.json")).unwrap();
        assert_eq!(
            request(&root, "GET", "/api/notes/folders", V::Null, None).1["folders"],
            json!([])
        );
        assert_eq!(
            request(&root, "GET", "/api/notes", V::Null, Some("legacy")).0,
            200
        );
        assert_eq!(
            fs::read(path(&root.0, "knowledge-store.json")).unwrap(),
            bytes
        );
        let mut bad = legacy;
        bad["noteFolders"] = json!([{"id":"a","name":"A","parentId":"missing"}]);
        bad["notes"][0]["folderId"] = json!("a");
        write(&path(&root.0, "knowledge-store.json"), &bad).unwrap();
        let bytes = fs::read(path(&root.0, "knowledge-store.json")).unwrap();
        let (status, list) = request(&root, "GET", "/api/notes", V::Null, None);
        assert_eq!(status, 200);
        assert!(list["folderWarning"].is_string());
        assert!(list["items"][0]["folderId"].is_null());
        let (_, detail) = request(&root, "GET", "/api/notes", V::Null, Some("legacy"));
        assert_eq!(detail["source"]["text"], "원문");
        assert!(detail["source"]["folderId"].is_null());
        assert_eq!(
            request(
                &root,
                "POST",
                "/api/notes/folders",
                json!({"action":"create","name":"새 폴더","parentId":null}),
                None
            )
            .0,
            409
        );
        assert_eq!(
            fs::read(path(&root.0, "knowledge-store.json")).unwrap(),
            bytes
        );
    }

    #[test]
    fn shared_capture_and_other_mutations_preserve_placement() {
        let root = TempRoot::new();
        let folder = create(&root, "모음", None);
        let (status, result) = request(
            &root,
            "POST",
            "/api/knowledge",
            json!({"notes":[{"text":"공유 수집","folderId":folder}]}),
            None,
        );
        assert_eq!(status, 200);
        assert_eq!(result["captured"][0]["folderId"], folder);
        let note = s(&result["captured"][0]["id"]);
        let (status, _) = request(
            &root,
            "POST",
            "/api/record-trash",
            json!({"action":"trash","kind":"note","id":note}),
            None,
        );
        assert_eq!(status, 200);
        let k = knowledge(&root.0).unwrap();
        assert_eq!(find(&k, "notes", note).unwrap()["folderId"], folder);
        assert_eq!(snapshot(&k).unwrap().len(), 1);
    }

    #[test]
    fn bulk_assignment_and_tree_edits_preserve_notes_and_edit_history() {
        let root = TempRoot::new();
        let parent = create(&root, "상위", None);
        let target = create(&root, "대상", None);
        let one = save(&root, "첫 원문", "", "request-101");
        let two = save(&root, "둘째 원문", "", "request-102");
        let one_id = s(&one["source"]["recordId"]);
        let two_id = s(&two["source"]["recordId"]);
        let edit = |text: &str| {
            let (_, detail) = request(&root, "GET", "/api/notes", V::Null, Some(one_id));
            let (status, result) = request(
                &root,
                "POST",
                "/api/notes",
                json!({
                    "action":"save","id":"request-103","noteId":one_id,"text":text,
                    "title":"편집 제목","expectedUpdatedAt":detail["source"]["updatedAt"]
                }),
                None,
            );
            assert_eq!(status, 200, "{result}");
            result
        };
        edit("첫 편집");
        let before = knowledge(&root.0).unwrap();
        let studio_before = studio(&root.0).unwrap();
        post(
            &root,
            json!({"action":"assign","noteIds":[one_id,two_id],"folderId":target}),
        );
        post(
            &root,
            json!({"action":"rename","id":target,"name":"새 이름"}),
        );
        post(
            &root,
            json!({"action":"move","id":target,"parentId":parent}),
        );
        let after = knowledge(&root.0).unwrap();
        for id in [one_id, two_id] {
            let mut expected = find(&before, "notes", id).unwrap();
            expected["folderId"] = json!(target);
            assert_eq!(find(&after, "notes", id).unwrap(), expected);
            assert_eq!(
                note_version(&expected),
                note_version(&find(&before, "notes", id).unwrap())
            );
        }
        assert_eq!(studio(&root.0).unwrap(), studio_before);
        let edited = edit("두 번째 편집");
        assert_eq!(edited["folderId"], target);
        let (_, detail) = request(&root, "GET", "/api/notes", V::Null, Some(one_id));
        assert_eq!(detail["source"]["text"], "두 번째 편집");
        assert_eq!(detail["source"]["folderId"], target);
        assert!(!list(&detail, "history").is_empty());
    }
}
