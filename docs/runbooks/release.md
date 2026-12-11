# Release and publish images

Production pulls a published image tag; it never builds. Images are published by GitHub Actions
only, by `.github/workflows/images.yml`:

1. **smoke** — build the images, boot the product stack, run Playwright `e2e/demo` and
   `e2e/enrollment` against it;
2. **restore-drill** — back the stack up, lose it, restore it (`scripts/restore-drill.sh`);
3. **publish** — one multi-arch build (`linux/amd64`, `linux/arm64`) pushed by digest with an SBOM
   and provenance, Trivy on every platform of that digest, then the tags and a keyless cosign
   signature.

A tag therefore always names a digest that was scanned. There is no `latest` tag.

No push, merge or tag starts a release or a publish. A person starts **Release** or **Images** from
the Actions tab, on `main`, and each publishes only when its box is set by hand (`dry_run` unticked,
`publish` ticked): left as they are, Release is a dry run and Images runs the suites and pushes
nothing. The repository is public, so an image it pushes is public at once.

## Cut a release

semantic-release derives the version from the Conventional Commits since the last tag: a `fix`
moves the patch, a `feat` the minor. It writes nothing to `main`: it tags the commit and publishes
the GitHub Release. The version in the root `package.json` is set by hand, in a pull request, and
the release refuses a version that `package.json` does not already name
(`scripts/release-version-guard.mjs`), so the tag, the images and the file always agree.

1. Actions → **Release** → Run workflow on `main` with `dry_run: true`. The log shows the next
   version and its notes; nothing is written. When `package.json` does not name that version yet,
   the dry run fails and says which one to set.
2. Open a pull request that sets `"version"` in the root `package.json` to that version and moves
   the `[Unreleased]` entries of `CHANGELOG.md` under that version, titled `chore(release): vX.Y.Z`
   (a `chore` moves no version), and merge it once its checks are green.
3. Run **Release** again with `dry_run: true`, then with `dry_run: false`: semantic-release tags
   `vX.Y.Z` on `main`, publishes the GitHub Release with its notes, then calls **Images**, which
   builds the tagged commit and tags the images `vX.Y.Z` and `sha-<commit>`. With nothing to
   release, nothing is published.

The full notes live in the GitHub Release; `CHANGELOG.md` keeps what an operator must know. A
commit that lands on `main` between the dry run and the release can move the version: the guard
then refuses, and the steps start again.

A breaking change (`feat!:` or a `BREAKING CHANGE:` footer) moves the major version: a first 1.0.0
is a product decision for a human, not something to let a commit message decide. When the dry run
announces a version nobody chose, cut the chosen one by hand, as below.

Before each release, check that `Expires` in `apps/web/public/.well-known/security.txt` lies more
than three months and less than a year ahead; move it in the release pull request otherwise.

## The first version, or a version cut by hand

semantic-release numbers a first release 1.0.0 whatever the commits say, so **Release** refuses to
run while `main` carries no `vX.Y.Z` tag. The first version, 0.1.0, which `package.json` already
names, is cut by hand:

1. On the commit of `main` to release, with CI and Security green:
   `git tag -a v0.1.0 -m v0.1.0 <commit>`, then `git push origin v0.1.0`. A tag starts no workflow.
2. Actions → **Images** → Run workflow on `main` with `publish` ticked and `version_tag: v0.1.0`.
   It builds the commit the tag names, refuses a tag that is not on `main`, and tags the images
   `v0.1.0` and `sha-<commit>`.
3. `gh release create v0.1.0 --verify-tag --generate-notes` publishes the GitHub Release on that
   tag.

semantic-release counts from that tag on. A later version is cut by hand the same way, after a pull
request has set `version` in `package.json` to it.

## Publish a commit without a release

Actions → **Images** → Run workflow on `main` with `publish` ticked: it tags `sha-<commit>` and the
mutable `edge` (never for production). With `publish` unticked, on any branch, it runs the smoke
suites and the restore drill and pushes nothing.

The operator deploys with `IMAGE_REGISTRY=ghcr.io/<owner>` and `IMAGE_TAG=vX.Y.Z` (or
`sha-<commit>`).

Out of scope here: the go-live reviews ([pre-production gates](../compliance/pre-production-gates.md)),
clinical content validation ([clinical-content-to-validate.md](../clinical-content-to-validate.md)),
and deploying or rolling back, which are the operator's, outside this repository.
