import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { embedTexts, type WorkersAiEmbeddingBinding } from "./embeddings.ts";
import { databaseToolError, forTenant } from "./database.ts";
import { extractProductCode } from "./catalog-search.ts";
import type { TenantContext } from "./tenant.ts";

const searchInputSchema = z
	.object({
		query: z
			.string()
			.trim()
			.min(3)
			.max(500)
			.describe("A policy or catalog question in plain language."),
	})
	.strict();

const policyPassageSchema = z
	.object({
		document: z.string(),
		line: z.number().int().positive(),
		content: z.string(),
		similarity: z.number().finite().min(-1).max(1),
	})
	.strict();

const policySearchOutputSchema = z
	.object({
		query: z.string(),
		passages: z.array(policyPassageSchema).max(3),
		abstained: z.boolean(),
		threshold: z.number().finite().min(-1).max(1),
	})
	.strict();

const productSearchOutputSchema = z
	.object({
		query: z.string(),
		products: z
			.array(
				z
					.object({
						name: z.string(),
						sku: z.string(),
						description: z.string(),
						unitPrice: z.number().finite().nonnegative(),
						similarity: z.number().finite().min(-1).max(1),
					})
					.strict(),
			)
			.max(5),
	})
	.strict();

const MAX_RULE_CHARACTERS = 1600;

const documentInputSchema = z
	.object({
		title: z.string().trim().min(1).max(160),
		content: z
			.string()
			.min(1)
			.max(20_000)
			.describe("One policy rule per non-empty line, up to 100 rules."),
	})
	.strict();

class DocumentInputError extends Error {}

const documentOutputSchema = z
	.object({
		success: z.literal(true),
		title: z.string(),
		passages: z.number().int().positive(),
		message: z.string(),
	})
	.strict();
const documentErrorSchema = z
	.object({ code: z.literal("INVALID_INPUT"), message: z.string() })
	.strict();

function parseThreshold(value: string | undefined): number {
	if (!value) return 0.45;
	const threshold = Number(value);
	if (!Number.isFinite(threshold) || threshold < -1 || threshold > 1) {
		throw new Error("RETRIEVAL_THRESHOLD must be a number from -1 to 1.");
	}
	return threshold;
}

function vectorLiteral(vector: readonly number[]): string {
	return `[${vector.join(",")}]`;
}

function splitRules(content: string): Array<{ line: number; content: string }> {
	const rules = content
		.split(/\r?\n/)
		.map((line, index) => ({ line: index + 1, content: line.trim() }))
		.filter((entry) => entry.content.length > 0);
	if (rules.length === 0) throw new DocumentInputError("Add at least one non-empty policy rule.");
	if (rules.length > 100)
		throw new DocumentInputError("A policy document can contain at most 100 rules.");
	const tooLong = rules.find((entry) => entry.content.length > MAX_RULE_CHARACTERS);
	if (tooLong) {
		throw new DocumentInputError(
			`Policy line ${tooLong.line} exceeds the ${MAX_RULE_CHARACTERS} character limit. Split it into shorter rules.`,
		);
	}
	return rules;
}

