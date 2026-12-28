/* global self, URL, Response, fetch */
// M07 deliberately has NO CacheStorage, background sync, or push handler.
// A same-origin workspace shell navigation may receive a static offline
// document after a network failure. All API/auth/other requests are untouched.
const OFFLINE_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#f3f4f6">
<title>Imbalance — Offline</title>
<style>
body{margin:0;background:#f3f4f6;color:#22252d;font-family:system-ui,sans-serif;line-height:1.5}
main{max-width:32rem;margin:auto;padding:clamp(2rem,12vh,7rem) 1.5rem}
h1{font-size:clamp(1.75rem,7vw,2.5rem);line-height:1.15}
.brand{font-weight:750;font-size:1.2rem}.brand span{color:#5759aa}
p{color:#515766}a{display:inline-flex;align-items:center;min-height:44px;padding:0 1rem;background:#41458d;color:#fff;border-radius:.5rem;text-decoration:none;font-weight:650}a:focus-visible{outline:2px solid #41458d;outline-offset:4px}
</style>
</head>
<body><main>
<div class="brand">Imbalance<span>.</span></div>
<h1>You're offline.</h1>
<p>Private workspace details are unavailable without a connection. No private workspace data was stored for offline use.</p>
<p>Reconnect to view the latest server state. A request is not confirmed until the server acknowledges it.</p>
<a href="/">Open workspace</a>
</main></body></html>`;

function offlineDocument() {
  return new Response(OFFLINE_HTML, {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const WORKSPACE_PATH = new RegExp('^/org/' + UUID + '(?:/employee/' + UUID + '|/organisation|/manage|/secretary)?/?$');

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.mode !== 'navigate' || request.headers.has('Authorization')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.search || url.hash || url.username || url.password) return;
  if (url.pathname !== '/' && url.pathname !== '/studio' && url.pathname !== '/studio/' && !WORKSPACE_PATH.test(url.pathname)) return;
  // Do not replace an HTTP denial, redirect, server error, or malformed
  // response with an offline page. Only a rejected network fetch falls back.
  event.respondWith(fetch(request, {cache: 'no-store'}).catch(() => offlineDocument()));
});
