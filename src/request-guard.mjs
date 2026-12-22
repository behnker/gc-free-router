// src/request-guard.mjs — Which callers may read and change what on the router (gfr-1cc, gfr-9c6)
//
// The router listens on loopback, but every page open in the operator's browser can send requests there too.
// Every route is closed to other web sites, so a new route starts out protected. No answer carries a CORS header.
import net from "node:net";

// What an OpenAI-compatible client calls. Programs may also use a host name here, such as host.docker.internal.
const CLIENT_ROUTES = new Set(["/v1/chat/completions", "/chat/completions", "/v1/models", "/models"]);

// A link on another site may open the router's page. Opening any other address could start a costly read.
const PAGE_ROUTES = new Set(["/", "/v1"]);

export const LOCAL_CALLER_HEADER = "x-gc-local-admin";

export function isLoopbackCaller(req) {
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket?.remoteAddress);
}

// DNS rebinding: a site points its own name at 127.0.0.1, and the browser then takes the router for that site.
// It needs a name, so localhost and plain IP addresses are safe and every other name is refused.
// 0.0.0.0, [::] and [::ffff:127.0.0.1] reach this machine too, but there browsers send no Sec-Fetch-Site (gfr-6eg).
function isSafeHost(host) {
  const name = String(host || "").toLowerCase().replace(/:\d+$/, "");
  if (name === "localhost") return true;
  if (net.isIPv4(name)) return name !== "0.0.0.0";
  if (!name.startsWith("[") || !name.endsWith("]") || !net.isIPv6(name.slice(1, -1)) || !URL.canParse(`http://${name}`)) return false;
  const short = new URL(`http://${name}`).hostname; // "[0:0:0:0:0:ffff:7f00:1]" is "[::ffff:7f00:1]" too
  return short !== "[::]" && !short.startsWith("[::ffff:");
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

// Browsers send Origin with every POST, and Sec-Fetch-Site with every request to 127.0.0.1 or localhost; programs send neither.
// A site that points its own name at this machine matches its own Origin, so the host has to be safe as well.
function isFromOtherSite({ headers }) {
  const { host, origin } = headers;
  const site = headers["sec-fetch-site"];
  if (origin !== undefined && !(isSafeHost(host) && origin === `http://${host.toLowerCase()}`)) return true;
  return site !== undefined && site !== "same-origin" && site !== "none"; // "none": typed in or a bookmark
}

// Why this request is refused, or null. `ownCheck` is for a route that applies a stricter check of its own to changes.
export function refuseRequest(req, pathname, { ownCheck = false } = {}) {
  const isClientRoute = CLIENT_ROUTES.has(pathname);
  if (!isClientRoute && !isSafeHost(req.headers.host)) {
    return {
      code: "forbidden_host",
      message: "Open the router as http://127.0.0.1:<port> or http://localhost:<port>. Other host names, 0.0.0.0 and [::] are refused, because a web site can use them to reach this machine.",
    };
  }
  const reads = req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS";
  if (reads || isClientRoute) {
    // Without text/html in Accept, /v1 answers with the status, which can start a costly read.
    const opensPage =
      PAGE_ROUTES.has(pathname) &&
      req.headers["sec-fetch-mode"] === "navigate" &&
      String(req.headers.accept || "").includes("text/html");
    if (opensPage || !isFromOtherSite(req)) return null;
    return {
      code: "forbidden_origin",
      message: "Web pages of other sites cannot use the router. Call it from a program, or open its own page.",
    };
  }
  if (ownCheck || isOwnPageOrProgram(req)) return null;
  return {
    code: "forbidden_admin_origin",
    message: "Changes are accepted only from the router's own page or from a program on this machine that sends X-GC-Local-Admin: 1.",
  };
}
