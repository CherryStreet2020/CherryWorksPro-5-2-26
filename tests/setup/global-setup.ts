/**
 * Vitest global setup — Sprint 2h.2 Phase B.
 *
 * Spawns a dedicated test server on port 5100 with NODE_ENV=test set so
 * that `loginLimiter` enters its `isTestEnv ? 1000 : 100` branch. This
 * prevents the parallel Vitest suite (~86 files sharing one client IP)
 * from tripping the production rate-limit cap of 100 logins / 15min.
 *
 * Determinism guarantees:
 *  - Always force-kill anything currently bound to :5100 before spawning
 *    so each Vitest run starts from a clean in-memory rate-limit / lockout
 *    state. Reusing a previously running server would defeat the purpose
 *    of this harness.
 *  - Always spawn a fresh child and tear it (and its tree) down at the
 *    end of the run, regardless of how it exits.
 *
 * The test server is a child process — server/index.ts is not modified.
 * The dev workflow on port 5000 continues to run independently.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createWriteStream } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const TEST_PORT = 5100;
const HEALTH_URL = `http://127.0.0.1:${TEST_PORT}/api/health`;
const READY_TIMEOUT_MS = 60_000;
const SHUTDOWN_TIMEOUT_MS = 5_000;

let child: ChildProcess | null = null;
let shuttingDown = false;

// Ready means the port answers AND startup (migrations + the NODE_ENV=test QA
// user seed) has finished: /api/health reports `startup: "complete"`. Waiting on
// the port alone let files that log in as admin.test / team.test race the seed
// and fail with 401 whenever integration files ran alongside them.
async function waitForHealth(): Promise<void> {
  const start = Date.now();
  let lastErr: unknown = null;
  while (Date.now() - start < READY_TIMEOUT_MS) {
    try {
      const res = await fetch(HEALTH_URL);
      if (res.ok) {
        const body = (await res.json().catch(() => ({}))) as { startup?: string };
        if (body.startup === "complete") return;
        lastErr = `healthy but startup=${body.startup ?? "unknown"} (seeds still running)`;
      } else {
        lastErr = `status ${res.status}`;
      }
    } catch (err) {
      lastErr = err;
    }
    await sleep(500);
  }
  throw new Error(
    `[vitest globalSetup] Test server did not become healthy on ${HEALTH_URL} within ${READY_TIMEOUT_MS}ms (last: ${String(lastErr)})`,
  );
}

async function isPortBound(): Promise<boolean> {
  try {
    await fetch(HEALTH_URL);
    // Any HTTP response means *something* is bound; we must reclaim the port.
    return true;
  } catch {
    return false;
  }
}

const IS_WINDOWS = process.platform === "win32";

/** Pids listening on TEST_PORT. Linux: `ss`; Windows: `netstat -ano`. */
function pidsOnPort(): string[] {
  if (IS_WINDOWS) {
    const probe = spawnSync("netstat", ["-ano", "-p", "TCP"], { encoding: "utf8", windowsHide: true });
    const pids = new Set<string>();
    for (const line of (probe.stdout || "").split(/\r?\n/)) {
      const cols = line.trim().split(/\s+/);
      // Proto  Local Address  Foreign Address  State  PID
      if (cols.length >= 5 && cols[3] === "LISTENING" && cols[1].endsWith(`:${TEST_PORT}`) && cols[4] !== "0") {
        pids.add(cols[4]);
      }
    }
    return [...pids];
  }
  const probe = spawnSync("bash", ["-lc", `ss -ltnp 'sport = :${TEST_PORT}' 2>/dev/null | awk 'NR>1{print $0}' | grep -oE 'pid=[0-9]+' | sort -u | sed 's/pid=//'`], { encoding: "utf8" });
  return (probe.stdout || "").trim().split("\n").filter(Boolean);
}

