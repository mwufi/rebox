# Releasing

`install.sh` and `./rebox upgrade` take the newest GitHub release. Until there is one, `install.sh` installs `main` and `./rebox upgrade` follows it.

Open [the release workflow](https://github.com/mwufi/rebox/actions/workflows/release.yml), press **Run workflow** and type the version, such as `v1.2.0`. Pushing a tag from a terminal does the same:

```bash
git switch main && git pull
git tag v1.2.0 && git push origin v1.2.0
```

`.github/workflows/release.yml` then runs every check, scans for known vulnerabilities, builds the images for Intel and ARM, pushes them to `ghcr.io/mwufi/rebox-api` and `ghcr.io/mwufi/rebox-worker`, and creates the release with the merged pull requests as notes. Last, GitHub signs both images and the lists of what is in them (`rebox-api.spdx.json`, `rebox-worker.spdx.json`), which go with the release. If a check or a build fails, no release appears. Fix it and run the workflow again; after a pushed tag, take the next number.

- Raise the last number for fixes, the middle one for features, and the first one when an owner has to do something by hand. Say what that is at the top of the release notes.
- `v1.3.0-rc.1` makes a pre-release. Nobody gets it unless they ask: `./rebox upgrade v1.3.0-rc.1`.
- **Once, after the first release:** GitHub creates both image packages as private. Open each under the account's Packages, then Package settings, and make it public. Until then installs still work, but every server builds the images itself, which takes a few minutes.
- When only the job `attest` fails, the release is there but not signed: press **Re-run failed jobs**.
- When the scan stops a release, update the package it names. If the fix is not out for everything that uses it, pin it under `overrides` in `pnpm-workspace.yaml` with a line on why.
- **Once, in the repository's settings:** under **Advanced Security**, turn on *Private vulnerability reporting* (`SECURITY.md` sends people there), *Dependabot alerts* and *Dependabot security updates*. Under **Rules**, let `main` change only through a pull request with green checks.
- A migration that has been released never changes. Fix it with a new one.
