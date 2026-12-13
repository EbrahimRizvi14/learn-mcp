import { Client } from "pg";
import { embedTexts, EMBEDDING_MODEL } from "../src/embeddings.ts";
import { policyDocuments } from "../src/policies.ts";

const accountId = process.env.WORKERS_AI_ACCOUNT_ID;
const apiToken = process.env.WORKERS_AI_API_TOKEN;
const sharedUrl = process.env.DATABASE_URL;
const enterpriseUrl = (process.env.ENTERPRISE_DATABASE_URLS ?? "")
	.split(",")
	.map((value) => value.trim())
	.filter(Boolean)[0];
const targets = [{ company: "shared", orgId: process.env.POLICY_SHARED_ORG_ID, url: sharedUrl }];
if (process.env.POLICY_ENTERPRISE_ORG_ID) {
	targets.push({
		company: "enterprise",
		orgId: process.env.POLICY_ENTERPRISE_ORG_ID,
		url: enterpriseUrl,
	});
} else {
	console.log("Skipping enterprise embeddings; set POLICY_ENTERPRISE_ORG_ID to include that company.");
}
if (!accountId || !apiToken)
	throw new Error("Set WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN in .dev.vars.");
for (const target of targets) {
	if (!target.url || !target.orgId) {
		throw new Error(
			`Set the ${target.company} database URL and POLICY_${target.company.toUpperCase()}_ORG_ID in .dev.vars.`,
		);
	}
	if (
		!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(target.orgId)
	) {
		throw new Error(`POLICY_${target.company.toUpperCase()}_ORG_ID must be a company UUID.`);
	}
}

const ai = {
	async run(model, body) {
		const response = await fetch(
			`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`,
			{
				method: "POST",
				headers: { authorization: `Bearer ${apiToken}`, "content-type": "application/json" },
				body: JSON.stringify(body),
			},
		);
		const payload = await response.json();
		if (!response.ok || payload.success !== true || !payload.result) {
			throw new Error(`Workers AI embedding request failed with HTTP ${response.status}.`);
		}
		return payload.result;
	},
};

function createClient(connectionString, label) {
	const client = new Client({ connectionString });
	client.on("error", (error) =>
		console.error(`${label} database connection error`, { name: error.name }),
	);
	return client;
}

async function embedInBatches(texts) {
	const vectors = [];
	for (let offset = 0; offset < texts.length; offset += 32) {
		vectors.push(...(await embedTexts(ai, "workers-ai", texts.slice(offset, offset + 32))));
	}
	return vectors;
}

async function readCompanyProducts(client, orgId) {
	await client.query("BEGIN");
	try {
		await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
		const result = await client.query(
			`SELECT product_id::text AS product_id, description
			FROM public.products
			WHERE org_id = $1::uuid
			ORDER BY product_id`,
			[orgId],
		);
		if (result.rowCount === 0)
			throw new Error(`No products were found for company ${orgId}. Run the tenant seed first.`);
		if (
			result.rows.some(
				(row) => typeof row.description !== "string" || row.description.trim() === "",
			)
		) {
			throw new Error(`Company ${orgId} has a product without a description.`);
		}
		await client.query("COMMIT");
		return result.rows;
	} catch (error) {
		await client.query("ROLLBACK");
		throw error;
	}
}

async function verifyTier(sharedClient, target) {
	await sharedClient.query("BEGIN");
	try {
		await sharedClient.query("SELECT set_config('app.tenant_id', $1, true)", [target.orgId]);
		const result = await sharedClient.query(
			"SELECT tier, database_binding FROM public.tenants WHERE org_id = $1::uuid",
			[target.orgId],
		);
		const route = result.rows[0];
		if (target.company === "shared" && route && route.tier !== "shared") {
			throw new Error("POLICY_SHARED_ORG_ID belongs to a dedicated database tier.");
		}
		if (
			target.company === "enterprise" &&
			(!route || route.tier !== "enterprise" || route.database_binding !== "HYPERDRIVE_ENTERPRISE")
		) {
			throw new Error(
				"POLICY_ENTERPRISE_ORG_ID must route to HYPERDRIVE_ENTERPRISE in public.tenants.",
			);
		}
		await sharedClient.query("COMMIT");
	} catch (error) {
		await sharedClient.query("ROLLBACK");
		throw error;
	}
}

const sharedClient = createClient(sharedUrl, "Shared");
await sharedClient.connect();
try {
	for (const target of targets) {
		const client =
			target.company === "shared" ? sharedClient : createClient(target.url, "Enterprise");
		if (client !== sharedClient) await client.connect();
		try {
			if (target.company === "enterprise") await verifyTier(sharedClient, target);
			const products = await readCompanyProducts(client, target.orgId);
			const documents = policyDocuments[target.company];
			const texts = [
				...documents.flatMap((document) => document.lines),
				...products.map((product) => product.description),
			];
			const vectors = await embedInBatches(texts);
			if (vectors.length !== texts.length)
				throw new Error("Embedding count did not match the input count.");

			await client.query("BEGIN");
			try {
				await client.query("SELECT set_config('app.tenant_id', $1, true)", [target.orgId]);
				let vectorIndex = 0;
				for (const document of documents) {
					const documentId = crypto.randomUUID();
					await client.query(
						"DELETE FROM public.policy_documents WHERE org_id = $1::uuid AND title = $2",
						[target.orgId, document.title],
					);
					await client.query(
						`INSERT INTO public.policy_documents (org_id, document_id, title, created_by)
						VALUES ($1::uuid, $2::uuid, $3, 'step-08-seed')`,
						[target.orgId, documentId, document.title],
					);
					for (const [lineIndex, content] of document.lines.entries()) {
						const vector = vectors[vectorIndex++];
						if (!vector) throw new Error("A policy passage embedding was missing.");
						await client.query(
							`INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
							VALUES ($1::uuid, $2::uuid, $3, $4, $5::vector)`,
							[target.orgId, documentId, lineIndex + 1, content, `[${vector.join(",")}]`],
						);
					}
				}
				for (const product of products) {
					const vector = vectors[vectorIndex++];
					if (!vector) throw new Error("A product description embedding was missing.");
					await client.query(
						`UPDATE public.products
						SET description_embedding = $3::vector
						WHERE org_id = $1::uuid AND product_id = $2::uuid`,
						[target.orgId, product.product_id, `[${vector.join(",")}]`],
					);
				}
				if (vectorIndex !== vectors.length)
					throw new Error("Unused embeddings remain after loading the seed data.");
				await client.query("COMMIT");
			} catch (error) {
				await client.query("ROLLBACK");
				throw error;
			}
			console.log(
				`Embedded ${documents.reduce((sum, document) => sum + document.lines.length, 0)} policy rules and ${products.length} product descriptions for ${target.company}.`,
			);
		} finally {
			if (client !== sharedClient) await client.end();
		}
	}
} finally {
	await sharedClient.end();
}

console.log(
	`Embeddings use ${EMBEDDING_MODEL}; this script writes only to the Step 8 Neon branch URLs supplied in .dev.vars.`,
);
