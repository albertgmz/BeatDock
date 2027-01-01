// What MCP revision 2026-07-28 adds to a request and its result. It has no handshake: every request names its version.
import pkg from "../../package.json";

export const MODERN_VERSION = "2026-07-28";
export const serverInfo = (name: string): object => ({ name, version: pkg.version });

const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";
// The tools change only with the bot's version.
const CACHE = { ttlMs: 3_600_000, cacheScope: "public" };

export interface RpcError {
  code: number;
  message: string;
  data?: unknown;
}

interface RpcRequest {
  method: string;
  params: unknown;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function metaOf(params: unknown): Record<string, unknown> {
  return isRecord(params) && isRecord(params._meta) ? params._meta : {};
}

// The version a request names in its body, which only the modern revisions do.
export function bodyVersion(params: unknown): unknown {
  return metaOf(params)[VERSION_KEY];
}

function headerValue(headers: Headers, name: string): string | null {
  const value = headers.get(name);
  const encoded = value === null ? null : /^=\?base64\?(.*)\?=$/.exec(value);
  return encoded ? Buffer.from(encoded[1] ?? "", "base64").toString() : value;
}

export function modernProblem({ method, params }: RpcRequest, headers: Headers): RpcError | undefined {
  const version = bodyVersion(params);
  if (typeof version !== "string") return { code: -32602, message: `Invalid params: _meta["${VERSION_KEY}"] is required` };
  if (!isRecord(metaOf(params)[CAPABILITIES_KEY])) return { code: -32602, message: `Invalid params: _meta["${CAPABILITIES_KEY}"] is required` };
  const expected: [string, unknown][] = [["MCP-Protocol-Version", version], ["Mcp-Method", method]];
  if (method === "tools/call" && isRecord(params)) expected.push(["Mcp-Name", params.name]);
  const wrong = expected.find(([name, value]) => headerValue(headers, name) !== value);
  return wrong && { code: -32020, message: `Header mismatch: ${wrong[0]} is missing or differs from the body` };
}

export function modernResult(method: string, result: object, botName: string): object {
  return {
    resultType: "complete",
    ...result,
    ...(method === "tools/call" ? undefined : CACHE),
    _meta: { "io.modelcontextprotocol/serverInfo": serverInfo(botName) },
  };
}
