# [2.0.0](https://github.com/jayjaybeeuk/ramlizer/compare/v1.4.3...v2.0.0) (2026-12-29)

### Features

* pull specs from live sources and restrict the admin API ([4a14a66](https://github.com/jayjaybeeuk/ramlizer/commit/4a14a668198318edba43f2ff3b8ddd1076fb2f38))

### BREAKING CHANGES

* the admin page and API now return 403 to requests from
  other origins, or addressed to a host name other than localhost or an IP
  address (for example a Docker service name). Allow them with
  --allow-origin.

## [1.4.3](https://github.com/jayjaybeeuk/ramlizer/compare/v1.4.2...v1.4.3) (2026-12-27)

### Bug Fixes

* correct type resolution, route precedence, reload and request handling ([10f0272](https://github.com/jayjaybeeuk/ramlizer/commit/10f02720dcec907b08c4d9a951e502fcee2707f1))

## [1.4.2](https://github.com/jayjaybeeuk/ramlizer/compare/v1.4.1...v1.4.2) (2026-12-04)


### Bug Fixes

* handle RAML URI parameters, per-spec type scoping, and request edge cases ([24efbce](https://github.com/jayjaybeeuk/ramlizer/commit/24efbce072fa6de49b828773dabadf95107a2050))

## [1.4.1](https://github.com/jayjaybeeuk/ramlizer/compare/v1.4.0...v1.4.1) (2026-11-14)


### Bug Fixes

* resolve high and critical security audit vulnerabilities ([0ab0399](https://github.com/jayjaybeeuk/ramlizer/commit/0ab039962d4f509b2ec47d5a77e6e33c0ee8a947))

# [1.4.0](https://github.com/jayjaybeeuk/ramlizer/compare/v1.3.0...v1.4.0) (2026-11-14)


### Bug Fixes

* address code review issues in admin API, routing, and UI ([13d56db](https://github.com/jayjaybeeuk/ramlizer/commit/13d56db10a90b1858e22bb696973ef5d11c9fd1a))
* address code review issues in admin API, routing, and UI ([0a7a550](https://github.com/jayjaybeeuk/ramlizer/commit/0a7a5501e64d5d08ed3c6dc74711936f782d58f0))


### Features

* add admin API and graphical interface for switching RAML examples on the fly ([3bef3e7](https://github.com/jayjaybeeuk/ramlizer/commit/3bef3e7710ffc9dc0b8ca64c5825661e55a85c6e))

# [1.3.0](https://github.com/jayjaybeeuk/ramlizer/compare/v1.2.0...v1.3.0) (2026-11-06)


### Features

* add example RAML files demonstrating RAML 1.0 data types and RAML 0.8 compatibility ([24ee476](https://github.com/jayjaybeeuk/ramlizer/commit/24ee476c1b5cefc53763268a5ff479108f254161))
* support newer RAML specification versions, data types, and multiple example formats ([7646e67](https://github.com/jayjaybeeuk/ramlizer/commit/7646e674270822b2d456726d736ca7429fb879bf))

# [1.2.0](https://github.com/jayjaybeeuk/ramlizer/compare/v1.1.2...v1.2.0) (2026-11-06)


### Features

* convert to typescript and build using rollup ([8d77a7f](https://github.com/jayjaybeeuk/ramlizer/commit/8d77a7fb01baca806c6e74d7fbe06713501fc3ad))

## [1.1.2](https://github.com/jayjaybeeuk/ramlizer/compare/v1.1.1...v1.1.2) (2026-11-01)


### Bug Fixes

* rename release.yml to publish.yml to match npm trusted publishing config ([580ed5f](https://github.com/jayjaybeeuk/ramlizer/commit/580ed5ff2d5991d6c9aa4eb81267991e5523396c))
* run ci test before release and allow git dependencies in npm ([c85492f](https://github.com/jayjaybeeuk/ramlizer/commit/c85492feae56e2c8013841a5a04683cf08d77333))
* use npm trusted publishing via oidc without static npm token ([135be83](https://github.com/jayjaybeeuk/ramlizer/commit/135be8347dbed055ed119774e3b4e1e26d697aee))

## [1.1.1](https://github.com/jayjaybeeuk/ramlizer/compare/v1.1.0...v1.1.1) (2026-11-01)


### Bug Fixes

* add id-token permission and token environment variables for npm publish ([c47eba9](https://github.com/jayjaybeeuk/ramlizer/commit/c47eba98981c7917b6e0a449508f97f4f756b8ce))

# [1.1.0](https://github.com/jayjaybeeuk/ramlizer/compare/v1.0.4...v1.1.0) (2026-11-01)


### Features

* automate version bumping and npm publishing with conventional commits ([ea0e635](https://github.com/jayjaybeeuk/ramlizer/commit/ea0e6352a4feb80bad370ca88eef4455b291697b))
