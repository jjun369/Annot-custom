use super::*;
use calamine::{open_workbook_auto_from_rs, Reader};
use std::io::Cursor;
fn folder(root: &Path) -> PathBuf {
    root.join(".annot/office")
}
fn doc(root: &Path, id: &str) -> Result<(Value, Vec<u8>)> {
    if Uuid::parse_str(id).is_err() {
        return Err("Excel ID 오류".into());
    }
    let f = folder(root).join(id);
    let m = read_json(&f.join("source.json"), Value::Null)?;
    let bytes = fs::read(f.join("source.xlsx")).map_err(err)?;
    if m.is_null() || m["sha256"] != hash(&bytes) || m["byteLength"] != bytes.len() {
        return Err("Excel 원본이 변경되었습니다.".into());
    }
    Ok((m, bytes))
}
fn col(mut n: usize) -> String {
    let mut s = String::new();
    loop {
        s.insert(0, (b'A' + (n % 26) as u8) as char);
        if n < 26 {
            break;
        }
        n = n / 26 - 1;
    }
    s
}
fn sheets(bytes: &[u8]) -> Result<Vec<Value>> {
    if bytes.len() > 32 * 1024 * 1024 {
        return Err("Excel 파일이 너무 큽니다.".into());
    }
    let mut w = open_workbook_auto_from_rs(Cursor::new(bytes.to_vec())).map_err(err)?;
    let names = w.sheet_names().to_owned();
    if names.len() > 100 {
        return Err("시트가 너무 많습니다.".into());
    }
    let mut out = vec![];
    for (i, n) in names.iter().enumerate() {
        let range = w.worksheet_range(n).map_err(err)?;
        let (sr, sc) = range.start().unwrap_or((0, 0));
        if range.width().saturating_mul(range.height()) > 1_000_000 {
            return Err("시트가 너무 큽니다.".into());
        }
        let mut headers = vec![];
        let mut rows = vec![];
        for (ri, row) in range.rows().enumerate() {
            let r = sr as usize + ri + 1;
            let cells = row
                .iter()
                .enumerate()
                .filter_map(|(ci, v)| {
                    let value = v.to_string();
                    if value.is_empty() {
                        None
                    } else {
                        let c = sc as usize + ci;
                        Some((c, value))
                    }
                })
                .collect::<Vec<_>>();
            if cells.is_empty() {
                continue;
            }
            if headers.is_empty() {
                headers = vec![r];
                continue;
            }
            let mut cs = vec![];
            let mut text = vec![];
            for (c, v) in cells {
                let reference = format!("{}{}", col(c), r);
                let h = col(c);
                text.push(format!("{}: {}", h, v));
                cs.push(json!({"reference":reference,"column":c+1,"header":h,"value":v,"formula":null,"cachedValue":null}));
            }
            let start = strv(&cs.first().unwrap()["reference"]);
            let end = strv(&cs.last().unwrap()["reference"]);
            let range = if start == end {
                start.into()
            } else {
                format!("{}:{}", start, end)
            };
            rows.push(json!({"row":r,"range":range,"text":text.join(" | "),"cells":cs}));
        }
        out.push(json!({"id":(i+1).to_string(),"name":n,"headerRows":headers,"rows":rows}));
    }
    Ok(out)
}
pub(super) fn handle(req: &Request) -> Result<Reply> {
    let q = |k: &str| req.query.get(k).map(String::as_str).unwrap_or("");
    let dir = folder(&req.root);
    if req.method == "POST" {
        let name = req
            .headers
            .get("x-pagedock-workbook")
            .map(|s| {
                percent_encoding::percent_decode_str(s)
                    .decode_utf8_lossy()
                    .into_owned()
            })
            .unwrap_or_default();
        if !name.to_ascii_lowercase().ends_with(".xlsx") || name.contains(['/', '\\']) {
            return Err("xlsx 파일 이름 오류".into());
        }
        let sh = sheets(&req.body)?;
        let digest = hash(&req.body);
        if dir.exists() {
            for e in fs::read_dir(&dir).map_err(err)? {
                let e = e.map_err(err)?;
                let d = read_json(&e.path().join("source.json"), Value::Null)?;
                if d["sha256"] == digest {
                    return Ok(Reply::json(json!({"document":d})));
                }
            }
        }
        let did = id();
        let d = json!({"version":1,"kind":"xlsx","documentId":did,"name":name,"title":&name[..name.len()-5],"sha256":digest,"byteLength":req.body.len(),"sheetCount":sh.len()});
        let f = dir.join(&did);
        fs::create_dir_all(&f).map_err(err)?;
        fs::write(f.join("source.xlsx"), &req.body).map_err(err)?;
        write_json(&f.join("source.json"), &d)?;
        let mut out = d;
        out.as_object_mut().unwrap().remove("version");
        out.as_object_mut().unwrap().remove("kind");
        return Ok(Reply::json(json!({"document":out})));
    }
    if req.method != "GET" {
        return Ok(unsupported());
    }
    if q("document").is_empty() {
        let mut docs = vec![];
        if dir.exists() {
            for e in fs::read_dir(dir).map_err(err)? {
                let e = e.map_err(err)?;
                let mut d = read_json(&e.path().join("source.json"), Value::Null)?;
                if d.is_object() {
                    d.as_object_mut().unwrap().remove("version");
                    d.as_object_mut().unwrap().remove("kind");
                    docs.push(d);
                }
            }
        }
        return Ok(Reply::json(
            json!({"documents":docs,"canOpenOriginal":false}),
        ));
    }
    let (d, bytes) = doc(&req.root, q("document"))?;
    if q("download") == "1" {
        return Ok(Reply::bytes(
            bytes,
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ));
    }
    let sh = sheets(&bytes)?;
    let selected = if q("sheet").is_empty() {
        sh.first()
    } else {
        sh.iter().find(|s| s["id"] == q("sheet"))
    }
    .ok_or("시트를 찾을 수 없습니다.")?;
    let rows = selected["rows"].as_array().ok_or("행 형식 오류")?;
    let ri = if q("row").is_empty() {
        None
    } else {
        Some(
            rows.iter()
                .position(|r| r["row"].to_string() == q("row"))
                .ok_or("행을 찾을 수 없습니다.")?,
        )
    };
    let last = ((rows.len() + 11) / 12).max(1);
    let page = ri
        .map(|x| x / 12 + 1)
        .unwrap_or_else(|| q("page").parse::<usize>().unwrap_or(1).clamp(1, last));
    let desc=sh.iter().map(|s|json!({"id":s["id"],"name":s["name"],"headerRows":s["headerRows"],"rowCount":s["rows"].as_array().map(Vec::len).unwrap_or(0)})).collect::<Vec<_>>();
    let mut d = d;
    d.as_object_mut().unwrap().remove("version");
    d.as_object_mut().unwrap().remove("kind");
    Ok(Reply::json(
        json!({"document":d,"sheets":desc,"sheetId":selected["id"],"selectedRow":ri.map(|x|rows[x]["row"].clone()),"rows":rows.iter().skip((page-1)*12).take(12).map(|r|json!({"cells":r["cells"],"row":r["row"],"range":r["range"]})).collect::<Vec<_>>(),"page":page,"lastPage":last}),
    ))
}
