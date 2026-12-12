import { McpServer } from "@modelcontextprotocol/server";
import { Client } from "pg";
import { z } from "zod";
import type { TenantContext } from "./tenant.ts";

const businessQuestions = [
	"monthly_revenue",
	"top_products",
	"top_customers",
	"orders_by_month",
	"sales_by_category",
	"average_order_value",
	"repeat_customers",
	"largest_orders",
	"revenue_by_city",
	"recent_orders",
] as const;

const salesLineQuery = `SELECT
	o.org_id,
	o.order_id,
	o.order_date,
	c.email AS customer_email,
	c.name AS customer_name,
	c.city AS customer_city,
	p.name AS product_name,
	cat.name AS category_name,
	oi.quantity,
	oi.unit_price
FROM orders o
JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
WHERE o.org_id = $1`;

const flatSalesLineQuery = `SELECT
	org_id,
	order_id,
	order_date,
	customer_email,
	customer_name,
	customer_city,
	product_name,
	category_name,
	quantity,
	unit_price
FROM staging.flat_sales
WHERE org_id = $1`;

const questionSql: Record<(typeof businessQuestions)[number], string> = {
	monthly_revenue: `SELECT date_trunc('month', order_date)::date AS month, round(sum(quantity * unit_price), 2) AS revenue
FROM sales_lines GROUP BY month ORDER BY month DESC LIMIT $2`,
	top_products: `SELECT product_name, sum(quantity) AS units_sold, round(sum(quantity * unit_price), 2) AS revenue
FROM sales_lines GROUP BY product_name ORDER BY revenue DESC, product_name LIMIT $2`,
	top_customers: `SELECT customer_email, customer_name, round(sum(quantity * unit_price), 2) AS revenue
FROM sales_lines GROUP BY customer_email, customer_name ORDER BY revenue DESC, customer_email LIMIT $2`,
	orders_by_month: `SELECT date_trunc('month', order_date)::date AS month, count(DISTINCT order_id) AS order_count
FROM sales_lines GROUP BY month ORDER BY month DESC LIMIT $2`,
	sales_by_category: `SELECT category_name, round(sum(quantity * unit_price), 2) AS revenue
FROM sales_lines GROUP BY category_name ORDER BY revenue DESC, category_name LIMIT $2`,
	average_order_value: `SELECT round(avg(order_total), 2) AS average_order_value
FROM (SELECT order_id, sum(quantity * unit_price) AS order_total FROM sales_lines GROUP BY order_id) totals
LIMIT $2`,
	repeat_customers: `SELECT customer_email, customer_name, count(DISTINCT order_id) AS order_count
FROM sales_lines GROUP BY customer_email, customer_name HAVING count(DISTINCT order_id) > 1
ORDER BY order_count DESC, customer_email LIMIT $2`,
	largest_orders: `SELECT order_id, customer_name, order_date, round(sum(quantity * unit_price), 2) AS total
FROM sales_lines GROUP BY order_id, customer_name, order_date ORDER BY total DESC, order_id LIMIT $2`,
	revenue_by_city: `SELECT customer_city, round(sum(quantity * unit_price), 2) AS revenue
FROM sales_lines GROUP BY customer_city ORDER BY revenue DESC, customer_city LIMIT $2`,
	recent_orders: `SELECT order_id, customer_name, order_date, round(sum(quantity * unit_price), 2) AS total
FROM sales_lines GROUP BY order_id, customer_name, order_date ORDER BY order_date DESC, order_id LIMIT $2`,
};

const describeInputSchema = z.object({}).strict();
const describeOutputSchema = z
	.object({
		tables: z.array(
			z
				.object({
					name: z.string(),
					columns: z.array(
						z
							.object({
								name: z.string(),
								type: z.string(),
								nullable: z.boolean(),
								key: z.string().nullable(),
							})
							.strict(),
					),
				})
				.strict(),
		),
	})
	.strict();

const questionInputSchema = z
	.object({
		question: z.enum(businessQuestions).describe("Choose one of the ten named sales questions."),
		limit: z.number().int().min(1).max(50).default(10),
	})
	.strict();
const rowsOutputSchema = z
	.object({
		question: z.enum(businessQuestions),
		rows: z.array(z.record(z.string(), z.unknown())),
	})
	.strict();

const compareOutputSchema = z
	.object({
		question: z.enum(businessQuestions),
		flatRows: z.array(z.record(z.string(), z.unknown())),
		normalizedRows: z.array(z.record(z.string(), z.unknown())),
		equivalent: z.boolean(),
	})
	.strict();

function createClient(connectionString: string): Client {
	const client = new Client({ connectionString });
	client.on("error", (error: Error) => {
		console.error("Postgres connection error", { name: error.name });
	});
	return client;
}

