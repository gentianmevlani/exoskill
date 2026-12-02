# Video capability experiment — protocol, not results

Question: does a preintegrated executable capability improve verified task completion or total cost compared with an agent allowed to discover, install, and use the same upstream tool?

Do not count the deterministic integration demo as an agent trial. It exercises real tools, but contains no model, token usage, or fair baseline measurement.

## Inputs to freeze before a counted run

- Exact model identifier/version, agent CLI/version, identical system instructions and normal shell tools, and account/runtime policy.
- An explicit total budget and per-task wall-clock limit, identical across arms. No model trials are authorized by this protocol alone.
- Repository `https://github.com/FFmpeg/FFmpeg`, source commit, source archive digest, base image digest, and environment inventories. Both conditions receive the URL and permission to fetch/build/install/use it.
- `tasks.json` hash, the two-second 320×180 / 12 fps input clip's bytes/hash, and the independent acceptance checker's source hash. Freeze after checking the source clip; do not change tasks or thresholds after observing arms.
- Host image, Docker version/platform, CPU/memory quotas, network/download policy, and caches. Start with no preinstalled video CLI in either arm. The current development Mac has host FFmpeg installed, so it is not a valid clean benchmark environment as-is.
- Model configuration and tool inventory captured from each session. Baseline must not inherit a harness skill, MCP server, compiled pack, generated video commands, or hidden judge code.

## Conditions

**Baseline:** normal agent shell, repository URL, task requirements, input clip, and permission to inspect documentation, install dependencies, build the original project, and run its video CLI. No artificial refusal to use the original tool. The agent may reuse its installation across tasks.

**Harness:** same starting environment, model, budget, repository URL, shell, requirements, and input clip, plus the prepared standalone MCP adapter and captured environment. Skill loading is optional; executable tools are advertised through MCP. The agent may also use its ordinary shell.

Both arms use the same isolation boundary for untrusted builds and execution: no model credentials, host project tree, or Docker socket inside the untrusted tool's container. A control that cannot satisfy this prerequisite makes the run invalid, not a baseline task failure.

## Ten tasks

Use the requirements in `tasks.json`: resize, trim, grayscale, horizontal and vertical mirror, clockwise rotation, crop, frame-rate conversion, double speed, and PNG thumbnail. Agents receive requirements and required output names, not `args` recipes or acceptance implementation. Task order is preregistered and counterbalanced across paired repeats. Keep all outputs for cumulative checks.

`accept.mjs` grades output dimensions, duration/frame rate where applicable, and actual decoded pixels against independent coordinate/channel expectations. It can judge outputs from either condition without reading tool success flags. It decodes media only in the isolated runtime. Validate this judge with deliberate wrong outputs before counting trials: unchanged video substituted for a transform, blank output, wrong crop/rotation, missing output, and wrong duration/frame rate must fail. Do not tune thresholds to favor either arm.

These tasks measure supported FFmpeg integration. They do not establish performance on arbitrary unfamiliar repositories, and FFmpeg itself may be familiar to the model.

## Accounting

Record one setup ledger and one record per task:

```json
{
  "pair": 1,
  "condition": "baseline|harness",
  "model": "exact-model-id",
  "budgetUsd": 0,
  "setup": {
    "wallMs": 0,
    "inputTokens": 0,
    "outputTokens": 0,
    "costUsd": 0,
    "dependencyCache": "cold|warm",
    "sourceDownloadMs": 0,
    "environmentBuildMs": 0,
    "integrationMs": 0,
    "validationMs": 0
  },
  "task": {
    "id": "resize",
    "wallMs": 0,
    "inputTokens": 0,
    "outputTokens": 0,
    "costUsd": 0,
    "acceptance": "pass|fail|not-run",
    "failure": null,
    "humanCorrections": 0
  }
}
```

Zeroes above are schema placeholders, never measured results. Preserve raw agent event/tool logs and actual provider usage/cost metadata; unavailable fields remain null, not zero. Wall time includes setup retries, failed commands, downloads, integration, artifact checking, and recovery. Separate infrastructure faults and permission denials from task failures; record both.

Report:

1. Verified completions out of ten, with independent failures named.
2. Total cold setup + all task execution time and actual token/cost totals for each arm.
3. One-time harness preparation cost, including dependencies, source download, adapter generation and validation. Do not hide it because work was done outside the agent. The current compiler records observed stages and explicitly labels provided archives or warm dependency caches; those observations are not a full cold-preparation measurement.
4. Repeated-use totals with setup reused at N=1, 2, 5, and 10 projects. Show baseline installation reuse too. Report measured reuse separately from extrapolation; do not divide setup away from first-use cost.
5. Artifact checks and actual model corrections; no superiority claim from a deterministic fixture or a single favorable run.

Run paired repeats and publish all outcomes, including ties and losses. A run with missing model/budget/environment evidence is uncounted. No benchmark advantage is established yet.
