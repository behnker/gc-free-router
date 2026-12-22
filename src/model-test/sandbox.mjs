// The box that every program touching model-written code runs in: the Node sandbox
// of the Test stage and the wasm check, tsc, esbuild and cargo. It needs no root.
//
// - its own user, PID, mount and network namespace (unshare): it can signal no process
//   outside it, it has no network at all, and when the runner kills it, or is killed
//   itself (--pdeathsig), every process in it dies with it;
// - the user's files are hidden: /home, /tmp, /var/tmp, /dev/shm, /root and /mnt are
//   empty in the box, and only the folders it is given are put back, the project
//   read-write and the toolchain read-only;
// - /run is empty too: the sockets of the host's services (D-Bus, snapd, WSL) are there,
//   and a network namespace does not keep a program from a socket that is a file;
// - no capability (setpriv), so it cannot undo those mounts, and no new privileges;
// - limits (prlimit) on memory, CPU time, processes, file size and open files;
// - the environment is only what the caller passes: no token, no key, no GC_* variable.
import fs from "node:fs";
import { spawnSync } from "node:child_process";

// The first line on the error output of a box, written once the box is made and before the
// program starts. Without it the program never ran, whatever the exit code says.
export const BOX_READY = "gcbox: ready";

const HIDE = ["/home", "/tmp", "/var/tmp", "/run", "/dev/shm", "/root", "/srv", "/media"];

// Runs in the new namespaces as root of that user namespace. Arguments: the folder to
// start in, the number of kept folders, then for each its path and ro|rw, then the
// command. /mnt is first a place to hold the kept folders while the rest is hidden,
// and is covered again at the end, so the Windows drives of WSL stay hidden too.
const SETUP = `set -e
cwd=$1; n=$2; shift 2
mount -t tmpfs -o mode=755,size=1m gcbox /mnt
i=0; kept=""
while [ "$i" -lt "$n" ]; do
  mkdir -p "/mnt/k$i"
  mount --rbind "$1" "/mnt/k$i"
  kept="$kept$i $2 $1
"
  shift 2; i=$((i+1))
done
for h in ${HIDE.join(" ")}; do
  if [ -d "$h" ]; then mount -t tmpfs -o mode=755,size=256m gcbox "$h"; fi
done
printf '%s' "$kept" | while read -r i mode p; do
  [ -n "$p" ] || continue
  mkdir -p "$p"
  mount --rbind "/mnt/k$i" "$p"
  if [ "$mode" = ro ]; then mount -o remount,bind,ro "$p"; fi
done
mount -t tmpfs -o mode=755,size=1m gcbox /mnt
cd "$cwd"
echo "${BOX_READY}" >&2
exec "$@"`;

export const DEFAULT_LIMITS = { memoryBytes: 2 * 1024 ** 3, cpuSeconds: 300, processes: 256, fileBytes: 256 * 1024 ** 2, openFiles: 1024 };

let available;
// Whether this host lets a user make the namespaces; checked once.
export function boxAvailable() {
  if (available === undefined) {
    if (process.env.GC_MODEL_TEST_NO_BOX === "1") available = false;
    else {
      const [cmd, ...args] = boxArgs(["/bin/true"], { keep: [], cwd: "/" });
      const r = spawnSync(cmd, args, { stdio: "ignore", timeout: 20_000, env: { PATH: "/usr/bin:/bin" } });
      available = r.status === 0;
    }
  }
  return available;
}

// The command line that runs `command` and has the kernel kill it when the runner is
// gone, however the runner ended.
export const endsWithRunner = (command) => ["setpriv", "--pdeathsig", "SIGKILL", "--", ...command];

// The command line that runs `command` (program and arguments) in the box. `keep` is a
// list of { path, write }: folders that stay visible, read-only unless write is set.
// `cwd` must be one of them, or inside one, or a folder that is not hidden.
export function boxArgs(command, { keep = [], cwd, limits = {} } = {}) {
  const L = { ...DEFAULT_LIMITS, ...limits };
  const kept = [];
  for (const k of keep) {
    let real;
    try {
      real = fs.realpathSync(k.path);
    } catch {
      continue;
    }
    if (/[\n\r]/.test(real)) throw new Error(`a folder for the box has a line break in its name: ${JSON.stringify(real)}`);
    if (!kept.some((x) => x.path === real)) kept.push({ path: real, write: Boolean(k.write) });
  }
  return [
    // the kernel kills unshare when the runner is gone, however it ended; --kill-child
    // then takes the whole PID namespace with it
    ...endsWithRunner(["unshare", "--user", "--map-root-user", "--pid", "--fork", "--kill-child", "--mount", "--mount-proc", "--net", "--"]),
    "/bin/sh", "-c", SETUP, "gcbox", cwd || "/", String(kept.length), ...kept.flatMap((k) => [k.path, k.write ? "rw" : "ro"]),
    "setpriv", "--no-new-privs", "--bounding-set=-all", "--inh-caps=-all", "--",
    "prlimit", `--data=${L.memoryBytes}`, `--cpu=${L.cpuSeconds}`, `--nproc=${L.processes}`, `--fsize=${L.fileBytes}`, `--nofile=${L.openFiles}`, "--",
    ...command,
  ];
}

// The environment a tool gets: a plain PATH, a HOME of its own, a C locale, and what
// the caller adds. Nothing from the runner's own environment.
export function plainEnv(home, extra = {}) {
  return { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: home, LANG: "C.UTF-8", NO_COLOR: "1", ...extra };
}
