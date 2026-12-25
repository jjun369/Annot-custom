use super::*;
use rusqlite::{Connection, OpenFlags};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Component, Path, PathBuf},
};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

const FORMAT: &str = "annot-portable-backup";
const VERSION: u64 = 3;
const MAX_ENTRIES: usize = 100_000;
const MAX_MANIFEST_BYTES: u64 = 16 * 1024 * 1024;
const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 32 * 1024 * 1024 * 1024;
const MAX_ARCHIVE_BYTES: u64 = 32 * 1024 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize)]
struct Manifest {
    format: String,
    version: u64,
    #[serde(default, rename = "includesPdfs")]
    includes_pdfs: bool,
    #[serde(default)]
    files: Vec<FileRecord>,
}

#[derive(Clone, Debug, Deserialize)]
struct FileRecord {
    path: String,
    size: u64,
    sha256: String,
}

struct ZipEntry {
    index: usize,
    path: String,
    size: u64,
}

struct Verified {
    manifest: Manifest,
    entries: Vec<FileRecord>,
    total_bytes: u64,
}

struct TempDir(PathBuf);

impl TempDir {
    fn new(parent: &Path, label: &str) -> Result<Self> {
        for _ in 0..10 {
            let path = parent.join(format!(".pagedock-{label}-{}", id()));
            match fs::create_dir(&path) {
                Ok(()) => return Ok(Self(path)),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(err(e)),
            }
        }
        Err("임시 복구 폴더를 만들지 못했습니다.".into())
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct TempFile(PathBuf);

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn canonical_key(path: &str) -> String {
    path.to_lowercase()
}

fn validate_portable_path(path: &str) -> Result<()> {
    if path.is_empty()
        || path.starts_with('/')
        || path.ends_with('/')
        || path.contains('\\')
        || path.contains(':')
        || path.contains('\0')
        || path.contains("//")
    {
        return Err("백업 경로 오류".into());
    }
    for part in path.split('/') {
        if part.is_empty()
            || part == "."
            || part == ".."
            || part.ends_with('.')
            || part.ends_with(' ')
        {
            return Err("백업 경로 오류".into());
        }
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (stem.len() == 4
                && (stem.starts_with("COM") || stem.starts_with("LPT"))
                && matches!(stem.as_bytes()[3], b'1'..=b'9'))
        {
            return Err("백업 경로 오류".into());
        }
    }
    let p = Path::new(path);
    if p.components().any(|c| {
        matches!(
            c,
            Component::Prefix(_) | Component::RootDir | Component::ParentDir | Component::CurDir
        )
    }) {
        return Err("백업 경로 오류".into());
    }
    Ok(())
}

fn blocked_secret_path(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path).to_ascii_lowercase();
    matches!(
        name.as_str(),
        ".env"
            | "credentials.json"
            | "token.json"
            | "auth.json"
            | "secrets.json"
            | "research-sources.json"
            | "oauth.json"
    ) || name.starts_with(".env.")
        || name.ends_with("-credentials.json")
        || name.ends_with("-token.json")
        || name.ends_with("-secret.json")
}

fn skip_library_path(path: &str, include_pdfs: bool) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.starts_with(".annot/backups/")
        || lower == ".annot/pagedock.sqlite"
        || lower.starts_with(".annot/pagedock.sqlite-")
        || lower == ".annot/research-export.json"
        || lower.ends_with(".tmp")
        || blocked_secret_path(path)
        || (!include_pdfs && lower.ends_with(".pdf"))
}

fn hash_file(path: &Path) -> Result<(u64, String)> {
    let mut file = File::open(path).map_err(err)?;
    let mut hasher = Sha256::new();
    let mut size = 0u64;
    let mut chunk = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut chunk).map_err(err)?;
        if n == 0 {
            break;
        }
        size = size.checked_add(n as u64).ok_or("백업 크기 오류")?;
        if size > MAX_FILE_BYTES {
            return Err("백업 파일 크기 제한 초과".into());
        }
        hasher.update(&chunk[..n]);
    }
    Ok((size, format!("{:x}", hasher.finalize())))
}

