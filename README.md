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
- **Writes follow the environment.** New connections start at **unset**, which keeps AI read-only just like PVT; SQL, Redis and Kafka AI writes require explicitly picking SIT, while Nacos AI writes run directly on SIT, need a one-time human grant on UAT and are denied on PVT/unset. Human writes always run under the database account, so a read-only account or Redis ACL is the real brake.
- **Connections do not block each other.** A connecting, failing or recovering connection never blocks another. Recovery backs off from 0.5 to 60 seconds; unknown writes are never replayed.
- **Grid edits and DDL ask twice.** Preview, confirm, then match the original primary-key row. A conflict rolls back and keeps the draft. DDL stops on the first error.
- **Written and checked by AI.** The whole repository is AI-written; `npm run check` reruns type checks, unit tests, doc truth, style and build.

## What's new

`1.0.163`: current release. The following are recent changes since `0.1.0-alpha`.

- **Simplified Nacos AI edit restrictions (2026-12-25)**: removed duplicate grants and unnecessary blocks. On UAT, a protected-edit preview no longer asks separately for a plaintext grant (it stays redacted and publish grants once against the complete plaintext diff). On SIT, a plaintext grant is requested only when the preview would actually expose masked fields or unparseable content (no prompt for plain configs or failed validation), and publish runs directly without a second grant. Read-only `preview` works in every environment (PVT/unset still cannot write); encrypted configs are rejected as manual-only without requesting a grant; creating a config with detected credentials is allowed after `preview(unmask:true)` authorization instead of being permanently blocked. The preview review records `allowProtectedEdits` and drops the unused `encrypted` field. A follow-up review removed duplicate `validateExtra` pre-checks delegated to the service layer, an unreachable audit condition and an unused preview field, and merged the shared edit-replacement logic for public and authorized updates.

- **Nacos AI edits are no longer blocked by content protection (2026-12-25)**: when a config contains sensitive fields or uses `text` / another format that cannot be parsed safely, AI no longer only replies “edit manually”; it is told to use the SIT/UAT plaintext-grant flow: read plaintext with `db_read(kind=config, unmask:true)`, then call `nacos_config_write` preview with `unmask:true` and unique `edits` or full `content`, and repeat the same `edits` / `content` with `previewToken` on publish. Authorized full `content` still passes format validation and cannot write back `[REDACTED]`; a human reviews the complete diff and grants publish each time.

- **Nacos service detail redesign (2026-12-25)**: the service-discovery instance page now opens with a service overview (total instances, healthy rate with protect-threshold tick, disabled count in the current cluster), a segmented cluster switch and a merged instance table (address, cluster, health, enabled, weight, metadata key/value chips). The online/offline actions are now large 32px buttons that execute directly on click without a confirmation dialog, sending one write request and keeping the existing immediate local update with silent reconciliation.

- **Unified Nacos config tab name (2026-12-25)**: Detail, Edit, History and Listeners share one tab, whose label now always shows the configuration Data ID; switching views no longer renames the tab, and the tooltip and accessible name match.

- **Nacos just-in-time human grant (2026-12-25)**: Nacos AI writes are now environment-graded — SIT runs directly (optional `confirmSitWrites`), UAT asks for a one-time human grant before dispatch, and PVT, unset or read-only connections are denied. While the database workbench is open, the grant appears as a plaintext diff dialog (config create/update/delete) or a confirm dialog (instance online/offline, view plaintext); **Allow once** continues, while deny, cancel or a five-minute timeout writes nothing. If the page does not claim the request within two seconds it falls back to the host approval panel. Grants are strictly one per action, with no allow-for-session option or off switch, and need no host source changes. Nacos plaintext reads and previews can be granted per call on SIT/UAT (the prompt lists the field names being disclosed and warns that plaintext enters model context and session history); PVT/unset and encrypted configs stay redacted. See the [Nacos guide](docs/datasource/nacos.en.md) and the [user manual](docs/操作手册.md).

