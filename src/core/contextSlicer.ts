import path from 'node:path';
import {
  CallerReference,
  ParsedFile,
  ParsedSymbol,
  RepoIndex,
  SliceReason,
  SliceRequest,
  SliceResult,
  SlicedFileBlock,
  SlicedSymbolEntry,
  TokenizerAdapter,
} from '../types.js';
import { getTokenizer } from '../tokenizers/index.js';
import { buildCompactRepoMap } from './repoIndexer.js';

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'into',
  'that',
  'this',
  'how',
  'why',
  'what',
  'when',
  'where',
  'are',
  'was',
  'were',
  'can',
  'could',
  'should',
  'would',
  'not',
  'only',
  'also',
  'some',
  'all',
  'any',
  'fix',
  'add',
  'update',
  'change',
  'modify',
  'refactor',
  'preserve',
  'preserving',
  'while',
  'its',
  'using',
  'file',
  'code',
  'function',
]);

export function tokenizeSearchTerms(input: string): string[] {
  const expanded = input
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-./\\:;,()[\]{}'"`]+/g, ' ')
    .toLowerCase();

  const terms = expanded
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));

  return Array.from(new Set(terms));
}

function splitSymbolTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function scoreSymbol(
  sym: ParsedSymbol,
  queryLower: string,
  queryTerms: string[],
  request: SliceRequest
): number {
  let score = 0;

  if (request.targetSymbols?.includes(sym.name)) {
    score += 1000;
  }

  if (request.targetFiles?.some((f) => sym.relativePath === f || sym.relativePath.endsWith(f))) {
    score += 220;
  }

  const nameLower = sym.name.toLowerCase();
  if (sym.name.length >= 4 && queryLower.includes(nameLower)) {
    score += 500;
  }

  const fileStem = path.basename(sym.relativePath, path.extname(sym.relativePath)).toLowerCase();
  if (fileStem.length >= 3 && queryLower.includes(fileStem)) {
    score += 180;
  }

  const symParts = splitSymbolTokens(sym.name);
  let partMatches = 0;
  for (const part of symParts) {
    if (queryTerms.includes(part)) {
      score += 45;
      partMatches += 1;
    }
  }
  if (symParts.length > 0 && partMatches === symParts.length) {
    score += 80;
  }

  const pathLower = sym.relativePath.toLowerCase();
  const docLower = (sym.docComment ?? '').toLowerCase();
  for (const term of queryTerms) {
    if (pathLower.includes(term)) score += 15;
    if (docLower.includes(term)) score += 15;
  }

  if (score > 0 && sym.exported) {
    score += 15;
  }

  return score;
}

function resolveDependenciesForSymbol(
  sym: ParsedSymbol,
  index: RepoIndex
): Array<{ target: ParsedSymbol; reason: SliceReason }> {
  const file = index.fileMap.get(sym.filePath);
  if (!file) return [];

  const resolved: Array<{ target: ParsedSymbol; reason: SliceReason }> = [];
  const seenIds = new Set<string>([sym.id]);

  // 1. Same-file referenced helper symbols/constants
  for (const sibling of file.symbols) {
    if (seenIds.has(sibling.id)) continue;
    if (sym.referencedIdentifiers.includes(sibling.name)) {
      seenIds.add(sibling.id);
      resolved.push({
        target: sibling,
        reason:
          sibling.kind === 'interface' || sibling.kind === 'type' || sibling.kind === 'enum'
            ? 'dependency-type'
            : 'local-helper',
      });
    }
  }

  // 2. Imported symbols from local repo files
  for (const imp of file.imports) {
    if (!imp.resolvedPath) continue;
    const depFile = index.fileMap.get(imp.resolvedPath);
    if (!depFile) continue;

    for (const refName of sym.referencedIdentifiers) {
      if (!imp.importedNames.includes(refName) && imp.defaultImport !== refName) {
        continue;
      }

      const matches = depFile.symbols.filter(
        (candidate) =>
          candidate.exported &&
          (candidate.name === refName || (imp.defaultImport === refName && candidate.exported))
      );

      for (const m of matches) {
        if (seenIds.has(m.id)) continue;
        seenIds.add(m.id);
        const isType = m.kind === 'interface' || m.kind === 'type' || m.kind === 'enum';
        resolved.push({
          target: m,
          reason: isType ? 'dependency-type' : 'dependency-helper',
        });
      }
    }
  }

  return resolved;
}

const GENERIC_INNER_TERMS = new Set([
  'handle',
  'handler',
  'inside',
  'logic',
  'behavior',
  'component',
  'state',
  'effect',
  'render',
]);

