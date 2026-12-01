import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { analyze } from '../analyzer/analyze.mjs';

const stub = (path, text, language = 'typescript') => ({ path, text, language, hash: '' });

test('maps the fixture from source and cites both sides of the status divergence', async () => {
  const fixture = (path, language) => readFile(new URL('../fixtures/orders/' + path, import.meta.url), 'utf8')
    .then(text => stub(path, text, language));
  const files = await Promise.all([fixture('README.md', 'markdown'), fixture('src/api.ts'), fixture('src/orders.ts'),
    fixture('src/store.ts'), fixture('tests/orders.test.ts')]);
  const result = analyze(files);
  const post = result.flow.nodes.find(node => node.label === 'POST /orders');
  const handler = result.flow.nodes.find(node => node.label === 'Handler de POST /orders');
  const create = result.flow.nodes.find(node => node.label === 'createOrder');
  assert.ok(result.flow.edges.some(edge => edge.source === post.id && edge.target === handler.id));
  assert.ok(result.flow.edges.some(edge => edge.source === handler.id && edge.target === create.id));
  assert.ok(result.topology.nodes.some(node => node.kind === 'test' && node.state === 'test'));
  assert.equal(result.divergences.length, 1);
  const proof = result.divergences[0].evidenceIds.map(id => result.evidence.find(item => item.id === id));
  assert.deepEqual(proof.map(({ path, startLine, state }) => ({ path, startLine, state })), [
    { path: 'README.md', startLine: 9, state: 'documented' },
    { path: 'src/api.ts', startLine: 8, state: 'observed' },
  ]);
});

test('skips invalid syntax, reports unresolved imports and respects bindings and Markdown fences', () => {
  const result = analyze([
    stub('routes.ts', [
      "import express from 'express';",
      "import './missing.js';",
      'const app = express();',
      "app.get('/real', (_req, res) => { return res.status(200).send('ok'); });",
      'function shadow(app: { get: (...args: unknown[]) => void }) {',
      "  app.get('/fake', () => 1);",
      '}',
    ].join('\n')),
    stub('bad.ts', 'export const invalid = ;'),
    stub('README.md', '~~~md\n| GET | /real | 401 |\n~~~\n', 'markdown'),
  ]);
  assert.deepEqual(result.flow.nodes.filter(node => node.kind === 'route').map(node => node.label), ['GET /real']);
  assert.ok(result.topology.nodes.some(node => node.label === './missing.js' && node.state === 'unverified'));
  assert.deepEqual(result.coverage.partial, ['bad.ts']);
  assert.equal(result.divergences.length, 0);
});

test('does not run imported code or guess a response across multiple registrations', () => {
  const result = analyze([stub('api.ts', [
    "import express from 'express';",
    "throw new Error('must not be executed');",
    'const app = express();',
    "app.get('/orders', (req, res) => { return res.status(200).end(); });",
    "app.get('/orders', (req, res) => { return res.status(404).end(); });",
  ].join('\n')), stub('README.md', '| GET | /orders | 201 |', 'markdown')]);
  assert.equal(result.flow.nodes.filter(node => node.kind === 'route').length, 2);
  assert.equal(result.divergences.length, 0);
});

test('cites Git physical line numbers for code containing a Unicode line separator', () => {
  const result = analyze([stub('flow.ts', 'function from() { return to(); }\u2028function to() {}\n')]);
  assert.equal(result.flow.edges.length, 1);
  assert.ok(result.evidence.every(range => range.startLine === 1 && range.endLine === 1));
});

test('maps calls in a TSX decision to the correct parts of the if and cites each branch', () => {
  const result = analyze([stub('choice.tsx', [
    'function canRender() { return true; }',
    'function renderItem() { return <span>Item</span>; }',
    'function renderEmpty() { return <span>Vazio</span>; }',
    'export function Choice() {',
    '  if (canRender()) {',
    '    return renderItem();',
    '  } else {',
    '    return renderEmpty();',
    '  }',
    '}',
  ].join('\n'))]);
  const decision = result.flow.nodes.find(node => node.kind === 'decision');
  const proof = new Map(result.evidence.map(item => [item.id, item]));
  const outgoing = result.flow.edges.filter(edge => edge.source === decision.id);
  assert.equal(decision.label, 'Se canRender()');
  assert.ok(result.flow.edges.some(edge => edge.target === decision.id && edge.label === 'Testa condição'));
  assert.deepEqual(outgoing.map(edge => [
    edge.label, result.flow.nodes.find(node => node.id === edge.target).label, proof.get(edge.evidenceIds[0]).startLine,
  ]), [
    ['Na condição', 'canRender', 5],
    ['Se verdadeira', 'renderItem', 6],
    ['Se falsa', 'renderEmpty', 8],
  ]);
});

test('a long import cites the line that names the destination module', () => {
  const names = Array.from({ length: 14 }, (_, index) => 'item' + index);
  const result = analyze([
    stub('from.ts', 'import {\n' + names.join(',\n') + "\n} from './destination.js';"),
    stub('destination.ts', names.map(name => 'export const ' + name + ' = 1;').join('\n')),
  ]);
  assert.equal(result.topology.edges[0].label, 'Importa');
  const proof = result.evidence.find(item => item.id === result.topology.edges[0].evidenceIds[0]);
  assert.deepEqual([proof.path, proof.startLine, proof.endLine], ['from.ts', 16, 16]);
});

test('does not flag a documented HTTP status as a divergence when the README lists multiple outcomes', () => {
  const result = analyze([stub('api.ts', [
    "import express from 'express';",
    'const app = express();',
    "app.post('/orders', (_req, res) => { return res.status(202).end(); });",
  ].join('\n')), stub('README.md', '| POST | /orders | 201 |\n| POST | /orders | 202 |\n', 'markdown')]);
  assert.equal(result.divergences.length, 0);
});
