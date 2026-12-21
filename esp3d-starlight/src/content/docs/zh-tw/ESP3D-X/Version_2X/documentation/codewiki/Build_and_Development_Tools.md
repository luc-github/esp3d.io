---
title: "建置與開發工具"
---

# 建置與開發工具

## 目的

`Build_&_Development_Tools` 模組是支援 Pibot CNC Pendant 完整韌體開發生命週期的主端（host 端）工具鏈。它涵蓋多開發板／多變體的 ESP-IDF 建置協調、UI 資源產生與自訂、PC 端傳輸除錯用戶端、可在沒有實際 CNC 硬體的情況下進行測試的韌體模擬器、素材轉換工具程式（字型、圖片、語言包），以及一個嵌入式 Lua 腳本引擎元件。所有指令碼都在開發者的工作站上執行——本模組中沒有任何內容會被燒錄到 ESP32。

---

## 架構

```mermaid
graph TD
    subgraph Build_Management["建置管理 (tools/build_scripts/)"]
        BM["build_mgr.py\n協調器"]
        VBS["validate_build_scripts.py\nCMake 守衛"]
        SR["size_report.py\n各變體指標"]
        ASS["aggregate_size_summary.py\n跨變體摘要"]
    end

    subgraph UI_Resources["UI 資源管線 (tools/build_scripts/)"]
        RC["resources_config.py\n圖片＋字型登錄"]
        GR["generate_resources.py\n韌體建置產生器"]
        GUR["generate_user_resources.py\nSD 卡覆寫產生器"]
        GSR["generate_single_resource.py\n單一素材修補"]
        BUM["build_ui_resources_from_manifest.py\n獨立建置器"]
        PUK["package_user_resources_kit.py\n套件組裝器"]
    end

    subgraph Utilities["工具程式 (tools/build_scripts/)"]
        GDS["gen_dlc32_split_sdkconfig.py"]
        GOI["gen_ota_initial.py"]
        PLV["png_to_lvgl_c.py"]
    end

    subgraph UI_Studio["UI Studio (tools/ui_studio/)"]
        APP["app.py\nFlask 應用程式 + Colors API"]
        KIT["kit_api.py\n圖片與字型 Blueprint"]
    end

    subgraph Simulators["韌體模擬器 (tools/fw_simulator/)"]
        FWS["fw_simulator.py\n分派器"]
        FLU["fluidnc.py"]
        MAR["marlin.py"]
        REP["repetier.py"]
        SMO["smoothieware.py"]
    end

    subgraph Comm_Clients["通訊用戶端 (tools/)"]
        SB["serial_bridge.py\n雙向中繼"]
        BT["bt_client/*\nBLE + BT SPP"]
        TEL["grblhal_telnet.py\nTCP/Telnet"]
        WST["ws_transfer_test.py\nWebSocket V1"]
    end

    subgraph Resource_Gen["資源產生 (tools/)"]
        TTF["ttf_to_fnt.py\nTTF → .fnt"]
        FC2F["font_c_to_fnt.py\n.c → .fnt"]
        IC2B["image_c_to_bin.py\n.c → .bin"]
        R2P["raw2png.py\nSnapshot → PNG"]
        LANG["build_template.py\naudit_translations.py"]
    end

    subgraph Lua["Lua 引擎 (components/EspLuaEngine/)"]
        LUA["Lua 5.4.7\n嵌入式執行階段"]
        LUAH["EspLuaEngine.h\nC++ 封裝"]
    end

    BM -->|前置檢查| VBS
    BM -->|各開發板建置| BoardScripts["boards/*/build_scripts/"]
    BM -->|建置後| SR --> ASS
    BM -->|觸發| GR
    GR -->|讀取| RC
    GR -->|產生| BIN["ui_resources_*.bin"]
    GR -->|產生| HDR["C 標頭檔 (韌體原始碼)"]
    GR -->|產生| MAN["Manifest JSON"]
    MAN --> BUM & GSR & PUK
    PUK -->|打包| KIT_DIR["ui_resources_kit/ (配發)"]

    APP --> KIT
    KIT -->|子程序| BUM & GSR
    KIT -->|子程序| TTF

    FWS --> FLU & MAR & REP & SMO
    FWS <-->|UART| ESP32["ESP32 Pendant"]

    SB & BT & TEL & WST <-->|傳輸協定| ESP32

    TTF & FC2F --> FNT[".fnt 二進位資料 → ui_resources 分割區"]
    IC2B --> IMGBIN[".bin 圖片二進位資料"]
    R2P --> PNG_OUT["PNG (除錯)"]
    LANG --> LNG["template.lng / .lng 套件"]

    LUAH --> LUA
```

