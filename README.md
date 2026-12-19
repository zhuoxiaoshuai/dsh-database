# DSH DB Suite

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

The interface ships in Chinese only; there is no English UI build. Every Chinese label in this file is the literal text on screen (tab **数据库**, buttons **接管** / **归还 AI** / **测试连接** / **保存并重连**), followed by an English gloss in parentheses where the meaning is not obvious. Searching for the Chinese string is the only reliable way to find a control.

[中文](README.zh.md) · [Highlights](#why-dsh-db-suite) · [Install](#install) · [First use](#first-use) · [Permissions](#ai-collaboration-and-permissions) · [Docs](docs/README.md)

![Workbench](docs/screenshots/workbench.png)

Names in the screenshots are test data.

*Screenshot note: all five screenshots in this README are as of 2026-09-30 (`docs/screenshots/`); the current UI still needs a real-host capture.*

## Contents

- [Why DSH DB Suite](#why-dsh-db-suite)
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

## Why DSH DB Suite

- **Ten sources, one workbench.** MySQL, OceanBase MySQL, OceanBase Oracle (candidate), Oracle, PostgreSQL, SQL Server, SQLite, Redis, Kafka and Nacos share the sidebar, tabs, editor, lists and history.
- **AI and you share one document.** Typing in AI Query, or clicking **接管** (take over), gives you the text; AI cannot overwrite it. **归还 AI** (return to AI) hands it back. Each query tab keeps its own text.
- **Writes follow the environment.** SIT lets AI read and write. UAT and PVT keep AI read-only. Human writes always run under the database account, so a read-only account or Redis ACL is the real brake.
- **Connections do not block each other.** A connecting, failing or recovering connection never blocks another. Recovery backs off from 0.5 to 60 seconds; unknown writes are never replayed.
- **Grid edits and DDL ask twice.** Preview, confirm, then match the original primary-key row. A conflict rolls back and keeps the draft. DDL stops on the first error.
- **Written and checked by AI.** The whole repository is AI-written; `npm run check` reruns type checks, unit tests, doc truth, style and build.

## What's new

`1.0.33`: the version in `package.json` — a source version, not a published one. **Nothing on the 1.0 line is downloadable.** The repository has published one release, a prerelease in the `0.1.0-alpha` series, so the download URL in [Install](#install) can only resolve to that alpha package and `releases/latest/download/dsh-database.tgz` returns 404 (re-measured 2026-12-20). To run 1.0.33 you have to build it locally with `npm pack`, which needs JDK 21 and Maven; that build is `NOT_RUN` on the machine that wrote this file. The following are recent changes since `0.1.0-alpha`.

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
dsh plugin --profile web add https://github.com/zhuoxiaoshuai/dsh-database/releases/download/v<version>/dsh-database.tgz  # NOT_RUN: no dsh CLI here (command -v dsh → exit 1); substitute the tag from the Releases page
```

Restart `dsh web` afterwards. Node.js 24 or newer is required. The git repository does not ship `lib/`, so do not install from `github:`. There is no `dsh` here, so the restart step is NOT_RUN.

That URL installs the alpha package, which is the only published build. There is no 1.0.x download: a 1.0.33 install can only come from your own build, in the next block.

Packing from source additionally needs **JDK 21 and Maven**: `npm pack` builds the OceanBase JDBC bridge first, and without `mvn` the build script `scripts/build-ob-jdbc.mjs:28-29` throws `spawnSync mvn ENOENT`. Installing the tgz above does not need JDK or Maven.

From a clone you can also pack it locally:

```sh
npm ci  # ran here: 284 packages, exit 0
npm pack  # NOT_RUN: needs JDK 21 + Maven; ran here, exit 1 (spawnSync mvn ENOENT)
```

`npm pack` prints the file it wrote to the repository root, named `dsh-db-suite-<version>.tgz`, where `<version>` is `package.json`. Installing that file by path is the copyable form:

```sh
TGZ="$(ls -1t dsh-db-suite-*.tgz | head -1)"   # newest build in the repository root
dsh plugin --profile web add "./$TGZ"          # NOT_RUN: no dsh CLI here
```

There is no tgz to fetch for 1.0.33: the Releases page only carries the alpha asset, so this local file is the only 1.0.33 package that exists.

To uninstall:

```sh
dsh plugin --profile web remove dsh-db-suite  # NOT_RUN: no dsh CLI here
```

Do not copy `cordis.patch.yml` into the profile by hand.

On Desktop, `dsh` is not on PATH. Open **DSH Terminal** from the tray and run:

```sh
dsh plugin --profile desktop add https://github.com/zhuoxiaoshuai/dsh-database/releases/download/v<version>/dsh-database.tgz  # NOT_RUN: no dsh CLI here; substitute the tag from the Releases page
```

It is the same plugin on a different profile. `--profile web` does not install into the desktop app. To install the package you built yourself, keep `$TGZ` from the block above and run `dsh plugin --profile desktop add "$TGZ"` in the same shell (`NOT_RUN`: no `dsh` CLI here); from Windows Explorer, drag the path into the terminal instead of retyping it.

Both `dsh plugin add` links above stop at `releases/download/v<version>/`: the [Releases page](https://github.com/zhuoxiaoshuai/dsh-database/releases) is the only place that names a real tag, and `package.json` is not that tag. Take the tag printed there, substitute it for `<version>`, and pick an asset whose name starts with `dsh-database` (`dsh-database.tgz`, plus a versioned `dsh-database-<version>.tgz`). `latest/download/<asset>` only resolves after a non-prerelease release exists; this repository only has a prerelease, so `latest` lands on the releases list and the download returns 404 (re-measured 2026-12-20). The local pack filename is whatever `npm pack` prints (`dsh-db-suite-<version>.tgz`) and matches `package.json`. Verify the release package and the local source separately.

## Fastest 3 steps

1. **Open the tab.** Restart the profile you installed into and open the **数据库** (Database) tab in the conversation's right sidebar.
   **Result:** the tab opens in the right sidebar; **＋** sits beside **我的连接** (My connections), and the list has no row until you add a connection.
2. **Add and test a connection.** Click **＋** beside **我的连接** (My connections), fill in the connection, click **测试连接** (Test connection), then click **连接** (Connect) — **保存并重连** (Save and reconnect) when editing an existing connection.
   **Result:** **测试连接** reports success or the raw error on the dialog's result row; after **连接** the dialog closes, the row shows progress, and the connection stays in the list.
3. **Run one statement or hand it to AI.** Pick a target and run one statement, or open **AI 查询** and let the model work on the current document.
   **Result:** a result grid appears in the tab; a failure stays on the connection row and the tab stays open.

**测试连接** only validates the form; it does not save. After saving, the connection appears in the list immediately. See [First use](#first-use) for the full flow.

These Result lines are read from the UI code, not from a real-host run: install-to-tab is still `NOT_RUN` here (no `dsh` CLI), so the exact on-screen wording may differ.

## First use

You need a database account that can log in. Each step ends with something you can see.

1. **Open the sidebar.** Restart the profile you installed into, then open the **数据库** (Database) tab in the conversation's right sidebar.
   **Result:** the tab appears; **＋** sits beside **我的连接** and no connection row exists yet.
2. **Add a connection.** Click **＋** beside **我的连接** (My connections), select a source, and fill in its address, credentials and database / Service Name / DB / brokers. Choose SIT, UAT or PVT.
   > Tip: **测试连接** (Test connection) only checks the form; it does not save the connection.
   **Result:** nothing is written yet — after **测试连接** the connection list is still unchanged.
3. **Connect.** Click **连接** (Connect).
   **Result:** the dialog closes and the row shows progress; you can cancel it, and a failure stays on the row as editable text.
4. **Run one statement.** Select a database/schema for SQL, then run `SELECT 1;` (MySQL), `SELECT 1 FROM DUAL;` (Oracle), `PING` (Redis) or `TOPICS` (Kafka).

   **Result:** a result grid appears; a failure stays on the row and keeps the tab open.
5. **Hand the document to AI.** Open **AI 查询** (AI Query) and describe the connection, target and task, for example “Read the current SQL and explain what it does.” Check the target and permissions before you run it.

**Result:** the model works on the same document you see; **接管** (take over) and **归还 AI** (return to AI) decide who edits.

Formatting in SQL queries and AI Query: **格式化全文** (format document) becomes **格式化选中** (format selection) when text is selected. Only the selection is replaced, with one-step undo/redo.

Selecting `A001 A002`, a multiline ID list, or `(001 002)` and formatting produces `'A001', 'A002'` or `('001', '002')` for an IN condition. Spaces, newlines, tabs and commas can be mixed; existing outer parentheses, order, duplicates and leading zeros are preserved.

Conversion needs at least two bare values of Unicode letters/numbers or underscores, no dialect keywords, types or built-in function names, and at least one pair separated without a comma. Complete comma lists (`1, 2`), quotes, expressions and complex symbols get SQL whitespace formatting; formatting without a selection never builds a value list. A standalone `a b` counts as two values; UUIDs, dates and email addresses are not converted. Whitespace selections do nothing; selections cutting a token, string or comment ask you to reselect. In AI Query, SQL whitespace formatting keeps control; string-list conversion and undo/redo follow user edits. Formatting never executes SQL.

## Connection lifecycle and isolation

Connection setup, catalog loading, failures and recovery are managed independently per connection. While A connects, B can connect, query or disconnect. Background completion preserves your selected workspace. Each connection accepts one lifecycle operation at a time; repeated operation IDs do not dispatch twice. Edits validate a candidate Worker before replacement, preserving the original configuration and login on failure or cancellation. Closing the form, changing conversations or losing an HTTP receipt does not undo an accepted background operation. Explicit cancellation, disconnect, deletion or plugin disposal terminates it.

After a successful login, network recovery backs off at 0.5, 1, 2, 5, 15, 30 and 60 seconds, then continues every 60 seconds with ±20% jitter. Authentication, certificate and configuration errors stop recovery. A failed first login retains an offline profile for correction. Explicit disconnect persists offline intent. Pausing automatic recovery lasts for the current Host run and preserves healthy resources. An AI tool reconnects an explicitly offline or paused connection with saved credentials, without separate approval, and keeps it online; without reusable credentials it asks you to log in from the workbench first. AI status tools return immediately and only schedule recovery consistent with that intent. A lost Worker requires another login unless reusable credentials already exist. Passwords and custom CAs retain the existing encrypted saving options.

Limits come from three schedulers. `MAX_LIVE = 20` active or pending logical connections (`src/host/connection-service-support.ts:16`, enforced when a connection starts at `src/host/connection-service.ts:737`); six simultaneous setup/test tasks and at most four background recovery tasks are the first four arguments of `new ConnectionScheduler(1, 6, 1, 4, …)` (`src/host/connection-service.ts:93`), and recovery is the lane that passes `'background'` (`:762`). Queries allow three per connection (two AI) and 16 globally (14 AI): `MAX_READONLY = 3`, `MAX_GLOBAL_READONLY = 16`, `MAX_AI_READONLY = MAX_READONLY - 1`, `MAX_GLOBAL_AI_READONLY = MAX_GLOBAL_READONLY - 2` (`src/host/connection-service-support.ts:19-22`, wired at `src/host/connection-service.ts:94`). On-demand catalog work allows one task per connection up to the `MAX_LIVE` ceiling, with background catalog work additionally capped at four tasks globally (`new ConnectionScheduler(1, MAX_LIVE, 1, 4, …, 'catalog')`, `src/host/connection-service.ts:95`). Foreground demand is prioritized and connections rotate. No periodic keepalive runs while idle: only actual requests and driver disconnect events trigger background recovery. Cancellation or timeout first finishes or isolates the affected resources, waiting at most 10 seconds for cleanup (`RESOURCE_CLEANUP_GRACE_MS`, `src/host/source-runtime.mjs:7`), and only recycles the Worker when isolation fails. Reservations stay held until that cleanup finishes, so healthy channels keep working. Old generations invalidate queued catalog work and leave completed results as historical snapshots. Recovery never replays unknown writes. Imported/copied profiles default to offline; older files without desired state retain the existing reusable-login compatibility rules.

Schema-wide field prewarming is disabled. Navigation loads names; completion coalesces field requests for referenced objects. Indexes, constraints, DDL, storage and type context load on demand. Catalog subcalls share one absolute deadline: a 10-second optional-detail budget, a 20-second Worker deadline and a 25-second Host fallback. Partial unavailable details are reported explicitly. Tab, connection and conversation switches retain editors and completed results without rerunning SQL. Completed display payloads use a 32 MiB LRU budget; drafts and in-flight work remain owned by their workspaces. Evicted results are restored through execution records where available; missing records require manual execution. Historical generations cannot authorize writes.

SQL keeps at most five physical sessions: one catalog, three shared execution slots for SELECT/DML/EXPLAIN/SHOW and retained LOBs, and one maintenance session. Redis keeps one primary client, at most two additional DB clients and three isolated command clients, evicting only idle DB clients. Business and cleanup receipts settle separately; failed close operations keep their physical slots reserved. Shared recovery survives deletion of the conversation that initiated the login. See the [runtime architecture](docs/connection-runtime.md) and [repair acceptance record](docs/plans/connection-complete-repair-2026-10-28.md).

Controlled lifecycle regressions and real workbench component acceptance use simulated database Workers. Real database network interruption/recovery and installed Desktop acceptance are separate; unexecuted coverage remains `NOT_RUN`.

## AI collaboration and permissions

Typing in **AI 查询** (AI Query) or clicking **接管** takes control of the document. AI cannot overwrite the text while you control it. Finish editing and click **归还 AI** to let the model continue. The ordinary query page and AI 查询 are separate entry points.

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

Each connection can define ordered sensitive-column rules in the **敏感列** (sensitive columns) section of its form: match a column name, optionally scoped by table and schema, with action `allow` (return as-is), `mask` (replace the cell with a mask object), or `omit` (drop the column). Precedence is `schema + table + column` > `table + column` > `column`, and the first rule at the highest matching level wins. Saved rules take effect on the next AI read without restart or reconnect. Built-in credential columns such as `password`, `token`, and `secret`, and any cell matching a credential pattern, are always masked; an explicit `allow` cannot override that floor.

Each connection can also define table-level **data locks**: `readonly` lets AI read the table but not write it, `deny` blocks both; an optional schema scopes the rule, names compare case-insensitively, and `deny` wins when both match. Locks constrain AI only; human SQL, grid edits and structure maintenance still run under the database account. Batches are checked statement by statement, and any hit rejects the whole batch. Statements whose tables cannot be resolved are not covered by table locks and fall back to environment grading and the connection read-only lock.

**Table notes** (**表释义**) add one line of business meaning per table (optionally scoped by schema). When AI calls `database_catalog`, a table detail receipt carries `note`, and a table list receipt carries `notes` for matched tables only. Notes are context only and never affect permissions, locks or redaction.

Imported `dev`/`test` labels map to SIT and `staging` to UAT; `prod`, any unknown label and an empty value all map to **unset** (not PVT, not UAT). On unset, neither human edits nor AI writes run, while human SQL still runs under the database account privileges. Passwords remain in memory during the current login by default. On Windows, optional **记住密码** (remember password) encrypts them using current-user DPAPI. Passwords live only in Host memory or Windows DPAPI ciphertext and are never AI tool arguments; the same applies to CA private-key material. See [SECURITY.md](SECURITY.md).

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

A model sees **24 tools**: SQL first line 6, Redis 3, Kafka 10, Nacos 5. The source defines 33 names; the other 9 are `db_*` variants that are implemented and tested but never registered, so no model can call them. The collapsible block below lists all 33 and says which group each one is in.

`database_status` without a topic returns the live SQL connections and the next call's `connectionId` and `generation`. Redis, Kafka, and Nacos use their own `*_status` tools. A topic loads one usage section. A missing connection or a stale generation returns the current connection list. When that source has exactly one live connection, `connectionId` and `generation` can be omitted. `database_execute_sql` runs when `sql` is present, even if `action=read` is also set. `action=read` without `sql` reads the current statement of the last active SQL connection. An empty workbench returns `empty` instead of a blank `sql`. Use `database_catalog` for tables and columns, not `SHOW TABLES`.

`kafka_scan` takes `offsets`/`timestamp` and `kafka_produce` takes `headers` as objects, and `kafka_produce_batch` takes `messages` as an array; `kafka_produce` `value`/`key` accept text or `{base64}`. `kafka_peek` `from` is `BEGINNING`, `LATEST`, or `OFFSET`. Nacos uses `nacos_config` (search/get/history/listeners), `nacos_config_write` (SIT-only preview/publish/delete), and `nacos_services` (search/detail); see the [Nacos guide](docs/datasource/nacos.en.md).

AI single-statement SQL results that reach 500 rows or exceed 64 KiB are written in full to `.dsh/database-results/` under the session workspace (CSV). The receipt keeps only a summary, row count, and relative path; the model can read the file with its read tools. The directory retains the 20 most recent result files and removes the oldest when a new one is written. Results below the threshold remain inline. If writing fails (for example, the host exposes no filesystem or the sandbox rejects the write), the query still succeeds and falls back to the inline truncated result with a warning. Override the row threshold with the `resultFileMaxRows` plugin setting, or disable delivery with `resultFilesEnabled=false`.

<details>
<summary>Tool names: 33 in code, 24 registered</summary>

The SQL capability exists twice in the source: `database_*` (the first line, the one that runs) and `db_*` (the same operations re-shaped around a target plus a `kind`). **24 names are registered at runtime** — SQL first line 6, Redis 3, Kafka 10, Nacos 5 — and those are what the model can call. The 9 `db_*` names are implemented and tested, but their registrar `registerV2CandidateTools` (`src/host/ai-tools-v2.ts:448`) has no caller under `src/`; only `test/ai-v2-*.test.mjs` calls it, and `db_status` reports the same thing through `capabilities.pending` (workspace integration and the formal switch are not connected). They are listed here because the code cannot drop them without losing those tests and the workset capability declaration, not because they are available. Parameter by parameter detail is in [AI 工具清单](docs/AI工具清单.md) (Chinese).

SQL, first line (6):

| Tool | What it does |
| --- | --- |
| `database_status` | Live SQL connections plus the `connectionId` / `generation` the next call can reuse. `topic` returns one usage section |
| `database_import_connections` | Register hosts by `dialect`; no password, no login, no connection test, at most 50 rows, Nacos excluded |
| `database_catalog` | `kind=schemas` / `tables` / `table`, with `search`, `offset`, `detailScope`, `brief`. Do not query `information_schema` |
| `database_execute_sql` | Runs `sql` (up to 8 statements, 500 rows each, stop at first error). `action=read` returns the current AI Query text; add `scope=tabs` for open query tabs. Read-only on UAT/PVT |
| `database_history` | Replays execution records and their `verdict` by `taskId` or `executionId`; never reruns SQL |
| `database_templates` | Read-only experience library: `libraries` / `search` / `get` / `cluster`. Never executes or saves |

SQL, second line (9, defined but not registered):

| Tool | What it does |
| --- | --- |
| `db_status` | Targets and which `kind` values are supported, filtered by `target` / `environment` / `family`; `topic` returns one usage section |
| `db_list` | Lists objects by `kind`: `schema` / `table` for SQL, `key` for Redis, `topic` / `group` for Kafka, `namespace` / `config` / `config_version` / `service` for Nacos |
| `db_describe` | Object attributes: `kind=table` structure (`detail` = `full` / `keys` / `indexes` / `definition` / `storage` / `types`), Kafka `topic` / `group`, Nacos `config` / `service` |
| `db_read` | Reads content: first N rows of a table, one Redis key, one Kafka partition, a Nacos config or history version |
| `db_execute` | Runs `command`: SQL by default (`kind=command`, same limits as `database_execute_sql`), or an explicit Redis command with `kind=redis` (SIT only). Writes need an explicit target |
| `db_editor` | Reads the current SQL or the query tabs. Local text only: no execution, no login, no overwrite |
| `db_history` | Same execution records as `database_history` |
| `db_templates` | Same read-only experience library as `database_templates` |
| `db_import` | Same host registration as `database_import_connections` |

Redis (3):

| Tool | What it does |
| --- | --- |
| `redis_status` | Live Redis connections with `connectionId` / `generation` |
| `redis_key` | `action=scan` pages keys by SCAN cursor (empty pages and duplicates happen); `action=read` returns type, TTL and paged value |
| `redis_execute` | One arbitrary command, SIT only. `DSH_REDIS_COMMAND_BLACKLIST` is empty unless an administrator sets it; Redis ACL still applies |

Kafka (10):

| Tool | What it does |
| --- | --- |
| `kafka_status` | Live Kafka connections |
| `kafka_topics` | `list` / `describe` / `config` / `time_offsets` / `groups` |
| `kafka_peek` | Reads one partition up to a limit; uses a temporary group and commits no business offset |
| `kafka_groups` | `list` / `status` / `topics` / `lag` |
| `kafka_scan` | Bounded scan over at most 8 partitions matched by `key` / `header`; returns the resume position and whether the scan was complete |
| `kafka_produce` | Publishes one message, SIT only. On unknown outcome read the topic first, do not retry |
| `kafka_produce_batch` | Publishes up to 10 messages in order, SIT only, per-message receipts on partial success |
| `kafka_tombstone` | Publishes a null-value tombstone with a non-empty key to a compacted topic, SIT only |
| `kafka_create_topic` | Creates a `dsh-test-` test topic, SIT only |
| `kafka_set_group_offsets` | Moves offsets of a group with no running members, SIT only; checks the old value and reads back |

Nacos (5):

| Tool | What it does |
| --- | --- |
| `nacos_status` | Live Nacos connections |
| `nacos_namespaces` | Namespace list |
| `nacos_config` | `search` / `get` / `history` / `listeners`; `get` returns the config and its MD5 with the body redacted |
| `nacos_config_write` | `preview` / `publish` / `delete`, SIT only; publishing needs the preview token and the expected MD5 |
| `nacos_services` | `search` / `detail` for services and their instances |

Nine names that look like tools are not tools: `database_list_connections`, `database_list_schemas`, `database_search_tables`, `database_describe_table`, `database_query_readonly`, `database_explain_plan`, `database_search_templates`, `database_get_template` and `database_read_collab` are `topic` values accepted by `database_status`, and each one maps onto a section of an existing tool. They never appear in the model's tool list.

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

**Writes are blocked by permissions.** Start with the blocking message; the strings below are literal, from `src/client/sql-workspace-tab.tsx:279-280` and `src/client/object-workspace.tsx:313,454,521-522`. With no environment the grid says `该连接未设置环境（当前只读），请先在连接设置中显式选择 SIT 或 UAT。` and the object page banner says `该连接未设置环境，当前只读；请在连接设置中显式选择 SIT 或 UAT 后再编辑。` With a level chosen the grid says `当前连接权限为 PVT，网格维护已禁用。` (the label you picked) and the object page says `当前连接权限为 PVT，对象页数据只读；如需编辑请在连接设置中改用 SIT 或 UAT 连接。` AI calls fail the same way through the tool envelope: v1 adds the `next` note `该环境只读：UAT/PVT 不允许写入，改用 SIT 连接`, and v2 `db_execute` returns `ENVIRONMENT_READ_ONLY` (wrong environment) or `TARGET_READONLY` (connection-level lock).

| What you see | Cause | What to change |
| --- | --- | --- |
| `该连接未设置环境（当前只读），请先在连接设置中显式选择 SIT 或 UAT。` | environment is unset (also the value `prod` or an unknown label maps to) | open the connection form and pick SIT or UAT |
| `当前连接权限为 PVT，网格维护已禁用。` / `当前连接权限为 PVT，对象页数据只读；如需编辑请在连接设置中改用 SIT 或 UAT 连接。` | PVT (or unset) | switch the environment to SIT or UAT |
| every write rejected while the environment already says SIT (v2 `db_execute` answers `TARGET_READONLY`) | connection-level read-only lock beats environment grading | clear the read-only lock first |
| `ENVIRONMENT_READ_ONLY` from `db_execute`, or a v1 write tool rejecting outright on UAT/PVT (Kafka says `Kafka 写操作仅在 SIT 开放。`) | AI writes run on SIT only | run it on a SIT connection, or do it by hand |

**Two things go together**: the connection-level read-only lock takes precedence over environment grading and rejects every write until it is cleared; and moving the environment to SIT also opens AI writes (AI is allowed on SIT only), not human writes alone. Back out: set the environment back to PVT or unset to restore read-only human grid and structure maintenance.

There is no command for this one: the label and the read-only lock live in the connection record, which is written as one atomic file. Change them in the form; a hand edit is overwritten by the next save (see the next section).

**Connections live in one file; if it breaks, nothing loads.** Saved connections, folders and the last active target are in `<DSH home>/database/database-workspace.json`, shared by every profile of the same OS user (the shared root is `DSH_HOME` when set, otherwise `~/.dsh`; older roots under `APPDATA\dsh-desktop\harness\database` and `~/.dsh/database` are merged once, marked by `.connections-merged-v1`). The same directory holds `ai-executions.json` (AI execution records), `pane-closed.json` (closed-tab state) and `audit/audit.jsonl` (AI write audit). Passwords are not in that file in plaintext: they stay in Host memory, or in Windows DPAPI ciphertext when **记住密码** is on.

Recovery is automatic first: when the main file cannot be parsed, the plugin takes the newest `database-workspace.json.*.bak` in the same directory that still passes validation, renames the broken file to `database-workspace.json.corrupt-<timestamp>` and writes the backup back. A `console.warn` names the backup used and where the bad copy went. Files above 16 MiB are skipped as corrupt. If no `.bak` passes validation, the panel keeps returning empty data — the original file is preserved and the plugin refuses to write over it.

One caveat on the backup: a `.bak` is written before the one-time legacy-root merge (`src/host/saved-connections.ts:156-158`), not on every save. A machine that never merged roots has none, so list the directory before counting on one.

Manual path — stop the host first, then:

```sh
cd "${DSH_HOME:-$HOME/.dsh}/database"
ls -1 database-workspace.json.*.bak                     # names carry epoch ms, so the last one is the newest
cp "$(ls -1 database-workspace.json.*.bak | sort | tail -1)" database-workspace.json
```

```powershell
cd "$env:USERPROFILE\.dsh\database"                      # or "$env:DSH_HOME\database"
$bak = Get-ChildItem database-workspace.json.*.bak | Sort-Object Name | Select-Object -Last 1
Copy-Item $bak.FullName database-workspace.json
```

To tell that this happened, look at the directory: a successful self-heal leaves `database-workspace.json.corrupt-<epoch-ms>` behind and prints a `console.warn` naming the backup and the broken copy; a failed heal renames nothing and the connection list stays empty (`src/host/saved-connections.ts:116-124`). What you get back is the state at the backup, so anything saved after it is gone — recheck the connection list before connecting anything. Recovery never modifies the `.bak`, and the broken file stays beside it. Do not hand-edit the JSON while the host runs; writes are atomic (temp file + rename) and a hand edit will be overwritten. The shell commands were run against stand-in files only; none of them ran against a real host (`NOT_RUN`), and the PowerShell pair was not executed at all.

**Back to the previous version.** There is no published 1.0.x package: the only release is in the `0.1.0-alpha` series, with `dsh-database.tgz` and `dsh-database-<version>.tgz`, and no `dsh-db-suite` asset — the repository ships no older asset either. Roll back with the tgz you already have; with the alpha asset saved as `dsh-database.tgz` in the current directory:

```sh
dsh plugin --profile desktop remove dsh-db-suite
dsh plugin --profile desktop add ./dsh-database.tgz   # NOT_RUN: no dsh CLI here
```

Swap `--profile desktop` for `web` on a web install, and the filename for whatever you saved that asset as. Where the old package comes from: download the alpha asset from the Releases page again, keep your own `npm pack` output, or check out the old tag and pack it from source (that needs JDK 21 + Maven, because `npm pack` builds the OceanBase bridge first). Copy `database-workspace.json` before downgrading: the file carries a `version` field, and older code only accepts versions 1–4.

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
