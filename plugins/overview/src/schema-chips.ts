import type { SchemaConstraint } from '@vladkutnyakov/qapi-core';
import { t } from '@vladkutnyakov/qapi-plugin-sdk/i18n';

export interface ChipSource {
  constraints?: SchemaConstraint[];
  defaultValue?: unknown;
  readOnly?: boolean;
}

function formatValue(value: unknown): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
  return text.length > 48 ? `${text.slice(0, 47)}…` : text;
}

/** Компактные чипы ограничений под полем — те же, что в дереве схем. */
export function schemaChips(source: ChipSource): string[] {
  const out: string[] = [];
  for (const constraint of source.constraints ?? []) {
    const value = 'value' in constraint ? String(constraint.value) : '';
    switch (constraint.kind) {
      case 'minimum':
        out.push(t('docs.constraintMin', { value }));
        break;
      case 'maximum':
        out.push(t('docs.constraintMax', { value }));
        break;
      case 'exclusiveMinimum':
        out.push(t('docs.constraintExclusiveMin', { value }));
        break;
      case 'exclusiveMaximum':
        out.push(t('docs.constraintExclusiveMax', { value }));
        break;
      case 'multipleOf':
        out.push(t('docs.constraintMultipleOf', { value }));
        break;
      case 'minLength':
        out.push(t('docs.constraintMinLength', { value }));
        break;
      case 'maxLength':
        out.push(t('docs.constraintMaxLength', { value }));
        break;
      case 'pattern':
        out.push(t('docs.constraintPattern', { value }));
        break;
      case 'minItems':
        out.push(t('docs.constraintMinItems', { value }));
        break;
      case 'maxItems':
        out.push(t('docs.constraintMaxItems', { value }));
        break;
      case 'uniqueItems':
        out.push(t('docs.constraintUnique'));
        break;
    }
  }
  if (source.readOnly) out.push(t('docs.readOnly'));
  if (source.defaultValue !== undefined) {
    out.push(t('docs.defaultValue', { value: formatValue(source.defaultValue) }));
  }
  return out;
}
