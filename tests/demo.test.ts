import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createDemoCases } from '../src/demo-data.ts';

const demo = fileURLToPath(new URL('../src/demo.ts', import.meta.url));
const run = (
    args: readonly string[],
): Promise<{ code: number | null; output: string }> =>
    new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [demo, '--speed=8', ...args], {
            env: { ...process.env, CI: '1', NO_COLOR: '1', FORCE_COLOR: '0' },
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: 15_000,
        });
        let output = '';
        child.stdout.setEncoding('utf8');
        child.stderr.setEncoding('utf8');
        child.stdout.on('data', (chunk) => {
            output += chunk;
        });
        child.stderr.on('data', (chunk) => {
            output += chunk;
        });
        child.once('error', reject);
        child.once('close', (code) => resolve({ code, output }));
    });

test(
    'failed demo preserves final counts and includes labeled illustrative analysis before exit',
    { timeout: 20_000 },
    async () => {
        const { code, output } = await run([
            '--workers=2',
            '--scenario=failed',
            '--ai',
            '--color-mode=bw',
        ]);
        assert.equal(code, 0, output);
        assert.match(output, /RUN FAILED/);
        assert.match(output, /passed: 3 .*failed: 1 .*flaky: 1 .*skipped: 1/);
        assert.match(output, /XFER-103 - Confirm an airport transfer/);
        assert.match(output, /AUTH-101 - Refresh an expired session/);
        const unwrapped = output.replaceAll(/\s+/g, ' ');
        assert.match(unwrapped, /inventory returned no seats \(409\)/);
        // A permanent failure exhausts its retries instead of ending mid-retry.
        assert.equal(
            (unwrapped.match(/inventory returned no seats/g) ?? []).length,
            1,
        );
        assert.match(
            unwrapped,
            /\[FAIL\] \[API\] > XFER-103 - Confirm an airport transfer with live availability \([^)]*\) \/ attempt 2\/2/,
        );
        assert.match(output, /AI ANALYSIS/);
        assert.match(
            output.replaceAll(/[|\s]+/g, ' '),
            /DEMO analysis: the failed transfer quote/,
        );
        assert.equal(output.includes('\u001b'), false);
    },
);

test(
    'passed demo does not invent an unresolved failure in its illustrative analysis',
    { timeout: 20_000 },
    async () => {
        const { code, output } = await run([
            '--workers=2',
            '--ai',
            '--color-mode=bw',
            '--fps=120',
        ]);
        assert.equal(code, 0, output);
        assert.match(output, /RUN PASSED/);
        assert.match(output, /passed: 4 .*failed: 0 .*flaky: 1 .*skipped: 1/);
        assert.match(
            output.replaceAll(/[|\s]+/g, ' '),
            /no remaining failed tests/,
        );
        assert.doesNotMatch(output, /failed transfer quote/);
    },
);

test('can preview a run with zero workers at 120 fps', async () => {
    const { code, output } = await run([
        '--workers=0',
        '--fps=120',
        '--color-mode=bw',
    ]);
    assert.equal(code, 0, output);
    assert.match(output, /Running 0 tests on 0 workers/);
    assert.match(output, /Pass rate: 0\/0 \(0\.0%\)/);
    assert.doesNotMatch(output, /NaN|Infinity/);
    assert.equal(output.includes('\u001b'), false);
});

test('demo rejects impossible failure scenarios and invalid options before starting', async () => {
    for (const args of [
        ['--workers=1', '--scenario=failed'],
        ['--scenario=invalid'],
        ['--workers=-1'],
        ['--workers=65'],
        ['--color-mode=invalid'],
        ['--speed=0'],
        ['--speed=Infinity'],
        ['--speed=9'],
        ['--fps=0'],
        ['--fps=121'],
    ]) {
        const { code, output } = await run(args);
        assert.notEqual(code, 0);
        assert.doesNotMatch(output, /Running \d+ tests/);
    }
});

test('demo journeys have distinct names, varied runtimes and honest outcomes at every deck size', () => {
    assert.deepEqual(createDemoCases(0, 'passed'), []);
    assert.throws(
        () => createDemoCases(0, 'failed'),
        /requires at least two workers/,
    );
    for (let workers = 1; workers <= 64; workers++) {
        for (const scenario of ['passed', 'failed'] as const) {
            if (scenario === 'failed' && workers === 1) continue;
            const cases = createDemoCases(workers, scenario);
            assert.equal(cases.length, workers * 3);
            assert.equal(
                new Set(cases.map((item) => item.title)).size,
                cases.length,
            );
            assert.equal(
                cases.filter((item) => item.outcome === 'flaky').length,
                1,
            );
            assert.equal(
                cases.filter((item) => item.outcome === 'skipped').length,
                1,
            );
            assert.equal(
                cases.filter((item) => item.outcome === 'failed').length,
                scenario === 'failed' ? 1 : 0,
            );
            assert.ok(
                cases.every(
                    (item) =>
                        item.durationMs >= 1300 && item.durationMs <= 4200,
                ),
            );
            assert.ok(new Set(cases.map((item) => item.durationMs)).size >= 3);
        }
    }
    const showcase = createDemoCases(10, 'failed');
    assert.deepEqual(
        new Set(showcase.map((item) => item.project)),
        new Set(['API', 'Chrome', 'Mobile']),
    );
    assert.ok(showcase.some((item) => /3-D Secure/.test(item.title)));
    assert.ok(showcase.some((item) => /screen reader/.test(item.title)));
});

test(
    'interrupting a paced demo cancels its waits and prints one final summary',
    { skip: process.platform === 'win32' },
    async () => {
        const result = await new Promise<{
            code: number | null;
            output: string;
        }>((resolve, reject) => {
            const child = spawn(
                process.execPath,
                [demo, '--workers=2', '--color-mode=bw'],
                {
                    env: {
                        ...process.env,
                        CI: '1',
                        NO_COLOR: '1',
                        FORCE_COLOR: '0',
                    },
                    stdio: ['ignore', 'pipe', 'pipe'],
                    timeout: 5000,
                },
            );
            let output = '';
            let interrupt: ReturnType<typeof setTimeout> | undefined;
            child.stdout.setEncoding('utf8');
            child.stderr.setEncoding('utf8');
            child.stdout.on('data', (chunk: string) => {
                output += chunk;
                if (!interrupt && output.includes('Run:'))
                    interrupt = setTimeout(() => child.kill('SIGINT'), 50);
            });
            child.stderr.on('data', (chunk: string) => {
                output += chunk;
            });
            child.once('error', reject);
            child.once('close', (code) => {
                clearTimeout(interrupt);
                resolve({ code, output });
            });
        });
        assert.equal(result.code, 130, result.output);
        assert.match(result.output, /RUN INTERRUPTED/);
        assert.equal((result.output.match(/FINAL MIX/g) ?? []).length, 1);
        assert.doesNotMatch(
            result.output,
            /AbortError|UnhandledPromiseRejection/,
        );
    },
);
