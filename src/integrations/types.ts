/** A bounded snapshot; no stdout, stderr, attachments, traces or source files. */
export interface RunReport {
    title: string;
    status: 'passed' | 'failed' | 'timedout' | 'interrupted';
    startTime: string;
    durationMs: number;
    total: number;
    counts: RunCounts;
    issues: RunIssue[];
    omittedIssues: number;
    globalErrors: string[];
    shard?: { current: number; total: number };
    context: RunContext;
}

export interface RunCounts {
    passed: number;
    failed: number;
    flaky: number;
    skipped: number;
    interrupted: number;
    notRun: number;
}

export interface RunIssue {
    title: string;
    project: string;
    status: 'failed' | 'flaky' | 'interrupted' | 'notRun';
    attempts: number;
    errors: string[];
}

export interface RunContext {
    environment?: string;
    branch?: string;
    runUrl?: string;
    reportUrl?: string;
}

export type DeliveryWhen = 'always' | 'on-failure';

interface AnalysisSettings {
    /** Default: on-failure; includes flaky runs and global errors. */
    when?: DeliveryWhen;
    /** Default: 30000; maximum: 120000. */
    timeoutMs?: number;
    /** Include analysis in the final terminal summary. Default: true. */
    showInTerminal?: boolean;
}

export type DirectAiOptions = AnalysisSettings &
    (
        | {
              provider: 'openai' | 'anthropic';
              /** Pass explicitly from your configuration; never auto-discovered. */
              apiKey: string;
              model: string;
          }
        | {
              provider: 'custom';
              /** Trusted application code. Honor signal to release your own resources. */
              analyze: (
                  report: RunReport,
                  context: { signal: AbortSignal },
              ) => string | Promise<string>;
          }
    );

type ConfigValue = string | undefined | (() => string | undefined);

export interface ApiAiConnection {
    transport: 'api';
    provider: 'openai' | 'anthropic';
    /** Only the selected route evaluates credential/model callbacks. */
    apiKey?: ConfigValue;
    model?: ConfigValue;
}

export interface LocalCliConnection {
    transport: 'cli';
    provider: 'codex' | 'claude' | 'copilot';
    auth: 'existing-login';
    /** Trusted installed executable; never installed or updated by the reporter. */
    executable?: string;
    model?: string;
    /** Strict by default. Trusted mode permits the installed client's managed configuration. */
    execution?: 'snapshot-only' | 'trusted-client';
}

export interface VsCodeConnection {
    transport: 'vscode';
    /** Explicit private descriptor created by the companion's Connect command. */
    connectionFile: string;
    /** Defaults to the current directory; must match the connected workspace. */
    workspace?: string;
}

export type LocalAiConnection =
    | LocalCliConnection
    | VsCodeConnection
    | ApiAiConnection;
type Route<T> = T | false | (() => T | false | undefined);

export interface RoutedAiOptions extends AnalysisSettings {
    mode: 'auto' | 'local' | 'ci';
    local?: Route<LocalAiConnection>;
    ci?: Route<ApiAiConnection>;
    /** Advisory analysis never blocks plain reporting or delivery. */
    onUnavailable?: 'plain-results';
}

export type AiOptions = DirectAiOptions | RoutedAiOptions;

export interface WebhookOptions {
    /** HTTPS Slack incoming webhook or Teams Workflow webhook. */
    webhookUrl: string;
    /** Default: always. */
    when?: DeliveryWhen;
    /** Include successful AI analysis when configured. Default: true. */
    includeAi?: boolean;
    /** Include bounded issue titles and error messages. Default: false. */
    includeFailures?: boolean;
    /** Default: 10000; maximum: 120000. One attempt, without automatic retries. */
    timeoutMs?: number;
}

export interface IntegrationsOptions {
    ai?: AiOptions | false;
    slack?: WebhookOptions | false;
    teams?: WebhookOptions | false;
    context?: RunContext;
    /** Transform every outgoing text field and AI response. Failure cancels integrations. */
    redactText?: (text: string) => string;
    /** Preview delivery status without invoking AI or making requests. Default: false. */
    dryRun?: boolean;
}

export interface IntegrationResult {
    analysis?: string;
    notices: string[];
}
