# Security policy

Security fixes target the latest released 1.x version. Keep Playwright and
your runtime patched. See the [runtime requirements](https://github.com/yuriidrapak/playwright-mixtape-reporter#quick-start),
[Node.js security releases](https://nodejs.org/en/blog/vulnerability) and
[Bun releases](https://github.com/oven-sh/bun/releases).

## Reporting a vulnerability

Use [GitHub private vulnerability reporting](https://github.com/yuriidrapak/playwright-mixtape-reporter/security/advisories/new).
If it is unavailable, open an issue requesting a private contact channel without
including exploit details, credentials, customer data or private test artifacts.
Include affected versions, reproduction steps and impact. Responses are best
effort; this project has no security SLA.

## Reports and diagnostics

The reporter sends no telemetry or outbound requests by default. Optional metrics
observe byte counts without retaining request URLs, headers or bodies.

Failure/flaky logs can contain errors, captured output, paths and trace locations.
`showLogs: false` only hides terminal output; `outputFile: false` disables the
diagnostic file. `includeOutputInDiagnostics: false` omits captured streams, and
`redactDiagnosticText` transforms diagnostic text. These settings do not redact
other reporters or trace files. Review artifacts before sharing them.

Diagnostic files are replaced atomically and created with mode `0600` on POSIX.
Windows relies on output-directory ACLs. Output directories are trusted
configuration: use separate paths for concurrent runs and apply a retention policy.
Existing attachments keep their original permissions.

Terminal filtering removes command sequences and bidi controls; only optional,
allowlisted SGR colors/styles survive forwarded logs. This protects display
output, not the host: Playwright tests already execute with your account's
privileges. Forced termination can prevent terminal and temporary-file cleanup.

## Optional AI and delivery

AI, Slack and Teams are independent opt-ins. Their bounded run snapshots omit
captured stdout/stderr, attachments, traces and source files. Titles, errors,
context and model output may still contain sensitive data. Connectors send issue
text only with `includeFailures: true`. `integrations.redactText` applies to
outgoing text and analysis; it does not sanitize local diagnostics or other
reporters. AI suggestions never change test outcomes.

Service requests use HTTPS without redirects, bounded payloads and timeouts.
Failures do not echo credentials or response bodies. Credentials are supplied
explicitly; the reporter does not inspect provider credential stores or
environment files. CI selects an API route only, with no fallback to local login.

Direct APIs and the VS Code companion request no tools. The companion requires
an explicit command, a trusted workspace and model consent. Its private,
workspace-bound descriptor contains ephemeral IPC authentication, not a provider
token. POSIX ownership/modes are checked; Windows relies on account-directory
ACLs. Same-account processes remain trusted.

Local CLI execution requires explicit `trusted-client` mode on macOS/Linux.
It is not a sandbox: the installed client can retain managed tools, hooks,
account/billing settings and its own data policies. Cleanup covers the owned
POSIX process group; detached descendants can outlive it. Windows CLI execution
is unavailable. Custom analysis callbacks are also trusted application code.
See [AI connection setup](https://github.com/yuriidrapak/playwright-mixtape-reporter/blob/main/docs/ai-providers.md)
and [data controls](docs/usage.md#ai-analysis-and-slack--teams).

## Package and release safeguards

The package has no runtime dependencies beyond its Playwright peer and no install
scripts. Release checks inspect exact archive bytes against a reviewed inventory,
reject debug/source-map material and common credential patterns, and smoke-test
the same archive in a separate consumer. Publishing uses a separate job with
OIDC and digest verification.

Install-script blocking does not stop code executed by imports, compilers or
tests. Release-age filtering is not a vulnerability fix, audits cover known
advisories, and provenance identifies build origin rather than code safety.
Run dependency checks without publishing or personal credentials. See
[supply-chain safeguards](https://github.com/yuriidrapak/playwright-mixtape-reporter/blob/main/docs/supply-chain-security.md)
and the [release guide](https://github.com/yuriidrapak/playwright-mixtape-reporter/blob/main/docs/releasing.md).
