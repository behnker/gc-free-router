Set what a Gas City project may use: free models, a subscription or paid APIs, whether providers may train on its data, and which models it tries first or never uses.

Usage:
  gc freerouter project-policy list [--json]
  gc freerouter project-policy set <project> [options]
  gc freerouter project-policy remove <project>

`set` changes only the options you name. Everything else about the project stays as it is.

What the project may use:
  --mode <optimum-mix|free-only|subscription-only|paid-api-only>   (a new project starts with optimum-mix)
  --sub <agy|claude|codex>
  --no-train       providers that train on data are never used
  --allow-train    undoes --no-train

Which models (each written as provider/model, as `gc freerouter models` lists them; commas between several):
  --prefer <models>    try these first, in this order. A model that is out of allowance, resting after an error or too small for the request is passed over; so is one whose provider gave no answer in time in the last 5 minutes, while others can answer.
  --avoid <models>     never use these for this project
  --min-tier <level>   smallest level allowed: fast (any), standard (no small models), frontier (top models only). A paid model that is not in the catalogue has no known level: standard and frontier refuse it.
  --strict             stop with an error when none of the preferred models can answer. A paid request may then not have the fields models or preset, with which OpenRouter could answer with another model.
  --fallback           undoes --strict: use the best other model that --avoid and --min-tier allow (this is the default)

`none` clears --prefer, --avoid or --min-tier.

What preferences cannot do:
  - Use a provider that trains on data in a --no-train project. Such a preference is refused.
  - Unlock paid models. Only a project with the mode paid-api-only can prefer one.
  - Change a request that names one exact model: it gets that model or an error. A model that --avoid or --min-tier rules out is refused there too.

Every request with preferences records what was asked for, what answered and why: in `gc freerouter audit --json`, in the response headers x-gc-asked-for and x-gc-why, and on the Traffic page.

One request can differ from its project with these headers: x-gc-prefer, x-gc-avoid, x-gc-min-tier, x-gc-strict (true or false). x-gc-avoid adds to the project's list, and x-gc-min-tier can only raise the level.

Examples:
  gc freerouter project-policy set Gas_City_Tutor --mode free-only
  gc freerouter project-policy set client-vault --mode subscription-only --sub claude --no-train
  gc freerouter project-policy set my-shop --prefer nvidia/nvidia/nemotron-3-ultra-550b-a55b,nvidia/moonshotai/kimi-k3.1-pro --avoid nvidia/thinkingmachines/inkling-2-mini --min-tier standard
  gc freerouter project-policy set my-shop --prefer none
  gc freerouter project-policy list
