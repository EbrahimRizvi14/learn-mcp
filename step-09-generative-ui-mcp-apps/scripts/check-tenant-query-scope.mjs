import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const sourceDirectory = fileURLToPath(new URL("../src/", import.meta.url));
const failures = [];
const businessTables =
	/\b(?:customers|categories|products|orders|order_items|policy_documents|policy_passages|flat_sales)\b/i;
const queryCalls =
	/\.query(?:<[\s\S]*?>)?\s*\(\s*(`[\s\S]*?`|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")/g;

async function findTypeScriptFiles(directory) {
	const entries = await readdir(directory, { withFileTypes: true });
	const files = [];
	for (const entry of entries) {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) {
			files.push(...(await findTypeScriptFiles(path)));
		} else if (entry.isFile() && entry.name.endsWith(".ts")) {
			files.push(path);
		}
	}
	return files;
}

for (const file of await findTypeScriptFiles(sourceDirectory)) {
	const source = await readFile(file, "utf8");
	for (const match of source.matchAll(queryCalls)) {
		const sql = match[1];
		if (!sql || !businessTables.test(sql) || /information_schema/i.test(sql)) continue;

		if (/^\s*[`'"]?\s*INSERT\s+INTO\b/i.test(sql)) {
			if (!/\(\s*org_id\s*,/i.test(sql) || !/\bVALUES\s*\(\s*\$1\b/i.test(sql)) {
				failures.push(
					`${file} has a business insert without tenant-owned org_id from parameter one.`,
				);
			}
			continue;
		}

		if (!/\bWHERE\b[\s\S]*?\borg_id\s*=\s*\$1\b/i.test(sql)) {
			failures.push(`${file} has a business query without an explicit org_id = $1 filter.`);
		}
	}
}

const salesSource = await readFile(new URL("../src/sales.ts", import.meta.url), "utf8");
if (!/const salesLineQuery = `[\s\S]*?WHERE o\.org_id = \$1`/.test(salesSource)) {
	failures.push("The normalized business-question source is not scoped by the signed-in company.");
}
if (!/const flatSalesLineQuery = `[\s\S]*?WHERE org_id = \$1`/.test(salesSource)) {
	failures.push("The flat-design comparison source is not scoped by the signed-in company.");
}
if (
	!/return `WITH sales_lines AS \(\$\{source\}\) \$\{questionSql\[question\]\}`/.test(salesSource)
) {
	failures.push(
		"Business-question SQL no longer runs only over the checked, tenant-filtered sources.",
	);
}

if (failures.length > 0) {
	throw new Error(`Tenant-query checks failed:\n- ${failures.join("\n- ")}`);
}
console.log("Every reviewed business query is scoped by the signed-in company.");
