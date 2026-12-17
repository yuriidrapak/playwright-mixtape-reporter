# Development

[README](../README.md) · [Usage](usage.md) · [Security](../SECURITY.md) · [Releasing](releasing.md)

Use the Node version in `.nvmrc` and npm 11.19 or newer:

```sh
nvm install
nvm use
npm run security
npm ci --ignore-scripts
npm run check
npm run demo -- --workers=10
```

Dependencies are exactly pinned in `package.json` and `package-lock.json`.
`.npmrc` blocks install scripts and filters releases younger than seven days.
Run the security check before installation without CLI overrides; it validates
the lockfile, toolchain and effective npm settings. CI also passes
`--min-release-age=7` explicitly. Review the [supply-chain policy](supply-chain-security.md)
before changing dependencies or release behavior.

All authored source, scripts, tests and demos use the pinned stable TypeScript 7
compiler with strict checks. Node runs `.ts` tooling through native type stripping;
keep syntax erasable. `npm run typecheck` covers `src/`, `scripts/`, `tests/` and
`vscode/`. Source policy rejects authored JavaScript. Generated `dist/` contains
native ESM and declarations, with no maps or runtime loader required by consumers.

### Bun

Install [Bun 1.4.5](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.5)
or newer alongside the development toolchain. Keep the npm lockfile and use
the install steps above. Run the same regression suite and Playwright smoke
test with Bun after installing Chromium.

```sh
npm run test:bun
npm run test:browser:bun
bun run demo:bun --workers=10
```

Both suites launch Playwright with their own runtime. The publication verifier
still runs with Node, as it does in the publishing job. After a build, `bun test`
also runs the regressions. Playwright specs under `tests/fixtures/` are loaded
by the integration tests.

## Source layout

| Path                                                            | Responsibility                                                                    |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `src/index.ts`, `src/options.ts`                                | Playwright callbacks, configuration and final outcomes.                           |
| `src/terminal.ts`, `src/layout.ts`, `src/colors.ts`             | Terminal output, Unicode widths, wrapping, colors and cell patches.               |
| `src/workers.ts`, `src/worker-panel.ts`, `src/status-header.ts` | Logical worker state, cassette lanes and live status.                             |
| `src/controls.ts`                                               | Input ownership, selection, inspection and display hold.                          |
| `src/metrics*.ts`, `src/resource-display.ts`                    | Optional traffic counters, system CPU and resource display.                       |
| `src/summary.ts`, `src/diagnostics.ts`, `src/format.ts`         | Final mix, private issue logs and diagnostic formatting.                          |
| `src/demo.ts`, `src/demo-data.ts`                               | Synthetic journeys and timed demo events.                                         |
| `src/integrations/`                                             | Configuration, routing, bounded snapshots, AI providers and Slack/Teams payloads. |
| `src/ai-local/`, `src/ai-vscode/`                               | Opt-in CLI adapters and authenticated editor IPC.                                 |
| `vscode/`                                                       | Separate VS Code companion and VSIX packager.                                     |

Keep the reporter dependency-free at runtime. Only the optional `/metrics` export
loads the consuming project's Playwright peer. Integrations run after terminal
cleanup; failures remain advisory and connectors fail independently. Local
adapters are dynamically imported only by their selected route. See
[local and CI connections](ai-providers.md) for consent and authentication rules.

## Build and verify

```sh
npm run check
npx --no-install playwright install chromium
npm run test:browser
npm run bench
npm audit --audit-level=high
npm run pack
npm run test:package -- ./playwright-mixtape-reporter-1.1.0.tgz
```

`npm run check` includes policy, release-choice validation, lint, formatting,
strict types, regressions, package-consumer checks and the companion build/archive
check. Tests cover terminal semantics, retries, interruptions, sharding,
diagnostics, metrics, filtering, authentication and malformed artifacts. Use
synthetic secrets and providers; never read real credentials for test fixtures.
The ten-worker PTY test needs the POSIX `script` utility and is skipped on Windows.
HTTP/IPC tests require permission to bind local servers in sandboxed environments.

Build with `npm run build`; it removes stale output before emitting ESM and
declarations. Tests and typechecks build first so package self-references work in
a clean checkout. `npm run pack` builds and inspects actual tarball bytes against
the exact inventory in `scripts/artifact-policy.ts`. Bare `npm pack` performs
neither build nor inspection because lifecycle hooks are disabled.

