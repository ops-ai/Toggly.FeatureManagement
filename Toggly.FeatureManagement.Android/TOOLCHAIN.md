# Android SDK toolchain lines

Programme: [OPS-1563](https://linear.app/opsai/issue/OPS-1563) / [OPS-1566](https://linear.app/opsai/issue/OPS-1566).

## Current line (AGP 9 / Kotlin 2.4)

| Pin | Value |
| --- | --- |
| AGP | 9.5.0 |
| Gradle | 9.6.0 |
| Kotlin | 2.5.0 (AGP built-in Kotlin; Compose/Serialization plugin pins) |
| KSP | 2.3.16 |
| compileSdk | 37.2 (API 37 + minorApiLevel 2; Compose BOM 2026.12 requires ≥37.1) |
| targetSdk | 37 |
| minSdk | 24 (floor; do not raise) |
| Compose BOM | 2026.12.00 |
| mockk | 1.14.11 |
| OkHttp | 5.5.1 |
| Retrofit | 3.0.0 |

CI: `.github/workflows/analysis-android.yml` (Java 17 + 21 + 25).

Built-in Kotlin is enabled (default for AGP 9). The legacy `org.jetbrains.kotlin.android` plugin is not applied.

## Packaging

Single `io.toggly` Android artifact set (`toggly-android-core`, `-compose`, `-views`, `-room`, `-datastore`).
