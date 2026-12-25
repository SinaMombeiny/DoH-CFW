# <img src="https://cdn.simpleicons.org/cloudflare/F38020" alt="Cloudflare" width="25" height="25" /> DoH-CFW (DNS over HTTPS Cloudflare Worker)

A minimal, zero-dependency DNS over HTTPS (DoH) proxy compliant with **RFC 8484**, running on Cloudflare’s edge network. It streams encrypted DNS queries to **Control D** by default and supports any standard DoH provider.

The project is designed for users who need reliable, encrypted DNS when public DoH endpoints are blocked or throttled.

## Why This Project Exists

Some networks block the public hostnames of well-known DoH providers. In these cases, configuring a public resolver directly is not enough.

DoH-CFW places the upstream resolver behind a Cloudflare Worker. Clients connect to the Worker over HTTPS, and the Worker streams the query to the chosen upstream provider. A custom domain can also be attached if the default `workers.dev` hostname becomes blocked.

This does not guarantee access on every network. Filtering systems may still block Cloudflare IP ranges, TLS fingerprints, or custom domains. The goal is to provide a practical, user-controlled fallback.

## Features

- **RFC 8484 Compliant** — Supports binary `POST`, unpadded base64url `GET`, and `OPTIONS` preflight requests.
- **Fail-Closed Stealth Path** — Returns bodyless `404` responses when `DNS_PATH` is unset or mismatched, revealing nothing to active probes or scanners.
- **Zero-Buffer Streaming** — Streams upstream `application/dns-message` responses directly without buffering while preserving upstream `Cache-Control` TTLs on `GET` queries.
- **Privacy-First Forwarding** — Strips client IP, cookies, and `User-Agent` headers before forwarding requests upstream, and disables automatic redirects (`redirect: "manual"`).
- **Strict Input Validation & Timeout** — Validates DNS wire sizes (`12`–`4096` bytes), `Content-Type` headers, and enforces a `3.8s` upstream timeout via `AbortSignal.timeout`.
- **Environment-Driven Config** — Configured via `DNS_PATH` secret and optional `UPSTREAM` variable without hardcoding sensitive paths in the repository.

## Architecture Overview

<img width="2692" height="482" alt="Architecture" src="https://github.com/user-attachments/assets/b5c97c05-3613-4256-8c43-32742ed3a48b" />

**Flow:**
1. The client sends a standard DoH request (`GET` or `POST`) to the Worker’s secret path.
2. The Worker verifies `DNS_PATH` (failing closed with an empty `404` if unset or invalid) and validates the DNS payload size and headers.
3. Clean headers (`Accept: application/dns-message`) are sent upstream without leaking client metadata.
4. The upstream DNS wire response is streamed directly back to the client while preserving the upstream `Cache-Control` policy on `GET` requests.

The Worker itself does not resolve DNS records. It only proxies the encrypted query and response.

## Overview

