import { lazy, Suspense, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ArrowDownToLine, ArrowRight, BookOpen, ChartNoAxesColumn, ChevronRight, CircleAlert, CodeXml, FileText,
  Check, GitBranch, GitCommitHorizontal, GitFork, Github, Layers3, Lightbulb, List, LockKeyhole,
  LogOut, Network, PanelLeftClose, PanelLeftOpen, Pencil, Plus, Search, Settings2, X,
} from 'lucide-react';
import { Diagram, filterGraph, MapList } from './Canvas';
import { Inspector, Status } from './Inspector';
import { api, message, type Job, type Lens, type Mode, type Selection, type Snapshot, type View } from './model';
import type { IdeaDraft, ReviewSeed } from './Workspace';
import type { Viewer } from './Access';
import './styles.css';

const jobKey = 'repomeridian:import';
const stages: Record<string, string> = {
  queued: 'Aguardando a fila local', resolve: 'Resolvendo a branch e o commit', inventory: 'Lendo a árvore do commit',
  download: 'Baixando os arquivos selecionados', analysis: 'Analisando a estrutura', validate: 'Validando as evidências',
};
const views = [
  { id: 'flow', label: 'Fluxo', Icon: GitFork },
  { id: 'topology', label: 'Topologia', Icon: Network },
  { id: 'list', label: 'Lista', Icon: List },
] as const;
const mobile = () => window.matchMedia('(max-width: 760px)').matches;
const commitLink = (snapshot: Snapshot) => snapshot.url ? snapshot.url + '/commit/' + snapshot.sha : undefined;
const getJobId = () => sessionStorage.getItem(jobKey);
const navigation = [
  { id: 'arquitetura', label: 'Arquitetura', title: '', Icon: Network, description: '' },
  { id: 'ideias', label: 'Ideias', title: 'Ideias do projeto', Icon: Lightbulb, description: 'Registre hipóteses e evidências no snapshot ativo.' },
  { id: 'revisao', label: 'Revisão', title: 'Revisão e edição', Icon: Pencil, description: 'Prepare uma edição local, confira o diff e autorize a exportação.' },
  { id: 'configuracoes', label: 'Configurações', title: 'Configurações', Icon: Settings2, description: 'Gerencie o provedor, o modelo e a chave de API deste projeto.' },
] as const;
type Section = typeof navigation[number]['id'];
const importSteps = [
  { id: 'resolve', label: 'Commit' }, { id: 'inventory', label: 'Árvore' },
  { id: 'download', label: 'Arquivos' }, { id: 'analysis', label: 'Análise' }, { id: 'validate', label: 'Evidências' },
];
const AiSettings = lazy(() => import('./Workspace').then(module => ({ default: module.AiSettings })));
const IdeasPanel = lazy(() => import('./Workspace').then(module => ({ default: module.IdeasPanel })));
const ReviewPanel = lazy(() => import('./Workspace').then(module => ({ default: module.ReviewPanel })));

function Coverage({ snapshot }: { snapshot: Snapshot }) {
  const { coverage, inventory } = snapshot;
  const ignored = inventory.excluded.reduce((count, group) => count + group.count, 0);
  return <section className="coverage" aria-labelledby="coverage-title">
    <h2 id="coverage-title"><ChartNoAxesColumn size={18} aria-hidden="true" /> Cobertura do snapshot</h2>
    <dl className="coverage-grid">
      {[
        { Icon: CodeXml, count: coverage.typeScript, label: 'Arquivos TS/TSX' },
        { Icon: CodeXml, count: coverage.cSharp, label: 'Arquivos C#' },
        { Icon: BookOpen, count: coverage.markdown, label: 'Documentos Markdown' },
        { Icon: FileText, count: coverage.text, label: 'Somente leitura textual' },
        { Icon: Layers3, count: ignored, label: 'Entradas excluídas' },
      ].map(({ Icon, count, label }) => <div key={label}><dt><Icon size={16} aria-hidden="true" /> {label}</dt><dd>{count}</dd></div>)}
    </dl>
    <p>{inventory.entries} {inventory.entries === 1 ? 'entrada recebida na árvore' : 'entradas recebidas na árvore'}. {inventory.truncated ? 'O GitHub truncou esta árvore. A cobertura é parcial.' : 'A análise é estática.'}</p>
    {coverage.partial.length > 0 && <p>Estrutura ignorada por erro de sintaxe em {coverage.partial.join(', ')}.</p>}
    {coverage.limits.map(limit => <p key={limit}>{limit}</p>)}
    <details>
      <summary>Ver escopo e exclusões</summary>
      <p>O fluxo mostra rotas literais do Express e do ASP.NET Core, chamadas estáticas e condições de if em TS/TSX. A topologia registra módulos, tipos e referências do código. Em Markdown, a comparação automática de status HTTP cobre tabelas do README e handlers Express compatíveis. Chamadas dinâmicas e comportamento em execução ficam fora da análise.</p>
      {inventory.excluded.length > 0 && <ul>{inventory.excluded.map(group => <li key={group.reason}>
        <strong>{group.reason} ({group.count})</strong> <code>{group.paths.join(', ')}{group.count > group.paths.length ? '…' : ''}</code>
      </li>)}</ul>}
    </details>
  </section>;
}

