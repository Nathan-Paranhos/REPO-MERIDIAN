# Arquitetura técnica

O RepoMeridian é um aplicativo local de leitura. O navegador envia uma URL pública e o nome da branch à API local. O processo de importação fixa a revisão antes de ler o código e grava um snapshot que as três vistas consultam pelo mesmo ID.

~~~mermaid
flowchart LR
    UI["React · Fluxo, Topologia e Lista"] --> API["API ASP.NET Core"]
    API --> DB["SQLite ou PostgreSQL"]
    DB --> Fila["Worker de importação"]
    Fila --> GitHub["GitHub REST e arquivos no SHA"]
    Fila --> Demo["Arquivos da demonstração"]
    Fila --> TS["Compilador TypeScript · AST em memória"]
    Fila --> CS["Roslyn · sintaxe e símbolos C#"]
    TS --> Validacao["Validação de fontes e grafo"]
    CS --> Validacao
    Validacao --> DB
~~~

## Responsabilidades

| Camada | Implementação | Responsabilidade |
| --- | --- | --- |
| Interface | React, TypeScript, Vite, React Flow e Dagre | Importação, seleção, filtro, navegação, lista responsiva e painel de fontes |
| Plano de controle | ASP.NET Core | Normalização do repositório, validação da branch e API de consulta |
| Ingestão | `SourceReader` e `ImportWorker` | Fixação do commit, inventário, download, conferência de blobs, chamadas aos analisadores e ativação |
| TS/TSX e Markdown | `analyzer/analyze.mjs` e processo Node | Módulos, referências, fluxo estático e comparação documental |
| C# | `CSharpAnalyzer` e Roslyn | Tipos, referências estáticas, chamadas resolvidas e rotas ASP.NET Core |
| Persistência | `ImportStore`, SQLite ou PostgreSQL | Fila, lease, snapshots imutáveis e outbox local |

## Importação e versionamento

1. A API aceita `https://github.com/owner/repo` e uma branch. A consulta confirma que o repositório é público e resolve o nome da branch para o commit e para a árvore correspondente.
2. O worker enumera a árvore e seleciona arquivos. O README recebe prioridade, seguido de TS/TSX e C#, Markdown e formatos de leitura textual. O limite é de 100 arquivos, 96 KiB por arquivo e 3 MiB no conjunto selecionado.
3. Cada conteúdo é pedido pelo SHA fixo. O worker usa o cabeçalho de objeto Git `blob <número de bytes>` para recomputar o hash e comparar com a árvore. Links simbólicos e submódulos ficam fora da ingestão.
4. Os analisadores recebem texto UTF-8. A demonstração local usa a mesma seleção e validação e calcula o commit Git de forma determinística a partir de seus arquivos.
5. A API valida cada destino de conexão e cada referência. Os intervalos usam linhas físicas a partir de 1 e são conferidos com o arquivo lido. O permalink usa `/blob/{sha}/{path}#L{início}-L{fim}` no GitHub.
6. O snapshot e o evento de conclusão são gravados na mesma transação. Uma falha conserva todos os snapshots íntegros e registra o estado terminal do job.

A seção **Cobertura do snapshot** mostra a contagem por linguagem e os motivos de exclusão. Repositórios com inventário truncado pelo GitHub aparecem com cobertura parcial. Arquivos incompatíveis, vazios, com erro de sintaxe ou além dos limites são contabilizados ou listados na cobertura.

## Leitura estática e interpretação