Test the resulting archive by explicit path. The consumer check compares its
contents with the reviewed build, installs outside the checkout, verifies
dependency identities/integrity and exercises exports, types, config formats and
Playwright execution. Reuse the npm cache populated by `npm ci`; peer/release-age
checks may still fetch registry metadata. Do not rebuild or repack after testing
the release artifact.

`npm run build:vscode` emits the separate companion under `vscode/dist/`.
`npm run pack:vscode` builds and verifies its exact VSIX inventory without a
packaging dependency. Extension output stays outside the npm archive;
`@types/vscode` is development-only. See the [companion guide](../vscode/README.md).

CI covers supported Node lines, macOS/Windows checks and Linux Chromium runs
with Node and Bun. The Bun job also runs the regression suite and tests both
runtimes against one installed archive. To repeat that check locally, append
`--bun` after the tarball path in the `test:package` command above.

After a version bump, run `npm run release:sync` and commit the generated publish
choice with both package files. `release:check` detects drift.
`node scripts/check-npm-version.ts` checks npm version ordering without changing
the repository. Follow [releasing](releasing.md) for exact-artifact publication.

## Demo media

Regenerate README screenshots and the animation on macOS/Linux with the system
`script` and `stty` utilities, reviewed development dependencies and Chromium:

```sh
npx --no-install playwright install chromium
npm run screenshots
```

`scripts/capture-demo.ts` records real PTY output through checked TypeScript
capture helpers and replays it with Playwright's bundled terminal renderer and
video encoder. It captures the live deck, final AI example, B&W summary and
`docs/assets/demo.webm`.
No AI or messaging service is called. Review the helper when updating Playwright,
since bundled renderer asset names can change.

`--speed=0.25` through `--speed=8` scales demo starts, execution, retries and
handoffs together. Automated smoke checks use `--speed=8`. Inspect generated media
for clipping or private data. Assets remain in the repository and are excluded
from npm; README image URLs reference the default branch.

`.github/FUNDING.yml` controls the Sponsors link. Configure the maintainer's
[GitHub Sponsors account](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/displaying-a-sponsor-button-in-your-repository)
separately.

## Rendering and review

Preserve display-cell widths, grapheme clusters and ANSI styles. Summary badges
must keep framed rows aligned; failure titles, paths and stacks use hanging
indentation. Shorten visible paths by directory components while preserving
filenames and complete hyperlink targets.

Completed results stay in scrollback above the retained live panel. Insert
results rather than clearing the panel, and patch only changed cells. Idle and
retry-waiting reels remain stationary; each running attempt gets its own activity
ramp. Keep logical slots stable across worker-process restarts.

Use one full-width worker row per lane. Fall back to compact chips for narrow or
short terminals. Worker activity, resource meters and elapsed time share one
status line without wrapping numbers. Preserve the per-slot handoff delay,
time-based resource smoothing and shared traffic-sampling window.

Claim stdin only for an available interactive TTY. Release listeners/raw mode on
exit; selection follows logical slots, completed titles clear and display hold
pauses redraws while tests continue. Keep space for scrollback insertion.

Retain one unreferenced display timer targeting 120 fps by default. Use
monotonic deadlines and skip expired frames, frames under backpressure, and
frames during incomplete forwarded log lines. Drive reel and page motion by
elapsed time. Stop animation and restore the cursor before the final summary and
reporter exit.

Oxlint and Oxfmt use the committed `.oxlintrc.json` and `.oxfmtrc.json` configurations:

```sh
npm run lint
npm run lint:fix
npm run format
npm run format:check
```

`npm run check` enforces lint and formatting in CI. Formatting preserves the
existing quote, indentation and line-width settings; generated files and release
archives are excluded. Import and package-field sorting remain disabled.

The workspace recommends the official Oxc VS Code extension for format-on-save
and lint fixes on explicit saves. CLI checks use the same committed configuration.

Keep lint at zero warnings. Update usage and
meaningful regressions for observable changes. Preview six, ten and 64 workers
at the default rate and with a lower cap such as `--fps=30`. Resize the terminal
and verify scrollback and cursor cleanup after rendering changes.
Compare benchmarks on the same machine/runtime; synthetic render/diff cost
excludes terminal I/O, test execution and optional metrics sampling.

See [performance](performance.md) for budgets and [AGENTS.md](../AGENTS.md) for
the complete maintainer invariants.
