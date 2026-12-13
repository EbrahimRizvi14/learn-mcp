import { createRoot } from "react-dom/client";
import { useState, type FormEvent, type ReactElement } from "react";
import { z } from "zod";
import { isRecord, resultPayload, resultText, useMcpWidget } from "./widget-app.ts";
import "./styles.css";

const optionsSchema = z
	.object({
		customers: z.array(z.object({ name: z.string(), email: z.email() }).strict()),
		products: z
			.array(
				z.object({
					productId: z.string().uuid(),
					name: z.string(),
					unitPrice: z.number().nonnegative(),
				}).strict(),
			),
	})
	.strict();

function orderResult(value: unknown): { orderId: string; total: string } | null {
	const payload = resultPayload(value);
	if (!isRecord(payload) || typeof payload.orderId !== "string" || typeof payload.total !== "string") {
		return null;
	}
	return { orderId: payload.orderId, total: payload.total };
}

function OrderForm(): ReactElement {
	const { app, payload, toolError, connectionError, isConnected, theme } = useMcpWidget("Stockroom Order Form");
	const options = optionsSchema.safeParse(payload);
	const [customerEmail, setCustomerEmail] = useState("");
	const [productId, setProductId] = useState("");
	const [quantity, setQuantity] = useState(1);
	const [working, setWorking] = useState(false);
	const [message, setMessage] = useState<string | null>(null);

	async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
		event.preventDefault();
		if (!app || !customerEmail || !productId) return;
		setWorking(true);
		setMessage(null);
		try {
			const result = await app.callServerTool({
				name: "create_order",
				arguments: { customerEmail, items: [{ productId, quantity }] },
			});
			if (result.isError) {
				setMessage(resultText(result) ?? "The order could not be created.");
				return;
			}
			const created = orderResult(result);
			setMessage(
				created
					? `Order ${created.orderId.slice(0, 8)} created for $${Number(created.total).toFixed(2)}.`
					: resultText(result) ?? "The server returned an unexpected order result.",
			);
		} catch {
			setMessage("The server could not be reached. Try again.");
		} finally {
			setWorking(false);
		}
	}

	const error = toolError ?? connectionError;
	const firstCustomer = options.success ? options.data.customers[0]?.email ?? "" : "";
	const firstProduct = options.success ? options.data.products[0]?.productId ?? "" : "";
	const customerValue = customerEmail || firstCustomer;
	const productValue = productId || firstProduct;
	const selectedProduct = options.success
		? options.data.products.find((product) => product.productId === productValue)
		: undefined;

	return (
		<main className="widget" data-theme={theme}>
			<h2>Create an order</h2>
			{error ? <p className="status" role="alert">{error}</p> : null}
			{!error && !options.success ? (
				<p className="muted">{isConnected ? "Loading this company’s customers and products…" : "Connecting…"}</p>
			) : null}
			{options.success && (options.data.customers.length === 0 || options.data.products.length === 0) ? (
				<p className="muted">Add a customer and product before creating an order.</p>
			) : null}
			{options.success && options.data.customers.length > 0 && options.data.products.length > 0 ? (
				<form onSubmit={submit}>
					<label>
						Customer
						<select required value={customerValue} onChange={(event) => setCustomerEmail(event.target.value)}>
							{options.data.customers.map((customer) => (
								<option key={customer.email} value={customer.email}>{customer.name} · {customer.email}</option>
							))}
						</select>
					</label>
					<label>
						Product
						<select required value={productValue} onChange={(event) => setProductId(event.target.value)}>
							{options.data.products.map((product) => (
								<option key={product.productId} value={product.productId}>
									{product.name} · ${product.unitPrice.toFixed(2)}
								</option>
							))}
						</select>
					</label>
					<label>
						Quantity
						<input min="1" max="10000" required type="number" value={quantity}
							onChange={(event) => setQuantity(Number(event.target.value))} />
					</label>
					<p className="muted">Estimated total: ${((selectedProduct?.unitPrice ?? 0) * quantity).toFixed(2)}</p>
					<button disabled={!isConnected || working} type="submit">
						{working ? "Creating…" : "Create order"}
					</button>
				</form>
			) : null}
			{message ? <p className="status" role="status">{message}</p> : null}
		</main>
	);
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<OrderForm />);
