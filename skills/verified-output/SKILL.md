---
name: verified-output
description: Verify a skill or plugin's structured output against required fields and independently known values. Use when a task asks for an Exo verification step or supplies output checks.
---

# Verify structured output

1. Take the required fields and expected values from the user, task contract, or trusted source. Define them before examining the candidate output. Use `equals` when the expected value is known and omit it for presence checks.
2. Run the requested skill or plugin. Pass its JSON output as `result` and the independent checks as `checks` to `abilities_verify_result`. With shell access, run `exoskill invoke abilities_verify_result < input.json` with the same input. A mismatch still prints JSON and exits 1.
3. If the result fails, use the reported paths to correct the output and recheck with the same criteria. If correction fails or verification cannot run, report the failed or unverified checks.

```json
{
  "result": {"files": [{"name": "summary.pdf", "pages": 2}]},
  "checks": [
    {"path": "/files/0/name", "equals": "summary.pdf"},
    {"path": "/files/0/pages", "equals": 2}
  ]
}
```

Report what passed at those paths. For prose constraints use `abilities_compact_check`. For rendered UI measurements use `abilities_frontend_audit` and inspect its findings.
