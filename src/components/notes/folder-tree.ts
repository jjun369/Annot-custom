export type NoteFolder = { id: string; name: string; parentId: string | null };
export type FolderSelection = 'all' | string | null;
export type FolderAction =
  | { action: 'create'; name: string; parentId: string | null }
  | { action: 'rename'; id: string; name: string }
  | { action: 'move'; id: string; parentId: string | null }
  | { action: 'delete'; id: string };

export type FolderRow = { folder: NoteFolder; depth: number };

/** Keep malformed or orphaned folders visible, without following cycles. */
export function folderChildren(folders: NoteFolder[]): Map<string | null, NoteFolder[]> {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const children = new Map<string | null, NoteFolder[]>();
  for (const folder of folders) {
    let parent = folder.parentId !== null && byId.has(folder.parentId) ? folder.parentId : null;
    const seen = new Set<string>();
    let cursor = parent;
    while (cursor !== null) {
      if (cursor === folder.id) { parent = null; break; }
      if (seen.has(cursor) || !byId.has(cursor)) break;
      seen.add(cursor);
      cursor = byId.get(cursor)?.parentId ?? null;
    }
    const group = children.get(parent) ?? [];
    group.push(folder);
    children.set(parent, group);
  }
  const compare = new Intl.Collator('ko-KR', { numeric: true, sensitivity: 'base' });
  for (const group of children.values()) group.sort((a, b) => compare.compare(a.name, b.name) || a.id.localeCompare(b.id));
  return children;
}

export function folderAncestors(folders: NoteFolder[], id: string): NoteFolder[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const result: NoteFolder[] = [];
  const seen = new Set<string>();
  let cursor: string | null = id;
  while (cursor !== null && !seen.has(cursor)) {
    seen.add(cursor);
    const folder = byId.get(cursor);
    if (!folder) break;
    result.unshift(folder);
    cursor = folder.parentId;
  }
  return result;
}

export function folderDescendantIds(folders: NoteFolder[], id: string): Set<string> {
  const children = folderChildren(folders);
  const seen = new Set<string>();
  const pending = [id];
  while (pending.length) {
    const current = pending.pop()!;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const child of children.get(current) ?? []) pending.push(child.id);
  }
  return seen;
}

export function folderRows(folders: NoteFolder[], expanded?: ReadonlySet<string>): FolderRow[] {
  const children = folderChildren(folders);
  const pending = (children.get(null) ?? []).map((folder) => ({ folder, depth: 0 })).reverse();
  const rows: FolderRow[] = [];
  const seen = new Set<string>();
  while (pending.length) {
    const row = pending.pop()!;
    if (seen.has(row.folder.id)) continue;
    seen.add(row.folder.id);
    rows.push(row);
    if (!expanded || expanded.has(row.folder.id)) {
      const group = children.get(row.folder.id) ?? [];
      for (let i = group.length - 1; i >= 0; i--) pending.push({ folder: group[i], depth: row.depth + 1 });
    }
  }
  return rows;
}

/** Counts include notes in all descendants. Unknown folder IDs are treated as unfiled. */
export function folderNoteCounts(folders: NoteFolder[], noteFolderIds: Array<string | null>): Map<string | null, number> {
  const children = folderChildren(folders);
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const counts = new Map<string | null, number>([[null, 0]]);
  for (const folder of folders) counts.set(folder.id, 0);
  for (const id of noteFolderIds) {
    const key = id !== null && byId.has(id) ? id : null;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const rows = folderRows(folders);
  for (let i = rows.length - 1; i >= 0; i--) {
    const folder = rows[i].folder;
    const parent = folder.parentId;
    // A malformed parent appears at the root in folderChildren.
    if (parent !== null && (children.get(parent) ?? []).some((child) => child.id === folder.id)) {
      counts.set(parent, (counts.get(parent) ?? 0) + (counts.get(folder.id) ?? 0));
    }
  }
  return counts;
}

export function folderPath(folders: NoteFolder[], id: string): string {
  return folderAncestors(folders, id).map((folder) => folder.name).join(' / ');
}

export function sameFolderName(a: string, b: string): boolean {
  return a.trim().normalize('NFKC').toLocaleLowerCase('ko-KR') === b.trim().normalize('NFKC').toLocaleLowerCase('ko-KR');
}
