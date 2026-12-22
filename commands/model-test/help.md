Model test set, part 1: runner, capability check and the Self-guide, Research, Analyse, Decide and Press release stages.

Usage:
  gc freerouter model-test run --models <compositeId[,compositeId...]> [--stages probes,selfguide,research,analyse,decide,press] [--out DIR] [--resume RUN_ID] [--max-requests-per-model 30] [--json]
  gc freerouter model-test report --run RUN_ID [--judge-scores FILE] [--out DIR]
  gc freerouter model-test fetch-sources --run RUN_ID [--out DIR]

Flags:
  --models <ids>           Comma-separated composite ids (e.g. google/gemini-3.1-flash-lite). Must be free (cost 0) models.
  --stages <list>          Subset of probes,selfguide,research,analyse,decide,press (default: all).
  --out DIR                Output folder (default ~/.local/share/gc-free-router/model-tests/<run-id>/). Never inside the repository.
  --resume RUN_ID          Go on with a run, or start one with this name. Stages with a score are skipped, failed stages are tried again.
  --max-requests-per-model N
                           Hard cap on requests per model per run, over all sessions, retries included (default 30).
  --json                   Print the results as JSON (the plan goes to stderr).
  --judge-scores FILE      JSON with the judge's answers, by the codes of the judge packet.

Before the first request the command shows the planned requests and tokens for each model and the cap.

Exit code of run: 0 when the run went through, also with failed stages; 1 when the router does not answer or none of the requests got an answer (an error message is an answer, an empty reply is not); 2 for wrong input, also a wrong GC_FREEROUTER_PORT.

A score is given only for a finished answer from exactly the model and provider that were asked for. An answer that breaks off, is cut off at the token limit, comes from a cache or from another model is shown as failed, with the reason, and never as 0 points.

report writes results.json, summary.md, judge-packet.md and judge-key.json into the run folder. The packet shows the answers under random codes with the model names removed. Do not give judge-key.json to the judge. Whether question 1 of the self-guide was answered with a prompt or with a finished guide is left to the judge: until the judge's scores are read in, those 10 points count neither for nor against a model.

The runner talks only to the local router (POST /v1/chat/completions) with the fixed inputs from model-tests/fixtures/ and never reads API keys.
