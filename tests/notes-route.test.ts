import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, expect, vi } from 'vitest';

test('device recovery, retries and repeated session saves preserve the exact Markdown', async () => {
  const dir = await mkdtemp(path.join(tmpdir(),'pagedock-notes-'));
  vi.stubEnv('LOCALAPPDATA',dir);
  vi.stubEnv('PAGEDOCK_CONFIG_DIR',path.join(dir,'config'));
  vi.stubEnv('PAGEDOCK_ROOT',path.join(dir,'library'));
  try {
    const {GET,POST} = await import('@/app/api/notes/route');
    const url = 'http://localhost/api/notes';
    const text = '# 한국어\n\n|a|b|\n|---|---|\n|1|2|\n\n- [ ] 확인\n\n$E=mc^2$\n' + '장문 '.repeat(300);
    const base = {id:'recovery-12345',session:'session-one',title:'테스트',text,tags:['검증']};
    const post = (extra:object) => POST(new Request(url,{method:'POST',body:JSON.stringify({...base,...extra})}));
    const get = async (q='') => (await GET(new Request(url+q))).json();
    expect((await post({action:'recover'})).ok).toBe(true);
    expect(await get()).toMatchObject({items:[],recovery:[{text}]});
    let {source} = await (await post({action:'save'})).json();
    expect(source.text).toBe(text);
    const noteId = source.recordId;
    expect((await (await post({action:'save'})).json()).source.recordId).toBe(noteId);
    for(let index=0;index<=100;index++){
      const response = await post({action:'save',noteId,expectedUpdatedAt:source.updatedAt,text:text+index});
      expect(response.ok).toBe(true);
      source = (await response.json()).source;
    }
    const detail = await get('?id='+noteId);
    expect(detail.source.text).toBe(text+'100');
    expect(detail.source.originalText).toBe(text);
    expect(detail.history).toHaveLength(1);
    expect((await post({action:'discard'})).ok).toBe(true);
    expect((await get()).recovery).toEqual([]);
    expect((await get()).items).toHaveLength(1);
    const studio = await import('@/lib/sources-studio');
    const old = await studio.createStudioMemo({title:'덮어쓰면 안 됨', text:text.trim()});
    expect(old.recordId).toBe(noteId);
    expect(old.title).toBe('테스트');
    expect(old.text).toBe(text+'100');
    const draft = await studio.createStudioDraft({title:'작성 중',text:'초안 본문'});
    const linked = await studio.linkMemoToDraft(noteId,draft.id,draft.revision);
    expect(linked.references[0].sourceId).toBe(source.id);
    expect((await studio.linkMemoToDraft(noteId,draft.id,draft.revision)).references).toHaveLength(1);
    const { POST: publish } = await import('@/app/api/sources-studio/route');
    const send = async () => (await publish(new (await import('next/server')).NextRequest(url, {method:'POST',
      body:JSON.stringify({action:'publish-draft',id:draft.id,expectedRevision:linked.revision})}))).json();
    const published = await send();
    expect(published.captured).toBe(true);
    expect((await send()).noteId).toBe(published.noteId);
    const saved = await get('?id='+published.noteId);
    expect(saved.note.rawText).toBe('초안 본문');
    expect(saved.note.title).toBe('작성 중');
    expect(saved.note.studioDraft.references[0].title).toBe('테스트');
  } finally {
    vi.unstubAllEnvs();
    await rm(dir,{recursive:true,force:true});
  }
},20000);
