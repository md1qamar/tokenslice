import ts from 'typescript';
import {
  InnerBlock,
  LanguageAdapter,
  ParsedFile,
  ParsedImport,
  ParsedSymbol,
  SymbolKind,
  TokenizerAdapter,
} from '../types.js';

const BUILTIN_IDENTIFIERS = new Set([
  'Array',
  'Boolean',
  'Date',
  'Error',
  'Function',
  'JSON',
  'Map',
  'Math',
  'Number',
  'Object',
  'Promise',
  'Record',
  'RegExp',
  'Set',
  'String',
  'Symbol',
  'Partial',
  'Required',
  'Readonly',
  'Pick',
  'Omit',
  'ReturnType',
  'Parameters',
  'Awaited',
  'console',
  'window',
  'document',
  'navigator',
  'globalThis',
  'process',
  'Buffer',
  'URL',
  'URLSearchParams',
  'fetch',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'undefined',
  'null',
  'true',
  'false',
  'NaN',
  'Infinity',
  'React',
  'JSX',
  'HTMLElement',
  'HTMLCanvasElement',
  'MouseEvent',
  'KeyboardEvent',
  'Event',
]);

function getScriptKind(filePath: string): ts.ScriptKind {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

function getLine(sourceFile: ts.SourceFile, pos: number): number {
  return sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
}

function hasExportModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const mods = ts.getModifiers(node);
  return Boolean(mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function extractLeadingDocComment(sourceFile: ts.SourceFile, rawContent: string, node: ts.Node): {
  docComment?: string;
  startPos: number;
} {
  const ranges = ts.getLeadingCommentRanges(rawContent, node.getFullStart());
  if (!ranges || ranges.length === 0) {
    return { startPos: node.getStart(sourceFile) };
  }

  // Prefer the last JSDoc block comment immediately preceding the declaration
  for (let i = ranges.length - 1; i >= 0; i--) {
    const r = ranges[i];
    const text = rawContent.slice(r.pos, r.end).trim();
    if (text.startsWith('/**')) {
      return {
        docComment: text,
        startPos: r.pos,
      };
    }
  }
  return { startPos: node.getStart(sourceFile) };
}

function collectReferencedIdentifiers(node: ts.Node, ownName: string): string[] {
  const found = new Set<string>();

  function visit(curr: ts.Node): void {
    // Skip right-hand property names in foo.bar so ".length" / ".map" don't pollute symbol links
    if (ts.isPropertyAccessExpression(curr)) {
      visit(curr.expression);
      return;
    }
    // Skip object literal key names ({ key: value } -> inspect only value)
    if (ts.isPropertyAssignment(curr)) {
      if (ts.isComputedPropertyName(curr.name)) {
        visit(curr.name.expression);
      }
      visit(curr.initializer);
      return;
    }
    if (ts.isIdentifier(curr)) {
      const name = curr.text;
      if (name && name !== ownName && !BUILTIN_IDENTIFIERS.has(name) && name.length > 1) {
        found.add(name);
      }
    }
    ts.forEachChild(curr, visit);
  }

  visit(node);
  return Array.from(found);
}

function looksLikeReactComponent(name: string, text: string): boolean {
  if (!/^[A-Z]/.test(name)) return false;
  return text.includes('React.FC') || text.includes('JSX.Element') || /<[A-Za-z][A-Za-z0-9.]*/.test(text);
}

function compactWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function buildSignature(
  node: ts.Node,
  sourceFile: ts.SourceFile,
  rawContent: string,
  name: string,
  kind: SymbolKind
): string {
  const start = node.getStart(sourceFile);

  if (ts.isFunctionDeclaration(node)) {
    const bodyStart = node.body ? node.body.getStart(sourceFile) : node.getEnd();
    return `${compactWhitespace(rawContent.slice(start, bodyStart))} { ... }`;
  }

  if (ts.isClassDeclaration(node)) {
    const headerEnd = node.members.pos > start ? node.members.pos : node.getEnd();
    const header = compactWhitespace(rawContent.slice(start, headerEnd)).replace(/\{$/, '').trim();
    const memberSigs = node.members
      .map((m) => {
        if (ts.isMethodDeclaration(m) || ts.isPropertyDeclaration(m)) {
          const mStart = m.getStart(sourceFile);
          const mBodyStart = ts.isMethodDeclaration(m) && m.body ? m.body.getStart(sourceFile) : m.getEnd();
          const sig = compactWhitespace(rawContent.slice(mStart, mBodyStart));
          return ts.isMethodDeclaration(m) ? `${sig} { ... }` : sig;
        }
        if (ts.isConstructorDeclaration(m)) {
          const mStart = m.getStart(sourceFile);
          const mBodyStart = m.body ? m.body.getStart(sourceFile) : m.getEnd();
          return `${compactWhitespace(rawContent.slice(mStart, mBodyStart))} { ... }`;
        }
        return '';
      })
      .filter(Boolean)
      .slice(0, 8);
    const suffix = node.members.length > 8 ? `; /* +${node.members.length - 8} members */` : '';
    return `${header} { ${memberSigs.join('; ')}${suffix} }`;
  }

  if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) {
    const full = rawContent.slice(start, node.getEnd());
    const lines = full.split('\n');
    if (lines.length <= 4) {
      return compactWhitespace(full);
    }
    const header = compactWhitespace(lines[0]).replace(/\{$/, '').trim();
    return `${header} { /* ${kind} ${name}: ${lines.length} lines */ }`;
  }

  if (ts.isVariableStatement(node)) {
    const decl = node.declarationList.declarations[0];
    if (decl?.initializer && (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))) {
      const fn = decl.initializer;
      const bodyStart = fn.body ? fn.body.getStart(sourceFile) : fn.getEnd();
      const head = compactWhitespace(rawContent.slice(start, bodyStart));
      return ts.isBlock(fn.body) ? `${head} { ... }` : `${head} ...`;
    }
    const full = rawContent.slice(start, node.getEnd());
    const firstLine = compactWhitespace(full.split('\n')[0] || full);
    const lineCount = full.split('\n').length;
    return lineCount > 1 ? `${firstLine} /* ${lineCount} lines */` : firstLine;
  }

  return `${kind} ${name}`;
}

function parseImportDeclaration(
  node: ts.ImportDeclaration,
  sourceFile: ts.SourceFile,
  rawContent: string
): ParsedImport | null {
  if (!ts.isStringLiteral(node.moduleSpecifier)) return null;
  const specifier = node.moduleSpecifier.text;
  const clause = node.importClause;
  const importedNames: string[] = [];
  let defaultImport: string | undefined;
  let namespaceImport: string | undefined;
  const isTypeOnly = Boolean(clause?.isTypeOnly);

  if (clause) {
    if (clause.name) {
      defaultImport = clause.name.text;
      importedNames.push(clause.name.text);
    }
    if (clause.namedBindings) {
      if (ts.isNamespaceImport(clause.namedBindings)) {
        namespaceImport = clause.namedBindings.name.text;
        importedNames.push(clause.namedBindings.name.text);
      } else if (ts.isNamedImports(clause.namedBindings)) {
        for (const el of clause.namedBindings.elements) {
          // Track local binding name (el.name) AND original exported name if aliased
          importedNames.push(el.name.text);
          if (el.propertyName) {
            importedNames.push(el.propertyName.text);
          }
        }
      }
    }
  }

  return {
    specifier,
    importedNames: Array.from(new Set(importedNames)),
    defaultImport,
    namespaceImport,
    isTypeOnly,
    startLine: getLine(sourceFile, node.getStart(sourceFile)),
    endLine: getLine(sourceFile, node.getEnd()),
    rawText: rawContent.slice(node.getStart(sourceFile), node.getEnd()),
  };
}

function extractInnerBlocks(
  node: ts.Node,
  sourceFile: ts.SourceFile,
  rawContent: string,
  tokenizer: TokenizerAdapter
): InnerBlock[] | undefined {
  let bodyBlock: ts.Block | undefined;

  if (ts.isFunctionDeclaration(node) && node.body) {
    bodyBlock = node.body;
  } else if (ts.isVariableStatement(node)) {
    const decl = node.declarationList.declarations[0];
    let init = decl?.initializer;
    if (init && ts.isCallExpression(init) && init.arguments.length > 0) {
      const arg0 = init.arguments[0];
      if (ts.isArrowFunction(arg0) || ts.isFunctionExpression(arg0)) {
        init = arg0;
      }
    }
    if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) && ts.isBlock(init.body)) {
      bodyBlock = init.body;
    }
  }

  if (!bodyBlock || bodyBlock.statements.length < 4) return undefined;

  const blocks: InnerBlock[] = [];
  for (const stmt of bodyBlock.statements) {
    const startPos = stmt.getStart(sourceFile);
    const endPos = stmt.getEnd();
    const startLine = getLine(sourceFile, startPos);
    const endLine = getLine(sourceFile, endPos);
    const lineCount = Math.max(1, endLine - startLine + 1);
    const bodyText = rawContent.slice(startPos, endPos);
    const firstLine = compactWhitespace(bodyText.split('\n')[0] || bodyText).slice(0, 90);

    let name = `stmt_L${startLine}`;
    let kind: InnerBlock['kind'] = 'statement';

    if (ts.isVariableStatement(stmt)) {
      const decl = stmt.declarationList.declarations[0];
      if (decl && ts.isIdentifier(decl.name)) {
        name = decl.name.text;
      } else if (decl && ts.isArrayBindingPattern(decl.name)) {
        const firstEl = decl.name.elements[0];
        if (firstEl && ts.isBindingElement(firstEl) && ts.isIdentifier(firstEl.name)) {
          name = firstEl.name.text;
        }
      }

      const initText = decl?.initializer ? rawContent.slice(decl.initializer.getStart(sourceFile), decl.initializer.getEnd()) : '';
      if (/^(?:React\.)?(?:useState|useRef|useReducer)\b/.test(initText)) {
        kind = 'state';
      } else if (
        /^(?:React\.)?(?:useCallback|useMemo)\b/.test(initText) ||
        (decl?.initializer && (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer)))
      ) {
        kind = 'handler';
      }
    } else if (ts.isFunctionDeclaration(stmt)) {
      kind = 'handler';
      name = stmt.name?.text || `fn_L${startLine}`;
    } else if (ts.isExpressionStatement(stmt)) {
      const exprText = bodyText.trimStart();
      const hookMatch = exprText.match(/^(?:React\.)?(useEffect|useLayoutEffect)\b/);
      if (hookMatch) {
        kind = 'effect';
        name = `${hookMatch[1]}_L${startLine}`;
      }
    } else if (ts.isReturnStatement(stmt)) {
      kind = 'return-jsx';
      name = 'return_jsx';
    }

    blocks.push({
      name,
      kind,
      startLine,
      endLine,
      lineCount,
      signature: firstLine,
      bodyText,
      rawTokens: tokenizer.countTokens(bodyText),
    });
  }

  return blocks.length >= 4 ? blocks : undefined;
}

