# Standalone Universal Proxy Guide — FreeRouter Outside Gas City

> **Can FreeRouter work outside of Gas City? Yes.**
> `gc-free-router` is a 100% zero-dependency Node.js (>= 20) local OpenAI-compatible
> HTTP proxy. Gas City (`gc`) is **completely optional** — the same routing engine,
> quality gates, privacy filters, and $0 cost lock work for any OpenAI-compatible
> client on your machine.

---

## 1. Architectural Verdict

- **Zero runtime dependencies.** `package.json` has no `dependencies` or
  `devDependencies`. The entire router, catalog, and cockpit are plain ES modules.
- **Pure Node.js >= 20.** The server is `node:net`-based (`src/server.mjs`). No
  framework, no bundler, no build step.
- **Standard OpenAI-compatible endpoints.** Your existing tools talk to FreeRouter
  as if it were `api.openai.com`:
  - `POST http://127.0.0.1:4010/v1/chat/completions`
  - `GET  http://127.0.0.1:4010/v1/models`
- **Provider keys live outside the repo.** Keys are stored in
  `~/.config/kilo/.env` (chmod 600), never in git.
- **Gas City integration is optional.** `city.toml`, `gc bd` formula metadata, and
  Activity Packs are enhancements layered on top — the core proxy is fully
  standalone.

---

## 2. 60-Second Standalone Quickstart (No Gas City Required)

```bash
git clone https://github.com/behnker/gc-free-router.git && cd gc-free-router

# Add a provider key (hidden input). Pick any of the 11 providers.
./commands/add-key/run.sh nvidia     # or groq, google, cloudflare, openrouter, ...

# Start the local OpenAI-compatible proxy.
node src/server.mjs --port 4010
```

Then point any OpenAI-compatible client at `http://127.0.0.1:4010/v1` and pick a
virtual model:

| Virtual model        | Ring     | Privacy  | Default tolerance | Purpose                                  |
|----------------------|----------|----------|-------------------|------------------------------------------|
| `gc-free-coding`     | `coding` | oss      | moderate          | General coding, tests, refactoring       |
| `gc-free-patrol`     | `patrol` | oss      | moderate          | Frequent health checks, patrols          |
| `gc-free-private`    | `coding` | private  | moderate          | Proprietary repos (zero-train endpoints) |
| `gc-free-private-patrol` | `patrol` | private | moderate      | Private patrol checks                    |
| `gc-free-dgk`        | `dgk`    | private  | moderate          | DGK-specific zero-train ring             |
| `gc-critical`        | `coding` | oss      | **critical**      | ADRs, security reviews (τ=0, never downgraded) |
| `auto`               | `coding` | oss      | moderate          | Alias of `gc-free-coding`                |

### Health check

```bash
curl -s http://127.0.0.1:4010/health
curl -s http://127.0.0.1:4010/v1/models | head -40
```

---

## 3. Copy-Paste Integrations for Popular Tools

### Cursor / Continue.dev / VS Code

Set the OpenAI base URL to the local proxy and use a FreeRouter virtual model.

**Continue.dev (`~/.continue/config.json`)**

```json
{
  "models": [
    {
      "title": "FreeRouter Private",
      "provider": "openai",
      "model": "gc-free-private",
      "apiBase": "http://127.0.0.1:4010/v1",
      "apiKey": "gcctx|project=my-app|job=task-1|tolerance=moderate"
    },
    {
      "title": "FreeRouter Critical",
      "provider": "openai",
      "model": "gc-critical",
      "apiBase": "http://127.0.0.1:4010/v1",
      "apiKey": "gcctx|project=my-app|job=task-1|tolerance=critical"
    }
  ]
}
```

**Cursor / VS Code OpenAI settings**

```
OPENAI_BASE_URL=http://127.0.0.1:4010/v1
OPENAI_API_KEY=gcctx|project=my-app|job=task-1|tolerance=moderate
Model: gc-free-private   (or gc-critical for ADRs / security work)
```

### Aider

```bash
export OPENAI_API_BASE="http://127.0.0.1:4010/v1"
export OPENAI_API_KEY="gcctx|project=my-app|job=task-1|tolerance=critical"
aider --model openai/gc-critical
```

### OpenCode / Kilo CLI

```
OPENAI_BASE_URL=http://127.0.0.1:4010/v1
OPENAI_API_KEY=gcctx|project=my-app|job=task-1
Model: gc-free-coding
```

For Kilo CLI, add an OpenAI-compatible provider in `~/.config/kilo/config.json`:

```json
{
  "providers": {
    "freerouter-local": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "FreeRouter Local",
      "options": {
        "baseURL": "http://127.0.0.1:4010/v1",
        "apiKey": "gcctx|project=my-app|job=task-1|tolerance=critical"
      },
      "models": {
        "gc-critical": { "name": "GC Critical" },
        "gc-free-coding": { "name": "GC Free Coding" },
        "gc-free-private": { "name": "GC Free Private" }
      }
    }
  }
}
```

### Python — `openai` SDK

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://127.0.0.1:4010/v1",
    api_key="gcctx|project=my-app|job=task-1|tolerance=critical",
)

resp = client.chat.completions.create(
    model="gc-critical",
    messages=[{"role": "user", "content": "Write an ADR for the new auth layer."}],
    extra_headers={
        "x-gc-tolerance": "critical",
        "x-gc-project": "my-app",
    },
)
print(resp.choices[0].message.content)
```

### Python — CrewAI / LangChain

```python
from langchain_openai import ChatOpenAI

