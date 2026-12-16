# Supply-chain security

These controls apply to this repository's dependencies, development tools and
release artifacts. They reduce exposure; they do not establish that a dependency
or build host is trustworthy. Runtime data handling is covered in
[SECURITY.md](../SECURITY.md).

## Dependencies and tools

The shipped reporter uses Node-compatible built-ins and the consuming project's
Playwright peer. Development dependencies are pinned exactly in `package.json` and
`package-lock.json`. Use the runtime in `.nvmrc` and npm 11.19 or newer.

Runtime minimums follow the [December 2026 Node security release](https://nodejs.org/en/blog/vulnerability/december-2026-security-releases).
Review newer advisories before changing those requirements.
CI downloads the official [Bun 1.4.5 Linux binary](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.5)
outside the checkout and verifies the pinned archive SHA-256 before extraction.
Review the [release notes](https://bun.com/blog/bun-v1.4.5) and the publisher's
asset digest together when updating Bun. The npm lockfile and publication
toolchain remain shared across runtime checks.

Repository `.npmrc` blocks install scripts, pins the public registry, saves exact
versions and filters releases younger than seven days. `npm run security` checks
the lockfile and effective non-secret npm settings, including inherited overrides.
CI also supplies `--min-release-age=7` explicitly. These are repository controls,
not configuration imposed on package consumers.

The policy check compares each resolved development dependency version with its
manifest pin, catching inconsistent merge results before installation.

The age filter reduces exposure to newly published malware; it does not repair
vulnerabilities. For a verified urgent patch, document a narrow exception with
the advisory, package/version, reason and removal date. Do not delay a critical
fix to satisfy the cooldown. See [npm configuration](https://docs.npmjs.com/cli/using-npm/config/)
and [Dependabot cooldowns](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference#cooldown).

When updating dependencies:

1. Verify the publisher and primary advisory. Review every lockfile change,
   including registry URL, version, integrity, install scripts and maintainers.
2. Keep script blocking and release-age controls. Avoid floating tools,
   downloaded repair scripts, broad age bypasses and `npm audit fix --force`.
3. Run builds and tests in a disposable environment without publishing, signing,
   cloud or personal credentials. Use synthetic fixtures for security tests.
4. Run the [development checks](development.md) and inspect the actual archive.
   A clean audit, lockfile or provenance record is not a malware-free guarantee.

`ignore-scripts` prevents install hooks, not code executed later by an import,
compiler, linter or test runner.

## Artifacts and publication

`scripts/artifact-policy.ts` defines an exact reviewed file inventory. Update it
deliberately for public modules. `npm run pack` builds and inspects compressed
archive bytes, rejecting unexpected files, links, traversal, debug/source-map
material, common credential patterns and oversized contents. Keep environment
files, agent state, private keys, test reports and traces out of release archives.

Smoke-test the printed archive with `npm run test:package --` followed by its
explicit local `./…tgz` path. The check compares archive contents with the reviewed
build and tests a consumer installation. Do not modify, rebuild or repack an
artifact after testing it.

GitHub Actions are pinned to commit SHAs. Release validation and publication are
separate jobs: only the final job receives OIDC publishing permission and the npm
environment. It receives the tested tarball, verifies its identity and digest,
then publishes without checking out source, installing dependencies or executing
package code. After npm confirms the tested archive, the same job uses
repository contents write permission to create the matching GitHub Release.
It verifies the existing tag and leaves an existing published release unchanged.
Every required check must pass for the exact release commit.

Protect release tags, repository access and the publishing environment. OIDC does
not disable alternate token-based publication; restrict those paths on npm.
Repository files and CODEOWNERS do not enforce account or branch settings by
themselves. Follow the [release guide](releasing.md),
[npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) and
[provenance documentation](https://docs.npmjs.com/generating-provenance-statements/).

## Suspected compromise

Stop publication and preserve affected versions, lockfiles, artifact digests and
CI logs without copying secrets into issues. Determine whether suspicious code
was downloaded or executed, including through imports or development tools.
Isolate affected runners; deleting `node_modules` alone is not remediation.

If credentials may have been accessed, revoke or rotate them from a clean
environment, review publishing access and rebuild from reviewed sources. Follow
the primary advisory. For affected releases, use the
[vulnerability reporting process](../SECURITY.md#reporting-a-vulnerability), notify
users and publish a reviewed fix. Do not silently replace a published version or
release tag.
