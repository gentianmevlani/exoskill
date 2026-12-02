// Claude Code adapter: hook stdin JSON → engine event → hook stdout JSON.
import { handle } from '../engine.js';

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const FAIL_RE = /(^|\n)\s*(error|fatal|traceback|panic)\b|\bfailed\b|\bFAIL\b|exit code [1-9]|command not found|npm ERR!/i;

export function toEvent(input) {
  const ev = input.hook_event_name;
  const ti = input.tool_input || {};
  switch (ev) {
    case 'SessionStart':
      return ['session_start', { source: input.source }];
    case 'UserPromptSubmit':
      return ['prompt', { prompt: input.prompt }];
    case 'PreToolUse':
      if (input.tool_name === 'Skill') return ['skill_used', { skill: ti.skill || ti.name || ti.command }];
      if (input.tool_name === 'Bash') return ['before_command', { command: ti.command }];
      return null;
    case 'PostToolUse': {
      if (EDIT_TOOLS.has(input.tool_name)) return ['after_edit', { file: ti.file_path || ti.notebook_path }];
      if (input.tool_name === 'Bash') {
        const r = input.tool_response || {};
        const out = typeof r === 'string' ? r : `${r.stderr || ''}\n${r.stdout || ''}`;
        const failed = r.exitCode > 0 || r.exit_code > 0 || FAIL_RE.test(out.slice(-4000));
        return [failed ? 'command_failed' : 'after_command', { command: ti.command }];
      }
      return null;
    }
    case 'PostToolUseFailure':
      if (input.tool_name === 'Bash') return ['command_failed', { command: ti.command }];
      return null;
    case 'Stop':
    case 'SubagentStop':
      return ['stop', { stopHookActive: !!input.stop_hook_active }];
    default:
      return null;
  }
}

export function toOutput(hookEvent, res) {
  if (res.deny && hookEvent === 'PreToolUse') {
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: res.deny } };
  }
  if (res.blockStop && (hookEvent === 'Stop' || hookEvent === 'SubagentStop')) {
    return { decision: 'block', reason: res.blockStop };
  }
  if (res.context && ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'PostToolUseFailure'].includes(hookEvent)) {
    return { hookSpecificOutput: { hookEventName: hookEvent, additionalContext: res.context } };
  }
  return null;
}

export function run(index, session, input) {
  const mapped = toEvent(input);
  if (!mapped) return null;
  const res = handle(index, session, mapped[0], mapped[1]);
  return toOutput(input.hook_event_name, res);
}

/** Hook config usable both in settings.json and in a plugin's hooks/hooks.json. */
export function hooksConfig(command) {
  const h = (matcher) => [{ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command, timeout: 5 }] }];
  return {
    hooks: {
      SessionStart: h(),
      UserPromptSubmit: h(),
      PreToolUse: h('Skill|Bash'),
      PostToolUse: h('Bash|Edit|Write|MultiEdit|NotebookEdit'),
      Stop: h(),
    },
  };
}
