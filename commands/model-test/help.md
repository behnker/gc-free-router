Model test set: runner, capability check, the text stages Self-guide, Research, Analyse, Decide and Press release, the making stages Design, Build, Test and Release video, and a chained run (showcase page, promo video) on each model's own answers.

Usage:
  gc freerouter model-test run --models <compositeId[,compositeId...]> [--stages probes,selfguide,research,analyse,decide,press,design,build,test,video,showcase,promo] [--out DIR] [--resume RUN_ID] [--max-requests-per-model 30] [--json]
  gc freerouter model-test recheck --run RUN_ID [--models <compositeId[,compositeId...]>] [--stages LIST] [--out DIR] [--json]
  gc freerouter model-test report --run RUN_ID [--judge-scores FILE] [--out DIR]
  gc freerouter model-test fetch-sources --run RUN_ID [--out DIR]

Flags:
  --models <ids>           Comma-separated composite ids (e.g. google/gemini-3.1-flash-lite). Must be free (cost 0) models.
  --stages <list>          Subset of probes,selfguide,research,analyse,decide,press,design,build,test,video,showcase,promo (default: all).
  --out DIR                Output folder (default ~/.local/share/gc-free-router/model-tests/<run-id>/). Never inside the repository.
  --resume RUN_ID          Go on with a run, or start one with this name. Stages with a score are skipped, failed stages are tried again.
  --max-requests-per-model N
                           Hard cap on requests per model per run, over all sessions, retries included (default 30).
  --json                   Print the results as JSON (the plan goes to stderr).
  --judge-scores FILE      JSON with the judge's answers, by the codes of the judge packet.

Before the first request the command shows the planned requests and tokens for each model and the cap.

Exit code of run: 0 when the run went through, also with failed stages; 1 when the router does not answer or none of the requests got an answer (an error message is an answer, an empty reply is not); 2 for wrong input, also a wrong GC_FREEROUTER_PORT.

A score is given only for a finished answer from exactly the model and provider that were asked for. An answer that breaks off, is cut off at the token limit, comes from a cache or from another model is shown as failed, with the reason, and never as 0 points.

recheck checks the saved answers of a run again with today's checks and fixtures. It sends nothing. Use it when the plan of a resumed run names scores of an older fixture revision. The promo is checked first, on the material it was made from; when the record of its request is gone, its score stays. When a check cannot be made or is broken off, the old score stays, with its files. A score that is replaced is kept in the result file (earlier_scores) and shown in the report. Run report afterwards to write the new scores into the report.

report writes results.json, summary.md, judge-packet.md and judge-key.json into the run folder. The packet shows the answers under random codes with the model names removed. The fact ids that the press prompt orders after every sentence ([F2]) are taken out of the press releases in the packet, and the packet says so; the saved answers and the scores keep them. Do not give judge-key.json to the judge. Whether question 1 of the self-guide was answered with a prompt or with a finished guide is left to the judge: until the judge's scores are read in, those 10 points count neither for nor against a model.

Stages:
  design    A page specification in a fixed JSON form. Checked: the form, required sections and states, colour roles and the contrast of every stated pair.
  build     The model fills a prepared project (HTML, TypeScript, React, three.js, a Rust module for WebAssembly). Checked: each layer compiles, the page loads in headless Chrome without console errors or outside requests, accessibility, sizes, the wasm result. The project's packages are installed once per run into <run>/toolchain/, never into the router.
  test      A small module with three planted faults. The model writes tests and a fix. Checked: hidden tests on its fix; its own tests fail on each faulty version and pass on the right one. Model code runs under Node's permission model (its folder only, no network, no child processes).
  video     A storyboard and the scenes as one HTML page, rendered frame by frame in headless Chrome to an MP4 with ffmpeg. Checked: renders, length, motion, text shown, size and contrast read from the pixels, no number outside the material.
  showcase  The build stage on the model's own Self-guide and measured figures (needs a finished selfguide). Checked like build, not scored.
  promo     The video stage on the model's own showcase content and press release (needs finished showcase and press). Checked like video, not scored.

Tools: build and showcase need headless Chrome (~/.cache/hyperframes/chrome, or GC_MODEL_TEST_CHROME) and Rust's cargo with the wasm32-unknown-unknown target (~/.cargo/bin, or GC_MODEL_TEST_CARGO), and npm to install the prepared project once; video and promo need headless Chrome and ffmpeg/ffprobe (/usr/bin, or GC_MODEL_TEST_FFMPEG and GC_MODEL_TEST_FFPROBE). A stage whose tools are missing fails before anything is sent. When a tool breaks while an answer is checked, the answer is kept and checked again on --resume without a new request. A video page that is too slow costs points only on a free host: other programs used at most 10% of the processors while it was slow. If the page's own script did not work most of that time, it is scored only after two more slow checks, and only if the host then renders a known-good page at its normal speed. On a busy host the answer is set aside without a score: resume the run when the computer is quiet.

report also writes one model card per model into cards/<model>/index.html: the measured scores, capabilities, speed and requests beside the model's own Self-guide and Research brief, kept apart, with its showcase screenshot and promo video. The cards use the Gas City Design System (public/gcds) and open from disk with nothing remote.

The runner talks only to the local router (POST /v1/chat/completions) with the fixed inputs from model-tests/fixtures/ and never reads API keys.
