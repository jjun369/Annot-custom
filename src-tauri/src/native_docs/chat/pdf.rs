use super::*;

const MAX_PDF_BYTES: u64 = 100 * 1024 * 1024;
const MAX_TOOL_CHARS: usize = 12_000;
const MAX_TOTAL_CHARS: usize = 48_000;

/// Only constructed after an explicit request and a registered identity check.
pub(super) struct PdfReader {
    pages: Vec<String>,
    scope: String,
    page: Option<usize>,
    charged: usize,
    calls: usize,
    used_pages: Vec<usize>,
}

impl PdfReader {
    pub(super) fn open(root: &Path, saved: &Value, data: &Value) -> Result<Self> {
        let source = &data["sourceContext"];
        let scope = strv(&source["scope"]);
        if data["allowPdfRead"] != true || !matches!(scope, "page" | "pdf") {
            return Err("PDF 읽기 범위를 확인해 주세요.".into());
        }
        let did = strv(&source["documentId"]);
        if did.is_empty() {
            return Err("등록된 PDF 문서 ID가 필요합니다.".into());
        }
        let is_pdf_session = saved["sessionKind"] == "pdf";
        if is_pdf_session && saved["documentId"] != did {
            return Err("대화와 PDF 문서 ID가 다릅니다.".into());
        }
        if !is_pdf_session && saved["sessionKind"] != "sidechat" {
            return Err("이 대화에서는 PDF를 읽을 수 없습니다.".into());
        }
        let hint = if is_pdf_session {
            strv(&data["currentPdfPath"])
        } else {
            strv(&data["sourcePdfPath"])
        };
        if hint.is_empty() {
            return Err("PDF 경로를 확인해 주세요.".into());
        }
        let hint = rel(hint)?;
        if is_pdf_session && rel(strv(&saved["pdfPath"]))? != hint {
            return Err("대화의 PDF 경로가 다릅니다.".into());
        }
        let doc = research::doc_by_path(root, &hint)?.ok_or("등록된 PDF를 찾을 수 없습니다.")?;
        if doc["id"] != did || doc["missing"] == true {
            return Err("PDF 경로와 문서 ID가 일치하지 않습니다.".into());
        }
        let current = rel(strv(&doc["currentPath"]))?;
        if !current.to_ascii_lowercase().ends_with(".pdf") {
            return Err("PDF 파일만 읽을 수 있습니다.".into());
        }
        let path = safe(root, &current)?;
        let metadata = fs::metadata(&path).map_err(err)?;
        if !metadata.is_file() || metadata.len() > MAX_PDF_BYTES {
            return Err("PDF 파일 크기를 확인해 주세요.".into());
        }
        let bytes = fs::read(path).map_err(err)?;
        if bytes.len() as u64 > MAX_PDF_BYTES
            || !bytes.starts_with(b"%PDF-")
            || strv(&doc["sha256"]).is_empty()
            || hash(&bytes) != strv(&doc["sha256"])
        {
            return Err(
                "PDF 원본이 등록된 문서와 일치하지 않습니다. 문서를 다시 확인해 주세요.".into(),
            );
        }
        let pages =
            std::panic::catch_unwind(|| pdf_extract::extract_text_from_mem_by_pages(&bytes))
                .map_err(|_| "PDF에서 텍스트를 추출하지 못했습니다.".to_string())?
                .map_err(|_| "PDF에서 텍스트를 추출하지 못했습니다.".to_string())?;
        if pages.len() > 10_000 || pages.iter().map(|p| p.len()).sum::<usize>() > 32_000_000 {
            return Err("PDF 텍스트 크기가 읽기 한도를 초과했습니다.".into());
        }
        let page = if scope == "page" {
            let p = source["page"].as_u64().ok_or("페이지를 확인해 주세요.")? as usize;
            if p == 0 || p > pages.len() {
                return Err("페이지 범위를 확인해 주세요.".into());
            }
            Some(p)
        } else {
            None
        };
        if page.map_or_else(
            || pages.iter().all(|p| p.trim().is_empty()),
            |p| pages[p - 1].trim().is_empty(),
        ) {
            return Err("선택한 PDF 범위에서 텍스트를 찾지 못했습니다. 이미지로 된 페이지는 읽을 수 없습니다.".into());
        }
        Ok(Self {
            pages,
            scope: scope.into(),
            page,
            charged: 0,
            calls: 0,
            used_pages: vec![],
        })
    }

    fn charge(&mut self, n: usize) -> Result<()> {
        if self.charged.saturating_add(n) > MAX_TOTAL_CHARS {
            return Err("PDF 텍스트 제공 한도에 도달했습니다.".into());
        }
        self.charged += n;
        Ok(())
    }

    fn allowed(&self, page: usize) -> bool {
        page > 0 && page <= self.pages.len() && self.page.is_none_or(|p| p == page)
    }

    fn remember(&mut self, page: usize) {
        if !self.used_pages.contains(&page) {
            self.used_pages.push(page);
        }
    }

