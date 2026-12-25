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

核心建置編排層。`build_mgr.py` 會從 `boards/*/build_scripts/variants.py` 探索所有開發板／變體組合，委派給各開發板的 `build_one.py` 指令碼，收集二進位檔大小指標，並產出跨變體總覽。`validate_build_scripts.py` 會在每次建置前，強制檢查開發板建置指令碼與根目錄 `CMakeLists.txt` 之間的一致性。

| 指令碼 | 角色 |
|---|---|
| `build_mgr.py` | 最上層編排器；支援互動模式與 CLI 模式 |
| `validate_build_scripts.py` | 交叉核對 CMake 選項宣告 |
| `size_report.py` | 針對每個變體解析 `idf.py size --format json` |
| `aggregate_size_summary.py` | 產出對齊的 DRAM／IRAM／Flash 表格 |

### 2. UI 資源管線 (`tools/build_scripts/`)

產出 `ui_resources` 快閃分割區，內含 LVGL 格式圖片、序列化字型資料區塊、主題調色盤資料與語言包。`resources_config.py` 是所有素材的單一真實來源；`generate_resources.py` 在韌體建置時執行，並輸出供韌體使用的 C 標頭檔（`esp3d_ui_offsets.h`、`esp3d_theme_palettes.h`、`esp3d_lang_packs.h`，以及自 a14 起供音效模組使用的 `esp3d_sound_defaults.h`）。自 a14 起，分割區二進位檔末尾會附加 96 位元組的建置尾部資料（變體＋韌體版本），供 SD 卡更新時檢查；請參閱 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)。

| 指令碼 | 角色 |
|---|---|
| `resources_config.py` | 宣告每個 `ImageConfig` 與 `FontConfig` 項目 |
| `generate_resources.py` | 轉換 PNG 與字型 `.c` 檔案；組裝分割區二進位檔與 C 標頭檔 |
| `generate_user_resources.py` | 重新建置含使用者覆寫內容的 `ui_resources.bin`，供 SD 卡燒錄使用 |
| `generate_single_resource.py` | 產出單一素材的 SD 卡修補資料區塊（`.bin`／`.fnt`） |
| `build_ui_resources_from_manifest.py` | 僅需 manifest JSON 即可運作、不依賴儲存庫的獨立建置程式 |
| `package_user_resources_kit.py` | 組裝出獨立完整、可散布的 `ui_resources_kit/` |

### 3. 輔助腳本 (`tools/build_scripts/`)

| 指令碼 | 角色 |
|---|---|
| `gen_dlc32_split_sdkconfig.py` | 將共用的 DLC32 sdkconfig 轉換為各傳輸方式專用的變體 |
| `gen_ota_initial.py` | 產生 8 KB 的 `ota_data_initial.bin`，供首次開機時選擇分割區 |
| `png_to_lvgl_c.py` | 將 PNG 轉換為 LVGL v9 的 `.c` 圖檔原始碼，供靜態編譯的圖示集使用 |

### 3b. 燒錄管理員 (`tools/flash_scripts/`)

`flash_mgr.py` 會產生某個變體的燒錄對照表 JSON（`--generate`，在各開發板建置結束時呼叫），並使用 esptool 從 `installer/` 燒錄變體。

| 模式 | 指令 |
|---|---|
| Interactive | `python flash_mgr.py` |
| 列出變體 | `python flash_mgr.py --list` |
| Flash | `python flash_mgr.py --variant NAME --port COM17 [--baud 921600] [--erase-flash]` |
| 產生燒錄對照表 | `python flash_mgr.py --variant NAME --generate [--flash-params PATH]` 或 `--variant-dir DIR --generate` |

- 燒錄位址來自該變體實際的分割區表（在其他檔案旁解析 `partitions_<N>mb.bin`）；寫死的 PiBot 版面備用值僅在找不到分割區表時才使用。
- 開機載入程式的位址依晶片而異（ESP32 / S2 為 `0x1000`，S3 / C3 / C6 / H2 為 `0x0`，C5 / H4 / P4 為 `0x2000`）。
- **互動精靈（a14）：**依序詢問變體、連接埠、鮑率與抹除，並以先前儲存的選擇為預設值（`.flash_mgr_prefs.json`）。第一步之後的每個步驟都有 `B) Back` 選項。最後一律顯示摘要：Enter 開始、數字僅變更該步驟、`B` 返回上一步、`Q` 結束。
- `.bat` 輔助程式（`eraseflash.bat`、`flash4mb.bat`、`flash8mb.bat`、`dump.bat` 等）是本機捷徑；`eraseflash.bat` 現在使用 `--chip auto`。

### 4. UI Studio (`tools/ui_studio/`)

本機 Flask 網頁應用程式，提供瀏覽器型 GUI，用於自訂三種 UI 資源類型：主題色彩（26 個語意權杖）、圖片（每個圖示的 PNG 覆寫）與字型（TTF 轉換或 `.c` 檔案取代）。會藉執行隨附工具包的指令碼，產生 `esp3dtheme.ini`、單一的 `.bin`/`.fnt` SD 補丁，或完整的 `ui_resources.bin` 重建。

### 5. 韌體模擬器 (`tools/fw_simulator/`)

