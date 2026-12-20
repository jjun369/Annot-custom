import { mergeHighlights } from '@/lib/highlight-utils';
import { getWorkKindLabel, isWorkDone } from '@/lib/highlight-work';
import { selectWorkEvidenceGroups } from '@/lib/work-evidence';
import type { Highlight as PdfHighlight } from '@/types';

function basename(value: string) {
  return value.split(/[\\/]/).pop() || '';
}

function escapeMarkdownBlock(value: string): string {
  return value
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.replace(/^>/, '\\>'))
    .join('\n');
}

function compareHighlights(a: PdfHighlight, b: PdfHighlight): number {
  if (a.page !== b.page) {
    return a.page - b.page;
  }

  const aRect = a.rects?.[0] ?? a.position;
  const bRect = b.rects?.[0] ?? b.position;
  if (Math.abs(aRect.y - bRect.y) > 0.0005) {
    return aRect.y - bRect.y;
  }

  return aRect.x - bRect.x;
}

function formatSection(
  title: string,
  highlights: PdfHighlight[],
): string[] {
  if (highlights.length === 0) {
    return [`## ${title}`, '', 'None.', ''];
  }

  const lines = [`## ${title}`, ''];

  highlights.forEach((highlight, index) => {
    lines.push(`### ${index + 1}. Page ${highlight.page}`);
    lines.push('');
    lines.push(`> ${escapeMarkdownBlock(highlight.text)}`);

    if (highlight.note?.trim()) {
      lines.push('');
      lines.push(`Memo: ${highlight.note.trim()}`);
    }

    lines.push('');
  });

  return lines;
}

export function buildPdfHighlightsMarkdown(pdfPath: string, highlights: PdfHighlight[]): string {
  const normalizedHighlights = mergeHighlights(highlights).sort(compareHighlights);
  const yellowHighlights = normalizedHighlights.filter((highlight) => highlight.type === 'important');
  const redHighlights = normalizedHighlights.filter((highlight) => highlight.type === 'unknown');
  const title = basename(pdfPath).replace(/\.pdf$/i, '');

  return [
    `# ${title} Highlights`,
    '',
    `Source PDF: \`${pdfPath}\``,
    `Generated: ${new Date().toISOString()}`,
    '',
    ...formatSection('Yellow Highlights', yellowHighlights),
    ...formatSection('Red Highlights', redHighlights),
  ].join('\n').trimEnd() + '\n';
}

export function getPdfHighlightsMarkdownFileName(pdfPath: string): string {
  return `${basename(pdfPath).replace(/\.pdf$/i, '')}.highlights.md`;
}

function escapeMarkdownHeading(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim().replace(/#/g, '\\#');
}

function fallbackWorkHeading(highlight: PdfHighlight): string {
  const excerpt = escapeMarkdownHeading(highlight.text);
  return excerpt.length > 100 ? `${excerpt.slice(0, 97)}...` : excerpt || '원문 근거';
}

function buildPdfSourceLink(pdfPath: string, page: number): string {
  return `/?pdf=${encodeURIComponent(pdfPath)}&page=${page}`;
}

function formatWorkEvidenceSection(
  title: string,
  highlights: PdfHighlight[],
  pdfPath: string,
): string[] {
  if (highlights.length === 0) return [`## ${title}`, '', 'None.', ''];

  const lines = [`## ${title}`, ''];
  highlights.forEach((highlight, index) => {
    const kind = highlight.workKind!;
    const label = getWorkKindLabel(kind).toUpperCase();
    const isDone = isWorkDone(highlight);
    const heading = escapeMarkdownHeading(highlight.note || '') || fallbackWorkHeading(highlight);
    const prefix = kind === 'finding' ? 'FINDING' : `${isDone ? '✓ ' : ''}${label}`;

    lines.push(`### ${index + 1}. ${prefix} — ${heading}`);
    lines.push('');
    lines.push(`> ${escapeMarkdownBlock(highlight.text)}`);
    lines.push('');
    lines.push(`[p. ${highlight.page}](${buildPdfSourceLink(pdfPath, highlight.page)})`);
    lines.push('');
  });
  return lines;
}

/**
 * A compact, current-PDF brief for meeting or working notes. It exports only
 * highlights explicitly promoted to a Work classification, never all marks.
 */
export function buildPdfEvidenceBriefMarkdown(pdfPath: string, highlights: PdfHighlight[]): string {
  const normalizedHighlights = mergeHighlights(highlights).sort(compareHighlights);
  const { findings, openFollowUps, completedFollowUps } = selectWorkEvidenceGroups(normalizedHighlights);
  const title = basename(pdfPath).replace(/\.pdf$/i, '');

  return [
    `# Evidence Brief — ${title}`,
    '',
    `Source PDF: \`${pdfPath}\``,
    `Generated: ${new Date().toISOString()}`,
    '',
    ...formatWorkEvidenceSection('Findings', findings, pdfPath),
    ...formatWorkEvidenceSection('Open Follow-ups', openFollowUps, pdfPath),
    ...formatWorkEvidenceSection('Completed Follow-ups', completedFollowUps, pdfPath),
  ].join('\n').trimEnd() + '\n';
}

export function getPdfEvidenceBriefMarkdownFileName(pdfPath: string): string {
  return `${basename(pdfPath).replace(/\.pdf$/i, '')}.evidence-brief.md`;
}
