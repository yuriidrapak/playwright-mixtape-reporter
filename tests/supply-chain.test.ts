import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
    expectedFiles,
    readArchive,
    validateFiles,
} from '../scripts/artifact-policy.ts';
import {
    validateDependencies,
    validateRuntime,
    validateNpmConfig,
    validateTypeScriptSourceNames,
} from '../scripts/check-policy.ts';
import type { PackageLock, PackageMetadata } from '../scripts/types.ts';

function files() {
    const result = new Map(
        [...expectedFiles].map((file) => [file, Buffer.from('fixture')]),
    );
    result.set(
        'package.json',
        Buffer.from(
            JSON.stringify({
                name: 'playwright-mixtape-reporter',
                version: '1.0.0',
                license: 'MIT',
            }),
        ),
    );
    return result;
}

function archive(
    entries: Iterable<readonly [string, Buffer]>,
    type = '0',
): Buffer {
    const blocks: Buffer[] = [];
    for (const [name, body] of entries) {
        const header = Buffer.alloc(512);
        header.write(`package/${name}`, 0, 100);
        header.write('0000644\0', 100);
        header.write(body.length.toString(8).padStart(11, '0') + '\0', 124);
        header.fill(32, 148, 156);
        header.write(type, 156);
        const checksum = header.reduce((sum, byte) => sum + byte, 0);
        header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148);
        blocks.push(
            header,
            body,
            Buffer.alloc((512 - (body.length % 512)) % 512),
        );
    }
    return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

test('validates archive bytes and rejects maps, private files, traversal, duplicates and links', () => {
    const original = files();
    assert.deepEqual(readArchive(archive(original)), original);
    validateFiles(original, '1.0.0');
    for (const file of [
        'dist/index.js.map',
        '.env',
        'AGENTS.md',
        '../escape.js',
        'dist/hidden.js',
    ])
        assert.throws(
            () =>
                readArchive(
                    archive([...original, [file, Buffer.from('secret')]]),
                ),
            /Unexpected package file/,
        );
    assert.throws(
        () => readArchive(archive([...original, [...original][0]!])),
        /Duplicate/,
    );
    assert.throws(() => readArchive(archive(original, '2')), /regular files/);
    const malformed = gunzipSync(archive(original));
    malformed[0] = malformed[0]! ^ 1;
    assert.throws(() => readArchive(gzipSync(malformed)), /checksum/);
    const truncated = gunzipSync(archive(original)).subarray(0, -512);
    assert.throws(() => readArchive(gzipSync(truncated)), /trailer/);
    assert.throws(
        () => readArchive(gzipSync(Buffer.alloc(1_000_001))),
        /larger than/,
    );
});