// Deny writes and deletion while inspecting or importing on Windows. The hash
// and ZIP decoder must read the same handle, never reopen a checked pathname.
fn open_archive(path: &Path) -> Result<File> {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1); // FILE_SHARE_READ
    }
    let file = options.open(path).map_err(err)?;
    if file.metadata().map_err(err)?.len() > MAX_ARCHIVE_BYTES {
        return Err("백업 압축 파일 크기 제한 초과".into());
    }
    Ok(file)
}

fn archive_digest(file: &mut File) -> Result<String> {
    file.seek(SeekFrom::Start(0)).map_err(err)?;
    let mut hasher = Sha256::new();
    let mut chunk = [0u8; 64 * 1024];
    loop {
        let count = file.read(&mut chunk).map_err(err)?;
        if count == 0 {
            break;
        }
        hasher.update(&chunk[..count]);
    }
    file.seek(SeekFrom::Start(0)).map_err(err)?;
    Ok(format!("{:x}", hasher.finalize()))
}

fn copy_hash<R: Read, W: Write>(source: &mut R, target: &mut W) -> Result<(u64, String)> {
    let mut hasher = Sha256::new();
    let mut size = 0u64;
    let mut chunk = [0u8; 64 * 1024];
    loop {
        let n = source.read(&mut chunk).map_err(err)?;
        if n == 0 {
            break;
        }
        size = size.checked_add(n as u64).ok_or("백업 크기 오류")?;
        if size > MAX_FILE_BYTES {
            return Err("백업 파일 크기 제한 초과".into());
        }
        hasher.update(&chunk[..n]);
        target.write_all(&chunk[..n]).map_err(err)?;
    }
    Ok((size, format!("{:x}", hasher.finalize())))
}

fn new_manifest<R: Read + Seek>(
    zip: &mut ZipArchive<R>,
) -> Result<(Manifest, HashMap<String, ZipEntry>)> {
    if zip.len() > MAX_ENTRIES + 1 {
        return Err("백업 파일 수 제한 초과".into());
    }
    let mut manifest_index = None;
    let mut entries = HashMap::<String, ZipEntry>::new();
    for index in 0..zip.len() {
        let file = zip.by_index(index).map_err(err)?;
        if file.is_dir()
            || file
                .unix_mode()
                .is_some_and(|mode| mode & 0o170000 == 0o120000)
        {
            return Err("백업 ZIP 항목 형식 오류".into());
        }
        let name = file.name().to_owned();
        let size = file.size();
        if name == "manifest.json" {
            if manifest_index.replace(index).is_some() {
                return Err("백업 매니페스트가 중복되었습니다.".into());
            }
            if size > MAX_MANIFEST_BYTES {
                return Err("백업 매니페스트 크기 제한 초과".into());
            }
            continue;
        }
        let path = name
            .strip_prefix("library/")
            .ok_or_else(|| "지원하지 않는 백업 ZIP 항목입니다.".to_string())?
            .to_owned();
        validate_portable_path(&path)?;
        let key = canonical_key(&path);
        if entries
            .insert(key, ZipEntry { index, path, size })
            .is_some()
        {
            return Err("백업 경로가 중복되었습니다.".into());
        }
    }
    let index = manifest_index.ok_or_else(|| "백업 매니페스트가 없습니다.".to_string())?;
    let mut file = zip.by_index(index).map_err(err)?;
    let mut bytes = Vec::with_capacity(file.size() as usize);
    file.take(MAX_MANIFEST_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(err)?;
    if bytes.len() as u64 > MAX_MANIFEST_BYTES {
        return Err("백업 매니페스트 크기 제한 초과".into());
    }
    let manifest: Manifest = serde_json::from_slice(&bytes).map_err(err)?;
    if manifest.format != FORMAT || !matches!(manifest.version, 1 | 2 | 3) {
        return Err("지원하지 않는 백업입니다.".into());
    }
    if manifest.files.len() > MAX_ENTRIES {
        return Err("백업 파일 수 제한 초과".into());
    }
    Ok((manifest, entries))
}

fn validate_and_extract<R: Read + Seek>(zip: &mut ZipArchive<R>, stage: &Path) -> Result<Verified> {
    let (manifest, payloads) = new_manifest(zip)?;
    let mut records = Vec::with_capacity(manifest.files.len());
    let mut seen = HashSet::new();
    let mut total = 0u64;
    for record in &manifest.files {
        validate_portable_path(&record.path)?;
        if record.sha256.len() != 64 || !record.sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("백업 해시 형식 오류".into());
        }
        let key = canonical_key(&record.path);
        if !seen.insert(key.clone()) {
            return Err("백업 매니페스트 경로가 중복되었습니다.".into());
        }
        let entry = payloads
            .get(&key)
            .ok_or_else(|| "백업 파일이 누락되었습니다.".to_string())?;
        if entry.path != record.path || entry.size != record.size {
            return Err("백업 파일 정보가 매니페스트와 다릅니다.".into());
        }
        if record.size > MAX_FILE_BYTES {
            return Err("백업 파일 크기 제한 초과".into());
        }
        total = total.checked_add(record.size).ok_or("백업 크기 오류")?;
        if total > MAX_TOTAL_BYTES {
            return Err("백업 전체 크기 제한 초과".into());
        }
        let mut source = zip.by_index(entry.index).map_err(err)?;
        let destination = stage.join(&record.path);
        let parent = destination.parent().ok_or("백업 경로 오류")?;
        fs::create_dir_all(parent).map_err(err)?;
        let mut target = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&destination)
            .map_err(err)?;
        let (written, digest) = copy_hash(&mut source, &mut target)?;
        target.sync_all().map_err(err)?;
        if written != record.size || digest != record.sha256.to_ascii_lowercase() {
            return Err("백업 무결성 검사 실패".into());
        }
        records.push(record.clone());
    }
    if payloads.len() != records.len() {
        return Err("매니페스트에 없는 백업 파일이 있습니다.".into());
    }
    if manifest.version == VERSION
        && !records
            .iter()
            .any(|r| r.path.eq_ignore_ascii_case(".annot/pagedock.sqlite"))
    {
        return Err("전체 백업에 연구 데이터베이스가 없습니다.".into());
    }
    Ok(Verified {
        manifest,
        entries: records,
        total_bytes: total,
    })
}

