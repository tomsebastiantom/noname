/**
 * Single entry point for auth's HTTP middleware: guards, deny-unless helpers, the platform-operator
 * guard, the access-token source, verified-token parsing and edge-assertion identity.
 *
 * Callers import from here rather than a specific file, so the module layout inside `http/` can
 * change without touching 66 call sites. Each re-export stays the same module instance, so existing
 * `vi.mock` targets still intercept.
 */
export * from "./deny-unless";
export * from "./deny-unless-document-access";
export * from "./edge-assertion";
export * from "./guards";
export * from "./platform-guard";
export * from "./token-source";
export * from "./verified-token";
