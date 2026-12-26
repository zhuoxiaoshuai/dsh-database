# Security

Please report vulnerabilities privately. Do not open a public issue with credentials, connection strings, query results, or production hostnames.

## What this plugin can reach

Once installed, it talks to the databases and brokers you add: MySQL, Oracle, Redis, Kafka, and Nacos. Treat every saved connection as equivalent to giving the host process that account.

- Passwords are not stored unless you check **记住密码**. On Windows they are encrypted with the current user DPAPI. On other platforms there is no secure store: **记住密码** is disabled and passwords stay in memory for the session only. Saved credentials are decrypted once per Host process and cached in memory; the ciphertext on disk is unchanged and reusing a saved login does not re-encrypt it.
- Passwords and custom CA material are omitted from connection snapshots. Saved connections do not store those secrets in plaintext.
- Driver and broker errors are returned as the server sent them, to the UI, HTTP, execution message, and model. They are not rewritten, truncated, or redacted. A server error can therefore contain whatever text the server included.
- Connection files live under `$DSH_HOME/database/`. Do not commit that directory.

## AI tool credential boundary

Passwords exist only in Host memory, or as Windows DPAPI ciphertext when **remember password** is checked. Custom CA material follows the same rule. They are never model-facing AI tool parameters and never appear in tool receipts: no registered tool declares `password`, `caPem`, `rememberPassword` or `useSavedPassword`, tools identify connections by id/generation instead of credentials, and connection-string parse failures return fixed text rather than the original string or its `user:pass@host` userinfo. Driver and broker messages still pass through as the server sent them; they are not the place where the plugin's own credentials are injected.

This boundary is asserted by regression tests: `test/ai-tool-credential-boundary.test.mjs` scans the parameters of every registered `database_*`, `redis_*`, `kafka_*` and `nacos_*` tool, and `test/connect-error.test.mjs` covers userinfo-bearing connection-string parse failures.

Files delivered to the model share the same source as the model-visible result. When a result is written to `.dsh/database-results/` in the session workspace, `omit` columns are not written at all, `mask` cells are written as the fixed marker `[REDACTED]`, and no unredacted original value is persisted. Paths are confined to the session workspace and `..` traversal is rejected. On **SIT** connections redaction is skipped by design, so the model-visible rows and the delivered file are both unredacted; every other environment, including unset, applies the rules above. The connection-level read-only lock restricts writes only and does not change redaction: a SIT connection with the read-only lock enabled still returns unredacted AI results, including delivered files.

## Audit log

AI write approvals and their outcomes are appended to `<DSH home>/database/audit/audit.jsonl`. The directory is shared across profiles and is not per-connection. Each line is one JSON object covering pending, approved, denied, unknown and failed events for AI writes.

Records contain only structured summary fields: action, connection id/name, environment, target, statement kind, affected tables, the SHA-256 of the statement and the execution id. Raw SQL text, bound parameters, passwords, CA material and connection strings are never written; redaction stays on the caller side.

The current file rotates at 5 MB and keeps three historical files (`audit.1.jsonl` through `audit.3.jsonl`). Audit failures never change approval or execution semantics: a failed append is reported once and otherwise ignored. This audit covers the AI channel only; human-initiated writes are out of scope for this release.

## Environment policy

| Environment | Human | AI |
| --- | --- | --- |
| SIT | Read and write according to account privileges. Grid DML/DDL and Kafka writes require human preview/confirmation. | SQL may run INSERT/UPDATE/DELETE without a second confirmation. AI SQL results return cell values **unredacted**. Redis `redis_execute` and Kafka write tools are allowed. |
| UAT / PVT / unset | Grid DML/DDL and Kafka writes blocked. Both ordinary human SQL and human-controlled coedit SQL auto-commit according to account privileges. Human Redis commands remain available subject to ACL and command validation. The trusted initiator chooses the manual lane; HTTP cannot claim an AI identity, lane or authorization proof. | SQL is read-only. Redis and Kafka tools are limited to their structured read operations. |

