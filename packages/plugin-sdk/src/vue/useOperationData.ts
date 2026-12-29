import { computed } from 'vue';
import {
  collectParameters, mediaExampleValue, resolveDocumentedObject,
  type EndpointEntry, type ExampleObject, type MediaTypeObject, type OpenApiSpec, type SchemaObject,
} from '@vladkutnyakov/qapi-core';

export interface OverviewMedia {
  type: string;
  /** undefined — схемы нет вовсе; `false` — валидная схема, поэтому сравниваем с undefined */
  schema?: SchemaObject | boolean;
  example?: unknown;
  examples?: Record<string, ExampleObject>;
  /** Готовый пример для показа: example/examples медиатипа, иначе черновик по схеме */
  exampleValue?: unknown;
}

export function overviewMedia(
  content: Record<string, MediaTypeObject> | undefined,
  spec: OpenApiSpec | null,
): OverviewMedia[] {
  return Object.entries(content ?? {}).map(([type, media]) => {
    const schema = media.schema;
    const normalizedSchema =
      typeof schema === 'boolean' || (typeof schema === 'object' && schema !== null && !Array.isArray(schema))
        ? schema
        : undefined;
    return {
      type,
      schema: normalizedSchema,
      example: media.example,
      examples: media.examples,
      exampleValue: mediaExampleValue(
        { schema: normalizedSchema, example: media.example, examples: media.examples },
        spec ?? {},
      ),
    };
  });
}

export function useOperationData(props: { endpoint: EndpointEntry; spec: OpenApiSpec | null }) {
  const parameters = computed(() =>
    props.endpoint && props.spec ? collectParameters(props.endpoint, props.spec) : [],
  );

  /** Порядок групп как в спецификации; пустых групп не бывает — рисуем плоский список. */
  const GROUP_ORDER: Record<string, number> = { path: 0, query: 1, header: 2, cookie: 3 };
  const orderedParameters = computed(() =>
    [...parameters.value].sort((a, b) => (GROUP_ORDER[a.in] ?? 4) - (GROUP_ORDER[b.in] ?? 4)),
  );

  // Обзор и форма берут тело из одного разрешённого описания: ссылка на requestBody
  // не должна оставлять форму без Content-Type и без схемы для черновика.
  const overviewRequestBody = computed(() =>
    props.spec ? resolveDocumentedObject(props.endpoint?.operation.requestBody, props.spec) : undefined,
  );
  const overviewContentTypes = computed(() => overviewMedia(overviewRequestBody.value?.content, props.spec));
  return { parameters, orderedParameters, overviewRequestBody, overviewContentTypes };
}
