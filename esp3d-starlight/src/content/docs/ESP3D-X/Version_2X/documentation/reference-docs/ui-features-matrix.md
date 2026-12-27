---
title: "UI features × SKU"
---

> Last updated: 2026-03-22  
> Companion to **[features.md](features-matrix.md)** (silicon, peripherals, connectivity, network, storage).

This document is about **LVGL**: how screens and navigation **adapt** to **available inputs** and to the **machine target** (CNC vs 3D). **Serial / Bluetooth / WiFi** behaviour is described in `features.md`; the **G-code pipeline** is shared — only presentation and some flows differ.

**Firmware roadmap (HTTPS, WSS, time, Lua, …):** the **single backlog table** lives in **[features.md §9 Implementation backlog](features-matrix.md#9-implementation-backlog)**. When an item needs **new settings screens**, **toasts**, or **wizards**, add a bullet under **§4** below or extend **§10 TODO** in `features.md`.

---

## CNC vs 3D: same hardware, different UI

**Differentiation is mostly UI**, not a requirement for different ESP32 boards:

| Choice | CMake / code | Effect |
|--------|--------------|--------|
| CNC-oriented pendant | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBL`, `TARGET_FW_GRBLHAL`, … | UI under **`main/display/cnc/…`** (e.g. FluidNC jog, probe, macros tuned for CNC controllers). |
| 3D printer–oriented pendant | `TARGET_FW_MARLIN`, `TARGET_FW_REPETIER`, `TARGET_FW_SMOOTHIEWARE` | UI under **`main/display/3dprinter/…`** (temperatures, bed, filament-oriented flows). |

The **same** PCB (TFT + touch, with or without encoder/buttons) can run **either** persona by rebuilding with another **`TARGET_FW_*`**. Hardware matrices in [features.md](features-matrix.md) stay valid; this file tracks **what the operator sees**.

---

## Input hardware and UI navigation

**Connectivity** (UART / BT / WiFi to the machine) and **input devices** (encoder, keys, buzzer) are **orthogonal**:

- Two pendents can both use **Serial + optional WiFi IP CNC** while one has **only touch** and another has **encoder + 3 buttons + buzzer**.
- The code enables physical drivers via board **`board_config.cmake`** flags: `HARDWARE_ENCODER`, `HARDWARE_BUTTONS`, `HARDWARE_SWITCH`, `HARDWARE_POTENTIOMETER` → `ESP3D_HARDWARE_*_FEATURE` in `cmake/features.cmake`.
- If some inputs are **missing**, **`ESP3D_EMULATE_HARDWARE`** is defined when any of encoder / switch / pot is off — the UI can expose **virtual** controls (e.g. on-screen mirrors of physical keys, touch-only jog).

| Input profile (example) | Primary navigation | Typical jog / adjust | Audio feedback |
|-------------------------|-------------------|----------------------|----------------|
| **Full pendant** (PiBot V1 ref.) | Encoder + buttons + switch + pot + touch | Encoder + hold-to-run | Buzzer |
| **Minimal** (TFT + touch only) | Touch lists / pads | Touch step + continuous | Optional buzzer if wired |

**Product rule:** ship a **board file** that matches the BOM; do not assume PiBot’s full keypad on a touch-only product without enabling emulation or simplifying screens.

---

## SKU columns (connectivity)

| Column | Meaning |
|--------|---------|
| **PiBot-WiFi** | `WIFI_SERVICE=ON`, `BT_SERVICE=OFF` (default pendant image). |
| **PiBot-BT** | `WIFI_SERVICE=OFF`, `BT_SERVICE=ON` (same PCB, Bluetooth CNC). |
| **S3-PSRAM** | Placeholder future board; UI stack unchanged unless BSP differs. |

## Legend

| Cell | Meaning |
|:----:|---------|
| **✓** | Screen or behaviour available for this SKU. |
| **N/A** | Not applicable (stack missing, e.g. no WiFi → no WiFi scan). |
| **opt** | Optional build (`TFT_UI_SERVICE`, target firmware, etc.). |
| **—** | Not implemented. |
| **🚧** | Partial / WIP. |

---

## 1. UI capability bundles (matrix)

| Capability | PiBot-WiFi | PiBot-BT | S3-PSRAM | Needs / depends |
|------------|:----------:|:--------:|:--------:|-----------------|
| Full pendant shell (`TFT_UI_SERVICE`): menus, status, jog, files, settings | ✓ | ✓ | opt | **`TARGET_FW_*`** picks **CNC vs 3D** subtree |
| **Output selection** — Serial, BT¹, **IP CNC** (TCP / WebSocket) | ✓ | ✓² | opt | ¹**PiBot-WiFi:** BT outputs **N/A**. ²**PiBot-BT:** IP CNC **N/A** (no WiFi) |
| **WiFi scan** screen (+ *Enter manually*: hidden SSID) | ✓ | N/A | opt | WiFi stack |
| **Bluetooth scan** screen (+ *Enter manually*: host address) | N/A | ✓ | opt | BT stack |
| **Server scan** (mDNS CNC discovery, + *Enter manually*: server without mDNS) | ✓ | N/A | opt | WiFi + IP client feature |
| **WebSocket path** setting (CNC WS client) | ✓ | N/A | opt | `WS_CLIENT_SERVICE` |
| **UI lock**, themes, language packs (SD), backlight timeout, orientation | ✓ | ✓ | opt | Settings in NVS / SD |
| LVGL **change detection** & **timer-based** screen transitions | ✓ | ✓ | opt | `CLAUDE.md` |
| **Virtual** on-screen buttons (mirror physical or replace them) | ✓ | ✓ | opt | Stronger on **minimal** input profiles |

---

## 2. Screens & shared components (detail)

Implementation: **`main/display/`** — **`cnc/`** vs **`3dprinter/`** according to **`TARGET_FW_*`**. The table below lists **CNC-oriented** names; 3D builds expose an equivalent set with different layouts.

| Screen / component | PiBot-WiFi | PiBot-BT | Notes |
|--------------------|:----------:|:--------:|-------|
| Splash | ✓ | ✓ | |
| SD-driven update screen (boot) | ✓ | ✓ | |
| Main (circular menu) | ✓ | ✓ | Tree differs CNC vs 3D |
| Connection status | ✓ | ✓ | Reflects available transports |
| Firmware / machine status | ✓ | ✓ | |
| Information (version, build) | ✓ | ✓ | |
| Live status (position, overrides, job) | ✓ | ✓ | CNC vs 3D fields differ |
| Jog | ✓ | ✓ | Encoder vs touch-heavy |
| SD files browser | ✓ | ✓ | |
| Macros | ✓ | ✓ | CNC-centric naming on FluidNC |
| Probe / tool change | ✓ | ✓ | Typical CNC SKU |
| Settings (hub) | ✓ | ✓ | |
| Languages | ✓ | ✓ | Packs on SD |
| Theme | ✓ | ✓ | |
| Backlight level | ✓ | ✓ | |
| Screen orientation | ✓ | ✓ | |
| Sound (mute / enable) | ✓ | ✓ | |
| Lock button visibility | ✓ | ✓ | |
| Output selector | ✓ | ✓ | IP entries **N/A** on PiBot-BT |
| Baud rate (UART) | ✓ | ✓ | |
| WiFi scan | ✓ | N/A | |
| Bluetooth scan | N/A | ✓ | |
| Server scan (CNC over IP) | ✓ | N/A | `_telnet._tcp` / `_ws._tcp` per build |
| Settings list (extended) | ✓ | ✓ | |
| Polling interval | ✓ | ✓ | |
| Screen timeout | ✓ | ✓ | |
| File extensions filter | ✓ | ✓ | |
| Jog steps / feedrate editors | ✓ | ✓ | |
| Show/hide Macros, Probe, Change tool | ✓ | ✓ | |
| Bypass safety focus | ✓ | ✓ | |
| RX/TX swap | ✓ | ✓ | |
| WebSocket CNC path | ✓ | N/A | `WS_CLIENT_SERVICE` only |
| Reset settings | ✓ | ✓ | |
| Message box (shared) | ✓ | ✓ | |
| Input editor (numeric, float, list, PIN, text) | ✓ | ✓ | |

---

## 3. Related docs

- [features.md](features-matrix.md) — hardware profiles, connectivity matrix, `HARDWARE_*`.  
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — LVGL / heap.  
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — transport status strings.  
- `CLAUDE.md` (repo root) — LVGL thread and redraw rules.

---

## 4. UI work tied to the firmware backlog

Use this list for **LVGL-only** follow-ups; the epic still belongs in [features.md §9](features-matrix.md#9-implementation-backlog).

| Backlog epic (see `features.md` §9) | Typical UI work |
|-------------------------------------|-----------------|
| HTTPS / WSS | Certificate upload UI, lock icons, error surfacing |
| Time / NTP / RTC | Timezone UI, manual set, “sync now”, RTC indicator if hardware |
| WebSocket auth | Login / session UX — see [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) and the `esp3d-v2` draft [websockets_protocol_V2_0_draft.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/websockets_protocol_V2_0_draft.md) |
| Lua / scripting | Optional script editor screen — **high RAM risk**; may stay host-only |

---

## TODO (UI doc)

- [ ] Regenerate **§2** from `main/display` if folder layout is reorganized.  
- [ ] If **TFT_UI_SERVICE** can be OFF in a headless build, add a row for **headless** SKU.  
- [ ] Add a one-page **side-by-side** screenshot or wire list: FluidNC main vs Marlin main (optional).  
- [ ] When a §9 item **ships**, update screens in **§2** and remove stale rows from **§4**.
