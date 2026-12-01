import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const base = process.env.MERIDIAN_BASE_URL || 'http://127.0.0.1:5173';
const screenshotDir = process.env.MERIDIAN_SCREENSHOTS_DIR;
const username = process.env.MERIDIAN_TEST_USERNAME;
const password = process.env.MERIDIAN_TEST_PASSWORD;
if (!username || !password) throw new Error('Defina MERIDIAN_TEST_USERNAME e MERIDIAN_TEST_PASSWORD para uma conta local de teste.');
const repository = 'Nathan-Paranhos/SentinelMCP';
const routeName = 'GET, POST, DELETE /mcp';
const topologyName = 'RepositorioSentinelPostgreSql → IRepositorioDecisao, Declara interface';
const browser = await chromium.launch({ channel: process.env.MERIDIAN_TEST_BROWSER || undefined });

try {
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(new URL('/workspace.html', base).href);
  await page.getByLabel('Nome de usuário', { exact: true }).fill(username);
  await page.getByLabel('Senha', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Entrar no workspace' }).click();
  await page.locator('.import-form, .snapshot-meta').first().waitFor();
  const newImport = page.getByRole('button', { name: 'Nova importação' });
  if (await newImport.isVisible()) await newImport.click();
  await page.getByText('GitHub público', { exact: true }).click();
  const branch = page.getByLabel('Branch', { exact: true });
  await page.getByLabel('URL do repositório').fill('https://github.com/' + repository);
  await branch.fill('main');
  const opened = page.waitForResponse(response =>
    /\/api\/snapshots\/[a-f0-9]{32}$/.test(response.url()) && response.ok(), { timeout: 105_000 });
  await page.getByRole('button', { name: 'Importar e abrir canvas' }).click();
  const snapshot = await (await opened).json();
  assert.equal(snapshot.repository, repository);
  assert.equal(snapshot.branch, 'main');
  assert.match(snapshot.sha, /^[0-9a-f]{40}$/);
  assert.ok(snapshot.coverage.cSharp > 0);
  assert.ok(snapshot.coverage.markdown > 0);
  const route = snapshot.flow.nodes.find(node => node.kind === 'route-csharp' && node.label === routeName);
  assert.ok(route, 'Rota MCP do ASP.NET Core presente no fluxo');
  const handler = snapshot.flow.nodes.find(node => node.label === 'Handler de ' + routeName);
  const dispatch = snapshot.flow.nodes.find(node => node.label === 'HandleAsync' &&
    snapshot.evidence[node.evidenceIds[0]].path.endsWith('/McpEndpointHandler.cs'));
  assert.ok(handler && dispatch, 'Handler em Program.cs e método em McpEndpointHandler.cs');
  const registration = snapshot.flow.edges.find(edge => edge.source === route.id && edge.target === handler.id);
  assert.ok(registration, 'Rota ligada ao handler');
  assert.ok(snapshot.flow.edges.some(edge => edge.source === handler.id && edge.target === dispatch.id), 'Handler ligado ao método HandleAsync');
  const info = page.locator('.snapshot-meta');
  const inspector = page.locator('#evidence-panel');
  const search = page.getByRole('searchbox', { name: 'Filtrar mapa' });
  const picker = page.getByRole('group', { name: 'Vista do snapshot' });
  await page.locator('.snapshot-meta[title="' + snapshot.sha + '"]').waitFor();
  await search.fill('/mcp');
  const routeNode = page.locator('.react-flow__node').filter({ has: page.getByText(routeName, { exact: true }) });
  await routeNode.click();
  const source = inspector.getByRole('link', { name: 'Abrir no GitHub' }).first();
  await source.waitFor();
  const permalink = await source.getAttribute('href');
  assert.match(permalink, new RegExp('/blob/' + snapshot.sha + '/src/Sentinel\\.Api/Program\\.cs#L\\d+-L\\d+$'));
  const routeRef = route.evidenceIds[0];
  const stored = await page.request.get(base + '/api/snapshots/' + snapshot.id + '/evidence/' + routeRef).then(response => response.json());
  const raw = await fetch('https://raw.githubusercontent.com/' + repository + '/' + snapshot.sha + '/src/Sentinel.Api/Program.cs');
  assert.equal(raw.status, 200, 'Arquivo original no SHA importado');
  const sourceLines = (await raw.text()).replace(/\r\n/g, '\n').split('\n');
  assert.deepEqual(stored.lines, sourceLines.slice(stored.startLine - 1, stored.endLine), 'Trecho igual ao arquivo original');
  await inspector.getByText(/MapMethods\("\/mcp"/).waitFor();
  await page.locator('.react-flow__edge[aria-label="' + routeName + ' → Handler de ' + routeName + ', Registra handler"]').press('Enter');
  await inspector.getByRole('heading', { name: 'Registra handler', exact: true }).waitFor();
  await inspector.getByText(snapshot.sha, { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Focar seleção' }).click();
  await page.locator('.react-flow__node').filter({ has: page.getByText('HandleAsync', { exact: true }) }).waitFor();
  assert.equal(await page.locator('.react-flow__node').count(), 3);
  await capture(page, '01-sentinelmcp-fluxo.png');

  await picker.getByRole('button', { name: 'Topologia' }).click();
  await search.fill('IRepositorioDecisao');
  await page.locator('.react-flow__edge[aria-label="' + topologyName + '"]').press('Enter');
  await inspector.getByRole('heading', { name: 'Declara interface', exact: true }).waitFor();
  await inspector.getByText('src/Sentinel.Persistence/PostgreSql/RepositorioSentinelPostgreSql.cs', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Focar seleção' }).click();
  assert.equal(await page.locator('.react-flow__node').count(), 2);
  await inspector.getByRole('button', { name: 'Ver trecho', exact: true }).click();
  await inspector.getByText(/public interface IRepositorioDecisao/).waitFor();
  assert.equal(await info.getAttribute('title'), snapshot.sha);
  await capture(page, '02-sentinelmcp-topologia.png');

  await picker.getByRole('button', { name: 'Lista' }).click();
  assert.equal(await info.getAttribute('title'), snapshot.sha);
  await page.getByRole('region', { name: 'Elementos em lista' }).waitFor();
  await page.getByRole('heading', { name: 'Cobertura do snapshot' }).waitFor();
  await page.getByText('Arquivos C#', { exact: true }).waitFor();
  const mobile = await browser.newPage({
    viewport: { width: 412, height: 915 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, reducedMotion: 'reduce',
    storageState: await page.context().storageState()
  });
  await mobile.goto(new URL('/workspace.html', base).href);
  await mobile.getByRole('region', { name: 'Elementos em lista' }).waitFor();
  await mobile.getByRole('searchbox', { name: 'Filtrar mapa' }).fill('/mcp');
  await mobile.getByRole('button', { name: /^GET, POST, DELETE \/mcp / }).first().click();
  await mobile.locator('#evidence-panel').getByText(snapshot.sha, { exact: true }).waitFor();
  assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await mobile.evaluate(() => scrollTo(0, 0));
  await capture(mobile, '03-sentinelmcp-lista-mobile.png', true);

  await newImport.click();
  await branch.fill('repomeridian-validation-branch-does-not-exist');
  await page.getByRole('button', { name: 'Importar e abrir canvas' }).click();
  await page.getByRole('alert').getByText(/branch informada não existe/).waitFor();
  assert.equal(await info.getAttribute('title'), snapshot.sha);
  const active = await page.request.get(base + '/api/snapshots/latest').then(response => response.json());
  assert.equal(active.id, snapshot.id, 'Falha preserva o snapshot SentinelMCP');
  assert.deepEqual(errors, []);

  console.log(JSON.stringify({
    repository, branch: snapshot.branch, sha: snapshot.sha, coverage: snapshot.coverage, inventory: snapshot.inventory,
    flow: { nodes: snapshot.flow.nodes.length, edges: snapshot.flow.edges.length, routes: snapshot.flow.nodes.filter(node => node.kind === 'route-csharp').length },
    topology: { nodes: snapshot.topology.nodes.length, edges: snapshot.topology.edges.length },
    routeEvidence: permalink,
    handlerEvidence: snapshot.evidence[dispatch.evidenceIds[0]].permalink,
    topologyEvidence: await inspector.getByRole('link', { name: 'Abrir no GitHub' }).first().getAttribute('href'),
    screenshots: screenshotDir || null,
  }, null, 2));
} finally {
  await browser.close();
}

async function capture(page, filename, fullPage = false) {
  if (screenshotDir) await page.screenshot({ path: resolve(screenshotDir, filename), fullPage, animations: 'disabled' });
}
