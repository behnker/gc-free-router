# gfr-8a4 Stage 1: Free Router cockpit mockups

Static mockups of the slimmed-down cockpit for the operator to approve before anything is built.

- `index.html`: the page map (4 pages + More, what each answers, its main action, its data, which old tab it replaces).
- `overview.html`, `traffic.html`, `models.html`, `providers.html`, `more.html`: the pages.
- `screenshots/<page>-<width>.jpg`: full-page captures at 1920, 1366x768, 1280x800, 900 and 480,
  served with City Hall's strict CSP. No console errors and no failed requests at any size.
- `build-mockups.mjs`: writes the HTML. `node docs/mockups/gfr-8a4/build-mockups.mjs`.

Open a page straight from disk, or serve the repository root and browse to `/docs/mockups/gfr-8a4/`.
The pages load `public/gcds/` (GCDS 1.0.0; 1.1.0 changes no class, token or icon).

Every number comes from one snapshot of this machine at 21 Dec 2026, 23:33 UTC: the quota ledger,
the audit log, `gc-free-router status --json` and the model test `pilot-2026-12-19`. A number that is
not recorded anywhere is shown as "not known".

Placeholders for GCDS 1.2.0 (gds-qrt): `.fr-plate` stands in for `.gc-plate` and `.fr-character`
for `.gc-character`. Deacon, Boot and Dogs use stand-in glyphs in a dashed ring.

Corrected on 22 Dec 2026, after approval: the Cloudflare texts blamed the key. The key and the account are fine;
the catalogue offers only models that cannot be used (gfr-0yl). The HTML is rebuilt; `screenshots/` still shows the old texts.

## Stage 2: the built pages

`stage-2/<page>-<width>.jpg` shows the real cockpit at the same five widths, on a copy of this machine's data from
22 Dec 2026, after the first review. Plates and crew characters are the GCDS 1.2.0 components `.gc-plate` and
`.gc-character`; the stand-ins used before that release are gone.

Last round, 22 Dec 2026: `providers-*` and `models-*` are new, on a fresh copy of the data. Three states were set up by hand on
that copy: `providers-waits-*` (resting models and one out of service at NVIDIA and Groq are made up; OVHcloud's are real),
`models-may-train-*` (a picked model that may train on data: plain button) and `models-withdrawn-1280` (the offered model started
to rest while the page was open). The other pages did not change.
