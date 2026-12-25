# Security

## Reporting a problem

Please do not open a public issue. Use [Report a vulnerability](https://github.com/mwufi/rebox/security/advisories/new) on this repository, which only its maintainers can read. Say which version you run (`./rebox status`) and how to see the problem. Try it on your own server with made-up data, not on somebody else's.

## Which versions get fixes

The newest release. `./rebox upgrade` takes a server there, with a backup first and a way back.

## How Rebox is checked

- Every change runs the whole test suite, including one that walks every route as every role and looks for private content where it does not belong.
- Packages, images and the history of this repository are scanned for known vulnerabilities and secrets every week and before each release (`.github/workflows/scan.yml`). A release does not appear while a serious one with a fix is left in it.

Running Rebox yourself: [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md).