- **Discard edits and close-tab confirmation (2026-12-24)**: inline table structure editing now shows a Discard Changes button next to Finish Editing. With no pending changes it exits edit mode directly; with pending changes it opens a simple confirmation dialog. Closing a table tab with pending structure changes now closes the tab after confirming Discard Changes — previously the confirmation dialog could reappear as a duplicate request and leave the tab open.
- **Richer table details (2026-12-24)**: The object-list side detail and the table workspace detail panel now share a fuller table overview: six metrics (including total storage and index size, with data/index breakdown in the total tooltip), a Structure section (primary key, indexes with unique count, constraints with foreign-key count), and basic info for charset, collation, created/updated time; tablespace and statistics time appear only when provided, while views stay compact. Also fixes an empty MySQL catalog comment overriding the real table comment in the workspace detail panel.
- **Table structure confirmation and executable SQL (2026-12-24)**: finishing inline structure editing opens a simple confirmation dialog; "Preview changes" is optional inside it, and submitting no longer requires typing the table name or shows red destructive warnings. Generated statements always end with a semicolon. Multiple `ALTER TABLE` statements on the same MySQL table are combined into one statement with comma-separated clauses when safe, with the "Combine / Split" toggle in the Change Preview tab's SQL toolbar and copying following the selected mode; the submit confirmation dialog previews and copies the default combined form only. The field picker reserves two rows for selected fields from the start (even when empty), so the option list does not shift when selecting fields. Transient hints and toasts under the tabs and result area are removed.
- **One-call chat-kit integration (2026-12-23)**: host side adds `installPluginChat(ctx, { id, title? })`, which dynamically registers the dedicated preset, registers session and memory routes, applies the tool allowlist and memory context per session, and auto-registers an `<id>_memory` tool when needed. Plugins no longer write a static preset declaration, `chat-policy.ts`, `memory-context.ts`, or extra package exports/build entries. Client side `createPluginChatClient({ id, title? })` derives the preset, endpoints, slot key, default texts and memory entry; business copy and starter prompts can be overridden partially. The database plugin now uses this path with unchanged UI, routes, `db_memory` and memory file location.
- **Parameterized assistant memory in chat-kit (2026-12-23)**: long-term assistant memory moves into `src/chat-kit/`, isolated per plugin namespace at `<DSH_HOME>/<plugin>/assistant-memory.json`. Management route prefix, memory tool name (database still uses `db_memory`), memory context name and dialog texts are configurable, and the memory dialog is enabled via `createPluginChatClient({ memory })`. Database storage path, routes, tool name and dialog appearance stay unchanged.
- **Fully standalone chat-kit module (2026-12-23)**: `src/chat-kit/` no longer contains any database plugin names or `--db-*` variables. It gains unified host and client entry points (`host/index.ts` and `client/index.tsx`); styles consume only `--plugin-chat-*` tokens (falling back to host `--dsw-alias-*` tokens and built-in light/dark defaults), while the database workbench maps its own palette via `.db-workbench .plugin-chat-panel` in `style.css`. Dependencies are limited to React, `lucide-react` and host packages, so the directory can be copied as-is.
- **Self-contained chat-kit styles (2026-12-23)**: chat panel styles move out of the database stylesheet into `src/chat-kit/client/chat-style.ts` and are injected once as `<style data-plugin-chat>` on registration or mount. Colors follow host theme tokens and the database palette when present, and fall back to host `--dsw-alias-*` tokens or built-in light/dark defaults in other plugins. Added [src/chat-kit/README.md](src/chat-kit/README.md) with a migration checklist; copying the directory is enough, no database stylesheet needed.
- **Native host composer for the Database Assistant (2026-12-24)**: the plugin no longer overrides `conversation.composer` or ships a custom input bar, pending queue or model picker. The assistant panel now renders the host's native `conversation.composer.bar`, so input, attachments, slash commands, access mode, model selection, queue/steer, stop/retry and focus retention stay in sync with normal conversations; the plugin only injects its placeholder via `conversation.input.placeholder`, hides the Database entry inside assistant sessions, hides the preset switcher on side sessions and hides other plugins' `conversation.input.left/right` entries (such as Terminal and API) inside the assistant panel while leaving normal conversations untouched. The last assistant session is restored from `localStorage` after reload/reopen when the host still holds it. Offline AI connections no longer fail an early `hasPassword` precheck: they attempt login with saved credentials, expose `hasPassword` in `db_status`, and only report `no-password` after the connection layer confirms the credential is missing. See [docs/database-chat.md](docs/database-chat.md).

