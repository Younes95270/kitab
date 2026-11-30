/*
 * Kitab download proxy — optional, for Cloudflare Workers (free plan).
 * Lets the app download files from sites that refuse requests made by web apps.
 * Only the hosts listed below are allowed, so it cannot be used as an open proxy.
 * For extra safety, replace '*' with your app's address, e.g. 'https://yourname.github.io'.
 */
const ALLOWED_ORIGIN = '*';
const ALLOWED_HOSTS = [
  /(^|\.)gutenberg\.org$/, /^gutendex\.com$/, /^ws-export\.wmcloud\.org$/,
  /(^|\.)wikisource\.org$/, /(^|\.)wiktionary\.org$/,
  /^api\.dictionaryapi\.dev$/, /^api\.mymemory\.translated\.net$/
];
const cors = () => ({
  'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Type'
});
const allowed = host => ALLOWED_HOSTS.some(r => r.test(host));

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors() });
    if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: cors() });
    let target;
    try { target = new URL(new URL(request.url).searchParams.get('url')); }
    catch { return new Response('Missing or bad ?url=', { status: 400, headers: cors() }); }
    if (target.protocol !== 'https:' && target.protocol !== 'http:') return new Response('Bad scheme', { status: 400, headers: cors() });
    if (!allowed(target.hostname)) return new Response('Host not allowed', { status: 403, headers: cors() });

    const res = await fetch(target.toString(), { redirect: 'follow', headers: { 'User-Agent': 'Kitab-reader-proxy/1.0' } });
    if (!allowed(new URL(res.url).hostname)) return new Response('Redirected to a host that is not allowed', { status: 403, headers: cors() });
    const headers = new Headers(res.headers);
    headers.delete('set-cookie');
    for (const [k, v] of Object.entries(cors())) headers.set(k, v);
    return new Response(res.body, { status: res.status, headers });
  }
};
