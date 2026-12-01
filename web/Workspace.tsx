import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, Download, ExternalLink, FileCode2, GitCommitHorizontal, GitPullRequest, Lightbulb, LockKeyhole, Pencil, Plus, Save, ShieldCheck, Sparkles } from 'lucide-react';
import { api, linesLabel, message, type Snapshot } from './model';

export type AiProfile = {
  revision: number; scope: string; provider: 'openai' | 'anthropic' | 'internal'; model: string;
  enabled: boolean; maxOutputTokens: number; keyConfigured: boolean; destination: string;
  internalConfigured: boolean; internalDestination: string | null;
};
export type IdeaDraft = { title: string; hypothesis: string; keep: string; test: string; evidenceIds: string[] };
type Idea = IdeaDraft & { createdAt: string };
type RecordOf<T> = { id: string; revision: number; value: T };
type Proposal = {
  title: string; evidenceId: string; path: string; blobSha: string; ideaId: string | null;
  stage: 'proposed' | 'editing' | 'review' | 'export-approved' | 'publishing' | 'publish-failed' | 'published';
  content: string | null; diffHash: string | null;
  publication?: { branch: string; authorizedAt: string; leaseUntil: string | null; exportApproved: boolean;
    pullRequestUrl: string | null; lastError: string | null; testReport?: string | null; reason?: string | null } | null;
};
type ProposalDetail = RecordOf<Proposal> & { diff: string };
export type ReviewSeed = { evidenceId?: string; ideaId?: string; title?: string };
type Answer = { answer: string; reason: string | null; keep: string | null; test: string | null; evidenceIds: string[] };
type GitHubState = { configured: boolean; repository: string; reason: string | null };
type DraftPlan = {
  revision: number; diffHash: string; repository: string; baseBranch: string; baseSha: string;
  branch: string; path: string; title: string; validation: string; existingUrl: string | null; requiresTestReport: boolean;
};

const project = (snapshot: Snapshot) => '/workspace/snapshots/' + snapshot.id;
const aiPath = (snapshot: Snapshot | null) => '/workspace/ai' + (snapshot ? '?snapshot=' + snapshot.id : '');
const json = (method: 'POST' | 'PUT', body: unknown): RequestInit => ({
  method, headers: { 'Content-Type': 'application/json', 'X-RepoMeridian': '1' }, body: JSON.stringify(body),
});
const blankIdea: IdeaDraft = { title: '', hypothesis: '', keep: '', test: '', evidenceIds: [] };
const providerName = { openai: 'OpenAI', anthropic: 'Anthropic', internal: 'Servidor interno (mTLS)' };
const aiReady = (profile: AiProfile) => profile.enabled && (profile.provider === 'internal' ? profile.internalConfigured : profile.keyConfigured);
const stages: Record<Proposal['stage'], string> = {
  proposed: 'Aguardando preparo', editing: 'Em edição', review: 'Em revisão', 'export-approved': 'Exportação autorizada',
  publishing: 'Publicação em andamento', 'publish-failed': 'Publicação precisa ser verificada', published: 'PR registrado no GitHub',
};

export function WorkspaceNotice({ children }: { children: React.ReactNode }) {
  const reference = typeof children === 'string' ? /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/.exec(children) : null;
  if (typeof children === 'string' && reference) {
    const url = reference[0];
    return <p className="workspace-alert" role="alert">{children.slice(0, reference.index)}
      <a href={url} target="_blank" rel="noreferrer">{url}</a>{children.slice(reference.index + url.length)}</p>;
  }
  return <p className="workspace-alert" role="alert">{children}</p>;
}