- **Import connections from config files (2026-12-22)**: Import from other data sources gains a third source, Config file, with two tabs: Local file and Nacos config. Local files accept multiple `.yml` / `.yaml` / `.properties` / `.json` files; Nacos reads namespaces and a config list from a connected instance and lets you pick Data IDs from a group tree or scan a manually entered group. MySQL / Oracle / single-node Redis / Kafka / Nacos connections and `${key}` / `${key:default}` document variables are parsed, then previewed as importable / existing / incomplete / conflict / unsupported. Batch registration never carries passwords, and Nacos MySQL / Oracle candidates can prefill the new-connection form. The former Discover from Nacos entry is merged into this dialog. See [docs/connection-form-spec.md](docs/connection-form-spec.md).
- **Import from other data sources and connection-text parsing (2026-12-22)**: the connection type picker entry becomes Import from other data sources: pick Navicat or DBeaver first, then review the details; going back keeps the scan result. DBeaver local connections can be imported from data-sources.json (read-only, no credentials, no queries). Import command parsing adds PostgreSQL / MySQL JDBC query-parameter whitelists, the OceanBase `mysql` CLI form and `jdbc:oceanbase://`. See [docs/connection-form-spec.md](docs/connection-form-spec.md) and [docs/datasource/connection-text.md](docs/datasource/connection-text.md).
- **Assistant memory and single active chat session (2026-12-22)**: the Database Assistant gains long-term memory through the `db_memory` tool (up to 30 entries, 200 chars each, 1500 chars injected per request; credential-like text is rejected). New chat cancels the old generation and never falls back to a normal session; a header Memory dialog lists, deletes or clears entries. The composer isolates draft subscriptions from the model picker so typing stays responsive. See [docs/database-chat.md](docs/database-chat.md).

- **Help center and operations manual (2026-12-22)**: `db_help` grows from 11 to 23 topics covering quick start, connections, connection import (command / Navicat), folders, datasource differences, object browsing and table details, data grid, SQL workspace, table structure maintenance, execution history and query library, import/export, charts / offline report / ER diagram, Redis, Kafka, Nacos, environments and permissions, security and masking, the Database Assistant chat panel, AI tools, worksets, limits and FAQ. A customer-facing [docs/操作手册.md](docs/操作手册.md) is added and kept in sync with the help content.
- **No prompt tricks for plugin AI (2026-12-22)**: a new v2 public entry `db_help` answers capability and usage questions: no arguments returns the capability overview, current tool catalog and topic list; `topic` returns one topic; `query` matches keywords; an unknown topic returns an `UNKNOWN_TOPIC` validation receipt. It never touches a database or logs in. The `database-chat` preset persona is reduced to a minimal neutral sentence, the injected capability list is removed, and the tool policy only keeps an allowlist. The rule lives in `AGENTS.md` §6 and help content lives in `src/host/ai-help.ts`.
- **Chat panel extracted as `chat-kit` (2026-12-22)**: host tool policy, side sessions and preset hiding, the chat route, plus the client `createPluginChatClient` panel component and chat state now live in `src/chat-kit/`; the database plugin keeps only a thin adapter, and other plugins can migrate by following [docs/database-chat.md](docs/database-chat.md).
- **Database assistant understands connection folders (2026-12-22)**: the capability list, `db_status` and `TARGET_NOT_FOUND` guidance now explain folder semantics; `db_status.query` also matches folder paths (each target carries `folderPath`), so when a user asks for tables in "database a" but `a` is actually a folder, the assistant first locates the connections under that folder and then browses their databases and tables.
- **Single database plugin entry (2026-12-21)**: the workbench opens from the **数据库** button on the left of normal conversation inputs and from the host right-sidebar guide card **数据库**. The workbench rail's **AI** button opens the assistant panel, which uses the host native conversation composer (model selection, attachments and queue included) without the **数据库** entry button.
- **Right-sidebar database assistant (2026-12-21)**: the **AI** button on the workbench's right icon rail opens a Database Assistant chat panel. Its sessions use a dedicated `database-chat` preset whose model side exposes only database tools (no other plugin tools or working-directory context) and bypasses per-agent tool folding by plugins such as `dsh-tool-search`; chat sessions are created as side sessions, stay out of the left session list, and the preset is hidden from normal-session preset selectors. It includes model selection, starter prompts, New chat and session retention. See [docs/database-chat.md](docs/database-chat.md).
- **Import/export tools (2026-12-21)**: all seven SQL sources gain Run SQL file and Export SQL, and CSV import gains encoding/delimiter detection, precheck, failure recovery and Oracle-family batch inserts; the connection form's Import command and Import from other data sources were redesigned. See [docs/sql-script-dump.md](docs/sql-script-dump.md).
- **Read-only proof is fail-closed (2026-12-15)**: PostgreSQL `SELECT ... INTO <table>` and data-modifying CTEs now count as writes, so AI is denied on UAT/PVT/unset and under the connection read-only lock; base tables inside read-only CTEs now reach table-lock checks.
- **Table-lock coverage completed (2026-12-15)**: PostgreSQL `FROM` subqueries, SQLite reads and writes, and multi-target Oracle writes now reach table-lock checks; with any lock configured, a statement whose tables cannot be resolved is rejected instead of treated as a miss.
- **New connections default to unset**: AI stays read-only exactly like UAT/PVT until you explicitly pick SIT; imported `prod` and unknown labels also map to unset.
- **Theme follows the host**: semantic colors prefer the host `--dsw-alias-*` tokens, so host theme customization applies; standalone previews still fall back to the built-in palette.