    pub(super) fn execute(&mut self, name: &str, args: &Value) -> Result<Value> {
        self.calls += 1;
        if self.calls > 8 {
            return Err("PDF 읽기 요청 횟수 한도입니다.".into());
        }
        match name {
            "read_pdf_pages" => {
                let start = args["startPage"]
                    .as_u64()
                    .ok_or("시작 페이지가 필요합니다.")? as usize;
                let end = args["endPage"].as_u64().ok_or("끝 페이지가 필요합니다.")? as usize;
                if start == 0
                    || end < start
                    || end - start >= 4
                    || !self.allowed(start)
                    || !self.allowed(end)
                {
                    return Err("허용된 페이지 범위를 확인해 주세요.".into());
                }
                let mut items = vec![];
                let mut remaining = MAX_TOOL_CHARS;
                let offset = args["startOffset"].as_u64().unwrap_or(0) as usize;
                for p in start..=end {
                    let skip = if p == start { offset } else { 0 };
                    let text: String = self.pages[p - 1]
                        .chars()
                        .skip(skip)
                        .take(remaining)
                        .collect();
                    let n = text.chars().count();
                    let truncated = skip.saturating_add(n) < self.pages[p - 1].chars().count();
                    remaining -= n;
                    items.push(json!({"page":p,"text":text,"truncated":truncated,"nextOffset":skip.saturating_add(n)}));
                    if !text.trim().is_empty() {
                        self.remember(p);
                    }
                }
                self.charge(MAX_TOOL_CHARS - remaining)?;
                Ok(json!({"pages":items,"totalPages":self.pages.len()}))
            }
            "search_pdf_text" if self.scope == "pdf" => {
                let query = strv(&args["query"]);
                if query.is_empty() || query.chars().count() > 300 {
                    return Err("검색어를 확인해 주세요.".into());
                }
                let hits = ranked_chunks(&self.pages, query, None, 6);
                let mut items = vec![];
                let mut size = 0;
                for (page, text) in hits {
                    size += text.chars().count();
                    self.remember(page);
                    items.push(json!({"page":page,"text":text}));
                }
                self.charge(size)?;
                Ok(json!({"matches":items,"totalPages":self.pages.len()}))
            }
            _ => Err("허용되지 않은 PDF 읽기 요청입니다.".into()),
        }
    }

    pub(super) fn fallback(&mut self, question: &str) -> Value {
        let hits = if let Some(page) = self.page {
            vec![(
                page,
                self.pages[page - 1].chars().take(MAX_TOOL_CHARS).collect(),
            )]
        } else {
            let hits = ranked_chunks(&self.pages, question, None, 12);
            if hits.len() >= 4 {
                hits
            } else {
                // Broad questions often have no useful literal match. Sample
                // across the document so the end is represented as well.
                let nonempty: Vec<_> = self
                    .pages
                    .iter()
                    .enumerate()
                    .filter(|(_, p)| !p.trim().is_empty())
                    .collect();
                let n = nonempty.len().min(12);
                (0..n)
                    .map(|i| {
                        let (p, text) = nonempty[if n <= 1 {
                            0
                        } else {
                            i * (nonempty.len() - 1) / (n - 1)
                        }];
                        (p + 1, text.chars().take(1800).collect())
                    })
                    .collect()
            }
        };
        let mut remaining = 24_000;
        let mut items = vec![];
        for (page, text) in hits {
            if remaining == 0 {
                break;
            }
            let text: String = text.chars().take(remaining).collect();
            remaining -= text.chars().count();
            self.remember(page);
            items.push(json!({"page":page,"text":text}));
        }
        json!({"scope":self.scope,"totalPages":self.pages.len(),"excerpts":items,"bounded":true})
    }

    pub(super) fn used_pages(&self) -> &[usize] {
        &self.used_pages
    }
    pub(super) fn total_pages(&self) -> usize {
        self.pages.len()
    }
}

fn ranked_chunks(
    pages: &[String],
    query: &str,
    only: Option<usize>,
    limit: usize,
) -> Vec<(usize, String)> {
    let words: Vec<String> = query
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 2)
        .take(24)
        .map(str::to_owned)
        .collect();
    let mut candidates = vec![];
    for (i, page) in pages.iter().enumerate() {
        if only.is_some_and(|p| p != i + 1) {
            continue;
        }
        let chars: Vec<char> = page.chars().collect();
        for (j, part) in chars.chunks(1800).enumerate() {
            let text: String = part.iter().collect();
            if text.trim().is_empty() {
                continue;
            }
            let lower = text.to_lowercase();
            let score = words.iter().filter(|w| lower.contains(w.as_str())).count();
            if score > 0 {
                candidates.push((score, i + 1, j, text));
            }
            if candidates.len() > limit.saturating_mul(4) {
                candidates.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));
                candidates.truncate(limit);
            }
        }
    }
    candidates.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));
    candidates
        .into_iter()
        .take(limit)
        .map(|(_, p, _, text)| (p, text))
        .collect()
}

