import { test } from 'node:test';
import assert from 'node:assert/strict';
import { finished, postImport, testServer } from './server.mjs';

const postgres = process.env.MERIDIAN_TEST_POSTGRES ?? '';
const latest = (base) => fetch(base + '/api/snapshots/latest').then(response => response.json());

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
