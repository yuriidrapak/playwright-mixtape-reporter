# Releasing

Publish through **Actions → Publish npm package → Run workflow** after the
release changes have merged to `main`. Merges, tags and GitHub Releases do not
publish to npm automatically. The workflow does not bump versions. A successful
publication run also creates the matching GitHub Release.

## Prepare a version

1. Update `package.json` and `package-lock.json` together, using
   `npm version patch --no-git-tag-version --ignore-scripts` or the appropriate
   minor/major version.
2. Update the changelog and run `npm run release:sync` to regenerate the publish
   form's version choice.
3. Validate the candidate in a clean environment without publishing credentials:

```sh
nvm use
npm run security
npm ci --ignore-scripts
npm run check
npm run test:bun
npx --no-install playwright install chromium
npm run test:browser
npm run test:browser:bun
npm audit --audit-level=high
node scripts/check-npm-version.ts
npm run pack
npm run test:package -- ./playwright-mixtape-reporter-1.1.0.tgz --bun
```

Use [Bun 1.4.5+](development.md#bun) alongside Node and the candidate's actual
version in the filename. The `--bun` flag adds a second runtime to the Node
consumer checks on the same installation. `npm run pack` builds and
inspects the archive, then prints its SHA-256. Test that exact file; do not modify,
rebuild or repack it afterward. Bare `npm pack` does not build or verify because
install/lifecycle scripts are disabled.

The package inventory in `scripts/artifact-policy.ts` is explicit. Review new
public modules deliberately; never broaden the inventory to accept unexpected
files. Validation rejects source maps, debug references, extra files, links,
common credential patterns and oversized artifacts. Integrations use synthetic
settings in tests and never require real provider keys or webhook URLs.

Commit the package files, changelog and generated workflow choice together, then
merge through the protected branch process. Review the npm account's public
contact email before staging or publishing; it appears in package metadata
independently of GitHub's no-reply commit setting.

## Repository and publisher configuration

- Keep the repository public and require the complete CI matrix on `main`.
- Pin Actions to full commit SHAs. Never expose release credentials to untrusted
  PR code or use `pull_request_target` to execute it.
- Use two tag rulesets for `v*`: creation restricted to the release maintainer,
  and updates/deletions prohibited without bypass actors.
- Restrict the `npm` deployment environment to release tags. Add environment
  reviewers if a separate approval is desired.
- Configure npm trusted publishing and account 2FA. After validating OIDC, disable
  token publication and revoke unused publishing tokens.

The trusted publisher must match:

| Field       | Value                         |
| ----------- | ----------------------------- |
| User        | `yuriidrapak`                 |
| Repository  | `playwright-mixtape-reporter` |
| Workflow    | `publish.yml`                 |
| Environment | `npm`                         |

No `NPM_TOKEN` is needed. The optional `RELEASE_GITHUB_TOKEN` is a fine-grained
GitHub token owned by the release maintainer, scoped to this repository with
Contents read/write access and an expiration. It permits the request job to
create the protected tag; it is never passed to build/test or npm.

Alternatively, create the matching tag at the reviewed `main` commit before
requesting publication. An existing exact tag needs no extra tag credential;
conflicting tags are rejected and never moved. Keep tag immutability in place
when troubleshooting authorization failures.

[npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) ·
[GitHub manual workflows](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)

## Publish and verify

1. Select `main` and the prepared version in the manual Actions form. Requests
   and reruns are restricted to the release maintainer, `yuriidrapak`.
2. The request checks all public npm versions, requires a newer stable version,
   creates or verifies `vX.Y.Z`, and dispatches the publication run on that tag.
   A successful request means publication was queued; follow the tag run.
3. The tag run invokes the full reusable CI workflow for that exact commit.
   Every supported Node/platform job, Bun and Chromium must pass before the build
   produces, inspects and smoke-tests the release tarball.
4. The final job receives only the tested tarball. It verifies name/version and
   SHA-256, rechecks npm version ordering and archive integrity, then publishes
   the explicit `./release/<filename>` path using `--ignore-scripts` and
   OIDC/provenance if the version is absent. It has no checkout, dependency
   install, build, package execution or shared dependency cache.
5. After publication, the final job verifies the npm archive integrity against
   the tested artifact and confirms the tag's commit. It creates a GitHub Release
   with generated notes, the npm version link and tarball checksum. The release is
   marked as latest when npm's `latest` dist-tag points to that version. The job's
   `contents: write` token is used only in the release step.
6. Verify the registry version, provenance and downloaded archive digest. Check
   that the matching GitHub Release links to the published npm version. Keep the
   tested artifact unchanged.

For failures after tag creation, investigate the failed gate and rerun the same
tag run. Identical published artifacts can be retried; different bytes for an
existing version are rejected. Never delete/recreate a release tag or bypass a
failed check. If npm publication succeeded but GitHub Release creation failed,
rerun the same tag run. The workflow verifies the existing npm artifact before
retrying release creation. Existing published GitHub Releases are left unchanged;
resolve conflicting drafts or prereleases before retrying. Provenance records
build origin, not code safety.

## VS Code companion

`npm run pack:vscode` builds and verifies
`./vscode/playwright-mixtape-ai-0.1.0.vsix` separately. The npm archive excludes
the companion build and VSIX. Test installation with disposable
`--user-data-dir` and `--extensions-dir` directories; installation does not verify
real model consent or entitlement.

Marketplace publication needs a separately reviewed publisher workflow and
release authorization. The npm workflow does not upload the companion.