- **AI tools use the v2 tool surface**: 17 tools (11 `db_*` public entries including the `db_help` help tool and the `db_memory` memory tool, plus six dedicated write entries).
- `GET /plugins/database/status` reports the registered tool names.
- The conversation result card renders `db_execute` and also recognizes the historical `database_execute_sql` name, so a card in an old conversation still appears.
- Table-level maintenance adds create, rename, truncate and drop entries; destructive actions require typing the target table name.
- CSV import maps headers to writable columns and commits in batches of at most 100 rows, one transaction per batch; it supports encoding/delimiter detection, pre-import checks and retry or save-remaining recovery.
- Grid multi-row delete is capped at 100 selected rows per request.
- The plugin registers itself as a workset data source, so a conversation can pin a connection and schema.
- MySQL `SYSTEM VIEW` objects now appear under tables; real views stay under views.
- Redis and Kafka query lists match the SQL query list, and both consoles can save a command without running it.
- Kafka consumer groups open their own detail tab, like topics.
- Connections start collapsed; going live no longer expands the tree.
- Adapted to dsh `0.2.2-rc.5`; the package no longer declares a DSH version gate.

## Features

| Source | Common tasks |
| --- | --- |
| MySQL / Oracle | Database/schema, table, column and structure browsing; query/object tabs, SQL batches, execution plans, grid maintenance and SQL knowledge analysis |
| OceanBase MySQL | MySQL-mode direct connection: catalog, query, paging, read-only EXPLAIN, plain DML and controlled grid edits. Structure maintenance is closed and live acceptance is `NOT_RUN`; see the [guide](docs/datasource/oceanbase-mysql.md) |
| SQL Server | Database/schema, table, column and structure browsing; SQL batches, execution plans, grid and structure maintenance; SQL authentication and NTLM. Live acceptance is `NOT_RUN`, see the [guide](docs/datasource/sqlserver.md) |
| Redis | DB/key browsing, types, TTL, values and a single-command console |
| Kafka | Topics/groups, partitions, watermarks, lag, message previews, bounded search and SIT publish/repair actions |
| Nacos 2.4.3 | Namespace, Group/Data ID search, configuration publishing/deletion, history/Diff, listeners, service/instance reads and instance enable/disable |
| OceanBase Oracle (candidate) | OB 3.2.3-series Oracle mode over a bundled JDBC bridge: catalog, query, EXPLAIN, plain DML and controlled grid edits. Requires an existing Java runtime; live acceptance is `NOT_RUN`, see the [guide](docs/datasource/oceanbase-oracle.md) |

