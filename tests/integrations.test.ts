import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import type {
    FullConfig,
    FullResult,
    Suite,
    TestCase,
    TestResult,
} from '@playwright/test/reporter';
import MixtapeReporter from '../src/index.ts';
import { resolveOptions, type MixtapeReporterOptions } from '../src/options.ts';
import { validateIntegrations } from '../src/integrations/config.ts';
import { createRunReport, externalText } from '../src/integrations/report.ts';
import {
    createSlackPayload,
    createTeamsPayload,
    type IntegrationsOptions,
    type RunReport,
} from '../src/integrations/index.ts';
import { runIntegrations } from '../src/integrations/coordinator.ts';
import { postJson, withTimeout } from '../src/integrations/http.ts';
import { displayWidth } from '../src/layout.ts';

const counts = {
    passed: 0,
    failed: 1,
    flaky: 0,
    skipped: 0,
    interrupted: 0,
    notRun: 0,
};
const finished: FullResult = {
    status: 'failed',
    duration: 1234,
    startTime: new Date('2026-12-15T12:00:00Z'),
};
const slack = {
    webhookUrl: 'https://hooks.slack.com/services/synthetic-fixture',
};
const teams = {
    webhookUrl: 'https://example.test/workflows/synthetic-fixture',
};

function attempt(
    status: TestResult['status'],
    error = '',
    retry = 0,
): TestResult {
    return {
        status,
        retry,
        duration: 10,
        errors: error ? [{ message: error }] : [],
        stdout: ['private captured output'],
        stderr: [],
        attachments: [{ name: 'trace', path: '/private/trace.zip' }],
    } as unknown as TestResult;
}

function testCase(
    title = 'Booking fails',
    results = [attempt('failed', 'Expected available booking')],
    outcome: ReturnType<TestCase['outcome']> = 'unexpected',
    expectedStatus: TestCase['expectedStatus'] = 'passed',
): TestCase {
    return {
        title,
        results,
        expectedStatus,
        retries: 1,
        location: {
            file: '/workspace/tests/private.spec.ts',
            line: 1,
            column: 1,
        },
        parent: { project: () => ({ name: 'API' }) },
        outcome: () => outcome,
        titlePath: () => ['', 'API', 'private.spec.ts', title],
    } as unknown as TestCase;
}

function report(options: IntegrationsOptions = {}): RunReport {
    return createRunReport(
        'Mixtape',
        [testCase()],
        finished,
        counts,
        [],
        options,
    );
}

async function capture(
    options: MixtapeReporterOptions,
    tests = [testCase()],
    result = finished,
) {
    let output = '';
    const stdout = mock.method(
        process.stdout,
        'write',
        (chunk: string | Uint8Array) => {
            output += chunk.toString();
            return true;
        },
    );
    try {
        const reporter = new MixtapeReporter({
            colorMode: 'bw',
            printFailureDetails: false,
            outputFile: false,
            ...options,
        });
        reporter.onBegin(
            {
                workers: 1,
                rootDir: '/workspace',
                shard: { current: 2, total: 3 },
            } as FullConfig,
            { allTests: () => tests } as Suite,
        );
        for (const item of tests)
            for (const itemResult of item.results)
                reporter.onTestEnd(item, itemResult);
        const pending = reporter.onEnd(result);
        assert.equal(
            reporter.onEnd(result),
            pending,
            'Completion must be idempotent',
        );
        await pending;
        await reporter.onExit();
        return output;
    } finally {
        stdout.mock.restore();
    }
}

test('integrations are off by default and disabled configurations never call fetch', async () => {
    const request = mock.method(globalThis, 'fetch', async () => {
        throw new Error('Unexpected network request');
    });
    try {
        for (const integrations of [
            undefined,
            false,
            {},
            { ai: false, slack: false, teams: false },
        ] as const) {
            const output = await capture(
                integrations === undefined ? {} : { integrations },
            );
            assert.doesNotMatch(output, /AI ANALYSIS|INTEGRATIONS/);
        }
        assert.equal(request.mock.callCount(), 0);
    } finally {
        request.mock.restore();
    }
});

