export type State = 'observed' | 'documented' | 'inferred' | 'unverified' | 'test';
export type Mode = 'github' | 'demo';
export type Lens = 'flow' | 'topology';
export type View = Lens | 'list';

export type MapNode = {
  id: string; label: string; kind: string; state: State; description: string; evidenceIds: string[]; moduleId: string;
};
export type MapEdge = {
  id: string; label: string; source: string; target: string; state: State; description: string; evidenceIds: string[];
};
export type MapView = { nodes: MapNode[]; edges: MapEdge[] };
export type Divergence = { id: string; title: string; description: string; evidenceIds: string[] };
export type Evidence = { path: string; startLine: number; endLine: number; state: State; permalink: string | null };
export type Source = Evidence & { id: string; sha: string; blobSha: string; lines: string[] };
export type Snapshot = {
  id: string; sha: string; mode: Mode; repository: string; branch: string; url: string | null; importedAt: string;
  flow: MapView; topology: MapView; divergences: Divergence[]; evidence: Record<string, Evidence>;
  inventory: { entries: number; truncated: boolean; excluded: { reason: string; count: number; paths: string[] }[] };
  coverage: { typeScript: number; cSharp: number; markdown: number; text: number; partial: string[]; limits: string[] };
};
export type Job = {
  id: string; status: 'queued' | 'running' | 'completed' | 'failed'; stage: string; sha: string | null;
  done: number | null; total: number | null; snapshotId: string | null; error: string | null; mode: Mode; branch: string;
};
export type Selection = { lens: Lens; type: 'node' | 'edge' | 'divergence' | 'evidence'; id: string };

export const stateLabel: Record<State, string> = {
  observed: 'Observado no código',
  documented: 'Documentado',
  inferred: 'Inferido',
  unverified: 'Não verificado',
  test: 'Previsto em teste',
};
export const kindLabel: Record<string, string> = {
  route: 'Rota Express', module: 'Módulo TypeScript', function: 'Função', decision: 'Condição', document: 'Markdown',
  'route-csharp': 'Rota ASP.NET Core', 'csharp-file': 'Arquivo C#', method: 'Método C#', class: 'Classe',
  interface: 'Interface', record: 'Record', enum: 'Enum', struct: 'Struct',
  dependency: 'Referência externa', unresolved: 'Referência não resolvida', test: 'Arquivo de teste', text: 'Leitura textual',
};

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch('/api' + path, init);
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/auth/'))
      window.dispatchEvent(new Event('repomeridian-session-expired'));
    const details = await response.json().catch(() => null);
    throw new Error(details?.error ?? 'O serviço local está indisponível. Tente novamente.');
  }
  return response.json();
}

export const message = (error: unknown) => error instanceof Error ? error.message : 'Ocorreu uma falha. Tente novamente.';
export const linesLabel = (source: Evidence) =>
  source.startLine === source.endLine ? 'L' + source.startLine : 'L' + source.startLine + '–L' + source.endLine;
