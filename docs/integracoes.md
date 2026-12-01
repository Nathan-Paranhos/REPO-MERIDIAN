# Integrações do workspace

As duas integrações usam configuração do servidor local. Os caminhos de certificados e as chaves privadas ficam no computador que roda a API. A interface mostra o estado da configuração no projeto ativo. Reinicie a API depois de alterar variáveis ou trocar arquivos de credenciais.

Para usar essas credenciais pelo app, entre na conta operadora vinculada com o código local da instalação. Esse vínculo é feito durante o cadastro. Consulte [Acesso e dados anteriores](../README.md#acesso-e-dados-anteriores).

## GitHub App

Crie um [GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) com acesso de leitura e escrita em **Contents** e **Pull requests**. Instale o App apenas no repositório que vai receber as propostas e gere uma chave privada PEM.

No PowerShell, configure o processo que vai iniciar o RepoMeridian.

~~~powershell
$env:Meridian__GitHubApp__ClientId = '<client-id-do-app>'
$env:Meridian__GitHubApp__PrivateKeyPath = 'C:\segredos\repomeridian-app.pem'
$env:Meridian__GitHubApp__Repositories = 'owner/repo'
npm.cmd run dev
~~~

Separe repositórios autorizados por vírgulas. O ID numérico também pode ser informado por `Meridian__GitHubApp__AppId`. Em Bash, use `export` com os mesmos nomes de variáveis. A API assina um JWT RS256 com a chave RSA local e solicita um token da instalação restrito ao repositório selecionado. A pré-verificação usa permissões de leitura. O token de escrita só é solicitado após confirmação do diff e persistência da etapa de publicação. [Autenticação de GitHub Apps](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app)

### Abrir um PR em rascunho

1. Importe a branch de destino e prepare a alteração em **Revisão**.
2. Confira o diff e selecione **Verificar publicação**. A interface mostra o SHA-base, a branch de origem reservada, o arquivo e a validação local.
3. Registre o motivo da mudança, confirme que tem autorização e clique em **Autorizar e abrir PR em rascunho**.
4. Abra o PR pelo link da revisão. Caso a resposta do GitHub se perca, use **Verificar publicação** para procurar a mesma branch e o PR correspondente.

A publicação cobre um arquivo Markdown, C#, TS ou TSX por proposta e até 120 linhas adicionadas e removidas no diff. A validação local é documental ou sintática. Para C#, TS e TSX, o mantenedor também precisa registrar os testes de aplicação executados no ambiente do projeto e os resultados antes de publicar. O GitHub poderá disparar o CI da branch conforme as regras que você já configurou.

A API confere o SHA da branch, o blob e modo do arquivo e a sobreposição de caminho com PRs abertos na mesma base. Com o App configurado, a checagem acontece no preparo da edição e é refeita na publicação. Uma renomeação também conta como sobreposição. A operação interrompe quando a consulta abrange 30 PRs ou um PR exige mais que quatro páginas de 100 arquivos. Essas regras limitam a janela de preparação e o tamanho das consultas. A análise de sobreposição por caminho não detecta conflitos semânticos entre arquivos diferentes.

A autorização se vincula à revisão, ao SHA-base e ao hash do diff. O GitHub App cria uma branch `repomeridian/…` e abre um PR em rascunho. Uma tentativa interrompida pode deixar a branch reservada no GitHub. Antes de reutilizá-la, a API confere o commit pai, o conteúdo e o modo do arquivo e consulta o PR pelo head e pela base. Se houver um PR correspondente, a interface oferece registrar o existente.

## Provedor interno com mTLS

O provedor interno espera um endpoint HTTPS compatível com a [Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create), com suporte a resposta JSON e limite de tokens. Configure um certificado cliente PKCS#12/PFX vigente com chave privada. O certificado do servidor precisa ser confiável pela conta que executa a API e corresponder ao hostname do endpoint.

~~~powershell
$env:Meridian__InternalAi__Endpoint = 'https://ia.exemplo.interno/v1/responses'
$env:Meridian__InternalAi__CertificatePath = 'C:\segredos\cliente.pfx'
$env:Meridian__InternalAi__CertificatePassword = '<obter-do-cofre-local>'
npm.cmd run dev
~~~

Na interface, abra **Configurações**, escolha **Servidor interno (mTLS)**, selecione o modelo e habilite o provedor no projeto. Uma chave de API adicional é opcional e só é usada quando cadastrada para esse provedor. As solicitações usam mTLS no servidor e o endpoint exibido na confirmação. Um endpoint HTTP ou certificado inválido deixa a opção indisponível. O cliente verifica a cadeia e o nome do servidor pelo mecanismo TLS da plataforma e recusa redirecionamentos.

## Verificação

`npm test` inclui uma simulação de GitHub App com assinatura do JWT e verificação de permissões, aprovação, bloqueio por avanço da base, bloqueio por sobreposição, criação de PR em rascunho e reconciliação da resposta perdida. Também abre uma conexão mTLS local com uma autoridade de teste restrita ao cliente de teste.