test('validates integration configuration without echoing secret inputs', () => {
    const invalid: unknown[] = [
        true,
        [],
        { ai: true },
        { slack: [] },
        { dryRun: 'yes' },
        { redactText: 'invalid' },
        { ai: { provider: 'codex' } },
        { ai: { provider: 'custom', analyze: 'invalid' } },
        { ai: { provider: 'openai', apiKey: 'synthetic', model: '' } },
        {
            ai: {
                provider: 'openai',
                apiKey: 'synthetic\nheader',
                model: 'chosen',
            },
        },
        { slack: { webhookUrl: 'http://example.test/secret-token' } },
        { teams: { webhookUrl: 'https://user:secret-token@example.test' } },
        { teams: { webhookUrl: 'secret-token' } },
        { slack: { ...slack, timeoutMs: 0 } },
        { slack: { ...slack, timeoutMs: 120001 } },
        { slack: { ...slack, includeAi: 'yes' } },
        { teams: { ...teams, includeFailures: 1 } },
        { slack: { ...slack, when: 'never' } },
        { context: { runUrl: 'javascript:secret-token' } },
        { context: { branch: '\u001b[2Jsecret-token' } },
    ];
    for (const input of invalid)
        assert.throws(
            () =>
                resolveOptions({ integrations: input as IntegrationsOptions }),
            (error: Error) => {
                assert.doesNotMatch(error.message, /secret-token|synthetic/);
                return true;
            },
        );
    const original: IntegrationsOptions = {
        slack: { ...slack },
        context: { branch: 'main' },
    };
    const resolved = validateIntegrations(original)!;
    if (original.slack) original.slack.webhookUrl = 'https://changed.test';
    assert.equal(resolved.slack && resolved.slack.webhookUrl, slack.webhookUrl);
});

test('run snapshots retain failure semantics, bound context and omit captured output and paths', () => {
    const tests = [
        testCase(
            'known defect',
            [attempt('failed', 'expected failure')],
            'expected',
            'failed',
        ),
        testCase(
            'flaky',
            [attempt('failed', 'first error'), attempt('passed', '', 1)],
            'flaky',
        ),
        testCase('unexpected pass', [attempt('passed')]),
        testCase('interrupted', [attempt('interrupted')]),
        testCase('not run', [], 'skipped'),
        ...Array.from({ length: 20 }, () =>
            testCase('secret-title\u001b[2J\u202e', [
                attempt('failed', 'secret-error'.repeat(1000)),
            ]),
        ),
    ];
    const data = createRunReport(
        'secret-title',
        tests,
        finished,
        counts,
        [{ message: 'secret-global' }],
        {
            redactText: (text) => text.replaceAll('secret', 'REDACTED'),
            context: { environment: 'secret-env', branch: 'secret-branch' },
        },
        { current: 1, total: 2 },
    );
    assert.equal(data.issues.length, 15);
    assert.equal(data.omittedIssues, 9);
    assert.equal(data.issues[0]?.status, 'flaky');
    assert.deepEqual(data.issues[0]?.errors, ['first error']);
    assert.equal(data.issues[0]?.attempts, 2);
    assert.deepEqual(data.shard, { current: 1, total: 2 });
    assert.ok(
        data.issues.every((issue) =>
            issue.errors.every((error) => error.length <= 500),
        ),
    );
    const serialized = JSON.stringify(data);
    assert.doesNotMatch(
        serialized,
        /secret|known defect|private captured output|trace.zip|private.spec/,
    );
    assert.match(serialized, /REDACTED-global/);
    assert.deepEqual(data.counts, counts);
    assert.equal(externalText('🎵'.repeat(1000), 10), '🎵'.repeat(10));
});

