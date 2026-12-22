// src/discovery.mjs — Live Upstream /models Discovery & Retired-Model Guard
// Queries configured providers' /models catalogs so retired upstream IDs are proactively skipped
// and newly launched free/paid models are surfaced for catalog promotion.
import fs from "node:fs";
import path from "node:path";
import { PROVIDERS, isProviderConfigured, providerApiKey } from "./catalog.mjs";
import { DEFAULT_CONFIG_DIR } from "./env.mjs";

export const DEFAULT_DISCOVERY_FILE =
  process.env.GC_FREEROUTER_DISCOVERY_FILE ||
  path.join(DEFAULT_CONFIG_DIR, "freerouter-discovered-models.json");

function matchesLiveModelId(liveModelIds, modelId) {
  if (!Array.isArray(liveModelIds)) return false;
  const bare = String(modelId || "").replace(/^models\//, "");
  return (
    liveModelIds.includes(modelId) ||
    liveModelIds.includes(bare) ||
    liveModelIds.includes(`models/${bare}`)
  );
}

export class ModelDiscoveryStore {
  constructor(filePath = DEFAULT_DISCOVERY_FILE) {
    this.filePath = filePath;
    this.state = this._load();
  }

  _load() {
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed.providers === "object"
        ? parsed
        : { schema: 1, lastSyncedAt: null, providers: {} };
    } catch {
      return { schema: 1, lastSyncedAt: null, providers: {} };
    }
  }

  save() {
    try {
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const tmp = `${this.filePath}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, this.filePath);
    } catch {
      // non-fatal
    }
  }

  isRetiredUpstream(providerId, modelId) {
    const entry = this.state.providers[providerId];
    if (!entry || !Array.isArray(entry.liveModelIds) || entry.liveModelIds.length === 0) {
      return false;
    }
    return !matchesLiveModelId(entry.liveModelIds, modelId);
  }

  getProviderDiscovery(providerId) {
    return this.state.providers[providerId] || null;
  }

  async syncAll(env = {}, timeoutMs = 4500) {
    const results = {};
    const tasks = Object.values(PROVIDERS).map(async (provider) => {
      const cfg = isProviderConfigured(provider, env);
      if (!cfg.configured) {
        results[provider.id] = {
          providerId: provider.id,
          synced: false,
          reason: "not-configured",
        };
        return;
      }

      const base = provider.buildDirectBaseUrl(env).replace(/\/+$/, "");
      const key = providerApiKey(provider, env);
      const url =
        provider.id === "cloudflare"
          ? `https://api.cloudflare.com/client/v4/accounts/${(env.CLOUDFLARE_ACCOUNT_ID || "").trim()}/ai/models/search?task=Text%20Generation&per_page=100`
          : `${base}/models`;

      if (provider.id === "cloudflare" && env.GC_MOCK_CLOUDFLARE_BASE_URL) {
        results[provider.id] = { providerId: provider.id, synced: false, reason: "mock-url" };
        return;
      }

      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), timeoutMs);
        const headers = {};
        if (key) headers.authorization = `Bearer ${key}`;
        const resp = await fetch(url, { headers, signal: ctrl.signal });
        clearTimeout(t);
        if (!resp.ok) {
          results[provider.id] = {
            providerId: provider.id,
            synced: false,
            httpStatus: resp.status,
          };
          return;
        }
        const json = await resp.json();
        let liveIds = [];
        if (Array.isArray(json.data)) {
          liveIds = json.data
            .map((m) => m.id || m.name)
            .filter(Boolean);
        } else if (Array.isArray(json.result)) {
          liveIds = json.result
            .map((m) => m.name || m.id)
            .filter(Boolean);
        }

        if (liveIds.length > 0) {
          const catalogIds = provider.models.map((m) => m.id);
          const verifiedCatalogIds = catalogIds.filter((id) => matchesLiveModelId(liveIds, id));
          const retiredCatalogIds = catalogIds.filter((id) => !matchesLiveModelId(liveIds, id));
          const additionalUpstreamCandidates = liveIds
            .filter((id) => !catalogIds.some((cid) => matchesLiveModelId([id], cid)))
            .slice(0, 25);

          const snap = {
            syncedAt: new Date().toISOString(),
            totalUpstreamModels: liveIds.length,
            verifiedCatalogIds,
            retiredCatalogIds,
            additionalUpstreamCandidates,
            liveModelIds: liveIds,
          };
          this.state.providers[provider.id] = snap;
          results[provider.id] = {
            providerId: provider.id,
            synced: true,
            totalUpstreamModels: liveIds.length,
            verifiedCatalogIds,
            retiredCatalogIds,
            sampleNewCandidates: additionalUpstreamCandidates.slice(0, 8),
          };
        } else {
          results[provider.id] = {
            providerId: provider.id,
            synced: false,
            reason: "empty-list",
          };
        }
      } catch (err) {
        results[provider.id] = {
          providerId: provider.id,
          synced: false,
          error: err.message,
        };
      }
    });

    await Promise.all(tasks);
    this.state.lastSyncedAt = new Date().toISOString();
    this.save();
    return {
      syncedAt: this.state.lastSyncedAt,
      results,
    };
  }
}
