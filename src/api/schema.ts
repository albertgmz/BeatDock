// The JSON Schema subset the API needs. The same objects validate request bodies and appear in the OpenAPI document.
export type FieldSchema =
  | { type: "string"; minLength?: number; maxLength?: number; enum?: readonly string[] }
  | { type: "integer"; minimum: number; maximum: number }
  | { type: "boolean" };

export interface BodySchema {
  type: "object";
  properties: Record<string, FieldSchema>;
  required: readonly string[];
  additionalProperties: false;
}

export function objectSchema(properties: Record<string, FieldSchema>, required: readonly string[]): BodySchema {
  return { type: "object", properties, required, additionalProperties: false };
}

function stringProblem(field: Extract<FieldSchema, { type: "string" }>, value: unknown): string | undefined {
  if (typeof value !== "string") return "must be a string";
  if (field.enum && !field.enum.includes(value)) return `must be one of ${field.enum.join(", ")}`;
  if (value.length < (field.minLength ?? 0)) return "is too short";
  if (value.length > (field.maxLength ?? Infinity)) return "is too long";
  return undefined;
}

function fieldProblem(field: FieldSchema, value: unknown): string | undefined {
  if (field.type === "string") return stringProblem(field, value);
  if (field.type === "boolean") return typeof value === "boolean" ? undefined : "must be a boolean";
  const inRange = Number.isInteger(value) && (value as number) >= field.minimum && (value as number) <= field.maximum;
  return inRange ? undefined : `must be an integer from ${field.minimum} to ${field.maximum}`;
}

// The first problem with the value, or undefined when it matches.
export function bodyProblem(schema: BodySchema, value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "the body must be a JSON object";
  const body = value as Record<string, unknown>;
  const missing = schema.required.find((name) => !Object.hasOwn(body, name));
  if (missing) return `${missing} is required`;
  for (const [name, entry] of Object.entries(body)) {
    const field = Object.hasOwn(schema.properties, name) ? schema.properties[name] : undefined;
    const problem = field ? fieldProblem(field, entry) : "is not a known property";
    if (problem) return `${name} ${problem}`;
  }
  return undefined;
}
