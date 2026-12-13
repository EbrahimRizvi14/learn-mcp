import { McpServer } from "@modelcontextprotocol/server";
import {
	registerAppResource,
	registerAppTool,
	RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { databaseToolError, forTenant } from "./database.ts";
import type { TenantContext } from "./tenant.ts";
import orderFormHtml from "../widgets/dist/order-form.html?raw";
import ordersTableHtml from "../widgets/dist/orders-table.html?raw";
import salesChartHtml from "../widgets/dist/sales-chart.html?raw";

const ordersTableUri = "ui://stockroom/orders-table.html";
const salesChartUri = "ui://stockroom/sales-chart.html";
const orderFormUri = "ui://stockroom/order-form.html";

const pageInputSchema = z
	.object({
		startDate: z.iso.date().optional(),
		endDate: z.iso.date().optional(),
		customerEmail: z.email().max(254).optional(),
		productName: z.string().trim().min(1).max(160).optional(),
		limit: z.number().int().min(1).max(50).default(20),
		cursor: z
			.string()
			.max(512)
			.regex(/^[A-Za-z0-9_-]+$/)
			.optional(),
	})
	.strict()
	.refine(
		({ startDate, endDate }) =>
			startDate === undefined || endDate === undefined || startDate <= endDate,
		{ message: "startDate must be on or before endDate." },
	);

const pageOutputSchema = z
	.object({
		orders: z.array(
			z
				.object({
					orderId: z.string().uuid(),
					orderDate: z.iso.date(),
					customerName: z.string(),
					customerEmail: z.email(),
					total: z.string(),
				})
				.strict(),
		),
		nextCursor: z.string().nullable(),
	})
	.strict();

const summaryInputSchema = z
	.object({
		dimension: z.enum(["month", "product", "customer"]),
		startDate: z.iso.date().optional(),
		endDate: z.iso.date().optional(),
		limit: z.number().int().min(1).max(50).default(12),
	})
	.strict()
	.refine(
		({ startDate, endDate }) =>
			startDate === undefined || endDate === undefined || startDate <= endDate,
		{ message: "startDate must be on or before endDate." },
	);

const summaryOutputSchema = z
	.object({
		dimension: z.enum(["month", "product", "customer"]),
		rows: z.array(
			z
				.object({
					label: z.string(),
					orderCount: z.string(),
					revenue: z.string(),
				})
				.strict(),
		),
	})
	.strict();

const orderFormInputSchema = z.object({}).strict();
const orderFormOptionsOutputSchema = z
	.object({
		customers: z.array(z.object({ name: z.string(), email: z.email() }).strict()),
		products: z
			.array(
				z
					.object({
						productId: z.string().uuid(),
						name: z.string(),
						unitPrice: z.number().nonnegative(),
					})
					.strict(),
			),
	})
	.strict();

const databaseUuidSchema = z
	.string()
	.regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

const orderInputSchema = z
	.object({
		customerEmail: z.email().max(254),
		items: z
			.array(
				z
					.object({
						productId: databaseUuidSchema,
						quantity: z.number().int().min(1).max(10_000),
					})
					.strict(),
			)
			.min(1)
			.max(30)
			.refine((items) => new Set(items.map((item) => item.productId)).size === items.length, {
				message: "Each product may appear only once.",
			}),
	})
	.strict();

const orderOutputSchema = z
	.object({
		orderId: z.string().uuid(),
		total: z.string(),
		itemCount: z.number().int(),
	})
	.strict();

const cursorSchema = z
	.object({
		orderDate: z.iso.date(),
		orderId: z.string().uuid(),
	})
	.strict();

function decodeCursor(encoded: string): z.infer<typeof cursorSchema> | null {
	try {
		const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/");
		const parsed: unknown = JSON.parse(atob(normalized));
		const result = cursorSchema.safeParse(parsed);
		return result.success ? result.data : null;
	} catch {
		return null;
	}
}

function encodeCursor(cursor: z.infer<typeof cursorSchema>): string {
	return btoa(JSON.stringify(cursor)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function registerOrderTools(
	server: McpServer,
	getConnectionString: () => Promise<string>,
	tenant: TenantContext,
): void {
	registerAppResource(
		server,
		"Orders table widget",
		ordersTableUri,
		{ description: "A compact table of this company's orders." },
		async () => ({
			contents: [{ uri: ordersTableUri, mimeType: RESOURCE_MIME_TYPE, text: ordersTableHtml }],
		}),
	);
	registerAppResource(
		server,
		"Sales chart widget",
		salesChartUri,
		{ description: "A compact chart of this company's sales summary." },
		async () => ({
			contents: [{ uri: salesChartUri, mimeType: RESOURCE_MIME_TYPE, text: salesChartHtml }],
		}),
	);
	registerAppResource(
		server,
		"Order form widget",
		orderFormUri,
		{ description: "A form that creates an order for this company." },
		async () => ({
			contents: [{ uri: orderFormUri, mimeType: RESOURCE_MIME_TYPE, text: orderFormHtml }],
		}),
	);

	registerAppTool(
		server,
		"list_orders",
		{
			description:
				"Show a page of the signed-in company's orders in an interactive table. Filter by date, customer email or product name; use the returned cursor to fetch the next page.",
			inputSchema: pageInputSchema,
			outputSchema: pageOutputSchema,
			_meta: { ui: { resourceUri: ordersTableUri } },
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ startDate, endDate, customerEmail, productName, limit, cursor: encodedCursor }) => {
			const cursor = encodedCursor === undefined ? null : decodeCursor(encodedCursor);
			if (encodedCursor !== undefined && cursor === null) {
				return {
					isError: true,
					content: [
						{ type: "text", text: "The page cursor is invalid. Start again without a cursor." },
					],
				};
			}

			try {
				const orders = await forTenant(await getConnectionString(), tenant, async (client) => {
					const result = await client.query<{
						order_id: string;
						order_date: string;
						customer_name: string;
						customer_email: string;
						total: string;
					}>(
						`SELECT o.order_id, o.order_date::text AS order_date,
							c.name AS customer_name, c.email AS customer_email,
							round(sum(oi.quantity * oi.unit_price), 2)::text AS total
						FROM orders o
						JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
						JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
						WHERE o.org_id = $1::uuid
							AND ($2::date IS NULL OR o.order_date >= $2::date)
							AND ($3::date IS NULL OR o.order_date <= $3::date)
							AND ($4::text IS NULL OR c.email = $4::text)
							AND ($5::text IS NULL OR EXISTS (
								SELECT 1
								FROM order_items filter_items
								JOIN products filter_products
									ON filter_products.org_id = filter_items.org_id
									AND filter_products.product_id = filter_items.product_id
								WHERE filter_items.org_id = o.org_id
									AND filter_items.order_id = o.order_id
									AND filter_products.name = $5::text
							))
							AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::uuid))
						GROUP BY o.org_id, o.order_id, o.order_date, c.name, c.email
						ORDER BY o.order_date DESC, o.order_id DESC
						LIMIT $8`,
						[
							tenant.orgId,
							startDate ?? null,
							endDate ?? null,
							customerEmail ?? null,
							productName ?? null,
							cursor?.orderDate ?? null,
							cursor?.orderId ?? null,
							limit + 1,
						],
					);
					return result.rows;
				});

				const hasNextPage = orders.length > limit;
				const page = orders.slice(0, limit);
				const lastOrder = page.at(-1);
				const result = pageOutputSchema.parse({
					orders: page.map((order) => ({
						orderId: order.order_id,
						orderDate: order.order_date,
						customerName: order.customer_name,
						customerEmail: order.customer_email,
						total: order.total,
					})),
					nextCursor:
						hasNextPage && lastOrder
							? encodeCursor({ orderDate: lastOrder.order_date, orderId: lastOrder.order_id })
							: null,
				});
				return {
					content: [
						{
							type: "text",
							text:
								result.orders.length === 0
									? "No orders matched."
									: `Orders: ${result.orders
										.map((order) => `${order.orderDate} · ${order.customerName} · $${Number(order.total).toFixed(2)}`)
										.join("; ")}`,
						},
					],
					structuredContent: result,
				};
			} catch (error) {
				return databaseToolError("list_orders", error);
			}
		},
	);

	registerAppTool(
		server,
		"get_sales_summary",
		{
			description:
				"Summarize the signed-in company's sales by month, product or customer as a chart for an optional date range; results are capped at 50 groups.",
			inputSchema: summaryInputSchema,
			outputSchema: summaryOutputSchema,
			_meta: { ui: { resourceUri: salesChartUri } },
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ dimension, startDate, endDate, limit }) => {
			const labelExpression = {
				month: "to_char(date_trunc('month', o.order_date), 'YYYY-MM')",
				product: "p.name",
				customer: "c.email",
			}[dimension];
			const orderExpression = dimension === "month" ? "label DESC" : "revenue DESC, label";

			try {
				const rows = await forTenant(await getConnectionString(), tenant, async (client) => {
					const result = await client.query<{
						label: string;
						order_count: string;
						revenue: string;
					}>(
						`SELECT ${labelExpression} AS label,
							count(DISTINCT o.order_id)::text AS order_count,
							round(sum(oi.quantity * oi.unit_price), 2)::text AS revenue
						FROM orders o
						JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
						JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
						JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
						WHERE o.org_id = $1::uuid
							AND ($2::date IS NULL OR o.order_date >= $2::date)
							AND ($3::date IS NULL OR o.order_date <= $3::date)
						GROUP BY label
						ORDER BY ${orderExpression}
						LIMIT $4`,
						[tenant.orgId, startDate ?? null, endDate ?? null, limit],
					);
					return result.rows;
				});
				const result = summaryOutputSchema.parse({
					dimension,
					rows: rows.map((row) => ({
						label: row.label,
						orderCount: row.order_count,
						revenue: row.revenue,
					})),
				});
				return {
					content: [{
						type: "text",
						text:
							result.rows.length === 0
								? `No sales were found by ${result.dimension}.`
								: `Sales by ${result.dimension}: ${result.rows
									.map((row) => `${row.label} $${Number(row.revenue).toFixed(2)}`)
									.join("; ")}`,
					}],
					structuredContent: result,
				};
			} catch (error) {
				return databaseToolError("get_sales_summary", error);
			}
		},
	);

	registerAppTool(
		server,
		"open_order_form",
		{
			title: "Open Order Form",
			description:
				"Open an order form where the user chooses an existing customer and product, sets a quantity, and confirms the order.",
			inputSchema: orderFormInputSchema,
			outputSchema: orderFormOptionsOutputSchema,
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			_meta: { ui: { resourceUri: orderFormUri } },
		},
		async () => {
			try {
				const options = await forTenant(
					await getConnectionString(),
					tenant,
					async (client) => {
						const customers = await client.query<{ name: string; email: string }>(
							`SELECT name, email
							FROM customers
							WHERE org_id = $1::uuid
							ORDER BY name
							LIMIT 50`,
							[tenant.orgId],
						);
						const products = await client.query<{
							product_id: string;
							name: string;
							unit_price: string;
						}>(
							`SELECT product_id::text AS product_id, name,
								current_unit_price::text AS unit_price
							FROM products
							WHERE org_id = $1::uuid
							ORDER BY name
							LIMIT 50`,
							[tenant.orgId],
						);
						return {
							customers: customers.rows,
							products: products.rows.map((product) => ({
								productId: product.product_id,
								name: product.name,
								unitPrice: Number(product.unit_price),
							})),
						};
					},
				);
				const result = orderFormOptionsOutputSchema.parse(options);
				return {
					content: [
						{
							type: "text",
							text: `Order form ready with ${result.customers.length} customer(s) and ${result.products.length} product(s). Use create_order with the selected customer email, product ID and quantity if this client does not display widgets.`,
						},
					],
					structuredContent: result,
				};
			} catch (error) {
				return databaseToolError("open_order_form", error, "The order form could not be loaded.");
			}
		},
	);

	server.registerTool(
		"create_order",
		{
			description:
				"Create an order for an existing customer using current product prices. The order and its lines are saved together, and company ownership comes only from the verified sign-in.",
			inputSchema: orderInputSchema,
			outputSchema: orderOutputSchema,
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ customerEmail, items }) => {
			try {
				const order = await forTenant(await getConnectionString(), tenant, async (client) => {
					const customer = await client.query<{ customer_id: string }>(
						"SELECT customer_id FROM customers WHERE org_id = $1::uuid AND email = $2::text LIMIT 1",
						[tenant.orgId, customerEmail],
					);
					if (customer.rowCount !== 1) {
						return null;
					}

					const productIds = items.map((item) => item.productId);
					const products = await client.query<{
						product_id: string;
						current_unit_price: string;
					}>(
						`SELECT product_id, current_unit_price::text AS current_unit_price
						FROM products
						WHERE org_id = $1::uuid AND product_id = ANY($2::uuid[])`,
						[tenant.orgId, productIds],
					);
					if (products.rowCount !== items.length) {
						return null;
					}

					const productPrices = new Map(
						products.rows.map((product) => [product.product_id, product.current_unit_price]),
					);
					const orderId = crypto.randomUUID();
					await client.query(
						"INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1::uuid, $2::uuid, $3::uuid, CURRENT_DATE)",
						[tenant.orgId, orderId, customer.rows[0]!.customer_id],
					);

					for (const item of items) {
						const unitPrice = productPrices.get(item.productId);
						if (unitPrice === undefined) {
							throw new Error("A validated product price was not returned.");
						}
						await client.query(
							`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
							VALUES ($1::uuid, $2::uuid, $3::uuid, $4::integer, $5::numeric)`,
							[tenant.orgId, orderId, item.productId, item.quantity, unitPrice],
						);
					}
					const orderTotal = await client.query<{ total: string }>(
						`SELECT round(sum(quantity * unit_price), 2)::text AS total
						FROM order_items
						WHERE org_id = $1::uuid AND order_id = $2::uuid`,
						[tenant.orgId, orderId],
					);
					const total = orderTotal.rows[0]?.total;
					if (total === undefined) {
						throw new Error("The new order total was not returned.");
					}
					return {
						orderId,
						total,
						itemCount: items.length,
					};
				});

				if (order === null) {
					return {
						isError: true,
						content: [
							{
								type: "text",
								text: "The customer or one of the products could not be found in this company.",
							},
						],
					};
				}
				const result = orderOutputSchema.parse(order);
				return {
					content: [{ type: "text", text: `Created order ${result.orderId}.` }],
					structuredContent: result,
				};
			} catch (error) {
				return databaseToolError(
					"create_order",
					error,
					"The order could not be saved. Check the customer and products, then try again.",
				);
			}
		},
	);
}
