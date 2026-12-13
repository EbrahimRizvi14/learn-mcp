import { expect, it } from "vite-plus/test";
import productCodeEvaluation from "../evals/product-codes.json";
import { extractProductCode } from "../src/catalog-search.ts";

it("keeps exact SKU lookup for the three product-code questions", () => {
	expect(productCodeEvaluation.questions).toHaveLength(3);
	for (const question of productCodeEvaluation.questions) {
		expect(extractProductCode(question.query)).toBe(question.expectedSku);
	}
});

it("uses semantic search when a query contains no SKU", () => {
	expect(extractProductCode("Which items keep vaccines cool in transit?")).toBeNull();
});
