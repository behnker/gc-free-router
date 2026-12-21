// src/refusal.mjs — Read why a provider refused a request (HTTP 401, 402, 403, 404) without leaking secrets.
//
// The provider's own error code and a short message are kept, so the failover trail, the audit log,
// `gc freerouter status` and `doctor` can say why a model is refused. No key, token, account id or
// e-mail address is kept, and the message is cut to MAX_MESSAGE_CHARS of printable ASCII.
//
// Cloudflare codes below come from a web search and are not confirmed by Cloudflare: every kind is also
// recognised from the message text, so a different code with the same message is read the same way.

export const REFUSAL_STATUSES = new Set([401, 402, 403, 404]);
export const MAX_MESSAGE_CHARS = 160;
// A refusal that needs action is shown until the model answers again, or for this long after it was last seen.
export const REFUSAL_MEMORY_MS = 7 * 24 * 60 * 60 * 1000;

const CF_CODE_KINDS = {
  10000: "permission", // Authentication error
  9109: "permission", // Invalid access token / not allowed
  5016: "terms-not-accepted",
  5018: "model-not-available",
  5007: "model-not-available", // No such model
  5035: "paid-plan-required",
};

const KEY_PATTERNS = [
  /\bBearer\s+[^\s"',;()]+/gi,
  /\b(?:sk-or-v1-|sk-or-|sk-ant-|sk-|gsk_|cfut_|nvapi-|xai-|hf_|AIzaSy)[A-Za-z0-9_\-.]{4,}/g,
];

function redactSecrets(text, env = {}) {
  let out = String(text);
  // Exact values the router knows: every key, token and account or gateway id in the environment.
  for (const [name, value] of Object.entries(env || {})) {
    if (!/(KEY|TOKEN|SECRET|ACCOUNT_ID|GATEWAY_ID|PASSWORD)$/i.test(name)) continue;
    const v = String(value || "").trim();
    if (v.length < 6) continue;
    out = out.split(v).join("[redacted]");
  }
  for (const re of KEY_PATTERNS) out = out.replace(re, "[redacted]");
  out = out
    .replace(/\baccounts\/[^/\s"']+/gi, "accounts/[id]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/\b[0-9a-f]{32}\b/gi, "[id]")
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[redacted]");
  return out;
}

function toPrintableAscii(text) {
  return String(text)
    .replace(/[—–]/g, "-")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\x20-\x7E]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function sanitizeRefusalMessage(text, env = {}) {
  let out = toPrintableAscii(redactSecrets(text || "", env));
  if (out.length > MAX_MESSAGE_CHARS) out = `${out.slice(0, MAX_MESSAGE_CHARS - 3).trimEnd()}...`;
  return out;
}

function sanitizeCode(code) {
  if (code === null || code === undefined || code === "") return null;
  const c = String(code).replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 40);
  return c || null;
}

// Finds { code, message } in the error shapes providers use: Cloudflare's { errors: [...] },
// OpenAI's { error: { code, message } }, Google's { error: { code, status, message } }, plain text or HTML.
export function extractProviderError(bodyText, httpStatus) {
  const raw = String(bodyText || "");
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // not JSON
  }
  if (Array.isArray(parsed)) parsed = parsed[0];
  if (parsed && typeof parsed === "object") {
    const cfErr = Array.isArray(parsed.errors) ? parsed.errors[0] : null;
    if (cfErr && typeof cfErr === "object") {
      return { code: cfErr.code ?? null, message: cfErr.message || "" };
    }
    const e = parsed.error;
    if (typeof e === "string") return { code: parsed.code ?? null, message: e };
    if (e && typeof e === "object") {
      // Google repeats the HTTP status as code: its status word says more.
      const code =
        e.code !== undefined && Number(e.code) !== httpStatus ? e.code : e.status || e.type || e.code;
      return { code: code ?? null, message: e.message || e.detail || "" };
    }
    return {
      code: parsed.code ?? null,
      message: parsed.message || parsed.detail || parsed.msg || "",
    };
  }
  const title = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (title) return { code: null, message: title[1] };
  return { code: null, message: raw.replace(/<[^>]+>/g, " ") };
}