/**
 * TypeScript/JavaScript Compiler API AST parser.
 * Parses .ts, .tsx, .js, .jsx, .mts, .cts into structured symbols and imports.
 */
export class TypeScriptAstAdapter implements LanguageAdapter {
  readonly id = 'typescript-ast';
  readonly extensions = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'] as const;

  parseFile(
    filePath: string,
    relativePath: string,
    content: string,
    tokenizer: TokenizerAdapter
  ): ParsedFile {
    const normalizedContent = content.replace(/\r\n/g, '\n');
    const sourceFile = ts.createSourceFile(
      filePath,
      normalizedContent,
      ts.ScriptTarget.Latest,
      true,
      getScriptKind(filePath)
    );

    const imports: ParsedImport[] = [];
    const symbols: ParsedSymbol[] = [];

    const pushSymbol = (
      node: ts.Node,
      name: string,
      kind: SymbolKind,
      exported: boolean
    ) => {
      const { docComment, startPos } = extractLeadingDocComment(sourceFile, normalizedContent, node);
      const endPos = node.getEnd();
      const startLine = getLine(sourceFile, startPos);
      const endLine = getLine(sourceFile, endPos);
      const lineCount = Math.max(1, endLine - startLine + 1);
      const bodyText = normalizedContent.slice(startPos, endPos);
      const signature = buildSignature(node, sourceFile, normalizedContent, name, kind);
      const referencedIdentifiers = collectReferencedIdentifiers(node, name);
      const innerBlocks =
        lineCount >= 80
          ? extractInnerBlocks(node, sourceFile, normalizedContent, tokenizer)
          : undefined;

      symbols.push({
        id: `${relativePath}#${name}@${startLine}`,
        filePath,
        relativePath,
        name,
        qualifiedName: name,
        kind,
        exported,
        startLine,
        endLine,
        lineCount,
        signature,
        docComment,
        bodyText,
        rawTokens: tokenizer.countTokens(bodyText),
        signatureTokens: tokenizer.countTokens(signature),
        referencedIdentifiers,
        innerBlocks,
      });
    };

    for (const stmt of sourceFile.statements) {
      if (ts.isImportDeclaration(stmt)) {
        const parsed = parseImportDeclaration(stmt, sourceFile, normalizedContent);
        if (parsed) imports.push(parsed);
        continue;
      }

      const exported = hasExportModifier(stmt);

      if (ts.isFunctionDeclaration(stmt)) {
        const name = stmt.name?.text || 'defaultExport';
        const raw = normalizedContent.slice(stmt.getStart(sourceFile), stmt.getEnd());
        const kind: SymbolKind = looksLikeReactComponent(name, raw) ? 'component' : 'function';
        pushSymbol(stmt, name, kind, exported);
        continue;
      }

      if (ts.isClassDeclaration(stmt) && stmt.name) {
        pushSymbol(stmt, stmt.name.text, 'class', exported);
        continue;
      }

      if (ts.isInterfaceDeclaration(stmt)) {
        pushSymbol(stmt, stmt.name.text, 'interface', exported);
        continue;
      }

      if (ts.isTypeAliasDeclaration(stmt)) {
        pushSymbol(stmt, stmt.name.text, 'type', exported);
        continue;
      }

      if (ts.isEnumDeclaration(stmt)) {
        pushSymbol(stmt, stmt.name.text, 'enum', exported);
        continue;
      }

      if (ts.isVariableStatement(stmt)) {
        const decl = stmt.declarationList.declarations[0];
        if (!decl || !ts.isIdentifier(decl.name)) continue;
        const name = decl.name.text;
        const raw = normalizedContent.slice(stmt.getStart(sourceFile), stmt.getEnd());
        let kind: SymbolKind = 'const';
        if (decl.initializer && (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))) {
          kind = looksLikeReactComponent(name, raw) ? 'component' : 'function';
        } else if (looksLikeReactComponent(name, raw)) {
          kind = 'component';
        }
        pushSymbol(stmt, name, kind, exported);
      }
    }

    const lineCount = normalizedContent.split('\n').length;
    const lower = filePath.toLowerCase();
    const language = lower.endsWith('.tsx')
      ? 'tsx'
      : lower.endsWith('.jsx')
        ? 'jsx'
        : lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')
          ? 'javascript'
          : 'typescript';

    return {
      filePath,
      relativePath,
      language,
      lineCount,
      charCount: normalizedContent.length,
      rawTokens: tokenizer.countTokens(normalizedContent),
      imports,
      symbols,
      rawContent: normalizedContent,
    };
  }
}
