import { createRoot } from 'react-dom/client';
import { lazy, Suspense } from 'react';
import RootLayout from './app/layout';
const pages = {
 '/':lazy(()=>import('./app/page')),
 '/chat-window':lazy(()=>import('./app/chat-window/page')),
 '/knowledge':lazy(()=>import('./app/knowledge/page')),
 '/library-evidence':lazy(()=>import('./app/library-evidence/page')),
 '/notes':lazy(()=>import('./app/notes/page')),
 '/office':lazy(()=>import('./app/office/page')),
 '/research':lazy(()=>import('./app/research/page')),
 '/settings':lazy(()=>import('./app/settings/page')),
 '/side-chat':lazy(()=>import('./app/side-chat/page')),
 '/sources':lazy(()=>import('./app/sources/page')),
 '/studio':lazy(()=>import('./app/studio/page')),
};
const requestedRoute = new URLSearchParams(location.search).get('route');
if (requestedRoute && Object.hasOwn(pages, requestedRoute)) {
  window.history.replaceState(null, '', `${requestedRoute}${location.hash}`);
}
const Page=pages[location.pathname as keyof typeof pages]??pages['/'];
createRoot(document.getElementById('root')!).render(<RootLayout><Suspense fallback={null}><Page/></Suspense></RootLayout>);
