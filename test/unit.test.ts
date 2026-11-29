import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  compressLogOutput,
  createCiFailureLogSample,
  getTokenizer,
  listTokenizers,
  indexRepository,
  runBenchmark,
  sliceContext,
} from '../src/index.js';

test('exact encodings use their own vocabulary and preserve the default estimator', () => {
  assert.equal(getTokenizer().id, 'code-bpe-estimator');
  for (const [id, expected] of [['tiktoken-cl100k_base', 9], ['tiktoken-o200k_base', 8]] as const) {
    const tokenizer = getTokenizer(id);
    assert.ok(listTokenizers().includes(tokenizer));
    assert.equal(tokenizer.id, id);
    assert.equal(tokenizer.countTokens('お誕生日おめでとう'), expected);
    assert.equal(tokenizer.countTokens(''), 0);
    assert.doesNotThrow(() => tokenizer.countTokens('<|endoftext|>'));
    assert.equal(tokenizer.estimateCostUsd(1000), getTokenizer().estimateCostUsd(1000));
  }
});

test('an installation without the optional peer falls back to the estimator', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tokenslice-no-peer-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, 'package.json'), '{"type":"module"}');
  await fs.cp(new URL('../src/tokenizers/', import.meta.url), path.join(dir, 'tokenizers'), { recursive: true });
  const isolated = await import(pathToFileURL(path.join(dir, 'tokenizers/index.js')).href);
  assert.equal(isolated.getTokenizer('tiktoken-o200k_base'), isolated.getTokenizer());
  assert.equal(isolated.listTokenizers().length, 1);
});

async function createFixtureRepo(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tokenslice-test-'));
  await fs.mkdir(path.join(dir, 'src'), { recursive: true });

  await fs.writeFile(
    path.join(dir, 'src', 'types.ts'),
    `export interface UserProfile {
  id: string;
  email: string;
  role: 'admin' | 'member';
}

export interface UnrelatedBillingRecord {
  invoiceId: string;
  amountCents: number;
  currency: string;
  lineItems: string[];
  taxRegion: string;
  createdAt: string;
}

export interface AuditMetadata {
  actorId: string;
  ipAddress: string;
}
`,
    'utf8'
  );

  const fillerFunctions = Array.from({ length: 5 }, (_, idx) => `
export function hugeUnrelatedReportBuilder_${idx}(rows: number[]): string {
  const lines: string[] = [];
  for (let i = 0; i < rows.length; i++) {
    const val = rows[i] * ${idx + 2};
    lines.push('row-' + i + ':' + val);
    lines.push('meta-' + i + ':' + (val + 1));
    lines.push('check-' + i + ':' + (val + 2));
    lines.push('sum-' + i + ':' + (val + 3));
    lines.push('audit-' + i + ':' + (val + 4));
  }
  return lines.join('\\n');
}`).join('\n');

  await fs.writeFile(
    path.join(dir, 'src', 'auth.ts'),
    `import { AuditMetadata, UserProfile } from './types';

function formatEmailMask(email: string): string {
  const [name, domain] = email.split('@');
  return name.slice(0, 2) + '***@' + domain;
}

export function sanitizeUserProfile(user: UserProfile, meta: AuditMetadata): string {
  return \`\${user.role}:\${formatEmailMask(user.email)}@\${meta.actorId}\`;
}
${fillerFunctions}
`,
    'utf8'
  );

  await fs.writeFile(
    path.join(dir, 'src', 'controller.ts'),
    `import { sanitizeUserProfile } from './auth';
import { AuditMetadata, UserProfile } from './types';

export function handleGetProfile(user: UserProfile, meta: AuditMetadata): string {
  return sanitizeUserProfile(user, meta);
}
`,
    'utf8'
  );

  return dir;
}

