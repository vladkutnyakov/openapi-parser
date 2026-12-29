import { resolveJsonPointer } from './resolver';
import type { OpenApiSpec, OperationObject, SecurityRequirement, SecurityScheme } from './openapi-types';

/** Одно требование: все схемы внутри AND; массив требований — OR-альтернативы. */
export interface ResolvedSecurityRequirement {
  name: string;
  scheme: SecurityScheme | undefined;
  scopes: string[];
}

/**
 * Требования безопасности операции: `operation.security` перекрывает `spec.security`.
 * undefined — безопасность не задана; [] — явно отключена; иначе OR-список AND-групп.
 */
export function securityRequirements(
  spec: OpenApiSpec,
  operation: OperationObject,
): ResolvedSecurityRequirement[][] | undefined {
  const requirements = operation.security ?? spec.security;
  if (requirements === undefined) return undefined;
  const schemes = spec.components?.securitySchemes ?? {};
  return requirements.map((requirement) =>
    Object.entries(requirement).map(([name, scopes]) => {
      const raw = schemes[name];
      const scheme = raw?.$ref ? (resolveJsonPointer(spec, raw.$ref) as SecurityScheme | undefined) : raw;
      return { name, scheme, scopes: Array.isArray(scopes) ? scopes : [] };
    }),
  );
}
