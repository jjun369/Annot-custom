// Runs only in a hidden window with an isolated temporary Library.
sessionStorage.setItem('pagedock:visited','1');
const smokeErrors=[];
window.addEventListener('error',e=>smokeErrors.push(e.message));
window.addEventListener('unhandledrejection',e=>smokeErrors.push(String(e.reason)));
const sideChatSmokeChannelName='pagedock-native-sidechat-smoke';
const pdfChatSmokeChannelName='pagedock-native-pdf-chat-smoke';
const sideChatSmokeFirst='SIDECHAT HANDOFF SOURCE FIRST 2026';
const sideChatSmokeSecond='SIDECHAT HANDOFF SOURCE SECOND 2026';
const smokeDelay=(ms)=>new Promise(resolve=>setTimeout(resolve,ms));
async function smokeWaitFor(check,label,timeout=25000){
 const expires=Date.now()+timeout;let lastError;
 while(Date.now()<expires){try{const value=await check();if(value)return value;}catch(error){lastError=error;}await smokeDelay(100);}
 throw Error('Timed out waiting for '+label+(lastError?': '+String(lastError):'')+'; visible text: '+document.body.innerText.slice(-1800));
}
function smokeVisibleButton(selector,text=''){
 return [...document.querySelectorAll(selector)].find(element=>element.getClientRects().length&&!element.disabled&&(!text||element.textContent.includes(text)));
}
async function smokeClick(selector,text=''){
 const element=await smokeWaitFor(()=>smokeVisibleButton(selector,text),selector+' '+text);
 element.click();
}
async function smokeSideChatPopup(){
 const channel=new BroadcastChannel(sideChatSmokeChannelName);
 await smokeWaitFor(()=>document.querySelector('[data-testid="sidechat-window"]'),'SideChat renderer');
 const sourceButton=document.querySelector('button[aria-label="원문 초안 연결 해제"]');
 const subscribe=window.pageDockDesktop?.sideChat?.onHandoff;
 if(typeof subscribe!=='function')throw Error('SideChat handoff listener is unavailable.');
 subscribe(handoff=>{
  void smokeWaitFor(()=>document.querySelector('button[aria-label="원문 초안 연결 해제"]'),'SideChat source chip')
   .then(()=>channel.postMessage({type:'handoff',handoff}))
   .catch(error=>channel.postMessage({type:'popup-error',error:String(error)}));
 });
 channel.postMessage({type:'popup-ready',sourceAttached:Boolean(sourceButton),href:location.href});
}
async function smokePdfChatPopup(){
 const channel=new BroadcastChannel(pdfChatSmokeChannelName);
 const pdfChat=window.pageDockDesktop?.pdfChat;
 if(!pdfChat)throw Error('PDF chat popup bridge is unavailable.');
 const bootstrap=await smokeWaitFor(()=>pdfChat.getBootstrap().then(value=>value?.sessionId?value:null).catch(()=>null),'PDF chat popup bootstrap');
 let chatPosts=0;
 const originalFetch=window.fetch.bind(window);
 window.fetch=(input,init)=>{
  const requestUrl=new URL(input instanceof Request?input.url:input,location.href);
  if(requestUrl.pathname==='/api/chat'&&(init?.method|| (input instanceof Request?input.method:'GET')).toUpperCase()==='POST')chatPosts++;
  return originalFetch(input,init);
 };
 try{
  const scope=await smokeWaitFor(()=>{
   const candidate=document.querySelector('[aria-label="이번 AI 질문의 전송 범위"]');
   return candidate?.textContent?.includes(sideChatSmokeFirst)?candidate:null;
  },'selected quote attached in PDF chat popup');
  const composer=document.querySelector('textarea[placeholder="논문에 관해 질문하세요..."]');
  if(!composer)throw Error('PDF chat popup composer was not rendered.');
  const attachedText=scope.textContent.trim();
  if(!attachedText.includes(sideChatSmokeFirst))throw Error('Popup did not show the selected synthetic text.');
  if(composer.value.trim())throw Error('PDF popup unexpectedly received a non-empty question draft.');
  if(chatPosts!==0)throw Error('Opening PDF chat sent an AI turn.');
  channel.postMessage({type:'pdf-popup-ready',sessionId:bootstrap.sessionId,documentId:bootstrap.documentId,
   sourceText:sideChatSmokeFirst,attachedText,composerEmpty:true,aiTurnSent:false});

  // Exercise the native return handoff with the same synthetic selected quote.
  const returnTransfer={composer:{input:'',sourceContext:{id:'native-ui-smoke-return',scope:'selection',
   documentId:bootstrap.documentId,page:1,text:sideChatSmokeSecond,rects:[{x:0.1,y:0.1,width:0.2,height:0.1}]}}};
  const returned=await pdfChat.returnToReader(bootstrap.state,returnTransfer);
  if(!returned?.delivered)throw Error('Native PDF popup did not return ownership to Reader.');
  const returnedState=await pdfChat.getState(bootstrap.sessionId);
  if(returnedState?.composerOwner!=='main')throw Error('Native PDF popup did not return ownership to Reader.');
  channel.postMessage({type:'pdf-popup-returned',sessionId:bootstrap.sessionId,composerOwner:returnedState.composerOwner,
   sourceText:sideChatSmokeSecond,aiTurnSent:chatPosts!==0});
 }finally{window.fetch=originalFetch;}
}
async function smokeSelectPdfText(text){
 const bounds=await smokeWaitFor(()=>{
  const marker=String(text);
  const span=[...document.querySelectorAll('.textLayer span')].find(item=>item.textContent.includes(marker));
  if(!span)return null;
  const walker=document.createTreeWalker(span,NodeFilter.SHOW_TEXT);
  let node;
  while((node=walker.nextNode())){
   const start=node.textContent.indexOf(marker);if(start<0)continue;
   const range=document.createRange();range.setStart(node,start);range.setEnd(node,start+marker.length);
   const rect=range.getBoundingClientRect();
   if(rect.width&&rect.height)return {span,left:rect.left,right:rect.right,top:rect.top,height:rect.height};
  }
  return null;
 },'PDF text '+text);
 const walker=document.createTreeWalker(bounds.span,NodeFilter.SHOW_TEXT);let node;
 while((node=walker.nextNode())){const start=node.textContent.indexOf(text);if(start<0)continue;const range=document.createRange();range.setStart(node,start);range.setEnd(node,start+text.length);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);break;}
 const page=bounds.span.closest('[data-page-number]');
 if(!page)throw Error('Selected PDF text has no page container.');
 page.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,clientX:bounds.right,clientY:bounds.top+bounds.height/2}));
 await smokeWaitFor(()=>document.querySelector('[role="toolbar"][aria-label="선택한 PDF 문장 작업"]'),'PDF selection toolbar');
}
async function smokeSelectAndSend(text){
 await smokeSelectPdfText(text);
 await smokeClick('button[aria-label="선택 영역의 더 많은 작업"]');
 await smokeClick('button[role="menuitem"]','사이드채팅에 보내기');
}
async function smokeSelectAndClick(text,ariaLabel){
 await smokeSelectPdfText(text);
 await smokeClick(`button[aria-label="${ariaLabel}"]`);
}
async function smokeMainSideChatFlow(){
 const channel=new BroadcastChannel(sideChatSmokeChannelName);
 const messages=[];
 channel.addEventListener('message',event=>messages.push(event.data));
 const waitMessage=(type,predicate,label)=>smokeWaitFor(()=>{
  const popupError=messages.find(message=>message?.type==='popup-error');
  if(popupError)return {popupError};
  return messages.find(message=>message?.type===type&&predicate(message));
 },label).then(message=>{if(message.popupError)throw Error(message.popupError.error);return message;});
 // Let OnboardingDialog finish its asynchronous preference lookup before testing whether it is open.
 await smokeDelay(750);
 if(document.querySelector('[role="dialog"][aria-label="PageDock 첫 실행 안내"]')){
  await smokeClick('button','PDF 읽기 시작');
  await smokeWaitFor(()=>!document.querySelector('[role="dialog"][aria-label="PageDock 첫 실행 안내"]'),'first-run guidance closed');
 }
 await smokeClick('button[aria-label="독립 사이드채팅 열기"]');
 const popup=await waitMessage('popup-ready',()=>true,'Topbar SideChat window');
 if(popup.sourceAttached)throw Error('Topbar SideChat window unexpectedly received a source.');
 await smokeClick('button','SideChat smoke.pdf');
 await smokeWaitFor(()=>document.querySelector('.pdf-page-shell .textLayer span'),'synthetic PDF text layer');
 await smokeSelectAndSend(sideChatSmokeFirst);
 const first=await waitMessage('handoff',message=>message.handoff?.sourceContext?.text?.trim()===sideChatSmokeFirst,'first PDF source handoff');
 await smokeSelectAndSend(sideChatSmokeSecond);
 const second=await waitMessage('handoff',message=>message.handoff?.sourceContext?.text?.trim()===sideChatSmokeSecond,'repeated PDF source handoff');
 await smokeDelay(500);
 const popupCount=messages.filter(message=>message?.type==='popup-ready').length;
 const check=(event,expected)=>{
  const source=event.handoff?.sourceContext;
  if(source?.scope!=='selection'||source.text?.trim()!==expected||source.page!==1||!source.documentId||!source.rects?.length)throw Error('Invalid selected-source handoff for '+expected+'.');
  if(typeof event.handoff?.pdfPath!=='string'||!event.handoff.pdfPath.endsWith('SideChat smoke.pdf'))throw Error('PDF path hint was not preserved.');
  return {scope:source.scope,text:source.text,page:source.page,documentId:source.documentId,rectCount:source.rects.length,pdfPath:event.handoff.pdfPath};
 };
 if(popupCount!==1)throw Error('Expected one SideChat window, observed '+popupCount+'.');
 const firstSource=check(first,sideChatSmokeFirst),secondSource=check(second,sideChatSmokeSecond);
 if(firstSource.documentId!==secondSource.documentId||firstSource.pdfPath!==secondSource.pdfPath)throw Error('Repeated handoff changed the stable PDF identity/path.');
 return {topbarOpened:true,topbarReceivedSource:false,pdfSelectionHandoffs:[firstSource,secondSource],popupReadyCount:popupCount,aiTurnSent:false};
}
async function smokeMainPdfQuestionFlow(){
 const channel=new BroadcastChannel(pdfChatSmokeChannelName);
 const messages=[];
 channel.addEventListener('message',event=>messages.push(event.data));
 let chatPosts=0;
 const originalFetch=window.fetch.bind(window);
 window.fetch=(input,init)=>{
  const requestUrl=new URL(input instanceof Request?input.url:input,location.href);
  if(requestUrl.pathname==='/api/chat'&&(init?.method||(input instanceof Request?input.method:'GET')).toUpperCase()==='POST')chatPosts++;
  return originalFetch(input,init);
 };
 const waitMessage=(type,label)=>smokeWaitFor(()=>{
  const error=messages.find(message=>message?.type==='popup-error');
  if(error)return {error};
  return messages.find(message=>message?.type===type);
 },label).then(message=>{if(message.error)throw Error(String(message.error.error??message.error));return message;});
 try{
  await smokeSelectAndClick(sideChatSmokeFirst,'선택 영역으로 질문하기');
  await smokeWaitFor(()=>{
   const candidate=document.querySelector('[aria-label="이번 AI 질문의 전송 범위"]');
   return candidate?.textContent?.includes(sideChatSmokeFirst)?candidate:null;
  },'selected PDF text attached to the Reader question composer');
  const composer=document.querySelector('textarea[placeholder="논문에 관해 질문하세요..."]');
  if(!composer)throw Error('Reader question composer was not rendered.');
  if(composer.value.trim())throw Error('Question attachment unexpectedly inserted a question or sent a prompt.');
  if(chatPosts!==0)throw Error('Clicking 질문하기 sent an AI turn.');

  await smokeSelectAndClick(sideChatSmokeFirst,'선택 영역을 창으로 질문');
  const popupGate=await smokeWaitFor(()=>{
   const error=messages.find(message=>message?.type==='popup-error');
   if(error)return {error};
   const ready=messages.find(message=>message?.type==='pdf-popup-ready');
   if(ready)return {ready};
   const attach=smokeVisibleButton('button','인용 첨부 후 창 열기')||smokeVisibleButton('button','인용 바꾸고 창 열기');
   return attach?{attach}:null;
  },'PDF popup or explicit selection replacement');
  if(popupGate.error)throw Error(String(popupGate.error.error??popupGate.error));
  if(popupGate.attach){
   popupGate.attach.click();
   const replacementGate=await smokeWaitFor(()=>{
    const ready=messages.find(message=>message?.type==='pdf-popup-ready');
    if(ready)return {ready};
    const replace=smokeVisibleButton('button','인용 바꾸고 창 열기');
    return replace?{replace}:null;
   },'PDF popup or explicit replacement confirmation');
   if(replacementGate.replace)replacementGate.replace.click();
  }
  const popup=await waitMessage('pdf-popup-ready','PDF chat popup with selected source');
  if(popup.sourceText!==sideChatSmokeFirst||!popup.attachedText?.includes(sideChatSmokeFirst)||!popup.documentId||!popup.sessionId||popup.composerEmpty!==true||popup.aiTurnSent!==false){
   throw Error('PDF popup did not receive the exact synthetic selected source as an unsent draft.');
  }
  const returned=await waitMessage('pdf-popup-returned','PDF chat handoff returned to Reader');
  if(returned.sessionId!==popup.sessionId||returned.composerOwner!=='main'||returned.sourceText!==sideChatSmokeSecond||returned.aiTurnSent){
   throw Error('PDF popup return did not restore the Reader composer owner safely.');
  }
  await smokeWaitFor(()=>document.querySelector('[aria-label="이번 AI 질문의 전송 범위"]')?.textContent?.includes(sideChatSmokeSecond),'returned PDF source restored to the Reader composer');
  if(chatPosts!==0)throw Error('PDF selection popup flow sent an AI turn.');
  return {questionActionAttachedText:sideChatSmokeFirst,questionDraftEmpty:true,questionAiTurnSent:false,
   popupOpened:true,popupAttachedText:popup.sourceText,popupSessionId:popup.sessionId,popupDocumentId:popup.documentId,
   returnedToReader:true,returnedSourceText:sideChatSmokeSecond,aiTurnSent:false};
 }finally{window.fetch=originalFetch;}
}
window.addEventListener('load', async () => {
  const uiSmoke=window.__PAGEDOCK_NATIVE_UI_SMOKE__===true;
  const sideChatRoute=location.pathname==='/side-chat'||new URLSearchParams(location.search).get('route')==='/side-chat';
  if(uiSmoke&&sideChatRoute){try{await smokeSideChatPopup();}catch(error){new BroadcastChannel(sideChatSmokeChannelName).postMessage({type:'popup-error',error:String(error)});}return;}
  const pdfChatRoute=location.pathname==='/chat-window'||new URLSearchParams(location.search).get('route')==='/chat-window';
  if(uiSmoke&&pdfChatRoute){try{await smokePdfChatPopup();}catch(error){new BroadcastChannel(pdfChatSmokeChannelName).postMessage({type:'popup-error',error:String(error)});}return;}
  let result='failed';
  let report;
  const api=async (route,payload)=>{
    const response=await fetch('/api/'+route,payload?{method:'POST',body:payload instanceof FormData?payload:JSON.stringify(payload)}:{});
    if(!response.ok)throw Error(route);
    return response.json();
  };
  try {
    if(uiSmoke){
      const health=await api('health');
      const tree=await api('workspace/tree');
      if(!health.ok||tree.type!=='folder')throw Error('Synthetic Library did not load.');
      const sideChatReport=await smokeMainSideChatFlow();
      const pdfChatReport=await smokeMainPdfQuestionFlow();
      report={...sideChatReport,...pdfChatReport};
      result='ok';
      return;
    }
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
    if(result!=='navigate')await fetch('/api/smoke-finish?result='+result,{method:'POST',body:JSON.stringify(report||{path:location.pathname,root:!!document.querySelector('#root button'),page:!!document.querySelector('.react-pdf__Page'),canvas:!!document.querySelector('canvas'),pdfError:document.body.innerText.includes('PDF를 불러오지 못했습니다'),errors:smokeErrors.map(e=>String(e).slice(0,120))})});
  }
});
