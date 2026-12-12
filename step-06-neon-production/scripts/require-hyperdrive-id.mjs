if (!process.env.HYPERDRIVE_ID) {
	throw new Error("Set HYPERDRIVE_ID to this step's Hyperdrive configuration before deploying.");
}
