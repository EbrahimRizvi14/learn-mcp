import { existsSync, readFileSync } from "node:fs";

const values = {};
const varsPath = new URL("../.dev.vars", import.meta.url);
if (existsSync(varsPath)) {
	for (const line of readFileSync(varsPath, "utf8").split(/\r?\n/)) {
		const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
		if (match) values[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
	}
}

const required = [
	"HYPERDRIVE_ID",
	"HYPERDRIVE_ENTERPRISE_ID",
	"SETTINGS_CACHE_ID",
	"PUBLIC_WORKER_URL",
];
const missing = required.filter((name) => !(process.env[name] ?? values[name])?.trim());
if (missing.length > 0) {
	throw new Error(
		`Set ${missing.join(", ")} in .dev.vars before deploying. Use this step's shared and dedicated Hyperdrive configs, its settings KV namespace, and the public HTTPS Worker origin.`,
	);
}

const publicWorkerUrl = new URL(process.env.PUBLIC_WORKER_URL ?? values.PUBLIC_WORKER_URL);
if (
	publicWorkerUrl.protocol !== "https:" ||
	publicWorkerUrl.pathname !== "/" ||
	publicWorkerUrl.search !== "" ||
	publicWorkerUrl.hash !== ""
) {
	throw new Error("PUBLIC_WORKER_URL must be the public HTTPS origin, without a path or query.");
}
