use super::*;
use rusqlite::{
    params, params_from_iter,
    types::{Value as Sql, ValueRef},
    Connection,
};
fn db(root: &Path) -> Result<Connection> {
    let dir = root.join(".annot");
    fs::create_dir_all(&dir).map_err(err)?;
    let c = Connection::open(dir.join("pagedock.sqlite")).map_err(err)?;
    c.execute_batch(include_str!("schema.sql")).map_err(err)?;
    for (id, n, d, focus, q, m, t) in [
        (
            "profile-general",
            "범용 리서치",
            "논문·특허의 문제, 구현, 효과, 한계와 근거를 균형 있게 검토합니다.",
            json!([
                "핵심 아이디어",
                "구현 방법",
                "성능 효과",
                "한계",
                "관련 기술"
            ]),
            json!([
                "무슨 문제를 해결하는가?",
                "핵심 구현은 무엇인가?",
                "근거와 추정은 어떻게 구분되는가?"
            ]),
            json!(["성능", "비용", "복잡도", "신뢰성"]),
            json!({}),
        ),
        (
            "profile-cis-pa",
            "이미지센서 PA",
            "픽셀·소자·공정 구현과 CIS 성능 trade-off를 중심으로 분석합니다.",
            json!([
                "픽셀 구조",
                "소자 배치",
                "공정 순서",
                "격리",
                "HDR",
                "small pixel"
            ]),
            json!([
                "추가 mask·implant·etch·deposition이 필요한가?",
                "small-pixel 적용 시 병목은 무엇인가?"
            ]),
            json!([
                "FWC",
                "CG",
                "DR",
                "QE",
                "dark current",
                "crosstalk",
                "noise"
            ]),
            json!({"iDCG":["in-pixel dual conversion gain","dual conversion gain"]}),
        ),
        (
            "profile-logic",
            "로직 반도체",
            "소자·공정 통합, PPA, 수율과 신뢰성을 중심으로 분석합니다.",
            json!(["소자 구조", "공정 통합", "배선", "전력", "성능", "수율"]),
            json!([
                "기존 공정과 호환되는가?",
                "PPA와 수율 trade-off는 무엇인가?"
            ]),
            json!(["power", "performance", "area", "yield", "reliability"]),
            json!({}),
        ),
    ] {
        let ts = now();
        c.execute("INSERT OR IGNORE INTO analysis_profiles(id,name,description,built_in,focus_areas_json,questions_json,metrics_json,terminology_json,created_at,updated_at) VALUES(?,?,?,1,?,?,?,?,?,?)",params![id,n,d,focus.to_string(),q.to_string(),m.to_string(),t.to_string(),ts,ts]).map_err(err)?;
    }
    Ok(c)
}

