import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getPageDockConfigDirectory } from '@/lib/platform-paths';
import { getWorkspaceRoot } from '@/lib/annot-sessions';
import { hashKnowledgeText } from '@/lib/knowledge-store';
import { serializeNotes } from '@/lib/note-write';

const file = path.join(getPageDockConfigDirectory(), 'notes-view', hashKnowledgeText(path.resolve(getWorkspaceRoot()).toLowerCase()) + '.json');

export async function GET() {
  try { return Response.json(JSON.parse(await fs.readFile(file,'utf8'))); }
  catch {
    const root = getWorkspaceRoot();
    const records = await Promise.all(['knowledge-store.json','sources-studio.json'].map((name) =>
      fs.stat(path.join(root,'.annot',name)).then(() => true, () => false)));
    return Response.json({existing:records.some(Boolean)});
  }
}

function keys(value: unknown) {
  return Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && /^[a-zA-Z0-9:_-]{1,220}$/.test(id)))].slice(0,1000) : [];
}

export async function POST(request: Request) {
  const body = await request.json();
  await serializeNotes(async () => {
    await fs.mkdir(path.dirname(file),{recursive:true});
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      let prior;
      try { prior = JSON.parse(await fs.readFile(file,'utf8')); } catch { prior = {}; }
      const state = { pinned:keys(body.pinned ?? prior.pinned), recent:keys(body.recent ?? prior.recent).slice(0,40),
        mode:['recent','pinned','all'].includes(body.mode) ? body.mode : prior.mode,
        last:body.last === 'library' || body.last === 'notes' ? body.last : prior.last };
      await fs.writeFile(temp,JSON.stringify(state),{flag:'wx'});
      await fs.rename(temp,file);
    } finally { await fs.rm(temp,{force:true}); }
  });
  return Response.json({ok:true});
}
