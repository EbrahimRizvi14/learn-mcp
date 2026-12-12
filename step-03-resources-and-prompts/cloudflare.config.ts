import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-03",
		compatibilityDate: "2026-12-12",
		entrypoint,
		env: {
			NOTES: bindings.kv({ id: "local-learn-mcp-step-03-notes" }),
		},
	},
});