/// Create a consistent standalone SQLite copy for the full recovery archive.
/// SQLite's VACUUM INTO reads the active database through its normal journaling
/// layer, so the archive never copies a live `-wal`/`-shm` file pair.
pub(super) fn vacuum_snapshot(root: &Path, destination: &Path) -> Result<()> {
    let source = root.join(".annot/pagedock.sqlite");
    if !source.is_file() {
        // An empty newly-created Library still gets the normal schema/profile
        // baseline before it is snapshotted.
        drop(db(root)?);
    }
    if destination.exists() {
        return Err("임시 백업 파일이 이미 있습니다.".into());
    }
    let c = Connection::open(&source).map_err(err)?;
    let dest = destination
        .to_str()
        .ok_or_else(|| "임시 백업 경로를 읽을 수 없습니다.".to_string())?
        .replace('\'', "''");
    c.execute_batch(&format!("VACUUM INTO '{dest}'"))
        .map_err(err)?;
    let snapshot = Connection::open_with_flags(
        destination,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(err)?;
    let check: String = snapshot
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .map_err(err)?;
    if check != "ok" {
        let _ = fs::remove_file(destination);
        return Err("연구 데이터베이스 스냅샷을 검증하지 못했습니다.".into());
    }
    Ok(())
}
fn camel(s: &str) -> String {
    let mut out = String::new();
    let mut upper = false;
    for c in s.chars() {
        if c == '_' {
            upper = true;
        } else if upper {
            out.push(c.to_ascii_uppercase());
            upper = false;
        } else {
            out.push(c);
        }
    }
    out
}
fn rows(c: &Connection, sql: &str, args: &[&str]) -> Result<Vec<Value>> {
    let mut st = c.prepare(sql).map_err(err)?;
    let names = st
        .column_names()
        .iter()
        .map(|s| s.to_string())
        .collect::<Vec<_>>();
    let mut it = st.query(params_from_iter(args.iter())).map_err(err)?;
    let mut out = vec![];
    while let Some(row) = it.next().map_err(err)? {
        let mut obj = serde_json::Map::new();
        for (i, n) in names.iter().enumerate() {
            let val = match row.get_ref(i).map_err(err)? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(x) => json!(x),
                ValueRef::Real(x) => json!(x),
                ValueRef::Text(x) => json!(String::from_utf8_lossy(x)),
                ValueRef::Blob(x) => json!(base64::Engine::encode(
                    &base64::engine::general_purpose::STANDARD,
                    x
                )),
            };
            let key = if n.ends_with("_json") {
                camel(&n[..n.len() - 5])
            } else if n == "abstract_text" {
                "abstractText".into()
            } else {
                camel(n)
            };
            let val = if n.ends_with("_json") {
                val.as_str()
                    .and_then(|s| serde_json::from_str(s).ok())
                    .unwrap_or(Value::Null)
            } else if ["missing", "built_in"].contains(&n.as_str()) {
                json!(val.as_i64().unwrap_or(0) != 0)
            } else {
                val
            };
            if !val.is_null() {
                obj.insert(key, val);
            }
        }
        out.push(Value::Object(obj));
    }
    Ok(out)
}
fn one(c: &Connection, sql: &str, args: &[&str]) -> Result<Option<Value>> {
    Ok(rows(c, sql, args)?.into_iter().next())
}
pub(super) fn doc_by_path(root: &Path, p: &str) -> Result<Option<Value>> {
    if !root.join(".annot/pagedock.sqlite").exists() {
        return Ok(None);
    }
    let c = db(root)?;
    one(&c,"SELECT d.* FROM documents d LEFT JOIN document_aliases a ON a.document_id=d.id WHERE d.current_path=? OR a.path=? LIMIT 1",&[p,p])
}
pub(super) fn doc_by_hash(root: &Path, h: &str) -> Result<Option<Value>> {
    let c = db(root)?;
    one(&c, "SELECT * FROM documents WHERE sha256=? LIMIT 1", &[h])
}
pub(super) fn ensure_doc(root: &Path, p: &str) -> Result<Value> {
    let p = rel(p)?;
    let f = safe(root, &p)?;
    let stat = fs::metadata(&f).map_err(err)?;
    if !stat.is_file() {
        return Err("PDF 원본이 없습니다.".into());
    }
    let digest = hash(&fs::read(&f).map_err(err)?);
    let c = db(root)?;
    let ts = now();
    let size = stat.len() as i64;
    let ms = stat
        .modified()
        .map_err(err)?
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(err)?
        .as_secs_f64()
        * 1000.0;
    if let Some(d) = one(&c, "SELECT * FROM documents WHERE current_path=?", &[&p])? {
        if !strv(&d["sha256"]).is_empty() && d["sha256"] != digest {
            c.execute("INSERT INTO document_conflicts(id,document_id,path,kind,details,created_at) SELECT ?,?,?,'content-changed',?,? WHERE NOT EXISTS(SELECT 1 FROM document_conflicts WHERE document_id=? AND path=? AND kind='content-changed' AND resolved_at IS NULL)",params![id(),strv(&d["id"]),p,"같은 경로의 PDF 내용이 달라졌습니다.",ts,strv(&d["id"]),p]).map_err(err)?;
            c.execute(
                "UPDATE documents SET missing=1,updated_at=? WHERE id=?",
                params![ts, strv(&d["id"])],
            )
            .map_err(err)?;
        } else {
            c.execute(
                "UPDATE documents SET sha256=?,file_size=?,file_mtime_ms=?,missing=0 WHERE id=?",
                params![digest, size, ms, strv(&d["id"])],
            )
            .map_err(err)?;
        }
        return one(&c, "SELECT * FROM documents WHERE id=?", &[strv(&d["id"])])?
            .ok_or("문서를 찾을 수 없습니다.".into());
    }
    let matches = rows(&c, "SELECT * FROM documents WHERE sha256=?", &[&digest])?;
    let missing = matches
        .iter()
        .filter(|d| {
            let old = strv(&d["currentPath"]);
            old.is_empty() || safe(root, old).map(|p| !p.exists()).unwrap_or(false)
        })
        .collect::<Vec<_>>();
    if missing.len() == 1 {
        let did = strv(&missing[0]["id"]);
        let old = strv(&missing[0]["currentPath"]);
        c.execute("UPDATE documents SET current_path=?,file_name=?,file_size=?,file_mtime_ms=?,missing=0,updated_at=? WHERE id=?",params![p,f.file_name().unwrap_or_default().to_string_lossy(),size,ms,ts,did]).map_err(err)?;
        for alias in [old, p.as_str()] {
            if !alias.is_empty() {
                c.execute("INSERT OR IGNORE INTO document_aliases(document_id,path,created_at) VALUES(?,?,?)",params![did,alias,ts]).map_err(err)?;
            }
        }
        return one(&c, "SELECT * FROM documents WHERE id=?", &[did])?
            .ok_or("문서를 찾을 수 없습니다.".into());
    }
    if matches.len() == 1 {
        let did = strv(&matches[0]["id"]);
        c.execute(
            "INSERT OR IGNORE INTO document_aliases(document_id,path,created_at) VALUES(?,?,?)",
            params![did, p, ts],
        )
        .map_err(err)?;
        c.execute("INSERT INTO document_conflicts(id,document_id,path,kind,details,created_at) SELECT ?,?,?,'duplicate',?,? WHERE NOT EXISTS(SELECT 1 FROM document_conflicts WHERE document_id=? AND path=? AND kind='duplicate' AND resolved_at IS NULL)",params![id(),did,p,"같은 내용의 PDF가 여러 경로에 있습니다.",ts,did,p]).map_err(err)?;
        return Ok(matches[0].clone());
    }
    let meta = workspace::metadata(root, &p)?;
    let did = if strv(&meta["documentId"]).is_empty() {
        id()
    } else {
        strv(&meta["documentId"]).to_owned()
    };
    let n = p.rsplit('/').next().unwrap_or(&p);
    let title = n
        .strip_suffix(".pdf")
        .or_else(|| n.strip_suffix(".PDF"))
        .unwrap_or(n);
    c.execute("INSERT INTO documents(id,sha256,current_path,file_name,display_title,kind,abstract_text,tags_json,file_size,file_mtime_ms,missing,created_at,updated_at) VALUES(?,?,?,?,?,'paper',?,?,?,?,0,?,?)",params![did,digest,p,n,title,strv(&meta["summaryKo"]),json!([]).to_string(),size,ms,ts,ts]).map_err(err)?;
    c.execute(
        "INSERT OR IGNORE INTO document_aliases(document_id,path,created_at) VALUES(?,?,?)",
        params![did, p, ts],
    )
    .map_err(err)?;
    let mut m = meta;
    m["documentId"] = json!(did);
    let mf = root
        .join(".annot/papers")
        .join(format!("{}.json", &hash(p.as_bytes())[..24]));
    write_json(&mf, &m)?;
    one(&c, "SELECT * FROM documents WHERE id=?", &[&did])?.ok_or("문서를 찾을 수 없습니다.".into())
}
pub(super) fn change_path(root: &Path, old: &str, new: &str) -> Result<()> {
    let c = db(root)?;
    let ts = now();
    let n = new.rsplit('/').next().unwrap_or(new);
    if let Some(d) = one(&c, "SELECT * FROM documents WHERE current_path=?", &[old])? {
        let did = strv(&d["id"]);
        c.execute(
            "UPDATE documents SET current_path=?,file_name=?,updated_at=? WHERE id=?",
            params![new, n, ts, did],
        )
        .map_err(err)?;
        for p in [old, new] {
            c.execute(
                "INSERT OR IGNORE INTO document_aliases(document_id,path,created_at) VALUES(?,?,?)",
                params![did, p, ts],
            )
            .map_err(err)?;
        }
    }
    Ok(())
}
pub(super) fn sync_paths_after_folder(root: &Path, old: &str, new: &str) -> Result<()> {
    let c = db(root)?;
    let docs = rows(
        &c,
        "SELECT current_path FROM documents WHERE current_path IS NOT NULL",
        &[],
    )?;
    for d in docs {
        let p = strv(&d["currentPath"]);
        if let Some(tail) = p.strip_prefix(&format!("{}/", old)) {
            change_path(root, p, &format!("{}/{}", new, tail))?;
        }
    }
    Ok(())
}
fn profiles(c: &Connection) -> Result<Vec<Value>> {
    rows(
        c,
        "SELECT * FROM analysis_profiles ORDER BY built_in DESC,name",
        &[],
    )
}
fn projects(c: &Connection) -> Result<Vec<Value>> {
    rows(c,"SELECT p.*, (SELECT COUNT(*) FROM project_documents pd WHERE pd.project_id=p.id) AS document_count FROM projects p ORDER BY updated_at DESC",&[])
}
fn conflicts(c: &Connection) -> Result<Vec<Value>> {
    rows(c,"SELECT id,document_id,path,kind,details,created_at FROM document_conflicts WHERE resolved_at IS NULL ORDER BY created_at DESC",&[])
}
fn docs(c: &Connection, project: &str) -> Result<Vec<Value>> {
    if project.is_empty() {
        rows(c, "SELECT * FROM documents ORDER BY updated_at DESC", &[])
    } else {
        rows(c,"SELECT d.* FROM documents d JOIN project_documents p ON p.document_id=d.id WHERE p.project_id=? ORDER BY d.updated_at DESC",&[project])
    }
}
fn link(c: &Connection, p: &str, d: &str, yes: bool) -> Result<()> {
    if yes {
        c.execute("INSERT OR IGNORE INTO project_documents(project_id,document_id,created_at) VALUES(?,?,?)",params![p,d,now()]).map_err(err)?;
    } else {
        c.execute(
            "DELETE FROM project_documents WHERE project_id=? AND document_id=?",
            params![p, d],
        )
        .map_err(err)?;
    }
    Ok(())
}
fn project(c: &Connection, id: &str) -> Result<Value> {
    one(c,"SELECT p.*, (SELECT COUNT(*) FROM project_documents pd WHERE pd.project_id=p.id) AS document_count FROM projects p WHERE p.id=?",&[id])?.ok_or("프로젝트를 찾을 수 없습니다.".into())
}
fn source_status() -> Result<Value> {
    let f = dirs::config_dir()
        .ok_or("설정 경로를 찾을 수 없습니다.")?
        .join("PageDock/research-sources.json");
    let v = read_json(&f, json!({}))?;
    let s = &v["secrets"];
    Ok(
        json!({"unpaywallEmail":v["unpaywallEmail"],"openAlexConfigured":!strv(&s["openAlexKey"]).is_empty(),"kiprisConfigured":!strv(&s["kiprisKey"]).is_empty(),"epoConfigured":!strv(&s["epoClientId"]).is_empty()&&!strv(&s["epoClientSecret"]).is_empty()}),
    )
}
pub(super) fn handle(req: &Request) -> Result<Reply> {
    let root = &req.root;
    let b = body(req)?;
    let q = |k: &str| req.query.get(k).map(String::as_str).unwrap_or("");
    let c = db(root)?;
    let method = req.method.as_str();
    let val = match req.path.as_str() {
        "/api/research/bootstrap" => {
            fn scan(root: &Path, dir: &Path) -> Result<()> {
                for e in fs::read_dir(dir).map_err(err)? {
                    let e = e.map_err(err)?;
                    let n = e.file_name().to_string_lossy().into_owned();
                    if n.starts_with('.') {
                        continue;
                    }
                    let ft = e.file_type().map_err(err)?;
                    if ft.is_dir() {
                        scan(root, &e.path())?;
                    } else if ft.is_file() && n.to_ascii_lowercase().ends_with(".pdf") {
                        let p = e
                            .path()
                            .strip_prefix(root)
                            .map_err(err)?
                            .to_string_lossy()
                            .replace('\\', "/");
                        ensure_doc(root, &p)?;
                    }
                }
                Ok(())
            }
            scan(root, root)?;
            let cs = conflicts(&c)?;
            json!({"documents":docs(&c,"")?,"projects":projects(&c)?,"profiles":profiles(&c)?,"conflicts":cs.len(),"conflictItems":cs,"sources":source_status()?})
        }
        "/api/research/documents" => {
            if method == "GET" {
                if q("id").is_empty() {
                    json!({"documents":docs(&c,q("projectId"))?})
                } else {
                    let did = q("id");
                    let d = one(&c, "SELECT * FROM documents WHERE id=?", &[did])?
                        .ok_or("문서를 찾을 수 없습니다.")?;
                    let p = rows(
                        &c,
                        "SELECT project_id FROM project_documents WHERE document_id=?",
                        &[did],
                    )?
                    .iter()
                    .map(|x| x["projectId"].clone())
                    .collect::<Vec<_>>();
                    json!({"document":d,"projectIds":p,"patent":one(&c,"SELECT * FROM patent_metadata WHERE document_id=?",&[did])?,"analyses":reports(&c,did)?,"filenameSuggestion":format!("{}.pdf",strv(&d["displayTitle"]))})
                }
            } else if method == "PATCH" {
                let did = strv(&b["id"]);
                if did.is_empty() {
                    return Err("문서 ID가 필요합니다.".into());
                }
                if !strv(&b["projectId"]).is_empty() {
                    link(&c, strv(&b["projectId"]), did, b["linked"] != false)?;
                }
                let u = &b["updates"];
                if u.is_object() {
                    let title = strv(&u["displayTitle"]);
                    if !title.is_empty() {
                        c.execute(
                            "UPDATE documents SET display_title=?,updated_at=? WHERE id=?",
                            params![title, now(), did],
                        )
                        .map_err(err)?;
                    }
                    for (key, col) in [
                        ("abstractText", "abstract_text"),
                        ("doi", "doi"),
                        ("sourceUrl", "source_url"),
                    ] {
                        if let Some(v) = u.get(key).and_then(Value::as_str) {
                            c.execute(
                                &format!("UPDATE documents SET {}=?,updated_at=? WHERE id=?", col),
                                params![v, now(), did],
                            )
                            .map_err(err)?;
                        }
                    }
                    for (key, col) in [("authors", "authors_json"), ("tags", "tags_json")] {
                        if let Some(v) = u.get(key).filter(|v| v.is_array()) {
                            c.execute(
                                &format!("UPDATE documents SET {}=?,updated_at=? WHERE id=?", col),
                                params![v.to_string(), now(), did],
                            )
                            .map_err(err)?;
                        }
                    }
                }
                json!({"document":one(&c,"SELECT * FROM documents WHERE id=?",&[did])?,"projectIds":rows(&c,"SELECT project_id FROM project_documents WHERE document_id=?",&[did])?.iter().map(|x|x["projectId"].clone()).collect::<Vec<_>>()})
            } else if method == "POST" {
                let pn = strv(&b["publicationNumber"]);
                if pn.is_empty() {
                    return Err("특허 공개번호가 필요합니다.".into());
                }
                let did = id();
                let ts = now();
                let title = if strv(&b["title"]).is_empty() {
                    pn
                } else {
                    strv(&b["title"])
                };
                c.execute("INSERT INTO documents(id,display_title,kind,source_url,source_provider,created_at,updated_at) VALUES(?,?,'patent',?,'manual',?,?)",params![did,title,strv(&b["sourceUrl"]),ts,ts]).map_err(err)?;
                c.execute("INSERT INTO patent_metadata(document_id,publication_number,updated_at) VALUES(?,?,?)",params![did,pn,ts]).map_err(err)?;
                if !strv(&b["projectId"]).is_empty() {
                    link(&c, strv(&b["projectId"]), &did, true)?;
                }
                json!({"document":one(&c,"SELECT * FROM documents WHERE id=?",&[&did])?})
            } else {
                return Ok(unsupported());
            }
        }
        "/api/research/projects" => match method {
            "GET" => json!({"projects":projects(&c)?}),
            "POST" => {
                let n = strv(&b["name"]).trim();
                if n.is_empty() {
                    return Err("프로젝트 이름이 필요합니다.".into());
                }
                let pid = id();
                let ts = now();
                let profile = if strv(&b["profileId"]).is_empty() {
                    "profile-general"
                } else {
                    strv(&b["profileId"])
                };
                c.execute("INSERT INTO projects(id,name,description,profile_id,created_at,updated_at) VALUES(?,?,?,?,?,?)",params![pid,n,strv(&b["description"]),profile,ts,ts]).map_err(err)?;
                project(&c, &pid)?
            }
            "PATCH" => {
                let pid = strv(&b["id"]);
                if !strv(&b["documentId"]).is_empty() {
                    link(&c, pid, strv(&b["documentId"]), b["linked"] != false)?;
                    json!({"ok":true,"projects":projects(&c)?})
                } else {
                    let old = project(&c, pid)?;
                    let get = |k: &str| {
                        b.get(k)
                            .and_then(Value::as_str)
                            .unwrap_or_else(|| strv(&old[k]))
                    };
                    c.execute("UPDATE projects SET name=?,description=?,profile_id=?,updated_at=? WHERE id=?",params![get("name"),get("description"),get("profileId"),now(),pid]).map_err(err)?;
                    project(&c, pid)?
                }
            }
            "DELETE" => {
                c.execute("DELETE FROM projects WHERE id=?", params![q("id")])
                    .map_err(err)?;
                json!({"ok":true})
            }
            _ => return Ok(unsupported()),
        },
        "/api/research/profiles" => {
            if method == "GET" {
                json!({"profiles":profiles(&c)?})
            } else if method == "POST" {
                let n = strv(&b["name"]);
                if n.trim().is_empty() {
                    return Err("프로필 이름이 필요합니다.".into());
                }
                let pid = if strv(&b["id"]).is_empty() {
                    id()
                } else {
                    strv(&b["id"]).to_owned()
                };
                let ts = now();
                let j = |k: &str, default: &str| {
                    b.get(k)
                        .map(Value::to_string)
                        .unwrap_or_else(|| default.into())
                };
                c.execute("INSERT INTO analysis_profiles(id,name,description,built_in,focus_areas_json,questions_json,metrics_json,terminology_json,created_at,updated_at) VALUES(?,?,?,0,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,focus_areas_json=excluded.focus_areas_json,questions_json=excluded.questions_json,metrics_json=excluded.metrics_json,terminology_json=excluded.terminology_json,updated_at=excluded.updated_at",params![pid,n,strv(&b["description"]),j("focusAreas","[]"),j("questions","[]"),j("metrics","[]"),j("terminology","{}"),ts,ts]).map_err(err)?;
                one(&c, "SELECT * FROM analysis_profiles WHERE id=?", &[&pid])?
                    .unwrap_or(Value::Null)
            } else {
                return Ok(unsupported());
            }
        }
        "/api/research/conflicts" => {
            if method == "GET" {
                json!({"conflicts":conflicts(&c)?})
            } else if method == "PATCH" {
                let cid = strv(&b["id"]);
                let co = one(
                    &c,
                    "SELECT * FROM document_conflicts WHERE id=? AND resolved_at IS NULL",
                    &[cid],
                )?
                .ok_or("충돌을 찾을 수 없습니다.")?;
                if co["kind"] == "content-changed" {
                    let p = strv(&co["path"]);
                    let data = fs::read(safe(root, p)?).map_err(err)?;
                    let st = fs::metadata(safe(root, p)?).map_err(err)?;
                    c.execute("UPDATE documents SET sha256=?,file_size=?,missing=0,updated_at=? WHERE id=?",params![hash(&data),st.len() as i64,now(),strv(&co["documentId"])]).map_err(err)?;
                }
                c.execute(
                    "UPDATE document_conflicts SET resolved_at=? WHERE id=?",
                    params![now(), cid],
                )
                .map_err(err)?;
                json!({"ok":true})
            } else {
                return Ok(unsupported());
            }
        }
        "/api/research/search" => {
            let query = q("q");
            if query.len() < 2 {
                return Err("검색어를 두 글자 이상 입력해 주세요.".into());
            }
            if !q("source").is_empty() && q("source") != "local" {
                return Ok(unsupported());
            }
            let pat = format!("%{}%", query.replace('%', "\\%").replace('_', "\\_"));
            json!({"results":rows(&c,"SELECT * FROM documents WHERE display_title LIKE ? ESCAPE '\\' OR abstract_text LIKE ? ESCAPE '\\' ORDER BY updated_at DESC",&[&pat,&pat])?})
        }
        "/api/research/analyses" if method == "GET" => {
            json!({"analyses":reports(&c,q("documentId"))?})
        }
        "/api/research/documents/index" if method == "POST" => {
            let job = index_document(root, &c, strv(&b["documentId"]))?;
            return Ok(Reply {
                status: 202,
                ..Reply::json(json!({"job":job,"reused":false}))
            });
        }
        "/api/research/documents/index" => {
            return Ok(Reply::error(404, "색인 작업을 찾을 수 없습니다."))
        }
        "/api/research/sources" if method == "GET" => source_status()?,
        _ => return Ok(unsupported()),
    };
    Ok(Reply::json(val))
}
fn reports(c: &Connection, did: &str) -> Result<Vec<Value>> {
    let mut list = rows(
        c,
        "SELECT * FROM analysis_reports WHERE document_id=? ORDER BY updated_at DESC",
        &[did],
    )?;
    for r in &mut list {
        let report = r
            .as_object_mut()
            .and_then(|o| o.remove("reportJson"))
            .unwrap_or(json!({}));
        r["report"] = report;
        r["evidence"] = json!(rows(
            c,
            "SELECT * FROM evidence_anchors WHERE report_id=?",
            &[strv(&r["id"])]
        )?);
    }
    Ok(list)
}
pub(super) fn export(root: &Path) -> Result<Value> {
    let c = db(root)?;
    let mut tables = serde_json::Map::new();
    for table in [
        "documents",
        "document_aliases",
        "analysis_profiles",
        "projects",
        "project_documents",
        "patent_metadata",
        "document_chunks",
        "analysis_reports",
        "evidence_anchors",
    ] {
        let mut st = c
            .prepare(&format!("SELECT * FROM {}", table))
            .map_err(err)?;
        let names = st
            .column_names()
            .iter()
            .map(|s| s.to_string())
            .collect::<Vec<_>>();
        let mut it = st.query([]).map_err(err)?;
        let mut out = vec![];
        while let Some(row) = it.next().map_err(err)? {
            let mut o = serde_json::Map::new();
            for (i, n) in names.iter().enumerate() {
                let v = match row.get_ref(i).map_err(err)? {
                    ValueRef::Null => Value::Null,
                    ValueRef::Integer(x) => json!(x),
                    ValueRef::Real(x) => json!(x),
                    ValueRef::Text(x) => json!(String::from_utf8_lossy(x)),
                    ValueRef::Blob(_) => return Err("지원하지 않는 연구 데이터".into()),
                };
                o.insert(n.clone(), v);
            }
            out.push(Value::Object(o));
        }
        tables.insert(table.into(), json!(out));
    }
    Ok(json!({"format":"pagedock-research-export","version":1,"createdAt":now(),"tables":tables}))
}
pub(super) fn import(root: &Path, v: &Value) -> Result<()> {
    if v["format"] != "pagedock-research-export" || v["version"] != 1 {
        return Err("지원하지 않는 연구 백업입니다.".into());
    }
    let mut c = db(root)?;
    let tx = c.transaction().map_err(err)?;
    for table in [
        "analysis_profiles",
        "documents",
        "document_aliases",
        "projects",
        "project_documents",
        "patent_metadata",
        "document_chunks",
        "analysis_reports",
        "evidence_anchors",
    ] {
        let Some(items) = v["tables"][table].as_array() else {
            continue;
        };
        let cols = {
            let mut st = tx
                .prepare(&format!("PRAGMA table_info({})", table))
                .map_err(err)?;
            let it = st.query_map([], |r| r.get::<_, String>(1)).map_err(err)?;
            it.collect::<std::result::Result<Vec<_>, _>>()
                .map_err(err)?
        };
        for item in items {
            let o = item.as_object().ok_or("연구 데이터 형식 오류")?;
            let keys = cols
                .iter()
                .filter(|k| o.contains_key(*k))
                .collect::<Vec<_>>();
            if keys.is_empty() {
                continue;
            }
            let values = keys
                .iter()
                .map(|k| match &o[*k] {
                    Value::Null => Sql::Null,
                    Value::Bool(b) => Sql::Integer(*b as i64),
                    Value::Number(n) => {
                        if let Some(i) = n.as_i64() {
                            Sql::Integer(i)
                        } else {
                            Sql::Real(n.as_f64().unwrap_or_default())
                        }
                    }
                    Value::String(s) => Sql::Text(s.clone()),
                    _ => Sql::Null,
                })
                .collect::<Vec<_>>();
            let sql = format!(
                "INSERT OR IGNORE INTO {} ({}) VALUES ({})",
                table,
                keys.iter()
                    .map(|s| s.as_str())
                    .collect::<Vec<_>>()
                    .join(","),
                vec!["?"; keys.len()].join(",")
            );
            tx.execute(&sql, params_from_iter(values)).map_err(err)?;
        }
    }
    tx.commit().map_err(err)?;
    Ok(())
}

