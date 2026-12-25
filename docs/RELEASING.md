# Releasing

`install.sh` and `./rebox upgrade` take the newest GitHub release. Until there is one, `install.sh` installs `main` and `./rebox upgrade` follows it.

```bash
git switch main && git pull
git tag v1.2.0 && git push origin v1.2.0
```

`.github/workflows/release.yml` then runs every check, builds the images for Intel and ARM, pushes them to `ghcr.io/mwufi/rebox-api` and `ghcr.io/mwufi/rebox-worker`, and creates the release with the merged pull requests as notes. If a check or a build fails, no release appears; fix it and tag the next number.

- Raise the last number for fixes, the middle one for features, and the first one when an owner has to do something by hand. Say what that is at the top of the release notes.
- `v1.3.0-rc.1` makes a pre-release. Nobody gets it unless they ask: `./rebox upgrade v1.3.0-rc.1`.
- **Once, after the first release:** GitHub creates both image packages as private. Open each under the account's Packages, then Package settings, and make it public. Until then installs still work, but every server builds the images itself, which takes a few minutes.
- A migration that has been released never changes. Fix it with a new one.
