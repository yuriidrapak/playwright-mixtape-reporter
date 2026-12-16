import assert from 'node:assert/strict';
import {
    chmod,
    lstat,
    mkdtemp,
    readFile,
    realpath,
    rm,
    symlink,
    writeFile,
} from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { LanguageModelChat, LanguageModelChatResponse } from 'vscode';
import { analyzeVsCode } from '../src/ai-vscode/index.ts';
import {
    maximumAnalysisBytes,
    receiveFrame,
    record,
    sendFrame,
    type ConnectionDescriptor,
} from '../src/ai-vscode/protocol.ts';
import { createRunReport } from '../src/integrations/report.ts';
import { runIntegrations } from '../src/integrations/coordinator.ts';
import { startBridge } from '../vscode/src/bridge.ts';
import {
    modelAnalyzer,
    requestModel,
    type ModelHost,
} from '../vscode/src/model.ts';

const snapshot = () =>
    createRunReport(
        '🧪'.repeat(160),
        [],
        {
            status: 'failed',
            duration: 1500,
            startTime: new Date('2026-12-15T12:00:00Z'),
        },
        {
            passed: 0,
            failed: 0,
            flaky: 0,
            skipped: 0,
            interrupted: 0,
            notRun: 0,
        },
        [{ message: 'Synthetic timeout; no source or captured output.' }],
        { context: { environment: 'local' } },
    );
const temporary = () => mkdtemp(join(tmpdir(), 'mixtape-bridge-test-'));
const controller = () => new AbortController();

test('VS Code IPC carries actual bounded Unicode snapshots through routed analysis and reconnects', async () => {
    const workspace = await temporary();
    const report = snapshot();
    assert.equal(report.title.length, 300);
    let calls = 0;
    const bridge = await startBridge({
        workspace,
        model: 'synthetic/model',
        analyze: async (received) => {
            assert.deepEqual(received, report);
            calls++;
            return '- Review the synthetic timeout.';
        },
    });
    try {
        const result = await runIntegrations(report, {
            ai: {
                mode: 'local',
                local: {
                    transport: 'vscode',
                    workspace,
                    connectionFile: bridge.connectionFile,
                },
            },
        });
        assert.equal(result.analysis, '- Review the synthetic timeout.');
        assert.ok(result.notices.some((notice) => /VS Code/.test(notice)));
        assert.equal(calls, 1);
        if (process.platform !== 'win32') {
            assert.equal(
                (await lstat(bridge.connectionFile)).mode & 0o777,
                0o600,
            );
        }
        await bridge.dispose();
        await assert.rejects(
            analyzeVsCode(
                report,
                {
                    transport: 'vscode',
                    workspace,
                    connectionFile: bridge.connectionFile,
                },
                controller().signal,
            ),
            /VS Code analysis unavailable/,
        );
        const reconnected = await startBridge({
            workspace,
            model: 'synthetic/other-model',
            analyze: async () => '- Reconnected.',
        });
        try {
            assert.equal(
                await analyzeVsCode(
                    report,
                    {
                        transport: 'vscode',
                        workspace,
                        connectionFile: reconnected.connectionFile,
                    },
                    controller().signal,
                ),
                '- Reconnected.',
            );
        } finally {
            await reconnected.dispose();
        }
    } finally {
        await bridge.dispose();
        await rm(workspace, { recursive: true, force: true });
    }
});

test('VS Code descriptor rejects another workspace, missing connections and unsafe file modes', async () => {
    const workspace = await temporary();
    const other = await temporary();
    let called = false;
    const bridge = await startBridge({
        workspace,
        model: 'synthetic/model',
        analyze: async () => {
            called = true;
            return '- Unused.';
        },
    });
    try {
        for (const options of [
            {
                transport: 'vscode' as const,
                workspace: other,
                connectionFile: bridge.connectionFile,
            },
            {
                transport: 'vscode' as const,
                workspace,
                connectionFile: join(workspace, 'missing.json'),
            },
        ])
            await assert.rejects(
                analyzeVsCode(snapshot(), options, controller().signal),
                /VS Code analysis unavailable/,
            );
        if (process.platform !== 'win32') {
            await chmod(bridge.connectionFile, 0o644);
            await assert.rejects(
                analyzeVsCode(
                    snapshot(),
                    {
                        transport: 'vscode',
                        workspace,
                        connectionFile: bridge.connectionFile,
                    },
                    controller().signal,
                ),
                /VS Code analysis unavailable/,
            );
        }
        assert.equal(called, false);
    } finally {
        await bridge.dispose();
        await rm(workspace, { recursive: true, force: true });
        await rm(other, { recursive: true, force: true });
    }
});

