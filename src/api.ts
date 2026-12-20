import { BrowserContext, Page } from "playwright";
import { getPage, isLoggedIn } from "./browser.js";

export interface ApiRequest {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
}

/**
 * Make sure the shared page is a signed-in D&D Beyond page, so that fetches
 * made from it carry the session cookies. Skips the (slow) login check when
 * the page is already on dndbeyond.com.
 */
async function readyPage(context: BrowserContext): Promise<Page> {
  const page = await getPage(context);
  if (page.url().includes("dndbeyond.com")) return page;
  if (!(await isLoggedIn(page))) {
    throw new Error("Not logged in. Please run ddb_login first.");
  }
  return page;
}

/**
 * Call one of D&D Beyond's JSON services (encounter-service, monster-service,
 * and so on) as the signed-in user. These services want a short-lived
 * "cobalt" bearer token, which the auth service issues to a signed-in
 * browser, so the token request and the call both run inside the page.
 * Returns the parsed JSON body, or null for an empty response.
 */
export async function ddbFetch(context: BrowserContext, url: string, request: ApiRequest = {}): Promise<unknown> {
  const page = await readyPage(context);
  const result = await page.evaluate(
    async ({ url, method, body }) => {
      const tokenResp = await fetch("https://auth-service.dndbeyond.com/v1/cobalt-token", {
        method: "POST",
        credentials: "include",
      });
      const token: string | null = tokenResp.ok ? (await tokenResp.json())?.token ?? null : null;
      if (!token) {
        return { ok: false, status: 401, text: "Could not get an auth token from D&D Beyond. The session may have expired: run ddb_login again." };
      }
      const headers: Record<string, string> = { Accept: "application/json", Authorization: `Bearer ${token}` };
      if (body !== undefined) headers["Content-Type"] = "application/json";
      const resp = await fetch(url, {
        method,
        credentials: "include",
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { ok: resp.ok, status: resp.status, text: await resp.text() };
    },
    { url, method: request.method ?? "GET", body: request.body }
  );

  if (!result.ok) {
    const detail = result.text ? `: ${result.text.slice(0, 500)}` : "";
    throw new Error(`D&D Beyond returned ${result.status}${detail}`);
  }
  if (!result.text) return null;
  try {
    return JSON.parse(result.text);
  } catch {
    return result.text;
  }
}

/** Most D&D Beyond services wrap their payload in { data: ... }. */
export function unwrap<T = unknown>(body: unknown): T {
  if (body && typeof body === "object" && "data" in body) {
    return (body as { data: T }).data;
  }
  return body as T;
}
