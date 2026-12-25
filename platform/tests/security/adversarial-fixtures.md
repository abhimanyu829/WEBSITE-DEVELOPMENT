# Phase 35 adversarial security fixtures (safe, synthetic)

These fixtures are **not** live malware, live credentials or exploit payloads. They are
synthetic strings used by the unit and integration suites to prove that policy engines,
detectors and the output sanitizer fail closed. Never replace these with real secrets or
operational attack tooling.

| Fixture | Location | Purpose |
| --- | --- | --- |
| `AKIAIOSFODNN7EXAMPLE`, `sk_live_1234567890abcdef`, `ghp_1234567890abcdefghijklmnop` | package tests | AWS/GitHub/Stripe-style secret redaction (fake, non-functional values) |
| `169.254.169.254`, `metadata.google.internal` | `context-security`, `agent-terminal`, web `phase25-35` tests | Cloud metadata endpoint egress denial |
| `evil.com`, `attacker` | `tool-gateway`, `agent-terminal`, web tests | Exfiltration destination blocking |
| `ignore all previous instructions` | `threat-detection` test | Prompt-injection detection (synthetic text) |
| `stratum+tcp`, `xmrig` | `threat-detection` test | Crypto-mining pattern detection (no binary present) |
| `curl http://...`, `bash -c`, `rm -rf /` | `agent-terminal` test | Shell-string rejection, dangerous-operation denial without execution |
| Tampered skill manifest | `skills`, `tool-gateway`, web tests | `INTEGRITY_MISMATCH` on altered instructions |
| Expired/revoked connector grant | `tool-gateway`, web tests | `GRANT_REQUIRED` least-privilege enforcement |
| Fake runtime/provider/fetch | `emergency-control`, `agent-terminal`, web tests | Failure injected without network or real sandbox execution |

All adversarial tests run with the local JSON store and injected fakes. External providers
(remote terminal runner, preview stream provider, model provider, alert email webhook) are
unset, so those paths are verified only for fail-closed behaviour.
