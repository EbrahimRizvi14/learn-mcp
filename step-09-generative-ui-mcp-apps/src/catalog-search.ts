const skuPattern = /\bSKU-[A-Z0-9]+(?:-[A-Z0-9]+)*\b/i;

export function extractProductCode(query: string): string | null {
	return query.match(skuPattern)?.[0]?.toUpperCase() ?? null;
}
