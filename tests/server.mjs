import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const serverDir = fileURLToPath(new URL('../server/', import.meta.url));

export async function testServer(t, { brokenNetwork = false, postgres = '' } = {}) {
  const dll = join(serverDir, 'bin', 'Debug', 'net9.0', 'RepoMeridian.dll');
  await access(dll).catch(() => { throw new Error('Execute npm run build antes dos testes de integração.'); });
  const temp = await mkdtemp(join(tmpdir(), 'rm-test-'));
  const reservation = createServer().listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const base = 'http://127.0.0.1:' + reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const child = spawn('dotnet', [dll, '--urls', base], {
    cwd: serverDir,
    env: { ...process.env, ConnectionStrings__Meridian: postgres, Meridian__Database: join(temp, 'test.db'),
      Meridian__KeyDirectory: join(temp, 'keys'),
      ...(brokenNetwork ? { HTTPS_PROXY: 'http://127.0.0.1:1', NO_PROXY: '' } : {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stopped = new Promise(resolve => { child.on('exit', resolve); child.on('error', resolve); });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
  t.after(async () => {
    child.kill();
    await stopped;
    await rm(temp, { force: true, recursive: true });
  });

  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null) break;
    const ready = await fetch(base + '/api/snapshots/latest', { signal: AbortSignal.timeout(750) }).catch(() => null);
    if (ready?.ok) return base;
    await sleep(100);
  }
  throw new Error('A API de teste não iniciou.\n' + output);
}

export async function postImport(base, body) {
  const response = await fetch(base + '/api/imports', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-RepoMeridian': '1' }, body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

export async function finished(base, jobId) {
  for (let attempt = 0; attempt < 160; attempt++) {
    const response = await fetch(base + '/api/imports/' + jobId);
    const job = await response.json();
    if (job.status === 'failed' || job.status === 'completed') return job;
    await sleep(250);
  }
  throw new Error('A importação não atingiu um estado terminal.');
}
