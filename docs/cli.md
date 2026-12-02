# ExoSkill CLI guide

## Start the walkthrough

Install with `npm install -g exoskill` on Node.js 20 or later. With Git on your PATH, run `exoskill` in a terminal. From a source checkout, run `npm ci` and then `node src/abilities/cli.js`.

1. Choose `1` for **rate-limit** (default) or `2` for **webhook-signature**.
2. Choose where to try it. A Git project with a commit and `"type": "module"` in its root `package.json` can host the install. You can also choose a demo under the system temporary directory. Other projects use the demo automatically. ExoSkill sets up the demo's Git baseline without changing your Git identity.
3. Accept the suggested scope (`api` for the rate limiter, `billing` for the webhook verifier) or enter a name. Review the component paths, test files, and behaviors in the preview.
4. At the install prompt, type `v` to read the generated component source and return to confirmation. Type `y` to install and immediately verify the ability. Pressing Enter declines installation. If the chosen scope already has the ability installed, the walkthrough offers to verify it. An installed demo stays at the printed path after the walkthrough exits.

Use `q` to quit a prompt. Use `exoskill --help` or `exoskill help add` for command reference. With no arguments and piped input or output, ExoSkill prints help and exits.

## Create an example project by hand

The commands below create a JavaScript project and record a baseline commit so ExoSkill can compare behavior before and after installation. The Git identity flags apply only to the demo commit.

```sh
mkdir exoskill-demo && cd exoskill-demo
git init -q
npm init -y
npm pkg set type=module
git add package.json
git -c user.name="ExoSkill Demo" -c user.email="demo@example.com" commit -qm "Initial project"

exoskill show rate-limit
exoskill add rate-limit --on api --dry-run
exoskill add rate-limit --on api
exoskill verify rate-limit@api --verbose
```

The component lives at `src/api.rate-limit.js`. ExoSkill saves the contract, bindings, and tests under `.abilities/rate-limit@api/` and records the install and its baseline in `abilities.lock`. Review and commit these files with the component so teammates and CI can run the same checks.

## Find and preview abilities

| Command | What you get |
| --- | --- |
| `exoskill list --kind code` | Components and contracts you can add to a project. |
| `exoskill list --kind agent` | Tools you can install into Claude Code or Codex. |
| `exoskill search pagination` | Catalog matches by name, tag, or description. |
| `exoskill show rate-limit` | Requirements, parameter defaults, and a preview example. |
| `exoskill help add` | Supported flags and examples for installation. |

For code abilities, `--on` supplies the first required parameter and names the installation scope. Use repeated `--param key=value` options to set other parameters. For example, preview a separate login limiter with a five-request budget:

```sh
exoskill add rate-limit --on login --param limit=5 --dry-run
```

A preview shows the requested ability's component, test, and check files for the detected stack. `--no-files` skips component copying. `--tests agent` leaves component implementation and behavior tests to you or your agent. If an ability depends on another install, preview that dependency separately. `--with-requires` includes missing dependencies when applying the plan.

For an agent tool, the preview shows installation commands for the selected host. Try `exoskill add taste --harness codex --dry-run`. Applying the plan requires confirmation when installation commands are needed.

## Inspect and verify an installation

An install ID combines the ability and its scope, as in `rate-limit@api`. A short name such as `rate-limit` works when exactly one scope matches. If several match, use the full ID printed by `exoskill status`.

| Command | When to use it |
| --- | --- |
| `exoskill status rate-limit@api` | Inspect the current bindings, pinned files, and saved verification state without running behavior tests. |
| `exoskill bind rate-limit@api` | Locate the files and symbols named by the contract. |
| `exoskill verify rate-limit@api` | Run the current checks and behavior tests. |
| `exoskill verify rate-limit@api --verbose` | Inspect individual anchors, tests, baseline comparisons, and available test output. |
| `exoskill verify --strict --json` | Check all installs for CI. Return nonzero for a failure or unknown result. |
| `exoskill outdated` | Look for newer package versions. |
| `exoskill upgrade rate-limit@api` | Apply a newer package version, merge component edits, and report conflicts. |
| `exoskill remove rate-limit@api` | Remove the install record and verification files. The generated application component stays in your project. |

**PASS** means the recorded checks passed. **PASS WITH UNKNOWNS** means the completed checks passed and the report identifies obligations ExoSkill could not establish. For example, an unbound authorization policy or a skipped container test can leave part of the contract unverified. **FAIL** identifies a failed check, behavior, or baseline proof. Use `--strict` when unknowns must also fail the command.

Verification compares the current project with the Git commit recorded at install. `--prove` reruns the baseline tests even when a saved proof exists. In CI, fetch history that includes that commit and install your application's test dependencies first.

## Connect a tool host

For clients that accept an `mcpServers` configuration, add this local stdio server:

```json
{
  "mcpServers": {
    "exoskill": {
      "command": "exoskill",
      "args": ["mcp"]
    }
  }
}
```

Ensure the host can find the installed executable on its PATH. Set its working directory to the project or document folder the tools will use. The server communicates over stdin and stdout. For a direct terminal call, `exoskill tools` prints tool names and JSON input schemas. The following example verifies a field in a JSON result:

```sh
exoskill invoke abilities_verify_result <<'JSON'
{
  "result": {"files": [{"name": "summary.pdf", "pages": 2}]},
  "checks": [{"path": "/files/0/pages", "equals": 2}]
}
JSON
```

## Optional tools and hooks

| Feature | Requirements |
| --- | --- |
| `frontend-audit` | Installed Chrome and a running local page. Set `EXOSKILL_CHROME_PATH` to choose a Chromium executable. |
| `pdf-text` | Poppler's `pdftotext` on PATH for PDFs with embedded text. |
| `pdf-ocr` | Poppler, Tesseract, and language data for the selected language. |
| `pdf-form-inspect`, `pdf-form-fill` | Python 3 and compatible `pypdf` 7.x. Inspect first to get field names, page sizes, and valid choices. |
| Container verification | Docker and the required image. Git-sourced abilities default to container verification because their tests are executable code. |
| Coding-agent wiring | Configure Claude Code or Codex before running `exoskill wire <install>`. Wiring edits the project and then invokes verification. |

The separate `code-reliability` harness checks source files and can supply a Claude Code completion hook. In the target project, inspect `exoskill harness plan code-reliability`, then run `exoskill harness add code-reliability --host claude` to generate its configuration. Activate the emitted settings for the intended Claude Code session. Codex can use the CLI checks directly. Run `exoskill harness --help` for the supported operations.

## Troubleshooting

- **Command unavailable after installation.** Run `npm list -g exoskill --depth=0` and `npm prefix -g`. Ensure the npm global executable directory is on the PATH used by your terminal or agent host.
- **Missing parameter or unsupported stack.** Run `exoskill show <ability>` from the target project. Check the required parameter and stack, then rerun the preview.
- **A component path already exists.** Inspect the existing file. Choose a different path with the ability's `component` parameter if supported, or use `--no-files` when supplying the component yourself.
- **No baseline commit or missing Git history.** Add abilities after committing the project's starting state. In a shallow clone, fetch the recorded commit, then run `exoskill verify <install> --prove`. A new commit cannot reconstruct a missing pre-install baseline.
- **Drifted or broken install.** Run `exoskill status <install>` for affected files, then `exoskill verify <install> --verbose` for test details. Restore reviewed contract or test files from version control and rerun verification.
- **Damaged or unreadable registry.** Inspect `abilities.lock` and its permissions. Repair the reported issue or restore a known-good copy from version control before retrying.