| Linguagem ou evidência | O que aparece no mapa | Limite |
| --- | --- | --- |
| TS/TSX | Imports e exports, referências relativas resolvidas, rotas Express literais, funções, chamadas ligadas a declarações e ramos de `if` | O compilador trabalha com arquivos em memória. Aliases de configuração, dependências instaladas e despachos dinâmicos ficam fora da resolução |
| C# | Classes, records, interfaces, structs, enums, tipos referenciados, contratos declarados, métodos e chamadas resolvidas, rotas Minimal API com padrão literal e `MapMethods` com coleção literal de verbos | A resolução usa metadados confiáveis do framework local. Inclui uma aproximação dos imports implícitos quando o manifesto os declara. Condições de MSBuild, pacotes do projeto, geradores e configuração de implantação ficam fora da análise. Rotas ficam restritas a registros de nível superior detectáveis |
| Markdown | Títulos e trechos documentais, incluindo README e ADRs | A comparação automática de HTTP cobre tabelas do README e status literal de handlers Express compatíveis |
| Outros textos | Trecho de arquivo e caminho no snapshot | JavaScript, SQL, YAML, manifestos .NET e outros formatos aceitos entram como leitura textual |

O rótulo **Observado no código** descreve sintaxe ou vínculo estático. **Documentado** identifica uma fonte escrita. **Previsto em teste** identifica código em arquivos de teste, com execução indisponível. **Inferido** identifica uma comparação interpretada e **Não verificado** aponta uma lacuna. Uma chamada C# a uma interface tem como destino a declaração da interface. A seleção da implementação em runtime depende da configuração efetiva.

O diagrama limita o recorte visual a 16 nós. O campo **Filtrar mapa** localiza nomes, caminhos, tipos e estados. **Focar seleção** reenquadra o nó ou a conexão selecionada. A lista mantém acessíveis todas as relações extraídas do recorte filtrado. A seção de evidências mostra runtime como indisponível neste aplicativo.

## API local

| Método e caminho | Resultado |
| --- | --- |
| `POST /api/imports` | Aceita `mode`, `url` e `branch` e retorna o job com HTTP 202. O cabeçalho `X-RepoMeridian: 1` identifica a chamada da interface |
| `GET /api/imports/{id}` | Estado, etapa, progresso, SHA resolvido, resultado ou erro de importação |
| `GET /api/snapshots/latest` | Último snapshot concluído ou JSON `null` |
| `GET /api/snapshots/{id}` | Grafo, cobertura, divergências e metadados de evidência no snapshot indicado |
| `GET /api/snapshots/{id}/evidence/{key}` | Trecho fixado no snapshot indicado. Uma referência ausente retorna HTTP 404 |
| `GET /api/workspace/ai?snapshot={id}` | Configuração pública de IA do projeto, com indicador de chave cadastrada |
| `PUT /api/workspace/ai?snapshot={id}` | Grava ou remove a chave e atualiza provedor, modelo, política e limite de saída |
| `GET`, `POST /api/workspace/snapshots/{id}/ideas` | Lista ou registra ideias no snapshot |
| `GET`, `POST /api/workspace/snapshots/{id}/proposals` | Lista ou prepara propostas com um arquivo evidenciado |
| `GET`, `PUT /api/workspace/snapshots/{id}/proposals/{proposal}` | Abre proposta ou executa a transição de preparo, edição ou aprovação |
| `GET /api/workspace/snapshots/{id}/proposals/{proposal}/patch?hash={hash}` | Baixa o patch autorizado. Um hash diferente ou aprovação ausente retorna HTTP 403 |
| `POST /api/workspace/snapshots/{id}/assist` | Usa o provedor configurado para consultar as evidências explicitamente autorizadas |
| `GET /api/workspace/snapshots/{id}/github` | Mostra se há configuração local do GitHub App para este projeto |
| `POST /api/workspace/snapshots/{id}/proposals/{proposal}/publication/plan` | Faz a pré-verificação de publicação com token sem escrita |
| `POST /api/workspace/snapshots/{id}/proposals/{proposal}/publication` | Confirma a revisão do diff, verifica o destino e publica o PR em rascunho |

~~~http
POST /api/imports HTTP/1.1
Content-Type: application/json
X-RepoMeridian: 1