export function registerRetrievalTools(
	server: McpServer,
	getConnectionString: () => Promise<string>,
	tenant: TenantContext,
	ai: WorkersAiEmbeddingBinding | undefined,
	embedderMode: string,
	thresholdValue: string | undefined,
): void {
	server.registerTool(
		"search_sales_policy",
		{
			description:
				"Search this signed-in company's policy documents by meaning. Return up to three cited document lines only when the closest match meets the measured similarity threshold; otherwise abstain. The company comes from the verified connection, never from tool input.",
			inputSchema: searchInputSchema,
			outputSchema: policySearchOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ query }) => {
			try {
				const threshold = parseThreshold(thresholdValue);
				const [embedding] = await embedTexts(ai, embedderMode, [query]);
				if (!embedding) throw new Error("The query embedding was empty.");
				const passages = await forTenant(await getConnectionString(), tenant, async (client) => {
					const result = await client.query<{
						document: string;
						line: number;
						content: string;
						similarity: number;
					}>(
						`SELECT d.title AS document, p.line, p.content,
							(1 - (p.embedding <=> $2::vector))::float8 AS similarity
						FROM public.policy_passages p
						JOIN public.policy_documents d
							ON d.org_id = p.org_id AND d.document_id = p.document_id
						WHERE p.org_id = $1::uuid
						ORDER BY p.embedding <=> $2::vector, d.title, p.line
						LIMIT 3`,
						[tenant.orgId, vectorLiteral(embedding)],
					);
					return result.rows.map((row) => policyPassageSchema.parse(row));
				});
				const matches = passages.filter((passage) => passage.similarity >= threshold);
				const result = policySearchOutputSchema.parse({
					query,
					passages: matches,
					abstained: matches.length === 0,
					threshold,
				});
				return {
					content: [
						{
							type: "text",
							text: result.abstained
								? "The company's policy documents do not cover this question closely enough. Ask a company manager."
								: `Found ${result.passages.length} policy citation(s). Use only these cited rules to answer.`,
						},
					],
					structuredContent: result,
				};
			} catch (error) {
				return databaseToolError(
					"search_sales_policy",
					error,
					"The policy search could not be completed.",
				);
			}
		},
	);

	server.registerTool(
		"find_products",
		{
			description:
				"Find catalog products by meaning, or enter a SKU for an exact code lookup. Results are scoped to the signed-in company and include SKU, description, price and similarity.",
			inputSchema: searchInputSchema,
			outputSchema: productSearchOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ query }) => {
			try {
				const [embedding] = await embedTexts(ai, embedderMode, [query]);
				if (!embedding) throw new Error("The query embedding was empty.");
				const productCode = extractProductCode(query) ?? "";
				const products = await forTenant(await getConnectionString(), tenant, async (client) => {
					const result = await client.query<{
						name: string;
						sku: string;
						description: string;
						unit_price: string;
						similarity: number;
					}>(
						`SELECT name, sku, description, current_unit_price::text AS unit_price,
							(1 - (description_embedding <=> $2::vector))::float8 AS similarity
						FROM public.products
						WHERE org_id = $1::uuid AND description_embedding IS NOT NULL
							AND ($3::text = '' OR upper(sku) = upper($3))
						ORDER BY description_embedding <=> $2::vector, name
						LIMIT 5`,
						[tenant.orgId, vectorLiteral(embedding), productCode],
					);
					return result.rows.map((row) => ({
						name: row.name,
						sku: row.sku,
						description: row.description,
						unitPrice: Number(row.unit_price),
						similarity: row.similarity,
					}));
				});
				const result = productSearchOutputSchema.parse({ query, products });
				return {
					content: [{ type: "text", text: `Found ${result.products.length} matching product(s).` }],
					structuredContent: result,
				};
			} catch (error) {
				return databaseToolError(
					"find_products",
					error,
					"The product search could not be completed.",
				);
			}
		},
	);

	server.registerTool(
		"add_policy_document",
		{
			description:
				"Replace or add a policy document for this company. Provide one rule per non-empty line. Company admins only. Replacing a title removes its old passages; the server embeds each rule and writes the document atomically.",
			inputSchema: documentInputSchema,
			outputSchema: z.union([
				documentOutputSchema,
				z.object({ code: z.literal("FORBIDDEN"), message: z.string() }).strict(),
				documentErrorSchema,
			]),
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ title, content }) => {
			if (tenant.role !== "admin") {
				return {
					isError: true,
					content: [{ type: "text", text: "This action requires a company admin." }],
					structuredContent: {
						code: "FORBIDDEN",
						message: "This action requires a company admin.",
					},
				};
			}
			try {
				const rules = splitRules(content);
				const vectors = await embedTexts(
					ai,
					embedderMode,
					rules.map((rule) => rule.content),
				);
				const documentId = crypto.randomUUID();
				await forTenant(await getConnectionString(), tenant, async (client) => {
					await client.query(
						"DELETE FROM public.policy_documents WHERE org_id = $1::uuid AND title = $2",
						[tenant.orgId, title],
					);
					await client.query(
						`INSERT INTO public.policy_documents (org_id, document_id, title, created_by)
						VALUES ($1::uuid, $2::uuid, $3, $4)`,
						[tenant.orgId, documentId, title, tenant.userId],
					);
					for (const [index, rule] of rules.entries()) {
						const vector = vectors[index];
						if (!vector) throw new Error("A policy rule embedding was missing.");
						await client.query(
							`INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
							VALUES ($1::uuid, $2::uuid, $3, $4, $5::vector)`,
							[tenant.orgId, documentId, rule.line, rule.content, vectorLiteral(vector)],
						);
					}
				});
				const result = documentOutputSchema.parse({
					success: true,
					title,
					passages: rules.length,
					message: `Saved ${rules.length} policy rule(s) in ${title}.`,
				});
				return {
					content: [{ type: "text", text: result.message }],
					structuredContent: result,
				};
			} catch (error) {
				if (error instanceof DocumentInputError) {
					const message = error.message;
					return {
						isError: true,
						content: [{ type: "text", text: message }],
						structuredContent: documentErrorSchema.parse({ code: "INVALID_INPUT", message }),
					};
				}
				return databaseToolError(
					"add_policy_document",
					error,
					"The policy document could not be saved.",
				);
			}
		},
	);
}
