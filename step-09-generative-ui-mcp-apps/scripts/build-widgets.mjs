import { resolve } from "node:path";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const root = process.cwd();
const widgetRoot = resolve(root, "widgets");
const outputDirectory = resolve(widgetRoot, "dist");
const entries = ["orders-table", "sales-chart", "order-form"];

for (const [index, name] of entries.entries()) {
	await build({
		configFile: false,
		root: widgetRoot,
		base: "",
		plugins: [viteSingleFile()],
		esbuild: { jsx: "automatic" },
		build: {
			outDir: outputDirectory,
			emptyOutDir: index === 0,
			cssCodeSplit: false,
			rollupOptions: { input: resolve(widgetRoot, `${name}.html`) },
		},
	});
}
