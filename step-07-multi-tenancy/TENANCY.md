# Tenancy decision record

**Status:** accepted for Step 7. Code that implements it comes after this record, commit by commit.

## The situation

Stockroom serves many customer companies from one deployment. Two kinds of customer matter in this step:

- **Shared plan:** many small distributors and retailers. They need the product to be cheap to run and to get every fix at once.
- **Enterprise:** one large retailer that has written it into its contract that its data must live in a database of its own. It also wants its own sign-in.

A single leak between two companies ends Stockroom's business, so the design has to make isolation the default, not something each tool remembers to do.

## The three isolation models

|                         | Shared schema with row-level security                                                                                                           | Schema per tenant                                                                                 | Database (or Neon project) per tenant                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| **How it works**        | Every table carries `org_id`; PostgreSQL row-level security (RLS) filters rows by the company set on the connection for the transaction.        | Each company gets its own PostgreSQL schema with its own copy of every table.                     | Each company gets its own database (a separate Neon database, or a whole Neon project) with the same schema. |
| **Isolation**           | Strong at the database layer, provided every query runs inside `forTenant` and RLS is forced. A query that bypasses the setting sees nothing.   | Strong until a query reaches across schemas by name; search paths and migrations become the risk. | Strongest: credentials, backups, connection limits and usage are separate.                                   |
| **Cost**                | One database and one connection pool for everyone. Cheapest.                                                                                    | One database, but the catalog grows with every tenant and every table.                            | One database (or project) and one pool per tenant. The enterprise tier pays for it.                          |
| **Migrations**          | One migration run for all shared companies.                                                                                                     | One migration run per schema: hundreds of steps, with drift between them.                         | One migration run per database. Needs a script that reaches every tenant database.                           |
| **Noisy neighbours**    | Real risk: one company's heavy query shares the pool and the CPU. Mitigated with per-company limits and, if needed, a move to a dedicated tier. | Shares one database, so it shares the same limits.                                                | Removed by construction, at a price.                                                                         |
| **Backups and restore** | One backup for everyone; restoring one company means restoring and filtering, or point-in-time plus a careful export.                           | One database to back up; restore per schema is manual.                                            | Per-tenant restore and retention, which is what enterprise contracts ask for.                                |
| **Compliance**          | Good for most customers; hard to promise physical separation.                                                                                   | Better than shared tables on paper, same physical database underneath.                            | Easiest to evidence: the customer's data is in its own database.                                             |
| **Fit for Stockroom**   | Default for the shared plan.                                                                                                                    | Not used: the migration and cross-schema risk outweighs the isolation it appears to add.          | Used for the enterprise tier only.                                                                           |

## Decision

Use **shared tables with forced row-level security as the default**, and a **dedicated Neon database behind the tenant router for the enterprise tier**. Do not use schema per tenant.

Reasons:

1. Most companies are small. Shared tables and one connection pool keep the product affordable and every fix ships once.
2. The enterprise requirement is physical separation, and a dedicated database is the honest way to meet it. A schema is not a separate database.
3. The choice is per customer, not per product: the tenant router hides it, so tools never branch on tier.
4. RLS is already enforced in step 6 and has a test matrix. The step builds on that rather than adding a second isolation mechanism.

## How the server enforces it

### One tenant context per request

The company comes **only** from the verified access token, chosen when the user connected. No tool, resource or prompt accepts an `org_id` or `user_id` argument, and there is no "switch company" tool.

On every request the server:

