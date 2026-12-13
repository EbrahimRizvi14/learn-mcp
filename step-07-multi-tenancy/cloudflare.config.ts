import { existsSync, readFileSync } from "node:fs";
import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// `cf dev` gives the Worker the values in `.dev.vars`, but it evaluates this file
// before that, so `process.env` sees only the shell. Read the local values here
// too, so `npm run dev` works from any new terminal without exporting them.
function readDevVars(): Record<string, string> {
	const path = new URL(".dev.vars", import.meta.url);
	if (!existsSync(path)) {
		return {};
	}
	const values: Record<string, string> = {};
	for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
		const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
		if (match) {
			values[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
		}
	}
	return values;
}

const localVariables = readDevVars();
const setting = (name: string) => process.env[name] ?? localVariables[name];

export default defineConfig(({ mode }) => {
	const hyperdriveId = setting("HYPERDRIVE_ID");
	const localConnectionString = setting("HYPERDRIVE_LOCAL_CONNECTION_STRING");
	const enterpriseHyperdriveId = setting("HYPERDRIVE_ENTERPRISE_ID");
	const enterpriseLocalConnectionString = setting("HYPERDRIVE_ENTERPRISE_LOCAL_CONNECTION_STRING");
	const settingsCacheId = setting("SETTINGS_CACHE_ID");
	const localMode = mode === "development" || mode === "test";
	const publicWorkerUrl = setting("PUBLIC_WORKER_URL");
	let workerOrigin = "http://localhost:5173";
	if (!localMode && publicWorkerUrl) {
		const parsed = new URL(publicWorkerUrl);
		if (
			parsed.protocol !== "https:" ||
			parsed.pathname !== "/" ||
			parsed.search !== "" ||
			parsed.hash !== ""
		) {
			throw new Error(
				"PUBLIC_WORKER_URL must be the public HTTPS origin, without a path or query.",
			);
		}
		workerOrigin = parsed.origin;
	}

	if (mode === "development" && !hyperdriveId) {
		console.warn(
			"[config] HYPERDRIVE_ID is missing from .dev.vars (or the environment), so the HYPERDRIVE binding is not declared and the sales tools will fail.",
		);
	}

	return {
		worker: {
			name: "learn-mcp-step-07",
			compatibilityDate: "2026-12-12",
			entrypoint,
			env: {
				AUTH_DB: bindings.d1({ name: "learn-mcp-step-07-auth" }),
				BETTER_AUTH_SECRET: bindings.secret(),
				BETTER_AUTH_URL: bindings.text(workerOrigin),
				MCP_RESOURCE_URL: bindings.text(`${workerOrigin}/mcp`),
				...(settingsCacheId ? { SETTINGS_CACHE: bindings.kv({ id: settingsCacheId }) } : {}),
				...(hyperdriveId
					? {
							HYPERDRIVE: bindings.hyperdrive({
								id: hyperdriveId,
								// Vitest loads this config with mode "test", and Miniflare needs the
								// local connection string whenever the binding exists. A deploy runs
								// in "production" mode, so neither local mode ships this value.
								dev:
									localMode && localConnectionString
										? { connectionString: localConnectionString }
										: undefined,
							}),
						}
					: {}),
				// The enterprise tier is optional: until its Hyperdrive config exists,
				// its companies fail closed instead of falling back to the shared tables.
				...(enterpriseHyperdriveId
					? {
							HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
								id: enterpriseHyperdriveId,
								dev:
									localMode && enterpriseLocalConnectionString
										? { connectionString: enterpriseLocalConnectionString }
										: undefined,
							}),
						}
					: {}),
			},
		},
	};
});
