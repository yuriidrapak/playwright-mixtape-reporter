import * as vscode from 'vscode';
import { startBridge, type BridgeSession } from './bridge.ts';
import { modelAnalyzer, requestModel, type ModelHost } from './model.ts';

let session: BridgeSession | undefined;
let connectingController: AbortController | undefined;

export function activate(context: vscode.ExtensionContext): void {
    let connecting = false;
    context.subscriptions.push(
        vscode.commands.registerCommand('mixtape.connectAi', async () => {
            if (connecting) return;
            connecting = true;
            const controller = new AbortController();
            connectingController = controller;
            try {
                if (!vscode.workspace.isTrusted) throw new Error();
                const folders =
                    vscode.workspace.workspaceFolders?.filter(
                        (folder) => folder.uri.scheme === 'file',
                    ) ?? [];
                const folder =
                    folders.length === 1
                        ? folders[0]
                        : await vscode.window.showWorkspaceFolderPick({
                              placeHolder:
                                  'Select the workspace whose reporter may request AI analysis',
                          });
                if (
                    !folder ||
                    folder.uri.scheme !== 'file' ||
                    controller.signal.aborted
                )
                    return;
                const available = () =>
                    !controller.signal.aborted &&
                    vscode.workspace.isTrusted &&
                    vscode.workspace.workspaceFolders?.some(
                        (current) =>
                            current.uri.toString() === folder.uri.toString(),
                    ) === true;
                const models = await vscode.lm.selectChatModels();
                if (!available()) return;
                if (!models.length) {
                    await vscode.window.showWarningMessage(
                        'Mixtape: no language models are advertised by this VS Code session. Sign in to a model provider first.',
                    );
                    return;
                }
                const selected = await vscode.window.showQuickPick(
                    models.map((model) => ({
                        label: model.name,
                        description: `${model.vendor} · ${model.family}`,
                        detail: `Account and billing are managed by ${model.vendor}. No repository tools are enabled.`,
                        model,
                    })),
                    {
                        placeHolder:
                            'Choose the provider/model for Mixtape analysis',
                    },
                );
                if (!selected || !available()) return;
                const accepted = await vscode.window.showInformationMessage(
                    `Connect Mixtape to ${selected.model.vendor} / ${selected.model.name} for ${folder.name}? This sends a small connection check, then bounded test-result snapshots when your reporter is configured. Provider usage limits and billing apply.`,
                    { modal: true },
                    'Connect',
                );
                if (accepted !== 'Connect' || !available()) return;
                const timeout = setTimeout(() => controller.abort(), 30_000);
                const host: ModelHost = {
                    cancellation: () => new vscode.CancellationTokenSource(),
                    message: (text) =>
                        vscode.LanguageModelChatMessage.User(text),
                    // The connection check is directly initiated by this command;
                    // subsequent requests require persisted editor consent.
                    hasAccess: () => true,
                    textPart: (value) =>
                        value instanceof vscode.LanguageModelTextPart
                            ? value.value
                            : undefined,
                };
                try {
                    await requestModel(
                        selected.model,
                        host,
                        'Connection check only: reply READY. There is no test data to analyze.',
                        controller.signal,
                        1024,
                    );
                } finally {
                    clearTimeout(timeout);
                }
                if (!available()) return;
                const previous = session;
                session = undefined;
                await previous?.dispose();
                if (!available()) return;
                const analyzer = modelAnalyzer(selected.model, {
                    ...host,
                    hasAccess: () =>
                        vscode.workspace.isTrusted &&
                        context.languageModelAccessInformation.canSendRequest(
                            selected.model,
                        ) === true,
                });
                const connected = await startBridge({
                    workspace: folder.uri.fsPath,
                    model: `${selected.model.vendor}/${selected.model.id}`.slice(
                        0,
                        200,
                    ),
                    analyze: analyzer,
                });
                if (!available()) {
                    await connected.dispose();
                    return;
                }
                session = connected;
                await vscode.env.clipboard.writeText(session.connectionFile);
                if (!available()) return;
                await vscode.window.showInformationMessage(
                    'Mixtape AI connected. The private connection-file path was copied; set integrations.ai.local.connectionFile to that path. Reconnect after reloading VS Code.',
                );
            } catch {
                await vscode.window.showErrorMessage(
                    'Mixtape could not connect. Check model sign-in, consent, quota and workspace trust, then try again.',
                );
            } finally {
                connecting = false;
                if (connectingController === controller)
                    connectingController = undefined;
            }
        }),
    );
    context.subscriptions.push(
        vscode.commands.registerCommand('mixtape.disconnectAi', async () => {
            await stop();
            await vscode.window.showInformationMessage(
                'Mixtape AI disconnected. Reporter runs will retain plain results.',
            );
        }),
    );
    context.subscriptions.push(
        vscode.workspace.onDidChangeWorkspaceFolders(() => {
            void stop();
        }),
    );
    context.subscriptions.push({
        dispose: () => {
            void stop();
        },
    });
}

async function stop(): Promise<void> {
    connectingController?.abort();
    const previous = session;
    session = undefined;
    await previous?.dispose();
}

export async function deactivate(): Promise<void> {
    await stop();
}