---

## Sub-modules

### 1. 建置管理 (`tools/build_scripts/`)

The core build orchestration layer. `build_mgr.py` discovers all board/variant pairs from `boards/*/build_scripts/variants.py`, delegates to per-board `build_one.py` scripts, collects binary size metrics, and produces cross-variant summaries. `validate_build_scripts.py` enforces consistency between board build scripts and the root `CMakeLists.txt` before every build.

| Script | Role |
|---|---|
| `build_mgr.py` | Top-level orchestrator; interactive and CLI modes |
| `validate_build_scripts.py` | Cross-checks CMake option declarations |
| `size_report.py` | Parses `idf.py size --format json` per variant |
| `aggregate_size_summary.py` | Produces aligned DRAM/IRAM/Flash table |

### 2. UI 資源管線 (`tools/build_scripts/`)

Generates the `ui_resources` flash partition containing LVGL-format images, serialized font blobs, theme palette data, and language packs. `resources_config.py` is the single source of truth for all assets; `generate_resources.py` runs at firmware build time and emits the C headers consumed by the firmware (`esp3d_ui_offsets.h`, `esp3d_theme_palettes.h`, `esp3d_lang_packs.h`, and since a14 `esp3d_sound_defaults.h` for the sound module). Since a14 the partition binary also ends with a 96-byte build trailer (variant + firmware version) checked by the SD-card update; see [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md).

| Script | Role |
|---|---|
| `resources_config.py` | Declares every `ImageConfig` and `FontConfig` entry |
| `generate_resources.py` | Converts PNGs and font `.c` files; assembles partition binary + C headers |
| `generate_user_resources.py` | Rebuilds `ui_resources.bin` with user overrides for SD-card flashing |
| `generate_single_resource.py` | Produces single-asset SD-card patch blobs (`.bin` / `.fnt`) |
| `build_ui_resources_from_manifest.py` | Repo-independent standalone builder using only a manifest JSON |
| `package_user_resources_kit.py` | Assembles a self-contained distributable `ui_resources_kit/` |

### 3. 輔助腳本 (`tools/build_scripts/`)

| Script | Role |
|---|---|
| `gen_dlc32_split_sdkconfig.py` | Transforms shared DLC32 sdkconfig into transport-specific variants |
| `gen_ota_initial.py` | Generates the 8 KB `ota_data_initial.bin` for first-boot partition selection |
| `png_to_lvgl_c.py` | Converts PNGs to LVGL v9 `.c` image sources for the statically-compiled icon set |

### 3b. 燒錄管理員 (`tools/flash_scripts/`)

`flash_mgr.py` generates the flash map JSON of a variant (`--generate`, called at the end of each board build) and flashes a variant from `installer/` with esptool.

| Mode | Command |
|---|---|
| Interactive | `python flash_mgr.py` |
| List variants | `python flash_mgr.py --list` |
| Flash | `python flash_mgr.py --variant NAME --port COM17 [--baud 921600] [--erase-flash]` |
| Generate the flash map | `python flash_mgr.py --variant NAME --generate [--flash-params PATH]` or `--variant-dir DIR --generate` |

- Flash offsets come from the variant's real partition table (`partitions_<N>mb.bin` parsed next to the other files); the hardcoded PiBot-layout fallbacks are only used when no table is found.
- The bootloader offset depends on the chip (`0x1000` on ESP32 / S2, `0x0` on S3 / C3 / C6 / H2, `0x2000` on C5 / H4 / P4).
- **Interactive wizard (a14):** variant, port, baud and erase are asked in turn, with the last saved choices as defaults (`.flash_mgr_prefs.json`). Every step after the first has a `B) Back` entry. A summary is always shown last: Enter starts, a number changes that step only, `B` goes back to the last step, `Q` quits.
- The `.bat` helpers (`eraseflash.bat`, `flash4mb.bat`, `flash8mb.bat`, `dump.bat`, …) are local shortcuts; `eraseflash.bat` now uses `--chip auto`.

