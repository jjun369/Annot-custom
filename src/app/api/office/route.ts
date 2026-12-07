import { spawn } from 'node:child_process';
import path from 'node:path';
import { NextRequest, NextResponse } from 'next/server';
import { getOfficeOriginal, listOfficeDocuments, OfficeSourceError, readOfficeWorkbook, registerOfficeWorkbook } from '@/lib/office-sources';
import { MAX_OFFICE_WORKBOOK_BYTES } from '@/lib/office-xlsx';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PREVIEW_PAGE_SIZE = 12;
const NO_STORE = { 'Cache-Control': 'no-store' };
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function errorResponse(error: unknown) {
  if (!(error instanceof OfficeSourceError)) return NextResponse.json({ error: 'Office 자료를 처리하지 못했습니다.' }, { status: 500, headers: NO_STORE });
  const status = { invalid: 400, too_large: 413, timed_out: 408, stale: 409, not_found: 404 }[error.code];
  return NextResponse.json({ error: error.message, code: error.code }, { status, headers: NO_STORE });
}

function canOpenOriginal() {
  return process.platform === 'win32' && process.env.PAGEDOCK_DESKTOP === '1'
    && Boolean(process.env.PAGEDOCK_DESKTOP_TOKEN && process.env.SystemRoot && path.win32.isAbsolute(process.env.SystemRoot));
}

async function boundedBody(request: NextRequest, limit: number): Promise<Buffer> {
  const declaredLength = request.headers.get('content-length');
  if ((declaredLength !== null && (!/^\d+$/u.test(declaredLength) || Number(declaredLength) > limit)) || !request.body) {
    throw new OfficeSourceError('too_large', 'Office 요청 크기가 허용 범위를 벗어났습니다.');
  }
  const reader = request.body.getReader();
  const chunks: Buffer[] = [];
  let length = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > limit) {
        await reader.cancel().catch(() => undefined);
        throw new OfficeSourceError('too_large', 'Office 요청 크기가 허용 범위를 벗어났습니다.');
      }
      chunks.push(Buffer.from(chunk.value.buffer, chunk.value.byteOffset, chunk.value.byteLength));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, length);
}

export async function GET(request: NextRequest) {
  try {
    const query = request.nextUrl.searchParams;
    const id = query.get('document');
    if (!id) return NextResponse.json({ documents: await listOfficeDocuments(), canOpenOriginal: canOpenOriginal() }, { headers: NO_STORE });
    if (query.get('download') === '1') {
      const { document, bytes } = await getOfficeOriginal(id);
      return new NextResponse(new Uint8Array(bytes), { headers: {
        ...NO_STORE, 'Content-Type': XLSX_MIME,
        'Content-Length': String(bytes.length), 'Content-Disposition': `attachment; filename="workbook.xlsx"; filename*=UTF-8''${encodeURIComponent(document.name.toWellFormed())}`,
        'X-Content-Type-Options': 'nosniff',
      } });
    }
    const { document, sheets } = await readOfficeWorkbook(id);
    const requestedSheet = query.get('sheet');
    const sheet = requestedSheet ? sheets.find((item) => item.id === requestedSheet) : sheets[0];
    if (!sheet) throw new OfficeSourceError('not_found', 'Excel 시트를 찾을 수 없습니다.');
    const selected = query.get('row');
    const selectedIndex = selected && /^[1-9]\d{0,6}$/u.test(selected) ? sheet.rows.findIndex((item) => item.row === Number(selected)) : -1;
    if (selected && selectedIndex < 0) throw new OfficeSourceError('not_found', 'Excel 근거 행을 찾을 수 없습니다.');
    const requestedPage = query.get('page') ?? '1';
    if (!/^[1-9]\d{0,4}$/u.test(requestedPage)) throw new OfficeSourceError('invalid', '잘못된 Excel 미리보기 페이지입니다.');
    const lastPage = Math.max(1, Math.ceil(sheet.rows.length / PREVIEW_PAGE_SIZE));
    const page = selectedIndex >= 0 ? 1 + Math.floor(selectedIndex / PREVIEW_PAGE_SIZE) : Math.min(lastPage, Number(requestedPage));
    const start = (page - 1) * PREVIEW_PAGE_SIZE;
    return NextResponse.json({ document, sheets: sheets.map(({ id, name, rows, headerRows }) => ({ id, name, headerRows, rowCount: rows.length })),
      sheetId: sheet.id, selectedRow: selectedIndex >= 0 ? sheet.rows[selectedIndex].row : null,
      rows: sheet.rows.slice(start, start + PREVIEW_PAGE_SIZE).map(({ cells, row, range }) => ({ cells, row, range })), page, lastPage,
    }, { headers: NO_STORE });
  } catch (error) { return errorResponse(error); }
}

export async function POST(request: NextRequest) {
  try {
    const contentType = request.headers.get('content-type') ?? '';
    if (contentType === XLSX_MIME) {
      const encodedName = request.headers.get('x-pagedock-workbook') ?? '';
      if (!encodedName || encodedName.length > 2_000) throw new OfficeSourceError('invalid', '등록할 xlsx 파일을 선택해 주세요.');
      let name: string;
      try { name = decodeURIComponent(encodedName); } catch { throw new OfficeSourceError('invalid', '잘못된 Excel 파일 이름입니다.'); }
      const document = await registerOfficeWorkbook(name, await boundedBody(request, MAX_OFFICE_WORKBOOK_BYTES));
      return NextResponse.json({ document }, { status: 201, headers: NO_STORE });
    }
    if (!contentType.startsWith('application/json') || !canOpenOriginal()) {
      throw new OfficeSourceError('invalid', 'Windows 데스크톱 앱에서 원본을 열거나 원본 다운로드를 사용해 주세요.');
    }
    let body: { action?: unknown; document?: unknown };
    const bytes = await boundedBody(request, 1_024);
    try { body = JSON.parse(bytes.toString('utf8')); } catch { throw new OfficeSourceError('invalid', '잘못된 Office 요청입니다.'); }
    if (body?.action !== 'open' || typeof body.document !== 'string') throw new OfficeSourceError('invalid', '등록된 Excel 자료를 선택해 주세요.');
    const { file } = await getOfficeOriginal(body.document);
    await new Promise<void>((resolve, reject) => {
      const explorer = spawn(path.win32.join(process.env.SystemRoot!, 'explorer.exe'), [file], { detached: true, stdio: 'ignore', windowsHide: true });
      explorer.once('error', reject);
      explorer.once('spawn', () => { explorer.unref(); resolve(); });
    });
    return NextResponse.json({ opened: true }, { headers: NO_STORE });
  } catch (error) { return errorResponse(error); }
}
