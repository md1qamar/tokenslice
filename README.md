# TokenSlice (`v0.1.0`)

![TokenSlice — Surgical AST Context Slicer & Log Compressor for AI Agents](./docs/images/hero-banner.jpg)

**Surgical AST Context Slicer, Terminal Log Compressor, and Token-Efficiency Benchmark for AI Coding Agents.**

Cut **60–85% wasted input tokens** when using Cursor, Claude Code, Antigravity, or local/free LLMs — **while keeping 100% of the required target functions, imported TypeScript types, helper calls, and failing test stack frames.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/node-%3E%3D20-339933.svg)](https://nodejs.org/)
[![TypeScript Compiler AST](https://img.shields.io/badge/AST-TypeScript_Compiler_API-3178c6.svg)](#architecture--pipeline)
[![Symbol Recall 100%](https://img.shields.io/badge/symbol_recall-100%25-10b981.svg)](#verified-benchmark-results)

---

## Why TokenSlice?

AI coding agents burn massive tokens (and lose accuracy via context rot) on two chronic problems:
1. **Whole-file reading:** Reading entire 500–1,500 line files and full dependency modules just to edit one function.
2. **Noisy terminal & test logs:** Sending 40+ passing test lines, ANSI escape codes, repeated warnings, and deep `node_modules/` stack frames on every turn.

TokenSlice compiles **surgical AST slices** (target symbol + local helpers + resolved TypeScript interfaces/types + caller signatures + collapsed sibling skeletons) and compresses build/test logs **without losing failure signal**.

![Before vs. After Surgical AST Slice Comparison](./docs/images/before-after-slice.svg)

---

## Architecture & Pipeline

![TokenSlice AST Slicing and Log Compression Pipeline](./docs/images/pipeline-architecture.svg)

---

## Verified Benchmark Results

Running `node dist/cli.js bench . --top 5` against TokenSlice's own codebase (`13 files | 2,668 lines | 87 AST symbols | 26,931 raw tokens`) achieves **57.7% average token savings vs. naive file+import reads** (**88.3% vs. full repository**) and **87.7% terminal log compression**, all with **100% Symbol & Failure Recall**:

![TokenSlice Live Benchmark Results](./docs/images/benchmark-results.svg)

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
node dist/cli.js slice /path/to/your/repo --query "Fix sliceContext budget" --budget 4000
```

### Generate a Compact AST Repo Map

```bash
node dist/cli.js map /path/to/your/repo
```

### Compress a Test or Build Log

```bash
node dist/cli.js compress-log path/to/ci-failure.log
```

---

### Exact token counts

`bench` and `slice` use the code-aware estimator by default. To count with an exact encoding, install the optional peer with `npm install js-tiktoken` alongside TokenSlice and pass `--tokenizer tiktoken-cl100k_base` or `--tokenizer tiktoken-o200k_base`. When the peer is absent, both commands use the estimator. Cost estimates still use TokenSlice's reference rates.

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
  * Plug in Python/Go/Rust `LanguageAdapter`s (Tree-sitter) + legal free/local (`Ollama`) vs. frontier task routing.

---

## License

MIT License
