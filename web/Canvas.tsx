import { useMemo, useState } from 'react';
import dagre from '@dagrejs/dagre';
import {
  Background, BackgroundVariant, Controls, Handle, MarkerType, Position, ReactFlow,
  type Edge, type Node, type NodeProps,
} from '@xyflow/react';
import { ArrowRight, Box, Braces, Cable, FileCode2, FileText, FlaskConical, Focus, GitFork, Network, Unplug } from 'lucide-react';
import { kindLabel, stateLabel, type Lens, type MapNode, type MapView, type Selection } from './model';
import '@xyflow/react/dist/style.css';

const icons = { route: Network, module: FileCode2, function: Braces, decision: GitFork, document: FileText, dependency: Cable,
  unresolved: Unplug, test: FlaskConical, text: FileText, 'route-csharp': Network, 'csharp-file': FileCode2,
  method: Braces, class: Box, interface: GitFork, record: Box, enum: Box, struct: Box };
type CardData = { item: MapNode; path?: string };
type DiagramNode = Node<CardData, 'sourceCard'>;

function SourceIcon({ kind, size = 16 }: { kind: string; size?: number }) {
  const Icon = icons[kind as keyof typeof icons] ?? FileText;
  return <Icon size={size} aria-hidden="true" />;
}

function SourceCard({ data, selected }: NodeProps<DiagramNode>) {
  const { item, path } = data;
  return <div className={'graph-node ' + (selected ? 'selected' : '')}>
    <Handle type="target" position={Position.Left} isConnectable={false} />
    <span className={'node-icon ' + item.state}><SourceIcon kind={item.kind} /></span>
    <div className="node-copy">
      <strong title={item.label}>{item.label}</strong>
      <span title={path}>{kindLabel[item.kind] ?? item.kind}</span>
    </div>
    <Handle type="source" position={Position.Right} isConnectable={false} />
  </div>;
}
const nodeTypes = { sourceCard: SourceCard };
const maxGraphNodes = 16;
const nodeWidth = 178;
const nodeHeight = 66;
const isRoute = (node: MapNode) => node.kind === 'route' || node.kind === 'route-csharp';
const edgeLabels: Record<string, string> = { 'Registra handler': 'Handler', 'Declara interface': 'Interface' };

export function filterGraph(view: MapView, query: string, paths: Record<string, string>, moduleId: string | null): MapView {
  const text = query.trim().toLocaleLowerCase();
  if (!text && !moduleId) return view;
  const moduleNodes = moduleId && new Set(view.nodes.filter(node => node.moduleId === moduleId).map(node => node.id));
  const nearby = moduleNodes ? new Set(view.edges.filter(edge => moduleNodes.has(edge.source) || moduleNodes.has(edge.target))
    .flatMap(edge => [edge.source, edge.target])) : null;
  const nodes = view.nodes.filter(node => !moduleNodes || moduleNodes.has(node.id) || nearby?.has(node.id));
  const inModule = new Set(nodes.map(node => node.id));
  const matches = new Set(nodes.filter(node => !text ||
    [node.label, kindLabel[node.kind], paths[node.id], stateLabel[node.state]].some(part => part?.toLocaleLowerCase().includes(text))
  ).map(node => node.id));
  const edges = view.edges.filter(edge => inModule.has(edge.source) && inModule.has(edge.target) &&
    (matches.has(edge.source) || matches.has(edge.target) || edge.label.toLocaleLowerCase().includes(text)));
  const visible = new Set([...matches, ...edges.flatMap(edge => [edge.source, edge.target])]);
  return { nodes: nodes.filter(node => visible.has(node.id)), edges };
}

function diagramSubset(view: MapView, selected: Selection | null): MapView {
  if (view.nodes.length <= maxGraphNodes) return view;
  const selectedEdge = selected?.type === 'edge' && view.edges.find(edge => edge.id === selected.id);
  const chosen = new Set<string>(selectedEdge ? [selectedEdge.source, selectedEdge.target] :
    selected?.type === 'node' && view.nodes.some(node => node.id === selected.id) ? [selected.id] : []);
  const scores = new Map<string, number>();
  const connections = new Map<string, Set<string>>();
  for (const edge of view.edges) {
    scores.set(edge.source, (scores.get(edge.source) ?? 0) + 2);
    scores.set(edge.target, (scores.get(edge.target) ?? 0) + 1);
    if (!connections.has(edge.source)) connections.set(edge.source, new Set());
    connections.get(edge.source)!.add(edge.target);
  }
  const ranked = [...view.nodes].sort((a, b) =>
    Number(isRoute(b)) - Number(isRoute(a)) || (scores.get(b.id) ?? 0) - (scores.get(a.id) ?? 0));
  const routeRoots = ranked.filter(node => isRoute(node) && connections.has(node.id));
  if (routeRoots.length) {
    const seeds = routeRoots.slice(0, 4).map(node => node.id);
    for (const id of seeds) chosen.add(id);
    for (const id of [...chosen]) {
      for (const target of connections.get(id) ?? []) {
        if (chosen.size === maxGraphNodes) break;
        chosen.add(target);
      }
    }
  }
  for (const node of ranked) {
    if (chosen.size >= maxGraphNodes) break;
    chosen.add(node.id);
  }
  return { nodes: view.nodes.filter(node => chosen.has(node.id)), edges: view.edges.filter(edge => chosen.has(edge.source) && chosen.has(edge.target)) };
}

