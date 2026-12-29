// Минимальная граница для typecheck оболочек без checkout плагина.
import type { OpenApiSpec } from '@vladkutnyakov/qapi-core';

export interface HookError {
  code: string;
  params?: Record<string, string | number>;
}

export type GeneratorHooks = object;

export interface CompileResult {
  hooks: GeneratorHooks;
  error: HookError | null;
}

export function compileHooks(code: string): CompileResult;

export type DiffKind = 'same' | 'missing' | 'extra' | 'type-mismatch' | 'optionality';

export interface FieldDiff {
  kind: DiffKind;
  field: string;
  expected?: { type: string; optional: boolean };
  actual?: { type: string; optional: boolean };
}

export type TypeCheckStatus = 'same' | 'changed' | 'not-found';

export interface CheckedType {
  name: string;
  status: TypeCheckStatus;
  diffs: FieldDiff[];
}

export interface SpecTypeCheckResult {
  types: CheckedType[];
  unchanged: number;
  changed: number;
  notFound: number;
  hasChanges: boolean;
}

export function checkTypesAgainstSpec(
  spec: OpenApiSpec,
  tsSource: string,
  hooks?: GeneratorHooks,
): SpecTypeCheckResult;
