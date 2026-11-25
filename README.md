# TokenSlice (`v0.1.0`)

**Surgical AST Context Slicer, Terminal Log Compressor, and Token-Efficiency Benchmark for AI Coding Agents.**

Cut **60–85% wasted input tokens** when using Cursor, Claude Code, Antigravity, or local/free LLMs — **while keeping 100% of the required target functions, imported TypeScript types, helper calls, and failing test stack frames.**

---

## Why TokenSlice?

AI coding agents burn massive tokens (and lose accuracy via context rot) on two chronic problems:
1. **Whole-file reading:** Reading entire 500–1,500 line files and full dependency modules just to edit one function.
2. **Noisy terminal & test logs:** Sending 40+ passing test lines, ANSI escape codes, repeated warnings, and deep `node_modules/` stack frames on every turn.

TokenSlice compiles **surgical AST slices** (target symbol + local helpers + resolved TypeScript interfaces/types + caller signatures + collapsed sibling skeletons) and compresses build/test logs **without losing failure signal**.

---

## Quick Start

```bash
npm install
npm run build
npm test
```

### Run Live Proof-of-Concept Benchmark on Any Repo

```bash
node dist/cli.js bench /path/to/your/repo --top 5
```

### Slice Context for a Specific Task

```bash
node dist/cli.js slice /path/to/your/repo --query "Fix redactBugReport email masking"
```

### Compress a Test or Build Log

```bash
node dist/cli.js compress-log path/to/ci-failure.log
```

---

## Extensible Architecture (Built for Future Major Updates)

Every core subsystem uses clean adapter interfaces in [`src/types.ts`](src/types.ts):

* **`v0.1.0` (Current — Live PoC & Benchmark Engine):**
  * `TypeScriptAstAdapter` (`src/parsers/tsAstAdapter.ts`): Real TypeScript Compiler API AST symbol & import extractor.
  * `repoIndexer` + `contextSlicer`: Cross-file import resolution, caller graph, and budget-aware slicing.
  * `logCompressor`: Extensible rule pipeline for Vitest/Jest/Node/TypeScript error logs.
  * `benchmark`: Reproducible token-savings + **100% Symbol/Failure Recall** verifier.
* **`v0.2.0` (Planned — Universal MCP Server):**
  * Expose `slice_context`, `repo_map`, and `run_compact_command` over `@modelcontextprotocol/sdk` for Cursor, Claude Code, Antigravity, and Cline.
* **`v0.3.0` (Planned — Visual Token X-Ray Dashboard):**
  * Interactive React/Vite UI showing repo token heatmaps, before/after slice previews, and live agent token-waste diagnostics.
* **`v0.4.0` (Planned — Multi-Language & Hybrid Router):**
  * Plug in Python/Go/Rust `LanguageAdapter`s (Tree-sitter) + exact `tiktoken` `TokenizerAdapter` + legal free/local (`Ollama`) vs. frontier task routing.

---

## License

MIT License