- [Features](#features)
- [Architecture Overview](#architecture-overview)
- [Choosing an Upstream DNS Provider](#choosing-an-upstream-dns-provider)
- [Deployment and Usage](#-deployment-and-usage)
  - [Option 1: Deploy the code manually](#option-1-deploy-the-code-manually)
  - [Option 2: Fork the repository and deploy from GitHub](#option-2-fork-the-repository-and-deploy-from-github)
  - [Option 3: Deploy via Wrangler CLI](#option-3-deploy-via-wrangler-cli)
- [Configuring Clients](#configuring-clients)
  - [Chrome](#-chrome)
  - [Firefox](#-firefox)
  - [Brave](#-brave)
  - [OpenWrt](#-openwrt)
  - [Windows 11](#windows-11)
  - [macOS, iPhone, and iPad](#macos-iphone-and-ipad)
- [Limitations and Security Considerations](#limitations-and-security-considerations)

## Quick Configuration Guide

```mermaid
flowchart TD
    A([Start]) --> B{Use the default<br/>DNS?}
    B -->|Yes| C[Keep default Control D Family]
    B -->|No| D[Set UPSTREAM variable<br/>AdGuard, Control D, or any DoH provider]
    C --> G{How do you want<br/>to deploy?}
    D --> G
    G -->|Manual| H[Copy functions/dns-query.ts<br/>into a new Worker]
    G -->|GitHub / CLI| I[Fork the repository<br/>and deploy with Wrangler]
    H --> J[Set required DNS_PATH secret<br/>e.g. /q-7hf2k9]
    I --> J
    J --> K{Where will you use it?}
    K -->|Browser| L[Chrome, Firefox, or Brave<br/>Add the custom DoH URL]
    K -->|Router| M[OpenWrt<br/>Configure https-dns-proxy]
    K -->|Windows| N[Use a local encrypted DNS client<br/>for system-wide DNS]
    K -->|Apple devices| O[Install a custom<br/>DNS configuration profile]
```

---

## Choosing an Upstream DNS Provider

By default this project uses **Control D Family** (`https://freedns.controld.com/family`):

According to Control D, this filter blocks malware, ads, trackers, adult content, and drug-related sites. It is suitable for kids’ devices or shared home networks.

To use a different resolver without modifying the source code, set the `UPSTREAM` environment variable in `wrangler.toml` or in the Cloudflare Dashboard (**Settings** → **Variables and Secrets**):

```toml
[vars]
UPSTREAM = "https://freedns.controld.com/p2"
```

Google Public DNS and Cloudflare’s standard public resolver are plain DNS services and do not perform special filtering. Prefer a filtering resolver when ad/tracker/malware blocking matters.

### Control D Free Resolvers

| Filter | Description | Endpoint |
|--------|-------------|----------|
| **Malware Protection** | Blocks known dangerous sites | `https://freedns.controld.com/p1` |
| **Ads & Tracking** | Blocks malware, ads, and trackers | `https://freedns.controld.com/p2` |
| **Social** | Blocks major social media sites | `https://freedns.controld.com/p3` |
| **Family** (default) | Blocks malware, ads, trackers, adult content, and drug-related sites | `https://freedns.controld.com/family` |

### AdGuard Free Resolvers

| Filter | Description | Endpoint |
|--------|-------------|----------|
| **Default** | Blocks ads and trackers | `https://dns.adguard-dns.com/dns-query` |
| **Non-filtering** | No blocking | `https://unfiltered.adguard-dns.com/dns-query` |
| **Family protection** | Blocks ads, trackers, adult content + Safe Search | `https://family.adguard-dns.com/dns-query` |

**Note:** In testing, AdGuard DNS did not block ads and malware as completely as expected.

### More providers

A larger list of public DNS-over-HTTPS providers is available here:  
[https://adguard-dns.io/kb/general/dns-providers/](https://adguard-dns.io/kb/general/dns-providers/)

<sub>Before choosing an upstream resolver, review its privacy policy. This project encrypts the connection between the client and Cloudflare, but the upstream DNS provider still receives and resolves the actual queries.</sub>

---

## <img src="https://cdn.simpleicons.org/cloudflare/F38020" alt="Cloudflare" width="22" height="22" /> Deployment and Usage

> **Important (`DNS_PATH` is required):**  
> This Worker **fails closed** by design. Until you configure the `DNS_PATH` secret (must start with `/`, e.g. `/q-7hf2k9` or `/dns-query`), every request will return an empty `404` response.

### Option 1: Deploy the code manually

1. Open [`functions/dns-query.ts`](https://github.com/SinaMombeiny/DoH-CFW/blob/main/functions/dns-query.ts) and copy the code.
2. In the [Cloudflare Dashboard](https://dash.cloudflare.com/), go to **Workers & Pages** and create a new Worker.
3. Paste the contents of `dns-query.ts` and deploy.
4. Go to **Settings** → **Variables and Secrets** → **Add**, choose **Secret**, set **Variable name** to `DNS_PATH` and **Value** to your chosen path (e.g. `/q-7hf2k9`), then save.

The DoH endpoint will look like:

```text
https://<worker-name>.<account-subdomain>.workers.dev/<your-secret-path>
```

### Option 2: Fork the repository and deploy from GitHub

1. Fork the [DoH-CFW repository](https://github.com/SinaMombeiny/DoH-CFW).
2. In **Workers & Pages**, create a new application and import the forked repository.
3. In **Settings** → **Variables and Secrets**, add `DNS_PATH` as a **Secret** (e.g. `/q-7hf2k9`) and optionally `UPSTREAM` as a text variable.
4. Deploy. Future pushes to the connected branch will trigger automatic redeployments.

### Option 3: Deploy via Wrangler CLI

```bash
npx wrangler login
npx wrangler secret put DNS_PATH   # Enter your secret path, e.g. /q-7hf2k9
npx wrangler deploy
```

---

## Configuring Clients

Replace `<your-secret-path>` below with the exact `DNS_PATH` secret you configured:

```text
https://<worker-name>.<account-subdomain>.workers.dev/<your-secret-path>
```

### <img src="https://cdn.simpleicons.org/googlechrome/4285F4" alt="Chrome" width="20" height="20" /> Chrome

1. Open **Settings** → **Privacy and security** → **Security**.
2. Enable **Use secure DNS**.
3. Select the custom provider and paste your Worker URL.

### <img src="https://cdn.simpleicons.org/firefox/FF7139" alt="Firefox" width="20" height="20" /> Firefox

1. Open **Settings** → **Privacy & Security**.
2. Under **DNS over HTTPS**, choose **Custom Protection** (or **Max Protection**).
3. Enter your Worker URL.

### <img src="https://cdn.simpleicons.org/brave/FB542B" alt="Brave" width="20" height="20" /> Brave

1. Open **Settings** → **Privacy and security** → **Security**.
2. Enable **Use secure DNS** → **With Custom** and paste your Worker URL.

> Browser-level DoH only affects traffic from that browser. It does not change system or other application DNS.

### <img src="https://cdn.simpleicons.org/openwrt/00B5E2" alt="OpenWrt" width="20" height="20" /> OpenWrt

Install `https-dns-proxy` (`apk` on OpenWrt 25.x+, or `opkg` on older releases):

```sh
apk update && apk add https-dns-proxy luci-app-https-dns-proxy
```

Configure the resolver URL in **Services** → **HTTPS DNS Proxy**, or via CLI:

```sh
while uci -q delete https-dns-proxy.@https-dns-proxy[0]; do :; done
uci set https-dns-proxy.doh="https-dns-proxy"
uci set https-dns-proxy.doh.bootstrap_dns="94.140.14.140,94.140.14.141,76.76.2.0"
uci set https-dns-proxy.doh.resolver_url="https://<worker-name>.<account-subdomain>.workers.dev/<your-secret-path>"
uci set https-dns-proxy.doh.listen_addr="127.0.0.1"
uci set https-dns-proxy.doh.listen_port="5053"
uci set https-dns-proxy.doh.force_ip_family="ipv4"
uci set https-dns-proxy.doh.connection_loss_time="5"
uci set https-dns-proxy.doh.max_idle_time="90"
uci commit https-dns-proxy
service https-dns-proxy restart
```

### Windows 11

Windows native DoH requires a fixed DNS server IP. A `workers.dev` endpoint does not provide one, so native configuration is not recommended.

For system-wide use, run a local client such as [dnscrypt-proxy](https://github.com/DNSCrypt/dnscrypt-proxy):
1. Configure your Worker URL as the only upstream.
2. Bind it to `127.0.0.1` / `::1`.
3. Point the Windows network adapter to the local proxy only.

### macOS, iPhone, and iPad

Use a configuration profile containing your Worker URL. Tools such as [Senki’s DNS profile generator](https://dns.senkl.eu/tool.html) can create the `.mobileconfig` file.

Install the profile only after verifying that it contains exactly your intended DoH endpoint.

---

## Limitations and Security Considerations

- **This is a proxy, not a resolver.** The Worker does not perform DNS resolution itself. All queries are forwarded to the configured upstream provider.
- **Upstream visibility.** The upstream DNS provider (Control D, AdGuard, etc.) still sees the domain names being queried. Encrypting the path to Cloudflare does not hide queries from the upstream.
- **Cloudflare visibility.** Cloudflare can see the client IP and the fact that a DoH request was made to your Worker. The query content itself is encrypted between the client and the Worker, and again between the Worker and the upstream.
- **No strong anonymity.** This project improves encryption and can help bypass simple hostname blocking. It is not designed for strong anonymity or censorship resistance against sophisticated adversaries.
- **Caching.** The Worker does not maintain custom edge storage (`caches.default`); instead, it forwards the upstream’s TTL-based `Cache-Control` header on `GET` responses and leaves local caching to the client or router (`dnsmasq`).
- **Path protection is obscurity, not authentication.** The secret `DNS_PATH` prevents casual probing by returning bodyless `404` responses, but anyone who discovers the full URL can query the endpoint.
- **Custom domains.** Attaching a custom domain can improve reachability, but the domain itself may also be blocked.

Always review the privacy policy of the upstream DNS provider you choose.

---

> *Why did I create this project?*  
> Because I needed a simple, self-hosted DoH proxy that I could control. This is the configuration I use daily.

Suggestions and improvements are welcome via Issues, Discussions, or Pull Requests.