test('AI analysis appears in the existing final mix and independently in Slack or Teams', async () => {
    const requests: { url: string; payload: unknown; init: RequestInit }[] = [];
    const request = mock.method(
        globalThis,
        'fetch',
        async (url: string | URL | Request, init: RequestInit) => {
            requests.push({
                url: String(url),
                payload: JSON.parse(String(init.body)) as unknown,
                init,
            });
            return new Response('ok');
        },
    );
    let called = 0;
    try {
        const output = await capture({
            integrations: {
                ai: {
                    provider: 'custom',
                    analyze: async (data, { signal }) => {
                        called++;
                        assert.equal(signal.aborted, false);
                        assert.deepEqual(data.shard, { current: 2, total: 3 });
                        data.counts.failed = 999;
                        return '- Shared availability issue.\n- Verify the booking preconditions.\u001b[2J\u001b]52;c;bad\u0007\u202e';
                    },
                },
                slack: { ...slack, includeAi: false },
                teams,
            },
        });
        assert.equal(called, 1);
        assert.equal(requests.length, 2);
        assert.doesNotMatch(
            JSON.stringify(requests[0]?.payload),
            /Shared availability issue|Expected available/,
        );
        assert.match(
            JSON.stringify(requests[1]?.payload),
            /Shared availability issue/,
        );
        assert.ok(
            requests.every(
                (item) =>
                    item.init.redirect === 'error' && item.init.signal?.aborted,
            ),
        );
        assert.match(output, /AI ANALYSIS/);
        assert.match(
            output.replaceAll(/\s+/g, ' '),
            /Shared availability issue/,
        );
        assert.match(output, /Slack: sent/);
        assert.match(output, /Teams: sent/);
        assert.match(output, /failed: 1/);
        assert.doesNotMatch(output, /999|52;c;/);
        assert.equal(output.includes('\u001b'), false);
        assert.equal(output.includes('\u202e'), false);
        for (const line of output.trimEnd().split('\n'))
            assert.ok(displayWidth(line) <= 79);
    } finally {
        request.mock.restore();
    }
});

test('multibyte issue snapshots and connector payloads fit their byte budgets', () => {
    const symbol = '🎵';
    const tests = Array.from({ length: 30 }, () =>
        testCase(symbol.repeat(200), [attempt('failed', symbol.repeat(500))]),
    );
    for (const item of tests) {
        item.results[0]!.errors.push({ message: symbol.repeat(500) });
        item.parent.project = () =>
            ({ name: symbol.repeat(100) }) as ReturnType<
                TestCase['parent']['project']
            >;
    }
    const data = createRunReport(
        symbol.repeat(150),
        tests,
        finished,
        counts,
        Array.from({ length: 5 }, () => ({ message: symbol.repeat(500) })),
        {
            context: {
                branch: symbol.repeat(100),
                environment: symbol.repeat(100),
                runUrl: `https://example.test/${'a'.repeat(950)}`,
                reportUrl: `https://example.test/${'b'.repeat(950)}`,
            },
        },
    );
    assert.ok(data.issues.length < 15);
    assert.equal(data.omittedIssues, tests.length - data.issues.length);
    assert.ok(Buffer.byteLength(JSON.stringify(data.issues)) <= 20 * 1024);
    const modelBody = JSON.stringify({ input: JSON.stringify(data) });
    assert.ok(Buffer.byteLength(modelBody) < 64 * 1024);
    assert.ok(
        Buffer.byteLength(
            JSON.stringify(
                createSlackPayload(data, symbol.repeat(1800), {
                    includeFailures: true,
                }),
            ),
        ) <
            64 * 1024,
    );
    assert.ok(
        Buffer.byteLength(
            JSON.stringify(
                createTeamsPayload(data, symbol.repeat(1800), {
                    includeFailures: true,
                }),
            ),
        ) <
            28 * 1024,
    );
});

