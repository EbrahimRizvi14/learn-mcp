import { McpServer, type AuthInfo, type McpRequestContext } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { createAuth, type AuthEnvironment } from "./auth.ts";
import { registerAdminTools } from "./admin-tools.ts";
import { registerCompanySettingsTools } from "./company-settings.ts";
import { registerOrderTools } from "./order-tools.ts";
import { registerRetrievalTools } from "./retrieval-tools.ts";
import { registerSalesTools } from "./sales.ts";
import { parseTenantContext, resolveTenant } from "./tenant.ts";
import { lookupTenantTier, routeTenant, type TenantDatabaseEnvironment } from "./tenant-router.ts";

interface WorkerEnvironment extends AuthEnvironment, TenantDatabaseEnvironment {
	SETTINGS_CACHE?: KVNamespace;
	AI?: Ai;
	TEST_EMBEDDER?: string;
	RETRIEVAL_THRESHOLD?: string;
}

const acceptInvitationPath = "/accept-invitation";

const signInPage = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Sign in to Stockroom</title>
<h1>Sign in to Stockroom</h1>
<form id="form">
  <label>Email <input name="email" type="email" autocomplete="username" required></label>
  <label>Password <input name="password" type="password" autocomplete="current-password" minlength="12" required></label>
  <label>Name for a new account <input name="name" autocomplete="name"></label>
  <button type="submit">Continue</button>
</form><p id="status" role="status"></p>
<script>
const form = document.querySelector("#form");
const status = document.querySelector("#status");
function getOAuthQuery() {
  const params = new URLSearchParams(location.search);
  const signedNames = new Set(params.getAll("ba_param"));
  const signedParams = new URLSearchParams();
  for (const [key, value] of params) {
    if (key === "sig" || key === "ba_param" || signedNames.has(key)) {
      signedParams.append(key, value);
    }
  }
  return signedParams.toString();
}
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(form));
  const isNew = typeof values.name === "string" && values.name.trim() !== "";
  const endpoint = isNew ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email";
  const response = await fetch(endpoint, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(isNew
      ? { email: values.email, password: values.password, name: values.name }
      : { email: values.email, password: values.password })
  });
  if (!response.ok) {
    status.textContent = "Sign-in failed. Check your details and try again.";
    return;
  }
  const oauthQuery = getOAuthQuery();
  if (!oauthQuery) {
    status.textContent = "Signed in. Return to your MCP client to continue.";
    return;
  }
  const continuation = await fetch("/api/auth/oauth2/continue", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ oauth_query: oauthQuery, created: isNew })
  });
  const result = await continuation.json();
  if (!continuation.ok || typeof result.url !== "string") {
    status.textContent = "Sign-in succeeded, but authorization could not continue.";
    return;
  }
  location.assign(result.url);
});
</script></html>`;

const consentPage = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Authorize Stockroom</title>
<h1>Authorize this connection?</h1>
<p id="details"></p>
<label id="company-field" hidden>Company for this connection
  <select id="company"><option value="">Choose a company</option></select>
</label>
<button id="accept" type="button" disabled>Allow</button>
<button id="deny" type="button">Deny</button>
<p id="status" role="status"></p>
<script>
const query = new URLSearchParams(location.search);
const status = document.querySelector("#status");
const acceptButton = document.querySelector("#accept");
const denyButton = document.querySelector("#deny");
const companyField = document.querySelector("#company-field");
const companySelect = document.querySelector("#company");
let companies = [];
function getOAuthQuery() {
  const params = new URLSearchParams(location.search);
  const signedNames = new Set(params.getAll("ba_param"));
  const signedParams = new URLSearchParams();
  for (const [key, value] of params) {
    if (key === "sig" || key === "ba_param" || signedNames.has(key)) {
      signedParams.append(key, value);
    }
  }
  return signedParams.toString();
}
const oauthQuery = getOAuthQuery();
document.querySelector("#details").textContent =
  "Client " + (query.get("client_id") || "unknown") + " requests: " +
  (query.get("scope") || "no named scopes");
async function loadCompanies() {
  const response = await fetch("/api/auth/organization/list", { credentials: "same-origin" });
  if (!response.ok) throw new Error("Could not load your companies. Sign in again and retry.");
  const result = await response.json();
  if (!Array.isArray(result) || result.some((company) =>
    !company || typeof company.id !== "string" || typeof company.name !== "string")) {
    throw new Error("The company list had an unexpected format.");
  }
  companies = result;
  for (const company of companies) {
    const option = document.createElement("option");
    option.value = company.id;
    option.textContent = company.name;
    companySelect.append(option);
  }
  if (companies.length > 1) {
    companyField.hidden = false;
  } else if (companies.length === 1) {
    companySelect.value = companies[0].id;
  }
  acceptButton.disabled = false;
  denyButton.disabled = false;
}
async function submit(accept) {
  const response = await fetch("/api/auth/oauth2/consent", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ accept, oauth_query: oauthQuery })
  });
  const result = await response.json();
  if (!response.ok || typeof result.url !== "string") {
    status.textContent = "The authorization request could not be completed.";
    return;
  }
  location.assign(result.url);
}
acceptButton.addEventListener("click", async () => {
  if (companies.length > 1 && !companySelect.value) {
    status.textContent = "Choose the company this connection will represent.";
    return;
  }
  if (companySelect.value) {
    const selected = await fetch("/api/auth/organization/set-active", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ organizationId: companySelect.value })
    });
    if (!selected.ok) {
      status.textContent = "That company could not be selected. Refresh and try again.";
      return;
    }
  }
  await submit(true);
});
denyButton.addEventListener("click", () => submit(false));
loadCompanies().catch((error) => {
  status.textContent = error instanceof Error ? error.message : "Could not load your companies.";
});
</script></html>`;

