---
title: "Features × SKU matrix (hardware & services)"
---

> Last updated: 2026-03-22  
> Firmware: ESP3D-X / ESP-IDF 5.4.x  

This document lists **non-UI** capabilities — silicon, peripherals, transports, network, storage, CNC target selection, and **G-code / machine control** — against **product SKUs** (columns). **TFT / LVGL screens and UX** are in **[features_ui.md](ui-features-matrix.md)**.

It is also the **master list for future work**: items that are **not** yet in the matrices above (or only as **—**) are tracked in **§9 Implementation backlog** (HTTPS, WSS, time enhancements, etc.). When a capability ships, **add a matrix row** and **trim or close** the backlog line.

Cell meanings: **✓** / **opt** / **N/A** / **—** / **🚧** — see [Matrix legend](#matrix-legend-cell-values) below. The **Needs / depends** column explains constraints (hardware, CMake, policy).

**Authoritative build flags:** root **`CMakeLists.txt`**, **`cmake/sanity_check.cmake`**.  
**Contention & exclusions:** [feature_resource_matrix.md](feature-resource-matrix.md).  
**Protocols:** [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md), [websocket_client.md](../codewiki/websocket_client.md) (outgoing WebSocket to the CNC).  
**Module review order & follow-on work:** [roadmap_modules.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/roadmap_modules.md) (`main/modules/` inventory, Phase 1–2).  
**Repo tools:** [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) (`tools/` — WebSocket CLI, `wsterm.html`, flash scripts, …).

**UI (screens, navigation, CNC vs 3D layouts):** [features_ui.md](ui-features-matrix.md).

---

## Product model — three axes (read this first)

The firmware separates concerns so **the same ESP32 + TFT class board** can ship in different roles:

| Axis | What it is | Typical CMake / tree |
|------|------------|----------------------|
| **1. Connectivity** | How the pendant talks to the **machine**: UART, Bluetooth, or IP (TCP / WebSocket). | `SERIAL_SERVICE`, `BT_SERVICE`, `WIFI_SERVICE`, socket / WS client, etc. |
| **2. Board / inputs** | **Physical** peripherals: TFT, touch, rotary encoder, buttons, buzzer, SD, etc. | Board `board_config.cmake`, `HARDWARE_*` → `ESP3D_HARDWARE_*_FEATURE`, optional `ESP3D_EMULATE_HARDWARE` |
| **3. Machine persona (CNC vs 3D)** | Which **controller firmware** the UI is tuned for — mostly **different LVGL trees**, not different silicon. | `TARGET_FW_FLUIDNC` vs `TARGET_FW_MARLIN` (etc.) → `main/display/cnc/…` vs `main/display/3dprinter/…` |

**Implications**

- **Serial / BT / WiFi** stacks are largely **reusable** across pendant designs: a **minimal** build (TFT + touch only) and a **full** PiBot-style build (encoder + buttons + buzzer) can expose the **same** output modes *when* the radio and memory allow (e.g. WiFi still **BUILD⊥** with BT on ESP32 without PSRAM).
- **UI** is what **adapts** to missing hardware: fewer physical inputs ⇒ more on-screen controls, emulation, or simplified flows — see **Input hardware and UI navigation** in [features_ui.md](ui-features-matrix.md).
- **CNC vs 3D printer** is **not** a hardware split for ESP32-class pendents: the **same board** can target Marlin or FluidNC by changing **`TARGET_FW_*`**; the **visible difference is the UI** (and command semantics) — see **CNC vs 3D: same hardware, different UI** in [features_ui.md](ui-features-matrix.md).

```text
  Connectivity (serial / BT / WiFi IP)
           │
           ▼
  Shared core (G-code host, settings, commands)
           │
     ┌─────┴─────┐
     ▼           ▼
 Board BSP    Target FW persona
 (inputs)     (CNC vs 3D UI)
     │           │
     └─────┬─────┘
           ▼
      LVGL UI  ← features_ui.md
```

---

## Hardware input profiles (examples)

These are **illustrative columns**, not separate firmware SKUs: combine a profile with a **connectivity** column below via CMake + BSP.

| Peripheral | PiBot V1 (reference board) | Minimal touch pendant (example) | Needs / depends |
|------------|:----------------------------:|:-------------------------------:|-----------------|
| TFT + LVGL | ✓ | ✓ | `TFT_UI_SERVICE`, `TFT_TARGET` / BSP |
| Touch | ✓ | ✓ | BSP |
| Rotary encoder | ✓ | — | `HARDWARE_ENCODER` in board `board_config.cmake` |
| Physical buttons | ✓ | — | `HARDWARE_BUTTONS` |
| Multi-state switch | ✓ | — | `HARDWARE_SWITCH` |
| Potentiometer | ✓ | — | `HARDWARE_POTENTIOMETER` |
| Buzzer | ✓ | opt | `BUZZER_SERVICE` + BSP pin |
| SD card | ✓ | opt | `SD_CARD_SERVICE` |
| Environmental sensor (DHT11/22, BMP280/BME280, Analog) | — | opt | `SENSOR_SERVICE` + one of `SENSOR_DHT` / `SENSOR_BMP280` / `SENSOR_ANALOG` — see [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md); not on PiBot V1 |
| Virtual / emulated inputs | — | ✓ | If any `HARDWARE_*` off → `ESP3D_EMULATE_HARDWARE` (see `cmake/features.cmake`) |

**PiBot V1** values are set in `boards/pibot_pendant_v1_0/board_config.cmake`. Another board file can define a **touch-only** profile while reusing the **same** WiFi/BT/serial feature set.

---

## SKU columns (horizontal) — connectivity & silicon tier

| Column | Meaning |
|--------|---------|
| **PiBot-WiFi** | PiBot CNC Pendant **V1**, **ESP32** (no PSRAM), **default** root `CMakeLists.txt`: `WIFI_SERVICE=ON`, `BT_SERVICE=OFF`. Uses **full input profile** from `board_config.cmake` + default **`TARGET_FW_FLUIDNC`** (UI still in [features_ui.md](ui-features-matrix.md)). |
| **PiBot-BT** | **Same PCB**, image with **`WIFI_SERVICE=OFF`**, **`BT_SERVICE=ON`**. No IP → most HTTP/cloud **N/A**. Input profile unchanged unless you change the board file. |
| **S3-PSRAM** | **Placeholder** future silicon (**ESP32-S3 + PSRAM**). Unlocks options (e.g. WiFi+BT policy, USB, camera) independent of **TFT input profile**. |

---

## Matrix legend (cell values)

| Cell | Meaning |
|:----:|---------|
| **✓** | Implemented **and** applicable for this SKU (reference image or always-on subsystem). |
| **opt** | Implemented in code; **optional** CMake / **off** in default product image for **PiBot-WiFi** — enable only when policy & memory allow. |
| **N/A** | **Not possible** on this SKU (missing hardware, or no IP / no radio as defined for that column). |
| **—** | **Not implemented** in firmware (or not planned for that column); empty cell = same as **—**. |
| **🚧** | Partial / WIP behaviour. |

The last column **Needs / depends** explains **why** (replaces a vague “hors scope”): *needs PSRAM*, *depends on USB-capable MCU*, *mutually exclusive with …*, etc.

---

## 1. Silicon & board hardware

| Capability | PiBot-WiFi | PiBot-BT | S3-PSRAM | Needs / depends |
|------------|:----------:|:--------:|:--------:|-----------------|
| ESP32 (classic) SoC | ✓ | ✓ | N/A | Shipped PiBot target |
| ESP32-S3 SoC | N/A | N/A | ✓ | Future SKU; different BSP |
| PSRAM | N/A | N/A | opt | S3 class; **PiBot V1 has no PSRAM** → WiFi+BT concurrent **N/A** on PiBot |
| Flash 8 MB (default image) | ✓ | ✓ | opt | `MEMORY_8_MB` |
| Flash 4 MB | opt | opt | opt | `MEMORY_4_MB` |
| TFT + touch (ST7789 class) | ✓ | ✓ | opt | Depends on board file |
| Buttons / encoder / switch / pot | ✓ | ✓ | opt | PiBot BSP |
| Buzzer | ✓ | ✓ | opt | BSP |
| Brightness PWM | ✓ | ✓ | opt | BSP |
| SD card (SPI) | ✓ | ✓ | opt | BSP |
| SDIO SD | N/A | N/A | N/A | **Needs** SDIO-capable routing; not on PiBot V1 |
| USB **device** CDC (`USB_SERIAL_SERVICE`) | N/A | N/A | opt | **Depends on** MCU with native USB device + BSP (ESP32 classic uses **external USB–UART** to RJ11; not TinyUSB CNC link on PiBot). **Revisit** when a USB-capable pendant board exists. |
| USB OTG **host** (pendant as host) | N/A | N/A | opt | **Needs** host-capable USB + power; not PiBot V1 |
| Environmental sensor (DHT11/22, BMP280/BME280, Analog) | — | — | opt | `SENSOR_SERVICE` + `SENSOR_DHT` / `SENSOR_BMP280` / `SENSOR_ANALOG`; one type per build; not on PiBot V1; driver in `hardware/common/drivers/sensor_*/`; see [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) |
| Camera | N/A | N/A | opt | **Needs** PSRAM + BSP; not on PiBot |
| OLED (secondary display) | — | — | — | Not implemented |
| Recovery strap / pin | — | — | — | Not implemented |

---

## 2. Communication — CNC & local links

| Capability | PiBot-WiFi | PiBot-BT | S3-PSRAM | Needs / depends |
|------------|:----------:|:--------:|:--------:|-----------------|
| UART serial (RJ11 / CNC) | ✓ | ✓ | ✓ | `SERIAL_SERVICE` |
| Bluetooth Classic SPP (CNC) | N/A | ✓ | opt | **PiBot-WiFi:** **N/A** — **BUILD⊥** WiFi vs BT (no PSRAM). **PiBot-BT:** primary CNC path when WiFi off |
| Bluetooth LE GATT (CNC) | N/A | ✓ | opt | Same as SPP column |
| WiFi STA / AP | ✓ | N/A | ✓ | **PiBot-BT:** **N/A** — WiFi stack off in that SKU |
| TCP socket **client** → CNC | opt | N/A | opt | **Needs** WiFi; `SOCKET_CLIENT_SERVICE`; **BUILD⊥** with WS client, WebUI, SSDP, WS server |
| TCP socket **server** ← CNC | opt | N/A | opt | **Needs** WiFi; **BUILD⊥** with socket client |
| WebSocket **client** → CNC (`ws://`) | ✓ | N/A | opt | **Needs** WiFi + `WEB_SERVICES`; default ON in template; **BUILD⊥** with `SOCKET_CLIENT_SERVICE` |
| MKS / printer-specific serial | — | — | — | Not targeted |
| RX/TX pin swap (setting) | ✓ | ✓ | ✓ | |

---

## 3. Network & services (need IP)

| Capability | PiBot-WiFi | PiBot-BT | S3-PSRAM | Needs / depends |
|------------|:----------:|:--------:|:--------:|-----------------|
| mDNS | ✓ | N/A | opt | **Needs** `WIFI_SERVICE` |
| SSDP | ✓ | N/A | opt | **Needs** WiFi; forbidden with `SOCKET_CLIENT_SERVICE` (sanity) |
| HTTP server (`WEB_SERVICES`) | ✓ | N/A | opt | **Inside** `if(WIFI_SERVICE)` in CMake — **N/A** on BT-only image |
| WebUI bundle + `/ws` (webui-v3) | ✓ | N/A | opt | **Needs** WiFi + `WEBUI_SERVER` |
| WebSocket **data** `/wsdata` (esp3d-v1, V1 binary) | opt | N/A | opt | `WS_SERVER_SERVICE`; default **OFF** PiBot template (memory / SKU); see [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) |
| WebDAV | opt | N/A | opt | `WEBDAV_SERVICES` |
| FTP server | — | — | — | **Not planned** — use WebDAV + `/wsdata` (**esp3d-v1**); see [roadmap_modules.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/roadmap_modules.md) |
| NTP / time service | opt | N/A | opt | `TIME_SERVICE` |
| HTTP authentication (compile-time) | opt | N/A | opt | `ESP3D_AUTHENTICATION` |

---

## 4. Notifications (mostly HTTP)

| Capability | PiBot-WiFi | PiBot-BT | S3-PSRAM | Needs / depends |
|------------|:----------:|:--------:|:--------:|-----------------|
| Framework + TFT toast | ✓ | ✓ | opt | Local UI |
| WebUI `NOTIFICATION:` | ✓ | N/A | opt | **Needs** WiFi + WebUI |
| Email / Pushover / IFTTT / Telegram / HA / WhatsApp | ✓ | N/A | opt | **Needs** `NOTIFICATIONS_SERVICE` + **outbound IP** (WiFi) |

---

## 5. Storage & update

| Capability | PiBot-WiFi | PiBot-BT | S3-PSRAM | Needs / depends |
|------------|:----------:|:--------:|:--------:|-----------------|
| LittleFS on flash | ✓ | ✓ | ✓ | |
| FAT on flash | opt | opt | opt | `USE_FAT_INSTEAD_OF_LITTLEFS` |
| SD filesystem | ✓ | ✓ | opt | `SD_CARD_SERVICE` |
| GlobalFS (WebDAV union) | opt | N/A | opt | **Needs** WebDAV + IP |
| FW update from SD | ✓ | ✓ | ✓ | `UPDATE_SERVICE` |
| OTA via WebUI | ✓ | N/A | opt | **Needs** WiFi |
| Bootloader/partition update from SD | — | — | — | By design: app partition only |

---

## 6. CNC firmware **targets** (compile-time choice)

One target per image; all are **implemented** in tree — mark **✓** = selectable in CMake for **PiBot-WiFi** / **PiBot-BT**; **S3** same.

| Target | PiBot-WiFi | PiBot-BT | S3-PSRAM | Needs / depends |
|--------|:----------:|:--------:|:--------:|-----------------|
| FluidNC | ✓ (default) | ✓ | ✓ | `TARGET_FW_FLUIDNC` |
| grblHAL / GRBL | opt | opt | opt | Other `TARGET_FW_*` |
| Marlin / Repetier / Smoothieware | opt | opt | opt | 3D UI paths — [features_ui.md](ui-features-matrix.md) |

Screens, navigation, CNC vs 3D UI: **[features_ui.md](ui-features-matrix.md)**.

---

## 7. G-code / machine control

| Capability | PiBot-WiFi | PiBot-BT | S3-PSRAM | Needs / depends |
|------------|:----------:|:--------:|:--------:|-----------------|
| Priority pipeline, jog, overrides, workspace, homing, SD job, FluidNC-oriented controls | ✓ | ✓ | opt | **Depends on** selected `TARGET_FW_*` |
| Host G-code stream (grbl / no-SD / local macros) | 🚧 | 🚧 | 🚧 | Serial/USB/BT only; FluidNC/grblHAL SD jobs use `$SD/Run` / `$F=` — see [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) |
| Auto script at startup | opt | opt | opt | `ESP3D_LUA_AUTOSTART_SCRIPT` in `customizations/lua/customizations.h` |
| Lua 5.4 scripting / GPIO | opt | opt | opt | `LUA_INTERPRETER_SERVICE=ON` — see [lua_interpreter.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md) |

---

## 8. How to read this for **product planning**

- **✓** on **PiBot-WiFi** = what the **default committed CMake** is meant to ship for the WiFi pendant.  
- **opt** = engineering can turn it on, but validate **memory** ([esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)) and **policy** ([feature_resource_matrix.md](feature-resource-matrix.md)).  
- **N/A** = do **not** plan that feature on that SKU column without **changing hardware or radio choice**.  
- **—** = backlog / not built; **Needs / depends** says what would be required (silicon, PSRAM, USB, second product).

---

## 9. Implementation backlog

**Workflow:** pick an item → design (memory, CMake, docs) → implement → promote to a **matrix row** (§1–§7) with **✓** / **opt** → update or remove the line here.

| Topic | Status | Notes / dependencies |
|-------|--------|------------------------|
| **HTTPS** (TLS for embedded HTTP server) + **Brotli** compression | 🚧 Implemented (`HTTPS_SERVICE` option) | **PSRAM SKU required** — see [https_tls_setup.md](https-tls-setup.md) for cert generation and upload |
| **WSS** (`wss://`) — WebUI `/ws`, `/wsdata` server side | 🚧 Implemented | Free when `HTTPS_SERVICE=ON`: WebSocket handlers become `wss://` automatically via `esp_https_server`. WS **CNC client** (`wss://` outgoing) is separate — implemented without certificate verification (`skip_cert_common_name_check`, LAN + self-signed CNC); **CA verification** still to do — see [websocket_client.md](../codewiki/websocket_client.md#tls--wss-support) |
| **Time service** — extend beyond current `TIME_SERVICE` / NTP opt | Partial | Today: optional NTP via CMake. Backlog: UI polish, timezone edge cases, **RTC hardware** if a board adds one |
| **Lua 5.4 scripting** / GPIO / CNC bidirectional | ✅ Implemented | `LUA_INTERPRETER_SERVICE=ON`; ~32 KB heap; BT mode use with caution (low heap); see [lua_interpreter.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md) and [lua_scripting.md](lua-scripting-guide.md) |
| **FTP** server | Not planned | Superseded by WebDAV + WebSocket data channel; policy in [roadmap_modules.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/roadmap_modules.md) |
| **WebSocket auth** (session / token on upgrade) | Done (V1) / V2 draft | V1 stream authentication aligned with ESP3D — [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md), [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md). Explicit auth signal before login (`IH` `auth` byte) in the `esp3d-v2` draft — [websockets_protocol_V2_0_draft.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/websockets_protocol_V2_0_draft.md) |
| **API key authentication** (admin / user keys = HMAC of the password + per-device secret; HTTPS `Bearer` / `X-Api-Key`, `pwd=<key>` on serial, BT, `wss`; `[ESP560]`) | Planned (a15), design only | Shared with ESP3D. Master copy: `esp3d.io/esp3d-starlight/docs/roadmap/`; byte-identical local copy [ESP3D API Key Authentication — Design Spec.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/roadmap/ESP3D%20API%20Key%20Authentication%20%E2%80%94%20Design%20Spec.md). Needs `HTTPS_SERVICE` — see [release_plan.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/release_plan.md) |
| **SD bootloader / full partition** update | Planned | Policy + tooling; today app-only OTA/SD |
| **Camera** capture + HTTP/WebUI | Planned | **Needs** S3 + PSRAM + BSP (§1) |
| **Host G-code stream** (pure GRBL no-SD — next SKU) | In progress | Phase 1 host scheduler done; handler + UI TBD — [grbl_no_sd_preparation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/grbl_no_sd_preparation.md) |
| **Auto script at startup** | Planned | G-code host hook; UI toggle optional |
| **Ethernet** (core support, ESP3D 3.x parity) | Planned (added 2026-10-30) | ESP3D 3.x has Ethernet radio modes (`[ESP110]` `ETH-STA` / `ETH-AP`), an Ethernet STA fallback and Ethernet static IP settings. ESP3D-X has **no Ethernet code yet**: no `ESP3DRadioMode` value, no CMake option / `sanity_check.cmake` rule, no settings, no `esp_eth` use in `main/`. PHY / SPI Ethernet drivers: ESP-IDF `esp_eth` (no Ethernet driver in `hardware/` today). **No board in `boards/` to validate it**, and no Ethernet board with a display exists today, so the first board would be headless. Naming: when added, align `[ESP110]` with ESP3D 3.x (`ETH-STA` / `ETH-AP`) |
| **Radio mode naming** (clarify the modes across commands / INI / WebUI) | Planned (added 2026-10-30) | The same modes have different names depending on where they appear. Setup AP (`wifi_ap_config`): `WIFI-SETUP` in `[ESP104]` / `[ESP110]` / INI `sta_fallback` (since 2026-10-30), `SETUP` in INI `radio_mode`, `CONFIG` in `[ESP800]` `RadioMode` (read by the WebUI). Other `[ESP110]` tokens (`STA`, `AP`, `BTSERIAL`, `BTBLE`, `OFF`) differ from ESP3D 3.x (`WIFI-STA`, `WIFI-AP`, `BT`, `ETH-STA`, `ETH-AP`, `OFF`), and ESP3D has a single `BT` where ESP3D-X has BT serial and BLE. `wifi_ap_limited` is reported by `[ESP104]` (`LIMITED`) but cannot be set. To do: one naming table for all entry points, check every consumer (WebUI, TFT screens, scripts, INI files in the field) before renaming, and keep the old INI names as aliases if needed. Linked to the Ethernet row (`ETH-*` modes) |
| **Output client naming** (`[ESP950]` USB: OTG vs CDC) | Partly done (2026-10-30) | Names decided: `USB-OTG` (USB host client, `usb_serial`: the pendant talks to the controller USB port) and `USB-CDC` (native USB device client). **Done:** `[ESP950]` reports and accepts `USB-OTG` (was `USB`, which it no longer accepts); INI `system/output` accepts `USB-OTG` and keeps `USB` as an alias for INI files in the field. ESP3D 3.x still uses `USB`. `USB-CDC` (CNC output role, Phase 6 of [usb_device_cdc_client_study.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)) in `[ESP950]` and INI `system/output` since 2026-10-31. **Remaining (a15):** user docs and esp3d.io pages for `USB-CDC`; `[ESP400]` output client label `usb port`; TFT output selector entry when a display board gets USB CDC |

Add rows here for new epics (e.g. Matter, Ethernet PHY) before they exist in code.

---

### 9.1 HTTPS + Brotli — memory analysis and prerequisites

**Why PSRAM is required (not optional):**

TLS protocol overhead (mbedTLS, `esp_https_server`) is independent of certificate type.
A self-signed certificate costs nearly as much RAM as a CA-signed one — the savings are minimal (~2 KB for the chain). The cost is the TLS protocol itself:

| Component | Typical size |
|---|---|
| SSL context (`mbedtls_ssl_context`) | ~20–30 KB |
| TLS IN record buffer | 16 KB (default) |
| TLS OUT record buffer | 16 KB (default) |
| Certificate + private key parsing | ~4–6 KB |
| Crypto scratch (RSA/ECDSA operations) | ~4–8 KB |
| **Minimum total per connection** | **~50 KB** |

Available DRAM in WiFi STA mode: **~75 KB free**, but largest contiguous block drops to
**~928 B** during CNC initialisation (measured). A 50 KB allocation will fail under
real load — the heap is too fragmented even though total free looks sufficient.

**mbedTLS tuning (possible but not sufficient without PSRAM):**

The following `sdkconfig` options reduce TLS overhead. They help but do not eliminate
the PSRAM requirement:

| Option | Default | Reduced | Risk |
|---|---|---|---|
| `MBEDTLS_SSL_IN_CONTENT_LEN` | 16 384 B | 4 096 B | Rejects large TLS records from some clients |
| `MBEDTLS_SSL_OUT_CONTENT_LEN` | 16 384 B | 4 096 B | May break chunked uploads |
| Use ECDSA P-256 instead of RSA 2048 | — | saves ~4 KB crypto scratch | Smaller cert, faster handshake |
| Disable unused cipher suites | — | saves ~2–4 KB code+data | Must keep AES-GCM for browser compat |

With all tuning applied: **~25–30 KB minimum per connection**. Still a large single
allocation on a fragmented heap. Under concurrent HTTP + CNC + LVGL load, an OOM crash
is realistic.

**Brotli compression:**

Browsers only serve `Accept-Encoding: br` over HTTPS (Chrome, Firefox, Edge enforce this).
Brotli server-side encoding requires ~8–16 KB additional working memory per response.
This further increases pressure beyond the TLS baseline.

**Recommended implementation path:**

1. **Hardware prerequisite:** PSRAM SKU (ESP32-S3 or ESP32 with 4 MB PSRAM).
   mbedTLS can be configured to allocate its buffers from PSRAM (`CONFIG_MBEDTLS_EXTERNAL_MEM_ALLOC`),
   freeing DRAM for LVGL and CNC tasks.
2. **Replace HTTP with HTTPS** — do not run both in parallel (doubles memory cost).
3. **Self-signed certificate** stored in NVS or flash partition — acceptable for LAN use;
   avoids certificate renewal infrastructure.
4. **Apply mbedTLS tuning** from the table above as a secondary optimisation after PSRAM
   is confirmed working.
5. **Brotli** can be added as a compile-time option once HTTPS is stable —
   pre-compress static assets (WebUI) at build time rather than compressing on-the-fly.

**Do not attempt on no-PSRAM hardware.** The risk of OOM under real load is too high
for a production CNC pendant where a crash during machining is unacceptable.

---

## 10. Document maintenance

- [ ] Revisit **USB serial** matrix row when a **USB-device** pendant PCB exists.  
- [ ] Add a **fourth SKU column** if another shipped board diverges from PiBot / S3 placeholder.  
- [ ] On **WebSocket auth** spec: add §3 matrix rows + trim §9 row.  
- [ ] Keep [features_ui.md](ui-features-matrix.md) aligned when backlog items need **screens** or **settings**.  
- [ ] After shipping a §9 item, **update matrices** and **delete or shrink** its backlog line.