SQL, Redis and Kafka share query, AI Query, history and knowledge entry points. Nacos reuses the connection shell, tabs, editors, lists and operation records through resource pages. It has no SQL/command document or knowledge library.

Nacos 2.4.3 supports configuration editing, history/diff, listeners and service instances. Instances can be taken offline or back online from the service detail page: the toggle changes `enabled`, never deletes, and ephemeral instances still follow client heartbeats. Human writes need a preview and confirmation in every environment; AI writes run directly on SIT, need a one-time human grant on UAT and are denied on PVT/unset. Normal previews preserve sensitive values; on SIT a plaintext-granted preview may edit sensitive fields and publish directly, while on UAT the preview stays redacted and publish grants once against the complete plaintext diff. Publishing checks YAML/JSON/Properties/XML/HTML and shows blocking inline errors in the themed diff; Text is explicitly unvalidated. XML/HTML SIT AI edits preserve protected source. See the [Nacos guide](docs/datasource/nacos.en.md).

### Discovery, results and relationships

- **Import from other data sources (Navicat / DBeaver / config files)**: choose a source from Import from other data sources when creating a connection. Config files can read local YAML / Properties / JSON files or select Data IDs from a Nacos group tree, parse MySQL / Oracle / single-node Redis / Kafka / Nacos candidates and preview them before batch offline registration (no passwords). Nacos MySQL / Oracle candidates can also prefill a single new-connection form; any password comes only from the selected config and nothing is saved or connected automatically.
- **Export all rows**: paged results can be fetched page by page and exported as CSV/JSON, capped at 50,000 rows and cancellable; hitting the cap marks the file and UI as truncated.
- **Run SQL file**: run a `.sql` file (≤ 8 MiB) from the SQL toolbar or the connection row menu; prechecks split DELIMITER (MySQL), PL/SQL blocks and SQL*Plus directives (Oracle), psql meta-commands and `COPY … FROM STDIN` (PostgreSQL), `GO` batches (SQL Server) and triggers (SQLite), and block writes on read-only connections or unclosed literals.
- **Export SQL**: dump structure and data for one table or a multi-table selection (tables only; no views, triggers, procedures or sequences), capped at 50,000 rows and 100 MiB with an explicit truncation marker in the file and UI; Oracle-family dumps use single-row `INSERT`s.
- **Import CSV**: writable tables accept encoding/delimiter auto-detection, a pre-import check (required, numeric, date, length), column mapping and a 5-row preview. Rows are inserted in 100-row batches, one transaction per batch; a failure keeps committed batches and offers retry-this-batch or save-remaining in the original encoding. Oracle and OceanBase Oracle use `INSERT ALL` (OB falls back to row-by-row inserts in the same transaction).
- **Read-only ER diagram**: MySQL / Oracle object pages show foreign-key relationships. When no foreign keys exist, conservative naming-based edges are drawn as dashed lines; at most 120 tables per view.
- **Charts and offline reports**: a chart tab (line/bar/pie, pure SVG) sits beside results and can export a single-file offline HTML report with no scripts or external links, showing at most 5,000 rows.

## Install

```sh
dsh plugin --profile web add https://github.com/zhuoxiaoshuai/dsh-database/releases/latest/download/dsh-db-suite.tgz
```

Restart `dsh web` afterwards. Node.js 24 or newer is required. The git repository does not ship `lib/`, so do not install from `github:`.

From a clone you can also pack it locally:

```sh
npm ci
npm pack
dsh plugin --profile web add ./dsh-db-suite-<version>.tgz
```

Replace `<version>` with the filename `npm pack` prints; it matches `package.json`.

To uninstall:

```sh
dsh plugin --profile web remove dsh-db-suite
```