export function AiSettings({ snapshot }: { snapshot: Snapshot | null }) {
  const [profile, setProfile] = useState<AiProfile | null>(null);
  const [github, setGitHub] = useState<GitHubState | null>(null);
  const [key, setKey] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [provider, setProvider] = useState<AiProfile['provider']>('openai');
  const [model, setModel] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [limit, setLimit] = useState(768);
  const path = aiPath(snapshot);
  useEffect(() => {
    if (!snapshot) return;
    const controller = new AbortController();
    api<AiProfile>(path, { signal: controller.signal }).then(value => {
      setProfile(value); setProvider(value.provider); setModel(value.model);
      setEnabled(value.enabled); setLimit(value.maxOutputTokens);
    }).catch(failure => { if (!controller.signal.aborted) setError(message(failure)); });
    api<GitHubState>(project(snapshot) + '/github', { signal: controller.signal }).then(setGitHub)
      .catch(failure => { if (!controller.signal.aborted) setError(message(failure)); });
    return () => controller.abort();
  }, [path, snapshot]);

  async function save(removeKey: boolean) {
    if (!profile) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const next = await api<AiProfile>(path, json('PUT', {
        revision: profile.revision, provider, model, enabled: removeKey ? false : enabled,
        maxOutputTokens: limit, apiKey: removeKey ? '' : key, removeKey,
      }));
      setProfile(next); setKey(''); setEnabled(next.enabled);
      setNotice(removeKey ? 'Chave removida deste projeto.' : 'Configuração salva.');
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }

  if (!snapshot) return <div className="work-card"><h2>Configuração por projeto</h2>
    <p>Importe um repositório para escolher seu provedor, modelo e chave de API.</p></div>;

  return <div className="workspace-grid">
    <form className="work-card work-form" onSubmit={event => { event.preventDefault(); void save(false); }}>
      <div className="work-heading"><span className="work-emblem"><Sparkles size={20} /></span>
        <div><h2>Provedor e chave de API</h2><p>{profile?.scope ?? snapshot?.repository ?? 'Workspace local'}</p></div>
      </div>
      {error && <WorkspaceNotice>{error}</WorkspaceNotice>}
      {!profile && !error && <p role="status">Carregando configurações…</p>}
      {profile && <fieldset className="work-fields" disabled={busy}>
        <label>Provedor<select aria-label="Provedor" value={provider} onChange={event => {
          const next = event.target.value as AiProfile['provider'];
          setProvider(next); setModel(next === profile.provider ? profile.model : ''); setKey('');
        }}><option value="openai">OpenAI</option><option value="anthropic">Anthropic</option>
          <option value="internal">Servidor interno (mTLS)</option></select></label>
        {provider === 'internal' && <div className="work-item" aria-label="Certificado cliente">
          <strong>{profile.internalConfigured ? 'Certificado cliente disponível' : 'Certificado cliente pendente'}</strong>
          <p>{profile.internalDestination ? <code>{profile.internalDestination}</code> : 'Configure o endpoint HTTPS e o certificado PFX no servidor.'}</p>
          <a href="https://github.com/Nathan-Paranhos/REPO-MERIDIAN/blob/main/docs/integracoes.md#provedor-interno-com-mtls"
            target="_blank" rel="noreferrer">Como configurar mTLS <ExternalLink size={12} aria-hidden="true" /></a>
        </div>}
        <label>Modelo<input value={model} maxLength={120} onChange={event => setModel(event.target.value)}
          placeholder="Identificador no provedor" required={enabled} spellCheck={false} /></label>
        <label>{provider === 'internal' ? 'Chave de API opcional' : 'Chave de API'}<input type="password" value={key} maxLength={500} autoComplete="new-password"
          placeholder={profile.keyConfigured && profile.provider === provider ? '••••••••  Chave cadastrada' : 'Cole sua chave de API'}
          onChange={event => setKey(event.target.value)} /></label>
        <label>Limite por resposta<input type="number" min={128} max={2048} step={1} value={Number.isNaN(limit) ? '' : limit} required
          onChange={event => setLimit(event.target.valueAsNumber)} /></label>
        <label className="work-check"><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} />
          Habilitar dicas e conversa neste projeto</label>
        <div className="work-actions"><button className="primary work-button" type="submit"><Save size={15} /> Salvar configurações</button>
          {profile.keyConfigured && profile.provider === provider && <button className="small" type="button" onClick={() => void save(true)}>Remover chave</button>}</div>
      </fieldset>}
      {notice && <p role="status" className="work-notice">{notice}</p>}
    </form>
    <aside className="work-card work-summary">
      <div className="work-heading"><span className="work-emblem"><ShieldCheck size={19} /></span><h2>Envio de contexto</h2></div>
      <p>O servidor local guarda a chave de API criptografada. Cada pedido de dica ou conversa mostra o destino e as fontes selecionadas antes do envio.</p>
      {snapshot ? <dl className="work-meta"><dt>Projeto</dt><dd>{snapshot.repository}</dd><dt>Origem</dt>
        <dd>{snapshot.url ? <a href={snapshot.url} target="_blank" rel="noreferrer">Repositório público no GitHub</a> : 'Demonstração local'}</dd></dl> :
        <p>Abra um snapshot para configurar a IA do projeto que você quer consultar.</p>}
      <div className="work-item">
        <h3>GitHub App para publicação</h3>
        <p>{github?.configured ? 'App configurado para este repositório. A instalação é conferida na preparação do PR.' :
          github?.reason ?? 'Consultando configuração…'}</p>
        <a href="https://github.com/Nathan-Paranhos/REPO-MERIDIAN/blob/main/docs/integracoes.md#github-app"
          target="_blank" rel="noreferrer">Como configurar o GitHub App <ExternalLink size={12} aria-hidden="true" /></a>
      </div>
    </aside>
  </div>;
}