test('plain delivery works without AI and connector failures remain isolated', async () => {
    const request = mock.method(
        globalThis,
        'fetch',
        async (url: string | URL | Request) => {
            return String(url).includes('slack')
                ? new Response('secret response', { status: 500 })
                : new Response('ok');
        },
    );
    try {
        const output = await capture({ integrations: { slack, teams } });
        assert.equal(
            request.mock.callCount(),
            2,
            'No automatic duplicate-message retries',
        );
        assert.match(
            output.replaceAll(/\s+/g, ' '),
            /Slack: delivery failed; test outcome unchanged/,
        );
        assert.match(output, /Teams: sent/);
        assert.doesNotMatch(
            output,
            /AI ANALYSIS|secret response|synthetic-fixture/,
        );
    } finally {
        request.mock.restore();
    }
});

test('provider errors fall back to plain results without leaking error text', async () => {
    const payloads: string[] = [];
    const request = mock.method(
        globalThis,
        'fetch',
        async (_url: unknown, init: RequestInit) => {
            payloads.push(String(init.body));
            return new Response('ok');
        },
    );
    try {
        const output = await capture({
            integrations: {
                ai: {
                    provider: 'custom',
                    analyze: () => {
                        throw new Error('secret API key in provider error');
                    },
                },
                slack,
                teams,
            },
        });
        assert.equal(payloads.length, 2);
        assert.match(
            output.replaceAll(/\s+/g, ' '),
            /AI analysis unavailable; plain results retained/,
        );
        assert.doesNotMatch(output, /secret API key|AI ANALYSIS/);
        assert.ok(
            payloads.every(
                (payload) => !payload.includes('AI failure analysis'),
            ),
        );
    } finally {
        request.mock.restore();
    }
});

test('OpenAI and Anthropic use bounded stateless requests and parse their HTTP response formats', async () => {
    for (const provider of ['openai', 'anthropic'] as const) {
        let call: RequestInit | undefined;
        const request = mock.method(
            globalThis,
            'fetch',
            async (url: string | URL | Request, init: RequestInit) => {
                assert.equal(
                    String(url),
                    provider === 'openai'
                        ? 'https://api.openai.com/v1/responses'
                        : 'https://api.anthropic.com/v1/messages',
                );
                call = init;
                return Response.json(
                    provider === 'openai'
                        ? {
                              status: 'completed',
                              output: [
                                  { type: 'reasoning', summary: [] },
                                  {
                                      type: 'message',
                                      content: [
                                          {
                                              type: 'output_text',
                                              text: '- Check shared setup.',
                                          },
                                      ],
                                  },
                              ],
                          }
                        : {
                              content: [
                                  { type: 'thinking', thinking: 'hidden' },
                                  {
                                      type: 'text',
                                      text: '- Check shared setup.',
                                  },
                              ],
                          },
                );
            },
        );
        try {
            const result = await runIntegrations(report(), {
                ai: {
                    provider,
                    apiKey: 'synthetic-key',
                    model: 'user-chosen-model',
                },
            });
            assert.equal(result.analysis, '- Check shared setup.');
            assert.ok(call);
            const body = JSON.parse(String(call.body)) as Record<
                string,
                unknown
            >;
            assert.equal(body.model, 'user-chosen-model');
            assert.doesNotMatch(
                JSON.stringify(body),
                /synthetic-key|stdout|attachments|private.spec/,
            );
            assert.match(String(body.instructions ?? body.system), /untrusted/);
            if (provider === 'openai') {
                assert.equal(body.store, false);
                assert.equal(body.max_output_tokens, 1024);
                assert.deepEqual(call.headers, {
                    authorization: 'Bearer synthetic-key',
                    'content-type': 'application/json',
                });
            } else {
                assert.equal(body.max_tokens, 1024);
                assert.deepEqual(call.headers, {
                    'x-api-key': 'synthetic-key',
                    'anthropic-version': '2026-10-21',
                    'content-type': 'application/json',
                });
            }
        } finally {
            request.mock.restore();
        }
    }
});