const acceptInvitationPage = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Accept invitation</title>
<h1>Accept company invitation</h1>
<p id="status" role="status"></p>
<p id="details"></p>
<button id="accept" type="button">Accept</button>
<button id="deny" type="button">Decline</button>
<script>
const query = new URLSearchParams(location.search);
const id = query.get("id");
document.querySelector("#details").textContent =
  "Invitation " + (id ? id.slice(0, 8) + "…" : "unknown");
async function submit(accept) {
  if (!accept) { document.querySelector("#status").textContent = "Declined."; return; }
  const response = await fetch("${acceptInvitationPath}", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, email: query.get("email") })
  });
  if (response.ok) {
    document.querySelector("#status").textContent = "Accepted! You can now close this page and connect your MCP client.";
  } else {
    const body = await response.text();
    let msg = "Failed";
    try { const j = JSON.parse(body); msg = j.message || msg; } catch {}
    document.querySelector("#status").textContent = msg.slice(0, 200);
  }
}
document.querySelector("#accept").addEventListener("click", () => submit(true));
document.querySelector("#deny").addEventListener("click", () => submit(false));
</script></html>`;

function createServer(context: McpRequestContext): McpServer {
	const tenant = parseTenantContext(context.authInfo?.extra?.tenant);
	const server = new McpServer({
		name: "learn-mcp-step-09",
		version: "1.0.0",
	});
	// One route per request: the first tool that needs a database resolves it, and
	// every later call in the same request reuses the answer.
	let connectionString: Promise<string> | undefined;
	const getConnectionString = (): Promise<string> => {
		connectionString ??= routeTenant(env, tenant);
		return connectionString;
	};

	registerSalesTools(server, getConnectionString, tenant);
	registerOrderTools(server, getConnectionString, tenant);
	registerAdminTools(server, env.AUTH_DB, tenant, env.BETTER_AUTH_URL);
	registerCompanySettingsTools(server, getConnectionString, env.SETTINGS_CACHE, tenant);
	registerRetrievalTools(
		server,
		getConnectionString,
		tenant,
		env.AI,
		env.TEST_EMBEDDER ?? "off",
		env.RETRIEVAL_THRESHOLD,
	);
	return server;
}

export const mcpHandler = createMcpHandler(createServer, {
	route: "/mcp",
	responseMode: "json",
	legacy: "reject",
});

async function acceptInvitation(request: Request, env: WorkerEnvironment): Promise<Response> {
	try {
		const { id, email } = (await request.json()) as { id?: string; email?: string };
		if (!id || !email) {
			return new Response(JSON.stringify({ message: "Invitation ID and email are required." }), {
				status: 400,
				headers: { "content-type": "application/json" },
			});
		}

		// Check the signed-in user's session via the auth handler
		const auth = createAuth(env);
		const sessionResult = await auth.api.getSession({ headers: request.headers });
		if (!sessionResult?.user) {
			return new Response(JSON.stringify({ message: "Sign in first to accept an invitation." }), {
				status: 401,
				headers: { "content-type": "application/json" },
			});
		}

		// Fetch the invitation
		const invitation = await env.AUTH_DB.prepare(
			"SELECT id, organizationId, email, role, status, expiresAt FROM invitation WHERE id = ? LIMIT 1",
		)
			.bind(id)
			.first<{
				id: string;
				organizationId: string;
				email: string;
				role: string;
				status: string;
				expiresAt: number;
			}>();

		if (!invitation) {
			return new Response(JSON.stringify({ message: "Invitation not found." }), {
				status: 404,
				headers: { "content-type": "application/json" },
			});
		}

		if (invitation.status !== "pending") {
			return new Response(JSON.stringify({ message: "This invitation is no longer pending." }), {
				status: 400,
				headers: { "content-type": "application/json" },
			});
		}

		if (invitation.expiresAt < Date.now()) {
			return new Response(JSON.stringify({ message: "This invitation has expired." }), {
				status: 400,
				headers: { "content-type": "application/json" },
			});
		}

		// Check the signed-in user's email matches the invitation
		if (sessionResult.user.email !== invitation.email) {
			return new Response(
				JSON.stringify({
					message:
						"This invitation was sent to a different email address. Sign in with the invited email.",
				}),
				{ status: 403, headers: { "content-type": "application/json" } },
			);
		}

		// Check the user is not already a member
		const existing = await env.AUTH_DB.prepare(
			"SELECT 1 FROM member WHERE organizationId = ? AND userId = ? LIMIT 1",
		)
			.bind(invitation.organizationId, sessionResult.user.id)
			.first();

		if (existing) {
			return new Response(
				JSON.stringify({ message: "You are already a member of this company." }),
				{
					status: 400,
					headers: { "content-type": "application/json" },
				},
			);
		}

		// Create the member record and mark invitation accepted in a batch
		const memberId = crypto.randomUUID();
		const now = Date.now();
		await env.AUTH_DB.batch([
			env.AUTH_DB.prepare(
				"INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
			).bind(memberId, invitation.organizationId, sessionResult.user.id, invitation.role, now),
			env.AUTH_DB.prepare("UPDATE invitation SET status = 'accepted' WHERE id = ?").bind(id),
		]);

		return new Response(JSON.stringify({ success: true, message: "Invitation accepted." }), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	} catch (error) {
		return new Response(
			JSON.stringify({ message: error instanceof Error ? error.message : "Unexpected error." }),
			{ status: 500, headers: { "content-type": "application/json" } },
		);
	}
}

export default {
	fetch(request, env) {
		const path = new URL(request.url).pathname;
		if (path === "/sign-in") {
			return new Response(signInPage, {
				headers: {
					"content-type": "text/html; charset=utf-8",
					"cache-control": "no-store",
					"content-security-policy":
						"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
					"x-content-type-options": "nosniff",
				},
			});
		}
		if (path === "/consent") {
			return new Response(consentPage, {
				headers: {
					"content-type": "text/html; charset=utf-8",
					"cache-control": "no-store",
					"content-security-policy":
						"default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
					"x-content-type-options": "nosniff",
				},
			});
		}
		if (path === acceptInvitationPath) {
			if (request.method === "POST") {
				return acceptInvitation(request, env);
			}
			return new Response(acceptInvitationPage, {
				headers: {
					"content-type": "text/html; charset=utf-8",
					"cache-control": "no-store",
					"content-security-policy":
						"default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
					"x-content-type-options": "nosniff",
				},
			});
		}
		if (path === "/mcp") {
			const auth = createAuth(env);
			const authenticatedHandler = requireMcpAuth(
				auth,
				async (authenticatedRequest, claims) => {
					// One tenant context per request: membership, role and tier are read
					// fresh, so a removed member or a demoted admin loses access on the
					// next call even though the access token is still valid.
					const tenant = await resolveTenant(env.AUTH_DB, claims, (orgId) =>
						lookupTenantTier(env, orgId),
					);
					if (tenant === null) {
						return new Response("The token does not identify an active company membership.", {
							status: 403,
							headers: { "cache-control": "no-store" },
						});
					}

					const authorization = authenticatedRequest.headers.get("authorization");
					const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
					if (!token) {
						return new Response("A bearer access token is required.", { status: 401 });
					}

					const scopes =
						typeof claims.scope === "string" ? claims.scope.split(/\s+/).filter(Boolean) : [];
					const authInfo: AuthInfo = {
						token,
						clientId: String(claims.azp),
						scopes,
						...(typeof claims.exp === "number" ? { expiresAt: claims.exp } : {}),
						resource: new URL(env.MCP_RESOURCE_URL),
						extra: { tenant },
					};
					return mcpHandler.fetch(authenticatedRequest, { authInfo });
				},
				{
					resource: env.MCP_RESOURCE_URL,
					requiredScopes: ["mcp:read"],
				},
			);
			return authenticatedHandler(request);
		}

		if (
			path.startsWith("/api/auth/") ||
			path.startsWith("/oauth2/") ||
			path.startsWith("/.well-known/") ||
			path === "/jwks"
		) {
			return createAuth(env).handler(request);
		}

		return new Response("Not found.", { status: 404 });
	},
} satisfies ExportedHandler<WorkerEnvironment>;
