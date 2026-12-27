// Bun test reads the test environment settings below from this preload. Keep it in sync with
// the Vitest config's `env.MANIFEST_STORE`: tests must never touch the real manifest store.
process.env.MANIFEST_STORE = "memory";
