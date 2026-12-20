import { useEffect, useMemo, useState, type ComponentProps } from 'react';
export const Link = 'a';
const router = { push(url:string) { window.location.assign(url); } };
export function useRouter(){return router;}
export function useSearchParams(){return useMemo(()=>new URLSearchParams(location.search),[]);}
export function Image({src,priority,unoptimized,...props}: ComponentProps<'img'> & {src:string; priority?:boolean;unoptimized?:boolean}){
 const [asset,setAsset]=useState<string>();
 useEffect(()=>{
   if(!src.startsWith('/api/'))return;
   const controller=new AbortController();
   let href:string|undefined;
   fetch(src,{signal:controller.signal}).then(r=>r.blob()).then(blob=>{
     if(!controller.signal.aborted){href=URL.createObjectURL(blob);setAsset(href);}
   }).catch(()=>undefined);
   return ()=>{controller.abort();if(href)URL.revokeObjectURL(href);};
 },[src]);
 void unoptimized;
 // The embedded Vite client uses local blob URLs for attachments.
 // eslint-disable-next-line @next/next/no-img-element
 return <img {...props} alt={props.alt??''} fetchPriority={priority?'high':undefined} src={src.startsWith('/api/')?asset:src}/>;
}
