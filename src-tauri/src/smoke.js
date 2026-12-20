// Runs only in a hidden window with an isolated temporary Library.
sessionStorage.setItem('pagedock:visited','1');
const smokeErrors=[];
window.addEventListener('error',e=>smokeErrors.push(e.message));
window.addEventListener('unhandledrejection',e=>smokeErrors.push(String(e.reason)));
window.addEventListener('load', async () => {
  let result='failed';
  const api=async (route,payload)=>{
    const response=await fetch('/api/'+route,payload?{method:'POST',body:payload instanceof FormData?payload:JSON.stringify(payload)}:{});
    if(!response.ok)throw Error(route);
    return response.json();
  };
  try {
    const health=await api('health');
    const tree=await api('workspace/tree');
    if(!health.ok||tree.type!=='folder')return;
    for(let attempts=0; attempts<100 && !document.querySelector('#root button'); attempts++) {
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    if(!document.querySelector('#root button'))return;
    if(location.search.startsWith('?pdf=')){
      for(let attempts=0; attempts<150;attempts++){
       const page=document.querySelector('.react-pdf__Page canvas');
       if(page?.width>0 && page.height>0){result='ok';break;}
       await new Promise(resolve=>setTimeout(resolve,100));
      }
      return;
    }
    if(location.pathname==='/notes' && location.search){
      const detail=await api('notes?id='+location.search.slice(1));
      if(detail.note.rawText==='edited'){result='navigate';location.assign('/?pdf='+encodeURIComponent('테스트.pdf'));}
      return;
    }
    const created=await api('notes',{action:'save',id:'test-note-0001',title:'한글 테스트',text:'first',tags:[]});
    const noteId=created.source.recordId;
    await api('notes',{action:'save',id:'test-note-0002',noteId,title:'한글 테스트',text:'edited',expectedUpdatedAt:created.source.updatedAt,tags:[]});
    const form=new FormData();
    let bytes='%PDF-1.4\n';
    const offsets=[];
    for(const object of [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << >> /Contents 4 0 R >>',
      '<< /Length 20 >>\nstream\n10 10 100 100 re f \nendstream'
    ]){
      offsets.push(bytes.length);
      bytes+=offsets.length+' 0 obj\n'+object+'\nendobj\n';
    }
    const xref=bytes.length;
    bytes+='xref\n0 5\n0000000000 65535 f \n';
    for(const offset of offsets)bytes+=String(offset).padStart(10,'0')+' 00000 n \n';
    bytes+='trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
    form.append('file',new File([bytes],'테스트.pdf',{type:'application/pdf'}));
    form.append('folderPath','');
    const uploaded=await api('papers',form);
    const read=await fetch('/api/workspace/file?path='+encodeURIComponent(uploaded.path));
    if(!read.ok||await read.text()!==bytes)return;
    result='navigate';
    location.assign('/notes?'+encodeURIComponent(noteId));
  } catch(error){smokeErrors.push(String(error));}
  finally {
    if(result!=='navigate')await fetch('/api/smoke-finish?result='+result,{method:'POST',body:JSON.stringify({path:location.pathname,root:!!document.querySelector('#root button'),page:!!document.querySelector('.react-pdf__Page'),canvas:!!document.querySelector('canvas'),pdfError:document.body.innerText.includes('PDF를 불러오지 못했습니다'),errors:smokeErrors.map(e=>String(e).slice(0,120))})});
  }
});
