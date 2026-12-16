import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateIntegrations } from '../src/integrations/config.ts';
import { runIntegrations } from '../src/integrations/coordinator.ts';
import {
    isCiEnvironment,
    resolveAiRoute,
} from '../src/integrations/routing.ts';
import type {
    ApiAiConnection,
    DirectAiOptions,
    LocalAiConnection,
    RoutedAiOptions,
    RunReport,
} from '../src/integrations/types.ts';

const local: LocalAiConnection = {
    transport: 'cli',
    provider: 'codex',
    auth: 'existing-login',
};
const api: ApiAiConnection = {
    transport: 'api',
    provider: 'openai',
    apiKey: 'synthetic-fixture-key',
    model: 'synthetic-model',
};
const report: RunReport = {
    title: 'Synthetic route regression',
    status: 'failed',
    startTime: '2026-12-15T12:00:00.000Z',
    durationMs: 100,
    total: 1,
    counts: {
        passed: 0,
        failed: 1,
        flaky: 0,
        skipped: 0,
        interrupted: 0,
        notRun: 0,
    },
    issues: [],
    omittedIssues: 0,
    globalErrors: [],
    context: {},
};

test('automatic routing recognizes false-like CI values while explicit modes override the environment', () => {
    const automatic: RoutedAiOptions = { mode: 'auto', local, ci: api };
    assert.equal(isCiEnvironment({}), false);
    for (const value of ['', ' ', 'false', ' FALSE ', '0', 'no', 'OFF']) {
        assert.equal(isCiEnvironment({ CI: value }), false);
        assert.equal(
            resolveAiRoute(automatic, { CI: value }).connection,
            local,
        );
    }
    for (const value of ['true', '1', 'yes', 'on', 'build-system']) {
        assert.equal(isCiEnvironment({ CI: value }), true);
        assert.deepEqual(
            resolveAiRoute(automatic, { CI: value }).connection,
            api,
        );
    }
    assert.equal(
        resolveAiRoute({ ...automatic, mode: 'local' }, { CI: '1' }).connection,
        local,
    );
    assert.deepEqual(
        resolveAiRoute({ ...automatic, mode: 'ci' }, {}).connection,
        api,
    );
});

test('legacy direct-provider and trusted callback options remain usable without routing', () => {
    const direct: DirectAiOptions = {
        provider: 'anthropic',
        apiKey: 'synthetic-key',
        model: 'synthetic-model',
    };
    const callback: DirectAiOptions = {
        provider: 'custom',
        analyze: () => '- Synthetic callback.',
    };
    for (const option of [direct, callback]) {
        assert.equal(resolveAiRoute(option, { CI: '1' }).connection, option);
        assert.equal(resolveAiRoute(option, {}).connection, option);
    }
});

test('validation and local selection never inspect the unused CI branch or evaluate its credentials', () => {
    let unusedReads = 0;
    const settings: RoutedAiOptions = {
        mode: 'local',
        local: () => local,
        get ci(): ApiAiConnection {
            unusedReads++;
            throw new Error('Unused synthetic credential route must not run');
        },
    };
    const validated = validateIntegrations({ ai: settings });
    assert.ok(validated?.ai);
    assert.equal(unusedReads, 0);
    assert.equal(resolveAiRoute(validated.ai, { CI: '1' }).connection, local);
    assert.equal(unusedReads, 0);
});

test('CI resolves only its selected lazy credentials and never touches editor or CLI configuration', () => {
    let keyReads = 0;
    let modelReads = 0;
    let localReads = 0;
    const settings: RoutedAiOptions = {
        mode: 'auto',
        get local(): LocalAiConnection {
            localReads++;
            throw new Error('A CI process must not inspect a desktop route');
        },
        ci: () => ({
            transport: 'api',
            provider: 'anthropic',
            apiKey: () => {
                keyReads++;
                return 'synthetic-lazy-key';
            },
            model: () => {
                modelReads++;
                return 'synthetic-lazy-model';
            },
        }),
    };
    const validated = validateIntegrations({ ai: settings });
    assert.ok(validated?.ai);
    assert.deepEqual([keyReads, modelReads, localReads], [0, 0, 0]);
    assert.deepEqual(resolveAiRoute(validated.ai, { CI: 'true' }).connection, {
        transport: 'api',
        provider: 'anthropic',
        apiKey: 'synthetic-lazy-key',
        model: 'synthetic-lazy-model',
    });
    assert.deepEqual([keyReads, modelReads, localReads], [1, 1, 0]);
});

