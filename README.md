# poc-playwright-sharing-traces-safely

What a Playwright trace, HTML report, HAR file and `storageState` file hold, how to open a trace, and how to scrub secrets with [`tracescrub`](https://github.com/qa-gary-parker/tracescrub) before you share them.

## Results

Suite: a sign-in page and an account page, 4 tests (1 setup test that signs in and saves `storageState`, 3 account tests, one of them with `recordHar`). The app has 4 fake secrets: the password typed into the form, a `session` cookie, a bearer token (login response, `localStorage`, `Authorization` header) and an API key shown on the account page. Counts are every copy of each value, plain or base64, found by `scripts/count.mjs` (`unzip` and a string search, not `tracescrub`).

With `trace: 'on'`:

| Artifact | Password | Session cookie | Bearer token | API key |
|---|---|---|---|---|
| 4 `trace.zip` files | 7 | 27 | 6 | 8 |
| HTML report (`playwright-report/`) | 8 | 27 | 6 | 8 |
| HAR file | 0 | 6 | 1 | 1 |
| `storageState` file | 0 | 1 | 1 | 0 |
| After `tracescrub scrub` (each artifact) | 0 | 0 | 0 | 0 |

- Inside a trace: the password is in the `fill` parameters, the `fill("...")` log line and the input value in the DOM snapshot (`N-trace.trace`, 4), the step title `Fill "..."` (`test.trace`, 2) and the login request body (`resources/`, 1). The cookie and the token are in the request and response headers (`N-trace.network`, 30) and in the `storageState` passed to each new context (`N-trace.trace`, 2); the token is also in the login response body (`resources/`, 1). The API key is in the DOM snapshots (4) and the `/api/me` response bodies (4).
- The HTML report holds the same 4 traces under `data/`, plus the step title `Fill "..."` in `index.html`.
- `tracescrub scrub` with no options removed every text copy in all 4 artifact types (107 findings). Adding `--env` with the 4 variable names removed the same copies.
- With `--no-propagate`, the `fill("...")` log line (1 password) and the API key in the DOM snapshots (4) stayed in the traces. Propagation finds a value by its structure (a typed password, a JSON key named `apiKey`) and then removes it everywhere else.
- `tracescrub` does not scan images. The measured run had 13 screencast frames; the count changes between runs. After scrubbing, the last frame of the API key test still shows the key: `results/default/scrubbed-frame.jpeg`.
- All 4 scrubbed traces open with `npx playwright trace open` and show the same action count as the raw trace.

With `trace: { mode: 'on', snapshots: false, screenshots: false }`:

| Artifact | Password | Session cookie | Bearer token | API key |
|---|---|---|---|---|
| 4 `trace.zip` files | 4 | 1 | 1 | 0 |
| HTML report | 5 | 1 | 1 | 0 |

- No screencast frames. No network log: the `dom` snapshot option also records network activity.
- The password stays in the `fill` parameters, the `fill("...")` log line and the step titles. The cookie and the token stay in the `storageState` that the setup test passes to the new context.
- After `tracescrub scrub`: 0 copies.

Limits: one small app with 4 known secrets. A secret with a name `tracescrub` does not know, in a place it does not parse, is only found with `--env` or `--env-file`. Text inside images is never found.

## Open a trace

```bash
npx playwright show-report                    # the HTML report; each test links its trace
npx playwright show-trace test-results/<test>/trace.zip
npx playwright trace open test-results/<test>/trace.zip   # from the terminal (1.59+)
npx playwright trace actions
npx playwright trace close
```

## Scrub before you share

```bash
npx tracescrub check test-results playwright-report          # exit 1 if it finds a secret
npx tracescrub scrub playwright-report --in-place --env TEST_PASSWORD,API_TOKEN
```

[`.github/workflows/playwright.yml`](.github/workflows/playwright.yml) runs the suite, scrubs `playwright-report/` in place, runs `tracescrub check` (exit 0 only when clean), and only then uploads the report. It never uploads `playwright/.auth/`. `results/ci/main.txt` is the job log of the first run on `main`: the scrub removed 49 findings from the report, `check` found none, and the upload ran.

## Files

- `app/`: the sign-in page, the account page and `server.mjs`.
- `demo-secrets.mjs`: the 4 fake values; `playwright.config.ts` passes them to the server and the tests.
- `tests/auth.setup.ts`: signs in and saves `playwright/.auth/user.json`. `tests/account.spec.ts`: 3 tests; one records `account.har`.
- `scripts/count.mjs`: counts each secret in a folder of artifacts.
- `scripts/measure.mjs`: runs the suite with each trace config, copies the artifacts to `work/` (git-ignored), scrubs them 3 ways (`tracescrub scrub` with no options, with `--no-propagate`, with `--env`), counts again, opens each scrubbed trace, and writes `results/`.
- `results/<config>/`: `counts.json` (every copy, by file and zip entry), `tracescrub-*.txt` and `.json` (tool output), `trace-open.json`, `test.txt`; `results/default/scrubbed-frame.jpeg`. `results/summary.md`, `results/env.json`.

## Method

- Tools: Playwright 1.65.1 (Chromium), pw-tracescrub 0.1.1, Node v24.14.1, macOS (Darwin 24.6.0, arm64), as recorded in `results/env.json`.
- `workers: 1`, no retries. The measure ran 3 times; all text counts matched, the frame count did not.

## Run it again

```bash
npm ci
npx playwright install chromium
npm test            # the suite
npm run measure     # rewrites results/
```
