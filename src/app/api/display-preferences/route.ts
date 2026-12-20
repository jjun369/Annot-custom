import { NextRequest, NextResponse } from 'next/server';
import { readDisplayPreferences, updateDisplayPreferences, type DisplayPreferences } from '@/lib/display-preferences';

export async function GET() {
  return NextResponse.json(await readDisplayPreferences(), { headers: { 'Cache-Control': 'no-store' } });
}

export async function PATCH(request: NextRequest) {
  try {
    const value = await request.json() as Record<string, unknown>;
    const updates: Partial<Pick<DisplayPreferences, 'theme' | 'noteFontSize' | 'noteLineHeight' | 'pdfPaperBrightness'>> = {};
    if (Object.hasOwn(value, 'theme')) {
      if (value.theme !== 'system' && value.theme !== 'light' && value.theme !== 'dark') return NextResponse.json({ error: '화면 테마 값이 올바르지 않습니다.' }, { status: 400 });
      updates.theme = value.theme;
    }
    if (Object.hasOwn(value, 'noteFontSize')) {
      if (typeof value.noteFontSize !== 'number' || !Number.isInteger(value.noteFontSize) || value.noteFontSize < 14 || value.noteFontSize > 20) return NextResponse.json({ error: '노트 글자 크기가 올바르지 않습니다.' }, { status: 400 });
      updates.noteFontSize = value.noteFontSize;
    }
    if (Object.hasOwn(value, 'noteLineHeight')) {
      if (value.noteLineHeight !== 1.5 && value.noteLineHeight !== 1.75 && value.noteLineHeight !== 2) return NextResponse.json({ error: '노트 줄 간격이 올바르지 않습니다.' }, { status: 400 });
      updates.noteLineHeight = value.noteLineHeight;
    }
    if (Object.hasOwn(value, 'pdfPaperBrightness')) {
      if (value.pdfPaperBrightness !== 70 && value.pdfPaperBrightness !== 85 && value.pdfPaperBrightness !== 100) return NextResponse.json({ error: 'PDF 밝기 값이 올바르지 않습니다.' }, { status: 400 });
      updates.pdfPaperBrightness = value.pdfPaperBrightness;
    }
    return NextResponse.json(await updateDisplayPreferences(updates), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : '화면 설정을 저장하지 못했습니다.' }, { status: 500 });
  }
}
