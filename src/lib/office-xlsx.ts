import path from 'node:path';
import { promisify } from 'node:util';
import { crc32, inflateRaw } from 'node:zlib';
import { parser } from 'sax';

export const MAX_OFFICE_WORKBOOK_BYTES = 12 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 64 * 1024 * 1024;
const MAX_PART_BYTES = 16 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 1_024;
const MAX_SHEETS = 24;
const MAX_ROWS = 15_000;
const MAX_CELLS = 150_000;
const MAX_CELLS_PER_ROW = 256;
const MAX_TEXT_PER_CELL = 8_192;
const MAX_FORMULA_CHARS = 8_192;
const MAX_MERGES = 4_096;
const MAX_PARSE_MS = 10_000;
const MAX_EXCEL_ROW = 1_048_576;
const MAX_EXCEL_COLUMN = 16_384;
const decompress = promisify(inflateRaw);

export class OfficeSourceError extends Error {
  constructor(readonly code: 'invalid' | 'too_large' | 'timed_out' | 'stale' | 'not_found', message: string) {
    super(message);
    this.name = 'OfficeSourceError';
  }
}

export interface OfficeCell {
  reference: string;
  column: number;
  header: string;
  value: string | null;
  formula: string | null;
  cachedValue: string | null;
  formulaType?: string;
}

export interface OfficeSheetRow {
  row: number;
  range: string;
  text: string;
  cells: OfficeCell[];
}

export interface OfficeSheet {
  id: string;
  name: string;
  headerRows: number[];
  rows: OfficeSheetRow[];
}

type CellPosition = { column: number; row: number };
type CellRange = { start: CellPosition; end: CellPosition };
type RawCell = Omit<OfficeCell, 'header'>;
type RawRow = { row: number; cells: RawCell[] };
type Budget = { deadline: number; rows: number; cells: number; projectedChars: number };

function invalid(message = '올바른 XLSX 통합 문서를 읽을 수 없습니다.'): never {
  throw new OfficeSourceError('invalid', message);
}

function tooLarge(): never {
  throw new OfficeSourceError('too_large', 'Excel 파일의 크기, 시트, 셀 또는 텍스트가 처리 한도를 넘습니다.');
}

function checkDeadline(budget: Budget): void {
  if (performance.now() > budget.deadline) throw new OfficeSourceError('timed_out', 'Excel 파일 읽기 시간이 제한을 넘었습니다.');
}