function renderSymbolWithInnerBlocks(
  sym: ParsedSymbol,
  queryTerms: string[],
  symOwnTokens: Set<string>,
  rawQueryLower: string
): { code: string; collapsedInnerCount: number; omittedInnerLines: number } | null {
  if (!sym.innerBlocks || sym.innerBlocks.length < 4 || sym.lineCount < 80) {
    return null;
  }

  // Extract sub-task terms beyond the symbol's own name and generic React/handler prefixes
  const subTerms = queryTerms.filter(
    (t) => !symOwnTokens.has(t) && !GENERIC_INNER_TERMS.has(t) && t.length >= 3
  );
  if (subTerms.length === 0) {
    return null;
  }

  // Score inner blocks: exact full block-name match strongly outranks partial word hits
  const scoredBlocks = sym.innerBlocks.map((block) => {
    const nameLower = block.name.toLowerCase();
    const bodyLower = block.bodyText.toLowerCase();
    let hits = 0;
    if (nameLower.length >= 4 && rawQueryLower.includes(nameLower)) {
      hits += 20;
    }
    for (const term of subTerms) {
      if (nameLower.includes(term)) hits += 4;
      else if (bodyLower.includes(term)) hits += 1;
    }
    return { block, hits };
  });

  const matchingNonState = scoredBlocks.filter(
    (s) => s.hits > 0 && s.block.kind !== 'state'
  );
  if (matchingNonState.length === 0) {
    return null;
  }

  const maxHits = Math.max(...matchingNonState.map((m) => m.hits));
  const minThreshold = maxHits >= 20 ? 6 : 1;

  // Always keep component/function header + state hooks + high-relevance matching handlers/effects
  const firstBlockStart = sym.innerBlocks[0].startLine;
  const bodyLines = sym.bodyText.split('\n');
  const headerLineCount = Math.max(1, firstBlockStart - sym.startLine);
  const headerText = bodyLines.slice(0, headerLineCount).join('\n');

  const lines: string[] = [headerText];
  let collapsedInnerCount = 0;
  let omittedInnerLines = 0;

  const topMatchingIds = new Set(
    matchingNonState
      .filter((s) => s.hits >= minThreshold)
      .sort((a, b) => b.hits - a.hits || a.block.lineCount - b.block.lineCount)
      .slice(0, 4)
      .map((s) => `${s.block.name}@${s.block.startLine}`)
  );

  for (const { block } of scoredBlocks) {
    const key = `${block.name}@${block.startLine}`;
    const keep =
      (block.kind === 'state' && block.lineCount <= 12) || topMatchingIds.has(key);

    if (keep) {
      lines.push(block.bodyText);
    } else {
      collapsedInnerCount += 1;
      omittedInnerLines += block.lineCount;
      lines.push(
        `  // [collapsed inner L${block.startLine}-L${block.endLine}: ${block.signature} (${block.lineCount}L)]`
      );
    }
  }

  const closingLine = bodyLines[bodyLines.length - 1] ?? '}';
  lines.push(closingLine);
  return {
    code: lines.join('\n'),
    collapsedInnerCount,
    omittedInnerLines,
  };
}

function renderFileBlock(
  file: ParsedFile,
  entries: SlicedSymbolEntry[],
  isPrimaryFile: boolean,
  includeCollapsedSiblings: boolean,
  queryTerms: string[],
  rawQueryLower: string
): SlicedFileBlock {
  const sortedEntries = [...entries].sort((a, b) => a.symbol.startLine - b.symbol.startLine);
  const includedIds = new Set(sortedEntries.map((e) => e.symbol.id));

  // Keep only relevant local/external imports referenced by included symbols
  const usedIds = new Set(sortedEntries.flatMap((e) => e.symbol.referencedIdentifiers));
  const relevantImports = file.imports.filter((imp) =>
    imp.importedNames.some((n) => usedIds.has(n))
  );

  const lines: string[] = [];
  lines.push(`// === FILE: ${file.relativePath} (${file.lineCount}L) ===`);

  if (relevantImports.length > 0 && relevantImports.length < file.imports.length) {
    for (const imp of relevantImports) {
      lines.push(imp.rawText);
    }
    lines.push('');
  } else if (isPrimaryFile && file.imports.length > 0) {
    for (const imp of relevantImports) {
      lines.push(imp.rawText);
    }
    if (relevantImports.length > 0) lines.push('');
  }

  let collapsedSymbols = 0;
  let omittedLines = 0;

  const renderEntryBody = (entry: SlicedSymbolEntry): string => {
    if (entry.mode !== 'full') return entry.symbol.signature;
    if (entry.reason === 'primary-match') {
      const symTokens = new Set([
        ...splitSymbolTokens(entry.symbol.name),
        path.basename(entry.symbol.relativePath, path.extname(entry.symbol.relativePath)).toLowerCase(),
      ]);
      const innerSlice = renderSymbolWithInnerBlocks(entry.symbol, queryTerms, symTokens, rawQueryLower);
      if (innerSlice) {
        collapsedSymbols += innerSlice.collapsedInnerCount;
        omittedLines += innerSlice.omittedInnerLines;
        return innerSlice.code;
      }
    }
    return entry.symbol.bodyText;
  };

  if (isPrimaryFile && includeCollapsedSiblings) {
    for (const sym of file.symbols) {
      const entry = sortedEntries.find((e) => e.symbol.id === sym.id);
      if (entry) {
        lines.push(`// [L${sym.startLine}-L${sym.endLine} | ${entry.reason}]`);
        lines.push(renderEntryBody(entry));
        lines.push('');
      } else {
        collapsedSymbols += 1;
        omittedLines += sym.lineCount;
        lines.push(`// [omitted L${sym.startLine}-L${sym.endLine}: ${sym.signature}]`);
      }
    }
  } else {
    for (const sym of file.symbols) {
      if (!includedIds.has(sym.id)) {
        collapsedSymbols += 1;
        omittedLines += sym.lineCount;
      }
    }
    for (const entry of sortedEntries) {
      const sym = entry.symbol;
      lines.push(`// [L${sym.startLine}-L${sym.endLine} | ${entry.reason}]`);
      lines.push(renderEntryBody(entry));
      lines.push('');
    }
  }

  const renderedCode = lines.join('\n').trim();
  return {
    relativePath: file.relativePath,
    rawFileTokens: file.rawTokens,
    slicedFileTokens: 0,
    collapsedSymbols,
    omittedLines,
    entries: sortedEntries,
    renderedCode,
  };
}

