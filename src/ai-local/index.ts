import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { runClient } from './process.ts';
import { analysisInstructions } from '../integrations/prompt.ts';
import type { LocalCliConnection, RunReport } from '../integrations/types.ts';

const instructions = `${analysisInstructions} Return only one JSON object with an "analysis" string containing those plain-text bullets.`;

function record(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
}

function finalAnalysis(text: string): string {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text) as unknown;
    } catch {
        throw new Error('Local AI response invalid');
    }
    const analysis = record(parsed).analysis;
    if (typeof analysis !== 'string' || !analysis.trim())
        throw new Error('Local AI response missing analysis');
    return analysis;
}

function codexResult(text: string): string {
    let final: string | undefined;
    let complete = false;
    for (const line of text.split(/\r?\n/).filter(Boolean)) {
        let event: Record<string, unknown>;
        try {
            event = record(JSON.parse(line) as unknown);
        } catch {
            throw new Error('Local AI response invalid');
        }
        if (event.type === 'error' || event.type === 'turn.failed')
            throw new Error('Local AI client failed');
        if (event.type === 'item.started' || event.type === 'item.completed') {
            const item = record(event.item);
            if (item.type !== 'agent_message' && item.type !== 'reasoning')
                throw new Error('Local AI attempted tools');
            if (
                event.type === 'item.completed' &&
                item.type === 'agent_message' &&
                typeof item.text === 'string'
            )
                final = item.text;
        }
        if (event.type === 'turn.completed') complete = true;
    }
    if (!complete || !final) throw new Error('Local AI response incomplete');
    return finalAnalysis(final);
}

function claudeResult(text: string): string {
    let event: Record<string, unknown>;
    try {
        event = record(JSON.parse(text) as unknown);
    } catch {
        throw new Error('Local AI response invalid');
    }
    if (
        event.type !== 'result' ||
        event.subtype !== 'success' ||
        event.is_error !== false ||
        typeof event.result !== 'string'
    )
        throw new Error('Local AI response incomplete');
    return finalAnalysis(event.result);
}

/**
 * Current CLIs retain capabilities or managed customizations we cannot prove
 * absent. Only an explicit trusted-client choice permits process execution.
 */
export async function analyzeLocal(
    report: RunReport,
    options: LocalCliConnection,
    signal: AbortSignal,
): Promise<string> {
    if (options.execution !== 'trusted-client')
        throw new Error(
            'Local CLI snapshot-only mode unavailable; use the VS Code connection or explicitly configure trusted-client',
        );
    if (process.platform === 'win32')
        throw new Error(
            'Local AI CLI unavailable on Windows; use VS Code or an API',
        );
    if (
        options.transport !== 'cli' ||
        options.auth !== 'existing-login' ||
        !['codex', 'claude', 'copilot'].includes(options.provider)
    )
        throw new Error('Local AI connection invalid');
    if (
        options.model !== undefined &&
        (typeof options.model !== 'string' ||
            !options.model.trim() ||
            options.model.length > 256 ||
            /[\p{Cc}\p{Bidi_Control}]/u.test(options.model))
    )
        throw new Error('Local AI model invalid');
    if (signal.aborted) throw new Error('Local AI cancelled');
    const executable = options.executable ?? options.provider;
    if (
        !executable ||
        /[\p{Cc}\p{Bidi_Control}]/u.test(executable) ||
        (!isAbsolute(executable) && !/^[\w.-]+$/.test(executable))
    )
        throw new Error(
            'Local AI executable must be an absolute path or a command name',
        );
    const directory = await mkdtemp(join(tmpdir(), 'mixtape-ai-'));
    try {
        const input = `${instructions}\n\n${JSON.stringify(report).replaceAll('@', '\\u0040')}`;
        let args: string[];
        if (options.provider === 'codex') {
            args = [
                'exec',
                '--strict-config',
                '--json',
                '--ephemeral',
                '--ignore-user-config',
                '--ignore-rules',
                '--skip-git-repo-check',
                '--sandbox',
                'read-only',
            ];
            for (const setting of [
                'approval_policy="never"',
                'forced_login_method="chatgpt"',
                'history.persistence="none"',
                'analytics.enabled=false',
                'feedback.enabled=false',
                'otel.metrics_exporter="none"',
                'otel.trace_exporter="none"',
                'otel.log_user_prompt=false',
                'features.shell_tool=false',
                'features.apps=false',
                'features.plugins=false',
                'features.memories=false',
                'features.request_permissions_tool=false',
                'skills.bundled.enabled=false',
                'skills.include_instructions=false',
                'project_doc_max_bytes=0',
                'web_search="disabled"',
            ])
                args.push('-c', setting);
            if (options.model) args.push('--model', options.model);
            args.push('-');
        } else if (options.provider === 'claude') {
            args = [
                '-p',
                '--safe-mode',
                '--no-session-persistence',
                '--tools',
                '',
                '--disallowedTools',
                '*',
                '--strict-mcp-config',
                '--mcp-config',
                '{"mcpServers":{}}',
                '--no-chrome',
                '--permission-mode',
                'dontAsk',
                '--max-turns',
                '1',
                '--output-format',
                'json',
            ];
            if (options.model) args.push('--model', options.model);
        } else {
            args = [
                '-s',
                '--no-color',
                '--no-ask-user',
                '--no-auto-update',
                '--no-custom-instructions',
                '--no-bash-env',
                '--no-experimental',
                '--disable-client-telemetry',
                '--disable-builtin-mcps',
                '--disable-mcp-server',
                'computer-use',
                '--deny-tool',
                'shell,read,write,url,memory',
                '--sync-session=off',
                '--stream=off',
            ];
            if (options.model) args.push('--model', options.model);
        }
        const output = await runClient({
            executable,
            args,
            input,
            cwd: directory,
            signal,
        });
        return options.provider === 'codex'
            ? codexResult(output)
            : options.provider === 'claude'
              ? claudeResult(output)
              : finalAnalysis(output);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
}
