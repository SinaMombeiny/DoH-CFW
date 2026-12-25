# <img src="https://cdn.simpleicons.org/cloudflare/F38020" alt="Cloudflare" width="25" height="25" /> DoH-CFW (DNS-over-HTTPS Cloudflare Worker)

## Abstract

This repository presents a minimal, zero-runtime-dependency **DNS-over-HTTPS (RFC 8484)** edge proxy implemented in strict TypeScript for Cloudflare Workers. `DoH-CFW` decouples client DNS transport from upstream recursive resolvers by forwarding wire-format DNS queries over HTTPS. It does not copy client HTTP headers to the upstream resolver, and it serves requests only on a secret path, failing closed when that path is not configured.

## Motivation

In network environments where the hostnames or IP endpoints of public DoH resolvers are blocked or throttled at the SNI/DNS layer, direct client configuration fails. `DoH-CFW` introduces an edge-hosted indirection layer on Cloudflare’s anycast network: clients establish TLS connections to a user-controlled Worker endpoint (or custom domain), and the Worker streams sanitized RFC 8484 queries to any standard upstream DoH resolver.

While this architecture mitigates hostname-level blocking of public resolvers, it is designed as a lightweight, self-hosted transport fallback rather than an anonymity network against adversaries blocking Cloudflare infrastructure or performing deep TLS fingerprinting.

## Design Properties

- **RFC 8484 Wire Format** — Supports binary `POST` (`application/dns-message`), unpadded base64url `GET` (`?dns=`), and `OPTIONS` CORS preflight requests. Messages are limited to 4096 bytes, which is below the protocol maximum.
- **Fail-Closed Path Routing** — Enforces an environment-injected secret path (`DNS_PATH`). Unset configurations or non-matching paths immediately terminate with bodyless `404` responses that carry no service-specific text or headers. Cloudflare still adds its standard response headers.
- **Minimal Upstream Requests** — The Worker sets only `Accept: application/dns-message` (and `Content-Type` on `POST`) and does not copy client headers such as cookies or `User-Agent`. Cloudflare adds its own headers to outgoing requests, including `CF-Worker`. Whether the client IP reaches a given upstream has not been verified. Redirects are explicitly disabled (`redirect: "manual"`).
- **Response Streaming** — Streams `upstream.body` directly to the client, preserving upstream TTL-based `Cache-Control` policies on `GET` queries while enforcing `no-store` on `POST` responses. `POST` request bodies are read in full so that their size can be checked.
- **Bounded Validation & Fault Isolation** — Validates DNS wire payload bounds (`12`–`4096` bytes) and MIME types prior to upstream dispatch, and enforces a `3.8 s` (`3800 ms`) timeout via `AbortSignal.timeout`, returning bodyless `502` responses on upstream errors.
- **Zero-Hardcoded-Secrets Configuration** — A deployment's endpoint path and upstream URL are not stored in source control; `wrangler.jsonc` enforces both `DNS_PATH` and `UPSTREAM` as required encrypted secrets and disables edge observability logs (`observability.enabled = false`) and preview URLs.

## Table of Contents

