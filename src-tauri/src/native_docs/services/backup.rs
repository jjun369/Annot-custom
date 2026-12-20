use super::*;
use std::io::{Cursor, Read, Write};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};
fn archive(root: &Path, include: bool) -> Result<Vec<u8>> {
    let mut entries = vec![];
    for e in walkdir::WalkDir::new(root).follow_links(false) {
        let e = e.map_err(err)?;
        if !e.file_type().is_file() {
            continue;
        }
        let p = e
            .path()
            .strip_prefix(root)
            .map_err(err)?
            .to_string_lossy()
            .replace('\\', "/");
        if p.starts_with(".annot/backups/")
            || p.starts_with(".annot/trash/")
            || p == ".annot/pagedock.sqlite"
            || p.starts_with(".annot/pagedock.sqlite-")
            || p == ".annot/research-export.json"
            || p.ends_with(".tmp")
            || (!include && p.to_ascii_lowercase().ends_with(".pdf"))
        {
            continue;
        }
        entries.push((p, fs::read(e.path()).map_err(err)?));
    }
    entries.push((
        ".annot/research-export.json".into(),
        serde_json::to_vec_pretty(&research::export(root)?).map_err(err)?,
    ));
    let records = entries
        .iter()
        .map(|(p, b)| json!({"path":p,"size":b.len(),"sha256":hash(b)}))
        .collect::<Vec<_>>();
    let manifest = json!({"format":"annot-portable-backup","version":2,"createdAt":now(),"appVersion":"0.12.0","includesPdfs":include,"files":records});
    let mut z = ZipWriter::new(Cursor::new(Vec::new()));
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (p, b) in entries {
        z.start_file(format!("library/{}", p), opts).map_err(err)?;
        z.write_all(&b).map_err(err)?;
    }
    z.start_file("manifest.json", opts).map_err(err)?;
    z.write_all(&serde_json::to_vec_pretty(&manifest).map_err(err)?)
        .map_err(err)?;
    Ok(z.finish().map_err(err)?.into_inner())
}
pub(super) fn handle(req: &Request) -> Result<Reply> {
    if req.path == "/api/library/backup" {
        if req.method == "POST" && req.query.contains_key("target") {
            return Ok(unsupported());
        }
        let include = req.method == "GET"
            && req.query.get("includePdfs").map(String::as_str) != Some("false");
        let data = archive(&req.root, include)?;
        if req.method == "GET" {
            let mut reply = Reply::bytes(data, "application/zip");
            reply.headers.insert(
                "content-disposition".into(),
                "attachment; filename=PageDock-Backup.zip".into(),
            );
            return Ok(reply);
        }
        if req.method == "POST" {
            let dir = req.root.join(".annot/backups");
            fs::create_dir_all(&dir).map_err(err)?;
            let n = format!(
                "pagedock-automatic-{}.zip",
                chrono::Utc::now().format("%Y%m%d-%H%M%S-%3f")
            );
            fs::write(dir.join(&n), &data).map_err(err)?;
            return Ok(Reply::json(
                json!({"fileName":n,"size":data.len(),"bridgeCopied":false,"replicaCopied":false}),
            ));
        }
    }
    if req.path == "/api/library/import" && req.method == "POST" {
        let file = req
            .files
            .iter()
            .find(|f| f.field == "file")
            .ok_or("백업 파일이 필요합니다.")?;
        let mut z = ZipArchive::new(Cursor::new(&file.data)).map_err(err)?;
        let mut raw = String::new();
        z.by_name("manifest.json")
            .map_err(err)?
            .read_to_string(&mut raw)
            .map_err(err)?;
        let m: Value = serde_json::from_str(&raw).map_err(err)?;
        if m["format"] != "annot-portable-backup" || !matches!(m["version"].as_u64(), Some(1 | 2)) {
            return Err("지원하지 않는 백업입니다.".into());
        }
        let mut entries = vec![];
        let mut total = 0u64;
        for item in m["files"].as_array().ok_or("백업 목록 오류")? {
            let p = rel(strv(&item["path"]))?;
            if p.is_empty() {
                return Err("백업 경로 오류".into());
            }
            if p.eq_ignore_ascii_case(".annot/pagedock.sqlite")
                || p.starts_with(".annot/trash/")
                || p.starts_with(".annot/backups/")
            {
                return Err("백업 경로 오류".into());
            }
            let mut f = z.by_name(&format!("library/{}", p)).map_err(err)?;
            total = total.checked_add(f.size()).ok_or("백업 크기 오류")?;
            if total > 2 * 1024 * 1024 * 1024 {
                return Err("백업 크기 제한 초과".into());
            }
            let mut b = vec![];
            f.read_to_end(&mut b).map_err(err)?;
            if item["size"] != b.len() || item["sha256"] != hash(&b) {
                return Err("백업 무결성 검사 실패".into());
            }
            entries.push((p, b));
        }
        let mut imported = 0;
        let mut skipped = 0;
        let mut renamed = 0;
        for (p, b) in entries {
            if p == ".annot/research-export.json" {
                let v: Value = serde_json::from_slice(&b).map_err(err)?;
                research::import(&req.root, &v)?;
                continue;
            }
            let mut dest = safe(&req.root, &p)?;
            if dest.exists() {
                if fs::read(&dest).map_err(err)? == b {
                    skipped += 1;
                    continue;
                }
                let stem = dest
                    .file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned();
                let ext = dest
                    .extension()
                    .and_then(|x| x.to_str())
                    .unwrap_or("")
                    .to_owned();
                let mut i = 1;
                loop {
                    let n = if ext.is_empty() {
                        format!("{}-복원-{}", stem, i)
                    } else {
                        format!("{}-복원-{}.{}", stem, i, ext)
                    };
                    let next = dest.with_file_name(n);
                    if !next.exists() {
                        dest = next;
                        break;
                    }
                    i += 1;
                }
                renamed += 1;
            }
            fs::create_dir_all(dest.parent().unwrap()).map_err(err)?;
            fs::write(dest, b).map_err(err)?;
            imported += 1;
        }
        return Ok(Reply::json(
            json!({"imported":imported,"renamed":renamed,"skipped":skipped}),
        ));
    }
    Ok(unsupported())
}
