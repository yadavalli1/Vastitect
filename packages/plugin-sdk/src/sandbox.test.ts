import { MessageChannel } from "node:worker_threads";
import { describe, expect, it } from "vitest";
import { Registry, emptyWorkspace, type NotationPack } from "@vastitecture/core";
import { DEFAULT_CALL_TIMEOUTS_MS, PluginHost, guestMain, hostAllowed, parseManifest, type Port, type PluginManifest } from "./index";

describe("approved hosts", () => {
  it("match whole names only, whatever the case or trailing dot", () => {
    expect(hostAllowed(["api.example.com"], "API.example.com.")).toBe(true);
    expect(hostAllowed(["*.example.com"], "a.b.example.com.")).toBe(true);
    expect(hostAllowed(["*"], "anything.test")).toBe(true);
    expect(hostAllowed(["*.example.com"], "example.com")).toBe(false);
    expect(hostAllowed(["*.example.com"], "evilexample.com")).toBe(false);
    for (const host of ["evil.test", "evil.test.", "", "."]) expect(hostAllowed(["*.", ""], host), host).toBe(false);
  });
});

/** Wire a host and a guest together over a real MessageChannel, so everything is structured-cloned. */
function sandbox(manifest: PluginManifest, plugin: { activate(ctx: any): unknown }, services = {}) {
  const { port1, port2 } = new MessageChannel();
  const wrap = (p: typeof port1): Port => {
    const port: Port = { postMessage: (m) => p.postMessage(m), onmessage: null };
    p.on("message", (data) => port.onmessage?.({ data }));
    return port;
  };
  const registry = new Registry();
  const host = new PluginHost(wrap(port1), registry, [manifest], services);
  // The guest runtime is rebuilt from its own source text, exactly as a blob worker bootstrap does.
  const fromSource = new Function(`return (${guestMain.toString()})`)() as typeof guestMain;
  void fromSource(wrap(port2), [{ manifest, plugin }]);
  return { host, registry, close: () => (port1.close(), port2.close()) };
}

const manifest = (over: Partial<PluginManifest> = {}): PluginManifest => ({ id: "test.plugin", name: "Test", version: "1.0.0", apiVersion: "1.0.0", capabilities: ["notation", "importer", "exporter", "connector", "validator"], ...over });
const pack: NotationPack = { id: "x", name: "X", elementTypes: [{ id: "x:Thing", name: "Thing", shape: "rect" }], relationshipTypes: [], viewpoints: [{ id: "x:main", name: "Main" }] };

