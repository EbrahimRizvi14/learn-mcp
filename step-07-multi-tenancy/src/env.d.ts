export {};

declare global {
	namespace Cloudflare {
		interface Env {
			HYPERDRIVE?: Hyperdrive;
			HYPERDRIVE_ENTERPRISE?: Hyperdrive;
			SETTINGS_CACHE?: KVNamespace;
		}
	}
}
