import { z } from "zod";

/** Remove `.default(...)`, including one wrapped in `.optional()` or `.nullable()`. */
function withoutDefault(field: any): any {
  if (field instanceof z.ZodDefault || field instanceof z.ZodPrefault) return withoutDefault(field.unwrap());
  if (field instanceof z.ZodOptional) return withoutDefault(field.unwrap()).optional();
  if (field instanceof z.ZodNullable) return withoutDefault(field.unwrap()).nullable();
  return field;
}

/**
 * The schema for a PATCH body: every field optional, and a field the caller
 * left out stays left out.
 *
 * Use this instead of `.partial()`. Since zod 4, `.partial()` fills in
 * `.default(...)` values for missing fields, so renaming a campaign would also
 * reset its subject and body to "".
 */
export function patchSchema<S extends z.ZodObject<any, any>>(schema: S): ReturnType<S["partial"]> {
  const shape: Record<string, any> = {};
  for (const [key, field] of Object.entries(schema.shape)) shape[key] = withoutDefault(field);
  return schema.extend(shape).partial() as ReturnType<S["partial"]>;
}