test(
    'VS Code descriptor symlinks are refused before reading the destination',
    { skip: process.platform === 'win32' },
    async () => {
        const workspace = await temporary();
        const bridge = await startBridge({
            workspace,
            model: 'synthetic/model',
            analyze: async () => '- Unused.',
        });
        try {
            const linked = join(workspace, 'connection.json');
            await symlink(bridge.connectionFile, linked);
            await assert.rejects(
                analyzeVsCode(
                    snapshot(),
                    { transport: 'vscode', workspace, connectionFile: linked },
                    controller().signal,
                ),
                /VS Code analysis unavailable/,
            );
        } finally {
            await bridge.dispose();
            await rm(workspace, { recursive: true, force: true });
        }
    },
);

test('VS Code authenticates the client before analysis and never echoes forged request content', async () => {
    const workspace = await temporary();
    let called = false;
    const bridge = await startBridge({
        workspace,
        model: 'synthetic/model',
        analyze: async () => {
            called = true;
            return '- Unused.';
        },
    });
    try {
        const descriptor = JSON.parse(
            await readFile(bridge.connectionFile, 'utf8'),
        ) as ConnectionDescriptor;
        const socket = createConnection(descriptor.endpoint);
        socket.on('error', () => {});
        try {
            const challenge = receiveFrame(socket, 1024);
            const id = randomUUID();
            sendFrame(socket, { version: 1, kind: 'hello', id });
            const nonce = record(await challenge).nonce;
            const response = receiveFrame(socket, 1024);
            sendFrame(socket, {
                version: 1,
                kind: 'analyze',
                id,
                nonce,
                proof: '0'.repeat(64),
                workspace: await realpath(workspace),
                report: snapshot(),
                unexpectedSecret: 'SYNTHETIC_DO_NOT_ECHO',
            });
            await assert.rejects(response, /VS Code analysis unavailable/);
            assert.equal(called, false);
        } finally {
            socket.destroy();
        }
    } finally {
        await bridge.dispose();
        await rm(workspace, { recursive: true, force: true });
    }
});

test('VS Code server authentication is verified before the client sends any report', async () => {
    const directory = await temporary();
    const workspace = await realpath(directory);
    const endpoint =
        process.platform === 'win32'
            ? `\\\\.\\pipe\\mixtape-vscode-${randomUUID().replaceAll('-', '')}`
            : join(directory, 'bridge.sock');
    let sentReport = false;
    const server = createServer((socket) => {
        socket.on('error', () => {});
        void (async () => {
            try {
                const hello = record(await receiveFrame(socket, 1024));
                socket.on('data', () => {
                    sentReport = true;
                });
                sendFrame(socket, {
                    version: 1,
                    kind: 'challenge',
                    id: hello.id,
                    nonce: 'b'.repeat(64),
                    proof: '0'.repeat(64),
                });
            } catch {
                socket.destroy();
            }
        })();
    });
    try {
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(endpoint, resolve);
        });
        if (process.platform !== 'win32') await chmod(endpoint, 0o600);
        const connectionFile = join(directory, 'connection.json');
        await writeFile(
            connectionFile,
            JSON.stringify({
                version: 1,
                endpoint,
                workspace,
                token: 'a'.repeat(64),
                model: 'synthetic/model',
            }),
            { mode: 0o600 },
        );
        await assert.rejects(
            analyzeVsCode(
                snapshot(),
                { transport: 'vscode', workspace, connectionFile },
                controller().signal,
            ),
            /VS Code analysis unavailable/,
        );
        assert.equal(sentReport, false);
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await rm(directory, { recursive: true, force: true });
    }
});

test('VS Code cancellation reaches the model and concurrent analysis is refused', async () => {
    const workspace = await temporary();
    let started: () => void = () => {};
    let cancelled = false;
    const ready = new Promise<void>((resolve) => {
        started = resolve;
    });
    const bridge = await startBridge({
        workspace,
        model: 'synthetic/model',
        analyze: async (_report, signal) => {
            started();
            return new Promise<string>((_resolve, reject) => {
                signal.addEventListener(
                    'abort',
                    () => {
                        cancelled = true;
                        reject(new Error('Synthetic cancellation'));
                    },
                    { once: true },
                );
            });
        },
    });
    const first = controller();
    try {
        const options = {
            transport: 'vscode' as const,
            workspace,
            connectionFile: bridge.connectionFile,
        };
        const analysis = analyzeVsCode(snapshot(), options, first.signal);
        const rejected = assert.rejects(
            analysis,
            /VS Code analysis unavailable/,
        );
        await ready;
        await assert.rejects(
            analyzeVsCode(snapshot(), options, controller().signal),
            /VS Code analysis unavailable/,
        );
        first.abort();
        await rejected;
        await bridge.dispose();
        assert.equal(cancelled, true);
    } finally {
        first.abort();
        await bridge.dispose();
        await rm(workspace, { recursive: true, force: true });
    }
});

