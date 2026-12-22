// src/request-guard.mjs — Which callers may read and change what on the router (gfr-1cc)
//
// The router listens on loopback, but every page open in the operator's browser can send requests there too.
// A route is closed to other web sites unless it is in CLIENT_ROUTES, so a new route starts out protected.
import net from "node:net";

// What an OpenAI-compatible client calls. Only these answer any origin: a client that runs in a browser needs it.
const CLIENT_ROUTES = new Set(["/v1/chat/completions", "/chat/completions", "/v1/models", "/models"]);

export const LOCAL_CALLER_HEADER = "x-gc-local-admin";

const CLIENT_CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers":
    "authorization, content-type, x-gc-privacy, x-gc-ring, x-gc-tolerance, x-gc-project, x-gc-rig, x-gc-job, x-gc-bead, x-gc-agent, x-gc-role, x-gc-task",
  "access-control-allow-methods": "GET, POST, OPTIONS",
};

export function corsHeadersFor(pathname) {
  return CLIENT_ROUTES.has(pathname) ? CLIENT_CORS_HEADERS : null;
}

export function isLoopbackCaller(req) {
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket?.remoteAddress);
}

// DNS rebinding: a site points its own name at 127.0.0.1, and the browser then takes the router for that site.
// It needs a name, so localhost and plain IP addresses are safe and every other name is refused.
function isSafeHost(host) {
  const name = String(host || "").toLowerCase().replace(/:\d+$/, "");
  if (name === "localhost" || net.isIPv4(name)) return true;
  return name.startsWith("[") && name.endsWith("]") && net.isIPv6(name.slice(1, -1));
}

function isOwnPageOrProgram(req) {
  const { host, origin } = req.headers;
  const site = req.headers["sec-fetch-site"];
  return (
    isLoopbackCaller(req) &&
    req.headers[LOCAL_CALLER_HEADER] === "1" &&
    (origin === undefined || origin === `http://${host.toLowerCase()}`) &&
    (site === undefined || site === "same-origin")
  );
}

// Why this request is refused, or null. `ownCheck` is for a route that applies a stricter check of its own to changes.
export function refuseRequest(req, pathname, { ownCheck = false } = {}) {
  if (CLIENT_ROUTES.has(pathname)) return null;
  if (!isSafeHost(req.headers.host)) {
    return {
      code: "forbidden_host",
      message: "Open the router as http://127.0.0.1:<port> or http://localhost:<port>. Other host names are refused, because a web site can point its own name at this machine.",
    };
  }
  const reads = req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS";
  if (reads || ownCheck || isOwnPageOrProgram(req)) return null;
  return {
    code: "forbidden_admin_origin",
    message: "Changes are accepted only from the router's own page or from a program on this machine that sends X-GC-Local-Admin: 1.",
  };
}