async function withClient<T>(
	connectionString: string,
	run: (client: Client) => Promise<T>,
): Promise<T> {
	const client = createClient(connectionString);
	let connected = false;

	try {
		await client.connect();
		connected = true;
		return await run(client);
	} finally {
		if (connected) {
			await client.end();
		}
	}
}

function buildQuestionQuery(source: string, question: (typeof businessQuestions)[number]): string {
	return `WITH sales_lines AS (${source}) ${questionSql[question]}`;
}

function normalizeRows(rows: Array<Record<string, unknown>>): string {
	return JSON.stringify(rows, (_key, value: unknown) =>
		typeof value === "bigint" ? value.toString() : value,
	);
}

export function registerSalesTools(
	server: McpServer,
	connectionString: string,
	tenant: TenantContext,
): void {
	server.registerTool(
		"describe_schema",
		{
			description:
				"Describe the sales schema, columns, keys and nullability. Use this to explain how the normalized tables relate; it returns schema metadata only, not customer records.",
			inputSchema: describeInputSchema,
			outputSchema: describeOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async () => {
			const tables = await withClient(connectionString, async (client) => {
				const result = await client.query<{
					table_name: string;
					column_name: string;
					data_type: string;
					is_nullable: "YES" | "NO";
					constraint_type: string | null;
				}>(
					`SELECT c.table_name, c.column_name, c.data_type, c.is_nullable,
						MAX(tc.constraint_type) AS constraint_type
					FROM information_schema.columns c
					LEFT JOIN information_schema.key_column_usage k
						ON k.table_schema = c.table_schema AND k.table_name = c.table_name
						AND k.column_name = c.column_name
					LEFT JOIN information_schema.table_constraints tc
						ON tc.table_schema = k.table_schema AND tc.table_name = k.table_name
						AND tc.constraint_name = k.constraint_name
					WHERE c.table_schema = 'public'
						AND c.table_name IN ('customers', 'categories', 'products', 'orders', 'order_items')
					GROUP BY c.table_name, c.ordinal_position, c.column_name, c.data_type, c.is_nullable
					ORDER BY c.table_name, c.ordinal_position`,
				);

				const grouped = new Map<string, z.infer<typeof describeOutputSchema>["tables"][number]>();
				for (const row of result.rows) {
					const table = grouped.get(row.table_name) ?? { name: row.table_name, columns: [] };
					table.columns.push({
						name: row.column_name,
						type: row.data_type,
						nullable: row.is_nullable === "YES",
						key: row.constraint_type,
					});
					grouped.set(row.table_name, table);
				}
				return [...grouped.values()];
			});
			const result = describeOutputSchema.parse({ tables });
			return {
				content: [{ type: "text", text: `Described ${result.tables.length} sales tables.` }],
				structuredContent: result,
			};
		},
	);

	server.registerTool(
		"answer_business_question",
		{
			description:
				"Answer one named sales question with reviewed, parameterized SQL scoped to the signed-in company. Use the enum rather than composing SQL; results are capped at 50 rows.",
			inputSchema: questionInputSchema,
			outputSchema: rowsOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ question, limit }) => {
			const rows = await withClient(connectionString, async (client) => {
				const result = await client.query(
					buildQuestionQuery(salesLineQuery, question),
					[tenant.orgId, limit],
				);
				return result.rows;
			});
			const result = rowsOutputSchema.parse({ question, rows });
			return {
				content: [{ type: "text", text: `Returned ${result.rows.length} ${question} result(s).` }],
				structuredContent: result,
			};
		},
	);

	server.registerTool(
		"compare_designs",
		{
			description:
				"Run the same named sales question against the flat staging table and normalized tables. Use this to show where duplicated spreadsheet facts disagree; never pass SQL.",
			inputSchema: questionInputSchema,
			outputSchema: compareOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ question, limit }) => {
			const comparison = await withClient(connectionString, async (client) => {
				const [flat, normalized] = await Promise.all([
					client.query(buildQuestionQuery(flatSalesLineQuery, question), [
						tenant.orgId,
						limit,
					]),
					client.query(buildQuestionQuery(salesLineQuery, question), [
						tenant.orgId,
						limit,
					]),
				]);
				return { flatRows: flat.rows, normalizedRows: normalized.rows };
			});
			const result = compareOutputSchema.parse({
				question,
				...comparison,
				equivalent:
					normalizeRows(comparison.flatRows) === normalizeRows(comparison.normalizedRows),
			});
			return {
				content: [
					{
						type: "text",
						text: result.equivalent
							? "The flat and normalized designs returned the same result."
							: "The flat and normalized designs returned different results; inspect the rows for spreadsheet anomalies.",
					},
				],
				structuredContent: result,
			};
		},
	);
}
