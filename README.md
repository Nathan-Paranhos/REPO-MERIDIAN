# RepoMeridian

Canvas local de arquitetura em modo leitura para repositórios públicos do GitHub. Importe uma branch, navegue por **Fluxo**, **Topologia** ou **Lista** e confira cada relação no arquivo e nas linhas do commit importado. O mapa funciona sem chave de IA e sem chat.

[Arquitetura técnica](docs/arquitetura.md) · [GitHub App e mTLS](docs/integracoes.md) · [Validação com SentinelMCP e capturas](docs/validacao-sentinelmcp.md)

[Deploy no Netlify com API persistente](docs/deploy-netlify.md)

![Fluxo do SentinelMCP com a rota MCP, o handler e as evidências no SHA importado](docs/images/01-sentinelmcp-fluxo.png)

## Subir localmente

Use Node.js 22.12 ou posterior, npm e SDK .NET 10.

~~~sh
npm ci
npm run dev
~~~

Abra [127.0.0.1:5173](http://127.0.0.1:5173) para ver a página inicial. Clique em **Entrar** e use **Criar conta** para escolher um usuário e uma senha de pelo menos 10 caracteres. O comando inicia a interface Vite e a API local na porta 5098. Use `npm.cmd` no PowerShell se a política de execução bloquear `npm.ps1`.

Você também pode abrir o [index.html](index.html) direto do Explorer para visualizar a página inicial. Para usar **Entrar** ou **Criar conta** por esse arquivo, mantenha `npm run dev` em execução.

Para servir a interface compilada pela própria API, execute os comandos abaixo.

~~~sh
npm run build
npm start
~~~

Abra [127.0.0.1:5098](http://127.0.0.1:5098). O estado local fica em `.local/meridian.db`. Use `Meridian__Database` para apontar para outro arquivo SQLite.

### Acesso e dados anteriores

Cada conta acessa suas próprias importações, ideias, rascunhos e configurações de IA. O banco guarda o hash da senha e o hash da sessão. **Sair da conta**, no rodapé da barra lateral, encerra a sessão no servidor.

Se já havia dados locais ou integrações de servidor configuradas, a API cria `.local/legacy-claim.txt` no primeiro início desta versão. Para recuperar esse workspace, na tela **Criar conta**, abra **Vincular workspace anterior ou integrações do servidor** e informe o código local ao cadastrar sua conta. O vínculo é de uso único. Um cadastro sem o código começa com um workspace vazio. Para outra instalação, `Meridian__LegacyClaimPath` permite escolher um arquivo de código específico do banco em uso.

### PostgreSQL

A API cria as tabelas de contas, sessões, snapshots, fila de importação e outbox ao iniciar. Para usar PostgreSQL local, execute `docker compose up -d postgres` ou use uma instância local com um banco vazio. Configure a conexão antes de iniciar o app.

~~~powershell
$env:ConnectionStrings__Meridian = 'Host=127.0.0.1;Port=54329;Database=meridian;Username=meridian;Password=meridian-local'
npm run dev
~~~

Em shells POSIX, use `export ConnectionStrings__Meridian='…'`. As credenciais do Compose são para execução local com a porta vinculada à interface de loopback.

## Usar e conferir

1. Em **GitHub público**, informe `https://github.com/Nathan-Paranhos/SentinelMCP` e `main`. Clique em **Importar e abrir canvas**.
2. Selecione um nó e uma conexão. O painel mostra origem e destino quando aplicável, SHA, caminho, linhas, estado e link no GitHub. Alterne **Fluxo**, **Topologia** e **Lista** pelo seletor de vistas.
3. Para reproduzir uma divergência, abra **Nova importação**, selecione **Demonstração local** e importe `main`. Abra **POST /orders · Status HTTP**. O README documenta `201` e um retorno explícito do handler usa `202`. A comparação é marcada como inferência estática e as duas fontes são exibidas.
4. Com um snapshot aberto, tente uma URL malformada ou uma branch ausente. A falha aparece no formulário e o mapa anterior continua aberto. O link **Abrir trecho fixo** da demonstração aponta para o identificador local do snapshot e da evidência.

O provedor público consulta a API do GitHub e baixa arquivos da árvore pelo SHA em `raw.githubusercontent.com`. A demonstração calcula um commit Git determinístico dos arquivos locais e segue o mesmo pipeline de seleção, análise e validação. O serviço compara os bytes baixados com os hashes dos blobs antes de gerar referências. Os arquivos importados entram no analisador como texto. O serviço não executa código, comandos de projeto, ferramentas de build ou plugins do repositório.

O fluxo reconhece rotas Express literais, condições de `if` e chamadas estáticas em TS/TSX. Em C#, mostra rotas Minimal API do ASP.NET Core, handlers e chamadas a métodos resolvidos, além de classes e interfaces na topologia. O Markdown fornece evidência documental. A comparação automática de status HTTP cobre tabelas do README e handlers Express compatíveis. O diagrama mostra até 16 nós por vez. Use **Filtrar mapa** e **Lista** para percorrer o recorte completo. O canvas informa os limites e as exclusões por snapshot.

A barra lateral reúne **Arquitetura**, **Ideias**, **Revisão** e **Configurações**. Use o ícone ao lado da marca para recolher ou abrir a navegação. Selecione a própria marca para rever a abertura. Durante a importação, a marca animada acompanha as etapas reais do job, com a contagem de arquivos quando disponível.

## Ideias, IA e edição

- **Ideias** guarda hipóteses no snapshot ativo. Abra **Registrar ideia** nas evidências para levar as fontes junto. Em uma ideia salva, **Preparar proposta** abre a seleção de arquivo.
- **Configurações** guarda o provedor, o identificador do modelo, o limite de tokens por resposta e a chave de API do projeto. Escolha OpenAI, Anthropic ou um servidor interno com mTLS. A chave de API persistida fica criptografada no servidor local e aparece mascarada na tela.
- **Arquitetura** oferece **Ver dica** e **Falar com IA** na seleção. Confira o provedor e os trechos escolhidos antes de autorizar o envio. Cada nova consulta exige confirmação.
- **Revisão** abre o editor por **Nova edição** ou pela ação **Editar cópia** nas evidências. Selecione um arquivo, crie a proposta e aprove o preparo. Salve o rascunho no app, confira o diff e autorize a exportação para baixar o patch do SHA indicado.

Com o GitHub App configurado, **Revisão** também prepara o envio e abre um PR em rascunho após aprovação explícita. O rascunho vive no banco local e a exportação e publicação se aplicam a um arquivo por proposta. A verificação local é estática. A leitura do canvas funciona independente da IA.

## Testar

~~~sh
npm run build
npm test
npx playwright install chromium
npm run test:browser
~~~

Os testes de API usam SQLite temporário e verificam cadastro, login, saída e isolamento das contas. As checagens C# incluem análise estática e migração de um workspace anterior. Para exercitar a interface, o Playwright usa Chromium por padrão. Defina `MERIDIAN_TEST_BROWSER=chrome` para usar o Chrome instalado e `MERIDIAN_TEST_GITHUB=1` para incluir o repositório público de regressão. Para repetir os testes de API em PostgreSQL, aponte `MERIDIAN_TEST_POSTGRES` para um banco temporário vazio.

Com `npm run dev` em execução, rode `npm run test:sentinel` com as credenciais de uma conta local de teste para importar o SentinelMCP pelo formulário, conferir o caminho de `/mcp`, a conexão de topologia e a preservação do snapshot em caso de branch ausente. Consulte os [passos para gerar novas capturas](docs/validacao-sentinelmcp.md).

## Arquivos principais

| Caminho | Responsabilidade |
| --- | --- |
| [index.html](index.html), [web/landing.css](web/landing.css) | Página inicial, apresentação do produto e abertura da marca |
| [workspace.html](workspace.html), [web/Access.tsx](web/Access.tsx) | Entrada do workspace, cadastro, login e estado da sessão |
| [server/AccountApi.cs](server/AccountApi.cs), [server/AccountStore.cs](server/AccountStore.cs) | Sessões, senhas com hash e vínculo do workspace anterior |
| [web/main.tsx](web/main.tsx), [web/Canvas.tsx](web/Canvas.tsx), [web/Inspector.tsx](web/Inspector.tsx) | Importação, navegação e conferência de evidências |
| [web/Workspace.tsx](web/Workspace.tsx) | Formulários de ideias, revisão, editor local e assistência no contexto das evidências |
| [server/WorkspaceApi.cs](server/WorkspaceApi.cs), [server/ReviewWorkspace.cs](server/ReviewWorkspace.cs), [server/AiWorkspace.cs](server/AiWorkspace.cs) | Ideias persistentes, aprovação de diffs e configuração de provedores |
| [server/SourceReader.cs](server/SourceReader.cs), [server/ImportWorker.cs](server/ImportWorker.cs) | Resolução e leitura no SHA, análise e validação |
| [server/ImportStore.cs](server/ImportStore.cs) | Persistência, fila, leases e transações |
| [analyzer/analyze.mjs](analyzer/analyze.mjs), [fixtures/orders](fixtures/orders) | Análise estática e fontes da demonstração |
| [server/CSharpAnalyzer.cs](server/CSharpAnalyzer.cs) | Análise estática C# e rotas ASP.NET Core |
| [public/marca](public/marca), [tests](tests) | Marca aprovada e cenários de validação |