export function AssistPanel({ snapshot, ids, onIdea, onSettings }: {
  snapshot: Snapshot; ids: string[]; onIdea: (draft: IdeaDraft) => void; onSettings: () => void;
}) {
  const [mode, setMode] = useState<'tip' | 'chat' | null>(null);
  const [profile, setProfile] = useState<AiProfile | null>(null);
  const [chosen, setChosen] = useState(ids.slice(0, 6));
  const [confirmed, setConfirmed] = useState(false);
  const [question, setQuestion] = useState('');
  const [turns, setTurns] = useState<{ question: string; response: Answer }[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function open(next: 'tip' | 'chat') {
    setMode(next); setTurns([]); setQuestion(''); setConfirmed(false); setError(''); setProfile(null);
    try { setProfile(await api<AiProfile>(aiPath(snapshot))); }
    catch (failure) { setError(message(failure)); }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!confirmed || !profile || busy) return;
    setBusy(true); setError('');
    try {
      const response = await api<Answer>(project(snapshot) + '/assist', json('POST', {
        mode, question, evidenceIds: chosen, consent: true, profileRevision: profile.revision, destination: profile.destination,
        history: mode === 'chat' ? turns.slice(-4).map(turn => ({
          question: turn.question, answer: turn.response.answer.slice(0, 2000),
        })) : [],
      }));
      setTurns(values => mode === 'chat' ? [...values.slice(-4), { question, response }] : [{ question, response }]);
      if (mode === 'chat') setQuestion('');
    } catch (failure) { setError(message(failure)); }
    finally { setConfirmed(false); setBusy(false); }
  }
  const response = turns.at(-1)?.response;
  return <section className="assist-panel" aria-label="Assistência para a seleção">
    <div className="work-actions">
      <button type="button" className="small" aria-pressed={mode === 'tip'} onClick={() => void open('tip')} disabled={busy}><Sparkles size={14} /> Ver dica</button>
      <button type="button" className="small" aria-pressed={mode === 'chat'} onClick={() => void open('chat')} disabled={busy}>Falar com IA</button>
    </div>
    {mode && <form className="work-form" onSubmit={submit}>
      <h3>{mode === 'tip' ? 'Dica sobre a seleção' : 'Pergunta sobre a seleção'}</h3>
      {error && <WorkspaceNotice>{error}</WorkspaceNotice>}
      {!profile && !error && <p role="status">Consultando configuração…</p>}
      {profile && !aiReady(profile) && <button className="small" type="button" onClick={onSettings}>Configurar IA deste projeto</button>}
      {profile && aiReady(profile) && <>
        <p><strong>{providerName[profile.provider]} · {profile.model}</strong><br />
          <code>{profile.destination}</code><br />{snapshot.repository} · <code>{snapshot.sha.slice(0, 9)}</code></p>
        {mode === 'chat' && !!turns.length && <details><summary>Histórico que acompanha a próxima pergunta</summary>
          {turns.slice(-4).map((turn, index) => <p key={index}><strong>{turn.question}</strong><br />{turn.response.answer.slice(0, 2000)}</p>)}
        </details>}
        {mode === 'chat' && <label>Pergunta<textarea rows={3} value={question} required maxLength={1500}
          onChange={event => { setQuestion(event.target.value); setConfirmed(false); }} /></label>}
        <fieldset className="work-fields" disabled={busy}><legend>Trechos que serão enviados</legend>
          {ids.slice(0, 6).map(id => <label className="work-check" key={id}>
            <input type="checkbox" checked={chosen.includes(id)} onChange={event => {
              setChosen(event.target.checked ? [...chosen, id] : chosen.filter(item => item !== id)); setConfirmed(false); setTurns([]);
            }} /><span><code>{snapshot.evidence[id].path}</code> {linesLabel(snapshot.evidence[id])}</span>
          </label>)}
          <label className="work-check"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
            Autorizo o envio dos trechos marcados{mode === 'chat' && !!turns.length ? ' e do histórico exibido' : ''} a este provedor</label>
        </fieldset>
        <button className="primary work-button" type="submit" disabled={!confirmed || !chosen.length || busy}>
          {busy ? 'Consultando…' : mode === 'tip' ? 'Enviar pedido de dica' : 'Enviar pergunta'}
        </button>
      </>}
    </form>}
    {response && <div className="assist-answer">
      <p>{response.answer}</p>
      {response.reason && <p><strong>Motivo e risco</strong><br />{response.reason}</p>}
      {response.keep && <p><strong>Opção de manter</strong><br />{response.keep}</p>}
      {response.test && <p><strong>Como verificar</strong><br />{response.test}</p>}
      {!!response.evidenceIds.length && <ul>{response.evidenceIds.map(id =>
        <li key={id}><a href={'?snapshot=' + snapshot.id + '&evidence=' + id}>{snapshot.evidence[id].path} · {linesLabel(snapshot.evidence[id])}</a></li>)}</ul>}
      <button className="small" type="button" onClick={() => onIdea({
        title: '', hypothesis: response.answer.slice(0, 3000), keep: response.keep?.slice(0, 1500) ?? '',
        test: response.test?.slice(0, 1500) ?? '', evidenceIds: response.evidenceIds,
      })}><Lightbulb size={14} /> Usar como rascunho de ideia</button>
    </div>}
  </section>;
}

