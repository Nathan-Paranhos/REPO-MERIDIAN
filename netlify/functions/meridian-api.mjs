export const config = { path: '/api/*' };

const requestHeaders = ['accept', 'content-type', 'cookie', 'sec-fetch-site', 'x-repomeridian'];
const responseHeaders = ['content-type', 'content-disposition', 'retry-after'];
const cacheHeaders = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

function problem(status, code, error) {
  return Response.json({ code, error }, { status, headers: cacheHeaders });
}

function apiOrigin(value) {
  try {
    const parsed = new URL(value);
    const local = process.env.NETLIFY_DEV === 'true' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
    if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash ||
        (parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:'))) return null;
    return parsed.origin;
  } catch { return null; }
}

export default async function proxy(request, context) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/')) return problem(404, 'not_found', 'Rota não encontrada.');
  const origin = apiOrigin(process.env.MERIDIAN_API_ORIGIN);
  const secret = process.env.MERIDIAN_PROXY_SECRET;
  if (!origin || origin === url.origin || !secret || secret.length < 32 || secret.length > 256 || /[^!-~]/.test(secret))
    return problem(503, 'api_unconfigured', 'A API do RepoMeridian ainda não foi conectada a este deploy.');

  const headers = new Headers({ 'X-RepoMeridian-Proxy': secret });
  if (context.ip) headers.set('X-RepoMeridian-Client-IP', context.ip);
  for (const name of requestHeaders) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }

  let upstream;
  try {
    upstream = await fetch(origin + url.pathname + url.search, {
      method: request.method, headers, body: request.body, duplex: 'half', redirect: 'manual',
      signal: AbortSignal.timeout(55_000),
    });
  } catch (failure) {
    if (failure?.name === 'TimeoutError') return problem(504, 'api_timeout', 'A API excedeu o tempo de resposta.');
    return problem(502, 'api_unavailable', 'A API do RepoMeridian está indisponível.');
  }
  if (upstream.status >= 300 && upstream.status < 400) {
    await upstream.body?.cancel();
    return problem(502, 'api_redirect', 'A API retornou um redirecionamento inesperado.');
  }

  const result = new Headers(cacheHeaders);
  for (const name of responseHeaders) {
    const value = upstream.headers.get(name);
    if (value !== null) result.set(name, value);
  }
  const location = upstream.headers.get('location');
  if (location?.startsWith('/api/')) result.set('location', location);
  for (const value of upstream.headers.getSetCookie()) result.append('set-cookie', value);
  return new Response(upstream.body, { status: upstream.status, headers: result });
}
