import { describe, expect, test } from 'vitest';
import { itemsInFolder, savedNoteFolder } from '@/components/notes/note-folder-view';

const folders = [
  { id: 'parent', name: '상위', parentId: null },
  { id: 'child', name: '하위', parentId: 'parent' },
  { id: 'other', name: '다른 폴더', parentId: null },
];
const items = [
  { id: 'a', kind: 'memo', folderId: 'parent' },
  { id: 'b', kind: 'memo', folderId: 'child' },
  { id: 'c', kind: 'memo', folderId: 'other' },
  { id: 'd', kind: 'memo', folderId: null },
  { id: 'e', kind: 'memo', folderId: 'missing' },
  { id: 'f', kind: 'topic' },
];

describe('note folder view', () => {
  test('shows descendants in a branch and keeps other record kinds in the full view', () => {
    expect(itemsInFolder(items, folders, 'parent').map((item) => item.id)).toEqual(['a', 'b']);
    expect(itemsInFolder(items, folders, null).map((item) => item.id)).toEqual(['d', 'e']);
    expect(itemsInFolder(items, folders, undefined)).toEqual(items);
  });

  test('uses the stored location for duplicates and respects a stored unfiled location', () => {
    expect(savedNoteFolder({ folderId: 'other', duplicate: true }, undefined, 'child')).toBe('other');
    expect(savedNoteFolder({ folderId: null, duplicate: true }, 'parent', 'child')).toBeNull();
    expect(savedNoteFolder({ duplicate: true }, undefined, 'child')).toBeNull();
    expect(savedNoteFolder({ duplicate: false }, undefined, 'child')).toBe('child');
  });
});
