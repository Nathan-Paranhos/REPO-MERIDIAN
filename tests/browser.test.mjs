import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { openWorkspace, testServer } from './server.mjs';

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

test('public landing opens registration and restores the account after signing in again', { timeout: 60_000 }, async (t) => {
  const base = await testServer(t, { account: false });
  const browser = await chromium.launch({ channel: process.env.MERIDIAN_TEST_BROWSER || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const issues = [];
  page.on('pageerror', issue => issues.push(issue.message));
  const preview = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  await Promise.all([preview.goto(new URL('../index.html', import.meta.url).href), page.goto(base)]);
  for (const landing of [preview, page]) {
    assert.equal(await landing.locator('.home-hero').evaluate(hero => getComputedStyle(hero).display), 'grid');
    assert.ok(await landing.locator('.home-nav img').evaluate(logo => logo.naturalWidth > 0));
    await waitVisible(landing.frameLocator('iframe[title="Abertura da marca RepoMeridian"]').locator('svg').first());
  }
  await preview.close();
  await waitVisible(page.getByRole('heading', { name: 'Um norte para entender o código.' }));
  await page.getByRole('link', { name: 'Entrar', exact: true }).click();
  await waitVisible(page.getByRole('heading', { name: 'Entre no seu workspace' }));
  await page.getByRole('button', { name: 'Criar conta', exact: true }).click();
  await waitVisible(page.getByRole('heading', { name: 'Crie sua conta' }));
  const username = 'browser-fixture';
  const password = 'browser-fixture-password';
  await page.getByLabel('Nome de usuário').fill(username);
  await page.getByLabel('Senha', { exact: true }).fill(password);
  await page.getByLabel('Confirmar senha').fill('incompatible-fixture-password');
  await page.getByRole('button', { name: 'Cadastrar e entrar' }).click();
  await waitVisible(page.getByRole('alert').getByText('As duas senhas precisam ser iguais.'));
  await page.getByLabel('Confirmar senha').fill(password);
  await page.getByRole('button', { name: 'Cadastrar e entrar' }).click();
  const heading = page.getByRole('heading', { name: 'Entenda seu repositório' });
  await waitVisible(heading);
  await page.getByRole('button', { name: 'Pular abertura' }).click();
  await page.getByRole('button', { name: 'Sair da conta' }).click();
  await waitVisible(page.getByRole('heading', { name: 'Entre no seu workspace' }));
  await page.getByLabel('Nome de usuário').fill(username);
  await page.getByLabel('Senha', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Entrar no workspace' }).click();
  await waitVisible(heading);
  await page.reload();
  await waitVisible(heading);
  assert.deepEqual(issues, []);

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', isMobile: true });
  await mobile.goto(base);
  await waitVisible(mobile.getByRole('heading', { name: 'Um norte para entender o código.' }));
  assert.equal(await mobile.locator('iframe').isVisible(), false);
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), 390);
  await mobile.getByRole('link', { name: 'Entrar', exact: true }).click();
  await waitVisible(mobile.getByRole('heading', { name: 'Entre no seu workspace' }));
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth), 390);
});

test('desktop and mobile canvas through the normal import form', { timeout: 105_000 }, async (t) => {
  const base = await testServer(t);
  const browser = await chromium.launch({ channel: process.env.MERIDIAN_TEST_BROWSER || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await openWorkspace(page, base);
  const url = page.getByLabel('URL do repositório');
  const branch = page.getByLabel('Branch', { exact: true });
  const submit = page.getByRole('button', { name: 'Importar e abrir canvas' });
  const canvas = page.getByRole('heading', { name: 'Arquitetura do repositório' });
  const info = page.locator('.snapshot-meta');
  const inspector = page.locator('#evidence-panel');
  const picker = page.getByRole('group', { name: 'Vista do snapshot' });

  const reduced = await browser.newPage({ reducedMotion: 'reduce' });
  await openWorkspace(reduced, base);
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
    githubEvidence = { sha: githubSha, url: new URL('/workspace.html?snapshot=' + ref[3] + '&evidence=' + ref[5], base) };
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
  await openWorkspace(mobile, base);
  await waitVisible(mobile.getByRole('region', { name: 'Elementos em lista' }));
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await mobile.getByRole('button', { name: /^POST \/orders src\/api/ }).click();
  await waitVisible(mobile.locator('#evidence-panel').getByText('L6–L9'));

  const direct = await browser.newPage();
  await openWorkspace(direct, base, fixed);
  await waitVisible(direct.locator('#evidence-panel').getByText('src/api.ts', { exact: true }).first());
  await direct.goto(new URL('/' + new URL(fixed, base).search, base).href);
  await direct.waitForURL(new URL(fixed, base).href);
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
