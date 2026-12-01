# Validação local com SentinelMCP

O teste abriu o RepoMeridian local, importou a branch `main` pelo formulário **GitHub público** e navegou no Chrome pelas três vistas. A revisão testada foi `e921f28357e038946cf0d800e8a06abc358381da`. [Commit do SentinelMCP](https://github.com/Nathan-Paranhos/SentinelMCP/commit/e921f28357e038946cf0d800e8a06abc358381da)

## Resultado do snapshot

| Medida | Resultado |
| --- | ---: |
| Entradas recebidas na árvore | 101 |
| Arquivos C# | 37 |
| Documentos Markdown | 17 |
| Arquivos somente texto | 26 |
| Arquivos TS/TSX | 0 |
| Entradas excluídas | 21 |
| Registros HTTP detectados no fluxo | 33 |
| Nós e conexões do fluxo | 596 e 726 |
| Nós e conexões da topologia | 213 e 386 |

A árvore veio completa. Das 21 exclusões, 20 eram formatos fora do recorte e `src/Sentinel.Api/wwwroot/js/app.js` excedeu 96 KiB. A contagem de registros HTTP é sintática. `MapMethods` com vários verbos conta como um registro. Extensões de SDK fora das referências do analisador, como `MapMcp`, ficam fora dessa contagem.

## Evidências verificadas

1. Em **Fluxo**, filtre `/mcp`. O registro `GET, POST, DELETE /mcp` aparece ligado ao handler. A chamada está ligada a `McpEndpointHandler.HandleAsync`. O teste comparou o trecho retornado pelo RepoMeridian com o arquivo original lido pelo SHA. [Program.cs, linha 339](https://github.com/Nathan-Paranhos/SentinelMCP/blob/e921f28357e038946cf0d800e8a06abc358381da/src/Sentinel.Api/Program.cs#L339) · [McpEndpointHandler.cs, linha 40](https://github.com/Nathan-Paranhos/SentinelMCP/blob/e921f28357e038946cf0d800e8a06abc358381da/src/Sentinel.Api/Mcp/McpEndpointHandler.cs#L40)
2. Em **Topologia**, filtre `IRepositorioDecisao`. Abra a conexão **Declara interface** entre `RepositorioSentinelPostgreSql` e `IRepositorioDecisao`. As duas fontes mostram o vínculo de tipo. O estado do banco e a implementação usada numa implantação dependem do ambiente. [RepositorioSentinelPostgreSql.cs, linha 21](https://github.com/Nathan-Paranhos/SentinelMCP/blob/e921f28357e038946cf0d800e8a06abc358381da/src/Sentinel.Persistence/PostgreSql/RepositorioSentinelPostgreSql.cs#L21) · [IRepositorios.cs, linha 32](https://github.com/Nathan-Paranhos/SentinelMCP/blob/e921f28357e038946cf0d800e8a06abc358381da/src/Sentinel.Core/Contratos/IRepositorios.cs#L32)
3. Em **Lista**, confira o mesmo SHA no desktop e em tela de 412 px. A seleção móvel abre o painel com a fonte da rota sem rolagem horizontal da página.
4. Tente importar `repomeridian-validation-branch-does-not-exist` no SentinelMCP. A interface informa a branch ausente e o último snapshot mantém o mesmo ID e SHA.

Os resultados descrevem a estrutura observada na fonte. O RepoMeridian permaneceu em leitura durante a validação. O piloto de usabilidade com mantenedores e observadores previsto no SDD é uma etapa humana separada.

## Capturas do Chrome

### Fluxo

![Fluxo da rota MCP do SentinelMCP e evidência da conexão entre registro e handler](images/01-sentinelmcp-fluxo.png)

### Topologia

![Topologia com o repositório PostgreSQL e a interface de decisões, com ambas as fontes](images/02-sentinelmcp-topologia.png)

### Lista em tela pequena

![Lista móvel filtrada pela rota MCP com o painel de evidência e o SHA](images/03-sentinelmcp-lista-mobile.png)

## Reproduzir

Abra um terminal na raiz e inicie o aplicativo.

~~~powershell
npm.cmd ci
npm.cmd run dev
~~~

Cadastre uma conta local de teste pela interface. Em outro terminal PowerShell, execute o teste com o Chrome instalado. Use outro diretório de saída se quiser preservar as capturas versionadas.

~~~powershell
$env:MERIDIAN_TEST_BROWSER = 'chrome'
$env:MERIDIAN_TEST_USERNAME = Read-Host 'Usuário da conta de teste'
$env:MERIDIAN_TEST_PASSWORD = Read-Host 'Senha da conta de teste' -MaskInput
$env:MERIDIAN_SCREENSHOTS_DIR = 'docs/images'
npm.cmd run test:sentinel
Remove-Item Env:MERIDIAN_TEST_PASSWORD
~~~

Por padrão, o teste acessa `http://127.0.0.1:5173`. Configure `MERIDIAN_BASE_URL` para outro endereço local. Para usar o Chromium gerenciado pelo Playwright, instale com `npx playwright install chromium` e execute sem `MERIDIAN_TEST_BROWSER`. O script lê a `main` atual e imprime o SHA, cobertura, contagens e permalinks observados. A branch pode avançar depois do snapshot mostrado neste documento.

## Regressão do primeiro recorte

| Comando | Cobertura |
| --- | --- |
| `npm.cmd run build` | Verificação TypeScript, bundle Vite e compilação ASP.NET Core |
| `npm.cmd test` | Testes Node de análise e API, mais as checagens C# de análise, conta, migração, adaptadores de IA e formato do patch |
| `npm.cmd run test:browser` | Landing, cadastro, login, importação, divergência, evidência, navegação, ideias, configurações, revisão e exportação. Com `MERIDIAN_TEST_GITHUB=1`, inclui `octokit/plugin-retry.js` |
| `node --test tests/api.test.mjs` com `MERIDIAN_TEST_POSTGRES` | Persistência e preservação dos snapshots no PostgreSQL local |

O teste de falha de rede usa um proxy indisponível na API de teste. A demonstração Orders Demo exercita o desacordo entre `201` documentado e `202` escrito no handler sem eleger uma regra vigente.