export function sliceContext(
  index: RepoIndex,
  request: SliceRequest,
  tokenizer: TokenizerAdapter = getTokenizer()
): SliceResult {
  const startedAt = performance.now();
  const budgetTokens = request.tokenBudget ?? 4000;
  const maxTargets =
    request.maxTargets ??
    (request.targetSymbols && request.targetSymbols.length > 0
      ? request.targetSymbols.length
      : 2);
  const maxHops = request.maxDependencyHops ?? 2;
  const includeCallers = request.includeCallers ?? true;
  const includeCollapsedSiblings = request.includeCollapsedSiblings ?? true;

  const queryLower = request.query.toLowerCase();
  const queryTerms = tokenizeSearchTerms(request.query);

  const scored = Array.from(index.symbolById.values())
    .map((sym) => ({
      sym,
      score: scoreSymbol(sym, queryLower, queryTerms, request),
    }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.sym.rawTokens - b.sym.rawTokens);

  const primaryCandidates = scored.slice(0, maxTargets);
  const matchedTargets = primaryCandidates.map((c) => c.sym);

  // Fallback if query matched nothing specifically: pick largest exported file entry
  if (matchedTargets.length === 0 && index.files.length > 0) {
    const fallbackSym = index.files.flatMap((f) => f.symbols).find((s) => s.exported);
    if (fallbackSym) matchedTargets.push(fallbackSym);
  }

  // BFS AST dependency expansion
  const selectedMap = new Map<string, SlicedSymbolEntry>();
  const primaryFilePaths = new Set<string>();
  const queue: Array<{ sym: ParsedSymbol; hop: number }> = [];

  for (let i = 0; i < matchedTargets.length; i++) {
    const sym = matchedTargets[i];
    const score = primaryCandidates[i]?.score ?? 100;
    primaryFilePaths.add(sym.filePath);
    selectedMap.set(sym.id, {
      symbol: sym,
      reason: 'primary-match',
      score,
      mode: 'full',
      renderedTokens: sym.rawTokens,
    });
    queue.push({ sym, hop: 0 });
  }

  let runningTokens = Array.from(selectedMap.values()).reduce(
    (sum, e) => sum + e.renderedTokens,
    0
  );
  const droppedByBudget: string[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.hop >= maxHops) continue;

    const deps = resolveDependenciesForSymbol(current.sym, index);
    for (const dep of deps) {
      if (selectedMap.has(dep.target.id)) continue;

      const isType = dep.reason === 'dependency-type';
      const isDirectHop = current.hop === 0;
      const fitsFull =
        isDirectHop &&
        runningTokens + dep.target.rawTokens <= budgetTokens * 0.85 &&
        (isType || dep.target.lineCount <= 120);

      if (fitsFull) {
        selectedMap.set(dep.target.id, {
          symbol: dep.target,
          reason: dep.reason,
          score: Math.max(10, 100 - current.hop * 30),
          mode: 'full',
          renderedTokens: dep.target.rawTokens,
        });
        runningTokens += dep.target.rawTokens;
        queue.push({ sym: dep.target, hop: current.hop + 1 });
      } else if (runningTokens + dep.target.signatureTokens <= budgetTokens * 0.92) {
        selectedMap.set(dep.target.id, {
          symbol: dep.target,
          reason: dep.reason,
          score: Math.max(5, 80 - current.hop * 30),
          mode: 'signature-only',
          renderedTokens: dep.target.signatureTokens,
        });
        runningTokens += dep.target.signatureTokens;
      } else {
        droppedByBudget.push(`${dep.target.relativePath}#${dep.target.name}`);
      }
    }
  }

  // Group entries by file (primary files first)
  const entriesByFile = new Map<string, SlicedSymbolEntry[]>();
  for (const entry of selectedMap.values()) {
    const list = entriesByFile.get(entry.symbol.filePath) ?? [];
    list.push(entry);
    entriesByFile.set(entry.symbol.filePath, list);
  }

  const orderedFilePaths = Array.from(entriesByFile.keys()).sort((a, b) => {
    const aPrim = primaryFilePaths.has(a) ? 0 : 1;
    const bPrim = primaryFilePaths.has(b) ? 0 : 1;
    return aPrim - bPrim || a.localeCompare(b);
  });

  const fileBlocks: SlicedFileBlock[] = orderedFilePaths.map((fp) => {
    const file = index.fileMap.get(fp)!;
    const entries = entriesByFile.get(fp)!;
    const block = renderFileBlock(
      file,
      entries,
      primaryFilePaths.has(fp),
      includeCollapsedSiblings,
      queryTerms,
      queryLower
    );
    block.slicedFileTokens = tokenizer.countTokens(block.renderedCode);
    return block;
  });

  // Collect caller summaries for primary targets
  const callerSummaries: CallerReference[] = [];
  if (includeCallers) {
    const seenCallerIds = new Set<string>();
    for (const target of matchedTargets) {
      const refs = index.callersBySymbolId.get(target.id) ?? [];
      for (const r of refs) {
        if (!seenCallerIds.has(r.callerSymbolId) && !selectedMap.has(r.callerSymbolId)) {
          seenCallerIds.add(r.callerSymbolId);
          callerSummaries.push(r);
        }
      }
    }
  }

  const repoMapSnippet = request.includeRepoMap ? buildCompactRepoMap(index, 12) : '';

  const sections: string[] = [];
  sections.push(`# Task: ${request.query}`);
  if (repoMapSnippet) {
    sections.push(`## Repo Map\n${repoMapSnippet}`);
  }
  if (callerSummaries.length > 0) {
    const callerLines = callerSummaries
      .slice(0, 6)
      .map((c) => `- ${c.callerFile}:L${c.callerLine} (${c.callerName})`);
    sections.push(`## Callers\n${callerLines.join('\n')}`);
  }
  sections.push(
    `## Surgical AST Slices\n${fileBlocks.map((b) => b.renderedCode).join('\n\n')}`
  );

  const renderedContext = sections.join('\n\n').trim();
  const slicedTokens = tokenizer.countTokens(renderedContext);

  // Baseline 1: Naive agent reads full primary file(s) + full directly imported local files
  const naiveReadFilePaths = new Set<string>();
  for (const fp of orderedFilePaths) {
    naiveReadFilePaths.add(fp);
  }
  const naiveFilesBaselineTokens = Array.from(naiveReadFilePaths).reduce((sum, fp) => {
    return sum + (index.fileMap.get(fp)?.rawTokens ?? 0);
  }, 0);

  const fullRepoBaselineTokens = index.stats.totalTokens;

  const savedVsNaiveFilesTokens = Math.max(0, naiveFilesBaselineTokens - slicedTokens);
  const savedVsNaiveFilesPercent =
    naiveFilesBaselineTokens > 0
      ? Number(((savedVsNaiveFilesTokens / naiveFilesBaselineTokens) * 100).toFixed(1))
      : 0;

  const savedVsFullRepoTokens = Math.max(0, fullRepoBaselineTokens - slicedTokens);
  const savedVsFullRepoPercent =
    fullRepoBaselineTokens > 0
      ? Number(((savedVsFullRepoTokens / fullRepoBaselineTokens) * 100).toFixed(1))
      : 0;

  return {
    query: request.query,
    naiveFilesBaselineTokens,
    fullRepoBaselineTokens,
    slicedTokens,
    savedVsNaiveFilesTokens,
    savedVsNaiveFilesPercent,
    savedVsFullRepoTokens,
    savedVsFullRepoPercent,
    matchedTargets,
    fileBlocks,
    callerSummaries: callerSummaries.slice(0, 6),
    repoMapSnippet,
    renderedContext,
    diagnostics: {
      matchedQueryTerms: queryTerms,
      candidatesEvaluated: scored.length,
      budgetTokens,
      budgetUsedPercent: Number(((slicedTokens / budgetTokens) * 100).toFixed(1)),
      droppedByBudget,
      elapsedMs: Number((performance.now() - startedAt).toFixed(2)),
    },
  };
}
