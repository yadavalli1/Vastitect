import { afterEach, describe, expect, it, vi } from "vitest";
import { httpFetch } from "./platform";

afterEach(() => vi.unstubAllGlobals());

/** A stand-in for the browser's fetch: `redirect: "error"` fails instead of contacting the target. */
function stub() {
  const contacted: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    contacted.push(new URL(url).hostname);
    if (url.endsWith("/redirect")) {
      if (init.redirect === "error") throw new TypeError("Failed to fetch");
      contacted.push("localhost");
    }
    return new Response("ok");
  });
  return contacted;
}

describe("httpFetch in the browser", () => {
  it("contacts only a plugin's approved hosts, also when one of them redirects", async () => {
    const contacted = stub();
    const init = { allowHosts: ["api.example.com"] };
    expect((await httpFetch("https://api.example.com/x", init)).text).toBe("ok");
    await expect(httpFetch("https://evil.test/", init)).rejects.toThrow(/not allowed to contact evil.test/);
    await expect(httpFetch("https://api.example.com/redirect", init)).rejects.toThrow();
    expect(contacted).toEqual(["api.example.com", "api.example.com"]);
  });

  it("follows redirects when every host is approved", async () => {
    stub();
    expect((await httpFetch("https://api.example.com/redirect", { allowHosts: ["*"] })).status).toBe(200);
    expect((await httpFetch("https://api.example.com/redirect")).status).toBe(200);
  });
});
