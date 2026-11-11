const DNS_MIME = "application/dns-message";

/**
 * UPSTREAM DoH ENDPOINT CONFIGURATION
 * Change this URL to your preferred DNS-over-HTTPS provider.
 */
const UPSTREAM_DOH_ENDPOINT = "https://freedns.controld.com/family";

/**
 * CUSTOM PATH CONFIGURATION
 * Change this to whatever path you want your DNS to listen on.
 * Highly recommended to use a specific path to block unauthorized bot traffic.
 * Examples: "/dns-query", "/secure-dns", or "/" for the root domain.
 */
const DNS_PATH = "/dns-query";


export default {
  async fetch(request: Request, env: any, ctx: ExecutionContext): Promise<Response> {
    const { method, url } = request;
    const parsedUrl = new URL(url);

    if (parsedUrl.pathname !== DNS_PATH) {
      return new Response(`DoH Proxy is active. Route queries through: ${parsedUrl.origin}${DNS_PATH}`, {
        status: 404,
        headers: { "Content-Type": "text/plain" },
      });
    }

    if (method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Accept",
          "Access-Control-Max-Age": "86400",
        },
      });
    }

    const isGet = method === "GET";
    const cache = caches.default;

    if (isGet) {
      const cachedResponse = await cache.match(request);
      if (cachedResponse) return cachedResponse;
    }

    const targetUrl = UPSTREAM_DOH_ENDPOINT + parsedUrl.search;
    
    try {
      const upstreamResponse = await fetch(targetUrl, {
        method: method,
        headers: {
          "Accept": DNS_MIME,
          "Content-Type": DNS_MIME,
          "User-Agent": "DoH-Edge/3.0",
        },
        body: method === "POST" ? request.body : null,
      });

      const responseHeaders = new Headers(upstreamResponse.headers);
      responseHeaders.set("Access-Control-Allow-Origin", "*");
      
      if (isGet && upstreamResponse.ok) {
        responseHeaders.set("Cache-Control", "public, max-age=60");
      }

      const finalizedResponse = new Response(upstreamResponse.body, {
        status: upstreamResponse.status,
        headers: responseHeaders,
      });

      if (isGet && upstreamResponse.ok) {
        ctx.waitUntil(cache.put(request, finalizedResponse.clone()));
      }

      return finalizedResponse;

    } catch (err: any) {
      return new Response(`DNS Bridge Error: ${err.message}`, { status: 502 });
    }
  },
};
