export {};

declare global {
	namespace Cloudflare {
		interface Env {
			HYPERDRIVE?: Hyperdrive;
		}
	}
}
