# Changelog

All notable changes to this project will be documented in this file. See [standard-version](https://github.com/conventional-changelog/standard-version) for commit guidelines.

## Unreleased

* Add opt-in WebSocket upgrades with ordered routing, async options and request-scoped hooks ([#1](https://github.com/vagusX/koa-proxies/issues/1)).
* Match global and sticky regular expressions independently for every request without changing the caller's `lastIndex`.

## [0.13.0](https://github.com/vagusX/koa-proxies/compare/v0.12.6...v0.13.0) (2026-12-26)

### Features

* Accept URL strings and async options callbacks, including async bypasses.
* Expose `http-proxy` server options, the underlying server and typed rewrite context ([#68](https://github.com/vagusX/koa-proxies/issues/68)).

### Fixes and behavior changes

* Isolate events per request so callbacks see the current Koa context ([#73](https://github.com/vagusX/koa-proxies/issues/73)).
* Stop incomplete upstream responses and notify the error handler once.
* Reject missing or invalid destinations before forwarding a request.
* Report upstream timeouts as 504 and network resets and DNS failures as 502. Refused connections still return 503.

### [0.12.6](https://github.com/vagusX/koa-proxies/compare/v0.12.5...v0.12.6) (2026-10-08)


### Features

* verify Koa 3 compatibility and fix TypeScript sample ([b6c54e0](https://github.com/vagusX/koa-proxies/commit/b6c54e0ec78352e36ea786dfd96098a1b2025ead))


### Bug Fixes

* samples/ts/package.json to reduce vulnerabilities ([ce3b1d8](https://github.com/vagusX/koa-proxies/commit/ce3b1d890b4ec01fcf012e92aca674af72448867))

### [0.12.5](https://github.com/vagusX/koa-proxies/compare/v0.12.4...v0.12.5) (2026-10-08)


### Features

* **types:** support custom Koa context while preserving compatibility ([#83](https://github.com/vagusX/koa-proxies/issues/83)) ([009d127](https://github.com/vagusX/koa-proxies/commit/009d1276e27713f5302c75ac604b497261fd62b3)), closes [#77](https://github.com/vagusX/koa-proxies/issues/77)

### [0.12.4](https://github.com/vagusX/koa-proxies/compare/v0.12.3...v0.12.4) (2023-11-04)


### Features

* options function return false, fix default logger ([#74](https://github.com/vagusX/koa-proxies/issues/74)) ([9928ae1](https://github.com/vagusX/koa-proxies/commit/9928ae1435562d2da7aa82ad2b2cecce13c3f8fd))

### [0.12.3](https://github.com/vagusX/koa-proxies/compare/v0.12.2...v0.12.3) (2022-12-05)


### Features

* call events.error handler from error callback ([#70](https://github.com/vagusX/koa-proxies/issues/70)) ([b14e202](https://github.com/vagusX/koa-proxies/commit/b14e2022c2f01197e6fb04d4cc60c383b911f4fb))

### [0.12.2](https://github.com/vagusX/koa-proxies/compare/v0.12.1...v0.12.2) (2022-02-23)


### Bug Fixes

* support multiple event listeners ([#66](https://github.com/vagusX/koa-proxies/issues/66)) ([94e2f16](https://github.com/vagusX/koa-proxies/commit/94e2f162bdc52bb72c7ebc50712a54c914eb8ef5))

### [0.12.1](https://github.com/vagusX/koa-proxies/compare/v0.12.0...v0.12.1) (2021-04-08)


### Bug Fixes

* add samples to npm ignore ([3a623f2](https://github.com/vagusX/koa-proxies/commit/3a623f231a6c3844f7e785cc33c1fb37398ec276))

### [0.12.0](https://github.com/vagusX/koa-proxies/compare/v0.11.0...v0.12.0) (2021-04-08)


### Bug Fixes

* add types for options call ([#59](https://github.com/vagusX/koa-proxies/issues/59)) ([bb3c23e](https://github.com/vagusX/koa-proxies/commit/bb3c23e45bdc481cd030d8dc2ce1d5104e3648bf))

# 0.0.1 - 2016-12-19

Initial release