Do not copy `cordis.patch.yml` into the profile by hand.

On Desktop, `dsh` is not on PATH. Open **DSH Terminal** from the tray and run:

```sh
dsh plugin --profile desktop add https://github.com/zhuoxiaoshuai/dsh-database/releases/latest/download/dsh-db-suite.tgz
```

It is the same plugin on a different profile. `--profile web` does not install into the desktop app.

The download URL above always resolves to the latest published release. The local pack filename is whatever `npm pack` prints and matches `package.json`. Verify the release package and the local source separately.

## Fastest 3 steps

1. **Open the tab.** Restart the profile you installed into and open the **Database** tab in the conversation's right sidebar.
2. **Add and test a connection.** Click **＋** beside **我的连接**, fill in the connection, click **测试连接**, then click **连接** (**保存并重连** when editing an existing connection).
3. **Run one statement or hand it to AI.** Pick a target and run one statement, or open **AI Query** and let the model work on the current document.

**测试连接** only validates the form; it does not save. After saving, the connection appears in the list immediately. See [First use](#first-use) for the full flow.

## First use

You need a database account that can log in. Each step ends with something you can see.

1. **Open the sidebar.** Restart the profile you installed into, then open the **Database** tab in the conversation's right sidebar.
2. **Add a connection.** Click **＋** beside **我的连接**, select a source, and fill in its address, credentials and database / Service Name / DB / brokers. Pick a permission explicitly: SIT, UAT or PVT. Leaving it unselected means **unset**, which keeps AI read-only.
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

Limits are 20 active or pending logical connections, six simultaneous setup/test tasks, and at most four background recovery tasks. Queries allow three per connection (two AI), and 16 globally (14 AI). On-demand catalog work allows one task per connection, up to the 20-connection ceiling; background catalog work is additionally capped at four tasks globally. Foreground demand is prioritized and connections rotate. Cancelled or timed-out native requests must finish or their Worker is recycled. Old generations invalidate queued catalog work and leave completed results as historical snapshots. Recovery never replays unknown writes. Imported/copied profiles default to offline; older files without desired state retain the existing reusable-login compatibility rules.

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
| AI Redis | Structured reads and `db_execute kind=redis` | Structured reads; `db_execute kind=redis` disabled | Structured reads; `db_execute kind=redis` disabled |
| Kafka reads | Allowed | Allowed | Allowed |
| Kafka writes | Human confirmation or AI tools; broker permissions still apply | Disabled | Disabled |

Grid edits and structured DDL are available on UAT after human preview and confirmation, still subject to database account privileges and the connection read-only lock; PVT/unset disable only these two operations.

**UAT/PVT/unset do not prevent human SQL or human Redis writes.** Use a read-only database account or Redis ACL to prohibit writes. AI SQL results on SIT return unredacted cells to the model; ordinary human queries do not automatically send their results to it. SIT also skips the sensitive-column rules below, including delivered result files: it is the only environment that bypasses redaction, and the environment tag is the only switch. The connection-level read-only lock blocks write paths only and does not change redaction: on a SIT connection with the read-only lock enabled, AI query results (including delivered result files) are still returned unredacted.

Each connection can define ordered sensitive-column rules in the **敏感列** section of its form: match a column name, optionally scoped by table and schema, with action `allow` (return as-is), `mask` (replace the cell with a mask object), or `omit` (drop the column). Precedence is `schema + table + column` > `table + column` > `column`, and the first rule at the highest matching level wins. Saved rules take effect on the next AI read without restart or reconnect. Built-in credential columns such as `password`, `token`, and `secret`, and any cell matching a credential pattern, are always masked outside SIT; an explicit `allow` cannot override that floor.

Each connection can also define table-level **data locks**: `readonly` lets AI read the table but not write it, `deny` blocks both; an optional schema scopes the rule, names compare case-insensitively, and `deny` wins when both match. Locks constrain AI only; human SQL, grid edits and structure maintenance still run under the database account. Batches are checked statement by statement, and any hit rejects the whole batch. Once any lock is configured, AI statements whose tables cannot be resolved are rejected instead of being treated as a miss; reads must resolve tables too.

**Table notes** add one line of business meaning per table (optionally scoped by schema). When AI inspects tables (`db_describe` / `db_list`), a table detail receipt carries `note`, and a table list receipt carries `notes` for matched tables only. Notes are context only and never affect permissions, locks or redaction.

Imported `dev`/`test` labels map to SIT, `staging` to UAT, and `prod` or any unknown label to **unset** (AI read-only; human SQL still runs under the account). New connections also start unset, so AI can write only after you explicitly pick SIT; connections registered by AI tools are always unset and reject a caller-supplied environment label. To require a human approval for every SIT AI write, enable `confirmSitWrites` in the plugin config (off by default). Passwords remain in memory during the current login by default. On Windows, optional **记住密码** encrypts them using current-user DPAPI. Passwords live only in Host memory or Windows DPAPI ciphertext and are never AI tool arguments; the same applies to CA private-key material. See [SECURITY.md](SECURITY.md).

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

`db_execute` runs up to 8 statements, 500 rows each. It is read-only on UAT/PVT and permits DML on SIT. The batch is checked before dispatch, runs in order, and stops at the first error. Earlier commits are not rolled back when a later statement fails.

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

The human command console can execute commands on SIT, UAT and PVT. AI `db_execute kind=redis` is SIT-only; other environments use structured read tools. `DSH_REDIS_COMMAND_BLACKLIST` is empty unless you set it; Redis ACL still applies.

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

**Surface.** 17 tools: `db_status`, `db_list`, `db_describe`, `db_read`, `db_execute`, `db_editor`, `db_history`, `db_templates`, `db_import`, `db_help` and `db_memory`, plus the dedicated `kafka_scan`, `kafka_produce`, `kafka_tombstone`, `kafka_create_topic`, `kafka_set_group_offsets` and `nacos_config_write`. `GET /plugins/database/status` reports the registered tool names.

`db_status` returns available targets with `connectionId` and `generation`, filtered by target/query/folder/environment/family; `topic` loads one usage section. When a family has exactly one live connection, ids can be omitted; writes and ambiguous targets require explicit selection. Use `db_list` for schemas, tables, keys, topics, groups, namespaces, configs and services; `db_describe` for object structure; `db_read` for content; `db_execute` for SQL (`command` parameter) and SIT-only Redis commands; `db_editor` to read the current SQL or open query tabs; `db_templates` for the read-only experience library; `db_import` to register connection hosts. Use catalog tools rather than querying `information_schema` or running `SHOW TABLES`.

Kafka `kafka_scan` takes `offsets`/`timestamp`, `kafka_produce` accepts a single `value` or a `messages` batch (1–10), and `kafka_create_topic` / `kafka_set_group_offsets` are SIT-only. Nacos reads go through `db_list` / `db_describe` / `db_read` (`kind=namespace|config|config_version|service`; `db_read` accepts `unmask:true` to request plaintext on SIT/UAT); `nacos_config_write` handles SIT-direct / UAT-granted preview, publish, delete and instance online/offline with a preview token and MD5. See the [Kafka guide](docs/datasource/kafka.en.md) and [Nacos guide](docs/datasource/nacos.en.md) for limits and confirmation rules.

AI single-statement SQL results that reach 500 rows or exceed 64 KiB are written in full to `.dsh/database-results/` under the session workspace (CSV). The receipt keeps only a summary, row count, and relative path; the model can read the file with its read tools. The directory retains the 20 most recent result files and removes the oldest when a new one is written. Results below the threshold remain inline. If writing fails (for example, the host exposes no filesystem or the sandbox rejects the write), the query still succeeds and falls back to the inline truncated result with a warning. Override the row threshold with the `resultFileMaxRows` plugin setting, or disable delivery with `resultFilesEnabled=false`.

<details>
<summary>Expand tool reference</summary>

| Tool | Notes |
| --- | --- |
| `db_status` | List targets and capabilities; optional `topic` returns one usage section |
| `db_list` | List schemas/tables/keys/topics/groups/namespaces/configs/services; supports `search`, `offset`/`cursor`, `refresh`, `target:"auto"` |
| `db_describe` | Object structure/details; SQL `detail`=`full`/`keys`/`indexes`/`definition`/`storage`/`types` |
| `db_read` | Read content: table rows, Redis keys, Kafka messages, Nacos configs |
| `db_execute` | Execute SQL via `command` (multi-statement, first error stops) or SIT-only Redis command (`kind=redis`); UAT/PVT read-only |
| `db_editor` | Read current SQL (`scope=current`) or open query tabs (`scope=tabs`); never executes |
| `db_history` | Read execution history/verdicts by `taskId` or `executionId` |
| `db_templates` | Read-only experience library: `libraries`/`search`/`get`/`cluster` |
| `db_import` | Register connection hosts without validating or storing passwords |
| `db_help` `db_memory` | Built-in capability help and per-assistant long-term memory; no database access |
| `kafka_scan` `kafka_produce` `kafka_tombstone` | Bounded cross-partition scan; SIT publish (single/batch) and compacted-topic tombstone |
| `kafka_create_topic` `kafka_set_group_offsets` | SIT test-topic creation and inactive-group offset adjustment |
| `nacos_config_write` | SIT-direct / UAT-granted config preview, publish, delete, instance online/offline and plaintext preview with preview token and MD5 |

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

## Development

Use Node.js 24 or newer. Install dependencies, then run the checks from the repository directory:

```sh
npm ci
npm run check
npm run test:package-closure
```

Building the OceanBase bridge additionally requires a JDK (21 in CI) and Maven. `npm run build` reuses `jdbc/target/` when it is newer than `jdbc/pom.xml` and `jdbc/src`, and resolves Maven artifacts from `artifacts/maven/`. A clean clone has no `jdbc/target/`, so the first build runs Maven. The build that `npm test` runs is optional: without a JDK/Maven it skips the OceanBase bridge tests and prints why, while everything else still runs. Run `npm run build:ob-jdbc` and `npm run test:ob` explicitly when you need that coverage.

`check` runs Host/client type checking, unit tests and builds. Package closure separately checks shipped runtime files. Run browser and live-source acceptance separately:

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

Current drivers: mysql2 3.24.4, oracledb 7.0.1, redis 6.2.1 and kafkajs 2.2.4. Historical validation includes Harness `0.1.2-rc.1`, `0.1.7-rc.2` and `0.2.0-rc.2`; the latest verified host is `0.3.0-rc.1` (2026-12-15, disposable Web profile startup and sidebar smoke PASS). It also includes MySQL 8.4/8.0.32, Oracle Free 23/19c Service, Redis 8.10.2 and test Kafka instances. These records do not automatically cover later source changes or every authentication combination.

| Record | Coverage and limits |
| --- | --- |
| [DSH 0.3.0-rc.1 smoke (2026-12-15)](docs/compatibility.md) | Disposable profile install; Host, Loader, authentication admission, sidebar mount, status and connection APIs, execution list pass. Real databases, real model calls and the Desktop window remain `NOT_RUN` |
| [Execution-boundary repair (2026-10-05)](docs/plans/execution-boundary-implementation.md) | Records passing type checks, 768 unit tests at that time, controlled browser checks, build and package closure. Final four-source live reruns, Oracle 19c/SID, installed Desktop and real model calls remain `NOT_RUN` |
| [Kafka repair extension (2026-10-04–05)](docs/plans/kafka-repair-implementation.md) | Controlled regressions and stage-specific isolated broker runs; final-code live rerun and installed/model acceptance remain `NOT_RUN` |
| [Historical installation/source acceptance](docs/data-source-foundation-progress.md) | Consult for the versions, environments and scope tested at that time |

These are dated records. Evidence grouped by DSH version, Node, UI and startup result is in [Compatibility evidence](docs/compatibility.md); this table does not repeat it. Installation is deliberately not version-gated: when your host is outside the verified set, treat the latest row in `docs/compatibility.md` as the contract and run `npm run test:host` before upgrading.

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
