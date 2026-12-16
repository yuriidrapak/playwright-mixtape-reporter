import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { inspectArtifact } from './artifact-policy.ts';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { NpmPackResult, PackageLock, PackageMetadata } from './types.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const { positionals, values } = parseArgs({
    options: { bun: { type: 'boolean' } },
    allowPositionals: true,
});
assert.ok(positionals.length <= 1, 'Expected at most one tarball path');
const metadata = JSON.parse(
    await readFile(join(root, 'package.json'), 'utf8'),
) as PackageMetadata;
const directory = await mkdtemp(join(tmpdir(), 'mixtape-package-'));
// Use npm's JS entry point so Windows does not need a command shell.
const npm = process.env.npm_execpath;
assert.ok(npm, 'Run with npm run test:package');
const run = (
    args: string[],
    cwd = directory,
    runtime: 'node' | 'bun' = 'node',
): string =>
    execFileSync(runtime === 'bun' ? 'bun' : process.execPath, args, {
        cwd,
        encoding: 'utf8',
        env: {
            ...process.env,
            CI: '1',
            NO_COLOR: '1',
            FORCE_COLOR: '0',
            MIXTAPE_TEST_RUNTIME: runtime,
        },
        timeout: 120_000,
        maxBuffer: 4 * 1024 * 1024,
    });

