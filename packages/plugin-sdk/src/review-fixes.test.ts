/** Regression tests for the plugin SDK findings of the December 2026 repository review. */
import { describe, expect, it } from "vitest";
import { Registry } from "@vastitecture/core";
import { BLOCKED_GLOBALS, PluginHost, activate, definePlugin, guestMain, parseManifest, type PluginManifest, type Port } from "./index";

const manifest = (over: Partial<PluginManifest> = {}): PluginManifest => ({ id: "t", name: "T", version: "1.0.0", apiVersion: "1.0.0", capabilities: ["connector"], permissions: { network: ["*"] }, ...over });
/** A port whose posted messages are collected. */
const port = () => {
  const sent: any[] = [];
  const p: Port = { postMessage: (m) => sent.push(m), onmessage: null };
  return { p, sent };
};
const settle = () => new Promise((r) => setTimeout(r, 5));

describe("ctx.net.fetch", () => {
  const bad = ["file:///etc/passwd", "ftp://a.test/x", "data:text/plain,hi", "blob:https://a.test/1", "javascript:alert(1)"];
  it("allows only http and https, also with a * host entry", async () => {
    const urls: string[] = [];
    const services = { fetch: async (url: string) => (urls.push(url), { status: 200, headers: {}, text: "" }) };
    let ctx: any;
    await activate(definePlugin({ manifest: manifest(), activate: (c) => void (ctx = c) }), new Registry(), services);
    const { p, sent } = port();
    new PluginHost(p, new Registry(), [manifest()], services);
    for (const [i, url] of bad.entries()) {
      await expect(ctx.net.fetch(url), url).rejects.toThrow(/http/);
      p.onmessage!({ data: { t: "host-call", id: i, plugin: "t", method: "net.fetch", args: [url] } });
    }
    await settle();
    expect(sent.map((m) => m.ok)).toEqual(bad.map(() => false));
    expect(urls).toEqual([]);
    await ctx.net.fetch("HTTPS://a.test/x");
    await ctx.net.fetch("http://a.test/x");
    expect(urls).toHaveLength(2);
  });
});

describe("the worker sandbox", () => {
  it("removes every network and storage global", () => {
    for (const g of ["WebSocket", "WebSocketStream", "EventSource", "indexedDB", "caches", "storageBuckets"]) expect(BLOCKED_GLOBALS, g).toContain(g);
  });
});

describe("PluginHost.ready", () => {
  it("answers every caller that waits for the same plugin", async () => {
    for (const [message, how] of [[{ t: "ready", plugin: "t" }, "ok"], [{ t: "failed", plugin: "t", error: "boom" }, "boom"]] as const) {
      const { p } = port();
      const host = new PluginHost(p, new Registry(), [manifest()]);
      const seen = [host.ready("t", 200), host.ready("t", 200)].map((x) => x.then(() => "ok", (e) => e.message));
      p.onmessage!({ data: message });
      expect(await Promise.all(seen)).toEqual([how, how]);
    }
    const { p } = port();
    const host = new PluginHost(p, new Registry(), [manifest()]);
    // one caller giving up does not take the others with it
    const short = host.ready("t", 5).catch((e) => e.message), long = host.ready("t", 500).then(() => "ok");
    expect(await short).toMatch(/did not start/);
    p.onmessage!({ data: { t: "ready", plugin: "t" } });
    expect(await long).toBe("ok");
  });
});

describe("ctx.log in the sandbox", () => {
  it("never fails the plugin, whatever is logged", async () => {
    const { p, sent } = port();
    const loop: Record<string, unknown> = { a: 1 };
    loop.self = loop;
    const guest = new Function(`return (${guestMain.toString()})`)() as typeof guestMain;
    await guest(p, [{ manifest: { id: "t" }, plugin: { activate: (ctx: any) => ctx.log("x", loop, 10n, { n: 1n }, undefined, new Error("bad"), { ok: true }, { toJSON() { throw new Error("no"); } }) } }]);
    expect(sent.map((m) => m.t)).toEqual(["host-call", "ready"]);
    const args = sent[0].args as string[];
    expect(args.every((a) => typeof a === "string")).toBe(true);
    expect(args[0]).toBe("x");
    expect(args[2]).toBe("10");
    expect(args[5]).toContain("bad");
    expect(args[6]).toBe('{"ok":true}');
  });
});

describe("plugin.json", () => {
  const good = { id: "a.b", name: "A", version: "1.0.0", apiVersion: "1.0.0", capabilities: ["validator"], description: "Text", entry: "index.js" };

  it("must hold text where the app shows or uses text", () => {
    expect(parseManifest(JSON.stringify(good))).toEqual(good);
    // An object here used to reach the approval dialog, which cannot show it, and took the whole app down.
    for (const key of ["name", "version", "apiVersion", "description", "entry"])
      for (const bad of [{ a: 1 }, ["x"], 1, null]) expect(() => parseManifest(JSON.stringify({ ...good, [key]: bad })), `${key}: ${JSON.stringify(bad)}`).toThrow(`plugin.json "${key}" must be text`);
    for (const key of ["name", "version"]) expect(() => parseManifest(JSON.stringify({ ...good, [key]: " " }))).toThrow(`plugin.json "${key}" must not be empty`);
  });

  it("must be an object, and so must its permissions", () => {
    for (const bad of ["null", "[]", "3", '"x"']) expect(() => parseManifest(bad), bad).toThrow("plugin.json must be a JSON object");
    for (const permissions of ["x", ["a"], 3]) expect(() => parseManifest(JSON.stringify({ ...good, permissions }))).toThrow('"permissions" must be an object');
  });
});
