import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchForTest as fetch, finished, postImport, testServer } from './server.mjs';

const postgres = process.env.MERIDIAN_TEST_POSTGRES ?? '';
const latest = (base) => fetch(base + '/api/snapshots/latest').then(response => response.json());

test('accounts persist access, revoke sessions and isolate snapshots and jobs', async (t) => {
  const base = await testServer(t, { postgres, account: false });
  const raw = globalThis.fetch;
  const password = 'fixture-only-password';
  const suffix = new URL(base).port;
  const username = 'Account-' + suffix;
  const session = (cookie) => (url, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('Cookie', cookie);
    return raw(url, { ...init, headers });
  };
  const auth = (action, body, request = raw) => request(base + '/api/auth/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-RepoMeridian': '1' }, body: JSON.stringify(body),
  });
  const cookie = (response) => response.headers.get('set-cookie').split(';')[0];
  const snapshots = base + '/api/snapshots/';
  assert.equal((await raw(snapshots + 'latest')).status, 401);
  assert.equal((await raw(base + '/api/auth/register', { method: 'POST' })).status, 403);
  const signedUp = await auth('register', { username, password });
  assert.equal(signedUp.status, 200);
  assert.match(signedUp.headers.get('set-cookie'), /; samesite=strict; httponly/i);
  assert.equal(signedUp.headers.get('cache-control'), 'no-store');
  const account = (await signedUp.json()).user;
  assert.equal(account.username, username);
  assert.equal(account.operatorAccess, false);
  const asFirst = session(cookie(signedUp));
  assert.equal((await auth('register', { username: username.toLowerCase(), password })).status, 409);
  const other = await auth('register', { username: 'Other-' + suffix, password });
  assert.equal(other.status, 200);
  const asOther = session(cookie(other));
  const demo = await postImport(base, { mode: 'demo', branch: 'main' }, asFirst);
  assert.equal(demo.status, 202);
  const done = await finished(base, demo.body.id, asFirst);
  assert.equal(done.status, 'completed', done.error);
  assert.equal(await (await asOther(snapshots + 'latest')).json(), null);
  assert.equal((await asOther(snapshots + done.snapshotId)).status, 404);
  assert.equal((await asOther(base + '/api/imports/' + demo.body.id)).status, 404);
  assert.equal((await asOther(base + '/api/workspace/snapshots/' + done.snapshotId + '/ideas')).status, 404);

  assert.equal((await auth('logout', {}, asFirst)).status, 200);
  assert.equal((await asFirst(snapshots + 'latest')).status, 401);
  assert.equal((await auth('login', { username, password: 'wrong-fixture-password' })).status, 401);
  const signedIn = await auth('login', { username: username.toLowerCase(), password });
  assert.equal(signedIn.status, 200);
  assert.deepEqual((await signedIn.json()).user, account);
  assert.equal((await (await session(cookie(signedIn))(snapshots + 'latest')).json()).id, done.snapshotId);
});

test('API preserves the same snapshot on invalid input, missing branch and failed network import', async (t) => {
  const base = await testServer(t, { brokenNetwork: true, postgres });
  assert.equal(await latest(base), null);
  const demo = await postImport(base, { mode: 'demo', branch: 'main' });
  assert.equal(demo.status, 202);
  const done = await finished(base, demo.body.id);
  assert.equal(done.status, 'completed', done.error);
  const snapshot = await latest(base);
  assert.equal(snapshot.id, done.snapshotId);
  assert.match(snapshot.sha, /^[0-9a-f]{40}$/);
  assert.ok(snapshot.topology.edges.length > 0);
  assert.ok(snapshot.flow.edges.length > 0);
  assert.equal(snapshot.divergences.length, 1);

  for (const selected of [snapshot.flow.nodes.find(node => node.label === 'POST /orders'), snapshot.flow.edges[0]]) {
    const response = await fetch(base + '/api/snapshots/' + snapshot.id + '/evidence/' + selected.evidenceIds[0]);
    const evidence = await response.json();
    assert.equal(response.status, 200);
    assert.equal(evidence.path, 'src/api.ts');
    assert.equal(evidence.sha, snapshot.sha);
    assert.match(evidence.blobSha, /^[0-9a-f]{40}$/);
    assert.equal(evidence.endLine - evidence.startLine + 1, evidence.lines.length);
  }

  const malformed = await postImport(base, { mode: 'github', url: 'https://github.com.example.com/a/b', branch: 'main' });
  assert.equal(malformed.status, 400);
  assert.equal(malformed.body.code, 'invalid_url');
  const badRef = await postImport(base, { mode: 'demo', branch: '../../main' });
  assert.equal(badRef.status, 400);
  assert.equal(badRef.body.code, 'invalid_branch');
  const missingBranch = await postImport(base, { mode: 'demo', branch: 'nonexistent' });
  assert.equal((await finished(base, missingBranch.body.id)).errorCode, 'branch_missing');

  const failed = await postImport(base, { mode: 'github', url: 'https://github.com/octokit/plugin-retry.js', branch: 'main' });
  const terminal = await finished(base, failed.body.id);
  assert.equal(terminal.status, 'failed');
  assert.equal(terminal.errorCode, 'network');
  assert.equal((await latest(base)).id, snapshot.id);
  const missing = await fetch(base + '/api/snapshots/' + snapshot.id + '/evidence/unknown');
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'evidence_missing');
  const unrelated = await fetch(base + '/api/snapshots/unknown/evidence/' + snapshot.flow.edges[0].evidenceIds[0]);
  assert.equal(unrelated.status, 404);

  const originalPath = '/api/snapshots/' + snapshot.id + '/evidence/' + snapshot.flow.edges[0].evidenceIds[0];
  const original = await fetch(base + originalPath).then(response => response.json());
  const again = await postImport(base, { mode: 'demo', branch: 'main' });
  const next = await finished(base, again.body.id);
  assert.equal(next.status, 'completed', next.error);
  assert.notEqual(next.snapshotId, snapshot.id);
  assert.equal((await latest(base)).id, next.snapshotId);
  assert.deepEqual(await fetch(base + originalPath).then(response => response.json()), original);
});

