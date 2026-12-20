import { BrowserContext } from "playwright";
/**
 * Start recording the API requests the shared browser page makes (fetch and
 * XHR only), optionally only those whose URL contains `filter`. Useful for
 * learning how a D&D Beyond page talks to its services. Bearer tokens are
 * never recorded: only method, URL, bodies and status.
 */
export declare function startCapture(context: BrowserContext, filter?: string): Promise<string>;
/** Stop recording and return what was captured. */
export declare function stopCapture(context: BrowserContext): Promise<string>;
//# sourceMappingURL=capture.d.ts.map