export function IdeasPanel({ snapshot, seed, onPromote }: {
  snapshot: Snapshot | null; seed: IdeaDraft | null; onPromote: (seed: ReviewSeed) => void;
}) {
  const [ideas, setIdeas] = useState<RecordOf<Idea>[]>([]);
  const [draft, setDraft] = useState(seed ?? blankIdea);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(!!snapshot);
  const [saved, setSaved] = useState(false);
  const path = snapshot ? project(snapshot) + '/ideas' : '';
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    api<RecordOf<Idea>[]>(path, { signal: controller.signal }).then(setIdeas)
      .catch(failure => { if (!controller.signal.aborted) setError(message(failure)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [path]);
  if (!snapshot) return <div className="work-card"><p>Importe um repositório para registrar ideias vinculadas a um commit.</p></div>;
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError(''); setSaved(false);
    try {
      const item = await api<RecordOf<Idea>>(path, json('POST', draft));
      setIdeas(previous => [item, ...previous]); setDraft(blankIdea); setSaved(true);
    } catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  return <div className="workspace-grid">
    <form className="work-card work-form" onSubmit={save}>
      <div className="work-heading"><span className="work-emblem"><Lightbulb size={20} /></span><h2>Registrar ideia</h2></div>
      {error && <WorkspaceNotice>{error}</WorkspaceNotice>}
      <label>Título<input value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} required maxLength={120} /></label>
      <label>Hipótese ou problema<textarea value={draft.hypothesis} onChange={event => setDraft({ ...draft, hypothesis: event.target.value })} required maxLength={3000} rows={4} /></label>
      <label>Alternativa de manter<textarea value={draft.keep} onChange={event => setDraft({ ...draft, keep: event.target.value })} maxLength={1500} rows={2} /></label>
      <label>Teste mais curto<textarea value={draft.test} onChange={event => setDraft({ ...draft, test: event.target.value })} maxLength={1500} rows={2} /></label>
      {!!draft.evidenceIds.length && <p>{draft.evidenceIds.length} evidência(s) vinculadas ao snapshot.</p>}
      <button className="primary work-button" disabled={busy} type="submit"><Plus size={15} /> Salvar ideia</button>
      {saved && <p role="status">Ideia salva neste snapshot.</p>}
    </form>
    <section className="work-card work-history" aria-label="Ideias salvas">
      <h2>Ideias salvas</h2>
      {loading && <p role="status">Carregando ideias…</p>}
      {!loading && !ideas.length && <p>As ideias deste snapshot aparecerão aqui.</p>}
      {ideas.map(idea => <article key={idea.id} className="work-item">
        <h3>{idea.value.title}</h3><p>{idea.value.hypothesis}</p>
        {idea.value.keep && <p><strong>Manter</strong> {idea.value.keep}</p>}
        {idea.value.test && <p><strong>Verificar</strong> {idea.value.test}</p>}
        <button type="button" className="small" onClick={() =>
          onPromote({ ideaId: idea.id, title: idea.value.title, evidenceId: idea.value.evidenceIds[0] })}>
          Preparar proposta <ArrowRight size={14} /></button>
      </article>)}
    </section>
  </div>;
}

export function ReviewPanel({ snapshot, seed }: { snapshot: Snapshot | null; seed: ReviewSeed | null }) {
  const [list, setList] = useState<RecordOf<Proposal>[]>([]);
  const [selected, setSelected] = useState<ProposalDetail | null>(null);
  const [evidenceId, setEvidenceId] = useState(seed?.evidenceId ?? '');
  const [title, setTitle] = useState(seed?.title ?? '');
  const [originIdea, setOriginIdea] = useState(seed?.ideaId ?? null);
  const [content, setContent] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const endpoint = snapshot ? project(snapshot) + '/proposals' : '';
  useEffect(() => {
    if (!endpoint) return;
    const controller = new AbortController();
    api<RecordOf<Proposal>[]>(endpoint, { signal: controller.signal }).then(setList)
      .catch(failure => { if (!controller.signal.aborted) setError(message(failure)); });
    return () => controller.abort();
  }, [endpoint]);
  if (!snapshot) return <div className="work-card"><p>Importe um repositório para abrir um arquivo no editor local.</p></div>;
  const files = new Map(Object.entries(snapshot.evidence).map(([id, source]) => [source.path, id]));
  if (evidenceId && snapshot.evidence[evidenceId]) files.set(snapshot.evidence[evidenceId].path, evidenceId);
  function load(next: ProposalDetail) {
    setSelected(next); setContent(next.value.content ?? '');
    setList(previous => [next, ...previous.filter(item => item.id !== next.id)]);
  }
  async function perform(work: () => Promise<ProposalDetail>, success?: string) {
    setBusy(true); setNotice(''); setError('');
    try { load(await work()); if (success) setNotice(success); }
    catch (failure) { setError(message(failure)); }
    finally { setBusy(false); }
  }
  function change(action: string, success?: string) {
    if (selected) void perform(() => api<ProposalDetail>(endpoint + '/' + selected.id, json('PUT', {
      action, revision: selected.revision, content: action === 'save' || action === 'review' ? content : null,
      diffHash: selected.value.diffHash,
    })), success);
  }
  return <div className="review-grid">
    <aside className="work-card work-history">
      <h2>Propostas</h2>
      <button className="small" type="button" disabled={busy} onClick={() => {
        setSelected(null); setError(''); setNotice(''); setEvidenceId(''); setTitle(''); setOriginIdea(null);
      }}>
        <Plus size={14} /> Nova edição
      </button>
      {list.map(item => <button key={item.id} className="work-item work-pick" type="button"
        disabled={busy} aria-pressed={selected?.id === item.id}
        onClick={() => void perform(() => api<ProposalDetail>(endpoint + '/' + item.id))}>
        <strong>{item.value.title}</strong><small>{stages[item.value.stage]}</small>
      </button>)}
    </aside>
    <section className="work-card work-form">
      {error && <WorkspaceNotice>{error}</WorkspaceNotice>}
      {!selected ? <form className="work-form" onSubmit={event => {
        event.preventDefault(); void perform(() => api<ProposalDetail>(endpoint, json('POST', { title: title || null,
          evidenceId, ideaId: originIdea })));
      }}>
        <div className="work-heading"><span className="work-emblem"><Pencil size={19} /></span><h2>Preparar edição</h2></div>
        <label>Arquivo do snapshot<select aria-label="Arquivo do snapshot" value={evidenceId} onChange={event => setEvidenceId(event.target.value)} required>
          <option value="">Selecione um arquivo</option>
          {[...files.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([path, id]) =>
            <option key={path} value={id}>{path}</option>)}
        </select></label>
        <label>Título da proposta<input value={title} onChange={event => setTitle(event.target.value)} maxLength={120} /></label>
        <button className="primary work-button" type="submit" disabled={busy || !files.size}>Criar proposta</button>
      </form> : <>
        <div className="work-heading"><span className="work-emblem"><FileCode2 size={19} /></span><div>
          <h2>{selected.value.title}</h2><p>{stages[selected.value.stage]}</p>
        </div></div>
        <div className="review-source"><code>{selected.value.path}</code><span><GitCommitHorizontal size={15} /> <code>{snapshot.sha}</code></span></div>
        {selected.value.stage === 'proposed' && <>
          <p>Autorize a abertura de uma cópia editável deste arquivo no commit indicado.</p>
          <button className="primary work-button" disabled={busy} type="button" onClick={() => change('prepare')}>
            <ShieldCheck size={16} /> Aprovar preparo e abrir editor
          </button>
        </>}
        {selected.value.stage === 'editing' && <>
          <label>Editor local<textarea className="code-editor" value={content} onChange={event => {
            setContent(event.target.value); setNotice('');
          }}
            autoComplete="off" autoCapitalize="off" spellCheck={false} rows={16} /></label>
          <div className="work-actions">
            <button className="small" disabled={busy} type="button" onClick={() => change('save', 'Rascunho salvo.')}>Salvar rascunho</button>
            <button className="primary work-button" disabled={busy} type="button" onClick={() => change('review')}>Revisar alterações</button>
          </div>
        </>}
        {selected.value.diffHash && <>
          <h3>Diff da proposta</h3>
          <div className="review-diff" tabIndex={0} aria-label="Diff da proposta">
            <pre>{selected.diff.split('\n').map((line, index) => <span key={index}
              className={line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : ''}>{line || '\u00a0'}</span>)}</pre>
          </div>
          <dl className="work-meta"><dt>Hash do diff</dt><dd><code>{selected.value.diffHash}</code></dd>
            <dt>Testes do repositório</dt><dd>Não executados</dd></dl>
          <div className="work-actions">
            {(selected.value.stage === 'review' || selected.value.stage === 'export-approved') &&
              <button className="small" disabled={busy} type="button" onClick={() => change('reopen')}>Voltar ao editor</button>}
            {selected.value.stage === 'review' ? <button className="primary work-button" type="button" disabled={busy}
              onClick={() => change('approve-export')}><LockKeyhole size={15} /> Autorizar exportação</button> :
              (selected.value.stage === 'export-approved' || selected.value.publication?.exportApproved) &&
              <a className="primary work-button" href={'/api' + endpoint + '/' + selected.id + '/patch?hash=' + selected.value.diffHash}>
                <Download size={15} /> Baixar patch</a>}
          </div>
          <PublicationPanel key={selected.id + ':' + selected.revision} snapshot={snapshot} selected={selected}
            onUpdate={load} onBusy={setBusy} disabled={busy} />
        </>}
      </>}
      {notice && <p role="status" className="work-notice">{notice}</p>}
    </section>
  </div>;
}

function PublicationPanel({ snapshot, selected, onUpdate, onBusy, disabled }: {
  snapshot: Snapshot; selected: ProposalDetail; onUpdate: (next: ProposalDetail) => void;
  onBusy: (busy: boolean) => void; disabled: boolean;
}) {
  const [github, setGitHub] = useState<GitHubState | null>(null);
  const [plan, setPlan] = useState<DraftPlan | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [testReport, setTestReport] = useState(selected.value.publication?.testReport ?? '');
  const [reason, setReason] = useState(selected.value.publication?.reason ?? '');
  const [error, setError] = useState('');
  const path = project(snapshot) + '/proposals/' + selected.id;
  const publication = selected.value.publication;
  useEffect(() => {
    if (snapshot.mode !== 'github') return;
    const controller = new AbortController();
    api<GitHubState>(project(snapshot) + '/github', { signal: controller.signal }).then(setGitHub)
      .catch(failure => { if (!controller.signal.aborted) setError(message(failure)); });
    return () => controller.abort();
  }, [snapshot]);
  if (snapshot.mode !== 'github') return null;
  async function prepare() {
    onBusy(true); setError(''); setAccepted(false); setPlan(null);
    try { setPlan(await api<DraftPlan>(path + '/publication/plan', json('POST', {}))); }
    catch (failure) { setError(message(failure)); }
    finally { onBusy(false); }
  }
  async function publish(event: FormEvent) {
    event.preventDefault();
    if (!plan || !accepted || disabled) return;
    onBusy(true); setError('');
    try {
      onUpdate(await api<ProposalDetail>(path + '/publication', json('POST', {
        revision: plan.revision, diffHash: plan.diffHash, validation: plan.validation, authorized: true, testReport, reason,
      })));
    } catch (failure) {
      setError(message(failure)); setAccepted(false); setPlan(null);
      const latest = await api<ProposalDetail>(path).catch(() => null);
      if (latest && latest.revision !== selected.revision) onUpdate(latest);
    } finally { onBusy(false); }
  }
  return <section className="work-form publication-panel" aria-label="Publicação no GitHub">
    <h3>PR em rascunho</h3>
    {publication?.pullRequestUrl ? <a className="small" href={publication.pullRequestUrl} target="_blank" rel="noreferrer">
      <GitPullRequest size={15} /> Abrir PR no GitHub</a> : <>
      {error && <WorkspaceNotice>{error}</WorkspaceNotice>}
      {publication?.lastError && !error && <WorkspaceNotice>{publication.lastError}</WorkspaceNotice>}
      {github && !github.configured && <p>{github.reason}</p>}
      {github?.configured && <button className="small" type="button" disabled={disabled} onClick={() => void prepare()}>
        <GitPullRequest size={15} /> Verificar publicação</button>}
      {plan && <form className="work-form" onSubmit={publish}>
        <dl className="work-meta">
          <dt>Destino</dt><dd>{plan.repository} · <code>{plan.baseBranch}</code></dd>
          <dt>SHA-base</dt><dd><code>{plan.baseSha}</code></dd>
          <dt>Branch</dt><dd><code>{plan.branch}</code></dd>
          <dt>Título</dt><dd>{plan.title}</dd>
          <dt>Arquivo</dt><dd><code>{plan.path}</code></dd>
          <dt>Validação</dt><dd>{plan.validation}</dd>
        </dl>
        {plan.existingUrl && <a href={plan.existingUrl} target="_blank" rel="noreferrer">PR já localizado no GitHub</a>}
        <label>Motivo da publicação<textarea rows={2} required maxLength={1500} value={reason} onChange={event => {
          setReason(event.target.value); setAccepted(false);
        }} /></label>
        {plan.requiresTestReport && <label>Testes executados e resultados
          <textarea rows={3} required maxLength={1500} value={testReport} onChange={event => {
            setTestReport(event.target.value); setAccepted(false);
          }} />
        </label>}
        <p>O GitHub pode executar o CI da branch conforme a configuração do repositório.</p>
        <label className="work-check"><input type="checkbox" checked={accepted} onChange={event => setAccepted(event.target.checked)} />
          Sou responsável pela alteração ou tenho autorização e aprovo o envio deste diff ao GitHub.</label>
        <button type="submit" className="primary work-button"
          disabled={!accepted || disabled || !reason.trim() || plan.requiresTestReport && !testReport.trim()}>
          {plan.existingUrl ? 'Registrar PR existente' : 'Autorizar e abrir PR em rascunho'}</button>
      </form>}
    </>}
  </section>;
}