### 4. UI Studio (`tools/ui_studio/`)

A local Flask web application providing a browser-based GUI for customizing the three UI resource types: theme colors (26 semantic tokens), images (per-icon PNG overrides), and fonts (TTF conversion or `.c` replacement). Produces `esp3dtheme.ini`, individual `.bin`/`.fnt` SD patches, or a full `ui_resources.bin` rebuild by shelling out to the bundled kit scripts.

### 5. 韌體模擬器 (`tools/fw_simulator/`)

PC-side serial simulator that impersonates CNC and 3D-printer firmware over a physical or virtual UART, enabling end-to-end testing of the pendant's GCode dispatch and UI flows without real CNC hardware. Supports FluidNC (6-axis, Grbl real-time status), Marlin, Repetier, and Smoothieware with temperature physics simulation.

### 6. 通訊用戶端 (`tools/`)

Standalone debug terminals mirroring every pendant transport channel:

| Tool | Transport | Target firmware module |
|---|---|---|
| `serial_bridge.py` | UART (two-port relay) | `ESP3DSerialClient` |
| `fluidnc_serial.py` | UART (single port) | `ESP3DSerialClient` |
| `fluidnc_ble.py` | BLE GATT `0xFFF0` | `ESP3DBTBleClient` |
| `fluidnc_bt.py` / `grblhal_bt.py` | BT Classic SPP | `ESP3DBTSerialClient` |
| `grblhal_telnet.py` | TCP/Telnet | `ESP3DSocketClient` |
| `ws_transfer_test.py` | WebSocket V1 `/wsdata` | `ESP3DWebsocketClient` |

### 7. 資源產生 (`tools/`)

Offline conversion and auditing tools for fonts, images, and language packs:

- **`tools/fonts/`** — `ttf_to_fnt.py` (pure-Python TTF→`.fnt` via FreeType + fontTools) and `font_c_to_fnt.py` (`lv_font_conv` `.c` → `.fnt` cross-check)
- **`tools/images/`** — `image_c_to_bin.py` (LVGL image `.c` → `.bin` reference converter)
- **`tools/images_converter/`** — `raw2png.py` / `raws2pngs.py` (ESP32 screen snapshot → PNG)
- **`tools/language_packs/`** — `build_template.py` (generate `template.lng` from `*_defs.inc` macros) and `audit_translations.py` (detect unused/undefined `ESP3DLabel::` references across the codebase)

### 8. Lua 引擎 (`components/EspLuaEngine/`)

An embedded Lua 5.4.7 runtime component with a C++ wrapper (`EspLuaEngine`) for scripting support on the ESP32. Includes a `cleanLua.py` host-side maintenance script. This is a firmware component; the host tooling aspect is limited to the maintenance script and build integration.

---

### 9. CMake 設定 (`CMakeLists.txt`, `cmake/`) — a14 變更

