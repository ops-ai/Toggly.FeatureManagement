# SDK host support matrix

Living inventory for [OPS-1563](https://linear.app/opsai/issue/OPS-1563/dual-major-host-support-programme).
Design: `Toggly.wiki/Home/Engineering/Plans/2026-09-28-Dual-Major-Host-Support-Design.md`.

**Rule:** a host major is supported only when a packed fixture or TFM matrix job proves it. Peers alone are not enough. Keep every declared major; add newest when proven. Prefer peer widen; split packages only when unspannable.

| SDK | Declared | Proven CI majors | Newest stable | Gap / action |
| --- | --- | --- | --- | --- |
| Next (`@ops-ai/nextjs-toggly-*`) | `next >=14` | 14.2.35, 15.5.31, 16.5.3 (webpack+turbopack) | 16.5.3 | Maintain; Next 14 EOL upstream but retained while Node 22+ host still proves |
| Nuxt | `^3 \|\| ^4` | 3.21.11 + 4.6.3 (Node 22/24/26) | 4.6.3 | Maintain |
| Astro | `^5 \|\| ^6 \|\| ^7` | 5 / 6 / 7 × Node 22/24/26 (OPS-1179) | 7.4.x | Maintain |
| NestJS | `^10 \|\| ^11 \|\| ^12` | release matrix Nest 10.4.22 / 11.2.8 / 12.3.2 × Node 22.12.0 / 24 / 26 | 12.3.x | Maintain |
| Express (Node server) | `>=4` | 4.22.3 + 5.3.0 (Node 22/24/26) | 5.3.0 | Maintain |
| Koa (Node server) | `^2 \|\| ^3` | 2.16.4 + 3.2.1 | 3.2.1 | Maintain |
| React (`@ops-ai/react-feature-flags-toggly`) | `react` / `react-dom` `^18.2 \|\| ^19` | 18.2.0 + 18.3.1 + 19.3.1 packed hosts; Node 22/24/26 unit+consumers | 19.3.1 | Maintain |
| React Router | `^7 \|\| ^8` | 7.18.8 + 8.5.5 hosts (Node 24) | 8.5.5 | Maintain |
| Fastify | `^4 \|\| ^5` | 4.29.1 + 5.12.7 (Node 22/24/26) | 5.12.7 | Maintain; Fastify 4 still published (`four` dist-tag) |
| Hono | `^4` | 4.0.0 + 4.13.16 (Node 22/24/26) | 4.13.16 | No major gap; 4.0.0 runtime proved (TS 5.9 needs skipLibCheck on 4.0.0 types) |
| Gatsby | `^5` (+ React `^18 \|\| ^19`) | Gatsby 5.16.1 × React 18.3.1 / 19.3.1; Node 22/24/26 | 5.16.x | No Gatsby 6 |
| Docusaurus | `^3` + React `^18 \|\| ^19` | Docusaurus 3.10.2 × React 18.3.1 + 19.3.1; Node 22/24/26; Worker workerd + Pages Function | 3.10.2 / React 19.3.1 | No Docusaurus 4; Worker `compatibility_date` 2026-11-02 |
| Angular | `>=15` | hosts 15.0.0–22.3.4; unit+hosts Node 22/24/26 | 22.3.4 | Maintain; peer floor 15 unchanged |
| Electron | `>=28` | 28.3.3 + 45.2.1 packed hosts (Node 22/24/26 unit) | 45.2.1 | Maintain |
| Vue (`@ops-ai/vue-feature-flags-toggly`) | `vue ^3.2.45` peer | 3.2.45 + 3.5.48 packed hosts (Node 22/24/26) | 3.5.48 | Maintain |
| Svelte | `^4 \|\| ^5` | 4 + 5 | 5.x | Maintain |
| SvelteKit | kit `^2 \|\| ^3` | 2.x, 3.1.0 packed host | 3.1.x | Maintain |
| Solid | solid-js `^1.9`; Node `>=22.12` | unit 22/24/26 + SolidStart packed host (Node 24) | solid-js 1.9.18; Node 26 | Maintain; host fixture requires Node >=24 |
| .NET core family | netstandard2.1…net11 | multi-TFM build + parity matrix | net11 | Maintain |
| .NET Client / Desktop | net7–net11 | per-TFM tests | net11 | net6 / netstandard2.1 omitted (BCL shims) |
| .NET Dashboard / Embedded | net8…net11 | unit + embedded consumer matrix | net11 | net8 floor (Razor) |
| Blazor (`Toggly.FeatureManagement.Blazor` / `.Server`) | **net8–net11** | CI matrix net8/9/10/11 | net11 | Maintain; net6/7 not in the Blazor TFM matrix |
| .NET Mongo/Dapper/EF | includes net10 + net11 | net8/net10/net11 consumers | net11 | Maintain |
| Java Spring | Boot 3.5 + Boot 4.2 / Spring 6.2+7 / Java 17 | Boot 3.5.16 + Boot 4.2.0 starters (host/CI prove newer 4.2.x); Spring 6.2.19 + 7.0.12 + 7.1.1 (Security 6.5.11 / 7.1.4 / 7.2.1) MVC/WebFlux CI + `webflux` / `webflux-spring7` hosts; JDK 17/21/25 | Boot 4.2 / Spring 7.1 | Dual Boot starters; single MVC/WebFlux artifacts (provided Spring) |
| Java Redis | Jedis 5 + Jedis 8 | dual artifacts | Jedis 8 | No Lettuce 7 |
| Android | AGP 9.5 / Kotlin 2.4 / compileSdk 37 / minSdk 24 | Java 17+21+25; unit tests + API 36 emulator | AGP 9.5.0 / Kotlin 2.4.21 | Wave 3; AVD 37 blocked on GHA macos-intel |
| Flutter | Dart `>=3.4.0 <4` / Flutter `>=3.22.0` | Flutter **3.22.0** (Dart 3.4) + stable | Flutter 3.47.x / Dart 3.13 | Dart 2 dropped; floor set by `crypto` ^3.0.6 (Dart ≥3.4) + `equatable` ^3 |
| iOS | iOS 14 / macOS 11 / tvOS 14 / watchOS 7 / swift-tools 5.5 | Xcode 16.1+16.2+16.4 (macos-15), 26.6 (macos-26), 27.1+27.2+27.3 (xcode-27; consumer sim iOS 15 — Xcode 27 SDK floor) | Xcode 27.3 | Keep declared iOS 14; Xcode 27 sim SDK min is 15 |
| Rust axum | axum 0.8 (`toggly-axum`) | 0.8 + packaged `current_host` | 0.8 | `toggly-axum08` retired into `toggly-axum` 0.12 |
| Rust actix | `actix-web >=4.7,<5` | 4.7.0 + latest 4.18.1 | 4.18.x | Floor raised to 4.7 (`GuardContext::app_data`) |
| Go | Go 1.26; grpc 1.85 | CI 1.26 + 1.27 | — | Floor Go 1.26; CI also runs latest stable |
| Elixir (`toggly` / `toggly_phoenix` / `toggly_live_view`) | Elixir `~> 1.18` / OTP 27+ | 1.18.6/OTP 27, 1.19.7/OTP 28, 1.20.5/OTP 29 | Elixir 1.20.5 / OTP 29 | Floor widened after deps+tests proved on 1.18/1.19 without behavior changes |

Update this file in the same PR that changes peers, fixtures, or TFMs.