function focusGraph(view: MapView, selection: Selection | null, lens: Lens): MapView | null {
  const edge = selection?.type === 'edge' && view.edges.find(item => item.id === selection.id);
  const node = selection?.type === 'node' && view.nodes.find(item => item.id === selection.id);
  if (!edge && !node) return null;
  const ids = new Set(edge ? [edge.source, edge.target] : node ? [node.id] : []);
  for (const item of view.edges) {
    if (ids.size >= 5) break;
    if (edge && lens === 'flow' && item.source === edge.target) ids.add(item.target);
    if (node && item.source === node.id) ids.add(item.target);
    if (node && item.target === node.id) ids.add(item.source);
  }
  return { nodes: view.nodes.filter(item => ids.has(item.id)), edges: view.edges.filter(item => ids.has(item.source) && ids.has(item.target)) };
}

function layout(view: MapView): Map<string, { x: number; y: number }> {
  const graph = new dagre.graphlib.Graph({ multigraph: true })
    .setGraph({ rankdir: 'LR', ranksep: 58, nodesep: 35, marginx: 16, marginy: 28 })
    .setDefaultEdgeLabel(() => ({}));
  for (const node of view.nodes) graph.setNode(node.id, { width: nodeWidth, height: nodeHeight });
  for (const edge of view.edges) graph.setEdge(edge.source, edge.target, {}, edge.id);
  if (view.nodes.length) dagre.layout(graph);
  return new Map(view.nodes.map(node => {
    const point = graph.node(node.id);
    return [node.id, { x: point.x - nodeWidth / 2, y: point.y - nodeHeight / 2 }];
  }));
}

type CanvasProps = {
  lens: Lens; view: MapView; selection: Selection | null; paths: Record<string, string>;
  onSelect: (selection: Selection) => void; onList: () => void;
};

