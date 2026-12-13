import { readFile } from "node:fs/promises";
import { embedTexts } from "../src/embeddings.ts";
import { policyDocuments } from "../src/policies.ts";
import { rankPassages } from "../src/retrieval-eval.ts";

const accountId = process.env.WORKERS_AI_ACCOUNT_ID;
const apiToken = process.env.WORKERS_AI_API_TOKEN;
const mode =
	process.argv.includes("--deterministic") || process.env.TEST_EMBEDDER === "deterministic"
		? "deterministic"
		: "workers-ai";
const evaluation = JSON.parse(
	await readFile(new URL("../evals/retrieval.json", import.meta.url), "utf8"),
);
if (!Array.isArray(evaluation.questions) || evaluation.questions.length !== 12) {
	throw new Error("The retrieval evaluation must contain exactly twelve questions.");
}
const threshold = Number(process.env.RETRIEVAL_THRESHOLD ?? evaluation.threshold ?? "0.45");
if (!Number.isFinite(threshold) || threshold < -1 || threshold > 1) {
	throw new Error("RETRIEVAL_THRESHOLD must be a number from -1 to 1.");
}

const inputs = [];
for (const company of ["shared", "enterprise"]) {
	for (const document of policyDocuments[company]) {
		for (const [index, content] of document.lines.entries()) {
			inputs.push({ company, document: document.title, line: index + 1, content });
		}
	}
}
const questionOffset = inputs.length;
for (const item of evaluation.questions) inputs.push({ query: item.query });

const ai =
	mode === "deterministic"
		? undefined
		: {
				async run(model, body) {
					if (!accountId || !apiToken) {
						throw new Error(
							"Set WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN, or set TEST_EMBEDDER=deterministic.",
						);
					}
					const response = await fetch(
						`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`,
						{
							method: "POST",
							headers: { authorization: `Bearer ${apiToken}`, "content-type": "application/json" },
							body: JSON.stringify(body),
						},
					);
					const payload = await response.json();
					if (!response.ok || payload.success !== true || !payload.result) {
						throw new Error(`Workers AI embedding request failed with HTTP ${response.status}.`);
					}
					return payload.result;
				},
			};

const vectors = await embedTexts(
	ai,
	mode,
	inputs.map((item) => item.content ?? item.query),
);
const passages = inputs.slice(0, questionOffset).map((passage, index) => ({
	company: passage.company,
	document: passage.document,
	line: passage.line,
	vector: vectors[index] ?? [],
}));

let answerableTotal = 0;
let answerableHits = 0;
let abstainTotal = 0;
let correctAbstentions = 0;
for (const [index, question] of evaluation.questions.entries()) {
	const queryVector = vectors[questionOffset + index];
	if (!queryVector) throw new Error(`Missing embedding for evaluation question ${index + 1}.`);
	const matches = rankPassages(passages, question.company, queryVector);
	const top = matches[0];
	if (question.expected === "abstain") {
		abstainTotal += 1;
		const correct = !top || top.similarity < threshold;
		if (correct) correctAbstentions += 1;
		console.log(
			`${correct ? "PASS" : "FAIL"} ${question.company} abstain (top similarity ${top?.similarity.toFixed(3) ?? "none"})`,
		);
	} else {
		answerableTotal += 1;
		const found = matches.some(
			(passage) =>
				passage.document === question.expected.document &&
				passage.line === question.expected.line &&
				passage.similarity >= threshold,
		);
		if (found) answerableHits += 1;
		console.log(
			`${found ? "PASS" : "FAIL"} ${question.company} ${question.expected.document}:${question.expected.line} in top three${top ? ` (best ${top.document}:${top.line}, ${top.similarity.toFixed(3)})` : ""}`,
		);
	}
}

const recall = answerableHits / answerableTotal;
console.log(
	`Answerable found in top three: ${answerableHits}/${answerableTotal} (${(recall * 100).toFixed(0)}%)`,
);
console.log(`Correct abstentions: ${correctAbstentions}/${abstainTotal}`);
console.log(`Embedder: ${mode}; threshold: ${threshold}`);
if (
	recall < evaluation.minimumAnswerableRecall ||
	correctAbstentions < evaluation.minimumCorrectAbstentions
) {
	process.exitCode = 1;
}
