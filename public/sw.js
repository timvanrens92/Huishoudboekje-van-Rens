// Bewaart alleen de app zelf, zodat hij snel en zonder internet opent.
// Gegevens komen van een ander adres (de database) en worden hier nooit bewaard.
const CACHE = 'huishoudboekje-v1';

// Een bankbestand dat vanuit een andere app met deze app gedeeld is. Het staat alleen even
// in het werkgeheugen, tot de app het ophaalt. Het wordt niet opgeslagen en niet verstuurd.
const SHARE = new URL('./delen', location).href;
let shared = null;
async function receive(request) {
  try {
    const files = (await request.formData()).getAll('bestanden').filter(f => typeof f !== 'string');
    shared = new FormData();
    for (const f of files) shared.append('bestanden', f, f.name);
  } catch { shared = null; } // de app meldt dan dat het bestand niet is aangekomen
  return Response.redirect(new URL('./#gedeeld', location).href, 303);
}
function handOver() {
  const body = shared;
  shared = null;
  return new Response(body, { status: body ? 200 : 204, headers: { 'Cache-Control': 'no-store' } });
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => {
  const { request } = e;
  if (request.url === SHARE) return e.respondWith(request.method === 'POST' ? receive(request) : handOver());
  if (request.method !== 'GET' || new URL(request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(request);
      if (res.ok) cache.put(request, res.clone());
      return res;
    } catch {
      return (await cache.match(request)) || Response.error();
    }
  })());
});