fn check_database(path: &Path) -> Result<()> {
    let c = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(err)?;
    let check: String = c
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .map_err(err)?;
    if check != "ok" {
        return Err("연구 데이터베이스 무결성 검사에 실패했습니다.".into());
    }
    let required: i64 = c
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('documents','analysis_profiles')",
            [],
            |row| row.get(0),
        )
        .map_err(err)?;
    if required != 2 {
        return Err("PageDock 연구 데이터베이스 형식이 아닙니다.".into());
    }
    Ok(())
}

fn validate_v3_database(stage: &Path, verified: &Verified) -> Result<()> {
    if verified.manifest.version != VERSION {
        return Ok(());
    }
    check_database(&stage.join(".annot/pagedock.sqlite"))
}

fn summary(source: &Path, file_size: u64, verified: &Verified) -> Value {
    json!({
        "fileName": source.file_name().unwrap_or_default().to_string_lossy(),
        "size": file_size,
        "formatVersion": verified.manifest.version,
        "includesPdfs": verified.manifest.includes_pdfs,
        "fileCount": verified.entries.len(),
        "totalBytes": verified.total_bytes,
    })
}

pub(super) fn export_file(root: &Path, destination: &Path, include_pdfs: bool) -> Result<Value> {
    if !destination.is_absolute() {
        return Err("백업 저장 경로가 올바르지 않습니다.".into());
    }
    let root = root.canonicalize().map_err(err)?;
    if !root.is_dir() {
        return Err("Library 폴더를 찾을 수 없습니다.".into());
    }
    let parent = destination
        .parent()
        .ok_or("백업 저장 경로가 올바르지 않습니다.")?;
    if !parent.is_dir() {
        return Err("백업 저장 폴더를 찾을 수 없습니다.".into());
    }
    if destination.exists() {
        return Err("같은 이름의 백업 파일이 이미 있습니다. 다른 이름을 선택해 주세요.".into());
    }
    let snapshot_dir = TempDir::new(&std::env::temp_dir(), "snapshot")?;
    let database_snapshot = snapshot_dir.0.join("pagedock.sqlite");
    research::vacuum_snapshot(&root, &database_snapshot)?;
    let destination_name = destination
        .file_name()
        .ok_or("백업 파일 이름이 없습니다.")?;
    let partial = parent.join(format!(
        ".{}.{}.partial",
        destination_name.to_string_lossy(),
        id()
    ));
    let output = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&partial)
        .map_err(err)?;
    let partial_guard = TempFile(partial.clone());
    let mut zip = ZipWriter::new(output);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let mut paths = Vec::<(String, PathBuf)>::new();
    for item in walkdir::WalkDir::new(&root).follow_links(false) {
        let item = item.map_err(err)?;
        if !item.file_type().is_file() {
            continue;
        }
        let path = item
            .path()
            .strip_prefix(&root)
            .map_err(err)?
            .to_string_lossy()
            .replace('\\', "/");
        if skip_library_path(&path, include_pdfs) {
            continue;
        }
        validate_portable_path(&path)?;
        paths.push((path, item.path().to_path_buf()));
    }
    paths.push((".annot/pagedock.sqlite".into(), database_snapshot.clone()));
    paths.sort_by(|a, b| canonical_key(&a.0).cmp(&canonical_key(&b.0)));
    if paths.len() > MAX_ENTRIES {
        return Err("백업 파일 수 제한 초과".into());
    }
    let mut records = Vec::with_capacity(paths.len());
    let mut total = 0u64;
    for (path, local) in paths {
        let mut source = File::open(&local).map_err(err)?;
        let predicted = source.metadata().map_err(err)?.len();
        if predicted > MAX_FILE_BYTES {
            return Err("백업 파일 크기 제한 초과".into());
        }
        total = total.checked_add(predicted).ok_or("백업 크기 오류")?;
        if total > MAX_TOTAL_BYTES {
            return Err("백업 전체 크기 제한 초과".into());
        }
        zip.start_file(format!("library/{path}"), options)
            .map_err(err)?;
        let (size, digest) = copy_hash(&mut source, &mut zip)?;
        if size != predicted {
            return Err("백업 중 원본 파일이 변경되었습니다.".into());
        }
        records.push(json!({"path":path,"size":size,"sha256":digest}));
    }
    let manifest = json!({
        "format":FORMAT,
        "version":VERSION,
        "createdAt":now(),
        "appVersion":env!("CARGO_PKG_VERSION"),
        "includesPdfs":include_pdfs,
        "files":records,
    });
    zip.start_file("manifest.json", options).map_err(err)?;
    zip.write_all(&serde_json::to_vec_pretty(&manifest).map_err(err)?)
        .map_err(err)?;
    let mut file = zip.finish().map_err(err)?;
    file.flush().map_err(err)?;
    file.sync_all().map_err(err)?;
    drop(file);

    let verified = inspect_file(&partial)?;
    if verified["formatVersion"] != json!(VERSION) {
        return Err("생성한 전체 백업 형식이 올바르지 않습니다.".into());
    }
    fs::rename(&partial, destination).map_err(err)?;
    drop(partial_guard);
    let (size, digest) = hash_file(destination)?;
    Ok(json!({
        "fileName":destination.file_name().unwrap_or_default().to_string_lossy(),
        "size":size,
        "sha256":digest,
        "includesPdfs":include_pdfs,
        "formatVersion":VERSION,
    }))
}

