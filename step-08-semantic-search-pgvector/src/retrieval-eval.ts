export interface PassageVector {
	company: string;
	document: string;
	line: number;
	vector: readonly number[];
}

export interface RankedPassage extends Omit<PassageVector, "vector"> {
	similarity: number;
}

export function cosineSimilarity(left: readonly number[], right: readonly number[]): number {
	if (left.length !== right.length || left.length === 0) {
		throw new Error("Cosine similarity requires non-empty vectors with the same dimensions.");
	}
	let dot = 0;
	let leftLength = 0;
	let rightLength = 0;
	for (let index = 0; index < left.length; index += 1) {
		const a = left[index] ?? 0;
		const b = right[index] ?? 0;
		dot += a * b;
		leftLength += a * a;
		rightLength += b * b;
	}
	const denominator = Math.sqrt(leftLength) * Math.sqrt(rightLength);
	return denominator === 0 ? 0 : dot / denominator;
}

export function rankPassages(
	passages: readonly PassageVector[],
	company: string,
	queryVector: readonly number[],
	limit = 3,
): RankedPassage[] {
	return passages
		.filter((passage) => passage.company === company)
		.map(({ vector, ...passage }) => ({
			...passage,
			similarity: cosineSimilarity(queryVector, vector),
		}))
		.sort(
			(left, right) =>
				right.similarity - left.similarity ||
				left.document.localeCompare(right.document) ||
				left.line - right.line,
		)
		.slice(0, limit);
}
