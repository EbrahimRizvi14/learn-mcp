export type PolicyCompany = "shared" | "enterprise";

export interface PolicyDocumentSeed {
	title: string;
	lines: readonly string[];
}

export const policyDocuments: Record<PolicyCompany, readonly PolicyDocumentSeed[]> = {
	shared: [
		{
			title: "discounts.md",
			lines: [
				"The distributor discount cap is 15 percent on orders above 1000 dollars, with sales manager approval.",
				"A new customer must complete three paid orders before receiving a volume discount.",
			],
		},
		{
			title: "returns.md",
			lines: [
				"Unopened inventory can be returned within 30 calendar days when the order number is included.",
				"Opened chilled or frozen goods cannot be returned.",
			],
		},
		{
			title: "credit-terms.md",
			lines: [
				"New accounts prepay their first three orders; approved distributors receive net 30 payment terms.",
				"An invoice more than 15 days overdue freezes new shipments until the balance is paid.",
			],
		},
	],
	enterprise: [
		{
			title: "discounts.md",
			lines: [
				"The distributor discount cap is 25 percent on orders above 1000 dollars, with procurement director approval.",
				"A new customer must complete two paid orders before receiving a volume discount.",
			],
		},
		{
			title: "returns.md",
			lines: [
				"Unopened inventory can be returned within 45 calendar days when the order number is included.",
				"Opened chilled or frozen goods cannot be returned.",
			],
		},
		{
			title: "credit-terms.md",
			lines: [
				"New accounts prepay their first two orders; approved distributors receive net 45 payment terms.",
				"An invoice more than 30 days overdue freezes new shipments until the balance is paid.",
			],
		},
	],
};