test('AST indexer & surgical slicer cuts unrelated code while preserving target + dependencies', async () => {
  const repoDir = await createFixtureRepo();
  try {
    const index = await indexRepository(repoDir);
    assert.equal(index.stats.totalFiles, 3);

    const slice = sliceContext(index, {
      query: 'Fix email masking in sanitizeUserProfile',
      targetSymbols: ['sanitizeUserProfile'],
      tokenBudget: 3000,
    });

    assert.ok(slice.slicedTokens < slice.naiveFilesBaselineTokens, 'Sliced tokens should be smaller than naive reads');
    assert.ok(slice.renderedContext.includes('function sanitizeUserProfile'));
    assert.ok(slice.renderedContext.includes('function formatEmailMask'));
    assert.ok(slice.renderedContext.includes('interface UserProfile'));
    assert.ok(slice.renderedContext.includes('interface AuditMetadata'));
    assert.ok(!slice.renderedContext.includes('invoiceId: string'), 'Unrelated types should be excluded');
    assert.ok(!slice.renderedContext.includes("lines.push('audit-'"), 'Unrelated sibling body should be collapsed');
    assert.ok(slice.renderedContext.includes('handleGetProfile'), 'Caller reference should be surfaced');
  } finally {
    await fs.rm(repoDir, { recursive: true, force: true });
  }
});

test('Log compressor strips ANSI and passing tests while keeping 100% of failures and user stack frames', () => {
  const sample = createCiFailureLogSample();
  const res = compressLogOutput(sample);

  assert.ok(res.savedPercent >= 40, `Expected >=40% savings, got ${res.savedPercent}%`);
  assert.ok(res.compressedText.includes('AssertionError'));
  assert.ok(res.compressedText.includes('secretRedactor.test.ts:44:17'));
  assert.ok(res.compressedText.includes('secretRedactor.ts:122:14'));
  assert.ok(res.compressedText.includes('error TS2345'));
  assert.ok(res.compressedText.includes('passing test lines collapsed'));
  assert.ok(res.compressedText.includes('node_modules/internal stack frames collapsed'));
  assert.ok(!res.compressedText.includes('\x1b['), 'ANSI escape sequences should be stripped');
});

test('Benchmark runner achieves high token savings with 100% symbol recall on fixture repo', async () => {
  const repoDir = await createFixtureRepo();
  try {
    const summary = await runBenchmark({ targetDir: repoDir, topCases: 2 });
    assert.ok(summary.codeCases.length >= 1);
    assert.equal(summary.totals.overallCodeRecallPercent, 100);
    assert.equal(summary.totals.overallLogRecallPercent, 100);
    assert.ok(summary.totals.avgSavedVsFullRepoPercent > 0);
  } finally {
    await fs.rm(repoDir, { recursive: true, force: true });
  }
});

test('Inner AST block slicer trims giant monolithic React components to matching handlers + state', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tokenslice-react-'));
  try {
    await fs.mkdir(path.join(dir, 'src'), { recursive: true });
    const unrelatedEffects = Array.from({ length: 6 }, (_, i) => `
  const handleUnrelatedAction${i} = () => {
    const step1 = ${i} + 1;
    const step2 = step1 * 2;
    const step3 = step2 + 3;
    const step4 = step3 + 4;
    const step5 = step4 + 5;
    const step6 = step5 + 6;
    const step7 = step6 + 7;
    const step8 = step7 + 8;
    const step9 = step8 + 9;
    const step10 = step9 + 10;
    return step10;
  };`).join('\n');

    await fs.writeFile(
      path.join(dir, 'src', 'BigEditor.tsx'),
      `import React, { useState } from 'react';

export const BigEditor = () => {
  const [cropRect, setCropRect] = useState({ x: 0, y: 0, w: 100, h: 100 });
${unrelatedEffects}
  const handleApplyCrop = () => {
    if (cropRect.w < 10 || cropRect.h < 10) return null;
    return { ...cropRect, applied: true };
  };

  return (
    <div className="editor-root">
      <button onClick={handleApplyCrop}>Apply Crop</button>
    </div>
  );
};
`,
      'utf8'
    );

    const index = await indexRepository(dir);
    const slice = sliceContext(index, {
      query: 'Fix handleApplyCrop validation inside BigEditor',
      targetSymbols: ['BigEditor'],
      tokenBudget: 3000,
    });

    assert.ok(slice.savedVsNaiveFilesPercent >= 40, `Expected >=40% savings, got ${slice.savedVsNaiveFilesPercent}%`);
    assert.ok(slice.renderedContext.includes('const [cropRect, setCropRect]'));
    assert.ok(slice.renderedContext.includes('handleApplyCrop'));
    assert.ok(!slice.renderedContext.includes('const step9 = step8 + 9'), 'Unrelated inner handler body should be collapsed');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