pub(super) fn tools(scope: &str) -> Value {
    let mut tools = vec![json!({"type":"function","name":"read_pdf_pages",
        "description":"Read text from allowed PDF pages, at most four consecutive pages per call. Page numbers are one-based. Use startOffset (characters, zero initially) to continue a truncated first page.",
        "strict":true,"parameters":{"type":"object","properties":{"startPage":{"type":"integer"},"endPage":{"type":"integer"},"startOffset":{"type":"integer"}},"required":["startPage","endPage","startOffset"],"additionalProperties":false}})];
    if scope == "pdf" {
        tools.push(json!({"type":"function","name":"search_pdf_text","description":"Search the selected PDF text for relevant page excerpts.",
            "strict":true,"parameters":{"type":"object","properties":{"query":{"type":"string"}},"required":["query"],"additionalProperties":false}}));
    }
    json!(tools)
}

#[cfg(test)]
mod tests {
    use super::*;

    // A small, uncompressed PDF with a standard font and a valid xref table.
    fn synthetic_pdf() -> Vec<u8> {
        let stream = "BT /F1 18 Tf 72 720 Td (Synthetic sensor finding) Tj ET\n";
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>".to_owned(),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".to_owned(),
            format!("<< /Length {} >>\nstream\n{}endstream", stream.len(), stream),
        ];
        let mut pdf = b"%PDF-1.4\n".to_vec();
        let mut offsets = vec![];
        for (i, object) in objects.iter().enumerate() {
            offsets.push(pdf.len());
            pdf.extend_from_slice(format!("{} 0 obj\n{}\nendobj\n", i + 1, object).as_bytes());
        }
        let xref = pdf.len();
        pdf.extend_from_slice(
            format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).as_bytes(),
        );
        for offset in offsets {
            pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
        }
        pdf.extend_from_slice(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
                objects.len() + 1
            )
            .as_bytes(),
        );
        pdf
    }

    #[test]
    fn registered_pdf_roundtrip_rejects_wrong_identity() {
        struct TempLibrary(PathBuf);
        impl Drop for TempLibrary {
            fn drop(&mut self) {
                let temp = std::env::temp_dir().canonicalize().ok();
                if let Ok(path) = self.0.canonicalize() {
                    if path.parent() == temp.as_deref()
                        && path
                            .file_name()
                            .and_then(|n| n.to_str())
                            .is_some_and(|n| n.starts_with("pagedock-pdf124-test-"))
                    {
                        let _ = fs::remove_dir_all(path);
                    }
                }
            }
        }
        let root = std::env::temp_dir().join(format!("pagedock-pdf124-test-{}", id()));
        fs::create_dir(&root).unwrap();
        let library = TempLibrary(root);
        fs::write(library.0.join("synthetic.pdf"), synthetic_pdf()).unwrap();
        let doc = research::ensure_doc(&library.0, "synthetic.pdf").unwrap();
        let did = strv(&doc["id"]);
        let saved = json!({"sessionKind":"pdf","documentId":did,"pdfPath":"synthetic.pdf"});
        let mut request = json!({"allowPdfRead":true,"currentPdfPath":"synthetic.pdf",
            "sourceContext":{"scope":"page","documentId":did,"page":1}});
        let mut reader = PdfReader::open(&library.0, &saved, &request).unwrap();
        let result = reader
            .execute(
                "read_pdf_pages",
                &json!({"startPage":1,"endPage":1,"startOffset":0}),
            )
            .unwrap();
        assert!(strv(&result["pages"][0]["text"]).contains("Synthetic sensor finding"));
        assert_eq!(reader.used_pages(), &[1]);
        request["sourceContext"]["documentId"] = json!("different-document");
        assert!(PdfReader::open(&library.0, &saved, &request).is_err());
        request["sourceContext"]["documentId"] = json!(did);
        request["allowPdfRead"] = json!(false);
        assert!(PdfReader::open(&library.0, &saved, &request).is_err());
    }

    fn synthetic(scope: &str, page: Option<usize>) -> PdfReader {
        PdfReader {
            pages: vec![
                "alpha signal".into(),
                "beta finding".into(),
                "gamma result".into(),
            ],
            scope: scope.into(),
            page,
            charged: 0,
            calls: 0,
            used_pages: vec![],
        }
    }

    #[test]
    fn page_scope_cannot_read_other_pages_or_search() {
        let mut reader = synthetic("page", Some(2));
        assert!(reader
            .execute("read_pdf_pages", &json!({"startPage":1,"endPage":2}))
            .is_err());
        assert!(reader
            .execute("search_pdf_text", &json!({"query":"alpha"}))
            .is_err());
        let result = reader
            .execute("read_pdf_pages", &json!({"startPage":2,"endPage":2}))
            .unwrap();
        assert_eq!(result["pages"][0]["text"], "beta finding");
        assert_eq!(reader.used_pages(), &[2]);
    }

    #[test]
    fn search_and_fallback_keep_page_provenance() {
        let mut reader = synthetic("pdf", None);
        let result = reader
            .execute("search_pdf_text", &json!({"query":"gamma"}))
            .unwrap();
        assert_eq!(result["matches"][0]["page"], 3);
        let fallback = reader.fallback("summarize");
        assert_eq!(fallback["excerpts"].as_array().unwrap().len(), 3);
        assert!(reader.used_pages().contains(&3));
    }
}
