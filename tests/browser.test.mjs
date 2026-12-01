import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { testServer } from './server.mjs';

const useGitHub = process.env.MERIDIAN_TEST_GITHUB === '1';
const github = 'https://github.com/octokit/plugin-retry.js';

async function waitVisible(locator) {
  await locator.waitFor({ state: 'visible' });
  return locator;
}

async function clickEdge(page, edge) {
  const points = await edge.locator('.react-flow__edge-interaction').evaluate(path => {
    const point = path.getPointAtLength(path.getTotalLength() * .43);
    return new DOMPoint(point.x, point.y).matrixTransform(path.getScreenCTM()).toJSON();
  });
  await page.mouse.click(points.x, points.y);
}

test('desktop and mobile canvas through the normal import form', { timeout: 105_000 }, async (t) => {
  const base = await testServer(t);
  const browser = await chromium.launch({ channel: process.env.MERIDIAN_TEST_BROWSER || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base);
  const url = page.getByLabel('URL do repositório');
  const branch = page.getByLabel('Branch', { exact: true });
  const submit = page.getByRole('button', { name: 'Importar e abrir canvas' });
  const canvas = page.getByRole('heading', { name: 'Arquitetura do repositório' });
  const info = page.locator('.snapshot-meta');
  const inspector = page.locator('#evidence-panel');
  const picker = page.getByRole('group', { name: 'Vista do snapshot' });

  const reduced = await browser.newPage({ reducedMotion: 'reduce' });
  await reduced.goto(base);
  await waitVisible(reduced.getByRole('heading', { name: 'Importar repositório' }));
  assert.equal(await reduced.locator('.intro iframe').count(), 0);
  await waitVisible(reduced.locator('.intro img'));
  await reduced.close();

  await page.getByRole('button', { name: 'Pular abertura' }).click();
  assert.equal(await url.evaluate(element => element === document.activeElement), true);
  assert.equal(await page.getByRole('alert').count(), 0);
  await url.fill('https://example.com/owner/repo');
  await submit.click();
  await waitVisible(page.getByRole('alert').getByText(/Informe uma URL/));

  let githubEvidence;
  if (useGitHub) {
    await url.fill(github);
    await submit.click();
    await waitVisible(canvas);
    const githubSha = await info.getAttribute('title');
    assert.match(githubSha, /^[0-9a-f]{40}$/);
    await picker.getByRole('button', { name: 'Topologia' }).click();
    const node = page.locator('.react-flow__node').filter({ hasText: /index\.ts/ }).first();
    const selectedProof = page.waitForResponse(response =>
      /\/api\/snapshots\/[a-f0-9]{32}\/evidence\/[a-f0-9]{24}$/.test(response.url()) && response.ok());
    await node.click();
    const link = inspector.getByRole('link', { name: 'Abrir no GitHub' }).first();
    await waitVisible(link);
    assert.match(await link.getAttribute('href'), new RegExp('/blob/' + githubSha + '/.+#L\\d+-L\\d+$'));
    const ref = new URL((await selectedProof).url()).pathname.split('/');
    githubEvidence = { sha: githubSha, url: new URL('/?snapshot=' + ref[3] + '&evidence=' + ref[5], base) };
    const connection = page.locator('.react-flow__edge').first();
    await connection.press('Enter');
    await waitVisible(inspector.getByText('Origem', { exact: true }));
    await page.getByRole('button', { name: 'Nova importação' }).click();
    await branch.fill('repomeridian-branch-that-does-not-exist');
    await submit.click();
    await waitVisible(page.getByRole('alert').getByText(/branch informada não existe/));
    assert.equal(await info.getAttribute('title'), githubSha);
  }

  await page.getByText('Demonstração local', { exact: true }).click();
  await submit.click();
  await waitVisible(page.locator('.demo-label'));
  const sha = await info.getAttribute('title');
  assert.match(sha, /^[0-9a-f]{40}$/);
  await page.locator('.react-flow__node').filter({ has: page.getByText('POST /orders', { exact: true }) }).click();
  await waitVisible(inspector.getByText('src/api.ts', { exact: true }));
  await waitVisible(inspector.getByText('L6–L9', { exact: true }));
  await waitVisible(inspector.getByText(sha, { exact: true }));
  const fixed = await inspector.getByRole('link', { name: 'Abrir trecho fixo' }).getAttribute('href');

  const connectsOrder = page.locator('.react-flow__edge[aria-label*="Handler de POST /orders"][aria-label*="createOrder"]');
  await clickEdge(page, connectsOrder);
  await waitVisible(inspector.getByText('Origem', { exact: true }));
  await waitVisible(inspector.getByText('L7', { exact: true }));
  await waitVisible(inspector.getByText('src/orders.ts', { exact: true }));
  await waitVisible(inspector.getByText(sha, { exact: true }));

  await page.locator('.react-flow__node').filter({ hasText: /Se input\.item\.trim/ }).click();
  await waitVisible(inspector.getByText('L4', { exact: true }));
  await waitVisible(inspector.getByText(/if \(input\.item\.trim/));
  await inspector.getByRole('button', { name: 'Ver módulo na topologia' }).click();
  await waitVisible(inspector.getByRole('heading', { name: 'orders.ts', exact: true }));
  await inspector.getByRole('button', { name: 'Ver fluxo deste módulo' }).click();
  await waitVisible(page.getByText('Fluxo de orders.ts', { exact: true }));
  assert.equal(await info.getAttribute('title'), sha);

  await picker.getByRole('button', { name: 'Topologia' }).click();
  assert.equal(await info.getAttribute('title'), sha);
  await waitVisible(page.getByRole('region', { name: 'Diagrama de topologia' }));
  await picker.getByRole('button', { name: 'Lista' }).click();
  assert.equal(await info.getAttribute('title'), sha);
  await waitVisible(page.getByRole('region', { name: 'Elementos em lista' }));
  await page.getByRole('button', { name: 'POST /orders · Status HTTP' }).click();
  await waitVisible(inspector.getByText('README.md', { exact: true }));
  await waitVisible(inspector.getByText('src/api.ts', { exact: true }));
  await waitVisible(inspector.getByText(/201 Created/));
  await waitVisible(inspector.getByText(/response\.status\(202\)/));

  await page.getByRole('button', { name: 'Nova importação' }).click();
  await branch.fill('branch-ausente');
  await submit.click();
  await waitVisible(page.getByRole('alert').getByText(/apenas a branch main/));
  assert.equal(await info.getAttribute('title'), sha);
  if (useGitHub) {
    await page.getByText('GitHub público', { exact: true }).click();
    await url.fill('https://github.com/octokit/repomeridian-repo-that-does-not-exist');
    await branch.fill('main');
    await submit.click();
    await waitVisible(page.getByRole('alert').getByText(/não está disponível para leitura pública/));
    assert.equal(await info.getAttribute('title'), sha);
  }
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', isMobile: true, hasTouch: true });
  await mobile.goto(base);
  await waitVisible(mobile.getByRole('region', { name: 'Elementos em lista' }));
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await mobile.getByRole('button', { name: /^POST \/orders src\/api/ }).click();
  await waitVisible(mobile.locator('#evidence-panel').getByText('L6–L9'));

  const direct = await browser.newPage();
  await direct.goto(new URL(fixed, base).href);
  await waitVisible(direct.locator('#evidence-panel').getByText('src/api.ts', { exact: true }).first());
  const invalid = new URL(fixed, base);
  invalid.searchParams.set('evidence', 'toString');
  await direct.goto(invalid.href);
  await waitVisible(direct.getByRole('alert').getByText('Evidência inexistente neste snapshot.'));
  if (githubEvidence) {
    await direct.goto(githubEvidence.url.href);
    await waitVisible(direct.locator('#evidence-panel').getByText(githubEvidence.sha, { exact: true }));
    await waitVisible(direct.locator('#evidence-panel').getByRole('link', { name: 'Abrir no GitHub' }));
  }
  assert.deepEqual(errors, []);
});