// Check central-directory sizes before inflation and enforce the actual decompressed output limit with zlib.
// The archive stays in memory. Part names are lookup keys and are never used as file paths.
function readArchive(bytes: Buffer, budget: Budget) {
  if (bytes.length > MAX_OFFICE_WORKBOOK_BYTES) tooLarge();
  if (bytes.length < 22 || bytes.readUInt32LE(0) !== 0x04034b50) invalid('암호화된 파일이나 XLSX가 아닌 파일은 읽을 수 없습니다.');
  let end = bytes.length - 22;
  const earliest = Math.max(0, end - 0xFFFF);
  while (end >= earliest && (bytes.readUInt32LE(end) !== 0x06054b50 || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length)) end -= 1;
  if (end < earliest) invalid();
  const count = bytes.readUInt16LE(end + 10);
  if (count > MAX_ARCHIVE_ENTRIES) tooLarge();
  const directory = bytes.readUInt32LE(end + 16);
  if (bytes.readUInt16LE(end + 4) || bytes.readUInt16LE(end + 6) || bytes.readUInt16LE(end + 8) !== count
    || directory + bytes.readUInt32LE(end + 12) !== end) invalid();

  const parts = new Map<string, { compressed: number; expanded: number; method: number; offset: number; crc: number }>();
  const decode = new TextDecoder('utf-8', { fatal: true });
  let offset = directory;
  let totalExpanded = 0;
  for (let index = 0; index < count; index += 1) {
    checkDeadline(budget);
    if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) invalid();
    const flags = bytes.readUInt16LE(offset + 8);
    const method = bytes.readUInt16LE(offset + 10);
    const crc = bytes.readUInt32LE(offset + 16);
    const compressed = bytes.readUInt32LE(offset + 20);
    const expanded = bytes.readUInt32LE(offset + 24);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const next = offset + 46 + nameLength + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
    if (flags & 1) invalid('암호화된 Excel 파일은 읽을 수 없습니다.');
    if (!nameLength || next > end || (method !== 0 && method !== 8) || bytes.readUInt16LE(offset + 34)) invalid();
    const name = decode.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    const localHeader = bytes.readUInt32LE(offset + 42);
    if (localHeader + 30 > directory || bytes.readUInt32LE(localHeader) !== 0x04034b50
      || bytes.readUInt16LE(localHeader + 8) !== method || (bytes.readUInt16LE(localHeader + 6) & 1)) invalid();
    const dataStart = localHeader + 30 + bytes.readUInt16LE(localHeader + 26) + bytes.readUInt16LE(localHeader + 28);
    if (dataStart + compressed > directory || name.includes('\\') || name.startsWith('/') || /[\u0000-\u001f:]/u.test(name)
      || name.split('/').includes('..') || parts.has(name)) invalid();
    if (/vbaProject\.bin$/iu.test(name)) invalid('매크로 포함 통합 문서는 등록할 수 없습니다.');
    totalExpanded += expanded;
    if (expanded > MAX_PART_BYTES || totalExpanded > MAX_EXPANDED_BYTES) tooLarge();
    parts.set(name, { method, crc, compressed, expanded, offset: dataStart });
    offset = next;
  }
  if (offset !== end) invalid();

  return async (name: string, optional = false): Promise<string | undefined> => {
    const part = parts.get(name);
    if (!part) {
      if (optional) return undefined;
      return invalid('필수 Excel 통합 문서 정보를 찾을 수 없습니다.');
    }
    checkDeadline(budget);
    const input = bytes.subarray(part.offset, part.offset + part.compressed);
    const output = part.method === 0 ? input : await decompress(input, { maxOutputLength: Math.max(1, part.expanded) });
    checkDeadline(budget);
    if (output.length !== part.expanded || crc32(output) !== part.crc) invalid();
    const encoding = output[0] === 0xFF && output[1] === 0xFE ? 'utf-16le'
      : output[0] === 0xFE && output[1] === 0xFF ? 'utf-16be' : 'utf-8';
    return new TextDecoder(encoding, { fatal: true }).decode(output);
  };
}

function readXml(xml: string, root: string, budget: Budget, events: {
  open?: (name: string, attrs: Record<string, string>, parents: string[]) => void;
  close?: (name: string, parents: string[]) => void;
  text?: (value: string, parents: string[]) => void;
}): void {
  const reader = parser(true, { strictEntities: true, position: false });
  const stack: string[] = [];
  let seenRoot = false;
  reader.onerror = () => invalid('Excel 내부 XML이 손상되었습니다.');
  reader.ondoctype = () => invalid('DTD 포함 Excel 내부 XML은 지원하지 않습니다.');
  reader.onopentag = (tag) => {
    const name = tag.name.split(':').at(-1) ?? tag.name;
    if (stack.length === 0) {
      if (name !== root || seenRoot) invalid();
      seenRoot = true;
    }
    if (stack.length > 48) tooLarge();
    events.open?.(name, tag.attributes, stack);
    stack.push(name);
  };
  reader.onclosetag = () => { const name = stack.pop(); if (name) events.close?.(name, stack); };
  reader.ontext = reader.oncdata = (value) => events.text?.(value, stack);
  for (let offset = 0; offset < xml.length; offset += 16_384) {
    checkDeadline(budget);
    reader.write(xml.slice(offset, offset + 16_384));
  }
  reader.close();
  if (!seenRoot || stack.length) invalid();
}