- [Architecture & Request Lifecycle](#architecture--request-lifecycle)
- [Verification & Automated Test Suite](#verification--automated-test-suite)
- [Configuration & Upstream Resolvers](#configuration--upstream-resolvers)
- [Deployment](#deployment)
- [Client Integration](#client-integration)
- [Threat Model & Security Considerations](#threat-model--security-considerations)
- [Limitations and Future Work](#limitations-and-future-work)
- [References](#references)

---

## Architecture & Request Lifecycle

<img width="2692" height="482" alt="Architecture" src="https://github.com/user-attachments/assets/b5c97c05-3613-4256-8c43-32742ed3a48b" />

### Execution Pipeline

1. **Path Authentication (Fail-Closed):** The Worker parses the incoming request URL and verifies exact equality against `env.DNS_PATH`. If unset or mismatched, it returns an empty `404` response.
2. **Method & Wire Validation:**
   - `POST` requests must declare `Content-Type: application/dns-message` (ignoring optional charset parameters) and contain a wire payload between `12` bytes (minimum DNS header) and `4096` bytes.
   - `GET` requests must supply a valid unpadded base64url `dns` query parameter decoding to `12`–`4096` bytes.
   - Unsupported HTTP methods return an empty `405` with `Allow: GET, POST, OPTIONS`.
3. **Sanitized Upstream Dispatch:** The Worker forwards the wire query to `env.UPSTREAM` with minimal headers, `redirect: "manual"`, and a `3800 ms` `AbortSignal` timeout.
4. **Validated Response Streaming:** If the upstream returns `HTTP 200` with `Content-Type: application/dns-message`, the response stream is piped directly to the client; otherwise, the upstream stream is canceled and an empty `502` is returned.

```mermaid
flowchart TD
    A([Start]) --> B[Fork or Clone DoH-CFW]
    B --> D{Deployment Method}
    D -->|GitHub Integration| E[Import repository in Workers Builds<br/>Add DNS_PATH and UPSTREAM secrets<br/>Retry the build]
    D -->|Local CLI| F[Run npx wrangler secret put<br/>and npx wrangler deploy --name YOUR_NAME]
    E --> G[Verify Endpoint with RFC 8484 Wire Query]
    F --> G
    G --> H{Client Integration}
    H -->|Browsers| I[Chrome, Firefox, or Brave]
    H -->|Router| J[OpenWrt https-dns-proxy]
    H -->|Desktop / Mobile| K[Windows dnscrypt-proxy or Apple .mobileconfig]
```

## Verification & Automated Test Suite

The repository includes an isolated unit test suite (`test/index.test.ts`) built with Vitest, alongside strict static type verification (`tsc --noEmit` against generated Wrangler environment types). External network calls are deterministically mocked via `vi.stubGlobal("fetch", ...)` to check request handling without external dependencies.

### Verified Invariants

| Test Case | Input / Condition | Expected Behavior |
| :--- | :--- | :--- |
| **Path Enforcement** | Request to `/dns-query` instead of `DNS_PATH` | Returns `HTTP 404` with an empty body (`""`) |
| **RFC 8484 GET & Caching** | Valid base64url query (`www.example.com` wire vector) | Returns `HTTP 200` and preserves upstream `Cache-Control` TTL |
| **RFC 8484 POST & MIME Params** | 33-byte payload with `application/dns-message; charset=utf-8` | Returns `HTTP 200` and enforces `Cache-Control: no-store` |
| **Pre-Upstream Input Guards** | `11 B` body, `4097 B` body, `text/plain`, too-short `dns` value, `PUT`, `OPTIONS` | Rejects locally (`400`, `413`, `415`, `405`, `204`) with zero calls to `fetch` |
| **Upstream Fault Isolation** | Upstream returns `HTTP 500` | Returns bodyless `HTTP 502` |

### Running Checks Locally

```bash
npm install
npm run typecheck   # Generates worker-configuration.d.ts and runs tsc --noEmit
npm test            # Executes the Vitest suite (vitest run)
```

## Configuration & Upstream Resolvers

### Required Secrets

Both configuration values are declared under `secrets.required` in `wrangler.jsonc` so Wrangler blocks deployment if either secret is missing:

| Secret Name | Format | Description |
| :--- | :--- | :--- |
| `DNS_PATH` | Path starting with `/` | Secret URL route served by the Worker (e.g., `/<random-hex>`) |
| `UPSTREAM` | `https://...` URL | Target RFC 8484 upstream DoH endpoint |

### Compatible Public Upstream Resolvers

Any standards-compliant RFC 8484 resolver can be configured via `UPSTREAM`:

| Provider | Policy / Profile | DoH Endpoint |
| :--- | :--- | :--- |
| **Control D** | Malware filtering (`p1`) | `https://freedns.controld.com/p1` |
| **Control D** | Ads & trackers filtering (`p2`) | `https://freedns.controld.com/p2` |
| **Control D** | Family filtering (`family`) | `https://freedns.controld.com/family` |
| **AdGuard DNS** | Default ads & trackers filtering | `https://dns.adguard-dns.com/dns-query` |

<sub>Consult the privacy policy of your chosen upstream resolver. DoH-CFW encrypts transport and does not forward client HTTP headers, while the upstream provider receives and resolves the underlying DNS queries.</sub>

## Deployment

Pick a neutral Worker name (`YOUR_NAME`) that does not advertise the service, as it becomes part of the hostname (`YOUR_NAME.<your-subdomain>.workers.dev`).

### Option 1: GitHub Integration (Cloudflare Workers Builds — Zero Local Setup)

1. Fork or push this repository to GitHub.
2. In the Cloudflare Dashboard, navigate to **Workers & Pages → Create application**, then select **Get started** next to **Import a repository**.
3. Select the repository, enter `YOUR_NAME` as the project name, and select **Save and Deploy**. Workers Builds deploys under this name, even if `wrangler.jsonc` contains a different one.
4. The first build is expected to fail because the secrets do not exist yet. Under **Settings → Variables and Secrets**, add both `DNS_PATH` and `UPSTREAM` with **Type** set to **Secret**, then retry the build.

### Option 2: Wrangler CLI

```bash
npm install
echo "/$(openssl rand -hex 16)"                 # Generate a high-entropy secret path
npx wrangler secret put DNS_PATH --name YOUR_NAME
npx wrangler secret put UPSTREAM --name YOUR_NAME
npx wrangler deploy --name YOUR_NAME
```

Your resulting DoH endpoint is:

```text
https://YOUR_NAME.<your-subdomain>.workers.dev/<your-secret-path>
```

### Endpoint Verification

Verify RFC 8484 wire resolution and fail-closed `404` behavior using `curl`:

```bash
# Expected: 200 application/dns-message
curl -s -o /dev/null -w "%{http_code} %{content_type}\n" \
  "https://YOUR_NAME.<your-subdomain>.workers.dev/<your-secret-path>?dns=AAABAAABAAAAAAAAA3d3dwdleGFtcGxlA2NvbQAAAQAB"

# Expected: 404
curl -s -o /dev/null -w "%{http_code}\n" \
  "https://YOUR_NAME.<your-subdomain>.workers.dev/dns-query"
```

## Client Integration

Use your full Worker endpoint URL (`https://YOUR_NAME.<your-subdomain>.workers.dev/<your-secret-path>`) in any RFC 8484 compatible client:

### <img src="https://cdn.simpleicons.org/googlechrome/4285F4" alt="Chrome" width="20" height="20" /> Chrome / <img src="https://cdn.simpleicons.org/brave/FB542B" alt="Brave" width="20" height="20" /> Brave

1. Navigate to **Settings → Privacy and security → Security**.
2. Enable **Use secure DNS**, choose **With Custom**, and enter your Worker URL.

### <img src="https://cdn.simpleicons.org/firefox/FF7139" alt="Firefox" width="20" height="20" /> Firefox

1. Navigate to **Settings → Privacy & Security → DNS over HTTPS**.
2. Select **Max Protection** (or **Increased Protection**) → **Custom**, and enter your Worker URL.

### <img src="https://cdn.simpleicons.org/openwrt/00B5E2" alt="OpenWrt" width="20" height="20" /> OpenWrt

Install `https-dns-proxy` (`apk` on OpenWrt 25.x+, or `opkg` on earlier releases):

```sh
apk update && apk add https-dns-proxy luci-app-https-dns-proxy
```

Configure the custom resolver via UCI (`127.0.0.1:5053`):

```sh
while uci -q delete https-dns-proxy.@https-dns-proxy[0]; do :; done
uci set https-dns-proxy.doh="https-dns-proxy"
uci set https-dns-proxy.doh.bootstrap_dns="1.1.1.1,1.0.0.1"
uci set https-dns-proxy.doh.resolver_url="https://YOUR_NAME.<your-subdomain>.workers.dev/<your-secret-path>"
uci set https-dns-proxy.doh.listen_addr="127.0.0.1"
uci set https-dns-proxy.doh.listen_port="5053"
uci set https-dns-proxy.doh.force_ip_family="ipv4"
uci commit https-dns-proxy
service https-dns-proxy restart
```

### Windows 11

Windows 11 native DoH is configured per resolver IP address, which does not suit a Worker hostname. For system-wide DNS encryption, run `dnscrypt-proxy` bound to `127.0.0.1` / `::1`. It does not accept a plain URL for a custom server: create a DNS stamp (`sdns://…`) for your endpoint with the [stamp calculator](https://dnscrypt.info/stamps/), add it under `[static]` in `dnscrypt-proxy.toml`, and name it in `server_names`.

### macOS, iOS, and iPadOS

Create a `.mobileconfig` DNS profile with [Senki’s DNS profile tool](https://dns.senkl.eu) (iOS 14+ or macOS 11+):

1. Open the **Tool** page, choose **DNS over HTTPS**, and enter your full Worker URL as the server URL.
2. Select **Add to profile**, then download the profile from the **Finalize** page.
3. On iPhone or iPad, download it with Safari, then open **Settings → General → VPN, DNS & Device Management** and select **Install**.
4. On Mac, open the file, then install it from **System Settings** under **Profiles** or **Device Management**.

This is a third-party site and your URL contains a secret path. Inspect the XML before installing, or write the profile yourself.

## Threat Model & Security Considerations

- **Proxy vs. Recursive Resolver:** `DoH-CFW` is a stateless transport proxy; it does not perform recursive DNS resolution or DNSSEC validation itself.
- **Trust Boundaries:**
  - **Client ↔ Cloudflare Edge:** Encrypted via TLS; Cloudflare terminates TLS and can observe the client IP address, HTTP request metadata, and the DNS messages themselves. Edge request logging (`observability`) is disabled in `wrangler.jsonc`.
  - **Cloudflare Edge ↔ Upstream Resolver:** Encrypted via TLS; client headers are not copied, but Cloudflare adds its own, including [`CF-Worker`](https://developers.cloudflare.com/fundamentals/reference/http-headers/), which names the zone that owns the Worker. The upstream resolver receives the queried domain names.
- **Path Secrecy vs. Cryptographic Authentication:** `DNS_PATH` provides capability-based access control (obscurity) with bodyless `404` responses to deter opportunistic scanning, rather than per-client cryptographic authentication. Treat the full URL as a bearer secret and rotate `DNS_PATH` if exposed.
- **Edge Caching Behavior:** The Worker does not write DNS queries or responses to Cloudflare Cache storage (`caches.default`). Caching is left to clients. `GET` responses keep the upstream `Cache-Control` header, `POST` responses are marked `no-store`, and local stub resolvers such as `dnsmasq` cache by the TTL inside the DNS records.

## Limitations and Future Work

- Latency has not been measured. A comparison of direct and proxied queries (median and 95th percentile) is future work.
- The tests replace `fetch` with a stub, so they do not cover the timeout, a real resolver, or the headers Cloudflare adds in production.
- Whether the client IP reaches the upstream resolver still needs to be checked on a live deployment.
- The proxy does not help if Cloudflare or the Worker hostname is blocked.

## References

1. P. Hoffman and P. McManus, [RFC 8484: DNS Queries over HTTPS (DoH)](https://www.rfc-editor.org/rfc/rfc8484), 2018.
2. Cloudflare, [HTTP headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/).
3. Cloudflare, [Workers Builds troubleshooting](https://developers.cloudflare.com/workers/ci-cd/builds/troubleshoot/).
4. [https-dns-proxy](https://github.com/aarond10/https_dns_proxy).

---

Contributions, issue reports, and pull requests are welcome.