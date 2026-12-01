# Publicar o RepoMeridian no Netlify

O Netlify compila o frontend da branch `main` para `dist/`. A função `meridian-api` encaminha `/api/*` a uma instância HTTPS da API. O processo .NET executa o worker de importação e mantém os snapshots e as contas no banco. O navegador usa um único domínio do Netlify para login, canvas e API.

## 1. Subir a API

Use o `Dockerfile` na raiz para hospedar a API em um serviço de contêiner com HTTPS público. Ele inclui .NET 10, Node.js 22 e o analisador. A porta do contêiner é `8080` e `GET /healthz` deve responder `200` após a inicialização.

O `render.yaml` permite importar `Nathan-Paranhos/REPO-MERIDIAN` como Blueprint do Render. Ele configura uma instância na `main` com disco persistente em `/var/data`. Esse plano e o disco são cobrados pelo Render. [Blueprints](https://render.com/docs/blueprint-spec) · [Discos persistentes](https://render.com/docs/disks)

1. Gere um segredo aleatório para o proxy com `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Guarde o valor fora do Git.
2. No serviço da API, defina `Meridian__ProxySecret` com esse valor. O contêiner exige o segredo ao iniciar.
3. Monte o volume persistente em `/var/data`. O SQLite, as chaves que protegem credenciais e o código de vínculo do operador ficam nesse volume. Em outro provedor, use um volume equivalente. Se já tiver PostgreSQL, defina `ConnectionStrings__Meridian` com a conexão no formato `Host=…;Port=5432;Database=…;Username=…;Password=…;SSL Mode=VerifyFull`. Mantenha o volume para as chaves.
4. Abra `https://<endereço-da-api>/healthz` e confirme `200`. O acesso direto a `https://<endereço-da-api>/api/auth/session` deve responder `403`.

O banco de uma instalação nova é criado na inicialização. O build usa somente os fontes permitidos por `.dockerignore`. As opções de integração com IA interna e GitHub App usam configuração própria no servidor. [Integrações do workspace](integracoes.md)

## 2. Conectar a interface

1. No Netlify, importe o repositório `Nathan-Paranhos/REPO-MERIDIAN` e use `main` como branch de produção. O Netlify lê `netlify.toml` para detectar build, publicação e funções. [Deploy contínuo](https://docs.netlify.com/build/git-workflows/repo-permissions-linking/)
2. Nas variáveis do projeto, defina `MERIDIAN_API_ORIGIN` com a origem HTTPS da API, como `https://repomeridian-api.onrender.com`, e `MERIDIAN_PROXY_SECRET` com o mesmo valor de `Meridian__ProxySecret`. Restrinja ambas ao contexto **Production** e, se o plano oferecer escopo por função, selecione **Functions**. [Variáveis de ambiente](https://docs.netlify.com/build/environment-variables/overview/)
3. Acione um deploy da `main`. O Netlify fará novos deploys a cada atualização nessa branch. As prévias podem exibir a landing. Para testar a API em prévias, configure uma API com banco de teste e segredo próprios para esse contexto.

A função encaminha cookies e `Set-Cookie` pela mesma origem. A API confere o segredo do proxy e emite cookies `Secure`, `HttpOnly` e `SameSite=Strict`. Os endpoints de API usam `Cache-Control: no-store`.

## 3. Conferir o deploy

1. Abra a URL HTTPS do Netlify. Confira a landing e a marca animada, clique em **Entrar** e cadastre um usuário de teste.
2. Escolha **Demonstração local** e importe `main`. Abra um nó e uma conexão. Confira o intervalo de linhas e o SHA na evidência.
3. Saia e entre novamente. A importação deve continuar disponível. Em outro navegador, `GET /api/snapshots/latest` sem sessão deve responder `401`.
4. Se o formulário mostrar `api_unconfigured`, verifique a origem HTTPS e as variáveis da função e redeploy. Se `/healthz` falhar, confira a inicialização, o volume e o banco da API.

Para validar sem criar recursos remotos, execute `npm run build` seguido de `npm test`. O teste `tests/netlify.test.mjs` exercita o mesmo handler contra a API em um banco SQLite temporário.
