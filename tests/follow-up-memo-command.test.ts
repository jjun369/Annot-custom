import { describe, expect, it } from 'vitest';
import { isMemoSaveCommand } from '../src/components/chat/FollowUpThreadPanel';

describe('follow-up memo command', () => {
  it('recognizes only explicit save requests after trimming punctuation', () => {
    expect(isMemoSaveCommand(' 메모로 저장해 줘. ')).toBe(true);
    expect(isMemoSaveCommand('이 답변 메모로 저장')).toBe(true);
    expect(isMemoSaveCommand('이 답변을 메모로 저장해 줘!')).toBe(true);
    expect(isMemoSaveCommand('이 답변을 요약해 줘')).toBe(false);
    expect(isMemoSaveCommand('메모 저장할까요?')).toBe(false);
  });
});
