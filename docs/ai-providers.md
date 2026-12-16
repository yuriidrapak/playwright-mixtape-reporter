# Local AI sign-in and CI connections

Choose an editor model, an installed CLI or a provider API. Each receives the
same bounded run snapshot with configured redaction applied. Analysis is
advisory: unavailable connections retain plain results, and Slack/Teams delivery
remains independent.

| Connection             | Authentication                    | Support                                                                                 |
| ---------------------- | --------------------------------- | --------------------------------------------------------------------------------------- |
| VS Code companion      | Model/account selected in VS Code | Models advertised through the Language Model API; editor and reporter on the same host. |
| Codex CLI              | Official client's saved login     | macOS/Linux; explicit `trusted-client` execution.                                       |
| Claude Code CLI        | Official client's saved login     | macOS/Linux; explicit `trusted-client` execution.                                       |
| Copilot CLI            | Official client's saved login     | macOS/Linux; explicit `trusted-client` execution; a separate CLI login may be needed.   |
| OpenAI / Anthropic API | Explicit API key                  | Local or CI; no editor or CLI login required.                                           |

An advertised Claude model through Copilot uses that Copilot account and billing
route. It does not reuse a Claude Code subscription. Installing a Codex or Claude
extension does not guarantee its own account is exposed through VS Code's model API.

## Connect VS Code

Build and install the companion from this repository:

```sh
npm run pack:vscode
code --install-extension ./vscode/playwright-mixtape-ai-0.1.0.vsix
```

In a trusted workspace, run **Mixtape: Connect AI Analysis**, select an advertised
provider/model, and approve the connection check and model-access consent. The
check is a small model request subject to the selected provider's usage limits.
The command copies a private connection-file path; set it explicitly in your config:

```ts
integrations: {
  ai: {
    mode: 'local',
    local: {
      transport: 'vscode',
      connectionFile: process.env.MIXTAPE_VSCODE_CONNECTION!,
    },
  },
}
```

Set `MIXTAPE_VSCODE_CONNECTION` to the copied path. If the test process starts in
a subdirectory, also set `local.workspace` to the connected workspace root.
Reconnect after reloading VS Code. **Mixtape: Disconnect AI Analysis** cancels
requests and removes the descriptor. See the [companion guide](../vscode/README.md)
for requirements and setup.

The companion supplies text without tools, MCP servers, repository files or
conversation history. A Unix socket or Windows named pipe authenticates both
sides before sending test data. Keep the private descriptor out of commits and
logs; it contains an ephemeral IPC secret, not a provider token. POSIX permissions
are checked; Windows protection relies on your account's temporary-directory
ACLs. For Remote Development, run the companion in the workspace's extension host.

## Use an installed CLI

Install and sign in to the official client yourself:

```ts
integrations: {
  ai: {
    mode: 'local',
    local: {
      transport: 'cli',
      provider: 'codex',
      auth: 'existing-login',
      execution: 'trusted-client',
      executable: 'codex',
    },
  },
}
```

Use `provider: 'claude'` or `'copilot'` with the corresponding installed
executable. An optional `model` selects a model available to that client account.
The reporter never installs clients, opens login flows or reads auth files.

CLI execution defaults to `snapshot-only`, which returns unavailable without
launching a process: current clients cannot guarantee that managed tools, hooks
and plugins are absent. `trusted-client` explicitly allows the installed agent
to use your account's privileges and managed configuration. It is not a sandbox.

Adapters use a private empty working directory, documented hardening switches,
bounded streams and POSIX process-group cleanup. Detached processes can escape
that group. Windows CLI execution is unavailable; use VS Code or a provider API.
Unsupported flags, expired logins, quota failures and invalid output retain plain
results without switching to another provider.

Inherited provider keys and Node preload settings are removed, but saved client
configuration can still select an account, key helper or BYOK billing route.
Verify this in the official client. Its data and telemetry policies still apply.
Claude uses the unmodified installed binary and its authentication; this does not
grant Claude subscription access to Anthropic's HTTP API.

Provider references: [Codex login](https://learn.chatgpt.com/docs/auth#login-caching),
[Codex execution](https://learn.chatgpt.com/docs/non-interactive-mode),
[Claude CLI](https://code.claude.com/docs/en/cli-reference),
[Claude integration conditions](https://code.claude.com/docs/en/legal-and-compliance#can-customers-offer-claude-code-in-their-products),
[Copilot login](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli).

## Select local or CI automatically

Existing direct `provider: 'openai' | 'anthropic' | 'custom'` configurations remain
supported. Use routed configuration for different local and CI connections:

```ts
integrations: {
  ai: {
    mode: 'auto',
    local: () => ({
      transport: 'vscode',
      connectionFile: process.env.MIXTAPE_VSCODE_CONNECTION!,
    }),
    ci: () => ({
      transport: 'api',
      provider: 'openai',
      apiKey: () => process.env.OPENAI_API_KEY,
      model: () => process.env.MIXTAPE_AI_MODEL,
    }),
  },
  slack: { webhookUrl: process.env.SLACK_WEBHOOK_URL!, includeAi: true },
  teams: { webhookUrl: process.env.TEAMS_WORKFLOW_URL!, includeAi: false },
}
```

Only the selected branch and its credential/model callbacks are evaluated.
`CI` selects the CI branch when nonempty except `false`, `0`, `no` and `off`
(case-insensitive). Set `mode: 'local'` or `'ci'` to override it. CI accepts API
connections only. Missing settings retain plain results; dry runs evaluate
neither branch and make no connections.

`when`, `timeoutMs` and `showInTerminal` apply across transports. Each Slack/Teams
destination controls `includeAi` independently. Supply secrets only to trusted
analysis/delivery jobs: untrusted tests can expose their process environment.
Use the provider's supported credentials and entitlement; an ordinary Actions
`GITHUB_TOKEN` is not a general Copilot inference credential.

See [integration configuration](usage.md#ai-analysis-and-slack--teams) and the
[security policy](../SECURITY.md) for payload and credential boundaries.