function hintFor(kind, providerId, viaGateway) {
  const cf = providerId === "cloudflare";
  switch (kind) {
    case "permission":
      return cf
        ? `the Cloudflare API token lacks Workers AI permission${
            viaGateway ? " or AI Gateway permission" : ""
          }, or the account id is wrong: make a token with Workers AI (and AI Gateway) access and save it with 'gc freerouter save-cloudflare-key'`
        : `the provider refuses the key: check it, or save a new one with 'gc freerouter add-key ${providerId}'`;
    case "terms-not-accepted":
      return "the model's terms of use were not accepted on this account: accept them once with the provider, then the model can be used";
    case "model-not-available":
      return "this account or key cannot use this model: check the model id and the models the account may use";
    case "paid-plan-required":
      return "the model needs a paid plan: it is left out of the free rings (no paid plan and no paid fallback are used)";
    case "payment-required":
      return "the provider asks for payment or credit: nothing is bought, other providers answer instead";
    case "quota":
      return "a free allowance is used up for now: it ends by itself";
    default:
      return "read the provider's message: the cause is not one the router knows";
  }
}

function classify(status, code, message) {
  const cfKind = CF_CODE_KINDS[Number(code)];
  if (cfKind) return cfKind;
  const m = `${code || ""} ${message || ""}`;
  if (/quota|rate.?limit|too many requests|exhausted|limit exceeded|RESOURCE_EXHAUSTED/i.test(m)) {
    return "quota";
  }
  if (/paid plan|workers paid|paid subscription|upgrade (?:your|to a) (?:plan|paid)|requires? a paid/i.test(m)) {
    return "paid-plan-required";
  }
  if (/terms|agree|licen[cs]e/i.test(m)) return "terms-not-accepted";
  if (/no such model|model.*(?:not found|not available|does not exist|unknown|not supported)|unknown model|NOT_FOUND/i.test(m)) {
    return "model-not-available";
  }
  if (status === 402) return "payment-required";
  if (status === 404) return "model-not-available";
  if (status === 401) return "permission";
  if (/auth|permission|unauthori[sz]ed|forbidden|scope|not allowed|PERMISSION_DENIED|invalid.*(?:key|token)/i.test(m)) {
    return "permission";
  }
  return "refused";
}

// The reason a provider gave for a 401/402/403/404, in a form that is safe to show and to log.
export function describeRefusal({ status, bodyText, env = {}, providerId = "", viaGateway = false }) {
  const { code, message } = extractProviderError(bodyText, status);
  const safeCode = sanitizeCode(code);
  const safeMessage = sanitizeRefusalMessage(message, env);
  const kind = classify(status, safeCode, safeMessage);
  return {
    status,
    code: safeCode,
    message: safeMessage,
    kind,
    // Only a used-up allowance ends by itself; every other refusal stays until someone acts.
    needsAction: kind !== "quota",
    excludeFromFreeRings: kind === "paid-plan-required",
    viaGateway: Boolean(viaGateway),
    hint: hintFor(kind, providerId, viaGateway),
  };
}

// One failover-trail step, for example: http-403(cf-gateway code=5018 kind=model-not-available "No such model")
export function formatRefusalStep(refusal) {
  const parts = [];
  if (refusal.viaGateway) parts.push("cf-gateway");
  if (refusal.code) parts.push(`code=${refusal.code}`);
  parts.push(`kind=${refusal.kind}`);
  const msg = (refusal.message || "").replace(/"/g, "'").replace(/->/g, "-");
  if (msg) parts.push(`"${msg}"`);
  return `http-${refusal.status}(${parts.join(" ")})`;
}
