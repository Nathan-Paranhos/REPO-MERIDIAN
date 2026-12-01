import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import proxy from '../netlify/functions/meridian-api.mjs';
import { finished, postImport, testServer } from './server.mjs';

test('Netlify proxy preserves secure sessions, cookies and queued imports', async t => {
  const secret = randomBytes(32).toString('hex');
  const backend = await testServer(t, { account: false, proxySecret: secret });
  const site = 'https://meridian-preview.example';
  const throughNetlify = (url, init) => proxy(new Request(url, init), { ip: '203.0.113.9' });
  const headers = { 'Content-Type': 'application/json', 'X-RepoMeridian': '1' };
  const register = { method: 'POST', headers, body: JSON.stringify({ username: 'netlify-fixture', password: 'fixture-password-only' }) };

  delete process.env.MERIDIAN_API_ORIGIN;
  assert.equal((await throughNetlify(site + '/api/auth/session')).status, 503);
  process.env.MERIDIAN_API_ORIGIN = backend;
  process.env.MERIDIAN_PROXY_SECRET = secret;
  delete process.env.NETLIFY_DEV;
  assert.equal((await throughNetlify(site + '/api/auth/session')).status, 503);
  process.env.NETLIFY_DEV = 'true';

  assert.equal((await fetch(backend + '/healthz')).status, 200);
  assert.equal((await fetch(backend + '/api/auth/register', register)).status, 403);
  assert.equal((await throughNetlify(site + '/api/snapshots/latest')).status, 401);
  const signedUp = await throughNetlify(site + '/api/auth/register', register);
  assert.equal(signedUp.status, 200);
  assert.equal(signedUp.headers.get('cache-control'), 'no-store');
  const session = signedUp.headers.getSetCookie()[0];
  assert.match(session, /; secure/i);
  assert.match(session, /; httponly/i);
  assert.match(session, /; samesite=strict/i);
  const authenticated = (url, init) => {
    const input = new Headers(init?.headers);
    input.set('Cookie', session.split(';')[0]);
    return throughNetlify(url, { ...init, headers: input });
  };
  const queued = await postImport(site, { mode: 'demo', branch: 'main' }, authenticated);
  assert.equal(queued.status, 202);
  const done = await finished(site, queued.body.id, authenticated);
  assert.equal(done.status, 'completed', done.error);
  const snapshot = await authenticated(site + '/api/snapshots/' + done.snapshotId);
  assert.equal(snapshot.status, 200);
  assert.match((await snapshot.json()).sha, /^[0-9a-f]{40}$/);
  const logout = await authenticated(site + '/api/auth/logout', { method: 'POST', headers, body: '{}' });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.getSetCookie()[0], /expires=/i);
  assert.equal((await authenticated(site + '/api/snapshots/latest')).status, 401);
});
