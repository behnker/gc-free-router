# `gc-free-router` — 10-Provider `$0`-Enforced Token Waterfall Pack for Gas City

Zero-dependency local OpenAI-compatible smart waterfall proxy (`127.0.0.1:4010/v1`) and **Gas City PackV2** (`freerouter`) that pools **10 free-tier LLM providers** into self-healing capability rings while strictly guaranteeing **`$0.00` spend**.

Companion showcase & interactive waterfall simulator: **[Gas City Tutor](https://gas-city-tutor.ralph-behnke91.workers.dev)** (`https://github.com/behnker/Gas_City_Tutor`).

> **Updating from 2.3.x: the switch that stops cloud calls is now off until you set it.** Up to 2.3.x the router looked for an offline pin file (`{"offline_pinned": true}`) in fixed places. From 2.4.0 it reads only the files named in `GC_FREEROUTER_OFFLINE_PIN_FILE`. If another program writes such a file for you, set its path in `~/.config/kilo/.env` **before** you update, then check the line `offline-pin` of `gc freerouter doctor`. If you never used such a file, nothing changes.

---

## Why `gc-free-router`?

Multi-agent orchestration in Gas City runs background patrols (**Witness, Deacon, Dogs**) alongside parallel worker legs (**Polecats, Refinery**). Single-vendor free tiers hit RPM/TPD limits, while paid tiers burn subscriptions on routine patrols.

`gc-free-router` sits locally at `http://127.0.0.1:4010/v1` (optionally routing through your free **Cloudflare AI Gateway** `gas-city-gw` for 1-hour edge prompt caching) and provides:

1. **Strict `$0.00` Model Policy Guard:** Any request for an unverified or paid model ID returns `403 PAID_MODEL_BLOCKED` before a network call can occur.
   - **Only harmless request fields go on:** a free call passes on known fields only (`src/request-fields.mjs`). `models`, `plugins`, `web_search_options`, `preset`, tools that are not of type `function` and the suffix `:online` get `400 FIELD_CAN_COST_MONEY` with the field's name. Any other unknown field is left out and named in the header `x-gc-dropped-fields` (also on errors) and in the audit log. OpenRouter and Kilo never get a file (PDF), because reading it can be charged, nor messages in a form that could hide one; of a message and of nested fields such as `response_format` they get the known keys only.
   - **Two account settings are switched off per request:** every free OpenRouter call sends `plugins: [{"id":"web","enabled":false}]`, so that the account's Web Search plugin adds no paid search. It is the only plugin sent: other plugins that a client switches off are left out and named in the header. Leave "Prevent overrides" off for that plugin, or the request cannot do this. Every AI Gateway call sends `cf-aig-no-wholesale: true`, so that Cloudflare credits never pay for Groq or Google.
   - **A free answer that names a cost stops the model,** also when that answer is an error: the cost is booked, `gc freerouter status`, `doctor` and the dashboard warn, and the model is not used again until you run `gc freerouter clear-refusals <provider>/<model>`.
   - **A bad request does not empty a ring:** when two or three providers turn the same request down with a `400`, the client gets that `400` and no model rests.
2. **Cloudflare 9,500-Neuron Watermark:** Workers Free hard-stops at 10,000 Neurons/day, whereas Workers Paid ($5/mo) auto-bills `$0.011 / 1k Neurons` past 10k. `gc-free-router` tracks daily Neurons locally (auto-resetting at `00:00 UTC`) and cuts off Cloudflare Workers AI at **9,500 Neurons/day** (95% watermark). Before each request it reserves the most the request can use (messages and tools at one token per byte, up to the model's context limit, and the full `max_tokens`), and gives back what the answer did not use; a request without an output limit is sent to Cloudflare with `max_tokens: 4096`.
3. **Cloudflare AI Gateway Two-Header Separation:** Cleanly separates `cf-aig-authorization: Bearer <CLOUDFLARE_API_TOKEN>` (gateway auth) from `Authorization: Bearer <PROVIDER_KEY>` (upstream auth).
4. **Instant `429` + `Retry-After` Cooldown Failover (JSON & SSE `stream: true`):** Inspects upstream status before committing response headers so rate-limited providers cool down automatically while the caller receives a seamless stream from the next healthy free provider.
5. **Privacy & Concurrency Guardrails:** `gc-free-private` restricts traffic to `private-safe` endpoints (blocking free tiers that train on prompts), and Z.AI's `maxConcurrency: 1` cap overflows simultaneous requests automatically.

---

## Install into Any Gas City

**You need:** Gas City (`gc`), `bash`, `curl` and Node.js 20 or newer. No npm packages and no other pack. Optional: `systemd --user` keeps the router running after a reboot.

```bash
gc import add https://github.com/behnker/gc-free-router --name freerouter
gc reload
```

Keep `--name freerouter`: it gives you the commands `gc freerouter ...` used everywhere in this guide. Without it, `gc` names them after the repository (`gc gc-free-router ...`), and `gc freerouter` does not exist. The pack's own name, `behnker/freerouter`, does not change the commands.

## Quick Start

```bash
# Works immediately out of the box (0 keys) via OVHcloud's keyless free sandbox!
gc freerouter serve --daemon
gc freerouter status
gc freerouter doctor

# Add free provider keys safely via hidden terminal prompt (~/.config/kilo/.env, chmod 600):
gc freerouter add-key cloudflare   # Verifies Workers AI + AI Gateway & creates gas-city-gw
gc freerouter add-key groq
gc freerouter add-key google
gc freerouter add-key nvidia

# 'status' lists refused models under PROBLEMS TO SOLVE. After you solve one (add-key does this by itself):
gc freerouter clear-refusals cloudflare

# Optional: live Claude usage on the subscriptions page, from Claude Code's own status line (no login file is read):
gc freerouter claude-statusline install    # also: uninstall, status
```

**Optional: a switch that stops cloud calls.** Set `GC_FREEROUTER_OFFLINE_PIN_FILE` in `~/.config/kilo/.env` to the full path of a JSON file that another program writes (several paths are separated by `:`). While one of the files says `{"offline_pinned": true}`, chat requests to cloud providers get HTTP 503 `offline_pinned`; the `gc-local` ring keeps working. A file that is there but cannot be read also stops them; a missing file does not. Not set by default. Write the path in full or with `~/`; `$HOME` is not replaced, and nothing may follow the path on its line. `gc freerouter doctor` shows each file and whether cloud calls are stopped now.

---

## Supported 10 Free-Token Providers

| # | Provider | Env Var | Privacy Tier | Capability Rings | Key Guardrail |
|---|---|---|---|---|---|
| 1 | **Cloudflare Workers AI** | `CLOUDFLARE_API_TOKEN` | `private-safe` | `patrol`, `coding` | 9,500 / 10,000 daily Neuron cap; models that need a paid Cloudflare billing method (`glm-5.3`, `deepseek-v4.1-flash-1214` and others) are refused |
| 2 | **Groq** | `GROQ_API_KEY` | `private-safe` | `coding`, `patrol` | `x-ratelimit-remaining-*` & `Retry-After` |
| 3 | **Google AI Studio** | `GEMINI_API_KEY` | `oss-only` | `coding`, `patrol` | Skipped automatically on `gc-free-private` |
| 4 | **NVIDIA NIM** | `NVIDIA_API_KEY` | `private-safe` | `coding`, `patrol` | ~40 RPM developer pacing |
| 5 | **Z.AI (Zhipu GLM)** | `ZAI_API_KEY` | `oss-only` | `coding`, `patrol` | `maxConcurrency = 1` overflow lock; only the free `glm-4.7-flash` (Z.AI bills `glm-5.3-flash`) |
| 6 | **Kilo AI** | `KILO_API_KEY` | `oss-only` | `coding`, `patrol` | Locked to `:free` `$0` allowlist |
| 7 | **OpenCode Console** | `OPENCODE_API_KEY` | `oss-only` | `coding`, `patrol` | Locked to `$0` catalog models |
| 8 | **TokenRouter** | `TOKENROUTER_API_KEY` | `oss-only` | `coding`, `patrol` | Locked to `-free` `$0` models |
| 9 | **BlockRun** | `BLOCKRUN_API_KEY` | `oss-only` | `coding`, `patrol` | Paid `x402` routes disabled |
| 10 | **OVHcloud AI Endpoints** | none *(a key is never used)* | `private-safe` | `coding`, `patrol` | Always called without a key: OVHcloud bills requests made with one |

---

## Virtual Smart Model IDs & Quality-Tolerance Gates (`v2.4.0`)

- `gc-free-coding` *(alias: `auto`)* — Heavy coding & review waterfall for Polecats and Refinery (`$0.00`)
- `gc-free-patrol` — Ultra-fast, low-Neuron waterfall for Witness, Deacon, and Dogs (`$0.00`)
- `gc-free-private` — Proprietary-code waterfall restricted strictly to `trainsOnData: false` (`NO (Zero-Train)`) providers (`$0.00`)
- `gc-critical` — Enforces **`Critical (τ = 0)`** no-downgrade quality gate: admits only `criticalEligible: true` frontier / `≥70B` / `120B` models and returns `503 CRITICAL_QUALITY_GATE_EXHAUSTED` rather than silently downgrading to a small/flash model (`$0.00`)
- `gc-paid-budget` — Opt-in budgeted OpenRouter tier (locked at `$0.00` until enabled via `gc freerouter set-budget <usd>`)

Pass a quality-loss tolerance class on any call via `x-gc-tolerance: critical|strict|moderate|lenient` or `Authorization: Bearer gcctx|project=<rig>|job=<bead>|tolerance=critical`. Every audited call and `/v1/recommend` verdict includes a plain-English `rationale` plus `provider-forge` `formulaMetadata` (`gc.run_target`, `gc.provider`, `gc.model`, `gc.tolerance`) and a ready-to-paste `gc bd update <bead-id> --set-metadata ...` command.

### Model preferences: try first, never use, minimum level

A project can say which models it wants. One command, or the Project policy tool on the More page:

```bash
gc freerouter project-policy set my-shop \
  --prefer nvidia/nvidia/nemotron-3-ultra-550b-a55b,nvidia/moonshotai/kimi-k3.1-pro \
  --avoid nvidia/thinkingmachines/inkling-2-mini \
  --min-tier standard
```

- **Try first (`--prefer`):** in the order given. A model is passed over while it is out of allowance, resting after an error or too small for the request, and for 5 minutes after its provider let requests run out of time, if others can answer.
- **Never use (`--avoid`)** and **minimum level (`--min-tier fast|standard|frontier`):** always kept, also for a model picked for a crew role and for one a request asks for by name. A paid model that is not in the catalogue has no known level, so `standard` and `frontier` refuse it.
- **Otherwise the best other model** that these rules allow answers, spread as usual. With `--strict` the router stops with `503 PREFERRED_MODEL_UNAVAILABLE` instead.
- **You see what happened:** the audit entry, the headers `x-gc-asked-for` and `x-gc-why`, and the Traffic page say for example "Asked for gpt-oss-120b, served by glm-5.3:free, because gpt-oss-120b was out of allowance."
- **One request can differ** with the headers `x-gc-prefer`, `x-gc-avoid`, `x-gc-min-tier` and `x-gc-strict`. They can make Avoid and the minimum level stricter, never looser.

Preferences never beat the privacy rule or the $0 rule: a private project cannot prefer a model that trains on data, and only a `paid-api-only` project can prefer a paid model. Without preferences the router chooses as before.

`project-policy set` changes only the options you name. (Before, leaving out `--no-train` or `--mode` reset them; use `--allow-train` to turn no-train off.)

`gc freerouter recommend` leaves out models that cannot take the request: the usual size for the role, or the one you give with `--prompt-tokens`.

### Answers that are not whole

An answer is whole when it has a `finish_reason` or `[DONE]`, or when it is one complete JSON text with an answer in it. Otherwise the caller can tell, and the audit entry is not `ok`:

| The provider's answer | The caller gets | Audit `errorCode` |
|---|---|---|
| Has text, then ends without an end marker | The text, then a part with `finish_reason: "length"` and no `[DONE]` | `UPSTREAM_END_MISSING` |
| The same, but the arguments of a tool call in it are not whole JSON | The answer, then an error part, so that no client runs the cut call | `UPSTREAM_END_MISSING` |
| Has an error in it, or is a JSON text with `choices: []` | That answer with HTTP 200; no other model is asked | `UPSTREAM_ERROR_IN_ANSWER` |
| Is cut, or ends in the middle of a line | A broken connection (a reset for HTTP/1.0) | `UPSTREAM_STREAM_CUT` |
| Is half a JSON text | HTTP 502 | `UPSTREAM_BODY_CUT` |
| Is empty, and nothing was passed on yet | The answer of the next model | the next model's own entry, with `empty-answer` in its trail |

A provider that never sends an end marker stays in use: `length` only says that its answer may be incomplete. An answer with only an error rests no model, because the request may be at fault. A paid try is booked in each case, at the cost that the provider names, or else at an estimate.

### Audit counts over a time window

`GET /v1/audit` counts the router's audited requests, filtered by `project`, `job`, `provider`, `model`, `tier`, `tolerance` and `trainsOnData`.

- Pass `hours=24` (or `since=<ISO time or epoch ms>`) to count a whole time window. The router then reads back as far as the window needs, through the rotated `freerouter-audit.jsonl.1` too, however many requests that is.
- Without a window it reads only the latest 5000 records (across rotation), as before.
- Every response has a `coverage` object. `coverage.complete` is `false` when the count may be missing records, and `coverage.reason` says why: `scan_limit` (no window was given and older records were not read) or `rotated` (the log keeps one rotated file, and records of the window older than it are gone). `coverage.note` says the same in one plain sentence, and names damaged lines (`coverage.skippedLines`) that could not be counted; it is `null` when there is nothing to say.
- `totalMatched` is the count; `entries` holds at most `limit` (≤ 1000) of the newest matches.
- A try that cost money, or may have, has its own line in `entries` with `attemptOnly: true`. `attemptLines` counts these lines; `totalMatched` and the `requests` figures do not, but the cost and token sums include them.
- A bad `hours` or `since` (also a time before 2020 or after tomorrow, such as seconds in place of milliseconds), or both at once, returns `400` with code `invalid_audit_window`.

The CLI takes the same window: `node src/cli.mjs audit --hours 24 --project <rig>`.

### The cockpit

Open `http://127.0.0.1:4010/` in any browser. Four pages answer one question each:

| Page | Answers |
|---|---|
| **Overview** | Where is my traffic going, and is it healthy? Includes up to three ways to use more free quota. |
| **Traffic** | Where did requests go, and why were other models skipped? |
| **Models** | Which model should do which job? One click puts a free model first for a crew role. |
| **Providers** | Which providers can I use, and how much is left today? Sync model lists and refresh quotas here. |

**More** holds the other tools: activity packs, Dream Team, snippets for use outside Gas City, project policy, job advisor, model guide, subscriptions and the request log.

Every number comes from the audit log, the quota ledger, the catalogue and this machine's model tests. A number that is not recorded reads "not known".

The Models page calls a model better only when it beat the model used now on tests both took, even comparing its worst run with the other's best. It must also be free to try now, fit the job's requests and not train on your data. Results that differ between runs show their range. Provisional results, measured before a test's scoring was corrected, are shown but never count. The gold button is only for a model that doesn't train on your data; one the page offered, on Overview too, goes away when it is no longer recommended.

A free model that the router stopped because an answer cost money is never recommended and can't be picked. The top bar warns on every page, and its provider's tile says how much it cost, when, and the `gc freerouter clear-refusals` command that brings it back.

The Providers page gives every resting model its own wait and reason (rests under a minute only in the tile's model list), and names the models a provider has taken out of service. One model's wait is never shown as the provider's.

- `GET /v1/cockpit`: the data behind the four pages.
- `GET /v1/role-models`, `POST /v1/role-models` with `{"role":"boot","model":"<provider>/<model>"}`, `DELETE /v1/role-models?role=boot`: the free model to try first for a role (`mayor`, `builders`, `reviewers`, `watchers`, `deacon`, `boot`, `dogs`). Changes need `X-GC-Local-Admin: 1` and come only from the router's own page or a program on this machine; anything else gets 403. It applies to `gc-free-coding`, `gc-free-patrol`, their private versions and `gc-critical`, not to `gc-free-dgk` or an exact model. Privacy, quality, cooldown and size checks still apply, and the usual order follows when the model cannot answer. Stored in `~/.config/kilo/freerouter-role-models.json`.

---

## Safe Public Sharing & Zero-Secret Architecture

`gc-free-router` is designed to be shared and cloned safely across teams and GitHub:

1. **Provider Catalog Ships in Code (`src/catalog.mjs`), Keys Live Outside the Repo (`~/.config/kilo/.env`):**
   - Every user who imports or clones `gc-free-router` gets the full 11-provider catalog, active model table, `"Trains on Data?"` badges, and keyless OVHcloud EU fallback immediately — with **zero API keys or personal Cloudflare Account IDs** in the codebase.
   - Each user populates *their own* local `~/.config/kilo/.env` (`chmod 600`) via `gc freerouter add-key <provider>` (which auto-discovers their own Cloudflare Account ID and provisions `gas-city-gw` on their own Cloudflare account).
2. **Never Expose `127.0.0.1:4010` Publicly:**
   - Each user runs `gc freerouter serve --daemon` on their own loopback (`127.0.0.1:4010`) using their own local keys.
   - Other web sites open in your browser cannot use the router: they cannot send chat requests (which would use up your free quota), read the status, audit log or policies, or change anything. They can only link to its page. Programs (Kilo, SDKs, agents, `curl`) are not affected. An OpenAI client that runs inside a web page, or a desktop app that calls the router from its window (Electron), does not work with the router.
   - Changes need the router's own page, or a program on this machine that sends `X-GC-Local-Admin: 1`.
3. **Mechanical Secret-Leak Protection:**
   - Install the bundled pre-commit guard (`cp scripts/pre-commit-secret-guard.sh .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit`), and `npm test` (`gc freerouter test`) scans all tracked files on every run to guarantee zero leaked keys.