test('workspace gates edits and patch export on the snapshot, proposal revision and explicit approvals', async (t) => {
  const base = await testServer(t, { postgres });
  const job = await postImport(base, { mode: 'demo', branch: 'main' });
  assert.equal((await finished(base, job.body.id)).status, 'completed');
  const snapshot = await latest(base);
  const path = '/api/workspace/snapshots/' + snapshot.id;
  const evidenceId = Object.keys(snapshot.evidence).find(id => snapshot.evidence[id].path === 'src/api.ts');
  const idea = await write(base + path + '/ideas', 'POST', { title: 'Alinhar o código ao contrato', hypothesis: 'Revisar o retorno do POST', evidenceIds: [evidenceId] });
  assert.equal(idea.status, 200);
  const proposal = await write(base + path + '/proposals', 'POST', { evidenceId, ideaId: idea.body.id });
  assert.equal(proposal.body.value.stage, 'proposed');
  const edit = base + path + '/proposals/' + proposal.body.id;
  assert.equal((await write(edit, 'PUT', { action: 'save', revision: 1, content: 'alterado' })).status, 409);
  assert.equal((await fetch(edit + '/patch?hash=unknown')).status, 403);
  const prepared = await write(edit, 'PUT', { action: 'prepare', revision: 1 });
  assert.match(prepared.body.value.content, /status\(202\)/);
  assert.equal((await write(edit, 'PUT', { action: 'review', revision: 1, content: '' })).status, 409);
  const changed = prepared.body.value.content.replace('status(202)', 'status(201)');
  const review = await write(edit, 'PUT', { action: 'review', revision: prepared.body.revision, content: changed });
  assert.equal(review.body.value.stage, 'review');
  assert.match(review.body.diff, /\+.*status\(201\)/);
  assert.equal((await fetch(edit + '/patch?hash=' + review.body.value.diffHash)).status, 403);
  assert.equal((await write(edit, 'PUT', { action: 'approve-export', revision: review.body.revision, diffHash: 'wrong' })).status, 409);
  const approved = await write(edit, 'PUT', { action: 'approve-export', revision: review.body.revision, diffHash: review.body.value.diffHash });
  const patch = await fetch(edit + '/patch?hash=' + approved.body.value.diffHash);
  assert.equal(patch.status, 200);
  assert.equal(await patch.text(), review.body.diff);
  assert.equal((await latest(base)).sha, snapshot.sha);
  await write(edit, 'PUT', { action: 'reopen', revision: approved.body.revision });
  assert.equal((await fetch(edit + '/patch?hash=' + approved.body.value.diffHash)).status, 403);
});

test('AI settings are scoped, masked and enforce approval before sending context', async (t) => {
  const base = await testServer(t, { brokenNetwork: true, postgres });
  const job = await postImport(base, { mode: 'demo', branch: 'main' });
  assert.equal((await finished(base, job.body.id)).status, 'completed');
  const snapshot = await latest(base);
  const settings = base + '/api/workspace/ai?snapshot=' + snapshot.id;
  const assist = base + '/api/workspace/snapshots/' + snapshot.id + '/assist';
  const fake = 'local-placeholder-for-storage-test';
  const profile = await write(settings, 'PUT', {
    revision: 0, provider: 'anthropic', model: 'test-model', enabled: true, maxOutputTokens: 512, apiKey: fake,
  });
  assert.equal(profile.status, 200, JSON.stringify(profile.body));
  assert.equal(profile.body.keyConfigured, true);
  assert.equal(profile.body.scope, 'Orders Demo');
  assert.equal(JSON.stringify(profile.body).includes(fake), false);
  assert.equal((await fetch(base + '/api/workspace/ai').then(result => result.json())).keyConfigured, false);
  assert.equal((await write(assist, 'POST', { mode: 'tip', consent: false })).body.code, 'ai_consent');
  assert.equal((await write(assist, 'POST', { mode: 'tip', consent: true, profileRevision: 0 })).body.code, 'ai_profile_changed');
  assert.equal((await write(assist, 'POST', { mode: 'tip', consent: true, profileRevision: 1, evidenceIds: ['unknown'] })).body.code, 'evidence_missing');
  assert.equal((await write(settings, 'PUT', {
    revision: 1, provider: 'anthropic', model: 'test-model', enabled: false, maxOutputTokens: 512, removeKey: true,
  })).body.keyConfigured, false);
  assert.equal((await write(assist, 'POST', { mode: 'tip', consent: true, profileRevision: 2 })).body.code, 'ai_disabled');
});

async function write(url, method, body) {
  const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-RepoMeridian': '1' },
    body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}