test('timeouts bound custom analysis and webhook delivery and abort their signals', async () => {
    let providerSignal: AbortSignal | undefined;
    let deliverySignal: AbortSignal | null | undefined;
    const request = mock.method(
        globalThis,
        'fetch',
        async (_url: unknown, init: RequestInit) => {
            deliverySignal = init.signal;
            return new Promise<Response>(() => undefined);
        },
    );
    try {
        const result = await runIntegrations(report(), {
            ai: {
                provider: 'custom',
                timeoutMs: 5,
                analyze: async (_data, { signal }) => {
                    providerSignal = signal;
                    return new Promise<string>(() => undefined);
                },
            },
            slack: { ...slack, timeoutMs: 5 },
        });
        assert.equal(providerSignal?.aborted, true);
        assert.equal(deliverySignal?.aborted, true);
        assert.equal(result.analysis, undefined);
        assert.deepEqual(result.notices, [
            'AI analysis unavailable; plain results retained.',
            'Slack: delivery failed; test outcome unchanged.',
        ]);
    } finally {
        request.mock.restore();
    }
});

test('dry runs invoke neither AI nor webhooks; on-failure includes flaky runs and global errors', async () => {
    let analyzed = 0;
    const request = mock.method(
        globalThis,
        'fetch',
        async () => new Response('ok'),
    );
    const ai = {
        provider: 'custom' as const,
        analyze: () => {
            analyzed++;
            return '- Check setup.';
        },
    };
    try {
        await runIntegrations(report(), { dryRun: true, ai, slack, teams });
        assert.equal(analyzed, 0);
        assert.equal(request.mock.callCount(), 0);
        const passed = report();
        passed.status = 'passed';
        passed.counts = { ...counts, passed: 1, failed: 0 };
        passed.issues = [];
        const config: IntegrationsOptions = {
            ai,
            slack: { ...slack, when: 'on-failure' },
            teams: { ...teams, when: 'on-failure' },
        };
        await runIntegrations(passed, config);
        assert.equal(analyzed, 0);
        assert.equal(request.mock.callCount(), 0);
        passed.counts.flaky = 1;
        await runIntegrations(passed, config);
        passed.counts.flaky = 0;
        passed.globalErrors = ['Setup failed'];
        await runIntegrations(passed, config);
        assert.equal(analyzed, 2);
        assert.equal(request.mock.callCount(), 4);
        const terminalHidden = await runIntegrations(report(), {
            ai: { ...ai, showInTerminal: false },
        });
        assert.equal(terminalHidden.analysis, undefined);
    } finally {
        request.mock.restore();
    }
});

test('redaction runs before requests and on model output; failures cancel all delivery', async () => {
    const requests: string[] = [];
    const request = mock.method(
        globalThis,
        'fetch',
        async (_url: unknown, init: RequestInit) => {
            requests.push(String(init.body));
            return new Response('ok');
        },
    );
    try {
        const output = await capture({
            integrations: {
                ai: {
                    provider: 'custom',
                    analyze: (data) => {
                        assert.doesNotMatch(JSON.stringify(data), /Booking/);
                        return '- Booking setup needs review.';
                    },
                },
                redactText: (text) => text.replaceAll('Booking', '[redacted]'),
                slack: { ...slack, includeFailures: true },
            },
        });
        assert.doesNotMatch(requests.join(), /Booking/);
        assert.match(output, /\[redacted\] setup/);
        requests.length = 0;
        const blocked = await capture({
            integrations: {
                slack,
                teams,
                redactText: () => {
                    throw new Error('secret redactor error');
                },
            },
        });
        assert.equal(requests.length, 0);
        assert.match(
            blocked.replaceAll(/\s+/g, ' '),
            /Integrations unavailable/,
        );
        assert.doesNotMatch(blocked, /secret redactor/);
    } finally {
        request.mock.restore();
    }
});

