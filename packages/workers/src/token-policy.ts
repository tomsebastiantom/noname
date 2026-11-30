import type { TokenPolicy } from "@noname/auth";

/**
 * Where the edge will read a bearer token.
 *
 * The extractor used to accept a header, a query parameter and a cookie unconditionally, so every surface accepted all
 * three whether or not that was intended (AUTH-07). The policy is stated here, once, so it can be reviewed as a trust
 * decision rather than inferred from the extractor.
 */
export const EDGE_TOKEN_POLICY: TokenPolicy = { sources: ["header", "cookie", "query"] };
