<div align="center">

# Playwright Mixtape Reporter

**Press play on your test run.**

A cassette-inspired terminal reporter for Playwright.<br>
Live workers. Clear results. Optional AI analysis. Zero runtime dependencies.

[![npm version](https://img.shields.io/npm/v/playwright-mixtape-reporter?style=flat-square&color=b4a6e5)](https://www.npmjs.com/package/playwright-mixtape-reporter)
[![CI](https://github.com/yuriidrapak/playwright-mixtape-reporter/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/yuriidrapak/playwright-mixtape-reporter/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-8bd5ca?style=flat-square)](LICENSE)
[![Runtime dependencies](https://img.shields.io/badge/runtime_dependencies-0-a6da95?style=flat-square)](package.json)
[![GitHub Sponsors](https://img.shields.io/badge/GitHub-Sponsors-f5a9b8?style=flat-square&logo=githubsponsors&logoColor=f5a9b8)](https://github.com/sponsors/yuriidrapak)

[Quick start](#quick-start) · [Configuration](docs/usage.md) · [AI connections](https://github.com/yuriidrapak/playwright-mixtape-reporter/blob/main/docs/ai-providers.md) · [Support](#support)

</div>

![Live cassette deck with ten worker lanes, a recovered retry and retained results from the simulated demo.](https://raw.githubusercontent.com/yuriidrapak/playwright-mixtape-reporter/main/docs/assets/live-deck.png)

<p align="center"><a href="https://github.com/yuriidrapak/playwright-mixtape-reporter/blob/main/docs/assets/demo.webm">▶ Watch the animated demo</a></p>

- **Follow every worker:** spinning cassette reels, elapsed times, retries and keyboard inspection.
- **Keep the results:** completed attempts stay in scrollback as the live deck updates.
- **Read the final mix:** passed, failed, flaky and skipped totals with failure diagnostics and trace links.
- **Choose your environment:** cassette or compact theme, color or B&W, responsive terminals and static CI output.
- **Share results:** optional AI summaries and independent Slack/Teams delivery, with or without analysis.
- **Measure activity:** optional system CPU and worker traffic meters without capturing request bodies.

Works with API and browser tests alongside Playwright's HTML, JSON and blob reporters.

## Quick start

```sh
npm install --save-dev playwright-mixtape-reporter @playwright/test
```

Add it to `playwright.config.ts`:

```ts
import { defineConfig } from '@playwright/test';
import type { MixtapeReporterOptions } from 'playwright-mixtape-reporter';

export default defineConfig({
  reporter: [
    [
      'playwright-mixtape-reporter',
      {
        theme: 'cassette',
        colorMode: 'auto',
        showLogs: false,
      } satisfies MixtapeReporterOptions,
    ],
    ['html', { open: 'never' }],
  ],
});
```

```sh
npx playwright test --workers=10
```

For a one-off run, use `npx playwright test --reporter=playwright-mixtape-reporter`.
The CLI flag replaces the configured reporter array; use your config to retain
HTML, JSON or blob output.

Requires patched **Node 22.24.0+, 24.24.0+, or 26.15.0+** on those release lines,
and **Playwright Test 1.64.1–1.x**. Supports ESM and CommonJS Playwright configs.
The package ships compiled ESM and TypeScript declarations; no compiler or loader
is needed by consumers.

## The final mix

![Final report with failure details, result counts and illustrative AI analysis from simulated demo events.](https://raw.githubusercontent.com/yuriidrapak/playwright-mixtape-reporter/main/docs/assets/final-mix.png)

Recovered retries count as **flaky**, and expected failures count as **passed**.
Failed/flaky diagnostics are saved to `test-results/mixtape-reporter/issues.log`;
set `outputFile: false` to disable the file.

<details>
<summary><strong>B&W and CI output</strong></summary>

![Static B&W demo results with ASCII markers, retries and a final summary.](https://raw.githubusercontent.com/yuriidrapak/playwright-mixtape-reporter/main/docs/assets/ci-summary.png)

CI and redirected output are static. `colorMode: 'bw'` also forces ASCII
decorations and strips ANSI from forwarded test logs.

</details>

## Make it your mix

| Option         | Default                                      | Purpose                                                      |
| -------------- | -------------------------------------------- | ------------------------------------------------------------ |
| `theme`        | `'cassette'`                                 | Live cassette deck or `'compact'` static output.             |
| `colorMode`    | `'auto'`                                     | Automatic color, forced `'color'`, or plain `'bw'`.          |
| `showLogs`     | `false`                                      | Forward test stdout/stderr.                                  |
| `showMetrics`  | `false`                                      | System CPU and combined worker traffic.                      |
| `interactive`  | `true`                                       | Arrow-key selection, Enter inspection and P to hold updates. |
| `outputFile`   | `'test-results/mixtape-reporter/issues.log'` | Failed/flaky diagnostics; `false` disables them.             |
| `integrations` | Disabled                                     | AI analysis and Slack/Teams delivery.                        |

[Full configuration reference →](docs/usage.md#configuration-reference)

## AI and team delivery

Use OpenAI, Anthropic or your own analysis callback. For local sign-in, connect
an advertised VS Code model through the optional companion, or explicitly enable
a trusted Codex, Claude Code or Copilot CLI. Automatic routing can use a local
connection during development and API credentials in CI.

Slack incoming webhooks and Teams Workflows deliver results independently.
Set `includeAi: false` per destination for plain summaries. AI is advisory:
provider failures retain plain results and never change Playwright's outcome.
All integrations are disabled by default.

[Configure AI, Slack and Teams →](docs/usage.md#ai-analysis-and-slack--teams) ·
[Local sign-in and CI setup →](https://github.com/yuriidrapak/playwright-mixtape-reporter/blob/main/docs/ai-providers.md)

## Try the demo

From a project with the package installed:

```sh
node node_modules/playwright-mixtape-reporter/dist/demo.js --workers=10 --scenario=failed --ai
```

From a source checkout, use `npm run demo -- --workers=10 --scenario=failed --ai`.
Add `--speed=2` for faster playback or `--speed=0.5` for a slower walkthrough.

The demo and screenshots use simulated booking, payment, inventory and mobile
events. AI text is illustrative; the demo makes no network or model requests.

## Documentation

- [Options, diagnostics, metrics and CI](docs/usage.md)
- [AI connections and the VS Code companion](https://github.com/yuriidrapak/playwright-mixtape-reporter/blob/main/docs/ai-providers.md)
- [Contributing](https://github.com/yuriidrapak/playwright-mixtape-reporter/blob/main/CONTRIBUTING.md)
- [Development](https://github.com/yuriidrapak/playwright-mixtape-reporter/blob/main/docs/development.md)
- [Security policy](SECURITY.md)

Errors, logs and traces can contain sensitive data. `showLogs: false` is not
redaction and does not disable diagnostics. Review artifacts and configure
[data controls](docs/usage.md#failed-and-flaky-log) before sharing them.

## Support

[♥ Sponsor on GitHub](https://github.com/sponsors/yuriidrapak) ·
[★ Star the repository](https://github.com/yuriidrapak/playwright-mixtape-reporter) ·
[Report an issue](https://github.com/yuriidrapak/playwright-mixtape-reporter/issues/new/choose)

Made by [Yurii Drapak](https://github.com/yuriidrapak). Released under the [MIT license](LICENSE).
