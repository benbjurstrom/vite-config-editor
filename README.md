# vite-config-editor

[![npm package][npm-img]][npm-url]
[![Build Status][build-img]][build-url]
[![Downloads][downloads-img]][downloads-url]
[![Issues][issues-img]][issues-url]
[![Code Coverage][codecov-img]][codecov-url]
[![Commitizen Friendly][commitizen-img]][commitizen-url]
[![Semantic Release][semantic-release-img]][semantic-release-url]

> Fluent, idempotent edits to vite.config.ts via ts-morph

## Install

```bash
npm install --save-dev vite-config-editor
```

## Usage

Create a script file (e.g., `update-vite-config.js`):

```js
import { ViteConfigEditor } from 'vite-config-editor';

ViteConfigEditor.open('vite.config.ts')
  .ensureDefineConfigWrap()
  .ensurePluginCall({
    from: '@vitejs/plugin-react',
    callee: 'react',
    importKind: 'default', // important: plugin-react is default export
    argsText: '()',
  })
  .setProperty('server.host', 'true')
  .setProperty('server.port', '5173')
  .save();
```

Run the script:

```bash
node update-vite-config.js
```

## Features

- **Idempotent**: imports aren't duplicated; plugin calls added only if missing; properties are merged/overwritten predictably
- **Fluent API**: chain operations for readable configuration updates
- **TypeScript AST**: powered by ts-morph for reliable code transformations
- **Common shapes**: supports `export default defineConfig({...})` and `export default {...}`

[build-img]: https://github.com/benbjurstrom/vite-config-editor/actions/workflows/release.yml/badge.svg
[build-url]: https://github.com/benbjurstrom/vite-config-editor/actions/workflows/release.yml
[downloads-img]: https://img.shields.io/npm/dt/vite-config-editor
[downloads-url]: https://www.npmtrends.com/vite-config-editor
[npm-img]: https://img.shields.io/npm/v/vite-config-editor
[npm-url]: https://www.npmjs.com/package/vite-config-editor
[issues-img]: https://img.shields.io/github/issues/benbjurstrom/vite-config-editor
[issues-url]: https://github.com/benbjurstrom/vite-config-editor/issues
[codecov-img]: https://codecov.io/gh/benbjurstrom/vite-config-editor/branch/main/graph/badge.svg
[codecov-url]: https://codecov.io/gh/benbjurstrom/vite-config-editor
[semantic-release-img]: https://img.shields.io/badge/%20%20%F0%9F%93%A6%F0%9F%9A%80-semantic--release-e10079.svg
[semantic-release-url]: https://github.com/semantic-release/semantic-release
[commitizen-img]: https://img.shields.io/badge/commitizen-friendly-brightgreen.svg
[commitizen-url]: http://commitizen.github.io/cz-cli/