pub(super) fn inspect_file(source: &Path) -> Result<Value> {
    let mut input = open_archive(source)?;
    let file_size = input.metadata().map_err(err)?.len();
    let digest = archive_digest(&mut input)?;
    let mut zip = ZipArchive::new(input).map_err(err)?;
    let temp = TempDir::new(&std::env::temp_dir(), "inspect")?;
    let stage = temp.0.join("library");
    fs::create_dir(&stage).map_err(err)?;
    let verified = validate_and_extract(&mut zip, &stage)?;
    validate_v3_database(&stage, &verified)?;
    let mut result = summary(source, file_size, &verified);
    result["sha256"] = json!(digest);
    Ok(result)
}

fn import_legacy_from_stage(root: &Path, stage: &Path, verified: &Verified) -> Result<Value> {
    if verified.manifest.version == VERSION {
        return Err("전체 백업은 교체 복원 명령으로 열어 주세요.".into());
    }
    let mut research_export = None;
    let mut imported = 0usize;
    let mut skipped = 0usize;
    let mut renamed = 0usize;
    for record in &verified.entries {
        let path = &record.path;
        if path.eq_ignore_ascii_case(".annot/research-export.json") {
            research_export = Some(fs::read(stage.join(path)).map_err(err)?);
            continue;
        }
        let lower = path.to_ascii_lowercase();
        if lower == ".annot/pagedock.sqlite"
            || lower.starts_with(".annot/trash/")
            || lower.starts_with(".annot/backups/")
        {
            return Err("백업 경로 오류".into());
        }
        let data = fs::read(stage.join(path)).map_err(err)?;
        let mut dest = safe(root, path)?;
        if dest.exists() {
            if fs::read(&dest).map_err(err)? == data {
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
            let mut found = None;
            for i in 1u32..=100_000 {
                let name = if ext.is_empty() {
                    format!("{stem}-복원-{i}")
                } else {
                    format!("{stem}-복원-{i}.{ext}")
                };
                let next = dest.with_file_name(name);
                if !next.exists() {
                    found = Some(next);
                    break;
                }
            }
            dest = found.ok_or("복원 파일 이름을 만들지 못했습니다.")?;
            renamed += 1;
        }
        let parent = dest.parent().ok_or("백업 경로 오류")?;
        fs::create_dir_all(parent).map_err(err)?;
        let tmp = parent.join(format!(
            ".{}.{}.partial",
            id(),
            dest.file_name().unwrap_or_default().to_string_lossy()
        ));
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(err)?;
        let write_result = (|| -> Result<()> {
            file.write_all(&data).map_err(err)?;
            file.sync_all().map_err(err)?;
            fs::hard_link(&tmp, &dest).map_err(err)?;
            Ok(())
        })();
        let _ = fs::remove_file(&tmp);
        write_result?;
        imported += 1;
    }
    if let Some(bytes) = research_export {
        let value: Value = serde_json::from_slice(&bytes).map_err(err)?;
        research::import(root, &value)?;
    }
    Ok(json!({"imported":imported,"renamed":renamed,"skipped":skipped}))
}

fn import_legacy_reader<R: Read + Seek>(root: &Path, reader: R) -> Result<Value> {
    let mut zip = ZipArchive::new(reader).map_err(err)?;
    let temp = TempDir::new(&std::env::temp_dir(), "legacy-import")?;
    let stage = temp.0.join("library");
    fs::create_dir(&stage).map_err(err)?;
    let verified = validate_and_extract(&mut zip, &stage)?;
    import_legacy_from_stage(root, &stage, &verified)
}

pub(super) fn import_legacy_bytes(root: &Path, bytes: &[u8]) -> Result<Value> {
    if bytes.len() as u64 > MAX_ARCHIVE_BYTES {
        return Err("백업 압축 파일 크기 제한 초과".into());
    }
    import_legacy_reader(root, io::Cursor::new(bytes))
}

fn replace_library(
    root: &Path,
    stage: &Path,
    file_count: usize,
    total_bytes: u64,
) -> Result<Value> {
    if !root.is_absolute() {
        return Err("Library 경로가 올바르지 않습니다.".into());
    }
    let parent = root.parent().ok_or("Library 경로가 올바르지 않습니다.")?;
    let parent = parent.canonicalize().map_err(err)?;
    let name = root
        .file_name()
        .ok_or("Library 경로가 올바르지 않습니다.")?;
    let active = parent.join(name);
    let canonical_root = active.canonicalize().map_err(err)?;
    if canonical_root.parent() != Some(parent.as_path()) || !canonical_root.is_dir() {
        return Err("Library 폴더가 일반적인 로컬 폴더가 아닙니다.".into());
    }
    if fs::read_dir(&canonical_root).map_err(err)?.next().is_some() {
        return Err(
            "전체 복원은 기존 파일을 보호하기 위해 새 빈 Library 폴더에서만 진행할 수 있습니다."
                .into(),
        );
    }
    if stage.parent().and_then(Path::parent) != Some(parent.as_path()) {
        return Err("복원 임시 폴더가 Library와 같은 위치에 없습니다.".into());
    }
    let rollback = parent.join(format!(".pagedock-rollback-{}", id()));
    fs::rename(&canonical_root, &rollback).map_err(err)?;
    if let Err(install_error) = fs::rename(stage, &canonical_root) {
        return match fs::rename(&rollback, &canonical_root) {
            Ok(()) => Err(format!("복원 설치에 실패하여 기존 Library를 되돌렸습니다: {install_error}")),
            Err(rollback_error) => Err(format!(
                "복원 설치와 롤백이 모두 실패했습니다. 기존 Library는 {}에 보존되어 있습니다. 설치 오류: {}; 롤백 오류: {}",
                rollback.display(), install_error, rollback_error
            )),
        };
    }
    if let Err(validation_error) = check_database(&canonical_root.join(".annot/pagedock.sqlite")) {
        let failed = parent.join(format!(".pagedock-failed-{}", id()));
        let _ = fs::rename(&canonical_root, &failed);
        return match fs::rename(&rollback, &canonical_root) {
            Ok(()) => Err(format!("복원 후 검증에 실패하여 기존 Library를 되돌렸습니다: {validation_error}")),
            Err(rollback_error) => Err(format!(
                "복원 검증과 롤백이 모두 실패했습니다. 기존 Library는 {}에 보존되어 있습니다. 검증 오류: {}; 롤백 오류: {}",
                rollback.display(), validation_error, rollback_error
            )),
        };
    }
    let rollback_cleanup_pending = fs::remove_dir_all(&rollback).is_err();
    Ok(json!({
        "restored":true,
        "formatVersion":VERSION,
        "fileCount":file_count,
        "totalBytes":total_bytes,
        "rollbackCleanupPending":rollback_cleanup_pending,
    }))
}

#[cfg(test)]
pub(super) fn import_file(root: &Path, source: &Path, confirmed: bool) -> Result<Value> {
    import_selected_file(root, source, confirmed, None)
}

pub(super) fn import_selected_file(
    root: &Path,
    source: &Path,
    confirmed: bool,
    expected: Option<(u64, &str)>,
) -> Result<Value> {
    if !confirmed {
        return Err("Library 교체를 확인한 뒤 복원을 시작해 주세요.".into());
    }
    let mut input = open_archive(source)?;
    if let Some((_, digest)) = expected {
        if archive_digest(&mut input)? != digest {
            return Err("선택한 ZIP이 검사 후 변경되었습니다. 다시 선택해 주세요.".into());
        }
    }
    let parent = root
        .parent()
        .ok_or("Library 경로가 올바르지 않습니다.")?
        .canonicalize()
        .map_err(err)?;
    let temp = TempDir::new(&parent, "restore")?;
    let mut zip = ZipArchive::new(input).map_err(err)?;
    let stage = temp.0.join("library");
    fs::create_dir(&stage).map_err(err)?;
    let verified = validate_and_extract(&mut zip, &stage)?;
    if expected.is_some_and(|(version, _)| version != verified.manifest.version) {
        return Err("선택한 ZIP 버전이 변경되었습니다. 다시 선택해 주세요.".into());
    }
    if verified.manifest.version == VERSION {
        validate_v3_database(&stage, &verified)?;
        let count = verified.entries.len();
        return replace_library(root, &stage, count, verified.total_bytes);
    }
    import_legacy_from_stage(root, &stage, &verified)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selected_archive_rejects_changed_hash_or_version_before_writes() {
        let temp = TempDir::new(&std::env::temp_dir(), "selection-test").unwrap();
        let root = temp.0.join("library");
        fs::create_dir(&root).unwrap();
        let archive = temp.0.join("backup.zip");
        let data = test_zip(
            json!({"format":FORMAT,"version":2,"files":[
                {"path":"notes/one.md","size":1,"sha256":hash(b"x")}
            ]}),
            &[("library/notes/one.md", b"x")],
        );
        fs::write(&archive, &data).unwrap();
        let summary = inspect_file(&archive).unwrap();
        let digest = summary["sha256"].as_str().unwrap();
        assert!(import_selected_file(&root, &archive, true, Some((1, digest))).is_err());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        fs::write(&archive, b"changed").unwrap();
        assert!(import_selected_file(&root, &archive, true, Some((2, digest))).is_err());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
    }

    #[test]
    fn rejects_windows_and_zip_slip_paths() {
        for path in [
            "../escape.txt",
            "nested/../../escape.txt",
            "/absolute.txt",
            "C:/absolute.txt",
            "folder\\escape.txt",
            "folder//file.txt",
            "folder/CON.txt",
            "folder/trailing. ",
        ] {
            assert!(validate_portable_path(path).is_err(), "{path}");
        }
        assert!(validate_portable_path(".annot/knowledge-store.json").is_ok());
        assert!(validate_portable_path("논문/원본.pdf").is_ok());
    }

    #[test]
    fn portable_snapshot_policy_keeps_safe_preferences_and_excludes_secrets() {
        assert!(!skip_library_path(".annot/settings.json", true));
        assert!(!skip_library_path(".annot/knowledge-store.json", true));
        assert!(!skip_library_path(".annot/sources-studio.json", true));
        assert!(skip_library_path(".annot/backups/auto.zip", true));
        assert!(skip_library_path(".annot/research-sources.json", true));
        assert!(skip_library_path("nested/credentials.json", true));
        assert!(skip_library_path("papers/source.PDF", false));
        assert!(!skip_library_path("papers/source.PDF", true));
    }

    #[test]
    fn detects_duplicate_zip_paths_even_with_case_difference() {
        let data = test_zip(
            json!({"format":FORMAT,"version":2,"files":[
                {"path":"notes/one.md","size":1,"sha256":hash(b"x")},
                {"path":"NOTES/ONE.md","size":1,"sha256":hash(b"x")}
            ]}),
            &[
                ("library/notes/one.md", b"x"),
                ("library/NOTES/ONE.md", b"x"),
            ],
        );
        let mut zip = ZipArchive::new(io::Cursor::new(data)).unwrap();
        let stage = TempDir::new(&std::env::temp_dir(), "zip-test").unwrap();
        assert!(validate_and_extract(&mut zip, &stage.0).is_err());
    }

    #[test]
    fn validates_hashes_before_accepting_synthetic_archive() {
        let good = test_zip(
            json!({"format":FORMAT,"version":2,"includesPdfs":true,"files":[
                {"path":"notes/one.md","size":1,"sha256":hash(b"x")}
            ]}),
            &[("library/notes/one.md", b"x")],
        );
        let mut zip = ZipArchive::new(io::Cursor::new(good)).unwrap();
        let stage = TempDir::new(&std::env::temp_dir(), "zip-test").unwrap();
        let verified = validate_and_extract(&mut zip, &stage.0).unwrap();
        assert_eq!(verified.manifest.version, 2);
        assert_eq!(verified.total_bytes, 1);
        assert_eq!(fs::read(stage.0.join("notes/one.md")).unwrap(), b"x");

        let bad = test_zip(
            json!({"format":FORMAT,"version":2,"files":[
                {"path":"notes/one.md","size":1,"sha256":hash(b"y")}
            ]}),
            &[("library/notes/one.md", b"x")],
        );
        let mut zip = ZipArchive::new(io::Cursor::new(bad)).unwrap();
        let stage = TempDir::new(&std::env::temp_dir(), "zip-test").unwrap();
        assert!(validate_and_extract(&mut zip, &stage.0).is_err());
    }

    #[test]
    fn legacy_v2_still_merges_and_renames_conflicts() {
        let root = TempDir::new(&std::env::temp_dir(), "legacy-test").unwrap();
        fs::create_dir_all(root.0.join("notes")).unwrap();
        fs::write(root.0.join("notes/one.md"), b"current").unwrap();
        let data = test_zip(
            json!({"format":FORMAT,"version":2,"includesPdfs":false,"files":[
                {"path":"notes/one.md","size":8,"sha256":hash(b"restored")},
                {"path":"notes/two.md","size":4,"sha256":hash(b"new!")}
            ]}),
            &[
                ("library/notes/one.md", b"restored"),
                ("library/notes/two.md", b"new!"),
            ],
        );
        let result = import_legacy_bytes(&root.0, &data).unwrap();
        assert_eq!(result["renamed"], json!(1));
        assert_eq!(result["imported"], json!(2));
        assert_eq!(fs::read(root.0.join("notes/one.md")).unwrap(), b"current");
        assert_eq!(
            fs::read(root.0.join("notes/one-복원-1.md")).unwrap(),
            b"restored"
        );
        assert_eq!(fs::read(root.0.join("notes/two.md")).unwrap(), b"new!");
    }

    #[test]
    fn full_snapshot_restores_only_after_confirmation_and_replaces_synthetic_library() {
        let temp = TempDir::new(&std::env::temp_dir(), "restore-test").unwrap();
        let source = temp.0.join("source-library");
        fs::create_dir_all(source.join(".annot")).unwrap();
        let db_path = source.join(".annot/pagedock.sqlite");
        let db = Connection::open(&db_path).unwrap();
        db.execute_batch(
            "CREATE TABLE documents(id TEXT PRIMARY KEY); CREATE TABLE analysis_profiles(id TEXT PRIMARY KEY);",
        )
        .unwrap();
        drop(db);
        fs::write(
            source.join(".annot/settings.json"),
            b"{\"chatFontSize\":14}",
        )
        .unwrap();
        fs::write(source.join(".annot/knowledge-store.json"), b"knowledge").unwrap();
        fs::write(source.join("paper.pdf"), b"synthetic-pdf").unwrap();
        fs::write(source.join(".annot/credentials.json"), b"secret").unwrap();

        let archive = temp.0.join("manual.pagedock.zip");
        let exported = export_file(&source, &archive, true).unwrap();
        assert_eq!(exported["formatVersion"], json!(3));
        let inspected = inspect_file(&archive).unwrap();
        assert_eq!(inspected["includesPdfs"], json!(true));

        let target = temp.0.join("target-library");
        fs::create_dir_all(&target).unwrap();
        let current = temp.0.join("current-library");
        fs::create_dir_all(&current).unwrap();
        fs::write(current.join("keep-current.txt"), b"existing").unwrap();
        assert!(import_file(&target, &archive, false).is_err());
        let occupied = temp.0.join("occupied-library");
        fs::create_dir_all(&occupied).unwrap();
        fs::write(occupied.join("keep-existing.txt"), b"existing").unwrap();
        assert!(import_file(&occupied, &archive, true).is_err());
        assert_eq!(
            fs::read(occupied.join("keep-existing.txt")).unwrap(),
            b"existing"
        );
        assert_eq!(
            fs::read(current.join("keep-current.txt")).unwrap(),
            b"existing"
        );

        // Only the selected empty target is replaced. The active Library is
        // left intact so the caller can switch to the restored path on restart.
        let restored = import_file(&target, &archive, true).unwrap();
        assert_eq!(restored["restored"], json!(true));
        assert_eq!(
            fs::read(target.join("paper.pdf")).unwrap(),
            b"synthetic-pdf"
        );
        assert_eq!(
            fs::read(target.join(".annot/settings.json")).unwrap(),
            b"{\"chatFontSize\":14}"
        );
        assert!(target.join(".annot/pagedock.sqlite").is_file());
        assert!(!target.join(".annot/credentials.json").exists());
        assert_eq!(
            fs::read(current.join("keep-current.txt")).unwrap(),
            b"existing"
        );
    }

    fn test_zip(manifest: Value, entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut zip = ZipWriter::new(io::Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (path, body) in entries {
            zip.start_file(*path, options).unwrap();
            zip.write_all(body).unwrap();
        }
        zip.start_file("manifest.json", options).unwrap();
        zip.write_all(&serde_json::to_vec(&manifest).unwrap())
            .unwrap();
        zip.finish().unwrap().into_inner()
    }
}
