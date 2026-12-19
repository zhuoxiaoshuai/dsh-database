# DSH Database

[![License](https://img.shields.io/badge/license-Apache--2.0-0B7285?style=flat-square)](LICENSE)
[![release](https://img.shields.io/github/v/release/zhuoxiaoshuai/dsh-database?style=flat-square&label=release)](https://github.com/zhuoxiaoshuai/dsh-database/releases)
[![MySQL](https://img.shields.io/badge/MySQL-4479A1?style=flat-square&logo=mysql&logoColor=white)](#mysql)
[![Oracle](https://img.shields.io/badge/Oracle-F80000?style=flat-square&logo=oracle&logoColor=white)](#oracle)
[![SQL Server](https://img.shields.io/badge/SQL%20Server-CC2927?style=flat-square&logo=microsoftsqlserver&logoColor=white)](#features)
[![Redis](https://img.shields.io/badge/Redis-DC382D?style=flat-square&logo=redis&logoColor=white)](#redis)
[![Kafka](https://img.shields.io/badge/Kafka-231F20?style=flat-square&logo=apachekafka&logoColor=white)](#kafka)
[![Nacos](https://img.shields.io/badge/Nacos-2E7D32?style=flat-square)](#features)
[![OceanBase Oracle](https://img.shields.io/badge/OceanBase%20Oracle-1B6FB5?style=flat-square)](#features)
[![OceanBase MySQL](https://img.shields.io/badge/OceanBase%20MySQL-1B6FB5?style=flat-square)](#features)
[![AI co-edit](https://img.shields.io/badge/AI%20co--edit-5B4CF0?style=flat-square)](#ai-collaboration-and-permissions)
[![Graded writes](https://img.shields.io/badge/graded%20writes-0B7285?style=flat-square)](#ai-collaboration-and-permissions)

Ten data sources in one plugin, in the right sidebar of a DeepSeek Harness conversation: MySQL, OceanBase MySQL, OceanBase Oracle (candidate), Oracle, PostgreSQL, SQL Server, SQLite, Redis, Kafka and Nacos. You and AI edit the same query document; write access depends on the environment you label.

The repository is written entirely with AI.

[中文](README.zh.md) · [Highlights](#why-dsh-database) · [Install](#install) · [First use](#first-use) · [Permissions](#ai-collaboration-and-permissions) · [Docs](docs/README.md)

![Workbench](docs/screenshots/workbench.png)

Names in the screenshots are test data.

*Screenshot note: all five screenshots in this README are as of 2026-09-30 (`docs/screenshots/`); the current UI still needs a real-host capture.*

## Contents

- [Why DSH Database](#why-dsh-database)
- [What's new](#whats-new)
- [Features](#features)
- [Install](#install)
- [Fastest 3 steps](#fastest-3-steps)
- [First use](#first-use)
- [Connection lifecycle and isolation](#connection-lifecycle-and-isolation)
- [AI collaboration and permissions](#ai-collaboration-and-permissions)
- [MySQL](#mysql) · [Oracle](#oracle) · [Redis](#redis) · [Kafka](#kafka) · [AI tools](#ai-tools)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
- [Contributing](#contributing)
- [Capability matrix](#capability-matrix) · [Acceptance records](#compatibility-and-acceptance-records)
- [License](#license)

## Why DSH Database

- **Ten sources, one workbench.** MySQL, OceanBase MySQL, OceanBase Oracle (candidate), Oracle, PostgreSQL, SQL Server, SQLite, Redis, Kafka and Nacos share the sidebar, tabs, editor, lists and history.
- **AI and you share one document.** Typing in AI Query, or clicking **接管** (take over), gives you the text; AI cannot overwrite it. **归还 AI** (return to AI) hands it back. Each query tab keeps its own text.
- **Writes follow the environment.** SIT lets AI read and write. UAT and PVT keep AI read-only. Human writes always run under the database account, so a read-only account or Redis ACL is the real brake.
- **Connections do not block each other.** A connecting, failing or recovering connection never blocks another. Recovery backs off from 0.5 to 60 seconds; unknown writes are never replayed.
- **Grid edits and DDL ask twice.** Preview, confirm, then match the original primary-key row. A conflict rolls back and keeps the draft. DDL stops on the first error.
- **Written and checked by AI.** The whole repository is AI-written; `npm run check` reruns type checks, unit tests, doc truth, style and build.

## What's new

`1.0.33`: current release. The following are recent changes since `0.1.0-alpha`.

- Table-level maintenance adds create, rename, truncate and drop entries; destructive actions require typing the target table name.
- CSV import maps headers to writable columns and commits in batches of at most 100 rows, one transaction per batch.
- Grid multi-row delete is capped at 100 selected rows per request.
- The plugin registers itself as a workset data source, so a conversation can pin a connection and schema.
- MySQL `SYSTEM VIEW` objects now appear under tables; real views stay under views.
- Redis and Kafka query lists match the SQL query list, and both consoles can save a command without running it.
- Kafka consumer groups open their own detail tab, like topics.
- Connections start collapsed; going live no longer expands the tree.
- Adapted to dsh `0.2.2-rc.5`; the package no longer declares a DSH version gate.

## Features

| Name in the picker | Common tasks |
| --- | --- |
| MySQL | Database/schema, table, column and structure browsing; query/object tabs, SQL batches, execution plans, grid maintenance and structure maintenance; batch import, ER diagram, indexes; column comments inline only |
| OceanBase MySQL | MySQL-mode direct connection: catalog, query, paging, read-only EXPLAIN, plain DML, controlled grid edits and batch import. **Structure maintenance is closed and there is no ER diagram.** Live acceptance is `NOT_RUN`; see the [guide](docs/datasource/oceanbase-mysql.md) |
| Oracle | Database/schema, table, column and structure browsing; SQL batches, execution plans, grid and structure maintenance, ER diagram. **No batch import** (Oracle 19c rejects multi-row `VALUES`, so the import entry is hidden) and **no index page**; column comments are supported |
| OceanBase Oracle (candidate) | OB 3.2.3-series Oracle mode over a bundled JDBC bridge: catalog, query, EXPLAIN, plain DML and controlled grid edits. **No structure maintenance, no batch import, no ER diagram, no index page.** Requires an existing Java runtime; column-comment support is cut in the driver layer and stays `NOT_RUN`. Live acceptance is `NOT_RUN`; see the [guide](docs/datasource/oceanbase-oracle.md) |
| SQLite | One database file under `main`: catalog, query, grid maintenance, structure maintenance, batch import, indexes. **No column comments, no ER diagram**; no username or password |
| SQL Server | Database/schema, table, column and structure browsing; SQL batches, execution plans, grid and structure maintenance, batch import, indexes; SQL authentication and NTLM (NTLM needs a domain). **No ER diagram.** Live acceptance is `NOT_RUN`; see the [guide](docs/datasource/sqlserver.md) |
| PostgreSQL | Database/schema, table, column and structure browsing; SQL batches, execution plans, grid and structure maintenance, batch import. **No index page and no ER diagram**; column comments are supported |
| Redis | DB/key browsing, types, TTL, values and a single-command console; no SQL page and no structure maintenance |
| Kafka | Topics/groups, partitions, watermarks, lag, message previews, bounded search and SIT publish/repair actions; no SQL page |
| Nacos 2.4.3 | Namespace, Group/Data ID search, configuration publishing/deletion, history/Diff, listeners, service/instance reads and instance enable/disable; no SQL/command document or knowledge library |

The first column is the name shown when you pick a data source while creating a connection. The picker groups them as structured (first seven), unstructured (Redis) and middleware (Kafka, Nacos).

CSV import inserts at most 100 rows per batch, one transaction per batch; the parameter cap per statement differs by source: 65535 for MySQL, OceanBase MySQL and PostgreSQL, 2000 for SQL Server, 32766 for SQLite.

SQL, Redis and Kafka share query, AI Query, history and knowledge entry points. Nacos reuses the connection shell, tabs, editors, lists and operation records through resource pages. It has no SQL/command document or knowledge library.

Nacos 2.4.3 supports configuration editing, history/diff, listeners and service instances. Instances can be taken offline or back online from the service detail page: the toggle changes `enabled`, never deletes, and ephemeral instances still follow client heartbeats. Human writes need a preview and confirmation in every environment; AI writes are SIT-only and preserve sensitive values. Publishing checks YAML/JSON/Properties/XML/HTML and shows blocking inline errors in the themed diff; Text is explicitly unvalidated. XML/HTML SIT AI edits preserve protected source. See the [Nacos guide](docs/datasource/nacos.en.md).

### Discovery, results and relationships

- **Discover from Nacos**: while creating a connection, pick an existing Nacos connection and scan `spring.datasource` JDBC URLs. Placeholders are resolved before listing candidates; the form is only prefilled, the password stays empty, and nothing is saved or connected automatically.
- **Export all rows**: paged results can be fetched page by page and exported as CSV/JSON, capped at 50,000 rows and cancellable; hitting the cap marks the file and UI as truncated.
- **Import CSV**: writable SIT/UAT tables accept a UTF-8 CSV through column mapping and a 10-row preview. Rows are inserted in 100-row batches, one transaction and one confirmation per batch; a failure stops the run and reports how many rows were already committed. Oracle 19c does not support multi-row `VALUES`, so import is hidden there.
- **Read-only ER diagram**: MySQL / Oracle object pages show foreign-key relationships. When no foreign keys exist, conservative naming-based edges are drawn as dashed lines; at most 120 tables per view.
- **Charts and offline reports**: a chart tab (line/bar/pie, pure SVG) sits beside results and can export a single-file offline HTML report with no scripts or external links, showing at most 5,000 rows.

## Install

```sh
dsh plugin --profile web add https://github.com/zhuoxiaoshuai/dsh-database/releases/download/v0.1.0-alpha.12.15/dsh-database.tgz  # NOT_RUN: no dsh CLI here (command -v dsh → exit 1); URL returns 200, install not exercised
```

Restart `dsh web` afterwards. Node.js 24 or newer is required. The git repository does not ship `lib/`, so do not install from `github:`. There is no `dsh` here, so the restart step is NOT_RUN.

Packing from source additionally needs **JDK 21 and Maven**: `npm pack` builds the OceanBase JDBC bridge first, and without `mvn` the build script `scripts/build-ob-jdbc.mjs:28-29` throws `spawnSync mvn ENOENT`. Installing the tgz above does not need JDK or Maven.

From a clone you can also pack it locally:

```sh
npm ci  # ran here: 284 packages, exit 0
npm pack  # NOT_RUN: needs JDK 21 + Maven; ran here, exit 1 (spawnSync mvn ENOENT)
dsh plugin --profile web add ./dsh-db-suite-<version>.tgz  # NOT_RUN: no dsh CLI here, and the previous step produced no tgz
```

Replace `<version>` with the filename `npm pack` prints; it matches `package.json`.

To uninstall:

```sh
dsh plugin --profile web remove dsh-db-suite  # NOT_RUN: no dsh CLI here
```

Do not copy `cordis.patch.yml` into the profile by hand.

On Desktop, `dsh` is not on PATH. Open **DSH Terminal** from the tray and run:

```sh
dsh plugin --profile desktop add https://github.com/zhuoxiaoshuai/dsh-database/releases/download/v0.1.0-alpha.12.15/dsh-database.tgz  # NOT_RUN: no dsh CLI here; URL returns 200, install not exercised
```

It is the same plugin on a different profile. `--profile web` does not install into the desktop app.

The download URL above points at the `v0.1.0-alpha.12.15` release, and the asset name starts with `dsh-database` (`dsh-database.tgz`, plus a versioned `dsh-database-0.1.0-alpha.12.15.tgz`). Version numbers change per release: on the `latest` path, match the `dsh-database` asset prefix. `latest/download/<asset>` only resolves while the repository has a non-prerelease release; the only tag here is a prerelease, so `latest` lands on the releases list and the download returns 404 (measured). The local pack filename is whatever `npm pack` prints (`dsh-db-suite-<version>.tgz`) and matches `package.json`. Verify the release package and the local source separately.

## Fastest 3 steps

1. **Open the tab.** Restart the profile you installed into and open the **Database** tab in the conversation's right sidebar.
2. **Add and test a connection.** Click **＋** beside **我的连接**, fill in the connection, click **测试连接**, then click **连接** (**保存并重连** when editing an existing connection).
3. **Run one statement or hand it to AI.** Pick a target and run one statement, or open **AI Query** and let the model work on the current document.

**测试连接** only validates the form; it does not save. After saving, the connection appears in the list immediately. See [First use](#first-use) for the full flow.

## First use

You need a database account that can log in. Each step ends with something you can see.

1. **Open the sidebar.** Restart the profile you installed into, then open the **Database** tab in the conversation's right sidebar.
2. **Add a connection.** Click **＋** beside **我的连接**, select a source, and fill in its address, credentials and database / Service Name / DB / brokers. Choose SIT, UAT or PVT.
   > Tip: **测试连接** only checks the form; it does not save the connection.
3. **Connect.** Click **连接**. The dialog closes, and the row shows progress, cancellation and editable failures.
4. **Run one statement.** Select a database/schema for SQL, then run `SELECT 1;` (MySQL), `SELECT 1 FROM DUAL;` (Oracle), `PING` (Redis) or `TOPICS` (Kafka).

   **Result:** a result grid appears; a failure stays on the row and keeps the tab open.
5. **Hand the document to AI.** Open **AI Query** and describe the connection, target and task, for example “Read the current SQL and explain what it does.” Check the target and permissions before you run it.

**Result:** the model works on the same document you see; **接管** and **归还 AI** decide who edits.

Formatting in SQL queries and AI Query: **格式化全文** (format document) becomes **格式化选中** (format selection) when text is selected. Only the selection is replaced, with one-step undo/redo.

Selecting `A001 A002`, a multiline ID list, or `(001 002)` and formatting produces `'A001', 'A002'` or `('001', '002')` for an IN condition. Spaces, newlines, tabs and commas can be mixed; existing outer parentheses, order, duplicates and leading zeros are preserved.

Conversion needs at least two bare values of Unicode letters/numbers or underscores, no dialect keywords, types or built-in function names, and at least one pair separated without a comma. Complete comma lists (`1, 2`), quotes, expressions and complex symbols get SQL whitespace formatting; formatting without a selection never builds a value list. A standalone `a b` counts as two values; UUIDs, dates and email addresses are not converted. Whitespace selections do nothing; selections cutting a token, string or comment ask you to reselect. In AI Query, SQL whitespace formatting keeps control; string-list conversion and undo/redo follow user edits. Formatting never executes SQL.

## Connection lifecycle and isolation

Connection setup, catalog loading, failures and recovery are managed independently per connection. While A connects, B can connect, query or disconnect. Background completion preserves your selected workspace. Each connection accepts one lifecycle operation at a time; repeated operation IDs do not dispatch twice. Edits validate a candidate Worker before replacement, preserving the original configuration and login on failure or cancellation. Closing the form, changing conversations or losing an HTTP receipt does not undo an accepted background operation. Explicit cancellation, disconnect, deletion or plugin disposal terminates it.

After a successful login, network recovery backs off at 0.5, 1, 2, 5, 15, 30 and 60 seconds, then continues every 60 seconds with ±20% jitter. Authentication, certificate and configuration errors stop recovery. A failed first login retains an offline profile for correction. Explicit disconnect persists offline intent. Pausing automatic recovery lasts for the current Host run and preserves healthy resources. An AI tool reconnects an explicitly offline or paused connection with saved credentials, without separate approval, and keeps it online; without reusable credentials it asks you to log in from the workbench first. AI status tools return immediately and only schedule recovery consistent with that intent. A lost Worker requires another login unless reusable credentials already exist. Passwords and custom CAs retain the existing encrypted saving options.

Limits are 20 active or pending logical connections, six simultaneous setup/test tasks, and at most four background recovery tasks. Queries allow three per connection (two AI), and 16 globally (14 AI). On-demand catalog work allows one task per connection, up to the 20-connection ceiling; background catalog work is additionally capped at four tasks globally. Foreground demand is prioritized and connections rotate. No periodic keepalive runs while idle: only actual requests and driver disconnect events trigger background recovery. Cancellation or timeout first finishes or isolates the affected resources, waiting at most 10 seconds for cleanup, and only recycles the Worker when isolation fails. Old generations invalidate queued catalog work and leave completed results as historical snapshots. Recovery never replays unknown writes. Imported/copied profiles default to offline; older files without desired state retain the existing reusable-login compatibility rules.

Schema-wide field prewarming is disabled. Navigation loads names; completion coalesces field requests for referenced objects. Indexes, constraints, DDL, storage and type context load on demand. Catalog subcalls share one absolute deadline: a 10-second optional-detail budget, a 20-second Worker deadline and a 25-second Host fallback. Partial unavailable details are reported explicitly. Tab, connection and conversation switches retain editors and completed results without rerunning SQL. Completed display payloads use a 32 MiB LRU budget; drafts and in-flight work remain owned by their workspaces. Evicted results are restored through execution records where available; missing records require manual execution. Historical generations cannot authorize writes.

SQL keeps at most five physical sessions: one catalog, three shared execution slots for SELECT/DML/EXPLAIN/SHOW and retained LOBs, and one maintenance session. Redis keeps one primary client, at most two additional DB clients and three isolated command clients, evicting only idle DB clients. Business and cleanup receipts settle separately; failed close operations keep their physical slots reserved. Shared recovery survives deletion of the conversation that initiated the login. See the [runtime architecture](docs/connection-runtime.md) and [repair acceptance record](docs/plans/connection-complete-repair-2026-10-28.md).

Controlled lifecycle regressions and real workbench component acceptance use simulated database Workers. Real database network interruption/recovery and installed Desktop acceptance are separate; unexecuted coverage remains `NOT_RUN`.

## AI collaboration and permissions

Typing in AI Query or clicking **接管** takes control of the document. AI cannot overwrite the text while you control it. Finish editing and click **归还 AI** to let the model continue. The ordinary query page and AI Query are separate entry points.

| Operation | SIT | UAT | PVT / unset |
| --- | --- | --- | --- |
| Human SQL, ordinary or taken-over coedit | Native SQL under database account privileges | Native SQL under database account privileges | Native SQL under database account privileges |
| AI SQL | Reads and DML | Read-only | Read-only |
| Grid edits / structured DDL | Human preview and confirmation | Human preview and confirmation | Disabled |
| Human Redis console | Subject to ACL and command validation | Subject to ACL and command validation | Subject to ACL and command validation |
| AI Redis | Structured reads and `redis_execute` | Structured reads; `redis_execute` disabled | Structured reads; `redis_execute` disabled |
| Kafka reads | Allowed | Allowed | Allowed |
| Kafka writes | Human confirmation or AI tools; broker permissions still apply | Disabled | Disabled |

**The environment label decides whether human edits run: on UAT, grid edits and structure maintenance execute for real, so a wrong label means writes are open.** AI writes run on SIT only; human SQL has no environment gate and still runs under the database account.

**UAT/PVT do not prevent human SQL or human Redis writes.** Use a read-only database account or Redis ACL to prohibit writes. AI SQL results on SIT return unredacted cells to the model; ordinary human queries do not automatically send their results to it.

Each connection can define ordered sensitive-column rules in the **敏感列** section of its form: match a column name, optionally scoped by table and schema, with action `allow` (return as-is), `mask` (replace the cell with a mask object), or `omit` (drop the column). Precedence is `schema + table + column` > `table + column` > `column`, and the first rule at the highest matching level wins. Saved rules take effect on the next AI read without restart or reconnect. Built-in credential columns such as `password`, `token`, and `secret`, and any cell matching a credential pattern, are always masked; an explicit `allow` cannot override that floor.

Each connection can also define table-level **data locks**: `readonly` lets AI read the table but not write it, `deny` blocks both; an optional schema scopes the rule, names compare case-insensitively, and `deny` wins when both match. Locks constrain AI only; human SQL, grid edits and structure maintenance still run under the database account. Batches are checked statement by statement, and any hit rejects the whole batch. Statements whose tables cannot be resolved are not covered by table locks and fall back to environment grading and the connection read-only lock.

**Table notes** add one line of business meaning per table (optionally scoped by schema). When AI calls `database_catalog`, a table detail receipt carries `note`, and a table list receipt carries `notes` for matched tables only. Notes are context only and never affect permissions, locks or redaction.

Imported `dev`/`test` labels map to SIT and `staging` to UAT; `prod`, any unknown label and an empty value all map to **unset** (not PVT, not UAT). On unset, neither human edits nor AI writes run, while human SQL still runs under the database account privileges. Passwords remain in memory during the current login by default. On Windows, optional **记住密码** encrypts them using current-user DPAPI. Passwords live only in Host memory or Windows DPAPI ciphertext and are never AI tool arguments; the same applies to CA private-key material. See [SECURITY.md](SECURITY.md).

AI write approvals and outcomes (pending, approved, denied, unknown, failed) are appended to `<DSH home>/database/audit/audit.jsonl`, a directory shared across profiles. Each line contains only structured summary fields: action, connection, environment, target, statement kind, affected tables, statement SHA-256 and execution ID; raw SQL text, bound parameters, passwords, CA material and connection strings are never written. The file rotates at 5 MB and keeps three historical files. This audit covers the AI channel only; human-initiated writes are out of scope for this release, and audit failures never change approval or execution results. AI-delivered CSV result files now include a UTF-8 BOM, so Chinese text opens correctly in Excel.

An interrupted write or a lost acknowledgement may be reported as **unknown**: the change may already exist. Check the actual target before deciding what to do next. Unknown writes are never automatically replayed. Reconnecting invalidates old requests and execution targets.

## MySQL

![MySQL results](docs/screenshots/mysql-results.png)

The driver is mysql2, default port 3306. The tree is database → table → column. Identifiers use backticks; paging uses `LIMIT` / `OFFSET`. `mysql`, `information_schema`, `performance_schema`, and `sys` stay in the tree.

```sql
SELECT 9007199254740993 AS id;
```

When the account can read them, the catalog shows columns, indexes, constraints, and `SHOW CREATE`. Otherwise it explains why, instead of failing silently.

Object browsing filters, sorts and pages on the server, with 500 rows by default and a cap of 500 rows or 1 MiB. Human SQL goes directly to the driver without injected read-only transactions, result caps or plugin execution timeouts. See the [manual SQL guide](docs/datasource/manual-sql.md). Cancelling a query does not drop the login.

Grid edits use parameterized statements: preview, confirm once, and match the original primary-key row. A conflict rolls back and keeps the draft.

DDL allows at most 20 steps. Approval lasts 5 minutes. Destructive steps ask you to type the table name. The run stops on the first error; there is no all-or-nothing DDL rollback.

`database_execute_sql` runs up to 8 statements, 500 rows each. It is read-only on UAT/PVT and permits DML on SIT. The batch is checked before dispatch, runs in order, and stops at the first error. Earlier commits are not rolled back when a later statement fails.

BIGINT is returned as a string. Binary cells show readable UTF-8 text or hexadecimal bytes (BIT uses binary digits); binary columns stay read-only in the grid.

## Oracle

![Oracle catalog](docs/screenshots/oracle-catalog.png)

The SQL page is the same as MySQL. Objects are organized by schema. Unquoted SQL identifiers are folded to uppercase; double-quoted identifiers preserve case. If a schema named after the username exists, that is the default. Identifiers are quoted; paging uses `OFFSET … ROWS FETCH FIRST … ROWS ONLY`; plans use `EXPLAIN PLAN FOR`. q-quote works; `#` comments do not.

The driver is oracledb Thin, default port 1521. The form supports Service Name and SID; live SID acceptance remains `NOT_RUN`. NUMBER and timestamps are fetched as STRING. Views and synonyms expose metadata only. A query that includes a LOB column fails.

## Redis

![Redis keys](docs/screenshots/redis-keys.png)

Redis 7.2 or newer is required. Editing hash-field TTLs uses `HEXPIRE`, which needs Redis 7.4. The tree is DB → keys. SCAN paging can return empty pages or duplicates; the UI says when the cursor is unfinished.

```text
PING
```

Standalone, one sentinel, or one cluster seed are supported. ACL, TLS, and a custom CA are optional. Sentinel takes a single address; the same user and password are used for sentinel and Redis. In cluster mode the host is a seed and DB must be 0.

The key browser and the command console use different connections. The console runs one CLI-quoted command and then closes. `SELECT` or `MULTI` in the console does not change the tree.

The human command console can execute commands on SIT, UAT and PVT. AI `redis_execute` is SIT-only; other environments use structured read tools. `DSH_REDIS_COMMAND_BLACKLIST` is empty unless you set it; Redis ACL still applies.

## Kafka

![Kafka topic](docs/screenshots/kafka-topic.png)

Search and page topics/groups, inspect partitions, lag and settings, locate offsets by time, and search bounded message ranges. PEEK uses a temporary group and does not commit business consumer offsets.

```text
TOPICS SEARCH "orders"
GROUP "billing" TOPIC "orders"
PEEK "orders" PARTITION 0 FROM LATEST LIMIT 20
```

Replace the topic and group with actual names. SIT permits single/limited batch publishing, replaying complete messages, compacted-topic tombstones, `dsh-test-` topic creation and offset changes for groups without running members. Existing messages cannot be modified in place.

Authentication supports none, TLS with CA, PLAIN and SCRAM-SHA-256/512. Kerberos, OAuth and client certificates are not supported. See the [Kafka guide](docs/datasource/kafka.en.md) for full commands, byte/result limits, confirmation and unknown outcomes.

## AI tools

`database_status` without a topic returns the live SQL connections and the next call's `connectionId` and `generation`. Redis, Kafka, and Nacos use their own `*_status` tools. A topic loads one usage section. A missing connection or a stale generation returns the current connection list. When that source has exactly one live connection, `connectionId` and `generation` can be omitted. `database_execute_sql` runs when `sql` is present, even if `action=read` is also set. `action=read` without `sql` reads the current statement of the last active SQL connection. An empty workbench returns `empty` instead of a blank `sql`. Use `database_catalog` for tables and columns, not `SHOW TABLES`.

`kafka_scan` takes `offsets`/`timestamp` and `kafka_produce` takes `headers` as objects, and `kafka_produce_batch` takes `messages` as an array; `kafka_produce` `value`/`key` accept text or `{base64}`. `kafka_peek` `from` is `BEGINNING`, `LATEST`, or `OFFSET`. Nacos uses `nacos_config` (search/get/history/listeners), `nacos_config_write` (SIT-only preview/publish/delete), and `nacos_services` (search/detail); see the [Nacos guide](docs/datasource/nacos.en.md).

AI single-statement SQL results that reach 500 rows or exceed 64 KiB are written in full to `.dsh/database-results/` under the session workspace (CSV). The receipt keeps only a summary, row count, and relative path; the model can read the file with its read tools. The directory retains the 20 most recent result files and removes the oldest when a new one is written. Results below the threshold remain inline. If writing fails (for example, the host exposes no filesystem or the sandbox rejects the write), the query still succeeds and falls back to the inline truncated result with a warning. Override the row threshold with the `resultFileMaxRows` plugin setting, or disable delivery with `resultFilesEnabled=false`.

<details>
<summary>Expand tool reference</summary>

| Tool | Notes |
| --- | --- |
| `database_status` | Live SQL connections and the next call's arguments. A topic returns only that usage section |
| `database_catalog` | `schemas` / `tables` / `table`. Do not query `information_schema` |
| `database_execute_sql` | `action=read` returns the current AI Query text; add `scope=tabs` for open query tabs. With `sql`, it executes; read-only on UAT/PVT, writes allowed on SIT |
| `database_templates` | Read-only experience library: list, search, get, cluster. Never executes or writes |
| `database_import_connections` | Register hosts. No password |
| `redis_status` `redis_key` | Live Redis connections; `redis_key action=scan` pages keys, `action=read` returns type, TTL, value |
| `redis_execute` | SIT only, one command |
| `kafka_status` `kafka_topics` | Connections; topic operations: `list`, `describe`, `config`, `time_offsets`, `groups` |
| `kafka_groups` | Group operations: `list`, `status`, `topics`, `lag` |
| `kafka_peek` | Peek one partition. `from` is `BEGINNING`, `LATEST`, or `OFFSET`. Refused after editor takeover |
| `kafka_scan` | Bounded cross-partition scan matched by `key`/`header`; `offsets` or `timestamp` |
| `kafka_produce` `kafka_produce_batch` `kafka_tombstone` | SIT single/batch publish and compacted-topic tombstone. `value`/`key` take text or `{base64}`; `messages` is an array |
| `kafka_create_topic` `kafka_set_group_offsets` | SIT test topic creation and inactive-group offset adjustment |
| `nacos_status` `nacos_namespaces` | Live Nacos connections; namespace list |
| `nacos_config` `nacos_config_write` `nacos_services` | Config reads (search/get/history/listeners), SIT-only writes (preview/publish/delete), service reads (search/detail) |

</details>

## Troubleshooting

| Problem | What to do |
| --- | --- |
| Plugin installed but no tab | Restart the profile you installed into, then refresh; avoid duplicate manual `cordis.patch.yml` entries |
| `dsh` missing on Desktop | Open DSH Terminal from the tray |
| Test connection succeeds but the list has no row | **测试连接** only validates the form; it does not save. Click **连接** (or **保存并重连**) to add the connection |
| `/plugins/database/connections` clash | Check whether an older remote-exec still provides the database UI |
| AI cannot update or run current text | Check document control; finish saving and return control to AI. Refresh connection status after reconnecting |
| AI cannot modify the current text | You may hold document control; click **归还 AI** to return it, save, then let AI edit |
| Oracle query includes a LOB | Select ordinary columns; on-demand LOB viewing is not connected yet |
| Redis console `SELECT` leaves the tree unchanged | Choose the DB in the tree; each console command uses a separate connection |
| Write result is unknown | Read the target to verify the change before resubmitting |
| Query times out | SQL driver query timeout is 25 seconds; Host query deadline is 32 seconds. Maintenance and source operations have separate limits; see [timeout configuration](src/host/request-timeouts.mjs) |

### Emergency paths

The install-to-tab step below was **not executed in a real host** (NOT_RUN: this machine has no `dsh` CLI and no host). What follows are paths that exist in code and docs, not run results.

**Cannot install.** Start by locating the profile: the host home contains `profiles/<name>/`, and the plugin lives under that profile. Home resolution order is `DSH_HOME` → infer from the plugin's profile path → the Desktop legacy `APPDATA` → `~/.dsh`. The UI side shows nothing: the repo has no install log, `dsh plugin` appears only as `add` and `remove`, and whether an install took effect is visible only in the host terminal output. To back out, `remove` and reinstall; see "Back to the previous version" below.

**Cannot connect.** Start with the red text in the test/connect result row of the connection window (`role="alert"`); the raw error sits there. Logs: `<DSH home>/database/audit/audit.jsonl` records AI write approvals and outcomes only (rotates at 5 MB, keeps 3 files) and **does not record connection failures**. The host has no general log file; only the Oracle subprocess writes `oracle-runtime.log`. Back out: correct the address or account in the form and retry; if it still fails, check the profile as in "Cannot install".

**Blank tab.** Start by confirming the profile loaded the plugin: the tab is registered when the plugin starts (id `database`, content injected into the conversation right-sidebar tab slot); without the plugin it never appears. After a host reload or when entering from a browser entry, the tab id may not match and the pane falls back to a `local-` id without throwing. **There is no message for a missing tab today; that is a gap**, so the UI cannot tell you which step failed — read the plugin loading output in the host terminal. Back out: restart that profile and refresh; if it stays blank, follow "Cannot install".

**Writes are blocked by permissions.** Start with the blocking message: with no environment set it says the connection has no environment and asks you to choose SIT or UAT in connection settings; with a level chosen it says the current permission is … and grid maintenance is disabled (the object page says object data is read-only and to switch to a SIT or UAT connection). The switch is the permission dropdown in the connection form; the field is the environment and has four values: unset, SIT, UAT, PVT. **Two things go together**: the connection-level read-only lock takes precedence over environment grading and rejects every write until it is cleared; and moving the environment to SIT also opens AI writes (AI is allowed on SIT only), not human writes alone. Back out: set the environment back to PVT or unset to restore read-only human grid and structure maintenance.

**Back to the previous version.** Run `dsh plugin --profile <profile> remove dsh-db-suite`, then `dsh plugin --profile <profile> add <path to the old tgz>`. The releases page has one tag, `v0.1.0-alpha.12.15`, with two assets, `dsh-database.tgz` and `dsh-database-0.1.0-alpha.12.15.tgz`; there is **no 1.0.x package**, so there is no official download for "the previous version" — supply the tgz yourself. The repo ships no older asset.

## Development

Use Node.js 24 or newer. Install dependencies, then run the checks from the repository directory:

```sh
npm ci
npm run check
npm run test:package-closure
```

`check` runs Host/client type checking, unit tests and builds. Package closure separately checks shipped runtime files.

Building the OceanBase bridge additionally requires a JDK (21 in CI) and Maven. `npm run build` reuses `jdbc/target/` when it is newer than `jdbc/pom.xml` and `jdbc/src`, and resolves Maven artifacts from `artifacts/maven/`. A clean clone has no `jdbc/target/`, so the first build runs Maven.

Run browser and live-source acceptance separately:

| Command | Requirements and scope |
| --- | --- |
| `npm run test:sql-workspace` | Microsoft Edge; controlled bridges for MySQL/Oracle client acceptance |
| `npm run test:workspace-races` | Microsoft Edge; coedit save/control/target races |
| `npm run test:execution-boundary` | Microsoft Edge; controlled execution-boundary and grid-value checks |
| `npm run test:mysql` / `test:oracle` | Docker Linux Engine; owned temporary databases with cleanup, not Oracle 19c/SID acceptance |
| `npm run test:redis` | Docker and OpenSSL; temporary plain/TLS Redis acceptance. Set `DSH_OPENSSL` if needed |
| `npm run test:kafka` | Docker and OpenSSL; isolated broker acceptance |
| `npm run test:host` | Harness installation directory (`DSH_DESKTOP_APP`) and Chrome (or a supported browser via `DSH_TEST_BROWSER`); installs and starts a Web host in a disposable profile |

Windows PowerShell example:

```powershell
$env:DSH_DESKTOP_APP = 'C:\path\to\DeepSeek Harness'
npm run test:host
# Optional live-source checks; database fixtures require Docker
$env:DSH_TEST_DATABASES = '1'
$env:DSH_TEST_REDIS = '1'
$env:DSH_TEST_KAFKA = '1'
npm run test:host
```

In a POSIX shell, use `DSH_DESKTOP_APP="/path/to/install" npm run test:host`. Reports are written under `artifacts/`. Controlled bridges, isolated live sources and installed-host acceptance are recorded separately. `test:host` does not establish live Desktop UI or model-call acceptance.

## Capability matrix

Source capabilities, shared limits, environment permissions and acceptance entries live in the [capability matrix](docs/能力矩阵.md). That file is generated from code; if this README disagrees with it, the matrix and the code win.

## Compatibility and acceptance records

Current drivers: mysql2 3.24.4, oracledb 7.0.1, redis 6.2.1 and kafkajs 2.2.4. Historical validation includes Harness `0.1.2-rc.1`, `0.1.7-rc.2` and `0.2.0-rc.2`, MySQL 8.4/8.0.32, Oracle Free 23/19c Service, Redis 8.10.2 and test Kafka instances. These records do not automatically cover later source changes or every authentication combination.

| Record | Coverage and limits |
| --- | --- |
| [Execution-boundary repair (2026-10-05)](docs/plans/execution-boundary-implementation.md) | Records passing type checks, 768 unit tests at that time, controlled browser checks, build and package closure. Final four-source live reruns, Oracle 19c/SID, installed Desktop and real model calls remain `NOT_RUN` |
| [Kafka repair extension (2026-10-04–05)](docs/plans/kafka-repair-implementation.md) | Controlled regressions and stage-specific isolated broker runs; final-code live rerun and installed/model acceptance remain `NOT_RUN` |
| [Historical installation/source acceptance](docs/data-source-foundation-progress.md) | Consult for the versions, environments and scope tested at that time |

These are dated records. Evidence grouped by DSH version, Node, UI and startup result is in [Compatibility evidence](docs/compatibility.md); this table does not repeat it. This README update did not rerun database, Desktop or model acceptance. Establish the validation status of current source using its build and actual reports.

## Documentation and feedback

- [Documentation index](docs/README.md), [architecture](docs/data-source-architecture.md), [source onboarding](docs/data-source-onboarding.md)
- [Kafka guide](docs/datasource/kafka.en.md), [implementation records](docs/plans/README.md)
- [Issues](https://github.com/zhuoxiaoshuai/dsh-database/issues), [security](SECURITY.md)

## Packaging and source notes

Packaging uses the shared installer workflow. See [packaging and standalone verification](docs/packaging.md). It packages without installing by default; installation requires `-Install`.

The plugin package and the standalone web package share one artifact. `lib/preview`, `lib/serve.js` and `lib/launch.js` are only used by the standalone path; `dsh plugin add` installs them but never loads them. Splitting the two deliverables would remove about 5 MB from the plugin package.

OceanBase Oracle candidate fixes preserve character values, isolate JDBC opening cancellation, pass per-request metadata deadlines, and enforce protected-column and privilege-failure checks on the host. Live OB patch compatibility and network-failure acceptance remain separate requirements.

The six source workbenches share headings, actions, status, metrics, filters and split navigation. Secondary actions move into menus; offline and failed states are distinct, and collapse or recovery preserves displayed content. See the [migration and acceptance record](docs/plans/workbench-common-visual-refactor-2026-10-29.md) and the [redundancy audit](docs/plans/redundancy-audit-2026-11-02.md).

## Contributing

- Open an issue with the exact command, the environment label and what you saw. A screenshot of the grid or the failing row saves more time than a paragraph.
- Run `npm run check` before a pull request. `docs:check` compares the capability matrix with code, so run `npm run docs:matrix` after changing capabilities.
- Keep `README.md` and `README.zh.md` in step: every `##` section should exist in both files.
- Do not record an acceptance you did not run as passed. Keep `NOT_RUN`, its scope and its date.

## License

[Apache-2.0](LICENSE) © 2026 刘帅卓
