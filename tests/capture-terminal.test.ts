import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { captureTerminal } from '../scripts/capture-terminal.ts';

const supported = process.platform === 'darwin' || process.platform === 'linux';
const fixture = fileURLToPath(
    new URL('./fixtures/capture-terminal.ts', import.meta.url),
);
const temporary = () => mkdtemp(join(tmpdir(), "mixtape capture 'test-"));

function missing(error: unknown): boolean {
    return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

async function processId(path: string): Promise<number> {
    const value = Number(await readFile(path, 'utf8'));
    assert.ok(
        Number.isSafeInteger(value) && value > 1,
        'Fixture PID must identify an owned synthetic process',
    );
    return value;
}

async function waitForProcess(
    path: string,
    ended: () => boolean,
): Promise<number> {
    const deadline = performance.now() + 5000;
    do {
        try {
            return await processId(path);
        } catch (error) {
            if (!missing(error)) throw error;
        }
        assert.equal(
            ended(),
            false,
            'Capture ended before the synthetic process was ready',
        );
        await delay(10);
    } while (performance.now() < deadline);
    assert.fail('Synthetic capture process must become ready');
}

async function assertStopped(pid: number): Promise<void> {
    const deadline = performance.now() + 5000;
    do {
        try {
            process.kill(pid, 0);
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
                const state = /^\d+ \([\s\S]*\) ([A-Za-z]) /.exec(
                    await readFile(`/proc/${pid}/stat`, 'utf8'),
                );
                assert.ok(
                    state,
                    'Owned Linux process must expose a valid state',
                );
                if (state[1] === 'Z') return;
            } catch (error) {
                // A process can exit after /proc opens its stat file but before reading it.
                if (
                    missing(error) ||
                    (error instanceof Error &&
                        'code' in error &&
                        error.code === 'ESRCH')
                )
                    return;
                throw error;
            }
        }
        await delay(10);
    } while (performance.now() < deadline);
    assert.fail('Owned capture process must stop during cleanup');
}

async function removeFixture(
    directory: string,
    paths: readonly string[] = [],
): Promise<void> {
    for (const path of paths) {
        let pid: number;
        try {
            pid = await processId(path);
        } catch (error) {
            if (missing(error)) continue;
            throw error;
        }
        try {
            process.kill(pid, 'SIGKILL');
        } catch (error) {
            if (!(
                error instanceof Error &&
                'code' in error &&
                error.code === 'ESRCH'
            ))
                throw error;
        }
    }
    await rm(directory, { recursive: true, force: true });
}

test(
    'terminal capture preserves TTY dimensions, split UTF-8 and literal argv',
    { skip: !supported, timeout: 15_000 },
    async () => {
        const directory = await temporary();
        const args = [
            '',
            'two words',
            `"double quotes" and 'single quotes'`,
            '$(printf MIXTAPE_CAPTURE_EXPANDED) `printf MIXTAPE_CAPTURE_EXPANDED` ; & | < > * ? [abc] ~',
            '$MIXTAPE_CAPTURE_SYNTHETIC ${MIXTAPE_CAPTURE_SYNTHETIC}',
            'line one\nline two',
            '日本語 🎵',
        ];
        try {
            const chunks = await captureTerminal({
                command: [process.execPath, fixture, 'echo', ...args],
                cwd: directory,
                columns: 113,
                rows: 27,
                timeoutMs: 8000,
            });
            assert.ok(chunks.length > 0);
            let previous = 0;
            for (const chunk of chunks) {
                assert.ok(Number.isFinite(chunk.at) && chunk.at >= previous);
                previous = chunk.at;
                assert.equal(typeof chunk.text, 'string');
            }
            const output = chunks.map((chunk) => chunk.text).join('');
            assert.ok(
                output.startsWith('CAPTURE_META:'),
                'Recorder startup bytes must not leak into captured command output',
            );
            const metadata = /CAPTURE_META:(\{[^\r\n]*\})/.exec(output);
            assert.ok(
                metadata?.[1],
                'Captured fixture metadata must survive the PTY',
            );
            assert.deepEqual(JSON.parse(metadata[1]) as unknown, {
                args,
                cwd: await realpath(directory),
                tty: true,
                stderrTty: true,
                columns: 113,
                rows: 27,
            });
            assert.ok(output.includes('Zażółć gęślą jaźń / 京都 / 🎵'));
            assert.equal(output.includes('\ufffd'), false);
        } finally {
            await removeFixture(directory);
        }
    },
);