/** Kill a pid and, on Windows, its whole tree (no process groups there). */
function forceKill(pid: number): void {
  if (IS_WINDOWS) {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  try { process.kill(pid, "SIGKILL"); } catch { /* already gone */ }
}

function killWhateverIsOnPort(): void {
  // Best-effort: find any pids bound to TEST_PORT (LISTEN) and kill them.
  // We do this synchronously so spawn() below sees a free port.
  try {
    for (const pid of pidsOnPort()) {
      console.log(`[vitest globalSetup] Killing stray pid ${pid} on :${TEST_PORT}`);
      forceKill(Number(pid));
    }
  } catch (err) {
    console.warn(`[vitest globalSetup] port-reclaim probe failed: ${String(err)}`);
  }
}

async function reclaimPort(): Promise<void> {
  if (!(await isPortBound())) return;
  console.log(`[vitest globalSetup] :${TEST_PORT} is occupied — reclaiming for a clean state`);
  killWhateverIsOnPort();
  // Give the kernel a moment to release the socket
  for (let i = 0; i < 20; i++) {
    await sleep(150);
    if (!(await isPortBound())) return;
  }
  throw new Error(`[vitest globalSetup] could not free port ${TEST_PORT} after kill attempts`);
}

export async function setup(): Promise<void> {
  process.env.TEST_BASE = `http://127.0.0.1:${TEST_PORT}`;

  // Always start from a clean port so the in-memory loginLimiter / lockout
  // maps are fresh. Never reuse an existing server.
  await reclaimPort();

  console.log(`[vitest globalSetup] Spawning test server on :${TEST_PORT} (NODE_ENV=test)`);
  child = spawn("npx", ["tsx", "server/index.ts"], {
    env: {
      PLATFORM_MAILBOX_ORG_SLUG: "cherry-street-consulting", // the operator workspace the recovery migration creates; demo requests become its cases
      ...process.env,
      NODE_ENV: "test",
      VITEST: "true",
      E2E_SEED_ENABLED: "true",
      MARKETING_OS_ENABLED: "true",
      VITE_MARKETING_OS_ENABLED: "true",
      EMAIL_OAUTH_ENABLED: "true",
      VITE_EMAIL_OAUTH_ENABLED: "true",
      MARKETING_EMAIL_TRACKING_ENABLED: "true",
      PORT: String(TEST_PORT),
    },
    stdio: ["ignore", "pipe", "pipe"],
    // Run in its own process group so we can SIGKILL the entire tree on
    // teardown. Windows has no process groups (teardown uses taskkill /T),
    // and npx there is npx.cmd, which only runs through a shell.
    detached: !IS_WINDOWS,
    shell: IS_WINDOWS,
    windowsHide: true,
  });

  // Read stdout even though nothing here needs it: the server logs every
  // request, and once an unread pipe fills up its next write blocks and every
  // later request hangs. TEST_SERVER_LOG=<file> keeps the output to look at.
  const logFile = process.env.TEST_SERVER_LOG ? createWriteStream(process.env.TEST_SERVER_LOG) : null;
  if (logFile) {
    child.stdout?.pipe(logFile);
    child.stderr?.pipe(logFile);
  } else {
    child.stdout?.resume();
  }

  // Surface fatal errors during boot
  child.stderr?.on("data", (buf: Buffer) => {
    const s = buf.toString();
    if (s.includes("FATAL") || s.includes("EADDRINUSE")) {
      process.stderr.write(`[test-server stderr] ${s}`);
    }
  });

  child.on("exit", (code, signal) => {
    if (code !== 0 && code !== null && !shuttingDown) {
      console.error(`[vitest globalSetup] Test server exited with code=${code} signal=${signal}`);
    }
  });

  await waitForHealth();
  console.log(`[vitest globalSetup] Test server ready on :${TEST_PORT}`);
}

function killGroup(pid: number, signal: NodeJS.Signals): void {
  if (IS_WINDOWS) {
    // taskkill /T takes the shell, npx, tsx and the server together.
    forceKill(pid);
    return;
  }
  try {
    // Negative pid = signal entire process group (we used detached:true above).
    process.kill(-pid, signal);
  } catch {
    try { process.kill(pid, signal); } catch { /* already gone */ }
  }
}

export async function teardown(): Promise<void> {
  console.log("[vitest globalSetup] Shutting down test server");
  shuttingDown = true; // a forced kill (taskkill /F) exits non-zero by design

  if (child && child.pid && !child.killed) {
    const pid = child.pid;
    killGroup(pid, "SIGTERM");
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        killGroup(pid, "SIGKILL");
        resolve();
      }, SHUTDOWN_TIMEOUT_MS);
      child!.once("exit", () => {
        clearTimeout(t);
        resolve();
      });
    });
  }

  // Belt-and-suspenders: if anything is still bound to TEST_PORT (e.g. a
  // grandchild spawned by tsx, or a process we didn't own), kill it too.
  try {
    if (await isPortBound()) {
      console.log(`[vitest globalSetup] :${TEST_PORT} still bound after child exit — final cleanup`);
      killWhateverIsOnPort();
    }
  } catch {
    /* nothing left to do */
  }
}
