const DNS_MIME = "application/dns-message";
const DEFAULT_UPSTREAM = "https://freedns.controld.com/family";
const MIN_DNS_BYTES = 12; // DNS header size
const MAX_DNS_BYTES = 4096;
const TIMEOUT_MS = 3800;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const CORS = { "Access-Control-Allow-Origin": "*" };

interface Env {
  DNS_PATH?: string;
  UPSTREAM?: string;
}

/** Bodyless response: nothing here identifies the service. */
const empty = (status: number, headers?: Record<string, string>) =>
  new Response(null, { status, headers });

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    // Fail closed: if DNS_PATH is unset, every request is a 404.
    if (!env.DNS_PATH || url.pathname !== env.DNS_PATH) return empty(404);

    let query: string | null = null;
    let body: ArrayBuffer | null = null;

    switch (request.method) {
      case "POST": {
        const type = request.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
        if (type !== DNS_MIME) return empty(415, CORS);
        // Reject a declared oversize body before reading it.
        if (Number(request.headers.get("Content-Length")) > MAX_DNS_BYTES) return empty(413, CORS);
        body = await request.arrayBuffer().catch(() => null);
        if (!body || body.byteLength < MIN_DNS_BYTES) return empty(400, CORS);
        if (body.byteLength > MAX_DNS_BYTES) return empty(413, CORS);
        break;
      }
      case "GET": {
        query = url.searchParams.get("dns") ?? "";
        const bytes = Math.floor((query.length * 3) / 4); // unpadded base64url
        if (bytes > MAX_DNS_BYTES) return empty(414, CORS);
        if (bytes < MIN_DNS_BYTES || query.length % 4 === 1 || !BASE64URL.test(query)) {
          return empty(400, CORS);
        }
        break;
      }
      case "OPTIONS":
        return empty(204, {
          ...CORS,
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Accept",
          "Access-Control-Max-Age": "86400",
        });
      default:
        return empty(405, { ...CORS, Allow: "GET, POST, OPTIONS" });
    }

    try {
      const target = new URL(env.UPSTREAM || DEFAULT_UPSTREAM);
      if (query !== null) target.searchParams.set("dns", query);

      // Only these headers go upstream: no client IP, cookies or user agent.
      const headers: Record<string, string> = { Accept: DNS_MIME };
      if (body) headers["Content-Type"] = DNS_MIME;

      const upstream = await fetch(target, {
        method: request.method,
        headers,
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });

      if (upstream.status !== 200 || !upstream.headers.get("Content-Type")?.startsWith(DNS_MIME)) {
        await upstream.body?.cancel();
        return empty(502);
      }

      const policy = query !== null ? upstream.headers.get("Cache-Control") : null;
      return new Response(upstream.body, {
        headers: { ...CORS, "Content-Type": DNS_MIME, "Cache-Control": policy ?? "no-store" },
      });
    } catch {
      return empty(502);
    }
  },
} satisfies ExportedHandler<Env>;
