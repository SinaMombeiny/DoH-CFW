import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";

const env = { DNS_PATH: "/secret", UPSTREAM: "https://upstream.test/dns" } as unknown as Env;
const mime = "application/dns-message";
const query = "AAABAAABAAAAAAAAA3d3dwdleGFtcGxlA2NvbQAAAQAB";

const call = (path: string, init?: RequestInit) =>
  worker.fetch(new Request(`https://w.test${path}`, init) as Parameters<typeof worker.fetch>[0], env);

const post = (size: number, type = mime) =>
  call("/secret", { method: "POST", headers: { "Content-Type": type }, body: new Uint8Array(size) });

const stubUpstream = (status = 200) => {
  const stub = vi.fn(async () =>
    new Response("answer", {
      status,
      headers: { "Content-Type": mime, "Cache-Control": "max-age=30" },
    }),
  );
  vi.stubGlobal("fetch", stub);
  return stub;
};

afterEach(() => vi.unstubAllGlobals());

describe("worker", () => {
  it("returns a bare 404 on any other path", async () => {
    const res = await call("/dns-query");
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("");
  });

  it("keeps the upstream cache policy for GET", async () => {
    stubUpstream();
    const res = await call(`/secret?dns=${query}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("max-age=30");
  });

  it("marks POST as no-store and accepts Content-Type parameters", async () => {
    stubUpstream();
    const res = await post(33, `${mime}; charset=utf-8`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("validates requests without calling upstream", async () => {
    const stub = stubUpstream();
    expect((await post(11)).status).toBe(400);
    expect((await post(4097)).status).toBe(413);
    expect((await post(33, "text/plain")).status).toBe(415);
    expect((await call("/secret?dns=abc")).status).toBe(400);
    expect((await call("/secret", { method: "PUT" })).status).toBe(405);
    expect((await call("/secret", { method: "OPTIONS" })).status).toBe(204);
    expect(stub).not.toHaveBeenCalled();
  });

  it("returns a bare 502 when upstream fails", async () => {
    stubUpstream(500);
    const res = await post(33);
    expect(res.status).toBe(502);
    expect(await res.text()).toBe("");
  });
});
