// Подмножество OpenAPI 3.0/3.1, достаточное для генерации TS-типов.

export interface SchemaObject {
  $ref?: string;
  type?: string | string[];
  format?: string;
  description?: string;
  default?: unknown;
  /** Примеры и константа: нужны только черновику тела запроса. */
  example?: unknown;
  examples?: unknown[];
  const?: unknown;
  readOnly?: boolean;
  nullable?: boolean; // OpenAPI 3.0
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  /** 3.0 — boolean рядом с minimum/maximum, 3.1 — сразу число */
  exclusiveMinimum?: number | boolean;
  exclusiveMaximum?: number | boolean;
  multipleOf?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  properties?: Record<string, SchemaObject>;
  required?: string[];
  items?: SchemaObject;
  additionalProperties?: boolean | SchemaObject;
  allOf?: SchemaObject[];
  oneOf?: SchemaObject[];
  anyOf?: SchemaObject[];
}

export interface ExampleObject {
  $ref?: string;
  value?: unknown;
  summary?: string;
  description?: string;
  externalValue?: string;
}

export interface ParameterObject {
  $ref?: string;
  name?: string;
  in?: 'query' | 'path' | 'header' | 'cookie' | string;
  required?: boolean;
  description?: string;
  schema?: SchemaObject;
  example?: unknown;
  examples?: Record<string, ExampleObject>;
}

export interface MediaTypeObject {
  schema?: SchemaObject;
  example?: unknown;
  examples?: Record<string, ExampleObject>;
}

export interface RequestBodyObject {
  $ref?: string;
  description?: string;
  required?: boolean;
  content?: Record<string, MediaTypeObject>;
}

export interface ResponseObject {
  $ref?: string;
  description?: string;
  content?: Record<string, MediaTypeObject>;
}

export interface SecurityScheme {
  $ref?: string;
  type?: string;
  description?: string;
  name?: string;
  in?: 'query' | 'header' | 'cookie' | string;
  scheme?: string;
  bearerFormat?: string;
  flows?: Record<string, unknown>;
  openIdConnectUrl?: string;
}

export type SecurityRequirement = Record<string, string[]>;

export interface OperationObject {
  operationId?: string;
  summary?: string;
  description?: string;
  tags?: string[];
  deprecated?: boolean;
  parameters?: ParameterObject[];
  requestBody?: RequestBodyObject;
  responses?: Record<string, ResponseObject>;
  security?: SecurityRequirement[];
}

export interface PathItem {
  parameters?: ParameterObject[];
  get?: OperationObject;
  put?: OperationObject;
  post?: OperationObject;
  delete?: OperationObject;
  options?: OperationObject;
  head?: OperationObject;
  patch?: OperationObject;
  trace?: OperationObject;
}

export interface OpenApiSpec {
  openapi?: string;
  swagger?: string; // признак неподдерживаемого Swagger 2.0
  info?: { title?: string; version?: string };
  /** Базовый URL для Try it; больше нигде не читается. */
  servers?: Array<{ url?: string; description?: string }>;
  /** Корневые теги спеки: задают порядок секций в списке эндпоинтов. */
  tags?: Array<{ name?: string; description?: string }>;
  paths?: Record<string, PathItem>;
  security?: SecurityRequirement[];
  components?: {
    schemas?: Record<string, SchemaObject>;
    securitySchemes?: Record<string, SecurityScheme>;
    [key: string]: unknown;
  };
}
