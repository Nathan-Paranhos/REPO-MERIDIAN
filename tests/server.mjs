import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const serverDir = fileURLToPath(new URL('../server/', import.meta.url));
const cookies = new Map();

export async function testServer(t, { brokenNetwork = false, postgres = '', account = true, proxySecret = '' } = {}) {
  const dll = join(serverDir, 'bin', 'Debug', 'net10.0', 'RepoMeridian.dll');
  await access(dll).catch(() => { throw new Error('Execute npm run build antes dos testes de integração.'); });
  const temp = await mkdtemp(join(tmpdir(), 'rm-test-'));
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const base = 'http://127.0.0.1:' + reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const child = spawn('dotnet', [dll, '--urls', base], {
    cwd: serverDir,
    env: { ...process.env, ConnectionStrings__Meridian: postgres, Meridian__Database: join(temp, 'test.db'),
      Meridian__KeyDirectory: join(temp, 'keys'), Meridian__LegacyClaimPath: join(temp, 'claim.txt'),
      Meridian__ProxySecret: proxySecret,
      ...(brokenNetwork ? { HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '' } : {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stopped = new Promise(resolve => { child.on('exit', resolve); child.on('error', resolve); });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
  t.after(async () => {
    child.kill();
    await stopped;
    cookies.delete(base);
    await rm(temp, { force: true, recursive: true });
  });

  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null) break;
    const ready = await fetch(base + '/healthz', { signal: AbortSignal.timeout(750) }).catch(() => null);
    if (ready?.ok) {
      if (account) {
        const response = await fetch(base + '/api/auth/register', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'X-RepoMeridian': '1' },
          body: JSON.stringify({ username: 'tester-' + randomUUID().slice(0, 12), password: 'fixture-password-with-length' }),
        });
        if (!response.ok) throw new Error('Cadastro de teste falhou: ' + await response.text());
        cookies.set(base, response.headers.get('set-cookie').split(';')[0]);
      }
      return base;
    }
    await sleep(100);
  }
  throw new Error('A API de teste não iniciou.\n' + output);
}

export function fetchForTest(url, init = {}) {
  const headers = new Headers(init.headers);
  const cookie = cookies.get(new URL(url).origin);
  if (cookie && !headers.has('Cookie')) headers.set('Cookie', cookie);
  return fetch(url, { ...init, headers });
}

export async function openWorkspace(page, base, path = '/workspace.html') {
  const cookie = cookies.get(base);
  if (!cookie) throw new Error('Conta de teste indisponível.');
  const [name, value] = cookie.split('=');
  await page.context().addCookies([{ name, value, url: base, httpOnly: true, sameSite: 'Strict' }]);
  return page.goto(new URL(path, base).href);
}

export async function postImport(base, body, request = fetchForTest) {
  const response = await request(base + '/api/imports', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-RepoMeridian': '1' }, body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

export async function finished(base, jobId, request = fetchForTest) {
  for (let attempt = 0; attempt < 160; attempt++) {
    const response = await request(base + '/api/imports/' + jobId);
    const job = await response.json();
    if (job.status === 'failed' || job.status === 'completed') return job;
    await sleep(250);
  }
  throw new Error('A importação não atingiu um estado terminal.');
}