test('effective npm policy rejects environment overrides and duplicate config without leaking values', () => {
    const directory = mkdtempSync(join(tmpdir(), 'mixtape-npm-policy-'));
    const config =
        'ignore-scripts=true\nsave-exact=true\nmin-release-age=7\nregistry=https://registry.npmjs.org/\n';
    const env = Object.fromEntries(
        Object.entries(process.env).filter(
            ([key]) => !/^npm_config_/i.test(key),
        ),
    );
    env.NPM_CONFIG_USERCONFIG = join(directory, 'user.npmrc');
    env.NPM_CONFIG_GLOBALCONFIG = join(directory, 'global.npmrc');
    try {
        writeFileSync(env.NPM_CONFIG_USERCONFIG, '');
        writeFileSync(env.NPM_CONFIG_GLOBALCONFIG, '');
        writeFileSync(join(directory, 'package.json'), '{"private":true}');
        writeFileSync(join(directory, '.npmrc'), config);
        // Direct Bun runs have no npm launcher, or point npm_execpath at Bun.
        if (process.versions.bun && !env.npm_execpath?.endsWith('npm-cli.js')) {
            const root = spawnSync('npm', ['root', '--global'], {
                cwd: directory,
                env,
                shell: process.platform === 'win32',
                encoding: 'utf8',
                timeout: 15_000,
            });
            assert.equal(root.status, 0, 'Development requires npm 11.19+');
            env.npm_execpath = join(root.stdout.trim(), 'npm/bin/npm-cli.js');
        }
        validateNpmConfig(directory, env);
        for (const [key, value] of [
            ['ignore-scripts', 'false'],
            ['save-exact', 'false'],
            ['min-release-age', '0'],
            ['registry', 'https://fixture-secret@example.invalid/'],
        ] as const) {
            for (const prefix of ['npm_config_', 'NPM_CONFIG_']) {
                const variable = prefix + key.replaceAll('-', '_');
                assert.throws(
                    () =>
                        validateNpmConfig(directory, {
                            ...env,
                            [variable]: value,
                        }),
                    (error: unknown) => {
                        assert.ok(error instanceof Error);
                        assert.match(
                            error.message,
                            new RegExp(`Unsafe effective npm setting: ${key}`),
                        );
                        assert.doesNotMatch(
                            error.message,
                            /fixture-secret|example.invalid/,
                        );
                        return true;
                    },
                );
            }
            writeFileSync(
                join(directory, '.npmrc'),
                config + `${key}=${value}\n`,
            );
            assert.throws(
                () => validateNpmConfig(directory, env),
                /Unsafe effective npm setting/,
            );
            writeFileSync(join(directory, '.npmrc'), config);
        }
        validateNpmConfig(directory, {
            ...env,
            npm_config_min_release_age: '14',
        });
        writeFileSync(
            join(directory, 'check.ts'),
            `import { validateNpmConfig, validateNpmScriptEnvironment } from ${JSON.stringify(new URL('../scripts/check-policy.ts', import.meta.url).href)};
validateNpmScriptEnvironment(process.env);
validateNpmConfig(process.cwd());
`,
        );
        writeFileSync(
            join(directory, 'package.json'),
            JSON.stringify({
                private: true,
                scripts: { check: 'node check.ts' },
            }),
        );
        const npm = env.npm_execpath;
        assert.ok(npm, 'Run through npm for policy fixtures');
        const run = (flags: readonly string[]) =>
            spawnSync(process.execPath, [npm, ...flags, 'run', 'check'], {
                cwd: directory,
                env,
                encoding: 'utf8',
                timeout: 15000,
            });
        assert.equal(run([]).status, 0);
        for (const flag of ['--ignore-scripts=false', '--save-exact=false']) {
            const child = run([flag]);
            assert.equal(child.status, 1);
            assert.match(child.stderr, /Unsafe effective npm setting/);
        }
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
});

test('rejects embedded debug sources, credentials, and unexpected lifecycle code', () => {
    for (const content of [
        '//# sourceMappingURL=data:application/json;base64,e30=',
        '//# sourceURL=/private/src.ts',
        '{"sourcesContent":["private code"]}',
        'npm_' + 'x'.repeat(40),
        'const path = "/Users/private/project";',
    ]) {
        const candidate = files();
        candidate.set('dist/index.js', Buffer.from(content));
        assert.throws(() => validateFiles(candidate, '1.0.0'));
    }
    for (const change of [
        { scripts: { postinstall: 'node payload.js' } },
        { dependencies: { payload: '1.0.0' } },
        { bin: './dist/index.js' },
    ]) {
        const candidate = files();
        const metadata = JSON.parse(
            candidate.get('package.json')!.toString('utf8'),
        ) as PackageMetadata;
        candidate.set(
            'package.json',
            Buffer.from(JSON.stringify({ ...metadata, ...change })),
        );
        assert.throws(() => validateFiles(candidate, '1.0.0'));
    }
});

test('dependency policy rejects off-registry packages, missing integrity and install hooks', () => {
    const metadata = JSON.parse(
        readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as PackageMetadata;
    const original = JSON.parse(
        readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'),
    ) as PackageLock;
    validateDependencies(metadata, original);
    const key = Object.keys(original.packages).find(Boolean);
    assert.ok(key);
    for (const change of [
        { resolved: 'https://example.com/payload.tgz' },
        { resolved: 'https://registry.npmjs.org/payload/-/payload-1.0.0.tgz' },
        { integrity: '' },
        { hasInstallScript: true },
        { link: true },
    ]) {
        const candidate = structuredClone(original);
        Object.assign(candidate.packages[key]!, change);
        assert.throws(() => validateDependencies(metadata, candidate));
    }
    const blocked = structuredClone(original);
    blocked.packages['node_modules/codex-setup'] = { ...blocked.packages[key] };
    assert.throws(
        () => validateDependencies(metadata, blocked),
        /Blocked incident/,
    );
});

test('dependency policy rejects merged lockfiles with missing or mismatched development entries', () => {
    const metadata = JSON.parse(
        readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as PackageMetadata;
    const original = JSON.parse(
        readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'),
    ) as PackageLock;
    for (const name of Object.keys(metadata.devDependencies)) {
        const key = `node_modules/${name}`;
        const mismatched = structuredClone(original);
        Object.assign(mismatched.packages[key]!, {
            version: '0.0.0',
            resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-0.0.0.tgz`,
        });
        const missing = structuredClone(original);
        delete missing.packages[key];
        for (const candidate of [mismatched, missing])
            assert.throws(
                () => validateDependencies(metadata, candidate),
                /Locked development dependency does not match package.json/,
            );
    }
});

test('runtime policy rejects superseded security baselines and npm without age filtering', () => {
    for (const node of ['22.24.0', '24.24.0', '26.15.0', '26.16.0'])
        validateRuntime(node, '11.19.0');
    for (const node of [
        '20.19.0',
        '22.23.4',
        '22.23.99',
        '24.22.1',
        '24.23.99',
        '25.1.0',
        '26.12.1',
        '26.14.99',
    ])
        assert.throws(
            () => validateRuntime(node, '11.19.0'),
            /security-patched/,
        );
    assert.throws(() => validateRuntime('24.24.0', '10.9.0'), /npm 11.19/);
});

test('source policy rejects authored JavaScript and compiler downgrades', () => {
    validateTypeScriptSourceNames([
        'src/index.ts',
        'scripts/pack.ts',
        'tests/release.test.ts',
    ]);
    for (const file of [
        'src/legacy.js',
        'scripts/release.mjs',
        'helper.cjs',
        'component.jsx',
    ])
        assert.throws(
            () => validateTypeScriptSourceNames([file]),
            /must use TypeScript/,
        );
    const metadata = JSON.parse(
        readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as PackageMetadata;
    const lock = JSON.parse(
        readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'),
    ) as PackageLock;
    metadata.devDependencies.typescript = '6.0.3';
    lock.packages[''].devDependencies = { ...metadata.devDependencies };
    assert.throws(() => validateDependencies(metadata, lock), /TypeScript 7/);
});
