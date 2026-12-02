# Reflexes — spec v0.1 (draft)

**Skills are what an agent knows. Reflexes are when it acts on them — without having to remember.**

A *reflex* is a declarative rule: **when** something happens in an agent session
(a prompt, a file edit, a shell command, a tool result, the session starting or
ending), **then** the harness does something deterministic (surface a skill,
inject context, block an action until a skill was used).

Reflexes are harness-neutral. Each agent harness (Claude Code, Codex, Goose,
OpenHands, …) gets an *adapter* that maps reflex events onto its own hook system.
Where a harness has no hooks, the router can still run as an MCP tool or as a
model-API proxy.

## Why

Installed skills are only suggestions: a one-line description in a long list. The
model decides by feel whether to load one, descriptions compete for attention, and
long sessions push them out of context. Reflexes move that decision out of the
model's memory and into the harness.

## Where reflexes live

No new distribution channel. Reflexes ship inside what already ships:

1. **Skill frontmatter** — a `reflex:` block in `SKILL.md` (per-skill rules).
2. **`reflexes/*.yaml`** — in a plugin, a project, or `~/.reflex/` (cross-skill rules,
   e.g. "before `git commit`, the verify skill must have run").
3. **Compiled** — when an author wrote nothing, the compiler infers a reflex from the
   skill's name and description. Inferred reflexes are always level `route`.

Precedence: project > plugin/skill author > user overrides > inferred.

## Format

```yaml
# In SKILL.md frontmatter, alongside name/description
name: remotion
description: Create videos programmatically with React.
reflex:
  level: nudge            # off | route | nudge | require | always
  when:
    prompt: [video, render, animation, mp4]     # keywords / phrases
    files: ["**/remotion/**", "**/*.composition.tsx"]   # globs on edited files
    commands: ["^npx remotion"]                  # regex on shell commands
    events: [command_failed]                     # session events
  require_before: ["^git commit"]  # level=require: block matching commands until used
  inject: summary         # summary | full
  cooldown: 8             # turns before the same reflex may fire again
```

Standalone rule file (`reflexes/verify-before-ship.yaml`):

```yaml
id: verify-before-ship
skill: superpowers:verification-before-completion
level: require
require_before: ["^git (commit|push)", "vercel deploy"]
message: Run verification before shipping.
```

## Levels

| Level     | Behaviour |
|-----------|-----------|
| `off`     | never surfaced by reflexes |
| `route`   | eligible for the router: surfaced only when it ranks top-k for the prompt |
| `nudge`   | surfaced whenever any `when` trigger matches (subject to cooldown) |
| `require` | like `nudge`, plus `require_before` commands are **blocked** until the skill was used this session |
| `always`  | injected at session start and after compaction |

## Events (harness-neutral)

| Event            | Claude Code hook                  |
|------------------|-----------------------------------|
| `session_start`  | `SessionStart` (also after compaction, `source: compact`) |
| `prompt`         | `UserPromptSubmit`                |
| `before_command` | `PreToolUse` matcher `Bash`       |
| `after_edit`     | `PostToolUse` matcher `Edit|Write|MultiEdit` |
| `command_failed` | `PostToolUse` matcher `Bash`, non-zero exit |
| `skill_used`     | `PreToolUse` matcher `Skill`      |
| `stop`           | `Stop`                            |

## Actions

- **surface** — tell the agent which skill applies and how to load it (default; cheap).
- **inject** — put the skill body into context (`inject: full`, for short skills).
- **gate** — refuse a command until the required skill was used.
- **log** — every surface/use/gate is logged, so "forgotten" skills (surfaced, never
  used) can be measured and reflex levels tuned.

## Non-goals (v0.1)

- No model calls inside hooks. Routing is lexical (BM25) so hooks stay fast and free.
- No execution of skill code. Reflexes only decide *when* a skill is surfaced.
