import { createRoot } from "react-dom/client";
import type { ReactElement } from "react";
import { z } from "zod";
import { useMcpWidget } from "./widget-app.ts";
import "./styles.css";

const orderPageSchema = z
	.object({
		orders: z.array(
			z.object({
				orderId: z.string().uuid(),
				orderDate: z.iso.date(),
				customerName: z.string(),
				customerEmail: z.email(),
				total: z.string(),
			}),
		),
		nextCursor: z.string().nullable(),
	})
	.strict();

function OrdersTable(): ReactElement {
	const { payload, toolError, connectionError, isConnected, theme } = useMcpWidget("Stockroom Orders");
	const page = orderPageSchema.safeParse(payload);
	const message = toolError ?? connectionError;

	return (
		<main className="widget" data-theme={theme}>
			<h2>Orders</h2>
			{message ? <p className="status" role="alert">{message}</p> : null}
			{!message && !page.success ? (
				<p className="muted">{isConnected ? "Waiting for order data…" : "Connecting…"}</p>
			) : null}
			{page.success && page.data.orders.length === 0 ? <p className="muted">No orders found.</p> : null}
			{page.success && page.data.orders.length > 0 ? (
				<div className="table-wrap">
					<table>
						<thead>
							<tr><th>Date</th><th>Customer</th><th>Order</th><th>Total</th></tr>
						</thead>
						<tbody>
							{page.data.orders.map((order) => (
								<tr key={order.orderId}>
									<td>{order.orderDate}</td>
									<td>{order.customerName}</td>
									<td>{order.orderId.slice(0, 8)}</td>
									<td>${Number(order.total).toFixed(2)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : null}
		</main>
	);
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<OrdersTable />);
