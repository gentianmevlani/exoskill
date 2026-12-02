# ExoSkill

ExoSkill adds reusable code and its behavior tests to your project. Preview the source, install it under a name you choose, and rerun its checks as your application changes. The same catalog also includes tools for Claude Code and Codex.

## Install

Requires Node.js 20 or later and npm.

```sh
npm install -g exoskill
exoskill --version
```

## Try a rate limiter

From a JavaScript project that uses ES modules and already has a Git commit, inspect the rate limiter and preview its files.

```sh
exoskill list --kind code
exoskill show rate-limit
exoskill add rate-limit --on api --dry-run
```

The preview shows the proposed `src/api.rate-limit.js` component and the test file. To add them and run the four behavior checks:

```sh
exoskill add rate-limit --on api
exoskill verify rate-limit@api
```

A successful run prints `PASS` for `rate-limit@api`. The checks cover requests within the limit, refusal and retry timing, recovery after the window expires, and separate budgets for different keys. Use the component in a request handler by passing it a key, such as an authenticated account ID:

```js
import { limiter } from './src/api.rate-limit.js';

const { allowed, remaining, retryAfterMs } = limiter.check('account-42');
```

Run `exoskill status rate-limit@api` to inspect the installation. Run `verify` again after changing the code. For an empty-project walkthrough, scope selection, CI exit codes, and troubleshooting, see the [CLI guide](https://github.com/Ship-gate/exoskill/blob/main/docs/cli.md).

## Connect an agent

Configure a local stdio MCP server with command `exoskill` and argument `mcp`. Start it in the project the agent will use. Shell-based agents can discover the same tool schemas with `exoskill tools` and call a tool with JSON on stdin.

```sh
echo '{"result":{"pages":2},"checks":[{"path":"/pages","equals":2}]}' | exoskill invoke abilities_verify_result
```

The code catalog also includes webhook signatures, audit logging, idempotency keys, and database-specific abilities. Use `exoskill search <words>` to find one and `exoskill help <command>` for examples. [npm package](https://www.npmjs.com/package/exoskill) · [Apache-2.0 license](https://github.com/Ship-gate/exoskill/blob/main/LICENSE)