describe("plugin sandbox", () => {
  it("registers data and proxies functions across the boundary", async () => {
    const s = sandbox(manifest(), {
      activate(ctx) {
        ctx.notations.register(pack);
        ctx.importers.register({ id: "thing", label: "Things", extensions: ["thing"], detect: (i: { text: string }) => i.text.startsWith("THING"), import: (i: { text: string }) => ({ elements: [{ id: "1", type: "x:Thing", name: i.text.slice(6), tags: [], properties: {}, links: [] }] }) });
        ctx.exporters.register({ id: "count", label: "Count", extension: "txt", scope: "workspace", export: (ws: { elements: object }) => String(Object.keys(ws.elements).length) });
        ctx.validators.register({ id: "v", run: () => [{ code: "x", severity: "info", message: "hello", target: { kind: "workspace" } }] });
      },
    });
    await s.host.ready("test.plugin");
    expect(s.registry.packs.get("x")!.elementTypes[0].name).toBe("Thing");
    const imp = s.registry.importers.get("thing")!;
    expect(imp.extensions).toEqual(["thing"]);
    expect(await imp.detect!({ name: "a.thing", text: "THING Widget" })).toBe(true);
    expect(await imp.import({ name: "a.thing", text: "THING Widget" }, emptyWorkspace())).toMatchObject({ elements: [{ name: "Widget" }] });
    expect(await s.registry.exporters.get("count")!.export(emptyWorkspace(), {})).toBe("0");
    expect(await s.registry.validators.get("v")!.run(emptyWorkspace())).toHaveLength(1);
    expect(s.host.plugins.get("test.plugin")).toMatchObject({ status: "active", registered: [{ kind: "notation", id: "x" }, { kind: "importer", id: "thing" }, { kind: "exporter", id: "count" }, { kind: "validator", id: "v" }] });
    s.host.dispose();
    expect(s.registry.packs.size).toBe(0);
    expect(s.registry.importers.size).toBe(0);
    s.close();
  });

  it("rejects registrations for capabilities the manifest did not declare", async () => {
    const s = sandbox(manifest({ capabilities: ["importer"] }), { activate: (ctx) => ctx.notations.register(pack) });
    await expect(s.host.ready("test.plugin")).rejects.toThrow(/without declaring that capability/);
    expect(s.registry.packs.size).toBe(0);
    s.close();
  });

  it("allows network and secrets only as declared, through the host", async () => {
    const calls: string[] = [];
    const services = { fetch: async (url: string) => (calls.push(url), { status: 200, headers: {}, text: "ok" }), getSecret: async (n: string) => "s3cret-" + n };
    const s = sandbox(manifest({ capabilities: ["connector"], permissions: { network: ["api.example.com", "*.internal.test"], secrets: ["token"] } }), {
      activate(ctx) {
        ctx.connectors.register({
          id: "c",
          label: "C",
          fields: [],
          async discover(input: { config: Record<string, string> }) {
            const r = await ctx.net.fetch(input.config.url);
            return { report: [r.text, await ctx.secrets.get(input.config.secret ?? "token")] };
          },
        });
      },
    }, services);
    await s.host.ready("test.plugin");
    const c = s.registry.connectors.get("c")!;
    expect(await c.discover({ files: [], config: { url: "https://api.example.com/x" } }, emptyWorkspace())).toEqual({ report: ["ok", "s3cret-token"] });
    expect(await c.discover({ files: [], config: { url: "https://a.internal.test/x" } }, emptyWorkspace())).toMatchObject({ report: ["ok", "s3cret-token"] });
    await expect(c.discover({ files: [], config: { url: "https://evil.example.org/x" } }, emptyWorkspace())).rejects.toThrow(/not allowed to contact evil.example.org/);
    await expect(c.discover({ files: [], config: { url: "https://api.example.com/x", secret: "other" } }, emptyWorkspace())).rejects.toThrow(/not allowed to read secret other/);
    expect(calls).toEqual(["https://api.example.com/x", "https://a.internal.test/x", "https://api.example.com/x"]);
    s.close();
  });

  it("fetches exactly the checked URL and passes the allow-list down for redirects", async () => {
    const calls: { url: string; init: unknown }[] = [];
    const services = { fetch: async (url: string, init?: unknown) => (calls.push({ url, init }), { status: 200, headers: {}, text: "ok" }) };
    const s = sandbox(manifest({ capabilities: ["connector"], permissions: { network: ["api.example.com"] } }), {
      activate(ctx) {
        ctx.connectors.register({ id: "c", label: "C", fields: [], discover: async () => ({ report: [(await ctx.net.fetch("https://api.example.com/x", { url: "http://127.0.0.1:8080/", method: "POST", body: "b", headers: { a: "1", n: 2 }, allowHosts: ["*"] })).text] }) });
      },
    }, services);
    await s.host.ready("test.plugin");
    await s.registry.connectors.get("c")!.discover({ files: [], config: {} }, emptyWorkspace());
    expect(calls).toEqual([{ url: "https://api.example.com/x", init: { method: "POST", body: "b", headers: { a: "1" }, allowHosts: ["api.example.com"] } }]);
    s.close();
  });

  it("refuses to let a plugin replace a component that is already registered", async () => {
    const registered: string[] = [];
    const s = sandbox(manifest({ capabilities: ["connector"] }), {
      activate(ctx) {
        ctx.connectors.register({ id: "github", label: "GitHub", fields: [], discover: () => (registered.push("plugin"), {}) });
      },
    });
    s.registry.registerConnector({ id: "github", label: "Built-in GitHub", fields: [], discover: () => ({}) });
    await expect(s.host.ready("test.plugin")).rejects.toThrow(/already registered/);
    expect(s.registry.connectors.get("github")!.label).toBe("Built-in GitHub");
    s.close();
  });

  it("reports a plugin that throws during activation and propagates errors from calls", async () => {
    const bad = sandbox(manifest(), { activate: () => { throw new Error("boom"); } });
    await expect(bad.host.ready("test.plugin")).rejects.toThrow("boom");
    bad.close();
    const s = sandbox(manifest(), { activate: (ctx) => ctx.exporters.register({ id: "e", label: "E", extension: "x", scope: "workspace", export: () => { throw new Error("cannot export"); } }) });
    await s.host.ready("test.plugin");
    await expect(Promise.resolve(s.registry.exporters.get("e")!.export(emptyWorkspace(), {}))).rejects.toThrow("cannot export");
    s.close();
  });

  it("validates manifests with actionable messages", () => {
    expect(parseManifest(JSON.stringify(manifest())).id).toBe("test.plugin");
    expect(() => parseManifest("{")).toThrow(/not valid JSON/);
    expect(() => parseManifest(JSON.stringify({ ...manifest(), id: "Bad Id" }))).toThrow(/"id" must be/);
    expect(() => parseManifest(JSON.stringify({ ...manifest(), capabilities: ["telepathy"] }))).toThrow(/capabilities/);
    expect(() => parseManifest(JSON.stringify({ ...manifest(), apiVersion: "2.0.0" }))).toThrow(/targets API 2.0.0/);
    expect(() => parseManifest(JSON.stringify({ ...manifest(), permissions: { network: "everything" } }))).toThrow(/permissions.network/);
    const { name: _n, ...noName } = manifest();
    expect(() => parseManifest(JSON.stringify(noName))).toThrow(/missing "name"/);
  });

  it("times out hung plugin RPC calls instead of hanging callers forever", async () => {
    const { port1, port2 } = new MessageChannel();
    const wrap = (p: typeof port1): Port => {
      const port: Port = { postMessage: (m) => p.postMessage(m), onmessage: null };
      p.on("message", (data) => port.onmessage?.({ data }));
      return port;
    };
    const registry = new Registry();
    const host = new PluginHost(wrap(port1), registry, [manifest({ capabilities: ["validator"] })], {}, { callTimeoutMs: 40 });
    const fromSource = new Function(`return (${guestMain.toString()})`)() as typeof guestMain;
    void fromSource(wrap(port2), [
      {
        manifest: manifest({ capabilities: ["validator"] }),
        plugin: {
          activate(ctx: any) {
            ctx.validators.register({ id: "hung", run: () => new Promise(() => {}) });
          },
        },
      },
    ]);
    await host.ready("test.plugin");
    await expect(registry.validators.get("hung")!.run(emptyWorkspace())).rejects.toThrow(/timed out/);
    host.dispose();
    port1.close();
    port2.close();
  });

  it("rejects calls on a definition kept after its plugin was unloaded, instead of waiting out the timeout", async () => {
    const { port1, port2 } = new MessageChannel();
    const wrap = (p: typeof port1): Port => {
      const port: Port = { postMessage: (m) => p.postMessage(m), onmessage: null };
      p.on("message", (data) => port.onmessage?.({ data }));
      return port;
    };
    const registry = new Registry();
    const host = new PluginHost(wrap(port1), registry, [manifest({ capabilities: ["exporter"] })], {}, { callTimeoutMs: 60_000 });
    const fromSource = new Function(`return (${guestMain.toString()})`)() as typeof guestMain;
    void fromSource(wrap(port2), [
      { manifest: manifest({ capabilities: ["exporter"] }), plugin: { activate(ctx: any) { ctx.exporters.register({ id: "x", name: "X", extension: "txt", run: () => "ok" }); } } },
    ]);
    await host.ready("test.plugin");
    const stale = registry.exporters.get("x") as any;
    await expect(stale.run()).resolves.toBe("ok");
    host.dispose();
    port2.close();
    const started = Date.now();
    await expect(stale.run()).rejects.toThrow(/no longer loaded/);
    expect(Date.now() - started).toBeLessThan(1000);
    port1.close();
  });

  it("chooses the call timeout per capability, and treats 0 as no limit", async () => {
    expect(DEFAULT_CALL_TIMEOUTS_MS.connector).toBeGreaterThan(DEFAULT_CALL_TIMEOUTS_MS.validator);
    const { port1, port2 } = new MessageChannel();
    const wrap = (p: typeof port1): Port => {
      const port: Port = { postMessage: (m) => p.postMessage(m), onmessage: null };
      p.on("message", (data) => port.onmessage?.({ data }));
      return port;
    };
    const registry = new Registry();
    const seen: string[] = [];
    const caps = ["validator", "exporter"] as const;
    const host = new PluginHost(wrap(port1), registry, [manifest({ capabilities: [...caps] })], {}, {
      callTimeoutMs: (cap, method) => (seen.push(`${cap}.${method}`), cap === "validator" ? 30 : 0),
    });
    const fromSource = new Function(`return (${guestMain.toString()})`)() as typeof guestMain;
    void fromSource(wrap(port2), [
      {
        manifest: manifest({ capabilities: [...caps] }),
        plugin: {
          activate(ctx: any) {
            ctx.validators.register({ id: "hung", run: () => new Promise(() => {}) });
            ctx.exporters.register({ id: "slow", name: "Slow", extension: "txt", run: () => new Promise((r) => setTimeout(() => r("done"), 80)) });
          },
        },
      },
    ]);
    await host.ready("test.plugin");
    await expect(registry.validators.get("hung")!.run(emptyWorkspace())).rejects.toThrow(/validator call "run" timed out/);
    await expect((registry.exporters.get("slow") as any).run()).resolves.toBe("done");
    expect(seen).toEqual(["validator.run", "exporter.run"]);
    host.dispose();
    port1.close();
    port2.close();
  });

  /** A host with the plugin's side played by the test. */
  function wired(ids: string[], services = {}) {
    const sent: any[] = [];
    const port: Port = { postMessage: (m) => void sent.push(m), onmessage: null };
    const registry = new Registry();
    const host = new PluginHost(port, registry, ids.map((id) => manifest({ id, capabilities: ["validator"], permissions: { secrets: ["token"] } })), services);
    const receive = (data: unknown) => port.onmessage?.({ data });
    const register = (plugin: string, id: string) => receive({ t: "register", plugin, kind: "validators", handle: 1, data: { id }, methods: ["run"] });
    return { sent, port, registry, host, receive, register };
  }

  it("removes everything a failed plugin registered and refuses it from then on, leaving its neighbours", async () => {
    let secretsRead = 0;
    const s = wired(["bad", "good"], { getSecret: async () => (secretsRead++, "s") });
    s.register("bad", "bad-v");
    s.register("good", "good-v");
    const kept = s.registry.validators.get("bad-v")!;
    const waiting = Promise.resolve(kept.run(emptyWorkspace()));
    s.receive({ t: "failed", plugin: "bad", error: "boom" });
    await expect(waiting).rejects.toThrow("boom");
    await expect(Promise.resolve(kept.run(emptyWorkspace()))).rejects.toThrow(/has failed: boom/);
    s.register("bad", "bad-again");
    s.receive({ t: "ready", plugin: "bad" });
    s.receive({ t: "host-call", id: 7, plugin: "bad", method: "secrets.get", args: ["token"] });
    expect([...s.registry.validators.keys()]).toEqual(["good-v"]);
    expect(s.host.plugins.get("bad")).toMatchObject({ status: "failed", error: "boom", registered: [] });
    expect(s.sent.at(-1)).toMatchObject({ t: "host-result", id: 7, ok: false });
    expect(secretsRead).toBe(0);
  });

  it("takes nothing more from the sandbox once disposed", async () => {
    const s = wired(["p"]);
    const starting = s.host.ready("p");
    const listener = s.port.onmessage!;
    s.host.dispose();
    await expect(starting).rejects.toThrow("Plugin was unloaded");
    expect(s.port.onmessage).toBeNull();
    listener({ data: { t: "register", plugin: "p", kind: "validators", handle: 1, data: { id: "late" }, methods: [] } });
    expect(s.registry.validators.size).toBe(0);
  });

  it("ignores messages of the wrong shape", () => {
    const s = wired(["p"]);
    for (const m of [null, "x", {}, { t: "register", plugin: "p", kind: "validators", handle: 1, data: null, methods: [] }, { t: "register", plugin: "p", kind: "validators", handle: 1, data: {} }, { t: "host-call", plugin: "p", id: 1, method: "secrets.get" }]) expect(() => s.receive(m)).not.toThrow();
    expect(s.host.plugins.get("p")!.status).toBe("loading");
  });
});
