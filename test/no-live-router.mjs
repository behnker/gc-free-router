// test/no-live-router.mjs — No test may reach the router that is in use on port 4010 (gfr-0yl, N1).
//
// Import this first in every test file. It
// - refuses each connection to a forbidden port, in this process and in every Node process it starts;
// - gives each child process a GC_FREEROUTER_PORT on which nothing listens, unless the test names a port,
//   also when the test passes its own environment. So a script that uses the default port finds no router.
// Each refused try is written down; the last test of a file asserts that liveRouterCalls() is empty.
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";

export const LIVE_ROUTER_PORT = 4010;
const DEAD_PORT = "9";

const env = process.env;
env.GC_TEST_FORBIDDEN_PORTS ||= String(LIVE_ROUTER_PORT);
if (!env.GC_TEST_FORBIDDEN_LOG) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gfr-guard-"));
  env.GC_TEST_FORBIDDEN_LOG = path.join(dir, "calls.log");
  process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
}
if (!env.GC_FREEROUTER_PORT || Number(env.GC_FREEROUTER_PORT) === LIVE_ROUTER_PORT) env.GC_FREEROUTER_PORT = DEAD_PORT;

const isForbidden = (port) => env.GC_TEST_FORBIDDEN_PORTS.split(",").map(Number).includes(Number(port));

// Forbids a port until the returned function is called. A test must call it before it ends: the system gives a
// freed port to a later test server, which would then be out of reach and make an unrelated test fail (gfr-b4v).
export function forbidPort(port) {
  if (isForbidden(port)) return () => {};
  env.GC_TEST_FORBIDDEN_PORTS += `,${port}`;
  return () => {
    env.GC_TEST_FORBIDDEN_PORTS = env.GC_TEST_FORBIDDEN_PORTS.split(",").filter((p) => p !== String(port)).join(",");
  };
}

export function forbiddenCalls(port) {
  if (!fs.existsSync(env.GC_TEST_FORBIDDEN_LOG)) return [];
  const lines = fs.readFileSync(env.GC_TEST_FORBIDDEN_LOG, "utf8").split("\n");
  return lines.filter((l) => l.startsWith(`${port} `));
}
export const liveRouterCalls = () => forbiddenCalls(LIVE_ROUTER_PORT);

// fetch, http and net all connect through this method. Its first argument is a port, the options, or a list
// that starts with the options.
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const port = first !== null && typeof first === "object" ? first.port : first;
  if (!isForbidden(port)) return connect.apply(this, args);
  fs.appendFileSync(env.GC_TEST_FORBIDDEN_LOG, `${port} ${process.argv.slice(1).join(" ")}\n`);
  const err = Object.assign(new Error(`a test tried to reach port ${port}`), { code: "ERR_TEST_FORBIDDEN_PORT" });
  process.nextTick(() => this.destroy(err));
  return this;
};

// What a child process needs from this file, on top of the environment the test gives it.
function guardEnv(given) {
  const own = `--import=${import.meta.url}`;
  const nodeOptions = given.NODE_OPTIONS || "";
  return {
    GC_FREEROUTER_PORT: env.GC_FREEROUTER_PORT,
    ...given,
    GC_TEST_FORBIDDEN_PORTS: env.GC_TEST_FORBIDDEN_PORTS,
    GC_TEST_FORBIDDEN_LOG: env.GC_TEST_FORBIDDEN_LOG,
    NODE_OPTIONS: nodeOptions.includes(own) ? nodeOptions : `${nodeOptions} ${own}`.trim(),
  };
}

// spawn, exec, execFile and fork all end here.
const spawnAsync = childProcess.ChildProcess.prototype.spawn;
childProcess.ChildProcess.prototype.spawn = function guardedSpawn(options) {
  const given = Object.fromEntries((options.envPairs || []).map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]));
  return spawnAsync.call(this, { ...options, envPairs: Object.entries(guardEnv(given)).map(([k, v]) => `${k}=${v}`) });
};
// (file, args?, options?) or (command, options?)
for (const name of ["spawnSync", "execFileSync", "execSync"]) {
  const real = childProcess[name];
  childProcess[name] = (file, ...rest) => {
    const args = Array.isArray(rest[0]) ? [rest[0]] : [];
    const options = rest[args.length] || {};
    return real(file, ...args, { ...options, env: guardEnv(options.env || env) });
  };
}
syncBuiltinESMExports();
