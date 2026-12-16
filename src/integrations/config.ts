import type { IntegrationsOptions } from './types.ts';
import { validateRouting } from './routing.ts';

function object(value: unknown, name: string): asserts value is object {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new TypeError(`${name} must be an object or false`);
}

function text(value: unknown, name: string, maximum = 2048): void {
    if (
        typeof value !== 'string' ||
        !value.trim() ||
        value.length > maximum ||
        /[\p{Cc}\p{Bidi_Control}]/u.test(value)
    )
        throw new TypeError(
            `${name} must be nonempty text within its size limit`,
        );
}

export function httpsUrl(value: unknown, name: string): string {
    text(value, name, 4096);
    try {
        const url = new URL(value as string);
        if (
            url.protocol !== 'https:' ||
            url.username ||
            url.password ||
            url.hash
        )
            throw new Error();
        return url.href;
    } catch {
        // URL parser errors can contain the original secret-bearing URL.
        throw new TypeError(
            `${name} must be HTTPS without credentials or a fragment`,
        );
    }
}

export function validateIntegrations(
    options: IntegrationsOptions | false | undefined,
): IntegrationsOptions | undefined {
    if (options === undefined || options === false) return undefined;
    object(options, 'integrations');
    if (options.dryRun !== undefined && typeof options.dryRun !== 'boolean')
        throw new TypeError('integrations.dryRun must be a boolean');
    if (
        options.redactText !== undefined &&
        typeof options.redactText !== 'function'
    )
        throw new TypeError('integrations.redactText must be a function');
    if (options.context !== undefined) {
        object(options.context, 'integrations.context');
        for (const key of ['environment', 'branch'] as const)
            if (options.context[key] !== undefined)
                text(options.context[key], `integrations.context.${key}`, 200);
        for (const key of ['runUrl', 'reportUrl'] as const)
            if (options.context[key] !== undefined) {
                text(options.context[key], `integrations.context.${key}`, 1000);
                httpsUrl(options.context[key], `integrations.context.${key}`);
            }
    }
    for (const key of ['ai', 'slack', 'teams'] as const) {
        const item = options[key];
        if (item === undefined || item === false) continue;
        object(item, `integrations.${key}`);
        if (
            item.when !== undefined &&
            item.when !== 'always' &&
            item.when !== 'on-failure'
        )
            throw new TypeError(
                `integrations.${key}.when must be always or on-failure`,
            );
        if (
            item.timeoutMs !== undefined &&
            (!Number.isSafeInteger(item.timeoutMs) ||
                item.timeoutMs < 1 ||
                item.timeoutMs > 120_000)
        )
            throw new TypeError(
                `integrations.${key}.timeoutMs must be an integer from 1 to 120000`,
            );
    }
    if (options.ai) {
        const ai = options.ai;
        if (
            ai.showInTerminal !== undefined &&
            typeof ai.showInTerminal !== 'boolean'
        )
            throw new TypeError(
                'integrations.ai.showInTerminal must be a boolean',
            );
        if ('mode' in ai) {
            validateRouting(ai);
        } else if (ai.provider === 'custom') {
            if (typeof ai.analyze !== 'function')
                throw new TypeError(
                    'integrations.ai.analyze must be a function',
                );
        } else if (ai.provider === 'openai' || ai.provider === 'anthropic') {
            text(ai.apiKey, 'integrations.ai.apiKey');
            text(ai.model, 'integrations.ai.model', 200);
        } else
            throw new TypeError(
                'integrations.ai.provider must be openai, anthropic or custom',
            );
    }
    for (const key of ['slack', 'teams'] as const) {
        const item = options[key];
        if (!item) continue;
        httpsUrl(item.webhookUrl, `integrations.${key}.webhookUrl`);
        for (const field of ['includeAi', 'includeFailures'] as const)
            if (item[field] !== undefined && typeof item[field] !== 'boolean')
                throw new TypeError(
                    `integrations.${key}.${field} must be a boolean`,
                );
    }
    if (!options.ai && !options.slack && !options.teams) return undefined;
    return {
        ...options,
        ...(options.ai
            ? { ai: 'mode' in options.ai ? options.ai : { ...options.ai } }
            : {}),
        ...(options.slack ? { slack: { ...options.slack } } : {}),
        ...(options.teams ? { teams: { ...options.teams } } : {}),
        ...(options.context ? { context: { ...options.context } } : {}),
    };
}
