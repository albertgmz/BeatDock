// Per-worktree development stack: its own compose project, containers, network, volume, image and ports.
import { basename, resolve } from "node:path";

export interface DevPorts {
  lavalink: number;
  bgutil: number;
  api: number;
}

type Env = Record<string, string | undefined>;

export function projectName(worktree: string): string {
  const folder = basename(worktree).toLowerCase().replace(/[^a-z0-9_-]+/g, "-");
  const hash = new Bun.CryptoHasher("sha256").update(worktree).digest("hex").slice(0, 8);
  return `beatdock-${folder}-${hash}`;
}

export function publishedPort(output: string): number | undefined {
  const port = Number(/:(\d+)\s*$/.exec(output)?.[1]);
  return port > 0 ? port : undefined;
}

export function botEnv(project: string, ports: DevPorts, env: Env): Env {
  return {
    ...env,
    LAVALINK_HOST: "127.0.0.1",
    LAVALINK_PORT: String(ports.lavalink),
    LAVALINK_PASSWORD: env.LAVALINK_PASSWORD || "youshallnotpass",
    BGUTIL_URL: `http://127.0.0.1:${ports.bgutil}`,
    API_PORT: String(ports.api),
    HEALTHCHECK_HEARTBEAT_PATH: `/tmp/${project}-alive`,
  };
}

const root = resolve(import.meta.dir, "..");
const project = projectName(root);
const compose = ["docker", "compose", "-p", project, "-f", "docker-compose.yml", "-f", "docker-compose.dev.yml"];

// shortcut: the port is released before Docker or the bot binds it; rerun if something grabs it in between.
function freePort(): number {
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = listener;
  listener.stop(true);
  return port;
}

function runningPort(service: string, containerPort: number): number | undefined {
  const { stdout } = Bun.spawnSync([...compose, "port", service, String(containerPort)], { cwd: root, stderr: "ignore" });
  return publishedPort(stdout.toString());
}

async function run(command: string[], env: Env): Promise<number> {
  const child = Bun.spawn(command, { cwd: root, env, stdio: ["inherit", "inherit", "inherit"] });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
  return child.exited;
}

// A running stack keeps its ports, so a restarted container comes back where the bot expects it.
function up(args: string[]): Promise<number> {
  const env = {
    ...process.env,
    LAVALINK_DEV_PORT: String(runningPort("lavalink", 2333) ?? freePort()),
    BGUTIL_DEV_PORT: String(runningPort("bgutil-provider", 4416) ?? freePort()),
  };
  console.log(`${project}: Lavalink on 127.0.0.1:${env.LAVALINK_DEV_PORT}, bgutil on 127.0.0.1:${env.BGUTIL_DEV_PORT}`);
  return run([...compose, "up", "-d", "--wait", ...args, "lavalink", "bgutil-provider"], env);
}

function start(): Promise<number> {
  const lavalink = runningPort("lavalink", 2333);
  const bgutil = runningPort("bgutil-provider", 4416);
  if (!lavalink || !bgutil) {
    console.error(`${project} is not running; run "bun run dev up" first.`);
    return Promise.resolve(1);
  }
  const env = botEnv(project, { lavalink, bgutil, api: freePort() }, process.env);
  console.log(`${project}: web API port ${env.API_PORT} (used only with API_TOKEN set)`);
  return run([process.execPath, "src/index.ts"], env);
}

function main([command, ...args]: string[]): Promise<number> {
  if (command === "up") return up(args);
  if (command === "start") return start();
  if (command) return run([...compose, command, ...args], process.env);
  console.error("Usage: bun run dev <up|start|down|logs|ps|...docker compose command>");
  return Promise.resolve(1);
}

if (import.meta.main) process.exit(await main(Bun.argv.slice(2)));