export function Diagram({ lens, view, selection, paths, onSelect, onList }: CanvasProps) {
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const active = selection?.lens === lens ? selection : null;
  const selectedKey = active ? active.lens + ':' + active.id : null;
  const focused = selectedKey !== null && selectedKey === focusKey;
  const focusView = useMemo(() => focusGraph(view, active, lens), [view, active, lens]);
  const subset = useMemo(() => (focused && focusView) || diagramSubset(view, active), [view, active, focused, focusView]);
  const nodeKey = subset.nodes.map(node => node.id).join(',');
  const positions = useMemo(() => layout(subset), [subset]);
  const nodes: DiagramNode[] = subset.nodes.map(item => ({
    id: item.id, type: 'sourceCard', position: positions.get(item.id)!,
    data: { item, path: paths[item.id] }, selected: active?.type === 'node' && active.id === item.id,
    ariaLabel: item.label + ', ' + (kindLabel[item.kind] ?? item.kind) + ', ' + stateLabel[item.state],
  }));
  const labels = new Map(subset.nodes.map(node => [node.id, node.label]));
  const edges: Edge[] = subset.edges.map(item => {
    const selected = active?.type === 'edge' && active.id === item.id;
    const colour = selected || item.state === 'observed' ? '#701c3b' : '#856771';
    return {
      id: item.id, source: item.source, target: item.target, type: 'smoothstep', selected,
      label: subset.edges.length <= 8 || selected ? edgeLabels[item.label] ?? item.label : undefined,
      labelBgPadding: [4, 3], labelBgStyle: { fill: '#fbf7f9', fillOpacity: 0.94 },
      labelStyle: { fill: '#701c3b', fontSize: 11, fontWeight: 650 },
      style: { stroke: colour, strokeWidth: selected ? 3.5 : 1.6, strokeDasharray: item.state === 'unverified' ? '5 4' : undefined },
      ariaLabel: (labels.get(item.source) ?? '') + ' → ' + (labels.get(item.target) ?? '') + ', ' + item.label,
      markerEnd: { type: MarkerType.ArrowClosed, color: colour, width: 15, height: 15 },
      interactionWidth: 22,
    };
  });

  return <section className="diagram-panel" aria-label={lens === 'flow' ? 'Diagrama de fluxo' : 'Diagrama de topologia'}>
    <div className="diagram-title">
      <span className="eyebrow"><GitFork size={14} aria-hidden="true" />{lens === 'flow' ? 'Rotas, condições e chamadas' : 'Módulos e dependências'}</span>
      <div className="diagram-tools">
        <span>{subset.nodes.length} de {view.nodes.length} nós no mapa</span>
        {focusView && <button type="button" className="small" aria-pressed={focused}
          onClick={() => setFocusKey(focused ? null : selectedKey)}><Focus size={14} aria-hidden="true" />
          {focused ? 'Voltar ao recorte' : 'Focar seleção'}</button>}
      </div>
    </div>
    {nodes.length === 0 ? <div className="graph-empty"><Network aria-hidden="true" /><p>Nenhum nó para exibir neste recorte.</p></div> :
      <ReactFlow key={lens + ':' + nodeKey} nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView
        fitViewOptions={{ padding: .13, maxZoom: 1.05 }} minZoom={0.12} maxZoom={2}
        nodesConnectable={false} nodesDraggable={false} deleteKeyCode={null} multiSelectionKeyCode={null}
        panOnDrag zoomOnScroll={false} zoomOnDoubleClick={false}
        onNodeClick={(_, node) => onSelect({ lens, type: 'node', id: node.id })}
        onEdgeClick={(_, edge) => onSelect({ lens, type: 'edge', id: edge.id })}
        onNodesChange={(changes) => {
          const next = changes.find(change => change.type === 'select' && change.selected);
          if (next?.type === 'select') onSelect({ lens, type: 'node', id: next.id });
        }}
        onEdgesChange={(changes) => {
          const next = changes.find(change => change.type === 'select' && change.selected);
          if (next?.type === 'select') onSelect({ lens, type: 'edge', id: next.id });
        }}
        ariaLabelConfig={{
          'node.a11yDescription.default': 'Pressione Enter para selecionar o nó e abrir suas evidências.',
          'edge.a11yDescription.default': 'Pressione Enter para selecionar a conexão e abrir suas evidências.',
          'controls.ariaLabel': 'Controles do diagrama', 'controls.zoomIn.ariaLabel': 'Aproximar',
          'controls.zoomOut.ariaLabel': 'Afastar', 'controls.fitView.ariaLabel': 'Enquadrar diagrama',
        }}>
        <Background variant={BackgroundVariant.Dots} gap={18} size={1.2} color="#e4d4dc" />
        <Controls showInteractive={false} position="bottom-left" />
      </ReactFlow>}
    {subset.nodes.length < view.nodes.length && <button type="button" className="diagram-list small" onClick={onList}>Ver recorte em lista <ArrowRight size={14} /></button>}
  </section>;
}

export function MapList({ view, lens, selection, paths, onSelect }: Omit<CanvasProps, 'onList'>) {
  const labels = new Map(view.nodes.map(node => [node.id, node.label]));
  const rank = (node: MapNode) => isRoute(node) ? 0 : node.label.startsWith('Handler de ') ? 1 : 2;
  const ordered = lens === 'flow' ? [...view.nodes].sort((left, right) => rank(left) - rank(right)) : view.nodes;
  return <section className="map-list" aria-label="Elementos em lista">
    <h2>Nós <span>{view.nodes.length}</span></h2>
    {ordered.length ? <ul>{ordered.map(node => <li key={node.id}>
      <button type="button" aria-pressed={selection?.lens === lens && selection.type === 'node' && selection.id === node.id}
        onClick={() => onSelect({ lens, id: node.id, type: 'node' })}>
        <span className={'node-icon ' + node.state}><SourceIcon kind={node.kind} /></span>
        <span><strong>{node.label}</strong><small>{paths[node.id] ?? kindLabel[node.kind]} · {stateLabel[node.state]}</small></span>
        <ArrowRight size={15} aria-hidden="true" />
      </button>
    </li>)}</ul> : <p>Nenhum nó para exibir neste recorte.</p>}
    <h2>Conexões <span>{view.edges.length}</span></h2>
    {view.edges.length ? <ul>{view.edges.map(edge => <li key={edge.id}>
      <button type="button" aria-pressed={selection?.lens === lens && selection.type === 'edge' && selection.id === edge.id}
        onClick={() => onSelect({ lens, id: edge.id, type: 'edge' })}>
        <span className="node-icon"><GitFork size={16} aria-hidden="true" /></span>
        <span><strong>{labels.get(edge.source)} → {labels.get(edge.target)}</strong><small>{edge.label} · {stateLabel[edge.state]}</small></span>
        <ArrowRight size={15} aria-hidden="true" />
      </button>
    </li>)}</ul> : <p>Nenhuma conexão para exibir neste recorte.</p>}
  </section>;
}