{"mode":"github","url":"https://github.com/Nathan-Paranhos/SentinelMCP","branch":"main"}
~~~

Para a demonstração, envie `{"mode":"demo","branch":"main"}`. Use o `id` retornado para consultar o job e siga o `snapshotId` quando `status` for `completed`. Uma URL ou branch malformada retorna HTTP 400. Um job em andamento ocupa a fila local e uma nova solicitação recebe HTTP 409. Branch ausente, HTTP de origem, rede indisponível, conteúdo incompatível e timeout são registrados no job.

## Persistência e operação local

- `import_jobs` guarda estado, etapa, tentativa e lease. O claim é atômico. O lease dura 150 segundos e o orçamento de uma tentativa é de 100 segundos. Jobs interrompidos são retomados após o lease e têm até duas tentativas de processamento.
- `snapshots` guarda resultado e recortes de evidência. IDs de evidência são consultados em conjunto com o ID do snapshot.
- `import_outbox` registra pedido e resultado junto da mudança persistida. O aplicativo de leitura usa o outbox como registro local. O primeiro recorte dispensa consumidor externo.
- `workspace_records` guarda ideias e propostas por snapshot e configuração de IA por projeto. As revisões são monotônicas. Uma gravação concorrente com versão antiga recebe HTTP 409.
- Trabalhe com um banco separado para testes. O SQLite usa `.local/meridian.db` por padrão. `Meridian__Database` escolhe outro arquivo. `ConnectionStrings__Meridian` ativa PostgreSQL.
- A API e o Vite iniciam em loopback. A porta de desenvolvimento da interface é 5173 e a API usa 5098. A API também serve o pacote compilado em 5098. Este recorte opera com um workspace local.

Para investigar uma falha, consulte primeiro `GET /api/imports/{id}` e a etapa exibida no formulário. Confirme a URL canônica, a branch e o acesso à API do GitHub e a `raw.githubusercontent.com`. Os logs do worker registram etapa e código de erro. SQLite, credenciais e dados locais ficam fora do Git.

## Editor, credenciais e escopo

O preparo verifica o hash Git do blob antes de preencher a cópia editável. O servidor congela a proposta em revisão e calcula o SHA-256 do SHA-base e do diff. A exportação depende de confirmação na revisão atual e do hash do diff. Voltar ao editor invalida a autorização anterior. O patch é unificado e mantém caminho e base visíveis.

As configurações usam ASP.NET Data Protection. A chave de API fica protegida no banco por projeto e provedor. O anel persistente de proteção fica em `.local/keys`, com DPAPI no Windows. `Meridian__KeyDirectory` é configurável. Em ambientes Unix, o diretório do anel precisa ficar restrito à conta do serviço. A API de configuração devolve apenas o estado da chave.

A assistência aceita até seis referências do mesmo snapshot por consulta, com revisão da configuração e consentimento explícito. A conversa pode reenviar até quatro interações exibidas na sessão. A seleção de outras fontes reinicia o contexto. A resposta usa um esquema único e só pode citar referências presentes na requisição. O registro local de uma consulta concluída guarda metadados, incluindo provedor, modelo e IDs de evidência. As adaptações usam [OpenAI Responses](https://developers.openai.com/api/reference/resources/responses/methods/create) e [Anthropic Messages](https://platform.claude.com/docs/en/api/messages).

O serviço identifica a conta pelo cookie de sessão e restringe os jobs, snapshots e configurações de IA ao workspace autenticado. Ideias, propostas e publicações usam o snapshot como escopo e exigem a titularidade dele. Os arquivos públicos da landing e da marca ficam disponíveis antes do login.

A conta vinculada pelo código local é a operadora do GitHub App e da IA interna configurados no servidor. O GitHub App limita a publicação ao repositório autorizado no servidor e validado na instalação. A preparação e a publicação são autorizações distintas por proposta. Veja as configurações e limites em [Integrações do workspace](integracoes.md).
