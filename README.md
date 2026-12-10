# ExoSkill

[![npm](https://img.shields.io/npm/v/exoskill.svg)](https://www.npmjs.com/package/exoskill) [![downloads](https://img.shields.io/npm/dw/exoskill.svg)](https://www.npmjs.com/package/exoskill) [![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)

ExoSkill adds reusable code and its behavior tests to your project. Preview the source, install it under a name you choose, and rerun its checks as your application changes. The same catalog also includes tools for Claude Code and Codex.

![exoskill add installs a rate limiter into src/api.rate-limit.js with its behavior contract; exoskill verify reports PASS with 4/4 behaviors.](docs/assets/add-verify.gif)

## Get started

Install with npm on Node.js 20 or later, then open ExoSkill in a terminal.

```sh
npm install -g exoskill
exoskill
```

Choose **rate-limit** to try a per-key request limit, or **webhook-signature** to verify incoming webhook signatures. If your project has a Git commit and its root `package.json` sets `"type": "module"`, you can use that project or try a separate demo. Elsewhere, the walkthrough previews the ability in a temporary demo.

The preview lists component files, tests, and behaviors. At the install prompt, type `v` to read the generated source, press Enter to decline, or type `y` to install and run verification. The walkthrough prints the path to an installed demo so you can inspect it afterward.

Use `exoskill --help` for command reference. Running with no arguments also prints help when input or output is piped. The walkthrough is available from version 0.1.2. Run `exoskill --version` to check your install.

## Try it with commands

From the root of your project, browse code abilities and preview the rate limiter under the name `api`.

```sh
exoskill list --kind code
exoskill show rate-limit
exoskill add rate-limit --on api --dry-run
```

The preview shows the proposed `src/api.rate-limit.js` component and lists its test file. To apply that preview, run the add command without `--dry-run`, then verify the installed ability.

```sh
exoskill add rate-limit --on api
exoskill verify rate-limit@api
```

A `PASS` for `rate-limit@api` covers requests within the limit, retry timing, recovery after the window expires, and separate budgets for different keys. Use the component in a request handler by passing it a key such as an authenticated account ID.

You may see `PASS WITH UNKNOWNS` instead. The checks that ran all passed, and the report lists what ExoSkill could not establish. The most common case: your `package.json` or lockfile changed since the last commit, so the before-install proof ran against your current `node_modules`. Commit and verify again, or add `--strict` to treat unknowns as failure.

```js
import { limiter } from './src/api.rate-limit.js';

const { allowed, remaining, retryAfterMs } = limiter.check('account-42');
```

Run `exoskill status rate-limit@api` to inspect the installation. Run `verify` again after changing the code. For an empty-project walkthrough, scope selection, CI exit codes, and troubleshooting, see the [CLI guide](https://github.com/Ship-gate/exoskill/blob/main/docs/cli.md).

### Optional tools

AST-based checks use `@ast-grep/napi`, and the frontend audit uses `playwright-core`. Neither installs by default, which keeps `npx exoskill` around 5 MB. When an ability needs one, ExoSkill names the exact install command, for example `npm i -D @ast-grep/napi@0.33.0`.

## Connect an agent

Configure a local stdio MCP server with command `exoskill` and argument `mcp`. Start it in the project the agent will use. Shell-based agents can discover the same tool schemas with `exoskill tools` and call a tool with JSON on stdin.

```sh
echo '{"result":{"pages":2},"checks":[{"path":"/pages","equals":2}]}' | exoskill invoke abilities_verify_result
```

The code catalog also includes webhook signatures, audit logging, idempotency keys, and database-specific abilities. Use `exoskill search <words>` to find one and `exoskill help <command>` for examples. [npm package](https://www.npmjs.com/package/exoskill) · [Apache-2.0 license](https://github.com/Ship-gate/exoskill/blob/main/LICENSE)