| File | Change |
|---|---|
| `CMakeLists.txt` | New board options `ESP32_S3_TOUCH_LCD_1_47`, `ESP32_S3_LCD_1_47B` (16 MB + 8 MB PSRAM, small status displays), `BOARD_DISPLAY_TEST` (LCD / touch bring-up without LVGL), service option `USB_CDC_DEVICE_SERVICE` (native USB CDC device command client) |
| `cmake/build_config_name.cmake` (new) | Computes `BUILD_CONFIG_NAME` (for example `ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc`, plus `_LOG_<LEVEL>` when logs are on), used for `installer/<name>/` and compiled in as `ESP3D_BUILD_CONFIG_NAME` (reported by `[ESP420]`). Included from `features.cmake` before `project()`. It writes `<build_dir>/build_config_name.txt`, read by the board build scripts (`installer_config_name()`) |
| `cmake/features.cmake` | `UI_TIER` from the board config: `SMALL` → `ESP3D_UI_SMALL` (self-contained dashboard `display/small_ui`, built-in LVGL fonts, no `ui_resources` partition, and **no** `ESP3D_DISPLAY_FEATURE`: the core treats the board as headless); unset → the pendant UI. Defines for `USB_CDC_DEVICE_SERVICE` and the log backend value |
| `cmake/dev_tools.cmake` | Log backends documented 0–5 (5 = USB CDC #1). `ESP3D_LOG_BACKEND` can be overridden with `-DESP3D_LOG_BACKEND=N`. Backend 3 (telnet) is an **observer build**: it forces the telnet server ON and the WiFi CNC socket client and discovery services (mDNS, SSDP) OFF before the options become defines, so the WiFi CNC output disappears; to debug a WiFi CNC use 1 (SD) or 0 (serial) |
| `cmake/postbuild.cmake` | Writes one empty `installer/<variant>/features/<OPTION>.tag` per root `OPTION()` that is ON in this build (list read from `CMakeLists.txt`, folder recreated every build), read by `package_user_resources_kit.py`. The app target depends on the bootloader sub-build, so the `bootloader.bin` copy can no longer run first on a clean build |
| `cmake/sanity_check.cmake` | `USB_CDC_DEVICE_SERVICE`: ESP32-S2 / S3 only, board opt-in (`BOARD_USB_CDC_DEVICE_SUPPORTED`), exclusive with `USB_SERIAL_SERVICE`; `ESP3D_LOG_BACKEND=5` requires `USB_CDC_DEVICE_SERVICE` |

---

## 關鍵資料流程

```mermaid
flowchart LR
    VPY["variants.py（各開發板）"] -->|偵測發現| BM["build_mgr.py"]
    BM -->|build_one.py 變體| IDF["idf.py（ESP-IDF）"]
    IDF -->|ELF + map 檔| SR["size_report.py"]
    SR -->|size_report.txt| INST["installer/variant/"]
    INST -->|彙整於| SUM["installer/size_summary.txt"]

    RC["resources_config.py"] --> GR["generate_resources.py"]
    PNG["resources/*.png"] --> GR
    FC["resources/fonts/**/*.c"] --> GR
    GR --> BIN_PART["ui_resources_*.bin（燒錄用）"]
    GR --> MAN["資源清冊 JSON"]
    GR --> HDR["C 標頭檔（韌體原始碼）"]
    MAN --> PUK["package_user_resources_kit.py"]
    PUK --> KIT["ui_resources_kit/（終端使用者 zip）"]
```

---

## 參考資料

### 核心元件文件

- **建置系統總覽：** `CLAUDE.md` § Build System、`cmake/features.cmake`、`cmake/sanity_check.cmake`
- **UI 資源二進位格式與分割區配置：** `docs/ui_resources/development.md`
- **主題調色盤權杖（token）參考：** `docs/ui_resources/theme_palette.md`
- **UI 樣式指南（LVGL）：** `docs/ui_resources/ui_style_guide.md`
- **UI 資源自訂（終端使用者）：** `docs/user documentation/ui_resources_customization.md`
- **Tools 目錄指南：** `docs/guides/tools.md`
- **開發板建置指南：** `docs/guides/board_build_guidelines.md`
- **功能資源矩陣（傳輸限制）：** `docs/features/feature_resource_matrix.md`
- **WebSocket V1 二進位通訊協定：** `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md`
- **記錄指南：** `docs/guides/esp3d_log_guide.md`

### 產生成品的執行期取用者

- `main/display/esp3d_resources.cpp` — 在執行期載入 `ui_resources` 分割區（`IdToFont`、`IdToImg`、`load_font`）
- `main/display/esp3d_ui.cpp` — 套用主題調色盤權杖（`ThemeColors`、`s_parseThemeIniEntry`）
- `main/modules/update/esp3d_update_service.cpp` — 套用 SD 卡上的 `ui_resources.bin` 修補檔
- `main/modules/translations/esp3d_translation_service.cpp` — 載入 `.lng` 語言套件

## 設計文件（儲存庫）

- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)


## 相關模組

- [lua_engine](lua_engine.md)
