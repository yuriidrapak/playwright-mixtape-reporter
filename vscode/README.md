# Playwright Mixtape AI for VS Code

Connect Mixtape Reporter to a model advertised by your VS Code session. Provider
credentials stay in the editor. Requires **VS Code 1.146.0 or newer** with current
security updates and a provider enabled for the public Language Model API.

From the repository root, using its pinned toolchain:

```sh
npm run security
npm ci --ignore-scripts
npm run pack:vscode
code --install-extension ./vscode/playwright-mixtape-ai-0.1.0.vsix
```

You can also select the local VSIX through **Extensions: Install from VSIX…**.

1. Open a trusted workspace and sign in to your model provider.
2. Run **Mixtape: Connect AI Analysis** from the Command Palette.
3. Select the workspace and an advertised vendor/model. Approve the connection
   check and any model-consent prompt; provider usage limits and billing apply.
4. Paste the copied connection-file path into your reporter config:

```ts
integrations: {
  ai: {
    mode: 'local',
    local: {
      transport: 'vscode',
      connectionFile: '/private/path/copied/by/the/connect/command/connection.json',
    },
  },
}
```

Set `local.workspace` to the selected workspace root if tests start in a
subdirectory. The editor must remain open on the same host as the reporter;
Remote Development uses the workspace extension host. Reconnect after an editor
reload or account/model change. **Mixtape: Disconnect AI Analysis** cancels
requests and removes the private descriptor.

Only bounded test-result snapshots are supplied. No tools, MCP servers, source
files or conversation history are added. Authenticated Unix sockets or Windows
named pipes carry one analysis at a time. Keep the connection file private:
POSIX permissions are `0600`/`0700`; Windows protection relies on the user's
temporary-directory ACLs. The reporter retains plain results on failure.

The picker shows the advertised provider and model, whose account and billing
route apply. Installing Codex or Claude extensions does not guarantee that their
own sign-ins appear in this API. See [local and CI connections](../docs/ai-providers.md).

For extension development, run `npm run build:vscode`, then launch
`code --extensionDevelopmentPath=/absolute/path/to/playwright-mixtape-reporter/vscode`.
The [Language Model API](https://code.visualstudio.com/api/extension-guides/ai/language-model)
documents model selection, consent and requests.
