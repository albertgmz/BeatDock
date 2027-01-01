import pkg from "../../package.json";
import type { Route } from "./routes.ts";

export const API_PREFIX = "/api/v1";

const ERROR_RESPONSE = {
  description: "Error",
  content: {
    "application/json": {
      schema: {
        type: "object",
        properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" } } } },
      },
    },
  },
};

function operation({ path, summary, body }: Pick<Route, "path" | "summary" | "body">): object {
  return {
    summary,
    ...(path.includes("{id}") && { parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }] }),
    ...(body && { requestBody: { required: true, content: { "application/json": { schema: body } } } }),
    responses: { "200": { description: "OK", content: { "application/json": {} } }, default: ERROR_RESPONSE },
  };
}

export function openApiDocument(routes: readonly Pick<Route, "method" | "path" | "summary" | "body">[], name: string): object {
  const paths: Record<string, Record<string, object>> = {};
  for (const route of routes) {
    (paths[`${API_PREFIX}${route.path}`] ??= {})[route.method.toLowerCase()] = operation(route);
  }
  return {
    openapi: "3.1.0",
    info: { title: `${name} API`, version: pkg.version },
    // Paths are absolute, so the document works on whatever address served it.
    servers: [{ url: "/" }],
    components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
    security: [{ bearer: [] }],
    paths,
  };
}
