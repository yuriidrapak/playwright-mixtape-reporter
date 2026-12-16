import { postJson, withTimeout } from './http.ts';
import { externalText } from './report.ts';
import type { AiOptions, RunReport } from './types.ts';
import { analysisInstructions } from './prompt.ts';
import { resolveAiRoute } from './routing.ts';

function record(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object'
        ? (value as Record<string, unknown>)
        : {};
}

function responseText(
    value: unknown,
    provider: 'openai' | 'anthropic',
): string {
    const root = record(value);
    if (provider === 'openai' && root.status !== 'completed')
        throw new Error('AI response incomplete');
    const content =
        provider === 'anthropic'
            ? root.content
            : Array.isArray(root.output)
              ? root.output.flatMap((item: unknown) => {
                    const message = record(item);
                    return message.type === 'message' &&
                        Array.isArray(message.content)
                        ? message.content
                        : [];
                })
              : undefined;
    if (!Array.isArray(content)) throw new Error('AI response missing text');
    return content
        .flatMap((item: unknown) => {
            const block = record(item);
            return (block.type === 'text' || block.type === 'output_text') &&
                typeof block.text === 'string'
                ? [block.text]
                : [];
        })
        .join('\n');
}

export async function analyzeRun(
    report: RunReport,
    options: AiOptions,
    redact?: (text: string) => string,
    onRoute?: (label: string) => void,
): Promise<string> {
    const response = await withTimeout(
        options.timeoutMs ?? 30_000,
        async (signal) => {
            const { connection, label } = resolveAiRoute(options);
            onRoute?.(label);
            if ('transport' in connection && connection.transport === 'cli') {
                const { analyzeLocal } = await import('../ai-local/index.ts');
                return analyzeLocal(
                    structuredClone(report),
                    connection,
                    signal,
                );
            }
            if (
                'transport' in connection &&
                connection.transport === 'vscode'
            ) {
                const { analyzeVsCode } = await import('../ai-vscode/index.ts');
                return analyzeVsCode(
                    structuredClone(report),
                    connection,
                    signal,
                );
            }
            if (connection.provider === 'custom')
                return connection.analyze(structuredClone(report), { signal });
            const input = JSON.stringify(report);
            const value =
                connection.provider === 'openai'
                    ? await postJson(
                          'https://api.openai.com/v1/responses',
                          {
                              model: connection.model,
                              instructions: analysisInstructions,
                              input,
                              max_output_tokens: 1024,
                              store: false,
                          },
                          signal,
                          { authorization: `Bearer ${connection.apiKey}` },
                          true,
                      )
                    : await postJson(
                          'https://api.anthropic.com/v1/messages',
                          {
                              model: connection.model,
                              system: analysisInstructions,
                              max_tokens: 1024,
                              messages: [{ role: 'user', content: input }],
                          },
                          signal,
                          {
                              'x-api-key': connection.apiKey,
                              'anthropic-version': '2026-10-21',
                          },
                          true,
                      );
            return responseText(value, connection.provider);
        },
    );
    if (typeof response !== 'string')
        throw new Error('AI response missing text');
    const analysis = externalText(response, 1800, redact);
    if (!analysis) throw new Error('AI response empty');
    return analysis;
}