test(
    'terminal capture propagates a nonzero command exit',
    { skip: !supported, timeout: 15_000 },
    async () => {
        const directory = await temporary();
        try {
            await assert.rejects(
                captureTerminal({
                    command: [process.execPath, fixture, 'fail'],
                    cwd: directory,
                    columns: 80,
                    rows: 24,
                    timeoutMs: 5000,
                }),
                { message: 'Terminal capture failed (7)' },
            );
        } finally {
            await removeFixture(directory);
        }
    },
);

test(
    'a pre-aborted terminal capture does not launch its command',
    { skip: !supported, timeout: 5000 },
    async () => {
        const directory = await temporary();
        const marker = join(directory, 'started');
        try {
            await assert.rejects(
                captureTerminal({
                    command: [process.execPath, fixture, 'marker', marker],
                    cwd: directory,
                    columns: 80,
                    rows: 24,
                    signal: AbortSignal.abort(),
                }),
                { message: 'Terminal capture cancelled' },
            );
            await assert.rejects(readFile(marker), { code: 'ENOENT' });
        } finally {
            await removeFixture(directory);
        }
    },
);

for (const cause of ['cancelled', 'timed out'] as const) {
    test(
        `terminal capture ${cause} stops its command and descendants`,
        { skip: !supported, timeout: 20_000 },
        async () => {
            const directory = await temporary();
            const parent = join(directory, 'parent.pid');
            const child = join(directory, 'child.pid');
            const controller = new AbortController();
            let ended = false;
            const pending = captureTerminal({
                command: [process.execPath, fixture, 'hold', parent, child],
                cwd: directory,
                columns: 80,
                rows: 24,
                timeoutMs: cause === 'timed out' ? 4000 : 8000,
                signal: controller.signal,
            })
                .then(
                    (chunks) => ({ ok: true, chunks }) as const,
                    (error: unknown) => ({ ok: false, error }) as const,
                )
                .then((value) => {
                    ended = true;
                    return value;
                });
            try {
                const parentPid = await waitForProcess(parent, () => ended);
                const childPid = await waitForProcess(child, () => ended);
                if (cause === 'cancelled') controller.abort();
                const result = await pending;
                assert.equal(result.ok, false);
                if (result.ok)
                    assert.fail(
                        'A stopped capture must not return successful output',
                    );
                assert.ok(result.error instanceof Error);
                assert.equal(result.error.message, `Terminal capture ${cause}`);
                await assertStopped(parentPid);
                await assertStopped(childPid);
                for (const path of [parent, child])
                    assert.equal(
                        await readFile(path + '.signal', 'utf8'),
                        'SIGTERM',
                        'The owner must signal the entire command group before escalation',
                    );
            } finally {
                controller.abort();
                await pending;
                await removeFixture(directory, [parent, child]);
            }
        },
    );
}

test(
    'a normally exiting captured command cannot leave a descendant holding its TTY',
    { skip: !supported, timeout: 15_000 },
    async () => {
        const directory = await temporary();
        const parent = join(directory, 'parent.pid');
        const child = join(directory, 'child.pid');
        try {
            await captureTerminal({
                command: [process.execPath, fixture, 'orphan', parent, child],
                cwd: directory,
                columns: 80,
                rows: 24,
                timeoutMs: 8000,
            });
            await assertStopped(await processId(parent));
            await assertStopped(await processId(child));
        } finally {
            await removeFixture(directory, [parent, child]);
        }
    },
);

test(
    'terminal capture bounds runaway output and stops its producing process',
    { skip: !supported, timeout: 15_000 },
    async () => {
        const directory = await temporary();
        const pid = join(directory, 'producer.pid');
        try {
            await assert.rejects(
                captureTerminal({
                    command: [process.execPath, fixture, 'flood', pid],
                    cwd: directory,
                    columns: 80,
                    rows: 24,
                    timeoutMs: 8000,
                }),
                { message: 'Terminal capture exceeds output budget' },
            );
            await assertStopped(await processId(pid));
        } finally {
            await removeFixture(directory, [pid]);
        }
    },
);

test(
    'terminal capture clearly rejects unsupported operating systems',
    { skip: supported },
    async () => {
        await assert.rejects(
            captureTerminal({
                command: [process.execPath, fixture, 'echo'],
                cwd: process.cwd(),
                columns: 80,
                rows: 24,
            }),
            /Terminal capture requires macOS or Linux/,
        );
    },
);
