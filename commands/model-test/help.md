Model test set, part 1: runner, capability check and the Self-guide, Research, Analyse, Decide and Press stages.

Usage:
  gc freerouter model-test run --models <compositeId[,compositeId...]> [--stages probes,selfguide,research,analyse,decide,press] [--out DIR] [--resume RUN_ID] [--max-requests-per-model 30] [--json]
  gc freerouter model-test report --run RUN_ID [--judge-scores FILE] [--out DIR]
  gc freerouter model-test fetch-sources --run RUN_ID [--out DIR]

Flags:
  --models <ids>           Comma-separated composite ids (e.g. google/gemini-3.1-flash-lite). Must be free (cost 0) models.
  --stages <list>          Subset of probes,selfguide,research,analyse,decide,press (default: all).
  --out DIR                Output folder (default ~/.local/share/gc-free-router/model-tests/<run-id>/)
  --resume RUN_ID          Resume a run; stages with a recorded result are skipped.
  --max-requests-per-model N
                          Hard cap on requests per model per run, retries included (default 30).
  --json                   Print run summary as JSON

The runner talks only to the local router (POST /v1/chat/completions) with the fixed inputs from model-tests/fixtures/ and never reads API keys.
