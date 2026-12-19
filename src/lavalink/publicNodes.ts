import { isSafeExternalHost, normalizeHost } from "../guards/network.ts";
import { logger } from "../logger.ts";

const API_URL = "https://lavalink-list.ajieblogs.eu.org/All";
const REFRESH_INTERVAL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_HOST_LENGTH = 253;
const MAX_PASSWORD_LENGTH = 512;

export interface PublicNode {
  host: string;
  port: number;
  password: string;
  secure: boolean;
}

export type FetchList = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readTextWithLimit(response: Response): Promise<string> {
  const body: ReadableStream<Uint8Array> | null = response.body;
  const reader = body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error("Public node API response exceeded size limit");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function download(fetchList: FetchList): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetchList(API_URL, { signal: controller.signal });
    if (!response.ok) throw new Error(`API returned ${response.status}`);
    return JSON.parse(await readTextWithLimit(response));
  } finally {
    clearTimeout(timeout);
  }
}

function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function hasValidFields(node: PublicNode): boolean {
  const hostOk = node.host.length > 0 && node.host.length <= MAX_HOST_LENGTH;
  const passwordOk = node.password.length > 0 && node.password.length <= MAX_PASSWORD_LENGTH;
  return hostOk && passwordOk && isValidPort(node.port);
}

function parseEntry(entry: unknown): PublicNode | undefined {
  if (typeof entry !== "object" || entry === null) return undefined;
  const { version, host, port, password, secure } = entry as Record<string, unknown>;
  if (version !== "v4" || typeof host !== "string" || typeof password !== "string") return undefined;
  const node = { host: normalizeHost(host), port: Number(port), password: password.trim(), secure: secure === true };
  return hasValidFields(node) ? node : undefined;
}

async function isSafeNode(node: PublicNode, allowlist: readonly string[]): Promise<boolean> {
  try {
    return await isSafeExternalHost(node.host, allowlist);
  } catch (error) {
    logger.debug(`Rejected public Lavalink node ${node.host}:${node.port}: ${errorMessage(error)}`);
    return false;
  }
}

async function validateList(data: unknown, allowlist: readonly string[]): Promise<PublicNode[]> {
  if (!Array.isArray(data)) throw new Error("Unexpected API response format");
  const parsed = data.map(parseEntry).filter((node) => node !== undefined);
  const safe = await Promise.all(parsed.map((node) => isSafeNode(node, allowlist)));
  const valid = parsed.filter((_node, index) => safe[index]);
  const secure = valid.filter((node) => node.secure);
  if (secure.length > 0) return secure;
  if (valid.length > 0) logger.warn("No secure public Lavalink nodes found, falling back to insecure nodes");
  return valid;
}

export class PublicNodeProvider {
  #nodes: PublicNode[] = [];
  #index = 0;
  #refreshInterval: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly allowlist: readonly string[] = [],
    private readonly fetchList: FetchList = fetch,
  ) {}

  // Resolves true while there is any node to hand out, fresh or cached.
  async fetchNodes(): Promise<boolean> {
    try {
      const nodes = await validateList(await download(this.fetchList), this.allowlist);
      if (nodes.length === 0) {
        logger.warn("Public Lavalink API returned no v4 nodes");
        return this.#nodes.length > 0;
      }
      this.#nodes = nodes;
      this.#index = 0;
      logger.info(`Fetched ${nodes.length} validated public Lavalink v4 nodes`);
      return true;
    } catch (error) {
      if (this.#nodes.length > 0) {
        logger.warn(`Failed to refresh public node list, using cached nodes: ${errorMessage(error)}`);
        return true;
      }
      logger.error(`Failed to fetch public Lavalink nodes: ${errorMessage(error)}`);
      return false;
    }
  }

  async next(): Promise<PublicNode | undefined> {
    if (this.#index >= this.#nodes.length) {
      await this.fetchNodes();
      this.#index = 0;
    }
    return this.#nodes[this.#index++];
  }

  startAutoRefresh(): void {
    this.#refreshInterval ??= setInterval(() => void this.fetchNodes(), REFRESH_INTERVAL_MS);
  }

  destroy(): void {
    clearInterval(this.#refreshInterval);
    this.#refreshInterval = undefined;
  }
}