function workbookTarget(value: string): string {
  const part = decodeURIComponent(value);
  if (!part || /[\\:#?\u0000-\u001f]/u.test(part) || part.split('/').includes('..')) invalid('잘못된 Excel 내부 파일 참조입니다.');
  const target = part.startsWith('/') ? part.slice(1) : path.posix.join('xl', part);
  if (!target.startsWith('xl/')) invalid('Excel 외부 파일 참조는 읽지 않습니다.');
  return target;
}

function readSharedStrings(xml: string | undefined, budget: Budget): string[] {
  const strings: string[] = [];
  if (!xml) return strings;
  let current = '';
  readXml(xml, 'sst', budget, {
    open: (name) => { if (name === 'si') current = ''; },
    text: (text, stack) => {
      if (stack.at(-1) !== 't' || !stack.includes('si') || stack.includes('rPh')) return;
      current += text;
      if (current.length > MAX_TEXT_PER_CELL) tooLarge();
    },
    close: (name) => {
      if (name !== 'si') return;
      if (strings.length >= MAX_CELLS) tooLarge();
      strings.push(current);
    },
  });
  return strings;
}

function cellPosition(reference: string): CellPosition {
  const match = /^([A-Z]{1,3})([1-9][0-9]{0,6})$/u.exec(reference);
  if (!match) return invalid('잘못된 Excel 셀 주소입니다.');
  let column = 0;
  for (const letter of match[1]) column = column * 26 + letter.charCodeAt(0) - 64;
  const row = Number(match[2]);
  if (column > MAX_EXCEL_COLUMN || row > MAX_EXCEL_ROW) invalid('Excel 셀 주소가 지원 범위를 벗어났습니다.');
  return { row, column };
}

function columnName(column: number): string {
  let label = '';
  while (column > 0) {
    column -= 1;
    label = String.fromCharCode(65 + column % 26) + label;
    column = Math.floor(column / 26);
  }
  return label;
}

function mergeRange(reference: string): CellRange {
  const cells = reference.split(':');
  if (cells.length !== 2) invalid('잘못된 Excel 병합 범위입니다.');
  const start = cellPosition(cells[0]);
  const end = cellPosition(cells[1]);
  if (start.row > end.row || start.column > end.column) invalid('잘못된 Excel 병합 범위입니다.');
  return { start, end };
}

type PendingCell = { reference: string; column: number; type?: string; value: string | null; inline: string; formula: string | null; formulaType?: string };

function resolveCell(cell: PendingCell, shared: string[]): RawCell | null {
  let value = cell.type === 'inlineStr' ? cell.inline : cell.value;
  if (cell.type === 's' && value !== null) {
    if (!/^\d+$/u.test(value) || shared[Number(value)] === undefined) invalid('Excel 공유 문자열 참조를 찾을 수 없습니다.');
    value = shared[Number(value)];
  }
  if (cell.type === 'b' && value !== null) value = value === '1' ? 'TRUE' : 'FALSE';
  if (value === null && cell.formula === null) return null;
  return { reference: cell.reference, column: cell.column, value: cell.formula === null ? value : null,
    formula: cell.formula, cachedValue: cell.formula === null ? null : value, ...(cell.formulaType ? { formulaType: cell.formulaType } : {}) };
}

function parseWorksheet(xml: string, shared: string[], budget: Budget): { rows: RawRow[]; merges: CellRange[] } {
  const rows: RawRow[] = [];
  const merges: CellRange[] = [];
  let row: RawRow | null = null;
  let cell: PendingCell | null = null;
  let lastRow = 0;
  let lastColumn = 0;
  let cellsThisRow = 0;
  readXml(xml, 'worksheet', budget, {
    open: (name, attrs, stack) => {
      if (name === 'row' && stack.at(-1) === 'sheetData') {
        const number = attrs.r ? Number(attrs.r) : lastRow + 1;
        if (!Number.isInteger(number) || number <= lastRow || number > MAX_EXCEL_ROW) invalid('잘못된 Excel 행 번호입니다.');
        if (++budget.rows > MAX_ROWS) tooLarge();
        row = { row: number, cells: [] };
        lastRow = number;
        lastColumn = 0;
        cellsThisRow = 0;
      } else if (name === 'c' && row && stack.at(-1) === 'row') {
        if (++budget.cells > MAX_CELLS || ++cellsThisRow > MAX_CELLS_PER_ROW) tooLarge();
        const reference = attrs.r ?? `${columnName(lastColumn + 1)}${row.row}`;
        const position = cellPosition(reference);
        if (position.row !== row.row || position.column <= lastColumn) invalid('잘못된 Excel 셀 주소 순서입니다.');
        lastColumn = position.column;
        cell = { reference, column: lastColumn, type: attrs.t, value: null, inline: '', formula: null };
      } else if (name === 'f' && cell && stack.at(-1) === 'c') {
        cell.formula = '';
        cell.formulaType = attrs.t;
      } else if (name === 'v' && cell && stack.at(-1) === 'c') {
        cell.value = '';
      } else if (name === 'mergeCell' && attrs.ref && stack.at(-1) === 'mergeCells') {
        if (merges.length >= MAX_MERGES) tooLarge();
        merges.push(mergeRange(attrs.ref));
      }
    },
    text: (text, stack) => {
      if (!cell) return;
      const tag = stack.at(-1);
      if (tag === 'f' && stack.at(-2) === 'c') cell.formula = (cell.formula ?? '') + text;
      else if (tag === 'v' && stack.at(-2) === 'c') cell.value = (cell.value ?? '') + text;
      else if (tag === 't' && stack.includes('is') && !stack.includes('rPh')) cell.inline += text;
      if ((cell.formula?.length ?? 0) > MAX_FORMULA_CHARS || (cell.value?.length ?? 0) > MAX_TEXT_PER_CELL || cell.inline.length > MAX_TEXT_PER_CELL) tooLarge();
    },
    close: (name, stack) => {
      if (name === 'c' && cell && row && stack.at(-1) === 'row') {
        const value = resolveCell(cell, shared);
        if (value) row.cells.push(value);
        cell = null;
      } else if (name === 'row' && row && stack.at(-1) === 'sheetData') {
        if (row.cells.length) rows.push(row);
        row = null;
      }
    },
  });
  return { rows, merges };
}

function headerCell(cell?: RawCell): string | undefined {
  const text = (cell?.value ?? cell?.cachedValue)?.trim();
  return text || undefined;
}

function projectRows(rows: RawRow[], merges: CellRange[], budget: Budget): Pick<OfficeSheet, 'headerRows' | 'rows'> {
  const first = rows[0];
  if (!first) return { headerRows: [], rows: [] };
  if (rows.length === 1) {
    const cells = first.cells.map((cell) => ({ ...cell, header: columnName(cell.column) }));
    return { headerRows: [], rows: [projectRow(first.row, cells, budget)] };
  }
  const firstRowMerges = merges.filter((range) => range.start.row === first.row);
  const hasGroupedHeading = firstRowMerges.some((range) => range.end.column > range.start.column);
  const next = rows[1];
  const useSecondHeader = hasGroupedHeading && next.row === first.row + 1
    && next.cells.filter((cell) => /^[\p{L}_][\p{L}\p{N} _./()%-]*$/u.test(headerCell(cell) ?? '')).length >= 2;
  const lastHeader = Math.max(first.row, useSecondHeader ? next.row : first.row,
    ...firstRowMerges.map((range) => range.end.row <= first.row + 2 ? range.end.row : first.row));
  const headers = rows.filter((row) => row.row <= lastHeader);
  const valuesByRow = new Map(headers.map((row) => [row.row, new Map(row.cells.map((cell) => [cell.column, headerCell(cell)]))]));
  const aliases = new Map<number, string>();
  const getHeader = (column: number): string => {
    const cached = aliases.get(column);
    if (cached) return cached;
    const labels = new Set<string>();
    for (const headerRow of headers) {
      const merge = merges.find(({ start, end }) => start.row <= headerRow.row && end.row >= headerRow.row && start.column <= column && end.column >= column);
      const value = valuesByRow.get(headerRow.row)?.get(column)
        ?? (merge ? valuesByRow.get(merge.start.row)?.get(merge.start.column) : undefined);
      if (value) labels.add(value);
    }
    const label = [...labels].join(' / ') || columnName(column);
    aliases.set(column, label);
    return label;
  };
  return {
    headerRows: headers.map(({ row }) => row),
    rows: rows.filter(({ row }) => row > lastHeader).map((entry) => {
      checkDeadline(budget);
      return projectRow(entry.row, entry.cells.map((cell) => ({ ...cell, header: getHeader(cell.column) })), budget);
    }),
  };
}

function projectRow(row: number, cells: OfficeCell[], budget: Budget): OfficeSheetRow {
  const start = cells[0].reference;
  const end = cells.at(-1)!.reference;
  const text = cells.map((cell) => cell.formula === null
    ? `${cell.header}: ${cell.value ?? ''}`
    : `${cell.header}: ${cell.cachedValue ?? '(캐시 값 없음)'} (수식 ${cell.formula ? `=${cell.formula}` : cell.formulaType ?? '본문 없음'})`).join(' | ');
  budget.projectedChars += text.length;
  if (text.length > 65_536 || budget.projectedChars > 16_000_000) tooLarge();
  return { row, range: start === end ? start : `${start}:${end}`, text, cells };
}

export async function parseOfficeWorkbook(bytes: Buffer): Promise<OfficeSheet[]> {
  const budget = { deadline: performance.now() + MAX_PARSE_MS, rows: 0, cells: 0, projectedChars: 0 };
  try {
    const readPart = readArchive(bytes, budget);
    const types = await readPart('[Content_Types].xml');
    if (/macroEnabled|vbaProject/iu.test(types ?? '')) invalid('매크로 포함 통합 문서는 등록할 수 없습니다.');
    const relationships = new Map<string, { type: string; target: string }>();
    readXml((await readPart('xl/_rels/workbook.xml.rels'))!, 'Relationships', budget, { open: (name, attrs) => {
      if (name !== 'Relationship' || /^external$/iu.test(attrs.TargetMode ?? '') || !attrs.Id || !attrs.Type || !attrs.Target) return;
      if (relationships.has(attrs.Id)) invalid('Excel 내부 참조 ID가 중복되었습니다.');
      relationships.set(attrs.Id, { type: attrs.Type, target: attrs.Target });
    } });
    const descriptors: { id: string; name: string; part: string }[] = [];
    readXml((await readPart('xl/workbook.xml'))!, 'workbook', budget, { open: (name, attrs, stack) => {
      if (name !== 'sheet' || stack.at(-1) !== 'sheets') return;
      const linkId = attrs['r:id'] ?? Object.entries(attrs).find(([key]) => key.endsWith(':id'))?.[1];
      const link = linkId ? relationships.get(linkId) : undefined;
      if (!link) return invalid('Excel 시트 참조를 찾을 수 없습니다.');
      if (!link.type.endsWith('/worksheet')) return;
      if (descriptors.length >= MAX_SHEETS) tooLarge();
      if (!/^[1-9]\d{0,9}$/u.test(attrs.sheetId ?? '') || !attrs.name || attrs.name.length > 128
        || descriptors.some((sheet) => sheet.id === attrs.sheetId)) invalid('Excel 시트 ID나 이름이 올바르지 않습니다.');
      descriptors.push({ id: attrs.sheetId, name: attrs.name, part: workbookTarget(link.target) });
    } });
    if (descriptors.length === 0) invalid('Excel 워크시트를 찾을 수 없습니다.');
    const stringLink = [...relationships.values()].find((item) => item.type.endsWith('/sharedStrings'));
    const strings = readSharedStrings(stringLink ? await readPart(workbookTarget(stringLink.target)) : await readPart('xl/sharedStrings.xml', true), budget);
    const sheets: OfficeSheet[] = [];
    for (const { id, name, part } of descriptors) {
      const { rows, merges } = parseWorksheet((await readPart(part))!, strings, budget);
      sheets.push({ id, name, ...projectRows(rows, merges, budget) });
    }
    return sheets;
  } catch (error) {
    if (error instanceof OfficeSourceError) throw error;
    return invalid();
  }
}
