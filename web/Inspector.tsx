import { lazy, Suspense, useEffect, useState } from 'react';
import { ArrowRight, Braces, ExternalLink, FileSearch, FileText, GitFork, Lightbulb, Pencil, X } from 'lucide-react';
import { api, kindLabel, linesLabel, message, stateLabel, type Selection, type Snapshot, type Source, type State } from './model';
import type { IdeaDraft } from './Workspace';

const AssistPanel = lazy(() => import('./Workspace').then(module => ({ default: module.AssistPanel })));

export function Status({ state }: { state: State }) {
  return <span className={'status ' + state}><span aria-hidden="true" />{stateLabel[state]}</span>;
}

const evidenceAt = (snapshot: Snapshot, id: string) => Object.hasOwn(snapshot.evidence, id) ? snapshot.evidence[id] : undefined;

function SourceExcerpt({ snapshot, id }: { snapshot: Snapshot; id: string }) {
  const [source, setSource] = useState<Source>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    api<Source>('/snapshots/' + snapshot.id + '/evidence/' + encodeURIComponent(id), { signal: controller.signal })
      .then(setSource).catch((failure) => { if (!controller.signal.aborted) setError(message(failure)); });
    return () => controller.abort();
  }, [id, snapshot.id]);

  if (error) return <p role="alert" className="source-error">{error}</p>;
  if (!source) return <p role="status" className="source-loading">Carregando trecho…</p>;
  return <div className="code-block" tabIndex={0} aria-label={'Trecho de ' + source.path + ', ' + linesLabel(source)}>
    <pre>{source.lines.map((line, index) => <span className="code-line" key={index}>
      <span aria-hidden="true">{source.startLine + index}</span><code>{line || ' '}</code>
    </span>)}</pre>
  </div>;
}

function SourceCard({ snapshot, id, expanded }: { snapshot: Snapshot; id: string; expanded: boolean }) {
  const source = evidenceAt(snapshot, id);
  const [open, setOpen] = useState(expanded);
  if (!source) return <SourceExcerpt snapshot={snapshot} id={id} />;
  const link = '/workspace.html?snapshot=' + snapshot.id + '&evidence=' + encodeURIComponent(id);
  return <div className="source-card">
    <div className="source-title"><FileText size={15} aria-hidden="true" /><span><strong>{source.path}</strong><small>{linesLabel(source)}</small></span></div>
    <Status state={source.state} />
    {open && <SourceExcerpt snapshot={snapshot} id={id} />}
    <div className="source-actions">
      <button type="button" className="text-button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Ocultar trecho' : 'Ver trecho'}
      </button>
      <a href={source.permalink ?? link} target="_blank" rel="noreferrer">
        {source.permalink ? 'Abrir no GitHub' : 'Abrir trecho fixo'} <ExternalLink size={13} aria-hidden="true" />
      </a>
    </div>
  </div>;
}

type Props = {
  snapshot: Snapshot; selection: Selection | null; onClose: () => void;
  onSwitch: (moduleId: string, from: Selection['lens']) => void;
  onEdit: (evidenceId: string) => void; onIdea: (draft: IdeaDraft) => void; onSettings: () => void;
};

export function Inspector({ snapshot, selection, onClose, onSwitch, onEdit, onIdea, onSettings }: Props) {
  const view = selection ? snapshot[selection.lens] : null;
  const node = selection?.type === 'node' ? view?.nodes.find(item => item.id === selection.id) : undefined;
  const edge = selection?.type === 'edge' ? view?.edges.find(item => item.id === selection.id) : undefined;
  const divergence = selection?.type === 'divergence' ? snapshot.divergences.find(item => item.id === selection.id) : undefined;
  const direct = selection?.type === 'evidence' ? evidenceAt(snapshot, selection.id) : undefined;
  const item = node ?? edge ?? divergence;
  const state = node?.state ?? edge?.state ?? (divergence ? 'inferred' : direct?.state);
  const ids = item?.evidenceIds ?? (selection?.type === 'evidence' ? [selection.id] : []);
  const available = ids.filter(id => Object.hasOwn(snapshot.evidence, id));
  const canSwitch = node && (selection?.lens === 'flow' || snapshot.flow.nodes.some(item => item.moduleId === node.moduleId));
  const title = node?.label ?? edge?.label ?? divergence?.title ?? direct?.path ??
    (selection?.type === 'evidence' ? 'Evidência solicitada' : 'Evidências');

  return <aside className="inspector" id="evidence-panel" aria-labelledby="evidence-title">
    <div className="inspector-head">
      <div className="eyebrow"><FileSearch size={15} aria-hidden="true" /> Evidências no snapshot</div>
      {selection && <button type="button" className="icon-button" aria-label="Fechar evidências" onClick={onClose}><X size={18} /></button>}
    </div>
    <div className="inspector-body">
      <h2 id="evidence-title" tabIndex={-1}>{title}</h2>
      {!selection ? <div className="inspector-empty">
        <span className="empty-icon"><Braces size={24} aria-hidden="true" /></span>
        <p>Selecione um nó ou uma conexão para conferir o arquivo, as linhas e a origem da relação.</p>
      </div> : <>
        {state && <Status state={state} />}
        {node && <p className="item-kind">{kindLabel[node.kind] ?? node.kind}</p>}
        {edge && <dl className="direction">
          <div><dt>Origem</dt><dd>{view?.nodes.find(item => item.id === edge.source)?.label}</dd></div>
          <ArrowRight size={17} aria-hidden="true" />
          <div><dt>Destino</dt><dd>{view?.nodes.find(item => item.id === edge.target)?.label}</dd></div>
        </dl>}
        {item && <p className="description">{item.description}</p>}
        {canSwitch && selection && <button type="button" className="small cross-view"
          onClick={() => onSwitch(node.moduleId, selection.lens)}><GitFork size={14} aria-hidden="true" />
          {selection.lens === 'flow' ? 'Ver módulo na topologia' : 'Ver fluxo deste módulo'}</button>}
        <div className="evidence-revision">
          <span>Commit da evidência</span><code>{snapshot.sha}</code>
        </div>
        <div className="sources">
          {ids.map((id, index) => <SourceCard key={snapshot.id + ':' + selection.id + ':' + id} snapshot={snapshot} id={id}
            expanded={index === 0 || !!divergence} />)}
        </div>
        {!!available.length && <>
          <div className="selection-actions work-actions">
            <button type="button" className="small" onClick={() => onEdit(available[0])}><Pencil size={14} /> Editar cópia</button>
            <button type="button" className="small" onClick={() => onIdea({
              title: title.slice(0, 120), hypothesis: '', keep: '', test: '', evidenceIds: available.slice(0, 8),
            })}><Lightbulb size={14} /> Registrar ideia</button>
          </div>
          <Suspense fallback={<p role="status">Carregando ações…</p>}>
            <AssistPanel key={snapshot.id + ':' + selection.id} snapshot={snapshot} ids={available} onIdea={onIdea} onSettings={onSettings} />
          </Suspense>
        </>}
      </>}
    </div>
    <div className="inspector-foot"><span className="neutral-dot" aria-hidden="true" />Runtime indisponível</div>
  </aside>;
}
