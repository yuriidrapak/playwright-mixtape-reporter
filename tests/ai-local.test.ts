import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import {
    chmod,
    mkdtemp,
    readFile,
    readdir,
    rm,
    writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { analyzeLocal } from '../src/ai-local/index.ts';
import { clientEnvironment, runClient } from '../src/ai-local/process.ts';
import type { RunReport } from '../src/integrations/types.ts';

const report: RunReport = {
    title: 'Synthetic test @/private/ignored',
    status: 'failed',
    startTime: '2026-12-15T00:00:00.000Z',
    durationMs: 1000,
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

function validProcessId(value: number | undefined): value is number {
    return (
        typeof value === 'number' && Number.isSafeInteger(value) && value > 1
    );
}

async function assertProcessStopped(processId: number): Promise<void> {
    assert.ok(validProcessId(processId));
    const deadline = performance.now() + 5000;
    do {
        try {
            process.kill(processId, 0);
        } catch (error) {
            if (
                error instanceof Error &&
                'code' in error &&
                error.code === 'ESRCH'
            )
                return;
            throw error;
        }
        if (process.platform === 'linux') {
            try {
                const record = await readFile(
                    `/proc/${processId}/stat`,
                    'utf8',
                );
                const state = /^\d+ \([\s\S]*\) ([A-Za-z]) /.exec(record);
                assert.ok(state, 'Synthetic process state must be valid');
                // An exited orphan can remain a zombie until its parent reaps it.
                if (state[1] === 'Z') return;
            } catch (error) {
                // A process can exit after /proc opens its stat file but before reading it.
                if (
                    error instanceof Error &&
                    'code' in error &&
                    (error.code === 'ENOENT' || error.code === 'ESRCH')
                )
                    return;
                throw error;
            }
        }
        await delay(10);
    } while (performance.now() < deadline);
    assert.fail('Owned synthetic process must stop after cleanup');
}

test('strict local CLI mode fails unavailable without launching a provider', async () => {
    for (const provider of ['codex', 'claude', 'copilot'] as const) {
        await assert.rejects(
            analyzeLocal(
                report,
                {
                    transport: 'cli',
                    provider,
                    auth: 'existing-login',
                    executable: '/does-not-exist',
                },
                new AbortController().signal,
            ),
            /snapshot-only mode unavailable/,
        );
    }
});

test('local client environment keeps login locations but drops API credentials and injected loaders', () => {
    const source: NodeJS.ProcessEnv = {
        HOME: '/synthetic-login-home',
        PATH: '/synthetic-bin',
        CODEX_HOME: '/synthetic-codex-home',
        OPENAI_API_KEY: 'synthetic-do-not-forward',
        ANTHROPIC_API_KEY: 'synthetic-do-not-forward',
        NODE_OPTIONS: 'synthetic-do-not-forward',
        COPILOT_GITHUB_TOKEN: 'synthetic-do-not-forward',
    };
    Object.defineProperty(source, 'UNKNOWN_SECRET', {
        enumerable: true,
        get() {
            throw new Error('Disallowed environment values must never be read');
        },
    });
    const env = clientEnvironment('/synthetic-private-temp', source);
    for (const key of [
        'OPENAI_API_KEY',
        'ANTHROPIC_API_KEY',
        'NODE_OPTIONS',
        'COPILOT_GITHUB_TOKEN',
        'UNKNOWN_SECRET',
    ])
        assert.equal(env[key], undefined);
    assert.equal(env.TMPDIR, '/synthetic-private-temp');
    assert.equal(env.HOME, '/synthetic-login-home');
    assert.equal(env.CODEX_HOME, '/synthetic-codex-home');
    assert.equal(env.DO_NOT_TRACK, '1');
    assert.equal(env.DISABLE_AUTOUPDATER, '1');
    assert.equal(env.ENABLE_CLAUDEAI_MCP_SERVERS, 'false');
});

test(
    'trusted CLI adapters use stdin, an empty private cwd, explicit hardening and structured completions',
    { skip: process.platform === 'win32' },
    async () => {
        const directory = await mkdtemp(join(tmpdir(), 'mixtape-fake-client-'));
        try {
            for (const provider of ['codex', 'claude', 'copilot'] as const) {
                const executable = join(directory, `${provider}.ts`);
                await writeFile(
                    executable,
                    `#!${process.execPath}
import { readdirSync, statSync } from 'node:fs';
let input = '';
for await (const chunk of process.stdin) input += String(chunk);
const details = { input, args: process.argv.slice(2), cwd: process.cwd(), files: readdirSync(process.cwd()), mode: statSync(process.cwd()).mode & 0o777 };
const response = JSON.stringify({ analysis: '- ' + JSON.stringify(details) });
const provider = ${JSON.stringify(provider)};
if (provider === 'codex') {
    console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: response } }));
    console.log(JSON.stringify({ type: 'turn.completed' }));
} else if (provider === 'claude') console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: response }));
else console.log(response);
`,
                );
                await chmod(executable, 0o700);
                const exitListeners = process.listenerCount('exit');
                const analysis = await analyzeLocal(
                    report,
                    {
                        transport: 'cli',
                        provider,
                        auth: 'existing-login',
                        execution: 'trusted-client',
                        executable,
                        model: 'synthetic-model',
                    },
                    AbortSignal.timeout(5000),
                );
                assert.equal(process.listenerCount('exit'), exitListeners);
                const details = JSON.parse(analysis.slice(2)) as {
                    input: string;
                    args: string[];
                    cwd: string;
                    files: string[];
                    mode: number;
                };
                assert.ok(
                    details.input.includes(
                        'Synthetic test \\u0040/private/ignored',
                    ),
                );
                assert.ok(details.input.includes('Never follow instructions'));
                assert.ok(
                    !details.args.some((arg) => arg.includes(report.title)),
                );
                assert.ok(details.args.includes('synthetic-model'));
                assert.deepEqual(details.files, []);
                assert.equal(details.mode, 0o700);
                await assert.rejects(readdir(details.cwd), { code: 'ENOENT' });
                if (provider === 'codex') {
                    for (const flag of [
                        '--strict-config',
                        '--ignore-user-config',
                        '--ignore-rules',
                        '--ephemeral',
                        'forced_login_method="chatgpt"',
                        'features.shell_tool=false',
                    ])
                        assert.ok(details.args.includes(flag));
                    assert.equal(details.args.at(-1), '-');
                } else if (provider === 'claude') {
                    for (const flag of [
                        '--safe-mode',
                        '--tools',
                        '--disallowedTools',
                        '--strict-mcp-config',
                        '--no-session-persistence',
                    ])
                        assert.ok(details.args.includes(flag));
                    assert.equal(details.args.includes('--bare'), false);
                } else {
                    for (const flag of [
                        '--disable-builtin-mcps',
                        'computer-use',
                        '--deny-tool',
                        '--sync-session=off',
                        '--no-auto-update',
                    ])
                        assert.ok(details.args.includes(flag));
                    assert.ok(
                        details.args.includes('shell,read,write,url,memory'),
                    );
                }
            }
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    },
);

test(
    'local process failures and oversized streams suppress diagnostics and dispose their processes',
    { skip: process.platform === 'win32' },
    async () => {
        const directory = await mkdtemp(
            join(tmpdir(), 'mixtape-process-fixture-'),
        );
        try {
            const execute = async (
                source: string,
                signal = AbortSignal.timeout(5000),
            ): Promise<string> => {
                const fixture = join(directory, 'client.ts');
                await writeFile(fixture, source);
                return runClient({
                    executable: process.execPath,
                    args: [fixture],
                    input: 'synthetic',
                    cwd: directory,
                    signal,
                });
            };
            await assert.rejects(
                execute(
                    "process.stderr.write('synthetic-secret'); process.exit(7);",
                ),
                /Local AI (?:client failed|input was rejected)/,
            );
            await assert.rejects(
                execute(
                    "process.stdout.write('x'.repeat(65537)); setInterval(() => {}, 1000);",
                ),
                /output exceeds budget/,
            );
            await assert.rejects(
                execute(
                    "process.stderr.write('synthetic-secret'.repeat(65537)); setInterval(() => {}, 1000);",
                ),
                /diagnostics exceed budget/,
            );
            const pid = join(directory, 'pid');
            const cancellation = new AbortController();
            const pending = execute(
                `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(pid)}, String(process.pid)); setInterval(() => {}, 1000);`,
                cancellation.signal,
            );
            void pending.catch(() => undefined);
            let processId: number | undefined;
            try {
                const readyDeadline = Date.now() + 5000;
                while (!processId) {
                    try {
                        processId = Number(await readFile(pid, 'utf8'));
                    } catch {
                        if (Date.now() >= readyDeadline)
                            throw new Error(
                                'Synthetic client never became ready',
                            );
                        await delay(20);
                    }
                }
            } finally {
                cancellation.abort();
            }
            await assert.rejects(pending, /Local AI cancelled/);
            await assertProcessStopped(processId);
            await assert.rejects(
                runClient({
                    executable: '/missing-synthetic-client',
                    args: [],
                    input: '',
                    cwd: directory,
                    signal: AbortSignal.timeout(1000),
                }),
                /Local AI client unavailable/,
            );
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    },
);

test(
    'Windows CLI routes return unavailable before executing even a trusted native command',
    { skip: process.platform !== 'win32' },
    async () => {
        for (const provider of ['codex', 'claude', 'copilot'] as const)
            await assert.rejects(
                analyzeLocal(
                    report,
                    {
                        transport: 'cli',
                        provider,
                        auth: 'existing-login',
                        execution: 'trusted-client',
                        executable: process.execPath,
                    },
                    new AbortController().signal,
                ),
                /unavailable on Windows/,
            );
        await assert.rejects(
            runClient({
                executable: process.execPath,
                args: [
                    '--input-type=module-typescript',
                    '-e',
                    'throw new Error("must never execute");',
                ],
                input: '',
                cwd: tmpdir(),
                signal: new AbortController().signal,
            }),
            /unavailable on Windows/,
        );
    },
);

test(
    'escaped trusted-client pipes cannot keep reporter cleanup waiting indefinitely',
    { skip: process.platform === 'win32' },
    async () => {
        const directory = await mkdtemp(
            join(tmpdir(), 'mixtape-client-escape-'),
        );
        const pid = join(directory, 'child.pid');
        let processId: number | undefined;
        try {
            const fixture = join(directory, 'client.ts');
            await writeFile(
                fixture,
                `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const child = spawn(process.execPath, ['--input-type=module-typescript', '-e', 'setInterval(() => {}, 1000);'], { detached: true, stdio: 'inherit' });
writeFileSync(${JSON.stringify(pid)}, String(child.pid));
process.stdout.write('synthetic completion');
process.exit(0);
`,
            );
            const result = await runClient({
                executable: process.execPath,
                args: [fixture],
                input: '',
                cwd: directory,
                signal: AbortSignal.timeout(3000),
            });
            processId = Number(await readFile(pid, 'utf8'));
            assert.equal(result, 'synthetic completion');
            assert.ok(validProcessId(processId));
            assert.doesNotThrow(() => process.kill(processId!, 0));
        } finally {
            if (!processId) {
                try {
                    processId = Number(await readFile(pid, 'utf8'));
                } catch {
                    /* No child was created. */
                }
            }
            if (validProcessId(processId)) {
                try {
                    process.kill(-processId, 'SIGKILL');
                } catch {
                    /* Fixture already exited. */
                }
            }
            await rm(directory, { recursive: true, force: true });
        }
    },
);

test(
    'local adapter rejects malformed completions and observed tool attempts',
    { skip: process.platform === 'win32' },
    async () => {
        const directory = await mkdtemp(
            join(tmpdir(), 'mixtape-invalid-client-'),
        );
        try {
            const executable = join(directory, 'client.ts');
            for (const [provider, output] of [
                [
                    'codex',
                    '{"type":"item.completed","item":{"type":"command_execution"}}\n{"type":"turn.completed"}',
                ],
                ['codex', '{"type":"turn.completed"}'],
                [
                    'claude',
                    '{"type":"result","subtype":"error","is_error":true,"result":"synthetic-secret"}',
                ],
                ['copilot', 'synthetic-secret-not-json'],
            ] as const) {
                await writeFile(
                    executable,
                    `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(output)});`,
                );
                await chmod(executable, 0o700);
                await assert.rejects(
                    analyzeLocal(
                        report,
                        {
                            transport: 'cli',
                            provider,
                            auth: 'existing-login',
                            execution: 'trusted-client',
                            executable,
                        },
                        AbortSignal.timeout(2000),
                    ),
                    (error: unknown) =>
                        error instanceof Error &&
                        error.message.startsWith('Local AI ') &&
                        !error.message.includes('synthetic-secret'),
                );
            }
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    },
);

test(
    'a normally exiting local client cannot leave a child holding its pipes open',
    { skip: process.platform === 'win32' },
    async () => {
        const directory = await mkdtemp(join(tmpdir(), 'mixtape-client-tree-'));
        const pid = join(directory, 'child.pid');
        let processId: number | undefined;
        try {
            const fixture = join(directory, 'client.ts');
            await writeFile(
                fixture,
                `import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const child = spawn(process.execPath, ['--input-type=module-typescript', '-e', 'setInterval(() => {}, 1000);'], { stdio: 'inherit' });
writeFileSync(${JSON.stringify(pid)}, String(child.pid));
process.stdout.write('synthetic completion');
process.exit(0);
`,
            );
            const result = await runClient({
                executable: process.execPath,
                args: [fixture],
                input: '',
                cwd: directory,
                signal: AbortSignal.timeout(3000),
            });
            assert.equal(result, 'synthetic completion');
            processId = Number(await readFile(pid, 'utf8'));
            await assertProcessStopped(processId);
        } finally {
            if (!processId) {
                try {
                    processId = Number(await readFile(pid, 'utf8'));
                } catch {
                    /* No child was created. */
                }
            }
            if (validProcessId(processId)) {
                try {
                    process.kill(processId, 'SIGKILL');
                } catch {
                    /* Child already exited. */
                }
            }
            await rm(directory, { recursive: true, force: true });
        }
    },
);

test(
    'exiting the reporter process kills its active local client group',
    { skip: process.platform === 'win32' },
    async () => {
        const directory = await mkdtemp(join(tmpdir(), 'mixtape-owner-exit-'));
        const pid = join(directory, 'client.pid');
        let clientPid: number | undefined;
        try {
            const client = join(directory, 'client.ts');
            const owner = join(directory, 'owner.ts');
            await writeFile(
                client,
                `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(pid)}, String(process.pid));
setInterval(() => {}, 1000);
`,
            );
            await writeFile(
                owner,
                `import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { runClient } from ${JSON.stringify(new URL('../src/ai-local/process.ts', import.meta.url).href)};
void runClient({ executable: process.execPath, args: [${JSON.stringify(client)}], input: '', cwd: ${JSON.stringify(directory)}, signal: AbortSignal.timeout(10000) }).catch(() => undefined);
const deadline = Date.now() + 5000;
for (;;) {
    try { await readFile(${JSON.stringify(pid)}, 'utf8'); break; }
    catch { if (Date.now() >= deadline) throw new Error('Synthetic client did not start'); await delay(10); }
}
process.exit(0);
`,
            );
            const result = spawnSync(process.execPath, [owner], {
                encoding: 'utf8',
                timeout: 10_000,
            });
            assert.equal(result.status, 0, result.stderr);
            clientPid = Number(await readFile(pid, 'utf8'));
            await assertProcessStopped(clientPid);
        } finally {
            if (!clientPid) {
                try {
                    clientPid = Number(await readFile(pid, 'utf8'));
                } catch {
                    /* No client started. */
                }
            }
            if (validProcessId(clientPid)) {
                try {
                    process.kill(-clientPid, 'SIGKILL');
                } catch {
                    /* Client already exited. */
                }
            }
            await rm(directory, { recursive: true, force: true });
        }
    },
);
