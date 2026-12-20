import { BrowserContext } from "playwright";
export interface ApiRequest {
    method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    body?: unknown;
}
/**
 * Call one of D&D Beyond's JSON services (encounter-service, monster-service,
 * and so on) as the signed-in user. These services want a short-lived
 * "cobalt" bearer token, which the auth service issues to a signed-in
 * browser, so the token request and the call both run inside the page.
 * Returns the parsed JSON body, or null for an empty response.
 */
export declare function ddbFetch(context: BrowserContext, url: string, request?: ApiRequest): Promise<unknown>;
/** Most D&D Beyond services wrap their payload in { data: ... }. */
export declare function unwrap<T = unknown>(body: unknown): T;
//# sourceMappingURL=api.d.ts.map