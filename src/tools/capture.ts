import { BrowserContext, Request } from "playwright";
import { getPage } from "../browser.js";

interface CapturedRequest {
  method: string;
  url: string;
  requestBody?: string;
  status?: number;
  responseBody?: string;
}

const MAX_BODY = 4000;
const MAX_REQUESTS = 50;

/** Blank out anything that looks like a token or JWT. */
function redact(text: string): string {
  return text
    .replace(/("(?:token|accessToken|access_token|refreshToken|jwt)"\s*:\s*)"[^"]*"/gi, '$1"[redacted]"')
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[redacted]");
}

let captured: CapturedRequest[] = [];
let listener: ((req: Request) => void) | null = null;

/**
 * Start recording the API requests the shared browser page makes (fetch and
 * XHR only), optionally only those whose URL contains `filter`. Useful for
 * learning how a D&D Beyond page talks to its services. Bearer tokens are
 * never recorded: only method, URL, bodies and status.
 */
export async function startCapture(context: BrowserContext, filter?: string): Promise<string> {
  const page = await getPage(context);
  if (listener) page.off("request", listener);
  captured = [];

  listener = (req: Request) => {
    const type = req.resourceType();
    if (type !== "fetch" && type !== "xhr") return;
    if (filter && !req.url().includes(filter)) return;
    // Never record the auth service: its responses are bearer tokens.
    if (req.url().includes("auth-service.dndbeyond.com")) return;
    if (captured.length >= MAX_REQUESTS) return;

    const entry: CapturedRequest = {
      method: req.method(),
      url: req.url(),
      requestBody: req.postData() ? redact(req.postData()!).slice(0, MAX_BODY) : undefined,
    };
    captured.push(entry);

    req
      .response()
      .then(async (resp) => {
        if (!resp) return;
        entry.status = resp.status();
        entry.responseBody = redact(await resp.text().catch(() => "")).slice(0, MAX_BODY);
      })
      .catch(() => {});
  };
  page.on("request", listener);

  return `Recording API requests${filter ? ` whose URL contains "${filter}"` : ""}. Use the page, then call ddb_capture_requests with action "stop" to see them.`;
}

/** Stop recording and return what was captured. */
export async function stopCapture(context: BrowserContext): Promise<string> {
  const page = await getPage(context);
  if (listener) {
    page.off("request", listener);
    listener = null;
  }
  // Give in-flight responses a moment to finish.
  await page.waitForTimeout(1000);
  const result = captured;
  captured = [];
  if (!result.length) return "No matching API requests were recorded.";
  return JSON.stringify(result, null, 2);
}
