export {};

declare global {
	namespace Cloudflare {
		interface Env {
			DATABASE_URL: string;
		}
	}
}
