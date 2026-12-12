import { McpServer, type AuthInfo, type McpRequestContext } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { createAuth, type AuthEnvironment } from "./auth.ts";
import { registerAdminTools } from "./admin-tools.ts";
import { registerOrderTools } from "./order-tools.ts";
import { registerSalesTools } from "./sales.ts";
import { parseTenantContext, resolveTenant } from "./tenant.ts";

interface WorkerEnvironment extends AuthEnvironment {
	HYPERDRIVE?: Hyperdrive;
}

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
  const oauthQuery = new URLSearchParams(location.search).get("oauth_query");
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
<button id="accept" type="button">Allow</button>
<button id="deny" type="button">Deny</button>
<p id="status" role="status"></p>
<script>
const query = new URLSearchParams(location.search);
const oauthQuery = query.get("oauth_query");
document.querySelector("#details").textContent =
  "Client " + (query.get("client_id") || "unknown") + " requests: " +
  (query.get("scope") || "no named scopes");
async function submit(accept) {
  const response = await fetch("/api/auth/oauth2/consent", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ accept, oauth_query: oauthQuery })
  });
  const result = await response.json();
  if (!response.ok || typeof result.url !== "string") {
    document.querySelector("#status").textContent = "The authorization request could not be completed.";
    return;
  }
  location.assign(result.url);
}
document.querySelector("#accept").addEventListener("click", () => submit(true));
document.querySelector("#deny").addEventListener("click", () => submit(false));
</script></html>`;

function createServer(context: McpRequestContext): McpServer {
	const tenant = parseTenantContext(context.authInfo?.extra?.tenant);
	const server = new McpServer({
		name: "learn-mcp-step-06",
		version: "1.0.0",
	});
	const getConnectionString = () => {
		if (!env.HYPERDRIVE) {
			throw new Error("Hyperdrive is not configured. Set HYPERDRIVE_ID before using sales tools.");
		}
		return env.HYPERDRIVE.connectionString;
	};

	registerSalesTools(server, getConnectionString, tenant);
	registerOrderTools(server, getConnectionString, tenant);
	registerAdminTools(server, env.AUTH_DB, tenant);
	return server;
}

export const mcpHandler = createMcpHandler(createServer, {
	route: "/mcp",
	responseMode: "json",
	legacy: "reject",
});

export default {
	fetch(request, env, context) {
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
		if (path === "/mcp") {
			const auth = createAuth(env);
			const authenticatedHandler = requireMcpAuth(
				auth,
				async (authenticatedRequest, claims) => {
					const tenant = await resolveTenant(env.AUTH_DB, claims);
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