try {
    let tarball = positionals[0] ? resolve(positionals[0]) : undefined;
    if (!tarball) {
        const packedResults = JSON.parse(
            run(
                [
                    npm,
                    'pack',
                    '--json',
                    '--ignore-scripts',
                    '--pack-destination',
                    directory,
                ],
                root,
            ),
        ) as NpmPackResult[];
        const packed = packedResults[0];
        assert.ok(packed, 'npm did not produce an archive');
        tarball = join(directory, packed.filename);
    }
    const artifact = await inspectArtifact(tarball, metadata.version);
    // Verify the bytes consumers receive, not only npm's planned file listing.
    for (const [file, content] of artifact.files)
        assert.deepEqual(
            content,
            await readFile(join(root, file)),
            `Artifact differs from reviewed build: ${file}`,
        );
    const consumer = {
        name: 'mixtape-package-smoke',
        version: '0.0.0',
        private: true,
        type: 'module',
        devDependencies: metadata.devDependencies,
    };
    const lock = JSON.parse(
        await readFile(join(root, 'package-lock.json'), 'utf8'),
    ) as PackageLock;
    lock.name = consumer.name;
    lock.version = consumer.version;
    lock.packages[''] = {
        name: consumer.name,
        version: consumer.version,
        devDependencies: consumer.devDependencies,
    };
    await writeFile(join(directory, 'package.json'), JSON.stringify(consumer));
    await writeFile(join(directory, 'package-lock.json'), JSON.stringify(lock));
    // A fresh npm ci cache contains tarballs, not necessarily peer/age metadata.
    // Keep the reviewed lockfile, permit metadata fetches, and check every resolved
    // dependency before executing any installed code. Lifecycle scripts stay off.
    run([
        npm,
        'install',
        '--prefer-offline',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--min-release-age=7',
        '--save-dev',
        tarball,
    ]);
    const installed = JSON.parse(
        await readFile(join(directory, 'package-lock.json'), 'utf8'),
    ) as PackageLock;
    for (const [path, dependency] of Object.entries(installed.packages)) {
        if (!path || path === `node_modules/${metadata.name}`) continue;
        const expected = lock.packages[path];
        assert.ok(expected, `Unreviewed consumer dependency: ${path}`);
        for (const field of [
            'version',
            'resolved',
            'integrity',
            'link',
            'hasInstallScript',
        ] as const)
            assert.deepEqual(
                dependency[field],
                expected[field],
                `Consumer dependency changed: ${path} (${field})`,
            );
    }
    const nodeModules = join(directory, 'node_modules');
    const runtimes: ('node' | 'bun')[] = values.bun
        ? ['node', 'bun']
        : ['node'];
    for (const runtime of runtimes) {
        const demoOutput = run(
            [
                join(nodeModules, metadata.name, 'dist/demo.js'),
                '--workers=2',
                '--scenario=failed',
                '--ai',
                '--color-mode=bw',
                '--speed=8',
            ],
            directory,
            runtime,
        );
        for (const count of [
            'passed: 3',
            'failed: 1',
            'flaky: 1',
            'skipped: 1',
        ])
            assert.ok(
                demoOutput.includes(count),
                `Packaged demo is missing ${count} on ${runtime}`,
            );
        assert.match(demoOutput, /AI ANALYSIS/);
        assert.match(demoOutput, /DEMO analysis: the failed transfer quote/);
        assert.equal(demoOutput.includes('\u001b'), false);
    }
    assert.equal(
        run([
            '--input-type=module-typescript',
            '-e',
            "import Reporter from 'playwright-mixtape-reporter'; import { test, expect } from 'playwright-mixtape-reporter/metrics'; import { createSlackPayload, createTeamsPayload } from 'playwright-mixtape-reporter/integrations'; console.log(typeof Reporter, typeof test, typeof expect, typeof createSlackPayload, typeof createTeamsPayload)",
        ]).trim(),
        'function function function function function',
    );
    assert.equal(
        run([
            '--input-type=commonjs-typescript',
            '-e',
            "console.log(typeof require('playwright-mixtape-reporter').default)",
        ]).trim(),
        'function',
    );
    await writeFile(
        join(directory, 'types.mts'),
        `import Reporter, { type MixtapeReporterOptions } from 'playwright-mixtape-reporter';
import { test, expect, WorkerMetrics } from 'playwright-mixtape-reporter/metrics';
import { createSlackPayload, createTeamsPayload, type IntegrationsOptions, type RunReport, type AiOptions } from 'playwright-mixtape-reporter/integrations';
const routedAi = { mode: 'auto', local: { transport: 'vscode', connectionFile: '/synthetic/connection.json' }, ci: () => ({ transport: 'api', provider: 'openai', apiKey: () => undefined, model: () => undefined }) } satisfies AiOptions;
const localAi = { mode: 'local', local: { transport: 'cli', provider: 'codex', auth: 'existing-login', execution: 'trusted-client' } } satisfies AiOptions;
new Reporter({ integrations: { ai: routedAi, dryRun: true } });
new Reporter({ integrations: { ai: localAi, dryRun: true } });
const integrations = { ai: { provider: 'custom', analyze: (report: RunReport) => report.status }, slack: { webhookUrl: 'https://example.test/synthetic', includeAi: false }, dryRun: true } satisfies IntegrationsOptions;
const options = { colorMode: 'bw', outputFile: false, integrations } satisfies MixtapeReporterOptions;
new Reporter(options);
const payloadTypes: [typeof createSlackPayload, typeof createTeamsPayload] = [createSlackPayload, createTeamsPayload];
test('types', async ({ mixtapeMetrics }) => { const metrics: WorkerMetrics | undefined = mixtapeMetrics; expect(metrics).toBeDefined(); });
`,
    );
    run([
        join(nodeModules, 'typescript/bin/tsc'),
        '--noEmit',
        '--strict',
        '--module',
        'NodeNext',
        '--target',
        'ES2022',
        '--types',
        'node',
        'types.mts',
    ]);
    await copyFile(
        join(root, 'tests/fixtures/consumer.spec.ts'),
        join(directory, 'smoke.spec.ts'),
    );
    for (const [extension, contents] of [
        [
            'mts',
            "export default { reporter: [['playwright-mixtape-reporter', { colorMode: 'bw', outputFile: false, integrations: { slack: { webhookUrl: 'https://example.test/synthetic', includeAi: false }, dryRun: true } }]] };",
        ],
        [
            'cts',
            "module.exports = { reporter: [['playwright-mixtape-reporter', { colorMode: 'bw', outputFile: false, integrations: { teams: { webhookUrl: 'https://example.test/synthetic', includeAi: false }, dryRun: true } }]] };",
        ],
    ] as const) {
        const config = `playwright.config.${extension}`;
        await writeFile(join(directory, config), contents);
        for (const runtime of runtimes) {
            const cli =
                runtime === 'bun'
                    ? ['x', '--bun', '--no-install', 'playwright']
                    : [join(nodeModules, '@playwright/test/cli.js')];
            const output = run(
                [...cli, 'test', '--config', config, '--workers=1'],
                directory,
                runtime,
            );
            assert.ok(output.includes(`packaged reporter on ${runtime}`));
            assert.match(output, /passed: 1/);
            assert.match(output, /dry run; not sent/);
            assert.equal(output.includes('\u001b'), false);
        }
    }
    console.log(
        `Package verified: ${basename(tarball)} (${artifact.size} bytes compressed; ${artifact.files.size} files). Compiled demo, ESM, CommonJS config, declarations, metrics export, and real Playwright execution passed on ${runtimes.join(' and ')}.`,
    );
} finally {
    await rm(directory, { recursive: true, force: true });
}