test('VS Code caps response bytes and suppresses raw provider errors', async () => {
    const workspace = await temporary();
    for (const analyze of [
        async () => 'x'.repeat(maximumAnalysisBytes + 1),
        async () => {
            throw new Error('SYNTHETIC_PRIVATE_PROVIDER_ERROR');
        },
    ]) {
        const bridge = await startBridge({
            workspace,
            model: 'synthetic/model',
            analyze,
        });
        try {
            await assert.rejects(
                analyzeVsCode(
                    snapshot(),
                    {
                        transport: 'vscode',
                        workspace,
                        connectionFile: bridge.connectionFile,
                    },
                    controller().signal,
                ),
                (error: unknown) =>
                    error instanceof Error &&
                    /VS Code analysis unavailable/.test(error.message) &&
                    !error.message.includes('SYNTHETIC_PRIVATE'),
            );
        } finally {
            await bridge.dispose();
        }
    }
    await rm(workspace, { recursive: true, force: true });
});

class TextPart {
    value: string;
    constructor(value: string) {
        this.value = value;
    }
}
function modelHost() {
    const state = { cancelled: 0, disposed: 0 };
    const host: ModelHost = {
        hasAccess: () => true,
        message: (value) => ({
            role: 1,
            name: undefined,
            content: [new TextPart(value)],
        }),
        textPart: (value) =>
            value instanceof TextPart ? value.value : undefined,
        cancellation: () => {
            const token = {
                isCancellationRequested: false,
                onCancellationRequested: () => ({ dispose: () => {} }),
            };
            return {
                token,
                cancel: () => {
                    state.cancelled++;
                    token.isCancellationRequested = true;
                },
                dispose: () => {
                    state.disposed++;
                },
            };
        },
    };
    return { host, state };
}
function response(parts: unknown[]): LanguageModelChatResponse {
    return {
        stream: (async function* () {
            yield* parts;
        })(),
        text: (async function* () {
            yield '- This text-only view must not hide tool calls.';
        })(),
    };
}

test('VS Code model requests use only snapshot messages, persisted consent and an empty tool list', async () => {
    const { host, state } = modelHost();
    let called = 0;
    const model: Pick<LanguageModelChat, 'sendRequest'> = {
        sendRequest: async (messages, options) => {
            called++;
            assert.equal(messages.length, 2);
            assert.deepEqual(options?.tools, []);
            const content = messages[1]?.content[0];
            assert.ok(content instanceof TextPart);
            assert.match(content.value, /Synthetic timeout/);
            return response([
                new TextPart('- Review '),
                new TextPart('the timeout.'),
            ]);
        },
    };
    assert.equal(
        await modelAnalyzer(model, host)(snapshot(), controller().signal),
        '- Review the timeout.',
    );
    assert.equal(state.disposed, 1);
    await assert.rejects(
        requestModel(
            model,
            { ...host, hasAccess: () => false },
            '{}',
            controller().signal,
        ),
        /access unavailable/,
    );
    assert.equal(called, 1);
});

test('VS Code model rejects mixed tool/text responses and oversized output, then disposes cancellation', async () => {
    for (const parts of [
        [
            new TextPart('- Looks safe.'),
            { type: 'toolCall', name: 'read_file' },
        ],
        [new TextPart('x'.repeat(maximumAnalysisBytes + 1))],
    ]) {
        const { host, state } = modelHost();
        const model: Pick<LanguageModelChat, 'sendRequest'> = {
            sendRequest: async () => response(parts),
        };
        await assert.rejects(
            requestModel(model, host, '{}', controller().signal),
            /Unexpected model response part|exceeded its limit/,
        );
        assert.equal(state.disposed, 1);
        assert.ok(state.cancelled > 0);
    }
});

test('VS Code cancellation bounds a provider that ignores cancellation during request or streaming', async () => {
    for (const waiting of ['request', 'stream']) {
        const { host, state } = modelHost();
        const control = controller();
        let announce: () => void = () => {};
        const ready = new Promise<void>((resolve) => {
            announce = resolve;
        });
        const model: Pick<LanguageModelChat, 'sendRequest'> = {
            sendRequest: async () => {
                if (waiting === 'request') {
                    announce();
                    return new Promise<LanguageModelChatResponse>(() => {});
                }
                return {
                    stream: {
                        [Symbol.asyncIterator]: () => ({
                            next: async () => {
                                announce();
                                return new Promise<IteratorResult<unknown>>(
                                    () => {},
                                );
                            },
                        }),
                    },
                    text: (async function* () {
                        yield 'unused';
                    })(),
                };
            },
        };
        const result = requestModel(model, host, '{}', control.signal);
        const rejected = assert.rejects(result, /cancelled/);
        await ready;
        control.abort();
        await rejected;
        assert.equal(state.disposed, 1);
        assert.ok(state.cancelled > 0);
    }
});
