import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateRelease } from '../scripts/check-release.ts';
import { requestPublication } from '../scripts/request-publication.ts';
import { checkNpmVersion } from '../scripts/check-npm-version.ts';
import { checkPublished } from '../scripts/check-published.ts';
import {
    syncReleaseChoice,
    updateReleaseChoice,
} from '../scripts/sync-release-version.ts';
import type { Fetcher } from '../scripts/types.ts';

type FakeResponse = [status: number, body?: unknown];
type ApiCall = Omit<RequestInit, 'body' | 'headers' | 'method'> & {
    url: string;
    body: unknown;
    headers: Headers;
    method: string;
};

test('the credential-isolated publication job runs its TypeScript verifier against exact artifact bytes', async () => {
    const workflow = await readFile(
        new URL('../.github/workflows/publish.yml', import.meta.url),
        'utf8',
    );
    const verifier = workflow.match(
        /node --input-type=module-typescript <<'TS'\n([\s\S]*?)\n {10}TS/,
    );
    assert.ok(verifier?.[1], 'Publish verification must remain TypeScript');
    const source = verifier[1].replaceAll(/^ {10}/gm, '');
    const publicationJob = workflow.split('\n  publish:\n')[1];
    assert.ok(publicationJob);
    assert.doesNotMatch(
        publicationJob.split('\n    steps:\n')[0] ?? '',
        /\n    if:/,
    );
    assert.match(
        publicationJob,
        /- name: Publish verified bytes with OIDC and no lifecycle scripts\n        if: steps\.fresh-registry\.outputs\.publish == 'true'/,
    );
    assert.match(publicationJob, /contents: write\n      id-token: write/);
    assert.doesNotMatch(
        publicationJob,
        /actions\/checkout|npm ci|npm install|npm run build|node scripts\//,
    );
    const directory = await mkdtemp(
        join(tmpdir(), 'mixtape-publish-verifier-'),
    );
    const filename = 'playwright-mixtape-reporter-1.0.4.tgz';
    const bytes = Buffer.from('synthetic artifact identity fixture');
    try {
        const verifierFile = join(directory, 'verifier.mts');
        await writeFile(verifierFile, source);
        const typecheck = spawnSync(
            process.execPath,
            [
                fileURLToPath(
                    new URL(
                        '../node_modules/typescript/bin/tsc',
                        import.meta.url,
                    ),
                ),
                '--noEmit',
                '--strict',
                '--module',
                'NodeNext',
                '--target',
                'ES2022',
                '--types',
                'node',
                '--typeRoots',
                fileURLToPath(
                    new URL('../node_modules/@types', import.meta.url),
                ),
                verifierFile,
            ],
            { cwd: directory, encoding: 'utf8', timeout: 30_000 },
        );
        assert.equal(typecheck.status, 0, typecheck.stdout + typecheck.stderr);
        await mkdir(join(directory, 'release'));
        await writeFile(join(directory, 'release', filename), bytes);
        const env = {
            PATH: process.env.PATH,
            RELEASE_TAG: 'v1.0.4',
            PACKAGE_FILE: filename,
            EXPECTED_SHA256: createHash('sha256').update(bytes).digest('hex'),
        };
        // Exercise the exact Node stdin mode used by the publishing job, even under Bun.
        const node = process.versions.bun ? 'node' : process.execPath;
        const verify = (change: NodeJS.ProcessEnv = {}) =>
            spawnSync(node, ['--input-type=module-typescript'], {
                cwd: directory,
                input: source,
                encoding: 'utf8',
                timeout: 10000,
                env: { ...env, ...change },
            });
        assert.equal(verify().status, 0);
        for (const change of [
            { EXPECTED_SHA256: '0'.repeat(64) },
            { PACKAGE_FILE: '../wrong.tgz' },
            { RELEASE_TAG: 'main' },
        ])
            assert.notEqual(verify(change).status, 0);
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

test('the final npm registry check rejects stale or conflicting publication state', async () => {
    const workflow = await readFile(
        new URL('../.github/workflows/publish.yml', import.meta.url),
        'utf8',
    );
    const match = workflow.match(
        /node --input-type=module-typescript <<'TS_REGISTRY'\n([\s\S]*?)\n {10}TS_REGISTRY/,
    );
    assert.ok(match?.[1]);
    const source = match[1].replaceAll(/^ {10}/gm, '');
    const dir = await mkdtemp(join(tmpdir(), 'mixtape-final-registry-'));
    const name = 'playwright-mixtape-reporter';
    const filename = `${name}-1.0.4.tgz`;
    const bytes = Buffer.from('synthetic tested archive');
    const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const entry = (value = integrity) => ({
        name,
        version: '1.0.4',
        dist: { integrity: value },
    });
    const registry = (versions: unknown) => ({ name, versions });
    const prelude = `
    globalThis.fetch = async (_input: string | URL | Request, options?: RequestInit) => {
        if (options?.redirect !== 'error' || new Headers(options.headers).has('authorization')) throw new Error('Unsafe request');
        return new Response(process.env.SYNTHETIC_BODY, { status: Number(process.env.SYNTHETIC_STATUS) });
    };
    `;
    try {
        await mkdir(join(dir, 'release'));
        await writeFile(join(dir, 'release', filename), bytes);
        const script = join(dir, 'registry.mts');
        await writeFile(script, source);
        const typecheck = spawnSync(
            process.execPath,
            [
                fileURLToPath(
                    new URL(
                        '../node_modules/typescript/bin/tsc',
                        import.meta.url,
                    ),
                ),
                '--noEmit',
                '--strict',
                '--module',
                'NodeNext',
                '--target',
                'ES2022',
                '--types',
                'node',
                '--typeRoots',
                fileURLToPath(
                    new URL('../node_modules/@types', import.meta.url),
                ),
                script,
            ],
            { cwd: dir, encoding: 'utf8', timeout: 30000 },
        );
        assert.equal(typecheck.status, 0, typecheck.stdout + typecheck.stderr);
        const run = async (
            status: number,
            body: unknown,
            buildPublish = 'true',
        ) => {
            const output = join(dir, 'output');
            await writeFile(output, '');
            const result = spawnSync(
                process.versions.bun ? 'node' : process.execPath,
                ['--input-type=module-typescript'],
                {
                    cwd: dir,
                    input: prelude + source,
                    encoding: 'utf8',
                    timeout: 10000,
                    env: {
                        PATH: process.env.PATH,
                        RELEASE_TAG: 'v1.0.4',
                        PACKAGE_FILE: filename,
                        EXPECTED_SHA256: sha256,
                        BUILD_PUBLISH: buildPublish,
                        GITHUB_OUTPUT: output,
                        SYNTHETIC_STATUS: String(status),
                        SYNTHETIC_BODY: JSON.stringify(body),
                    },
                },
            );
            return { result, output: await readFile(output, 'utf8') };
        };
        for (const build of ['true', 'false']) {
            const existing = await run(
                200,
                registry({ '1.0.4': entry() }),
                build,
            );
            assert.equal(existing.result.status, 0, existing.result.stderr);
            assert.equal(existing.output, 'publish=false\n');
        }
        const missing = await run(
            200,
            registry({ '1.0.3': {}, '2.0.0-beta.1': {} }),
        );
        assert.equal(missing.result.status, 0, missing.result.stderr);
        assert.equal(missing.output, 'publish=true\n');
        for (const scenario of [
            [200, registry({ '1.0.4': entry('wrong') }), 'true'],
            [200, registry({ '1.0.3': {} }), 'false'],
            [200, registry({ '1.0.5': {} }), 'true'],
            [200, registry({ invalid: {} }), 'true'],
            [500, {}, 'true'],
            [404, {}, 'true'],
        ] as const) {
            const failure = await run(scenario[0], scenario[1], scenario[2]);
            assert.notEqual(failure.result.status, 0);
            assert.equal(failure.output, '');
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('GitHub release creation checks published bytes and tags and preserves existing releases', async () => {
    const workflow = await readFile(
        new URL('../.github/workflows/publish.yml', import.meta.url),
        'utf8',
    );
    const match = workflow.match(
        /node --input-type=module-typescript <<'TS_RELEASE'\n([\s\S]*?)\n {10}TS_RELEASE/,
    );
    assert.ok(match?.[1]);
    const source = match[1].replaceAll(/^ {10}/gm, '');
    const directory = await mkdtemp(join(tmpdir(), 'mixtape-github-release-'));
    const filename = 'playwright-mixtape-reporter-1.0.4.tgz';
    const bytes = Buffer.from('synthetic release artifact');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
    const commit = 'a'.repeat(40);
    const registry = (latest = '1.0.4', sri = integrity) => [
        200,
        {
            name: 'playwright-mixtape-reporter',
            versions: {
                '1.0.4': {
                    name: 'playwright-mixtape-reporter',
                    version: '1.0.4',
                    dist: { integrity: sri },
                },
            },
            'dist-tags': { latest },
        },
    ];
    const ref = [200, { object: { type: 'commit', sha: commit } }];
    const generated = [200, { body: 'Generated changes' }];
    const prelude = `
    const responses = JSON.parse(process.env.SYNTHETIC_RESPONSES!);
    globalThis.setTimeout = ((callback: () => void) => { callback(); return 0; }) as unknown as typeof setTimeout;
    globalThis.fetch = async (input: string | URL | Request, options?: RequestInit) => {
        console.log(JSON.stringify({ url: String(input), method: options?.method ?? 'GET', body: options?.body ? JSON.parse(String(options.body)) : null, authenticated: new Headers(options?.headers).has('authorization'), redirect: options?.redirect }));
        const next = responses.shift();
        if (!next) throw new Error('Unexpected request');
        return new Response(JSON.stringify(next[1] ?? {}), { status: next[0] });
    };
    `;
    try {
        await mkdir(join(directory, 'release'));
        await writeFile(join(directory, 'release', filename), bytes);
        const input = join(directory, 'release.mts');
        await writeFile(input, source);
        const typecheck = spawnSync(
            process.execPath,
            [
                fileURLToPath(
                    new URL(
                        '../node_modules/typescript/bin/tsc',
                        import.meta.url,
                    ),
                ),
                '--noEmit',
                '--strict',
                '--module',
                'NodeNext',
                '--target',
                'ES2022',
                '--types',
                'node',
                '--typeRoots',
                fileURLToPath(
                    new URL('../node_modules/@types', import.meta.url),
                ),
                input,
            ],
            { cwd: directory, encoding: 'utf8', timeout: 30000 },
        );
        assert.equal(typecheck.status, 0, typecheck.stdout + typecheck.stderr);
        const run = (responses: unknown[], changes: NodeJS.ProcessEnv = {}) =>
            spawnSync(
                process.versions.bun ? 'node' : process.execPath,
                ['--input-type=module-typescript'],
                {
                    cwd: directory,
                    input: prelude + source,
                    encoding: 'utf8',
                    timeout: 10000,
                    env: {
                        PATH: process.env.PATH,
                        GITHUB_REPOSITORY:
                            'yuriidrapak/playwright-mixtape-reporter',
                        GITHUB_SHA: commit,
                        GH_TOKEN: 'synthetic-secret',
                        RELEASE_TAG: 'v1.0.4',
                        PACKAGE_FILE: filename,
                        EXPECTED_SHA256: sha256,
                        SYNTHETIC_RESPONSES: JSON.stringify(responses),
                        ...changes,
                    },
                },
            );
        for (const latest of ['1.0.4', '1.1.0']) {
            const result = run([
                registry(latest),
                ref,
                [404],
                generated,
                [201, {}],
            ]);
            assert.equal(result.status, 0, result.stderr);
            const calls = result.stdout
                .split('\n')
                .filter((line) => line.startsWith('{'))
                .map((line) => JSON.parse(line));
            assert.equal(calls[0].authenticated, false);
            assert.ok(calls.every((call) => call.redirect === 'error'));
            assert.equal(
                calls.at(-1).body.make_latest,
                latest === '1.0.4' ? 'true' : 'false',
            );
            assert.match(
                calls.at(-1).body.body,
                /npmjs\.com\/package\/playwright-mixtape-reporter\/v\/1\.0\.4/,
            );
            assert.match(calls.at(-1).body.body, /Generated changes/);
            assert.match(calls.at(-1).body.body, new RegExp(sha256));
        }
        const existing = run([
            registry(),
            ref,
            [200, { tag_name: 'v1.0.4', draft: false, prerelease: false }],
        ]);
        assert.equal(existing.status, 0, existing.stderr);
        assert.doesNotMatch(existing.stdout, /"method":"POST"/);
        const annotated = run([
            registry(),
            [200, { object: { type: 'tag', sha: 'b'.repeat(40) } }],
            ref,
            [200, { tag_name: 'v1.0.4', draft: false, prerelease: false }],
        ]);
        assert.equal(annotated.status, 0, annotated.stderr);
        const retry = run([
            [404],
            registry(),
            ref,
            [200, { tag_name: 'v1.0.4', draft: false, prerelease: false }],
        ]);
        assert.equal(retry.status, 0, retry.stderr);
        for (const responses of [
            [registry('1.0.4', 'wrong')],
            [
                registry(),
                [200, { object: { type: 'commit', sha: 'c'.repeat(40) } }],
            ],
            [
                registry(),
                ref,
                [200, { tag_name: 'v1.0.4', draft: true, prerelease: false }],
            ],
            [
                registry(),
                ref,
                [200, { tag_name: 'v1.0.4', draft: false, prerelease: true }],
            ],
            [registry(), ref, [403, { message: 'synthetic-secret' }]],
        ]) {
            const result = run(responses);
            assert.notEqual(result.status, 0);
            assert.doesNotMatch(result.stderr, /synthetic-secret/);
            assert.doesNotMatch(result.stdout, /"method":"POST"/);
        }
        const wrongHash = run([], { EXPECTED_SHA256: '0'.repeat(64) });
        assert.notEqual(wrongHash.status, 0);
        assert.equal(wrongHash.stdout, '');
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

const dropdownFixture = `name: Publication fixture
on:
  workflow_dispatch:
    inputs:
      # BEGIN version from package.json (npm run release:sync)
      version:
        type: string
        default: '0.0.1'
      # END version from package.json
permissions:
  contents: read
jobs:
  publish:
    environment: npm
`;

test('generates only the committed version choice and preserves the surrounding workflow', () => {
    for (const eol of ['\n', '\r\n']) {
        const workflow = dropdownFixture.replaceAll('\n', eol);
        const updated = updateReleaseChoice(workflow, '2.4.6');
        assert.ok(
            updated.startsWith(
                workflow.slice(0, workflow.indexOf('      # BEGIN')),
            ),
        );
        assert.ok(
            updated.endsWith(workflow.slice(workflow.indexOf('      # END'))),
        );
        assert.ok(
            updated.includes(
                `        type: choice${eol}        default: '2.4.6'${eol}        options:${eol}          - '2.4.6'${eol}`,
            ),
        );
        assert.doesNotMatch(updated, /0\.0\.1/);
        assert.equal(updateReleaseChoice(updated, '2.4.6'), updated);
    }
});

test('refuses malformed version sources and ambiguous generated sections', () => {
    for (const version of [
        undefined,
        1,
        '',
        '1.2',
        'v1.2.3',
        '1.2.3-beta',
        '01.2.3',
        '1.2.3\n',
        "1.2.3'\npermissions: write-all",
    ]) {
        assert.throws(() => updateReleaseChoice(dropdownFixture, version));
    }
    for (const workflow of [
        dropdownFixture.replace('      # BEGIN', '      # missing BEGIN'),
        dropdownFixture.replace('      # END', '      # missing END'),
        dropdownFixture + dropdownFixture,
        dropdownFixture.split('\n').reverse().join('\n'),
    ]) {
        assert.throws(() => updateReleaseChoice(workflow, '1.2.3'), /marker/);
    }
});

test('checks the package version without writing and syncs after a version bump', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mixtape-release-choice-'));
    const workflowPath = join(directory, '.github/workflows/publish.yml');
    const metadataPath = join(directory, 'package.json');
    try {
        await mkdir(join(directory, '.github/workflows'), { recursive: true });
        await writeFile(metadataPath, JSON.stringify({ version: '1.0.3' }));
        await writeFile(workflowPath, dropdownFixture);
        await assert.rejects(
            syncReleaseChoice(directory, { check: true }),
            /npm run release:sync/,
        );
        assert.equal(await readFile(workflowPath, 'utf8'), dropdownFixture);
        assert.equal(await syncReleaseChoice(directory), '1.0.3');
        assert.equal(
            await syncReleaseChoice(directory, { check: true }),
            '1.0.3',
        );
        await writeFile(metadataPath, JSON.stringify({ version: '1.1.0' }));
        await assert.rejects(
            syncReleaseChoice(directory, { check: true }),
            /stale/,
        );
        await syncReleaseChoice(directory);
        const updated = await readFile(workflowPath, 'utf8');
        assert.match(updated, /default: '1\.1\.0'/);
        assert.doesNotMatch(updated, /1\.0\.3/);
        await syncReleaseChoice(directory, { check: true });
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
});

function fixture() {
    return {
        metadata: { name: 'playwright-mixtape-reporter', version: '1.0.2' },
        lock: { version: '1.0.2', packages: { '': { version: '1.0.2' } } },
        event: {
            repository: {
                full_name: 'yuriidrapak/playwright-mixtape-reporter',
                private: false,
            },
            inputs: { version: '1.0.2' },
        },
        env: {
            GITHUB_EVENT_NAME: 'workflow_dispatch',
            GITHUB_REPOSITORY: 'yuriidrapak/playwright-mixtape-reporter',
            GITHUB_REF: 'refs/heads/main',
            GITHUB_SHA: 'a'.repeat(40),
            GITHUB_ACTOR: 'yuriidrapak',
            GITHUB_TRIGGERING_ACTOR: 'yuriidrapak',
            GH_TOKEN: 'synthetic-workflow-credential',
            RELEASE_GITHUB_TOKEN: 'synthetic-tag-credential',
        } as NodeJS.ProcessEnv,
    };
}

function npmVersions(
    versions: readonly string[] = ['1.0.1'],
    latest = versions.at(-1),
): FakeResponse {
    return [
        200,
        {
            name: 'playwright-mixtape-reporter',
            versions: Object.fromEntries(
                versions.map((version) => [version, {}]),
            ),
            'dist-tags': { latest },
        },
    ];
}

function fakeApi(responses: FakeResponse[]) {
    const calls: ApiCall[] = [];
    const fetcher: Fetcher = async (url, options) => {
        calls.push({
            url,
            ...options,
            method: options.method ?? 'GET',
            body:
                typeof options.body === 'string'
                    ? (JSON.parse(options.body) as unknown)
                    : undefined,
            headers: new Headers(options.headers),
        });
        assert.ok(responses.length, 'Unexpected API request');
        const [status, body] = responses.shift()!;
        return new Response(
            status === 204 ? null : JSON.stringify(body ?? {}),
            { status },
        );
    };
    return { calls, fetcher };
}

test('manual publication requires the exact stable version, public repository and immutable tag', () => {
    const { metadata, event, env } = fixture();
    env.GITHUB_REF = 'refs/tags/v1.0.2';
    assert.equal(validateRelease(metadata, event, env), 'v1.0.2');
    for (const version of [
        '1.0.3',
        'v1.0.2',
        '1.0.2-beta.1',
        '01.0.2',
        '1.0.2\n',
        '$(echo unsafe)',
        '',
    ]) {
        assert.throws(() =>
            validateRelease(metadata, { ...event, inputs: { version } }, env),
        );
    }
    assert.throws(
        () =>
            validateRelease(metadata, event, {
                ...env,
                GITHUB_EVENT_NAME: 'release',
            }),
        /manually/,
    );
    for (const ref of [
        'refs/heads/main',
        'refs/heads/feature',
        'refs/tags/v1.0.3',
    ]) {
        assert.throws(
            () => validateRelease(metadata, event, { ...env, GITHUB_REF: ref }),
            /immutable release tag/,
        );
    }
    assert.throws(
        () =>
            validateRelease(
                metadata,
                {
                    ...event,
                    repository: { ...event.repository, private: true },
                },
                env,
            ),
        /public/,
    );
    assert.throws(() =>
        validateRelease(
            metadata,
            {
                ...event,
                repository: { ...event.repository, full_name: 'other/repo' },
            },
            env,
        ),
    );
});

test('main request rejects unmerged versions and unauthorized reruns before any API call', async () => {
    for (const change of [
        (input: ReturnType<typeof fixture>) => {
            input.metadata.version = '1.0.1';
        },
        (input: ReturnType<typeof fixture>) => {
            input.lock.packages[''].version = '1.0.1';
        },
        (input: ReturnType<typeof fixture>) => {
            input.env.GITHUB_REF = 'refs/heads/feature';
        },
        (input: ReturnType<typeof fixture>) => {
            input.env.GITHUB_ACTOR = 'another-user';
        },
        (input: ReturnType<typeof fixture>) => {
            input.env.GITHUB_TRIGGERING_ACTOR = 'another-user';
        },
        (input: ReturnType<typeof fixture>) => {
            input.env.GITHUB_SHA = 'main';
        },
    ]) {
        const input = fixture();
        change(input);
        const mock = fakeApi([]);
        await assert.rejects(
            requestPublication({ ...input, fetcher: mock.fetcher }),
        );
        assert.equal(mock.calls.length, 0);
    }
});

test('creates a tag at the requested main commit and dispatches the same version on that tag', async () => {
    const input = fixture();
    const mock = fakeApi([npmVersions(), [404], [201, {}], [204]]);
    assert.equal(
        await requestPublication({ ...input, fetcher: mock.fetcher }),
        'v1.0.2',
    );
    assert.deepEqual(
        mock.calls.map((call) => call.method),
        ['GET', 'GET', 'POST', 'POST'],
    );
    assert.equal(
        mock.calls[0]!.url,
        'https://registry.npmjs.org/playwright-mixtape-reporter',
    );
    assert.equal(mock.calls[0]!.headers.get('Authorization'), null);
    assert.deepEqual(mock.calls[2]!.body, {
        ref: 'refs/tags/v1.0.2',
        sha: input.env.GITHUB_SHA,
    });
    assert.equal(
        mock.calls[2]!.headers.get('Authorization'),
        `Bearer ${input.env.RELEASE_GITHUB_TOKEN}`,
    );
    assert.equal(
        mock.calls[3]!.url,
        'https://api.github.com/repos/yuriidrapak/playwright-mixtape-reporter/actions/workflows/publish.yml/dispatches',
    );
    assert.deepEqual(mock.calls[3]!.body, {
        ref: 'v1.0.2',
        inputs: { version: '1.0.2' },
    });
    assert.equal(
        mock.calls[3]!.headers.get('Authorization'),
        `Bearer ${input.env.GH_TOKEN}`,
    );
    assert.ok(mock.calls.every((call) => call.redirect === 'error'));
});

test('retries reuse the exact existing tag without tag credentials or mutation', async () => {
    for (const annotated of [false, true]) {
        const input = fixture();
        delete input.env.RELEASE_GITHUB_TOKEN;
        const target = { type: 'commit', sha: input.env.GITHUB_SHA };
        const responses: FakeResponse[] = annotated
            ? [
                  [200, { object: { type: 'tag', sha: 'b'.repeat(40) } }],
                  [200, { object: target }],
                  [204],
              ]
            : [[200, { object: target }], [204]];
        const mock = fakeApi([npmVersions(), ...responses]);
        await requestPublication({ ...input, fetcher: mock.fetcher });
        assert.equal(
            mock.calls.filter((call) => call.method === 'POST').length,
            1,
        );
        assert.match(mock.calls.at(-1)!.url, /\/dispatches$/);
    }
});

test('conflicting tags, missing credentials and API failures never dispatch or move a tag', async () => {
    const scenarios: {
        responses: FakeResponse[];
        noToken?: boolean;
        error: RegExp;
    }[] = [
        {
            responses: [
                [200, { object: { type: 'commit', sha: 'b'.repeat(40) } }],
            ],
            error: /different commit/,
        },
        { responses: [[404]], noToken: true, error: /RELEASE_GITHUB_TOKEN/ },
        {
            responses: [[403, { message: 'synthetic-private-response' }]],
            error: /HTTP 403/,
        },
        {
            responses: [
                [404],
                [403, { message: 'synthetic-private-response' }],
            ],
            error: /HTTP 403/,
        },
    ];
    for (const scenario of scenarios) {
        const input = fixture();
        if (scenario.noToken) delete input.env.RELEASE_GITHUB_TOKEN;
        const mock = fakeApi([npmVersions(), ...scenario.responses]);
        await assert.rejects(
            requestPublication({ ...input, fetcher: mock.fetcher }),
            (error: unknown) => {
                assert.ok(error instanceof Error);
                assert.match(error.message, scenario.error);
                assert.doesNotMatch(error.message, /synthetic-/);
                return true;
            },
        );
        assert.ok(
            mock.calls.every(
                (call) =>
                    !call.url.endsWith('/dispatches') &&
                    !['PATCH', 'DELETE'].includes(call.method),
            ),
        );
    }
});

test('a failed dispatch is reported instead of claiming publication succeeded', async () => {
    const input = fixture();
    const mock = fakeApi([
        npmVersions(),
        [200, { object: { type: 'commit', sha: input.env.GITHUB_SHA } }],
        [422],
    ]);
    await assert.rejects(
        requestPublication({ ...input, fetcher: mock.fetcher }),
        /HTTP 422/,
    );
});

test('npm version ordering is numeric and considers all stable versions, not just latest', async () => {
    for (const [candidate, published, newest] of [
        ['1.0.10', ['1.0.9', '0.0.0-stage'], '1.0.9'],
        ['2.0.0', ['1.99.99', '2.0.0-beta.1'], '1.99.99'],
        ['1.0.2', ['1.0.1+build.2'], '1.0.1+build.2'],
        ['1.0.0', ['0.0.0-stage'], undefined],
        [
            '9007199254740993.0.0',
            ['9007199254740992.0.0'],
            '9007199254740992.0.0',
        ],
    ] as const) {
        const mock = fakeApi([npmVersions(published)]);
        assert.equal(
            await checkNpmVersion(
                { ...fixture().metadata, version: candidate },
                { fetcher: mock.fetcher },
            ),
            newest,
        );
        assert.equal(mock.calls.length, 1);
        assert.equal(mock.calls[0]!.headers.get('Authorization'), null);
        assert.equal(mock.calls[0]!.redirect, 'error');
        assert.ok(mock.calls[0]!.signal instanceof AbortSignal);
    }
    for (const versions of [
        ['1.0.2'],
        ['1.0.3'],
        ['1.0.10', '1.0.1'],
        ['1.0.2+build'],
    ]) {
        const mock = fakeApi([npmVersions(versions, '1.0.1')]);
        await assert.rejects(
            requestPublication({ ...fixture(), fetcher: mock.fetcher }),
            /must be higher than npm's newest stable version/,
        );
        assert.equal(
            mock.calls.length,
            1,
            'No GitHub API calls before version approval',
        );
    }
});

test('npm lookup failures and malformed metadata prevent tags and dispatches', async () => {
    for (const response of [
        [404, { error: 'synthetic-private-response' }],
        [503, { error: 'synthetic-private-response' }],
        [200, { name: 'another-package', versions: { '1.0.1': {} } }],
        [200, { name: fixture().metadata.name }],
        [200, { name: fixture().metadata.name, versions: [] }],
        [200, { name: fixture().metadata.name, versions: {} }],
        npmVersions(['invalid-version']),
        npmVersions(['1.0.1\n']),
    ] as FakeResponse[]) {
        const mock = fakeApi([response]);
        await assert.rejects(
            requestPublication({ ...fixture(), fetcher: mock.fetcher }),
            (error: unknown) => {
                assert.ok(error instanceof Error);
                assert.doesNotMatch(error.message, /synthetic-/);
                return true;
            },
        );
        assert.equal(mock.calls.length, 1);
    }
    await assert.rejects(
        requestPublication({
            ...fixture(),
            fetcher: async () => {
                throw new Error('Registry unavailable');
            },
        }),
        /Registry unavailable/,
    );
});

test('the upload gate rechecks version ordering and preserves identical-artifact retries', async () => {
    const { metadata } = fixture();
    const integrity = 'sha512-synthetic-integrity';
    const available = fakeApi([[404], npmVersions()]);
    assert.equal(
        await checkPublished(metadata, integrity, {
            fetcher: available.fetcher,
        }),
        true,
    );
    assert.ok(
        available.calls.every(
            (call) => call.headers.get('Authorization') === null,
        ),
    );

    const newerRelease = fakeApi([[404], npmVersions(['1.0.3'])]);
    await assert.rejects(
        checkPublished(metadata, integrity, { fetcher: newerRelease.fetcher }),
        /must be higher/,
    );
    const identical = fakeApi([[200, { ...metadata, dist: { integrity } }]]);
    assert.equal(
        await checkPublished(metadata, integrity, {
            fetcher: identical.fetcher,
        }),
        false,
    );
    assert.equal(identical.calls.length, 1);
    for (const response of [
        [200, { ...metadata, dist: { integrity: 'different' } }],
        [200, { ...metadata, name: 'another-package', dist: { integrity } }],
        [200, { ...metadata, version: '1.0.1', dist: { integrity } }],
        [503, { error: 'unavailable' }],
    ] as FakeResponse[]) {
        const mock = fakeApi([response]);
        await assert.rejects(
            checkPublished(metadata, integrity, { fetcher: mock.fetcher }),
        );
        assert.equal(mock.calls.length, 1);
    }
});
