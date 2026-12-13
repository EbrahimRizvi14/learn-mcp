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
	"AUTH_DATABASE_ID",
	"HYPERDRIVE_ID",
	"SETTINGS_CACHE_ID",
];
const missing = required.filter((name) => !(process.env[name] ?? values[name])?.trim());
const enterpriseCompanyId = process.env.POLICY_ENTERPRISE_ORG_ID ?? values.POLICY_ENTERPRISE_ORG_ID;
const enterpriseHyperdriveId =
	process.env.HYPERDRIVE_ENTERPRISE_ID ?? values.HYPERDRIVE_ENTERPRISE_ID;
if (enterpriseCompanyId?.trim() && !enterpriseHyperdriveId?.trim()) {
	missing.push("HYPERDRIVE_ENTERPRISE_ID");
}
if (missing.length > 0) {
	throw new Error(
		`Set ${missing.join(", ")} in .dev.vars before deploying. Configure the enterprise Hyperdrive when POLICY_ENTERPRISE_ORG_ID is set.`,
	);
}

const configuredPublicWorkerUrl = process.env.PUBLIC_WORKER_URL ?? values.PUBLIC_WORKER_URL;
if (configuredPublicWorkerUrl?.trim()) {
	const publicWorkerUrl = new URL(configuredPublicWorkerUrl);
	if (
		publicWorkerUrl.protocol !== "https:" ||
		publicWorkerUrl.pathname !== "/" ||
		publicWorkerUrl.search !== "" ||
		publicWorkerUrl.hash !== ""
	) {
		throw new Error("PUBLIC_WORKER_URL must be the public HTTPS origin, without a path or query.");
	}
}
