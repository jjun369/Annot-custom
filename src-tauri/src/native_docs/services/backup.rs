use super::*;
use std::io::{Cursor, Write};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};
mod snapshot;

pub(crate) fn export_backup_file(
    root: &Path,
    destination: &Path,
    include_pdfs: bool,
) -> Result<Value> {
    snapshot::export_file(root, destination, include_pdfs)
}

pub(crate) fn inspect_backup_file(source: &Path) -> Result<Value> {
    snapshot::inspect_file(source)
}

pub(crate) fn import_backup_file(
    root: &Path,
    source: &Path,
    confirmed: bool,
    version: u64,
    digest: &str,
) -> Result<Value> {
    snapshot::import_selected_file(root, source, confirmed, Some((version, digest)))
}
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
        return Ok(Reply::json(snapshot::import_legacy_bytes(
            &req.root, &file.data,
        )?));
    }
    Ok(unsupported())
}
