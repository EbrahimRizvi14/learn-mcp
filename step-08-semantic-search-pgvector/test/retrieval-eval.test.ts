import { expect, it } from "vite-plus/test";
import evaluation from "../evals/retrieval.json";
import { deterministicEmbedding } from "../src/embeddings.ts";
import { policyDocuments } from "../src/policies.ts";
import { rankPassages, type PassageVector } from "../src/retrieval-eval.ts";

const passages: PassageVector[] = (["shared", "enterprise"] as const).flatMap((company) =>
	policyDocuments[company].flatMap((document) =>
		document.lines.map((content, index) => ({
			company,
			document: document.title,
			line: index + 1,
			vector: deterministicEmbedding(content),
		})),
	),
);

it("keeps six retrieval questions for each company and both abstentions", () => {
	expect(evaluation.questions).toHaveLength(12);
	expect(evaluation.questions.filter((question) => question.company === "shared")).toHaveLength(6);
	expect(evaluation.questions.filter((question) => question.company === "enterprise")).toHaveLength(
		6,
	);
	expect(evaluation.questions.filter((question) => question.expected === "abstain")).toHaveLength(
		2,
	);
});

it("passes answerable questions and abstentions with the deterministic CI embedder", () => {
	let answerableCount = 0;
	let answerableHits = 0;
	let abstentionCount = 0;
	let correctAbstentions = 0;

	for (const question of evaluation.questions) {
		const ranked = rankPassages(passages, question.company, deterministicEmbedding(question.query));
		const closest = ranked[0];
		const expected = question.expected;
		if (typeof expected === "string") {
			abstentionCount += 1;
			if (!closest || closest.similarity < evaluation.threshold) correctAbstentions += 1;
			continue;
		}

		answerableCount += 1;
		if (
			ranked.some(
				(passage) =>
					passage.document === expected.document &&
					passage.line === expected.line &&
					passage.similarity >= evaluation.threshold,
			)
		) {
			answerableHits += 1;
		}
	}

	expect(answerableHits / answerableCount).toBeGreaterThanOrEqual(
		evaluation.minimumAnswerableRecall,
	);
	expect(correctAbstentions).toBeGreaterThanOrEqual(evaluation.minimumCorrectAbstentions);
});
