import ts from 'typescript';
import { createHash } from 'node:crypto';
import { posix } from 'node:path';

const httpMethods = new Set(['get', 'post', 'put', 'patch', 'delete', 'options', 'head']);
const maxLinks = 1600;
const maxSymbols = 450;
const key = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
const isTest = (path) => /(?:^|\/)(?:tests?|__tests__)\//i.test(path) || /[.-](?:test|spec)\.tsx?$/i.test(path);
const resolve = (files, filename, specifier) => {
  if (!/^\.{1,2}\//.test(specifier)) return undefined;
  const base = posix.normalize(posix.join(posix.dirname(filename), specifier));
  if (!base.startsWith('/repo/')) return undefined;
  const stem = base.replace(/\.(?:m?js|jsx)$/, '');
  return [base, stem + '.ts', stem + '.tsx', stem + '.d.ts',
    posix.join(base, 'index.ts'), posix.join(base, 'index.tsx'), posix.join(base, 'index.d.ts')]
    .find((candidate) => files.has(candidate));
};

export function analyze(files) {
  const fileMap = new Map(files.map((file) => ['/repo/' + file.path, file]));
  const parsed = new Map();
  const lineStarts = new Map();
  for (const [filename, file] of fileMap) {
    if (file.language === 'typescript') {
      parsed.set(filename, ts.createSourceFile(filename, file.text, ts.ScriptTarget.Latest, true));
      // Git line anchors count physical LF-delimited lines, including when TypeScript recognizes additional separators.
      const starts = [0];
      for (let index = file.text.indexOf('\n'); index !== -1; index = file.text.indexOf('\n', index + 1))
        starts.push(index + 1);
      lineStarts.set(filename, starts);
    }
  }
  // The compiler only sees the supplied strings. It never reads tsconfig, disk, packages or plugins.
  const options = { target: ts.ScriptTarget.ESNext, noLib: true, types: [], noEmit: true, module: ts.ModuleKind.ESNext };
  const host = {
    getSourceFile: (name) => parsed.get(name),
    getDefaultLibFileName: () => '',
    writeFile: () => {},
    getCurrentDirectory: () => '/repo',
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (name) => parsed.has(name),
    readFile: (name) => parsed.get(name)?.text,
    resolveModuleNames: (names, from) => names.map((name) => {
      const resolvedFileName = resolve(parsed, from, name);
      if (!resolvedFileName) return undefined;
      const extension = resolvedFileName.endsWith('.d.ts') ? ts.Extension.Dts :
        resolvedFileName.endsWith('.tsx') ? ts.Extension.Tsx : ts.Extension.Ts;
      return { resolvedFileName, extension, isExternalLibraryImport: false };
    }),
  };

  const program = ts.createProgram([...parsed.keys()], options, host);
  const checker = program.getTypeChecker();
  const evidence = new Map();
  const topology = { nodes: new Map(), edges: new Map() };
  const flow = { nodes: new Map(), edges: new Map() };
  const modules = new Map();
  const symbols = new Map();
  let decisions = 0;
  const routes = [];
  const divergences = [];
  const partial = [];
  const limits = [];

  function cite(path, startLine, endLine, state) {
    const id = key('evidence', path, startLine, endLine, state);
    evidence.set(id, { id, path, startLine, endLine, state });
    return id;
  }
  function citeSyntax(node, state) {
    const source = node.getSourceFile();
    const starts = lineStarts.get(source.fileName);
    const start = node.getStart(source);
    const first = physicalLine(starts, start);
    const last = physicalLine(starts, Math.max(start, node.end - 1));
    return cite(fileMap.get(source.fileName).path, first, Math.min(first + 7, last), state);
  }
  function citeWithToken(statement, syntax, state) {
    const declaration = citeSyntax(statement, state);
    const tokenLine = citeSyntax(syntax, state);
    const span = evidence.get(declaration);
    const token = evidence.get(tokenLine);
    return token.startLine >= span.startLine && token.endLine <= span.endLine
      ? [declaration] : [tokenLine, declaration];
  }
  function mapNode(view, id, label, kind, state, description, evidenceIds, moduleId = id) {
    const item = { id, label, kind, state, description, evidenceIds, moduleId };
    view.nodes.set(id, item);
    return item;
  }
  function connect(view, source, target, label, state, description, ids) {
    const id = key('edge', source, target, label, state);
    const previous = view.edges.get(id);
    if (previous) previous.evidenceIds = [...new Set([...previous.evidenceIds, ...ids])].slice(0, 8);
    else if (view.edges.size < maxLinks) view.edges.set(id, { id, source, target, label, state, description, evidenceIds: [...new Set(ids)] });
    else if (!limits.includes('Limite de conexões por vista atingido.')) limits.push('Limite de conexões por vista atingido.');
  }

  for (const [filename, file] of fileMap) {
    const lines = file.text.split('\n');
    if (file.text.endsWith('\n')) lines.pop();
    const first = Math.max(0, lines.findIndex((line) => line.trim())) + 1;
    const source = parsed.get(filename);
    const test = !!source && isTest(file.path);
    const document = file.language === 'markdown';
    const state = document ? 'documented' : test ? 'test' : source ? 'observed' : 'unverified';
    const kind = document ? 'document' : test ? 'test' : source ? 'module' : 'text';
    const label = document ? lines.find((line) => /^#\s+\S/.test(line))?.replace(/^#\s+/, '').trim() || posix.basename(file.path) :
      posix.basename(file.path);
    const description = document ? 'Documento Markdown do commit.' : test ?
      'Arquivo identificado pelo padrão de nomes de teste. Execução indisponível.' : source ?
        'Módulo TypeScript do commit. As conexões indicam referências estáticas.' : 'Arquivo lido como texto, com interpretação estrutural indisponível.';
    const id = key('module', filename);
    modules.set(filename, mapNode(topology, id, label.slice(0, 120), kind, state, description,
      [cite(file.path, first, Math.min(lines.length, first + (source ? 4 : 11)), state)]));
    if (source?.parseDiagnostics.length) partial.push(file.path);
  }

  function reference(source, statement, specifier, kind) {
    const from = modules.get(source.fileName);
    const resolved = resolve(parsed, source.fileName, specifier);
    let target = resolved && modules.get(resolved);
    const missing = !target && /^\.{1,2}\//.test(specifier);
    const state = missing ? 'unverified' : from.state === 'test' ? 'test' : 'observed';
    const proofState = state === 'unverified' ? 'observed' : state;
    const proofs = citeWithToken(statement, statement.moduleSpecifier, proofState);
    if (!target) {
      const id = key('specifier', missing ? source.fileName : 'external', specifier);
      target = topology.nodes.get(id);
      if (!target) {
        if (topology.nodes.size >= fileMap.size + maxSymbols) {
          if (!limits.includes('Limite de referências sem módulo local atingido.')) limits.push('Limite de referências sem módulo local atingido.');
          return;
        }
        target = mapNode(topology, id, specifier.slice(0, 120), missing ? 'unresolved' : 'dependency',
          missing ? 'unverified' : 'observed', missing ?
            'Especificador relativo escrito no arquivo. O destino ficou sem resolução no recorte analisado.' :
            'Especificador não relativo escrito no código. Origem, instalação e execução ficam sem verificação.', proofs);
      } else target.evidenceIds = [...new Set([...target.evidenceIds, ...proofs])].slice(0, 8);
    }
    connect(topology, from.id, target.id, kind, state, missing ?
      'A referência existe no código e o destino ficou sem resolução.' :
      'O arquivo de origem contém este especificador de módulo.', proofs);
  }

  function addFunction(source, declaration, name) {
    const module = modules.get(source.fileName);
    if (symbols.has(declaration)) return symbols.get(declaration);
    if (symbols.size >= maxSymbols) {
      if (!limits.includes('Limite de funções no fluxo atingido.')) limits.push('Limite de funções no fluxo atingido.');
      return undefined;
    }
    const id = key('function', source.fileName, declaration.getStart(source));
    const item = mapNode(flow, id, name.slice(0, 120), 'function', module.state,
      'Função identificada na estrutura do código. A execução depende do contexto.',
      [citeSyntax(declaration, module.state)], module.id);
    symbols.set(declaration, item);
    return item;
  }

  const functionFromDeclaration = (declaration) => {
    if (ts.isFunctionDeclaration(declaration) && declaration.body) return declaration;
    if (ts.isVariableDeclaration(declaration) && (declaration.parent.flags & ts.NodeFlags.Const) &&
        ts.isIdentifier(declaration.name) && declaration.initializer &&
        (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer)))
      return declaration.initializer;
    return undefined;
  };

  function binding(node) {
    const symbol = checker.getSymbolAtLocation(node);
    return symbol && (symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol);
  }

  function targetFunction(expression) {
    if (!ts.isIdentifier(expression) && !ts.isPropertyAccessExpression(expression)) return undefined;
    const symbol = binding(ts.isPropertyAccessExpression(expression) ? expression.name : expression);
    if (!symbol?.declarations || !symbol.declarations.every((declaration) =>
      ts.isFunctionDeclaration(declaration) || ts.isVariableDeclaration(declaration))) return undefined;
    const declarations = symbol.declarations.map(functionFromDeclaration).filter(Boolean);
    return declarations.length === 1 ? declarations[0] : undefined;
  }

  function expressBinding(expression, name) {
    if (!ts.isIdentifier(expression)) return false;
    const aliases = checker.getSymbolAtLocation(expression)?.declarations ?? [];
    return aliases.some((declaration) => {
      const matched = name === 'default' ? ts.isImportClause(declaration) :
        ts.isImportSpecifier(declaration) && (declaration.propertyName ?? declaration.name).text === name;
      if (!matched) return false;
      let ancestor = declaration.parent;
      while (ancestor && !ts.isImportDeclaration(ancestor)) ancestor = ancestor.parent;
      return ancestor && ts.isStringLiteral(ancestor.moduleSpecifier) && ancestor.moduleSpecifier.text === 'express';
    });
  }

  function expressReceiver(identifier) {
    if (!ts.isIdentifier(identifier)) return false;
    const declarations = binding(identifier)?.declarations ?? [];
    if (declarations.length !== 1 || !ts.isVariableDeclaration(declarations[0])) return false;
    const initializer = declarations[0].initializer;
    if (!initializer || !ts.isCallExpression(initializer) || !(declarations[0].parent.flags & ts.NodeFlags.Const)) return false;
    const expression = initializer.expression;
    return expressBinding(expression, 'default') || expressBinding(expression, 'Router') ||
      (ts.isPropertyAccessExpression(expression) && expression.name.text === 'Router' && expressBinding(expression.expression, 'default'));
  }

  function route(source, call) {
    const { expression, arguments: args } = call;
    if (!ts.isPropertyAccessExpression(expression) || !httpMethods.has(expression.name.text) ||
        !expressReceiver(expression.expression) || args.length < 2 || !ts.isStringLiteral(args[0]) ||
        !args[0].text.startsWith('/') || args[0].text.length > 240) return;
    const module = modules.get(source.fileName);
    const label = expression.name.text.toUpperCase() + ' ' + args[0].text;
    const labelId = key('route', source.fileName, call.getStart());
    const handlers = args.slice(1).map((argument) =>
      ts.isArrowFunction(argument) || ts.isFunctionExpression(argument) ? argument : targetFunction(argument));
    const item = mapNode(flow, labelId, label, 'route', module.state,
      'Registro de rota Express com método e caminho literais. Prefixos, ordem de execução e resposta em runtime não foram verificados.',
      citeWithToken(call, args[0], module.state), module.id);
    routes.push({ label, handlers, item });
    for (const [index, handler] of handlers.entries()) {
      if (!handler) continue;
      const name = handler.name?.getText() ?? (ts.isVariableDeclaration(handler.parent) ? handler.parent.name.getText() : 'Handler de ' + label);
      const destination = addFunction(handler.getSourceFile(), handler, name);
      if (destination) connect(flow, item.id, destination.id, 'Registra handler', module.state,
        'A função está na lista de handlers do registro da rota.', [citeSyntax(args[index + 1], module.state), ...destination.evidenceIds]);
    }
  }

  function index(source, node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const label = ts.isExportDeclaration(node) ? 'Reexporta' :
          node.importClause?.isTypeOnly ? 'Importa tipos' : 'Importa';
        reference(source, node, node.moduleSpecifier.text, label);
      }
    }
    if (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) {
      const declaration = functionFromDeclaration(node);
      if (declaration && node.name) addFunction(source, declaration, node.name.getText(source));
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && routes.length < maxSymbols)
      route(source, node);
    ts.forEachChild(node, (child) => index(source, child));
  }
  for (const source of parsed.values()) {
    if (!source.parseDiagnostics.length) index(source, source);
  }
  if (routes.length >= maxSymbols) limits.push('Limite de registros de rota no fluxo atingido.');

  function calls(source, node, current, branch) {
    if (ts.isFunctionLike(node)) {
      current = symbols.get(node);
      branch = undefined;
    }
    if (current && ts.isIfStatement(node) && decisions < maxSymbols) {
      decisions++;
      const id = key('decision', source.fileName, node.getStart(source));
      const proof = citeSyntax(node.expression, current.state);
      const label = 'Se ' + node.expression.getText(source).replace(/\s+/g, ' ').trim();
      const decision = mapNode(flow, id, label.slice(0, 120), 'decision', current.state,
        'Condição de um if escrita no código. As saídas representam trechos da condição e dos ramos.',
        [...new Set([proof, citeSyntax(node.thenStatement, current.state),
          ...(node.elseStatement ? [citeSyntax(node.elseStatement, current.state)] : [])])],
        current.moduleId);
      connect(flow, current.id, decision.id, branch ?? 'Testa condição', current.state,
        branch ? 'Há outra condição escrita neste ramo.' : 'A função contém este teste condicional.',
        branch ? [proof, current.evidenceIds[0]] : [proof]);
      calls(source, node.expression, decision, 'Na condição');
      calls(source, node.thenStatement, decision, 'Se verdadeira');
      if (node.elseStatement) calls(source, node.elseStatement, decision, 'Se falsa');
      return;
    }
    if (current && ts.isIfStatement(node) && !limits.includes('Limite de condições no fluxo atingido.'))
      limits.push('Limite de condições no fluxo atingido.');
    if (current && ts.isCallExpression(node)) {
      const target = targetFunction(node.expression);
      const destination = target && symbols.get(target);
      if (destination) {
        const callee = ts.isPropertyAccessExpression(node.expression) ? node.expression.name : node.expression;
        connect(flow, current.id, destination.id, branch ?? 'Chama', current.state,
          branch ? 'A chamada está escrita nesta parte do if. O caminho em execução ficou sem verificação.' :
            'Há uma expressão de chamada resolvida estaticamente para esta declaração. Condições e ordem de execução dependem do runtime.',
          [...citeWithToken(node, callee, current.state), ...(branch ? [current.evidenceIds[0]] : []), ...destination.evidenceIds]);
      }
    }
    ts.forEachChild(node, (child) => calls(source, child, current, branch));
  }
  for (const source of parsed.values()) {
    if (!source.parseDiagnostics.length) calls(source, source);
  }

  function directStatus(handler) {
    if (!handler?.body || !ts.isBlock(handler.body) || handler.parameters.length < 2) return undefined;
    const parameter = handler.parameters[1].name;
    if (!ts.isIdentifier(parameter)) return undefined;
    const responseBinding = binding(parameter);
    if (!responseBinding) return undefined;
    const last = handler.body.statements.at(-1);
    if (!last || !ts.isReturnStatement(last)) return undefined;
    let call = last.expression;
    if (!call || !ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return undefined;
    if (['json', 'send', 'end'].includes(call.expression.name.text)) call = call.expression.expression;
    if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression) ||
        call.expression.name.text !== 'status' || binding(call.expression.expression) !== responseBinding ||
        call.arguments.length !== 1 || !ts.isNumericLiteral(call.arguments[0]) ||
        !/^[1-5]\d{2}$/.test(call.arguments[0].text)) return undefined;
    return { code: call.arguments[0].text, syntax: last, statusToken: call.arguments[0] };
  }

  const claims = new Map();
  for (const file of files.filter((file) => file.language === 'markdown' && /^readme\./i.test(posix.basename(file.path)))) {
    let fence = '';
    for (const [index, line] of file.text.split('\n').entries()) {
      const marker = line.match(/^ {0,3}(\x60{3,}|~{3,})/);
      if (marker) {
        if (!fence) fence = marker[1];
        else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = '';
        continue;
      }
      if (fence) continue;
      const item = line.match(/^\s*\|\s*(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\s*\|\s*\x60?(\/[^\s|\x60]+)\x60?\s*\|\s*(?:\x60)?([1-5]\d{2})(?:\x60)?(?:\s+[^|\d]*)?\s*\|/);
      if (!item) continue;
      const label = item[1] + ' ' + item[2];
      const previous = claims.get(label) ?? [];
      previous.push({ path: file.path, line: index + 1, code: item[3] });
      claims.set(label, previous);
    }
  }
  const routeCounts = new Map();
  for (const item of routes) routeCounts.set(item.label, (routeCounts.get(item.label) ?? 0) + 1);
  for (const { label, handlers, item } of routes) {
    const documented = claims.get(label);
    if (!documented || routeCounts.get(label) !== 1 || handlers.length !== 1 || item.state !== 'observed') continue;
    const response = directStatus(handlers[0]);
    if (!response || documented.some(claim => claim.code === response.code)) continue;
    const citedClaims = documented.slice(0, 7);
    const documentedCodes = [...new Set(citedClaims.map(claim => claim.code))].join(', ');
    divergences.push({
      id: key('divergence', label),
      title: label + ' · Status HTTP',
      description: 'O README lista HTTP ' + documentedCodes + ' e um retorno explícito no handler usa HTTP ' +
        response.code + '. A comparação é estática. A regra vigente e a resposta em execução ficaram sem verificação.',
      evidenceIds: [...citedClaims.map((claim) => cite(claim.path, claim.line, claim.line, 'documented')),
        ...citeWithToken(response.syntax, response.statusToken, 'observed')],
    });
  }

  const flatten = (view) => ({ nodes: [...view.nodes.values()], edges: [...view.edges.values()] });
  const graph = { flow: flatten(flow), topology: flatten(topology), divergences };
  const used = new Set([...graph.flow.nodes, ...graph.flow.edges, ...graph.topology.nodes, ...graph.topology.edges,
    ...divergences].flatMap((item) => item.evidenceIds));
  return {
    ...graph, evidence: [...evidence.values()].filter((item) => used.has(item.id)),
    coverage: {
      typeScript: parsed.size,
      markdown: files.filter((file) => file.language === 'markdown').length,
      text: files.filter((file) => file.language === 'text').length,
      partial, limits,
    },
  };
}

function physicalLine(starts, position) {
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (starts[middle] <= position) low = middle + 1;
    else high = middle;
  }
  return low;
}