llm = ChatOpenAI(
    model="gc-free-private",
    base_url="http://127.0.0.1:4010/v1",
    api_key="gcctx|project=proprietary-app|job=refactor|tolerance=strict",
    default_headers={
        "x-gc-tolerance": "strict",
        "x-gc-project": "proprietary-app",
    },
)
print(llm.invoke("Refactor the payment module."))
```

CrewAI accepts the same `ChatOpenAI` instance via `llm=` on agents.

### TypeScript / Node — Vercel AI SDK

```bash
npm install @ai-sdk/openai-compatible ai
```

```ts
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText } from "ai";

const freerouter = createOpenAICompatible({
  name: "freerouter-local",
  baseURL: "http://127.0.0.1:4010/v1",
  apiKey: "gcctx|project=my-app|job=task-1|tolerance=critical",
  headers: {
    "x-gc-tolerance": "critical",
    "x-gc-project": "my-app",
  },
});

const result = await generateText({
  model: freerouter("gc-critical"),
  prompt: "Threat-model the new webhook receiver.",
});
console.log(result.text);
```

### Header & token reference

FreeRouter reads routing context from either headers or a `gcctx|` API-key token:

| Header             | Token field | Purpose                                              |
|--------------------|-------------|------------------------------------------------------|
| `x-gc-tolerance`   | `tolerance` | `critical` / `strict` / `moderate` / `lenient`       |
| `x-gc-project`     | `project`   | Project tag used for budget/privacy policy           |
| `x-gc-job`         | `job`       | Job or bead identifier                               |
| `x-gc-agent`       | `agent`     | Agent/role identifier for audit logs                 |
| `x-gc-task`        | `task`      | Task type for suitability scoring                    |
| `x-gc-prefer`      | (none)      | Models to try first, in order, with commas between them |
| `x-gc-avoid`       | (none)      | Models never to use, added to the project's list     |
| `x-gc-min-tier`    | (none)      | `fast` / `standard` / `frontier`; only raises the project's level |
| `x-gc-strict`      | (none)      | `true`: stop when no preferred model can answer; `false`: use another |

Answers carry `x-gc-asked-for`, and with preferences also `x-gc-why`: what was asked for, what answered and why.

`Authorization: Bearer gcctx|project=my-app|job=task-1|tolerance=critical` and
`api_key="gcctx|project=my-app|job=task-1|tolerance=critical"` are equivalent.

---

## 4. Gas City Pack Mode vs. Standalone Universal Proxy Mode

| Feature | Standalone Proxy | Gas City Pack Mode |
|---|---|---|
| 11-provider $0 waterfall | ✅ | ✅ |
| Critical τ=0 quality gate | ✅ | ✅ |
| Zero-Train privacy shield (`trainsOnData` filter) | ✅ | ✅ |
| `:4010` cockpit (dashboard, audit, policies) | ✅ | ✅ |
| Activity Packs | ✅ | ✅ |
| Dream Team model sharing | ✅ | ✅ |
| `$0` budget lock + `gc-paid-budget` opt-in | ✅ | ✅ |
| `/v1/chat/completions` + `/v1/models` | ✅ | ✅ |
| Live 429/402 cooldown waterfall | ✅ | ✅ |
| Cloudflare 9,500-Neuron watermark | ✅ | ✅ |
| `x-gc-tolerance` / `gcctx\|` token routing | ✅ | ✅ |
| **Optional extras** | — | |
| `city.toml` provider ring binding per rig | — | ✅ |
| `gc bd` formula metadata (`gc.tolerance`, `gc.provider`) | — | ✅ |
| Polecat / Refinery / Witness role routing | — | ✅ |
| Mayor coordination & multi-rig governance | — | ✅ |
| Refinery merge queue integration | — | ✅ |

**Bottom line:** every core routing, privacy, and cost feature works identically
in both modes. Gas City adds orchestration metadata and multi-agent governance on
top of the same standalone proxy.

---

## 5. Troubleshooting

- **HTTP 503 on `gc-critical`:** no frontier/critical-eligible model is currently
  ready. Add another provider key (`./commands/add-key/run.sh groq`) or wait for
  a cooldown reset — the router refuses to silently downgrade a critical request.
- **429 storm stalls:** add more providers to widen the waterfall; the router
  automatically skips providers in live cooldown.
- **Privacy block on proprietary repos:** use `gc-free-private` or
  `x-gc-tolerance: strict` with `requireNoDataTraining=true` in project policy.
- **Port already in use:** `node src/server.mjs --port 4011` and update your
  client's base URL accordingly.
- **Status & audit:** `curl -s http://127.0.0.1:4010/v1/status` and
  `curl -s http://127.0.0.1:4010/v1/audit` show live provider health and recent
  request logs.
- **HTTP 403 `forbidden_host`:** open the page, status and audit as `127.0.0.1`,
  `localhost` or an IP address. `0.0.0.0` and other host names (for example
  `host.docker.internal`) work only for `/v1/models` and `/v1/chat/completions`.
- **HTTP 403 `forbidden_admin_origin`:** a script that changes something (policies,
  model sync, calibration) must run on this machine and send
  `X-GC-Local-Admin: 1`. If the router's own page shows this, reload the page.
- **HTTP 403 `forbidden_origin`:** the request came from a web page of another site,
  or from the window of a desktop app (Electron). An OpenAI client that runs inside a
  web page or an app window cannot use the router; use one that runs as a program
  (Kilo, an SDK in Node or Python, `curl`). To see the status, audit log or accounts,
  open the router's own page.