fn index_document(root: &Path, c: &Connection, did: &str) -> Result<Value> {
    let d =
        one(c, "SELECT * FROM documents WHERE id=?", &[did])?.ok_or("문서를 찾을 수 없습니다.")?;
    let p = strv(&d["currentPath"]);
    if p.is_empty() || d["missing"] == true {
        return Err("PDF 원본을 확인해 주세요.".into());
    }
    let pages = pdf_extract::extract_text_by_pages(safe(root, p)?).map_err(err)?;
    let mut chunks = vec![];
    for (i, page) in pages.iter().enumerate() {
        let chars = page.chars().collect::<Vec<_>>();
        for part in chars.chunks(5000) {
            let text = part.iter().collect::<String>();
            if !text.trim().is_empty() {
                chunks.push((i + 1, text));
            }
        }
    }
    if chunks.is_empty() {
        return Err("PDF에서 검색 가능한 텍스트를 찾지 못했습니다.".into());
    }
    let tx = c.unchecked_transaction().map_err(err)?;
    tx.execute(
        "DELETE FROM document_chunks WHERE document_id=?",
        params![did],
    )
    .map_err(err)?;
    for (ordinal, (page, text)) in chunks.iter().enumerate() {
        tx.execute("INSERT INTO document_chunks(id,document_id,ordinal,page,chunk_kind,text,created_at) VALUES(?,?,?,?,'page',?,?)",params![id(),did,ordinal as i64,*page as i64,text,now()]).map_err(err)?;
    }
    tx.execute("DELETE FROM document_fts WHERE document_id=?", params![did])
        .map_err(err)?;
    let body = chunks
        .iter()
        .map(|(_, s)| s.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    tx.execute(
        "INSERT INTO document_fts(document_id,title,body,tags) VALUES(?,?,?,?)",
        params![did, strv(&d["displayTitle"]), body, strv(&d["tags"])],
    )
    .map_err(err)?;
    tx.execute(
        "UPDATE documents SET indexed_at=?,updated_at=? WHERE id=?",
        params![now(), now(), did],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(
        json!({"id":id(),"documentId":did,"state":"succeeded","totalPages":pages.len(),"pagesProcessed":pages.len(),"chunks":chunks.len(),"createdAt":now(),"updatedAt":now(),"completedAt":now(),"warnings":[]}),
    )
}
pub(super) fn all_docs(root: &Path) -> Result<Vec<Value>> {
    docs(&db(root)?, "")
}