test('payload builders keep mentions and markup literal and omit AI and failures independently', () => {
    const data = report();
    data.title = '<!channel> *Run*';
    data.issues[0]!.title = '<@user> [click](https://untrusted.test)';
    data.context = {
        runUrl: 'https://example.test/run',
        reportUrl: 'https://example.test/report',
    };
    const slackPayload = createSlackPayload(data, '- Model suggestion.', {
        includeFailures: true,
    });
    assert.equal(slackPayload.mrkdwn, false);
    assert.doesNotMatch(slackPayload.text, /<!channel>|<@user>/);
    assert.ok(
        slackPayload.blocks.every(
            (block) => !('text' in block) || block.text?.type === 'plain_text',
        ),
    );
    const teamsPayload = createTeamsPayload(data, '- Model suggestion.', {
        includeFailures: true,
    });
    assert.match(
        JSON.stringify(teamsPayload),
        /application\/vnd.microsoft.card.adaptive/,
    );
    assert.ok(
        teamsPayload.attachments[0]!.content.body.some((block) =>
            block.text.includes('\\[click\\]\\(https:'),
        ),
    );
    assert.equal(teamsPayload.attachments[0]!.content.actions.length, 2);
    for (const create of [createSlackPayload, createTeamsPayload]) {
        const without = JSON.stringify(
            create(data, '- Model suggestion.', { includeAi: false }),
        );
        assert.doesNotMatch(
            without,
            /Model suggestion|untrusted.test|Expected available booking/,
        );
    }
});

test('HTTP helpers reject redirects, oversized bodies, malformed JSON and oversized responses', async () => {
    let canceled = false;
    const request = mock.method(
        globalThis,
        'fetch',
        async () =>
            new Response(
                new ReadableStream({
                    pull(controller) {
                        controller.enqueue(new Uint8Array(65 * 1024));
                    },
                    cancel() {
                        canceled = true;
                    },
                }),
            ),
    );
    try {
        await assert.rejects(
            withTimeout(1000, async (signal) =>
                postJson(slack.webhookUrl, {}, signal, {}, true),
            ),
            /response exceeds budget/,
        );
        assert.equal(canceled, true);
        await assert.rejects(
            postJson(
                slack.webhookUrl,
                'x'.repeat(70 * 1024),
                new AbortController().signal,
            ),
            /payload exceeds budget/,
        );
        assert.equal(request.mock.callCount(), 1);
        request.mock.mockImplementation(
            async () =>
                new Response('secret redirect response', { status: 302 }),
        );
        await assert.rejects(
            postJson(slack.webhookUrl, {}, new AbortController().signal),
            /request failed/,
        );
        request.mock.mockImplementation(
            async () => new Response('malformed JSON'),
        );
        await assert.rejects(
            postJson(
                slack.webhookUrl,
                {},
                new AbortController().signal,
                {},
                true,
            ),
        );
    } finally {
        request.mock.restore();
    }
});

test('empty, incomplete and malformed provider responses do not prevent plain delivery', async () => {
    for (const value of [
        { status: 'incomplete', output: [] },
        {
            status: 'completed',
            output: [
                {
                    type: 'message',
                    content: [{ type: 'refusal', refusal: 'No' }],
                },
            ],
        },
        {},
        {
            status: 'completed',
            output: [
                {
                    type: 'message',
                    content: [{ type: 'output_text', text: '' }],
                },
            ],
        },
    ]) {
        const request = mock.method(globalThis, 'fetch', async (url: unknown) =>
            String(url).includes('openai')
                ? Response.json(value)
                : new Response('ok'),
        );
        try {
            const result = await runIntegrations(report(), {
                ai: {
                    provider: 'openai',
                    apiKey: 'synthetic',
                    model: 'chosen',
                },
                slack,
            });
            assert.equal(result.analysis, undefined);
            assert.equal(request.mock.callCount(), 2);
            assert.deepEqual(result.notices, [
                'AI analysis unavailable; plain results retained.',
                'Slack: sent.',
            ]);
        } finally {
            request.mock.restore();
        }
    }
});