test('an unavailable selected route never falls back to another provider or local login', () => {
    let fallbacks = 0;
    const unused = () => {
        fallbacks++;
        return local;
    };
    for (const ci of [
        false,
        undefined,
        () => undefined,
        { ...api, apiKey: undefined },
        { ...api, model: undefined },
    ] as const) {
        assert.throws(
            () =>
                resolveAiRoute(
                    {
                        mode: 'ci',
                        local: unused,
                        ...(ci === undefined ? {} : { ci }),
                    },
                    {},
                ),
            /unavailable/,
        );
    }
    assert.throws(
        () =>
            resolveAiRoute(
                {
                    mode: 'local',
                    local: false,
                    ci: () => {
                        fallbacks++;
                        return api;
                    },
                },
                {},
            ),
        /unavailable/,
    );
    assert.equal(fallbacks, 0);
});

test('dry-run and successful failure-only runs leave all lazy routes untouched', async (t) => {
    let routeReads = 0;
    t.mock.method(globalThis, 'fetch', () => {
        throw new Error('No request is permitted');
    });
    const settings: RoutedAiOptions = {
        mode: 'ci',
        get local(): LocalAiConnection {
            routeReads++;
            throw new Error('Unexpected local lookup');
        },
        get ci(): ApiAiConnection {
            routeReads++;
            throw new Error('Unexpected CI lookup');
        },
    };
    const validated = validateIntegrations({ ai: settings, dryRun: true });
    assert.ok(validated);
    const preview = await runIntegrations(report, validated);
    assert.ok(preview.notices.some((notice) => /dry run/.test(notice)));
    await runIntegrations(
        {
            ...report,
            status: 'passed',
            counts: { ...report.counts, failed: 0, passed: 1 },
        },
        { ai: settings },
    );
    assert.equal(routeReads, 0);
});

test('CI API failures retain plain Slack and Teams delivery without exposing provider diagnostics', async (t) => {
    const sent: { destination: string; body: string }[] = [];
    t.mock.method(
        globalThis,
        'fetch',
        async (url: unknown, init?: RequestInit) => {
            const destination = String(url);
            if (destination === 'https://api.openai.com/v1/responses')
                return new Response('synthetic-private-provider-diagnostic', {
                    status: 401,
                });
            sent.push({ destination, body: String(init?.body) });
            return new Response('{}', { status: 200 });
        },
    );
    let localReads = 0;
    const result = await runIntegrations(report, {
        ai: {
            mode: 'ci',
            ci: api,
            local: () => {
                localReads++;
                return local;
            },
        },
        slack: {
            webhookUrl: 'https://hooks.slack.com/services/synthetic-route',
        },
        teams: { webhookUrl: 'https://example.test/workflows/synthetic-route' },
    });
    assert.equal(result.analysis, undefined);
    assert.ok(result.notices.some((notice) => /unavailable/.test(notice)));
    assert.ok(result.notices.includes('Slack: sent.'));
    assert.ok(result.notices.includes('Teams: sent.'));
    assert.equal(sent.length, 2);
    assert.equal(localReads, 0);
    assert.doesNotMatch(
        JSON.stringify(result) + JSON.stringify(sent),
        /synthetic-private-provider-diagnostic|synthetic-fixture-key|AI ANALYSIS/,
    );
});

test('a routed API response is redacted before terminal analysis is returned', async (t) => {
    t.mock.method(
        globalThis,
        'fetch',
        async () =>
            new Response(
                JSON.stringify({
                    status: 'completed',
                    output: [
                        {
                            type: 'message',
                            content: [
                                {
                                    type: 'output_text',
                                    text: '- Synthetic account marker.',
                                },
                            ],
                        },
                    ],
                }),
                { headers: { 'content-type': 'application/json' } },
            ),
    );
    const result = await runIntegrations(report, {
        ai: { mode: 'ci', ci: api },
        redactText: (text) =>
            text.replaceAll('Synthetic account marker', '[redacted fixture]'),
    });
    assert.equal(result.analysis, '- [redacted fixture].');
});
