import { useApp } from "@modelcontextprotocol/ext-apps/react";
import type { App } from "@modelcontextprotocol/ext-apps";
import { useEffect, useState } from "react";

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function resultPayload(value: unknown): unknown {
	if (!isRecord(value)) return null;
	if (value.structuredContent !== undefined) return value.structuredContent;
	if (!Array.isArray(value.content)) return null;
	for (const block of value.content) {
		if (!isRecord(block) || block.type !== "text" || typeof block.text !== "string") continue;
		try {
			return JSON.parse(block.text) as unknown;
		} catch {
			return block.text;
		}
	}
	return null;
}

export function resultText(value: unknown): string | null {
	if (!isRecord(value) || !Array.isArray(value.content)) return null;
	const block = value.content.find(
		(item): item is Record<string, unknown> =>
			isRecord(item) && item.type === "text" && typeof item.text === "string",
	);
	return block && typeof block.text === "string" ? block.text : null;
}

export function useMcpWidget(name: string): {
	app: App | null;
	isConnected: boolean;
	connectionError: string | null;
	payload: unknown;
	toolError: string | null;
	theme: string;
} {
	const [payload, setPayload] = useState<unknown>(null);
	const [toolError, setToolError] = useState<string | null>(null);
	const [theme, setTheme] = useState("light");
	const { app, isConnected, error } = useApp({
		appInfo: { name, version: "1.0.0" },
		capabilities: {},
		onAppCreated: (instance) => {
			instance.ontoolresult = (result) => {
				if (result.isError) {
					setToolError(resultText(result) ?? "The server could not complete this request.");
					return;
				}
				setToolError(null);
				setPayload(resultPayload(result));
			};
			instance.onhostcontextchanged = (context) => setTheme(context.theme ?? "light");
		},
	});

	useEffect(() => {
		const initialTheme = app?.getHostContext()?.theme;
		if (initialTheme) setTheme(initialTheme);
	}, [app]);

	return {
		app,
		isConnected,
		connectionError: error?.message ?? null,
		payload,
		toolError,
		theme,
	};
}
