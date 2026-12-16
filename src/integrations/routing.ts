import type {
    AiOptions,
    ApiAiConnection,
    DirectAiOptions,
    LocalCliConnection,
    RoutedAiOptions,
    VsCodeConnection,
} from './types.ts';

export function isCiEnvironment(
    env: Partial<Pick<NodeJS.ProcessEnv, 'CI'>> = process.env,
): boolean {
    const value = env.CI?.trim().toLowerCase();
    return Boolean(value && !['false', '0', 'no', 'off'].includes(value));
}

function value(input: ApiAiConnection['apiKey']): string {
    const result = typeof input === 'function' ? input() : input;
    if (
        typeof result !== 'string' ||
        !result.trim() ||
        result.length > 2048 ||
        /[\p{Cc}\p{Bidi_Control}]/u.test(result)
    )
        throw new Error('AI route unavailable');
    return result;
}

export type ResolvedAiConnection =
    | DirectAiOptions
    | LocalCliConnection
    | VsCodeConnection
    | {
          transport: 'api';
          provider: 'openai' | 'anthropic';
          apiKey: string;
          model: string;
      };

/** No fallback, credential discovery, or evaluation of the unused environment. */
export function resolveAiRoute(
    options: AiOptions,
    env: Partial<Pick<NodeJS.ProcessEnv, 'CI'>> = process.env,
): { connection: ResolvedAiConnection; label: string } {
    if (!('mode' in options))
        return {
            connection: options,
            label:
                options.provider === 'custom'
                    ? 'custom callback'
                    : `direct API / ${options.provider}`,
        };
    validateRouting(options);
    const route =
        options.mode === 'auto'
            ? isCiEnvironment(env)
                ? 'ci'
                : 'local'
            : options.mode;
    const configured = options[route];
    const connection =
        typeof configured === 'function' ? configured() : configured;
    if (
        !connection ||
        typeof connection !== 'object' ||
        Array.isArray(connection)
    )
        throw new Error('AI route unavailable');
    if (connection.transport === 'api') {
        if (
            connection.provider !== 'openai' &&
            connection.provider !== 'anthropic'
        )
            throw new Error('AI route unavailable');
        const apiKey = value(connection.apiKey);
        const model = value(connection.model);
        if (model.length > 200) throw new Error('AI route unavailable');
        return {
            connection: {
                transport: 'api',
                provider: connection.provider,
                apiKey,
                model,
            },
            label: `${route} API / ${connection.provider}`,
        };
    }
    if (route === 'ci') throw new Error('CI requires an API route');
    if (
        connection.transport === 'cli' &&
        ['codex', 'claude', 'copilot'].includes(connection.provider) &&
        connection.auth === 'existing-login'
    ) {
        if (
            connection.execution !== undefined &&
            connection.execution !== 'snapshot-only' &&
            connection.execution !== 'trusted-client'
        )
            throw new Error('AI route unavailable');
        for (const field of ['executable', 'model'] as const)
            if (connection[field] !== undefined) value(connection[field]);
        return { connection, label: `local CLI / ${connection.provider}` };
    }
    if (connection.transport === 'vscode') {
        value(connection.connectionFile);
        if (connection.workspace !== undefined) value(connection.workspace);
        return { connection, label: 'local VS Code / selected model' };
    }
    throw new Error('AI route unavailable');
}

/** Validates routing controls without evaluating route factories or credentials. */
export function validateRouting(options: RoutedAiOptions): void {
    if (!['auto', 'local', 'ci'].includes(options.mode))
        throw new TypeError('integrations.ai.mode must be auto, local or ci');
    if (
        options.onUnavailable !== undefined &&
        options.onUnavailable !== 'plain-results'
    )
        throw new TypeError(
            'integrations.ai.onUnavailable must be plain-results',
        );
}