1. Verifies the token (Better Auth's MCP handler).
2. Reads `sub` (user) and `orgId` (company) from its claims.
3. Re-reads the membership row in D1 (`member`) for that user and company, and takes the **current** role from the database. A removed member or a demoted admin loses access on the next call, even though the token has not expired.
4. Reads the company's tier from the `tenants` table, defaulting to `shared` when there is no row (companies created by signing in start on the shared plan).
5. Passes `{ orgId, userId, role, tier }` to the MCP server, which gives it to every handler.

Two decisions follow from this:

- **Membership decides data; role decides actions.** The router sends a call to the company's database only if the caller is still a member. Admin-only tools check `role` from the same fresh read.
- **A token speaks for one company for its whole life.** A user in two companies reconnects and picks the other company; `list_my_companies` explains that. No tool changes the company behind a token.

### The router

`routeTenant(env, ctx)` is the only place that turns a tenant into a connection string:

- `shared` → the shared `HYPERDRIVE` binding, and every query runs through `forTenant`, which opens a transaction, calls `set_config('app.tenant_id', $1, true)` with the company from the token, and commits.
- `enterprise` → the `database_binding` named on the company's `tenants` row (for example `HYPERDRIVE_ENTERPRISE`), with the same `forTenant` transaction containing the same company setting.

Rules for the router:

- **Fail closed.** If an enterprise company's binding is missing from the Worker environment (a new enterprise company added before the deploy that binds its database), calls fail with a clear "database not available for this company" error and touch no database. They never fall back to the shared tables.
- **Tools never see the tier.** They receive a function that returns a connection string, exactly as in step 6.
- **Every database has the same schema.** `db/migrations` runs against the shared database and every dedicated database, through one script, so a migration cannot reach one tier and miss the other.

### Where the `tenants` table lives

In the **shared Neon database**. It holds routing metadata, not business records: `org_id` (primary key), `tier` (`shared` or `enterprise`), `database_binding` (a binding name, never a connection string or a password), and timestamps.

RLS is enabled and forced on it with the same policy as every business table, so a company can read only its own routing row. The router reads that row inside a `forTenant` transaction on the shared database, before it opens the tool's transaction on the right database. That costs one small query per enterprise call and keeps the routing table under the same rules as everything else. Enterprise rows are written by the owner role (a migration or an operations script), never by a tool.

Why not keep routing in D1 with the auth data? Because the migration runner has to enumerate every dedicated database, and it already connects to the shared database with the owner role. One source of routing truth, reachable by both the Worker and the migration script, is simpler than two.

### Keys, objects, messages, runs and events

Names that leave a request must start with the company:

- KV keys: `tenantKey(ctx, "settings")` → `org:<orgId>:settings` (and `org:<orgId>:user:<userId>:...` for user state).
- Durable Object names (from step 11): `tenantObjectName(ctx, userId)` → `org:<orgId>:user:<userId>`, built from verified IDs, never tool input.
- Queue messages, Workflow params, Tasks and Events (steps 12 to 15): a `TenantEnvelope` of `{ orgId, userId, requestId }`. The handler re-checks membership and role before acting, because background work can run long after the request that started it.

Anything whose result depends on the caller is returned with `cacheScope: "private"`, so a cache never hands one company's answer to another.

### Settings cache

Company settings live in Neon with RLS and are cached in Workers KV under `org:<orgId>:settings`. Updates write the row, then clear the key. The cache holds display settings only; anything that decides access stays in the database, read fresh.

### Logs and errors

- Log the error's name, message and code, never a connection string, a password, a token or row data.
- A "not found" is identical whether the row does not exist or belongs to another company, so an attacker cannot use the difference to confirm IDs.
- No log line needs another company's data to diagnose a problem.

## Where this server touches company data

| Place                      | Data                                          | Tenant context today                       | What changes in this step                                                    |
| -------------------------- | --------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------- |
| `src/index.ts` `/mcp`      | Verified claims                               | Reads `orgId`/`sub`, checks D1 membership  | Resolve `{ orgId, userId, role, tier }` once; reject non-members with 403    |
| `src/tenant.ts`            | Membership and role                           | D1 query per request                       | Add tier, helpers and `TenantEnvelope`; keep the fresh membership check      |
| `src/sales.ts`             | Sales tables in Neon                          | `forTenant` + `org_id` filters             | Receive the router's connection string; no other change                      |
| `src/order-tools.ts`       | Orders, customers, products; creates an order | `forTenant` + `org_id` filters and inserts | Same: routed connection, no tier knowledge                                   |
| `src/admin-tools.ts`       | D1 `member`/`user`                            | Admin check on the fresh role              | Company member tools (`list_my_companies`, `invite_member`, `remove_member`) |
| New company settings tools | `company_settings` in Neon, cache in KV       | None yet                                   | RLS row plus `org:<orgId>:settings` cache, cleared on update                 |
| New tenant router          | `tenants` in Neon, `env` bindings             | None yet                                   | The only place tier becomes a database                                       |
| Workers KV (new namespace) | Settings cache                                | None yet                                   | Tenant-scoped keys only; no shared keys                                      |
| Errors and logs            | Diagnostics                                   | No row data, no secrets                    | Keep it that way as new tools are added                                      |

`src/notes.ts`, `src/resources.ts` and `src/prompts.ts` are leftovers from steps 2 to 4; step 5 replaced the KV notes with sales data and the running server no longer registers them. This step does not bring them back, so the cross-tenant suite tests the tools, the KV settings cache and the resources/prompts the server actually exposes. If a later step re-introduces notes (step 9's widgets or step 10's skills), the same tenant helpers apply.

## Enterprise tier

- A second Neon database in the same Neon project (the Free plan allows it), with the same migrations applied by the shared migration script.
- Its own Hyperdrive config with query caching **off**, because the connection string and the pooled connection carry the company setting; a cache that answered before the setting was applied could return another company's rows.
- Its own connector role (`NOBYPASSRLS`) and password, never the owner role.
- The Worker holds no connection string: only the Hyperdrive binding does. The migration script uses the owner connection string from a git-ignored file.
- On the enterprise company's `tenants` row, `database_binding` names the Worker binding (for example `HYPERDRIVE_ENTERPRISE`). Adding another enterprise company means a new binding and a new row; until the deploy that binds it exists, the router refuses its calls.

## Invitations and sign-in

- `list_my_companies` returns the caller's companies and tells them to reconnect to work in another one. A token never changes company.
- `invite_member` and `remove_member` are admin-only and re-check the caller's role when they run. The Better Auth organization endpoints expect a signed-in browser session, so the tools write through Better Auth's database adapter inside the tenant context and check the admin role themselves.
- **Known limit:** the server sends no email. An invitation is accepted on a signed-in page of the server, and only when the signed-in account's email equals the invitation's email. The bootcamp's sign-up does not verify that the user owns the mailbox, so this is a demo-level control; a production server would require email verification (or SSO) before accepting.
- Per-company SSO (optional in this step) links an OIDC provider to an organization. A user who belongs to two companies still picks the company at connect time; the provider decides how they sign in, not which company the token speaks for.

## How this will be proved

`test/tenancy/` (Vitest, run by `npm test`) plus the real-database isolation script:

- Company A guesses company B's order IDs → the same "not found" as a missing order.
- Company A tries company B's KV settings key and note/resource URIs → nothing, or the same not-found answer.
- A tool query with its `WHERE` clause removed, run as the connector → RLS returns zero rows, not company B's.
- Company A asks for a company it does not belong to → refused, because a token cannot switch and tool arguments cannot name a company.
- A member removed mid-session → the next call is refused, although the token has not expired.
- A demoted admin calls an admin tool → refused on the next call.
- An enterprise company's call reaches the dedicated database and never the shared tables; a missing binding fails closed.
- `db:check-security`, `db:check-queries` and `db:test-isolation` keep passing on the new schema.

Results so far:

- **Prompt 3, one tenant context per request (done).** `src/tenant.ts` resolves `{ orgId, userId, role, tier }` once per request; the membership and role are read from D1 on every call, an unknown role fails closed, and `tenantKey`, `tenantObjectName`, `TenantEnvelope` and their tests are in place. `test/tenancy.test.ts` covers a removed member, a demoted admin, a role the server does not understand, a token for another company and a tool argument that names a company. The current suite has 32 passing tests.
- **Prompt 4, shared and dedicated routing (code done, resources partly manual).** `db/migrations/004_tenants.sql` adds the routing table with forced RLS and a read-only connector grant. `src/tenant-router.ts` reads a company's route inside a tenant transaction on the shared database, sends shared companies straight to `HYPERDRIVE`, and fails closed when an enterprise company's binding is missing. `scripts/migrate-all.mjs` runs the same numbered migrations on the shared database and every enterprise database. `db:check-security`, `db:check-queries` and `db:test-isolation` pass with the new table, and the router's own fail-closed and tier-switch cases are tested.
- **Enterprise database (created).** A Neon branch `step-07-enterprise` was cloned from `step-07`, its connector role got a password of its own, the schema is present and RLS returns zero rows with no company set. Its owner URL and connector URL are in the git-ignored `.dev.vars` as `ENTERPRISE_DATABASE_URLS` and `HYPERDRIVE_ENTERPRISE_LOCAL_CONNECTION_STRING`.
- **Prompt 5, company settings, members and switching (code done, live acceptance check pending).** `db/migrations/005_company_settings.sql` adds the settings table with RLS. `src/company-settings.ts` provides `get_company_settings` (KV-cached) and admin-only `update_company_settings` (clears cache). `list_my_companies`, `invite_member` (creates an invitation in D1) and `remove_member` (by email) are registered. The invite response now includes an acceptance URL, and the page posts to the route the Worker handles. Acceptance still needs a browser check with a signed-in invitee; email ownership is not verified because this demo sends no email.
- **Company selection during OAuth (code done, live check pending).** The consent page lists the user's companies and requires a choice when there is more than one. It sets Better Auth's active organization before issuing the token, and the OAuth `clientReference` carries that selected company into the token claim.
- **Prompt 7, cross-tenant isolation tests (done).** `test/tenancy/isolation.test.ts` proves D1-level member separation (Company A's members are invisible to Company B queries, invitations are scoped by `organizationId`, and `remove_member` only deletes from the caller's org), user membership across two companies, and handler-level access control. The suite runs with `npm test` (32 tests, 3 files). The local PostgreSQL scripts were not rerun in this check.
- **Local verification.** `npm run typecheck` and `npm run build` pass. Vitest passes all 32 tests; Cloudflare's test plugin prints a Windows sandbox static-analysis warning, but the tests complete successfully.

## Open items

- The dedicated company's Hyperdrive config is created by hand (the request holds a password, so the learner runs `cf hyperdrive create`), and its ID goes into `HYPERDRIVE_ENTERPRISE_ID`. The shared `HYPERDRIVE_ID` in `.dev.vars` is still Step 6's temporary one and must be replaced by the Step 7 config before deploy.
- The `tenants` row for the dedicated company is inserted after its binding exists.
- Set `PUBLIC_WORKER_URL` in `.dev.vars` to this Worker’s public HTTPS origin before deployment; the auth base URL and MCP resource URL are derived from it.
- The sign-up flow does not verify email ownership. Invitation acceptance currently checks that the signed-in address matches the invitation; add a verification provider before treating this as production-ready.
- The settings KV cache needs a real KV namespace (`SETTINGS_CACHE_ID` in `.dev.vars` / `SETTINGS_CACHE` binding in config). The deploy preflight now requires its ID along with the shared and dedicated Hyperdrive IDs and public Worker URL.
- Prompt 6 (SSO, optional) remains to build after prompt 7.