PC 端序列模擬器，可在實體或虛擬 UART 上模擬 CNC 與 3D 印表機韌體，無需實際 CNC 硬體即可對手持控制器的 GCode 派送與 UI 流程進行端對端測試。支援 FluidNC（6 軸、Grbl 即時狀態）、Marlin、Repetier 與 Smoothieware，並具備溫度物理模擬。

### 6. 通訊用戶端 (`tools/`)

獨立除錯終端機，對應手持控制器的每個傳輸通道：

| 工具 | 傳輸方式 | 目標韌體模組 |
|---|---|---|
| `serial_bridge.py` | UART（雙連接埠中繼） | `ESP3DSerialClient` |
| `fluidnc_serial.py` | UART（單一連接埠） | `ESP3DSerialClient` |
| `fluidnc_ble.py` | BLE GATT `0xFFF0` | `ESP3DBTBleClient` |
| `fluidnc_bt.py` / `grblhal_bt.py` | BT Classic SPP | `ESP3DBTSerialClient` |
| `grblhal_telnet.py` | TCP/Telnet | `ESP3DSocketClient` |
| `ws_transfer_test.py` | WebSocket V1 `/wsdata` | `ESP3DWebsocketClient` |

### 7. 資源產生 (`tools/`)

字型、圖片與語言包的離線轉換與稽核工具：

- **`tools/fonts/`** — `ttf_to_fnt.py`（純 Python，透過 FreeType + fontTools 將 TTF 轉為 `.fnt`）與 `font_c_to_fnt.py`（將 `lv_font_conv` 的 `.c` → `.fnt` 交叉核對）
- **`tools/images/`** — `image_c_to_bin.py`（LVGL 圖片 `.c` → `.bin` 的參考轉換器）
- **`tools/images_converter/`** — `raw2png.py` / `raws2pngs.py` (ESP32 screen snapshot → PNG)
- **`tools/language_packs/`** — `build_template.py`（由 `*_defs.inc` 巨集產生 `template.lng`）與 `audit_translations.py`（偵測整個程式碼庫中未使用或未定義的 `ESP3DLabel::` 參照）

### 8. Lua 引擎 (`components/EspLuaEngine/`)

內嵌的 Lua 5.4.7 執行階段元件，並提供 C++ 包裝層（`EspLuaEngine`），以便在 ESP32 上支援指令碼。內含主機端維護指令碼 `cleanLua.py`。這是韌體元件；主機端工具的部分僅限於該維護指令碼與建置整合。

---

### 9. CMake 設定 (`CMakeLists.txt`, `cmake/`) — a14 變更

| 檔案 | 變更 |
|---|---|
| `CMakeLists.txt` | 新增開發板選項 `ESP32_S3_TOUCH_LCD_1_47`、`ESP32_S3_LCD_1_47B`（16 MB + 8 MB PSRAM，小型狀態顯示器）、`BOARD_DISPLAY_TEST`（不使用 LVGL 的 LCD／觸控啟動驗證）、服務選項 `USB_CDC_DEVICE_SERVICE`（原生 USB CDC 裝置命令用戶端） |
| `cmake/build_config_name.cmake`（新增） | 計算 `BUILD_CONFIG_NAME`（例如 `ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc`，啟用記錄時再加上 `_LOG_<LEVEL>`），用於 `installer/<name>/`，並以 `ESP3D_BUILD_CONFIG_NAME` 編入程式（由 `[ESP420]` 回報）。在 `project()` 之前由 `features.cmake` 引入。它會寫入 `<build_dir>/build_config_name.txt`，供開發板建置指令碼（`installer_config_name()`）讀取 |
| `cmake/features.cmake` | 來自開發板設定的 `UI_TIER`：`SMALL` → `ESP3D_UI_SMALL`（獨立自足的儀表板 `display/small_ui`、內建 LVGL 字型、無 `ui_resources` 分割區，且**不含** `ESP3D_DISPLAY_FEATURE`：核心會將此開發板視為無頭模式）；未設定 → 手持控制器 UI。並定義 `USB_CDC_DEVICE_SERVICE` 與記錄後端的值 |
| `cmake/dev_tools.cmake` | 記錄後端文件化為 0–5（5 = USB CDC #1）。`ESP3D_LOG_BACKEND` 可用 `-DESP3D_LOG_BACKEND=N` 覆寫。後端 3（telnet）是**觀察者建置**：它會強制開啟 telnet 伺服器，並在這些選項成為巨集定義之前關閉 WiFi CNC 的 socket 用戶端與探索服務（mDNS、SSDP），因此 WiFi CNC 輸出會消失；若要除錯 WiFi CNC，請使用 1（SD）或 0（序列） |
| `cmake/postbuild.cmake` | 針對本次建置中為 ON 的每個根層級 `OPTION()`，寫入一個空的 `installer/<variant>/features/<OPTION>.tag`（清單取自 `CMakeLists.txt`，資料夾每次建置都會重新建立），供 `package_user_resources_kit.py` 讀取。應用程式目標依賴開機程式子建置，因此在乾淨建置時，`bootloader.bin` 的複製已無法先執行 |
| `cmake/sanity_check.cmake` | `USB_CDC_DEVICE_SERVICE`：僅限 ESP32-S2 / S3，需開發板明確啟用（`BOARD_USB_CDC_DEVICE_SUPPORTED`），並與 `USB_SERIAL_SERVICE` 互斥；`ESP3D_LOG_BACKEND=5` 需要 `USB_CDC_DEVICE_SERVICE` |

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
