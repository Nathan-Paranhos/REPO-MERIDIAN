import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ShieldCheck } from 'lucide-react';
import { api, message } from './model';

export type Viewer = { id: string; username: string; operatorAccess: boolean };
type Session = { user: Viewer | null; legacyAvailable: boolean };
const accessRequest = (body: object): RequestInit => ({
  method: 'POST', headers: { 'Content-Type': 'application/json', 'X-RepoMeridian': '1' }, body: JSON.stringify(body),
});

export function SessionLoading({ error = '', retry }: { error?: string; retry?: () => void }) {
  return <div className="session-loading" role={error ? 'alert' : 'status'}>
    <img src="/marca/repomeridian-logo.svg" alt="RepoMeridian" width={215} height={34} />
    <span>{error || 'Carregando o workspace…'}</span>
    {error && <button type="button" className="access-action" onClick={retry}>Tentar novamente</button>}
  </div>;
}

export function AccessGate({ children }: { children: (viewer: Viewer, signOut: () => Promise<void>) => ReactNode }) {
  const [session, setSession] = useState<Session | undefined>();
  const [error, setError] = useState('');
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api<Session>('/auth/session', { signal: controller.signal }).then(value => { setSession(value); setError(''); })
      .catch(failure => { if (!controller.signal.aborted) setError(message(failure)); });
    return () => controller.abort();
  }, [generation]);
  useEffect(() => {
    const expire = () => {
      sessionStorage.removeItem('repomeridian:import');
      setSession(undefined);
      setGeneration(value => value + 1);
    };
    addEventListener('repomeridian-session-expired', expire);
    addEventListener('storage', expireOtherSession);
    function expireOtherSession(event: StorageEvent) {
      if (event.key === 'repomeridian:session-change') expire();
    }
    return () => {
      removeEventListener('repomeridian-session-expired', expire);
      removeEventListener('storage', expireOtherSession);
    };
  }, []);
  function announceSession() {
    sessionStorage.removeItem('repomeridian:import');
    localStorage.setItem('repomeridian:session-change', String(Date.now()));
  }
  async function signOut() {
    await api('/auth/logout', accessRequest({}));
    announceSession();
    history.replaceState(null, '', '/workspace.html');
    setSession(undefined);
    setGeneration(value => value + 1);
  }
  if (session?.user) return children(session.user, signOut);
  if (!session) return <SessionLoading error={error} retry={() => { setError(''); setGeneration(value => value + 1); }} />;
  return <AccessForm legacy={session.legacyAvailable} onAccess={value => {
    announceSession();
    const url = new URL(location.href);
    url.searchParams.delete('cadastro');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
    setSession(value);
  }} />;
}

function AccessForm({ legacy, onAccess }: { legacy: boolean; onAccess: (value: Session) => void }) {
  const [register, setRegister] = useState(new URLSearchParams(location.search).get('cadastro') === '1');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function changeMode(next: boolean) {
    setRegister(next); setError(''); setPassword(''); setRepeat(''); setCode('');
    const url = new URL(location.href);
    if (next) url.searchParams.set('cadastro', '1'); else url.searchParams.delete('cadastro');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (register && password !== repeat) { setError('As duas senhas precisam ser iguais.'); return; }
    setBusy(true); setError('');
    try {
      const result = await api<Session>('/auth/' + (register ? 'register' : 'login'), accessRequest({
        username, password, legacyCode: register && legacy ? code : null,
      }));
      onAccess(result);
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  return <div className="access-page">
    <header className="access-head">
      <a href="/" aria-label="Início do RepoMeridian"><img src="/marca/repomeridian-logo.svg" alt="RepoMeridian" width={176} height={28} /></a>
      <a className="access-back" href="/"><ArrowLeft size={15} aria-hidden="true" /> Voltar ao início</a>
    </header>
    <main className="access-layout">
      <section className="access-intro" aria-labelledby="access-intro-title">
        <img src="/marca/repomeridian-logo-branco.svg" alt="RepoMeridian" width={184} height={36} />
        <h2 id="access-intro-title">Da arquitetura à fonte.</h2>
        <p>Seu espaço para conferir evidências, registrar ideias e revisar mudanças.</p>
      </section>
      <section className="access-card" aria-labelledby="access-title">
        <div className="access-toggle" role="group" aria-label="Modo de acesso">
          <button type="button" aria-pressed={!register} onClick={() => changeMode(false)} disabled={busy}>Entrar</button>
          <button type="button" aria-pressed={register} onClick={() => changeMode(true)} disabled={busy}>Criar conta</button>
        </div>
        <h1 id="access-title">{register ? 'Crie sua conta' : 'Entre no seu workspace'}</h1>
        <p>{register ? 'Escolha um usuário e uma senha para guardar seu trabalho.' : 'Informe o usuário e a senha que você cadastrou.'}</p>
        <form onSubmit={submit}>
          <label>Nome de usuário<input name="username" autoComplete="username" autoCapitalize="none" spellCheck={false}
            value={username} onChange={event => setUsername(event.target.value)} required maxLength={40} disabled={busy} /></label>
          <label>Senha<input name="password" type="password" autoComplete={register ? 'new-password' : 'current-password'}
            value={password} onChange={event => setPassword(event.target.value)} required minLength={register ? 10 : undefined}
            maxLength={128} disabled={busy} /></label>
          {register && <label>Confirmar senha<input name="confirm" type="password" autoComplete="new-password"
            value={repeat} onChange={event => setRepeat(event.target.value)} required minLength={10} maxLength={128} disabled={busy} /></label>}
          {register && legacy && <details className="access-recovery">
            <summary>Vincular workspace anterior ou integrações do servidor</summary>
            <p>Se você administra esta instalação, use o código local de <code>.local/legacy-claim.txt</code> para vincular os dados e as integrações a esta conta.</p>
            <label>Código local<input name="legacy" type="password" value={code} autoComplete="off" spellCheck={false}
              onChange={event => setCode(event.target.value)} maxLength={64} disabled={busy} /></label>
          </details>}
          {error && <p className="access-error" role="alert">{error}</p>}
          <button type="submit" className="access-action" disabled={busy}>
            {busy ? 'Verificando…' : register ? 'Cadastrar e entrar' : 'Entrar no workspace'}<ArrowRight size={17} aria-hidden="true" />
          </button>
        </form>
        <p className="access-foot"><ShieldCheck size={16} aria-hidden="true" /> Cada conta acessa o próprio workspace.</p>
      </section>
    </main>
  </div>;
}