The connection-level read-only lock (`readOnly`) blocks every write path but does not alter redaction: on a SIT connection it leaves AI results unredacted. New connections default to `unset`; imported `prod` and unknown labels also map to `unset` (`dev`/`test` → SIT, `staging` → UAT). AI writes therefore require an explicit SIT selection. `confirmSitWrites` (off by default) adds one human approval per SIT AI write. Connections registered through AI tools (`database_import_connections` / `db_import`) are always `unset` and reject a caller-supplied `environment`: the write gate can only be set by a human in the form.

Human DDL requires confirmation in the UI. AI DDL passes the same gates as DML — environment tag, read-only lock, table locks and the optional `confirmSitWrites` approval — and has no separate approval step. Kafka PEEK does not commit business consumer offsets. Kafka writes are SIT-only after trusted Host checks: single or limited batch publishing, compacted-topic tombstones, explicit `dsh-test-` topic creation, and offset changes for groups without running members. The human UI confirms the target; AI tools may execute directly under document control and connection-generation checks. Broker ACL remains authoritative, and automatic topic creation is disabled. An interrupted write may have succeeded and is recorded as unknown rather than replayed. See the [Kafka guide](docs/datasource/kafka.en.md) for limits and constraints.

SQL parsing fails closed. EXPLAIN supports SELECT only. Batches are authorized before dispatch and return per-step receipts; committed and unknown writes are never automatically replayed. Coedit text, target, revision and controller are one ExecutionDocument. Missing or stale revisions require refresh. Lost write receipts are unknown, including after restart; historical results cannot replace a different generation or document target.

The database account and the environment tag are the write gates. This plugin is not a substitute for database access control.

## Unknown writes and persistence recovery

Per-step receipts show committed, failed, unknown and unexecuted items independently. Unknown SQL history can be viewed or copied but cannot be applied as a write retry. Verification opens the original target without executing the write; a changed generation requires explicitly choosing the current connection. Grid edits remain frozen until a new read succeeds after old drafts are discarded.

The optional storage status distinguishes execution-history persistence from workspace save failures. Retrying history persistence writes only the latest in-memory ledger, accepts no record content or path, and never accesses a database. Missing status fields do not confirm reliable persistence.

AI connection import registers settings only and never logs in. Kafka supports brokers, TLS and the existing SASL mechanisms; nonempty passwords, private keys and CA bodies are rejected. Credentials remain in the existing human connection/login flow.

## Nacos 2.4.3

Human configuration writes are available in all environments after preview and confirmation, subject to remote account permissions. AI configuration writes are SIT-only and use trusted session identity. Browser requests cannot select AI identity. The preview validates scope and baseline; Nacos enforces remote WRITE permission at execution. Signed previews bind actor/session/generation/target/version/change and expire after five minutes.

AI reads redact format-aware sensitive fields and credential patterns. AI updates apply unique exact edits outside protected ranges to the original text, preserving secrets; invalid, ambiguous or encrypted content is not editable by AI. Unknown formats return metadata. Detection is conservative but cannot discover arbitrary application-specific secrets. SQL cell redaction rules are not reused as configuration grammar rules.

Tokens live in Worker memory. Fixed API paths use saved HTTP/HTTPS endpoints and system trust; redirects are rejected. Endpoint registration follows existing connection authorization, not a new network allowlist. Operators must restrict host network access and who can register endpoints. Response bodies have a 2 MiB limit; request JSON has a 512 KiB limit. Nacos raw errors, configuration bodies and authentication details are not written to operation history or logs.

Updates use casMd5. Create/delete have an acknowledged remote concurrency window. Missing write receipts stay unknown and are never replayed. Existing execution records reject reused previews while retained; there is no separate persistent proposal store. See the [Nacos guide](docs/datasource/nacos.en.md).
