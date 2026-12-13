import { z } from "zod";

export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;

export interface WorkersAiEmbeddingBinding {
	run(model: string, input: { text: string[] }): Promise<unknown>;
}

const modelResultSchema = z
	.object({
		shape: z.tuple([z.number().int().nonnegative(), z.literal(EMBEDDING_DIMENSIONS)]),
		data: z.array(z.array(z.number().finite()).length(EMBEDDING_DIMENSIONS)),
	})
	.passthrough();

const testTokenAliases = new Map<string, string>([
	["largest", "cap"],
	["maximum", "cap"],
	["big", "above"],
	["orders", "order"],
	["purchases", "order"],
	["completed", "complete"],
	["buyer", "customer"],
	["qualifying", "receiving"],
	["pricing", "discount"],
	["returned", "return"],
	["send", "return"],
	["back", "return"],
	["stock", "inventory"],
	["detail", "number"],
	["refrigerated", "chilled"],
	["items", "goods"],
	["opening", "opened"],
	["deliveries", "shipment"],
	["shipments", "shipment"],
	["bill", "invoice"],
	["late", "overdue"],
	["weeks", "overdue"],
	["approve", "approval"],
	["approves", "approval"],
]);

function tokenHash(value: string): number {
	let hash = 2166136261;
	for (const character of value) {
		hash ^= character.codePointAt(0) ?? 0;
		hash = Math.imul(hash, 16777619);
	}
	return hash >>> 0;
}

// This lexical hash keeps tests offline and deterministic. It is not a semantic
// model; production always uses bge-m3 for both saved passages and questions.
export function deterministicEmbedding(text: string): number[] {
	const tokens = text
		.toLocaleLowerCase("en-US")
		.normalize("NFKD")
		.replace(/[^a-z0-9%]+/g, " ")
		.trim()
		.split(/\s+/)
		.map((token) => testTokenAliases.get(token) ?? token)
		.filter((token) => token.length > 1 && !testStopWords.has(token));
	const vector = Array<number>(EMBEDDING_DIMENSIONS).fill(0);
	for (const token of tokens) {
		const hash = tokenHash(token);
		const slot = hash % EMBEDDING_DIMENSIONS;
		vector[slot] = (vector[slot] ?? 0) + (hash & 0x80000000 ? -1 : 1);
	}
	const magnitude = Math.sqrt(vector.reduce((total, value) => total + value * value, 0));
	if (magnitude === 0) {
		vector[0] = 1;
		return vector;
	}
	return vector.map((value) => value / magnitude);
}

const testStopWords = new Set([
	"a",
	"an",
	"and",
	"are",
	"as",
	"at",
	"be",
	"can",
	"do",
	"for",
	"from",
	"how",
	"in",
	"is",
	"it",
	"of",
	"on",
	"or",
	"our",
	"the",
	"to",
	"what",
	"when",
	"with",
	"you",
]);

export async function embedTexts(
	ai: WorkersAiEmbeddingBinding | undefined,
	mode: string,
	texts: readonly string[],
): Promise<number[][]> {
	if (texts.length === 0) return [];
	if (texts.some((text) => text.trim().length === 0)) {
		throw new Error("Embedding input cannot contain an empty passage.");
	}
	if (mode === "deterministic") {
		return texts.map(deterministicEmbedding);
	}
	if (!ai) {
		throw new Error(
			"The Workers AI binding is unavailable. Check the AI binding in cloudflare.config.ts.",
		);
	}

	const output = await ai.run(EMBEDDING_MODEL, { text: [...texts] });
	const parsed = modelResultSchema.safeParse(output);
	if (!parsed.success || parsed.data.data.length !== texts.length) {
		throw new Error(`Workers AI must return one ${EMBEDDING_DIMENSIONS}-number vector per input.`);
	}
	return parsed.data.data;
}
