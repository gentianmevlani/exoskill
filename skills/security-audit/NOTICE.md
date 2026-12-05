# NOTICE: security-audit

`SKILL.md` in this folder is adapted from the sources below: condensed and merged; wording changed throughout. Findings and remediation were mapped to ExoSkill code abilities and Jarix proven kernels.

| Source | Origin | License | What was adapted |
| --- | --- | --- | --- |
| trust-boundary-audit | the owner's own skill | owner's own work; ships under this repository's license | boundary inventory, authn/IDOR/SSRF/SQL/CSRF/upload checks and exploit-backed findings table |
| launch-security-checklist | the owner's own skill | owner's own work; ships under this repository's license | secret-leakage checks, rate limits, idempotency, webhook HMAC verification and install-command mapping |