function BrandIntro({ onSkip }: { onSkip: () => void }) {
  const [playing, setPlaying] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  return <div className="intro" onKeyDown={event => { if (event.key === 'Escape' && playing) { setPlaying(false); onSkip(); } }}>
    {playing ? <iframe title="Abertura RepoMeridian" aria-hidden="true" tabIndex={-1} sandbox="allow-scripts"
      src="/marca/repomeridian-logo-animada.html" /> : <img src="/marca/repomeridian-logo-branco.svg" alt="RepoMeridian" />}
    {playing && <button type="button" onClick={() => { setPlaying(false); onSkip(); }}>Pular abertura <ChevronRight size={15} /></button>}
  </div>;
}
function ImportProgress({ job }: { job?: Job }) {
  const current = importSteps.findIndex(step => step.id === job?.stage);
  return <section className="import-progress" aria-label="Progresso da importação">
    <div className="import-mark" aria-hidden="true"><img src="/marca/repomeridian-simbolo.svg" alt="" /></div>
    <div className="import-progress-content">
      <div role="status" className="import-status">
        <strong>{job?.stage === 'download' && job.mode === 'demo' ? 'Lendo os arquivos locais' :
          job ? stages[job.stage] ?? 'Abrindo canvas' : 'Iniciando importação'}</strong>
        {job?.sha && <code>{job.sha.slice(0, 9)}</code>}
        {job?.done != null && job.total != null && <span>{job.done} / {job.total} arquivos</span>}
      </div>
      <ol className="import-stages">{importSteps.map((step, index) => <li key={step.id}
        data-state={index < current ? 'done' : index === current ? 'active' : undefined} aria-current={index === current ? 'step' : undefined}>
        {index < current && <Check size={13} aria-hidden="true" />}{step.label}</li>)}</ol>
      {job?.stage === 'download' && !!job.total && <progress max={job.total} value={job.done ?? 0} aria-label="Arquivos lidos" />}
    </div>
  </section>;
}

