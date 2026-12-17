# Changelog

## Unreleased

- Default interactive cassette runs to a 120 fps refresh target with an optional
  lower cap. Advance each reel in finer steps at the original 1.2 second pace.
- Reduce render and patch work for large worker counts and preserve the compact
  panel height when paging through a partially filled last page.
- Add a demo frame rate option and support previewing a run with zero workers.

## 1.1.0 — 2026-12-15

- Support Bun 1.4.5+ alongside Node.js with the same reporter, demo and
  Playwright configuration. Test both runtimes against the installed package.
- Add opt-in OpenAI, Anthropic and custom AI analysis, with independent Slack
  and Teams delivery, redaction, dry runs and per-destination analysis controls.
- Add local/CI routing, a separately packaged VS Code model companion and trusted
  Codex, Claude Code and Copilot CLI connections on macOS/Linux.
- Add the `playwright-mixtape-reporter/integrations` export for configuration
  types and Slack/Teams payload builders.
- Refresh the demo with distinct scenarios, staggered timing, retries, playback
  speed controls and an animation recording.
- Move the installed demo from `demo.mjs` to `dist/demo.js`.
- Standardize source, tests and tooling on strict TypeScript 7 and extend package
  verification to the new modules and VS Code companion.
- Configure Oxlint and Oxfmt for linting and formatting, replacing Prettier.
- Require Node 22.24.0+, 24.24.0+ or 26.15.0+ following the December security release.

## 1.0.4 — 2026-10-25

- Check the committed package version against all stable versions on npm before
  creating a release tag, and recheck before upload while preserving identical
  artifact retries.

## 1.0.3 — 2026-10-25

- Generate the manual publish dropdown from `package.json`, preselect the
  prepared version, and reject stale workflow options during CI.
- Add a manual Actions publish form for a version already merged to `main`, with
  protected tag creation and the existing full CI and exact-tarball checks.
- Validate effective npm policy settings, rejecting unsafe overrides without
  exposing configuration values.
- Add diagnostic output omission, per-line redaction with bounded buffering and
  fail-closed callback handling, and a configurable 10 MiB issue-log limit.
- Restrict forwarded SGR to supported colors/basic styles and isolate styles
  across output writes while retaining each stream's chunked color state.
- Document separate release-tag creation restrictions and immutable-tag rules.

## 1.0.1 — 2026-10-25

- Correct the release workflow's local tarball path to `./release/<filename>`.
  npm interpreted the earlier path as GitHub shorthand, so `1.0.0` passed all
  validation and artifact checks but was not published to npm. The existing
  GitHub tag is preserved; this patch is the first npm publication candidate.

## 1.0.0 — 2026-10-25

- Initial standalone release as `playwright-mixtape-reporter`, under MIT.
- Cassette and compact terminal themes, live parallel workers, keyboard
  inspection, ASCII mode, configurable logs, and CI-friendly static output.
- Correct retry, flaky, expected-failure, interruption, and shard-merge summaries.
- Atomic failed/flaky diagnostic logs with retained trace references.
- Optional system CPU and worker HTTP metrics, without runtime dependencies.
- Streamed terminal-output filtering, private diagnostic files, bounded metrics
  reads, and idempotent listener cleanup.
- Clean ESM build, TypeScript declarations, package-consumer checks, cross-platform
  CI, and an npm trusted-publishing workflow.
- Explicit build/pack commands without lifecycle hooks, strict archive inspection,
  dependency integrity policy, seven-day release-age filtering, and regression tests.
- Separate build and OIDC publish jobs with digest verification of the tested tarball.
- Contributor/agent guidance, incident analysis, and performance measurement docs.

Requires patched Node 22.24.0+, 24.24.0+, or 26.15.0+ on those release lines,
and Playwright Test 1.64.1–1.x.
