import path from 'node:path';
import { LanguageAdapter } from '../types.js';
import { TypeScriptAstAdapter } from './tsAstAdapter.js';

const adapters: LanguageAdapter[] = [new TypeScriptAstAdapter()];

export function registerLanguageAdapter(adapter: LanguageAdapter): void {
  const existingIdx = adapters.findIndex((a) => a.id === adapter.id);
  if (existingIdx >= 0) {
    adapters[existingIdx] = adapter;
  } else {
    adapters.push(adapter);
  }
}

export function getLanguageAdapterForFile(filePath: string): LanguageAdapter | undefined {
  const ext = path.extname(filePath).toLowerCase();
  return adapters.find((adapter) => adapter.extensions.includes(ext));
}

export function getSupportedExtensions(): string[] {
  return Array.from(new Set(adapters.flatMap((a) => a.extensions)));
}

export { TypeScriptAstAdapter } from './tsAstAdapter.js';