export default function App({ viewer, signOut }: { viewer: Viewer; signOut: () => Promise<void> }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [section, setSection] = useState<Section>(() => navigation.find(item => '#' + item.id === location.hash)?.id ?? 'arquitetura');
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('repomeridian:sidebar') === 'collapsed' || mobile());
  const [ideaSeed, setIdeaSeed] = useState<IdeaDraft | null>(null);
  const [reviewSeed, setReviewSeed] = useState<ReviewSeed | null>(null);
  const [brandPreview, setBrandPreview] = useState(false);
  const [sessionError, setSessionError] = useState('');
  const [view, setView] = useState<View>(() => mobile() ? 'list' : 'flow');
  const [listLens, setListLens] = useState<Lens>('flow');
  const [selection, setSelection] = useState<Selection | null>(null);
  const [query, setQuery] = useState('');
  const [moduleId, setModuleId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [mode, setMode] = useState<Mode>('github');
  const [url, setUrl] = useState('');
  const [branch, setBranch] = useState('main');
  const [jobId, setJobId] = useState<string | null>(getJobId);
  const [job, setJob] = useState<Job>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadingError, setLoadingError] = useState('');
  const [loading, setLoading] = useState(true);
  const urlInput = useRef<HTMLInputElement>(null);
  const branchInput = useRef<HTMLInputElement>(null);
  const importButton = useRef<HTMLButtonElement>(null);
  const brandDialog = useRef<HTMLDialogElement>(null);
  const canvasHeading = useRef<HTMLHeadingElement>(null);
  const selectionOrigin = useRef<HTMLElement | SVGElement | null>(null);
  const shouldFocusCanvas = useRef(false);
  const focusForm = () => requestAnimationFrame(() => (mode === 'github' ? urlInput : branchInput).current?.focus());
  const importing = busy || !!jobId;
  const lens = view === 'list' ? listLens : view;
  const activeSection = navigation.find(item => item.id === section)!;

  useEffect(() => {
    const controller = new AbortController();
    const initialLink = new URLSearchParams(window.location.search);
    const requested = initialLink.get('snapshot');
    const path = requested ? '/snapshots/' + encodeURIComponent(requested) : '/snapshots/latest';
    api<Snapshot | null>(path, { signal: controller.signal }).then(result => {
      setSnapshot(result);
      const evidenceId = initialLink.get('evidence');
      if (result && evidenceId) setSelection({ lens: 'flow', type: 'evidence', id: evidenceId });
    }).catch(failure => { if (!controller.signal.aborted) setLoadingError(message(failure)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!jobId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let errors = 0;
    const options = { signal: controller.signal };
    const finish = () => { sessionStorage.removeItem(jobKey); setJobId(null); };
    async function poll() {
      try {
        const next = await api<Job>('/imports/' + jobId, options);
        setJob(next);
        setMode(next.mode);
        setBranch(next.branch);
        if (next.status === 'failed') {
          setSection('arquitetura');
          window.history.replaceState(null, '', location.pathname + location.search);
          setExpanded(true);
          setError(next.error ?? 'A importação falhou.');
          finish();
        } else if (next.status === 'completed' && next.snapshotId) {
          const result = await api<Snapshot>('/snapshots/' + next.snapshotId, options);
          shouldFocusCanvas.current = true;
          setSnapshot(result);
          setSelection(null);
          setModuleId(null);
          setQuery('');
          setView(mobile() ? 'list' : 'flow');
          setSection('arquitetura');
          setIdeaSeed(null);
          setReviewSeed(null);
          setListLens('flow');
          setExpanded(false);
          setLoadingError('');
          window.history.replaceState(null, '', window.location.pathname);
          finish();
        } else {
          errors = 0;
          timer = setTimeout(poll, 450);
        }
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (++errors < 3) {
          timer = setTimeout(poll, 1000);
          return;
        }
        setExpanded(true);
        setError(message(failure));
        setSection('arquitetura');
        finish();
      }
    }
    void poll();
    return () => { clearTimeout(timer); controller.abort(); };
  }, [jobId]);

  useEffect(() => {
    if (snapshot && shouldFocusCanvas.current) {
      shouldFocusCanvas.current = false;
      canvasHeading.current?.focus();
    }
  }, [snapshot]);

  useEffect(() => {
    const narrow = window.matchMedia('(max-width: 760px)');
    const switchToList = () => { if (narrow.matches) setView('list'); };
    narrow.addEventListener('change', switchToList);
    return () => narrow.removeEventListener('change', switchToList);
  }, []);

  const paths = useMemo(() => Object.fromEntries(
    snapshot ? [...snapshot.flow.nodes, ...snapshot.topology.nodes].flatMap(node => {
      const evidence = snapshot.evidence[node.evidenceIds[0]];
      return evidence ? [[node.id, evidence.path]] : [];
    }) : [],
  ), [snapshot]);
  const filtered = useMemo(() => snapshot && filterGraph(snapshot[lens], query, paths, lens === 'flow' ? moduleId : null),
    [snapshot, lens, query, paths, moduleId]);

  async function importRepository(event: FormEvent) {
    event.preventDefault();
    if (importing) return;
    setBusy(true);
    setError('');
    setJob(undefined);
    try {
      const next = await api<Job>('/imports', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-RepoMeridian': '1' },
        body: JSON.stringify({ mode, url, branch }),
      });
      sessionStorage.setItem(jobKey, next.id);
      setJob(next);
      setJobId(next.id);
    } catch (failure) {
      setError(message(failure));
    } finally {
      setBusy(false);
    }
  }

  function select(next: Selection) {
    const origin = document.activeElement;
    if ((origin instanceof HTMLElement || origin instanceof SVGElement) && !origin.closest('#evidence-panel'))
      selectionOrigin.current = origin;
    setSelection(next);
    if (window.matchMedia('(max-width: 925px)').matches)
      requestAnimationFrame(() => document.getElementById('evidence-title')?.focus());
  }

  function changeView(next: View) {
    if (next === 'list') setListLens(lens);
    setView(next);
    setModuleId(null);
  }

  function crossView(id: string, from: Lens) {
    const next = from === 'flow' ? 'topology' : 'flow';
    setQuery('');
    setModuleId(next === 'flow' ? id : null);
    if (view === 'list') setListLens(next);
    else setView(next);
    if (next === 'topology') select({ lens: next, type: 'node', id });
  }

  const form = <form className="import-form" onSubmit={importRepository}>
    <div className="form-heading">
      <div><h2>{snapshot ? 'Nova importação' : 'Importar repositório'}</h2><p>O mapa é criado a partir de um commit fixo.</p></div>
      {snapshot && !importing && <button type="button" className="icon-button" aria-label="Fechar formulário" onClick={() => {
        setExpanded(false); importButton.current?.focus();
      }}><X size={19} /></button>}
    </div>
    <fieldset className="source-switch" disabled={importing}>
      <legend>Origem</legend>
      <div>
        <label><input type="radio" name="source" checked={mode === 'github'} onChange={() => setMode('github')} /><Github size={16} /> GitHub público</label>
        <label><input type="radio" name="source" checked={mode === 'demo'} onChange={() => { setMode('demo'); setBranch('main'); }} /><BookOpen size={16} /> Demonstração local</label>
      </div>
    </fieldset>
    {mode === 'github' && <label className="field" htmlFor="repo-url">URL do repositório
      <span className="field-input"><Github size={17} aria-hidden="true" /><input id="repo-url" ref={urlInput} autoComplete="off"
        inputMode="url" spellCheck={false} maxLength={240} placeholder="https://github.com/organização/repositório"
        disabled={importing} value={url} onChange={event => setUrl(event.target.value)} required /></span>
    </label>}
    <label className="field" htmlFor="branch">Branch
      <span className="field-input"><GitBranch size={17} aria-hidden="true" /><input id="branch" ref={branchInput}
        disabled={importing} value={branch} onChange={event => setBranch(event.target.value)} autoComplete="off" spellCheck={false} maxLength={250} required /></span>
    </label>
    <p className="privacy"><LockKeyhole size={15} aria-hidden="true" />{mode === 'github' ?
      'O GitHub recebe as consultas de leitura. Os arquivos são analisados localmente.' :
      'A demonstração usa arquivos locais, incluindo um caso de divergência entre README e código.'}</p>
    {error && <div className="alert" role="alert"><CircleAlert size={18} aria-hidden="true" />
      <div>{error}{snapshot && <small>Snapshot preservado · {snapshot.repository} · <code>{snapshot.sha.slice(0, 9)}</code></small>}</div></div>}
    <button type="submit" className="primary submit-button" disabled={importing}>
      <ArrowDownToLine size={18} aria-hidden="true" /> {importing ? 'Importando…' : 'Importar e abrir canvas'} <ArrowRight className="submit-arrow" size={17} aria-hidden="true" />
    </button>
  </form>;

  function navigate(next: Section) {
    setSection(next);
    if (next === 'ideias') setIdeaSeed(null);
    if (next === 'revisao') setReviewSeed(null);
    history.replaceState(null, '', location.pathname + location.search + (next === 'arquitetura' ? '' : '#' + next));
    requestAnimationFrame(() => canvasHeading.current?.focus());
  }

  return <div className={'app-shell' + (collapsed ? ' rail-collapsed' : '')}>
    <a className="skip-link" href="#content">Ir para o conteúdo</a>
    <dialog className="brand-dialog" aria-label="Abertura do RepoMeridian" ref={brandDialog}
      onClose={() => setBrandPreview(false)}>
      <button className="icon-button close-brand" type="button" aria-label="Fechar abertura"
        onClick={() => brandDialog.current?.close()}><X size={18} /></button>
      {brandPreview && <BrandIntro onSkip={() => brandDialog.current?.close()} />}
    </dialog>
    <aside className="sidebar" aria-label="Workspace">
      <div className="sidebar-head">
        <button type="button" className="sidebar-logo" aria-label="Ver animação do RepoMeridian" onClick={() => {
          setBrandPreview(true); brandDialog.current?.showModal();
        }}>
          <img className="brand-full" src="/marca/repomeridian-logo.svg" alt="RepoMeridian" />
          <img className="brand-symbol" src="/marca/repomeridian-simbolo.svg" alt="RepoMeridian" />
        </button>
        <button className="icon-button rail-toggle" type="button" aria-controls="workspace-menu" aria-expanded={!collapsed}
          aria-label={collapsed ? 'Expandir barra lateral' : 'Recolher barra lateral'}
          onClick={() => {
            setCollapsed(!collapsed);
            localStorage.setItem('repomeridian:sidebar', collapsed ? 'expanded' : 'collapsed');
          }}>{collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}</button>
      </div>
      <div className="sidebar-body" id="workspace-menu">
        <div className="workspace">
          <div className="eyebrow">Workspace local</div>
          <strong title={snapshot?.repository}>{snapshot?.repository.split('/').at(-1) ?? 'Seus repositórios'}</strong>
          {snapshot?.url && <span className="workspace-owner">{snapshot.repository.split('/')[0]}</span>}
          {snapshot && <small><GitBranch size={13} aria-hidden="true" /><code>{snapshot.branch}</code></small>}
        </div>
        <nav aria-label="Navegação principal">
          {navigation.map(({ id, label, Icon }) => <button key={id} type="button"
            title={label} aria-label={label} aria-current={section === id ? 'page' : undefined}
            className={'nav-entry' + (section === id ? ' nav-active' : '')} onClick={() => navigate(id)}>
            <Icon size={18} aria-hidden="true" /><span className="rail-label">{label}</span>
          </button>)}
        </nav>
        {snapshot && <button className="new-import" type="button" ref={importButton} title="Nova importação" aria-label="Nova importação"
          aria-expanded={section === 'arquitetura' && expanded} onClick={() => {
          const open = section !== 'arquitetura' || !expanded;
          navigate('arquitetura'); setExpanded(open); if (open) focusForm();
        }}><Plus size={17} aria-hidden="true" /><span className="rail-label">Nova importação</span></button>}
      </div>
      <div className="sidebar-foot"><LockKeyhole size={16} aria-hidden="true" />
        <span className="rail-label">{viewer.username}<small>Workspace pessoal</small></span>
        <button type="button" className="icon-button session-exit" aria-label="Sair da conta" title="Sair da conta"
          onClick={() => { setSessionError(''); void signOut().catch(failure => setSessionError(message(failure))); }}><LogOut size={16} /></button>
      </div>
    </aside>
    <main id="content" className="main" tabIndex={-1}>
      <div className="breadcrumbs"><span>Workspace</span><ChevronRight size={14} aria-hidden="true" />
        {snapshot && <><span className="breadcrumb-repo" title={snapshot.repository}>{snapshot.repository}</span><ChevronRight size={14} aria-hidden="true" /></>}
        <strong>{activeSection.label}</strong>
        {snapshot?.mode === 'demo' && <span className="demo-label">Demonstração local</span>}
      </div>
      <header className="page-header">
        <div>
          <h1 ref={canvasHeading} tabIndex={-1}>{activeSection.title || (snapshot ? 'Arquitetura do repositório' : 'Entenda seu repositório')}</h1>
          <p>{activeSection.description || (snapshot ? 'Explore as relações e confira o código e a documentação no commit importado.' :
            'Importe um repositório para navegar pela sua arquitetura e conferir as relações na fonte.')}</p>
        </div>
        {snapshot && <div className="snapshot-meta" aria-label={'Snapshot ' + snapshot.sha} title={snapshot.sha}>
          <span className="eyebrow">Snapshot ativo</span>
          <span><GitCommitHorizontal size={17} aria-hidden="true" />{snapshot.url ?
            <a href={commitLink(snapshot)} target="_blank" rel="noreferrer"><code>{snapshot.sha.slice(0, 9)}</code><span className="sr-only">, abrir commit no GitHub</span></a> :
            <code>{snapshot.sha.slice(0, 9)}</code>}<span className="meta-divider" aria-hidden="true" /><code>{snapshot.branch}</code></span>
        </div>}
      </header>
      {loading && <p role="status">Carregando workspace…</p>}
      {loadingError && <div className="alert" role="alert"><CircleAlert size={18} />{loadingError}</div>}
      {sessionError && <div className="alert" role="alert"><CircleAlert size={18} />{sessionError}</div>}
      {importing && <ImportProgress job={job} />}
      <Suspense fallback={<p role="status">Carregando área de trabalho…</p>}>
      {!loading && section === 'ideias' && <IdeasPanel key={snapshot?.id} snapshot={snapshot} seed={ideaSeed} onPromote={seed => {
        navigate('revisao'); setReviewSeed(seed);
      }} />}
      {!loading && section === 'revisao' && <ReviewPanel key={snapshot?.id} snapshot={snapshot} seed={reviewSeed} />}
      {!loading && section === 'configuracoes' && <AiSettings key={snapshot?.id} snapshot={snapshot} />}
      </Suspense>
      {section === 'arquitetura' && <>
      {!loading && (!snapshot ? <div className="onboarding">{form}<BrandIntro onSkip={focusForm} /></div> :
        (expanded || importing) && <div className="import-overlay">{form}</div>)}
      {!loading && !snapshot && <section className="start-notes" aria-label="Escopo da leitura">
        <div><CodeXml size={20} aria-hidden="true" /><span><strong>TypeScript, TSX e C#</strong><small>Rotas, tipos, chamadas e referências no código.</small></span></div>
        <div><BookOpen size={20} aria-hidden="true" /><span><strong>Markdown</strong><small>Documentação e divergências identificadas na revisão.</small></span></div>
        <div><GitCommitHorizontal size={20} aria-hidden="true" /><span><strong>Evidências no commit</strong><small>Arquivo e linhas em um snapshot fixo, sem chave de IA.</small></span></div>
      </section>}
      {snapshot && filtered && <>
        <div className="toolbar">
          <div className="view-picker" role="group" aria-label="Vista do snapshot">
            {views.map(({ id, label, Icon }) => <button type="button" key={id} aria-pressed={id === view} onClick={() => changeView(id)}>
              <Icon size={17} aria-hidden="true" />{label}</button>)}
          </div>
          <label className="search"><Search size={17} aria-hidden="true" /><input type="search" aria-label="Filtrar mapa" placeholder="Filtrar mapa"
            value={query} onChange={event => setQuery(event.target.value)} /></label>
        </div>
        {!!snapshot.divergences.length && <section className="divergences" aria-label="Divergências">
          <div><CircleAlert size={18} aria-hidden="true" /><strong>Divergências entre código e README</strong></div>
          {snapshot.divergences.map(item => <button type="button" key={item.id}
            aria-pressed={selection?.type === 'divergence' && selection.id === item.id}
            onClick={() => select({ lens, type: 'divergence', id: item.id })}>{item.title}<ArrowRight size={15} aria-hidden="true" /></button>)}
        </section>}
        <div className="canvas-grid">
          <div className="canvas-column">
            {view === 'list' && <div className="list-switch" role="group" aria-label="Conteúdo da lista">
              <button type="button" aria-pressed={listLens === 'flow'} onClick={() => { setListLens('flow'); setModuleId(null); }}>Fluxo</button>
              <button type="button" aria-pressed={listLens === 'topology'} onClick={() => { setListLens('topology'); setModuleId(null); }}>Topologia</button>
            </div>}
            {moduleId && lens === 'flow' && <div className="module-filter">
              Fluxo de {snapshot.topology.nodes.find(node => node.id === moduleId)?.label}
              <button type="button" className="icon-button" aria-label="Remover filtro do módulo" onClick={() => setModuleId(null)}><X size={15} /></button>
            </div>}
            {view === 'list' ?
              <MapList lens={lens} view={filtered} selection={selection} paths={paths} onSelect={select} /> :
              <Diagram lens={lens} view={filtered} selection={selection} paths={paths} onSelect={select} onList={() => changeView('list')} />}
            <div className="legend" aria-label="Legenda das evidências">
              <Status state="observed" /><Status state="documented" /><Status state="test" /><Status state="inferred" /><Status state="unverified" />
            </div>
          </div>
          <Inspector snapshot={snapshot} selection={selection} onClose={() => {
            setSelection(null);
            if (selectionOrigin.current?.isConnected && selectionOrigin.current !== document.body) selectionOrigin.current.focus();
            else canvasHeading.current?.focus();
          }} onSwitch={crossView} onEdit={evidenceId => { navigate('revisao'); setReviewSeed({ evidenceId }); }}
            onIdea={draft => { navigate('ideias'); setIdeaSeed(draft); }} onSettings={() => navigate('configuracoes')} />
        </div>
        <Coverage snapshot={snapshot} />
      </>}
      </>}
    </main>
  </div>;
}
