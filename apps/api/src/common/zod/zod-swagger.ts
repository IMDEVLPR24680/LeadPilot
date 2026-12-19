import { applyDecorators } from '@nestjs/common';
import { ApiBody, ApiQuery } from '@nestjs/swagger';
import { z, type ZodType } from 'zod';

type JsonSchema = Record<string, unknown>;

function toJsonSchema(schema: ZodType): JsonSchema {
  try {
    const out = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as JsonSchema;
    delete out.$schema;
    return out;
  } catch {
    return { type: 'object' };
  }
}

/** Documents a zod body schema in Swagger. */
export function ApiZodBody(schema: ZodType): MethodDecorator {
  return ApiBody({ schema: toJsonSchema(schema) as never });
}

/** Documents each top-level property of a zod object schema as a query parameter. */
export function ApiZodQuery(schema: ZodType): MethodDecorator {
  const json = toJsonSchema(schema);
  const props = (json.properties ?? {}) as Record<string, JsonSchema>;
  const required = new Set((json.required as string[] | undefined) ?? []);
  return applyDecorators(
    ...Object.entries(props).map(([name, s]) =>
      ApiQuery({ name, required: required.has(name) && s.default === undefined, schema: s as never }),
    ),
  );
}
