// NSA Operações · permite instalar como app. Sempre busca a versão nova; usa a cópia só sem internet.
const CACHE='nsa-v10';
const FILES=['./','index.html','app.css','app.js','dominio.js','cs.js','cotacao.js','itens-cotacao.js','cnpj.js','config.js','manifest.webmanifest','icon-192.png'];
self.addEventListener('install',ev=>{ev.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES)).catch(()=>{}));self.skipWaiting();});
self.addEventListener('activate',ev=>{ev.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});
self.addEventListener('fetch',ev=>{
 const req=ev.request,url=new URL(req.url);
 if(req.method!=='GET'||url.origin!==location.origin)return; // dados do servidor nunca ficam em cache
 ev.respondWith(fetch(req).then(res=>{if(res.ok){const copy=res.clone();caches.open(CACHE).then(c=>c.put(req,copy));}return res;}).catch(()=>caches.match(req,{ignoreSearch:true}).then(r=>r||caches.match('index.html'))));
});
