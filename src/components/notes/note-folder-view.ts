import { folderDescendantIds, type NoteFolder } from './folder-tree';

type FiledItem = { kind: string; folderId?: string | null };

/** A folder includes its descendants. Unrecognized assignments remain visible under unfiled. */
export function itemsInFolder<T extends FiledItem>(items: T[], folders: NoteFolder[], selection: string | null | undefined): T[] {
  if (selection === undefined) return items;
  const known = new Set(folders.map((folder) => folder.id));
  const descendants = selection === null ? null : folderDescendantIds(folders, selection);
  return items.filter((item) => {
    if (item.kind !== 'memo') return false;
    const id = item.folderId && known.has(item.folderId) ? item.folderId : null;
    return selection === null ? id === null : id !== null && Boolean(descendants?.has(id));
  });
}

/** A duplicate keeps its existing location even if the detail response is unavailable. */
export function savedNoteFolder(result: { folderId?: string | null; duplicate: boolean }, detailFolder: string | null | undefined, requested: string | null): string | null {
  if (result.folderId !== undefined) return result.folderId;
  if (detailFolder !== undefined) return detailFolder;
  return result.duplicate ? null : requested;
}
