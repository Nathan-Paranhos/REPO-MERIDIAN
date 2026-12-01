import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { openWorkspace, testServer } from './server.mjs';

test('sidebar, progress, ideas, BYOK settings and editor through the browser', { timeout: 90000 }, async t => {
  const base = await testServer(t);
  const browser = await chromium.launch({ channel: process.env.MERIDIAN_TEST_BROWSER || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await openWorkspace(page, base);
  await page.getByRole('button', { name: 'Ver animação do RepoMeridian' }).click();
  const brand = page.getByRole('dialog', { name: 'Abertura do RepoMeridian' });
  await brand.waitFor();
  await page.keyboard.press('Escape');
  await brand.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Recolher barra lateral' }).click();
  await page.getByRole('button', { name: 'Expandir barra lateral' }).waitFor();
  assert.equal(await page.locator('.app-shell').evaluate(node => node.classList.contains('rail-collapsed')), true);
  await page.getByRole('button', { name: 'Expandir barra lateral' }).click();
  await page.getByText('Demonstração local', { exact: true }).click();
  await page.getByRole('button', { name: 'Importar e abrir canvas' }).click();
  await page.getByRole('region', { name: 'Progresso da importação' }).waitFor();
  await page.getByRole('heading', { name: 'Arquitetura do repositório' }).waitFor();
  const sha = await page.locator('.snapshot-meta').getAttribute('title');
  const node = page.locator('.react-flow__node').filter({ has: page.getByText('POST /orders', { exact: true }) });
  await node.click();
  const inspector = page.locator('#evidence-panel');
  await inspector.getByRole('button', { name: 'Falar com IA' }).click();
  await inspector.getByRole('button', { name: 'Configurar IA deste projeto' }).click();
  await page.getByLabel('Provedor', { exact: true }).selectOption('internal');
  await page.getByText('Certificado cliente pendente', { exact: true }).waitFor();
  await page.getByLabel('Provedor', { exact: true }).selectOption('anthropic');
  await page.getByLabel('Modelo', { exact: true }).fill('local-test-model');
  await page.getByLabel('Chave de API', { exact: true }).fill('non-secret-storage-check');
  await page.getByText('Habilitar dicas e conversa neste projeto').click();
  await page.getByRole('button', { name: 'Salvar configurações' }).click();
  await page.getByText('Configuração salva.', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('Chave de API', { exact: true }).inputValue(), '');
  await page.getByRole('button', { name: 'Arquitetura', exact: true }).click();
  await inspector.getByRole('button', { name: 'Ver dica' }).click();
  await inspector.getByText('https://api.anthropic.com/v1/messages', { exact: true }).waitFor();
  assert.equal(await inspector.getByRole('button', { name: 'Enviar pedido de dica' }).isDisabled(), true);
  await page.route('**/api/workspace/snapshots/*/assist', async route => {
    const input = route.request().postDataJSON();
    assert.equal(input.consent, true);
    assert.equal(input.mode, 'tip');
    assert.equal(input.profileRevision, 1);
    await route.fulfill({ json: { answer: 'Confirme o status no handler e no README.', reason: 'As fontes têm resultados diferentes.',
      keep: 'Mantenha enquanto o contrato estiver em avaliação.', test: 'Confira o retorno da rota.', evidenceIds: [input.evidenceIds[0]] } });
  });
  await inspector.getByRole('checkbox', { name: /Autorizo o envio/ }).check();
  await inspector.getByRole('button', { name: 'Enviar pedido de dica' }).click();
  await inspector.getByText('Confirme o status no handler e no README.', { exact: true }).waitFor();
  await inspector.getByRole('button', { name: 'Registrar ideia', exact: true }).click();
  await page.getByLabel('Título', { exact: true }).fill('Alinhar retorno ao contrato');
  await page.getByLabel('Hipótese ou problema').fill('O código usa 202 e o README informa 201.');
  await page.getByRole('button', { name: 'Salvar ideia' }).click();
  await page.getByText('Ideia salva neste snapshot.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Preparar proposta' }).click();
  await page.getByRole('button', { name: 'Criar proposta' }).click();
  await page.getByRole('button', { name: 'Aprovar preparo e abrir editor' }).click();
  const editor = page.getByLabel('Editor local');
  await editor.waitFor();
  const original = await editor.inputValue();
  assert.match(original, /status\(202\)/);
  await editor.fill(original.replace('status(202)', 'status(201)'));
  await page.getByRole('button', { name: 'Salvar rascunho' }).click();
  await page.getByText('Rascunho salvo.', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Revisar alterações' }).click();
  await page.locator('.review-diff').getByText(/^\+.*status\(201\)/).waitFor();
  assert.equal(await page.getByRole('link', { name: 'Baixar patch' }).count(), 0);
  await page.getByRole('button', { name: 'Autorizar exportação' }).click();
  const download = page.getByRole('link', { name: 'Baixar patch' });
  await download.waitFor();
  const patch = await page.request.get(new URL(await download.getAttribute('href'), base).href);
  assert.equal(patch.status(), 200);
  assert.match(await patch.text(), /\+.*status\(201\)/);
  assert.equal(await page.locator('.snapshot-meta').getAttribute('title'), sha);

  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  await openWorkspace(mobile, base);
  await mobile.getByRole('button', { name: 'Expandir barra lateral' }).click();
  await mobile.getByRole('button', { name: 'Ideias', exact: true }).click();
  await mobile.getByRole('heading', { name: 'Alinhar retorno ao contrato', exact: true }).waitFor();
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  const snapshot = await page.request.get(base + '/api/snapshots/latest').then(response => response.json());
  const scope = '/api/workspace/snapshots/' + snapshot.id;
  const [stored] = await page.request.get(base + scope + '/proposals').then(response => response.json());
  const detail = await page.request.get(base + scope + '/proposals/' + stored.id).then(response => response.json());
  const repo = 'sample/project';
  const url = 'https://github.com/' + repo;
  const plan = {
    revision: detail.revision, diffHash: detail.value.diffHash, repository: repo, baseBranch: 'main', baseSha: snapshot.sha,
    branch: 'repomeridian/fixture-branch', path: detail.value.path, title: detail.value.title,
    validation: 'Sintaxe TS/TSX verificada', existingUrl: null, requiresTestReport: true,
  };
  let publications = 0;
  await page.route('**/api/snapshots/latest', route => route.fulfill({ json: { ...snapshot, mode: 'github', repository: repo, url } }));
  await page.route('**' + scope + '/github', route => route.fulfill({ json: { configured: true, repository: repo, reason: null } }));
  await page.route('**' + scope + '/proposals/' + stored.id + '/publication/plan', route => route.fulfill({ json: plan }));
  await page.route('**' + scope + '/proposals/' + stored.id + '/publication', route => {
    publications++;
    assert.deepEqual(route.request().postDataJSON(), {
      authorized: true, revision: plan.revision, validation: plan.validation, diffHash: plan.diffHash,
      testReport: 'Suite local simulada. Testes passaram.',
      reason: 'Alinhar o retorno ao contrato.',
    });
    return route.fulfill({ json: { ...detail, revision: detail.revision + 1, value: {
      ...detail.value, stage: 'published', publication: { branch: plan.branch, exportApproved: true, pullRequestUrl: url + '/pull/17' },
    } } });
  });
  await page.reload();
  await page.getByRole('button', { name: /Alinhar retorno ao contrato/ }).click();
  await page.getByRole('button', { name: 'Verificar publicação' }).click();
  const publish = page.getByRole('button', { name: 'Autorizar e abrir PR em rascunho' });
  await publish.waitFor();
  assert.equal(await publish.isDisabled(), true);
  assert.equal(publications, 0);
  await page.getByLabel('Motivo da publicação').fill('Alinhar o retorno ao contrato.');
  await page.getByLabel('Testes executados e resultados').fill('Suite local simulada. Testes passaram.');
  await page.getByRole('checkbox', { name: /Sou responsável/ }).check();
  await publish.click();
  const pull = page.getByRole('link', { name: 'Abrir PR no GitHub' });
  await pull.waitFor();
  assert.equal(await pull.getAttribute('href'), url + '/pull/17');
  assert.equal(publications, 1);
});
