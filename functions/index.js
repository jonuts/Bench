// Serves the app shell at "/" with absolute og:image / og:url / twitter:image links built from
// the address the page was requested at, so previews work on any domain without hard-coding one.
export async function onRequest({ request, env }) {
  const res = await env.ASSETS.fetch(request);
  const type = res.headers.get('content-type') || '';
  if (request.method !== 'GET' || !type.includes('text/html')) return res;
  const origin = new URL(request.url).origin;
  const absolutize = {
    element(el) { el.setAttribute('content', origin + el.getAttribute('content')); },
  };
  return new HTMLRewriter()
    .on('meta[property="og:image"]', absolutize)
    .on('meta[name="twitter:image"]', absolutize)
    .on('head', { element(el) { el.append(`<meta property="og:url" content="${origin}/">`, { html: true }); } })
    .transform(res);
}
