import { describe, expect, it } from "vitest";
import { offersModel, testConnection, type Fetcher } from "./index";

const ask = (text: string, status = 200) => {
  const calls: Parameters<Fetcher>[] = [];
  const fetcher: Fetcher = async (...args) => (calls.push(args), { status, text });
  return { calls, result: testConnection({ baseUrl: "http://llm.test/v1/", apiKey: "k" }, fetcher) };
};

describe("model discovery", () => {
  it("asks /models with the key and returns the names sorted, once each", async () => {
    const { calls, result } = ask(JSON.stringify({ data: [{ id: "qwen3" }, { id: "llama3.1" }, { id: "qwen3" }, { name: "no id" }, null] }));
    expect(await result).toMatchObject({ ok: true, models: ["llama3.1", "qwen3"] });
    expect(calls[0][0]).toBe("http://llm.test/v1/models");
    expect(calls[0][1]).toMatchObject({ method: "GET", headers: { Authorization: "Bearer k" } });
  });
  it("reads a bare list, and Ollama's null as no models", async () => {
    expect((await ask('[{"id":"a"}]').result).models).toEqual(["a"]);
    expect((await ask('{"object":"list","data":null}').result).models).toEqual([]);
  });
  it("is still connected when the answer is not a model list", async () => {
    for (const text of ["<html>", "{}", "null", '{"data":"x"}']) {
      const r = await ask(text).result;
      expect(r.ok).toBe(true);
      expect(r.models).toBeUndefined();
    }
  });
  it("reports a rejected key and a missing address", async () => {
    expect(await ask("", 401).result).toMatchObject({ ok: false, error: "The endpoint rejected the API key" });
    expect(await ask("nope", 404).result).toMatchObject({ ok: false, error: "HTTP 404: nope" });
  });
  it("knows that Ollama's :latest can be left out", () => {
    expect(offersModel(["llama3.1:latest"], "llama3.1")).toBe(true);
    expect(offersModel(["llama3.1:8b"], "llama3.1")).toBe(false);
  });
});
