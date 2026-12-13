import { createRoot } from "react-dom/client";
import type { ReactElement } from "react";
import { z } from "zod";
import { useMcpWidget } from "./widget-app.ts";
import "./styles.css";

const summarySchema = z
	.object({
		dimension: z.enum(["month", "product", "customer"]),
		rows: z.array(
			z.object({
				label: z.string(),
				orderCount: z.string(),
				revenue: z.string(),
			}),
		),
	})
	.strict();

function SalesChart(): ReactElement {
	const { payload, toolError, connectionError, isConnected, theme } = useMcpWidget("Stockroom Sales Chart");
	const summary = summarySchema.safeParse(payload);
	const message = toolError ?? connectionError;
	const highestRevenue = summary.success
		? Math.max(1, ...summary.data.rows.map((row) => Number(row.revenue)))
		: 1;

	return (
		<main className="widget" data-theme={theme}>
			<h2>{summary.success ? `Sales by ${summary.data.dimension}` : "Sales summary"}</h2>
			{message ? <p className="status" role="alert">{message}</p> : null}
			{!message && !summary.success ? (
				<p className="muted">{isConnected ? "Waiting for sales data…" : "Connecting…"}</p>
			) : null}
			{summary.success && summary.data.rows.length === 0 ? <p className="muted">No sales found.</p> : null}
			{summary.success && summary.data.rows.length > 0 ? (
				<div className="chart-list" aria-label={`Sales by ${summary.data.dimension}`}>
					{summary.data.rows.map((row) => {
						const revenue = Number(row.revenue);
						const width = Math.max(2, (revenue / highestRevenue) * 100);
						return (
							<div className="chart-row" key={row.label}>
								<span className="chart-label" title={row.label}>{row.label}</span>
								<div className="bar-track" aria-hidden="true">
									<div className="bar" style={{ width: `${width}%` }} />
								</div>
								<span className="chart-value">${revenue.toFixed(2)}</span>
							</div>
						);
					})}
				</div>
			) : null}
		</main>
	);
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<SalesChart />);
