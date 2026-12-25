import { describe, expect, it } from 'vitest';
import { folderAncestors, folderChildren, folderDescendantIds, folderNoteCounts, folderPath, folderRows, sameFolderName } from '../src/components/notes/folder-tree';
import type { NoteFolder } from '../src/components/notes/folder-tree';

const folders: NoteFolder[] = [
  { id: 'a', name: '기술', parentId: null },
  { id: 'b', name: '반도체', parentId: 'a' },
  { id: 'c', name: '공정', parentId: 'b' },
  { id: 'd', name: '읽기', parentId: null },
];

describe('note folder hierarchy', () => {
  it('keeps paths and descendants available for navigation and move validation', () => {
    expect(folderAncestors(folders, 'c').map((folder) => folder.id)).toEqual(['a', 'b', 'c']);
    expect(folderPath(folders, 'c')).toBe('기술 / 반도체 / 공정');
    expect([...folderDescendantIds(folders, 'a')].sort()).toEqual(['a', 'b', 'c']);
    expect(folderRows(folders, new Set(['a'])).map(({ folder, depth }) => [folder.id, depth]).sort()).toEqual([
      ['a', 0], ['b', 1], ['d', 0],
    ]);
  });

  it('counts notes in subfolders and treats unknown folders as unfiled', () => {
    const counts = folderNoteCounts(folders, ['a', 'b', 'c', 'c', 'd', null, 'missing']);
    expect([...['a', 'b', 'c', 'd', null].map((id) => counts.get(id))]).toEqual([4, 3, 2, 1, 2]);
  });

  it('keeps orphaned and cyclic folders visible without looping', () => {
    const invalid: NoteFolder[] = [
      { id: 'x', name: 'X', parentId: 'y' }, { id: 'y', name: 'Y', parentId: 'x' },
      { id: 'z', name: 'Z', parentId: 'gone' }, { id: 'w', name: 'W', parentId: 'z' },
    ];
    expect(folderChildren(invalid).get(null)?.map((folder) => folder.id).sort()).toEqual(['x', 'y', 'z']);
    expect(folderRows(invalid).map(({ folder }) => folder.id).sort()).toEqual(['w', 'x', 'y', 'z']);
    expect(folderAncestors(invalid, 'x').length).toBe(2);
    expect(folderNoteCounts(invalid, ['w', 'x']).get('z')).toBe(1);
  });

  it('compares names after trimming and Unicode normalization', () => {
    expect(sameFolderName('  CIS ', 'cis')).toBe(true);
    expect(sameFolderName('Ａ', 'a')).toBe(true);
    expect(sameFolderName('공정', '설계')).toBe(false);
  });
});
