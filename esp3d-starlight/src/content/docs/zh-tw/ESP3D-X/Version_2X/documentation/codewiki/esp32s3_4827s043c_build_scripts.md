---
title: "esp32s3_4827s043c_build_scripts"
---

# esp32s3_4827s043c_build_scripts

**ESP32-S3 4827S043C** 開發板（480×272 電容式觸控 LCD 面板）的建置自動化腳本。此模組負責完整的韌體建置流程：CMake 旗標組合、ESP-IDF 呼叫、UI 資源產生、factory 產物暫存，以及所有支援韌體版本的 installer 打包。

---

## 目錄

1. [模組總覽](#1-模組總覽)
2. [檔案結構](#2-檔案結構)
3. [架構圖](#3-架構圖)
4. [元件參考](#4-元件參考)
   - [variants.py](#41-variantspy)
   - [common.py](#42-commonpy)
   - [build_one.py](#43-build_onepy)
5. [Variant 型錄](#5-變體目錄)
6. [建置流程](#6-建置流程)
7. [CMake 旗標系統](#7-cmake-旗標系統)
8. [Installer 輸出結構](#8-installer-輸出結構)
9. [相依性對應](#9-相依性地圖)
10. [使用方式](#10-usage)
11. [相關模組](#11-相關模組)

---

## 1. 模組總覽

| 屬性 | 值 |
|---|---|
| **開發板** | ESP32-S3 4827S043C |
| **顯示器** | 480 × 272 px、RGB 並行介面、電容式觸控（GT911） |
| **解析度常數** | `res_480_272` |
| **IDF target** | `esp32s3` |
| **Flash 版本** | 僅 16 MB |
| **支援的 CNC 韌體** | FluidNC、grblHAL、GRBL |
| **傳輸方式** | Serial、WiFi（socket client） |
| **Factory 應用程式** | `boards/esp32s3_4827s043c/Factory/` |

這些腳本位於 `boards/esp32s3_4827s043c/build_scripts/`，並遵循本儲存庫中所有開發板目標共用的三檔案模式。它們是開發者針對此開發板進行建置時的主要進入點，也會由全儲存庫的建置管理員（`tools/build_scripts/build_mgr.py`）以程式方式呼叫。

> **另請參見：**[`esp32s3_4827s043c_bsp.md`](esp32s3_4827s043c_bsp.md)（這些腳本所編譯的 Board Support Package（BSP）），以及 [`esp32s3_4827s043c_factory.md`](esp32s3_4827s043c_factory.md)（其產物在此暫存的 factory 應用程式）。

---

## 2. 檔案結構

```
boards/esp32s3_4827s043c/build_scripts/
├── variants.py      # Variant definitions and CMake flag composition
├── common.py        # Build orchestration, IDF invocation, artifact management
└── build_one.py     # CLI entry point — build or check a single named variant
```

---

## 3. 架構圖

```mermaid
graph TD
    subgraph build_scripts["boards/esp32s3_4827s043c/build_scripts/"]
        V["variants.py\n─────────────\nROOT_CMAKE_OPTIONS\nmake_variant_args()\nVARIANTS{}\nFACTORY_VARIANTS{}"]
        C["common.py\n─────────────\nbuild_variant()\ncheck_variant()\ngenerate_resources()\ncopy_factory_artifacts()\ngenerate_flash_map()\nrun_cmake_build()\nprepare_build_dir()"]
        B["build_one.py\n─────────────\nmain()"]
    end

    B -->|匯入| V
    B -->|匯入| C
    C -->|讀取 cmake 參數來源| V

    C -->|"子程序：idf.py build"| IDF["ESP-IDF 5.x\n(idf.py)"]
    C -->|"子程序：generate_resources.py"| GR["tools/build_scripts/\ngenerate_resources.py"]
    C -->|"子程序：package_user_resources_kit.py"| PK["tools/build_scripts/\npackage_user_resources_kit.py"]
    C -->|"子程序：flash_mgr.py --generate"| FM["tools/flash_scripts/\nflash_mgr.py"]

    IDF -->|產出| BIN["build/variant/\n*.elf, *.bin, *.map"]
    GR -->|產出| UIBIN["build/variant/\nui_resources_*.bin\nui_resources_manifest_*.json"]
    BIN -->|後建置複製| INST["installer/config_name/\n*.bin, *.elf, size_report.txt"]
    UIBIN -->|由 build_variant 暫存| INST
    PK -->|產出| KIT["installer/config_name/\nui_resources_kit/"]
    FM -->|產出| FMAP["installer/config_name/\nconfig_name.json"]

    subgraph factory["Factory（若不存在則自動建置）"]
        FA["boards/esp32s3_4827s043c/Factory/\ninstaller/ESP3D-FACTORY_16MB/\n  bootloader_16MB.bin\n  partitions_16MB.bin\n  ..."]
    end
    C -->|copy_factory_artifacts| FA
    FA -->|合併至| INST

    BMgr["tools/build_scripts/\nbuild_mgr.py\n（多 variant 協調器）"] -->|"python build_one.py name"| B
```

---

## 4. 元件參考

### 4.1 `variants.py`

Defines **what** to build. No build logic lives here — it is pure data.

#### `ROOT_CMAKE_OPTIONS`

A master list of every CMake `OPTION()` that the root `CMakeLists.txt` exposes, covering:

| Category | Options |
|---|---|
| Board selection | `ESP32S3_4827S043C`, `ESP32S3_8048S043C`, `ESP32_PIBOT_CNC_PENDANT_V1`, … (16 boards total) |
| Memory | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Firmware target | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, `TARGET_FW_MARLIN`, … |
| Transports | `SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, `BT_BLE_SERVICE`, `SOCKET_CLIENT_SERVICE`, … |
| Features | `TFT_UI_SERVICE`, `MDNS_SERVICE`, `UPDATE_SERVICE`, `LUA_INTERPRETER_SERVICE`, `SD_CARD_SERVICE`, … |

#### `DEFAULT_OFF_CMAKE_ARGS`

Auto-generated from `ROOT_CMAKE_OPTIONS`: a flat list of `-D OPTION=OFF` pairs covering **every** option. This ensures no stale CMake cache value from a previous build in the same directory can accidentally activate a feature not intended for the current variant.

#### `make_variant_args(*on_flags)`

```python
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()   # all options → OFF
    for flag in on_flags:
        args.extend(["-D", flag])           # selectively enable
    return args
```

傳回單一 variant 完整的 `-D KEY=VALUE` 清單。每個 `on_flag` 都是像 `"ESP32S3_4827S043C=ON"` 的字串，會附加在全部關閉的預設值之後並覆寫它們。CMake 由左至右處理 `-D` 旗標，因此後面的值會生效。

#### `VARIANTS` 字典

| 鍵 | 傳輸方式 | CNC 韌體 | 主要附加功能 |
|---|---|---|---|
| `16mb_wifi_fluidnc` | WiFi + Serial | FluidNC | MDNS、SOCKET_CLIENT、LUA |
| `16mb_serial_fluidnc` | 僅 Serial | FluidNC | UPDATE |
| `16mb_serial_grbl` | 僅 Serial | GRBL | UPDATE |
| `16mb_wifi_grblhal` | WiFi + Serial | grblHAL | MDNS、SOCKET_CLIENT、LUA |

每個項目都是含四個鍵的 dict：

```python
{
    "name":      "16mb_wifi_fluidnc",         # human label and log identifier
    "cmake":     make_variant_args(...),       # full CMake arg list
    "cwd":       REPO_ROOT,                   # idf.py working directory
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_4827s043c_16mb_wifi_fluidnc"),
}
```

#### `FACTORY_VARIANTS` 字典

| 鍵 | 記憶體 | CWD | 用途 |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_4827s043c/Factory/` | Factory 應用程式 — 為所有一般 variant 提供 bootloader 與分割表 |

Factory variant 使用極簡的 CMake 旗標組合（僅記憶體），因為 factory 應用程式有自己的 `CMakeLists.txt`，不共用根目錄的功能旗標系統。

---

### 4.2 `common.py`

實作**如何**建置。所有子程序呼叫與檔案管理都集中在這裡。

#### 路徑常數

| 常數 | 值 |
|---|---|
| `SCRIPT_DIR` | `build_scripts/` 的絕對路徑 |
| `BOARD_ROOT` | `boards/esp32s3_4827s043c/` |
| `REPO_ROOT` | 儲存庫根目錄 |
| `IDF_PATH` | 取自環境變數 `IDF_PATH`，預設為本機 Windows 路徑 |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` |
| `RESOLUTION` | `"res_480_272"` — 必須與 `board_config.cmake` 一致 |
| `EXPECTED_IDF_TARGET` | `"esp32s3"` |

#### 函式總覽

| 函式 | 用途 |
|---|---|
| `ensure_idf_py()` | 驗證 `idf.py` 是否可存取；若不可，則以提示訊息結束 |
| `prepare_build_dir(build_dir)` | 建立目錄；寫入 `.idf_target` 標記；若標記與 `EXPECTED_IDF_TARGET` 不符則清空目錄 |
| `clean_build_dir(build_dir)` | 以 `shutil.rmtree` 清除建置或 installer 目錄 |
| `parse_cmake_flags(cmake_args)` | 將 `-D KEY=VALUE` 清單解析為 `dict` |
| `build_config_name(cmake_args)` | 推導 installer 子目錄名稱，例如 `ESP32S3_4827S043C_16MB_wifi_fluidnc` |
| `resource_variant_string(cmake_args)` | 推導 `generate_resources.py --variant` 字串，例如 `16mb_wifi_fluidnc`；factory 回傳 `None` |
| `generate_resources(cmake_args, build_dir)` | 呼叫 `generate_resources.py` 產出 `ui_resources_*.bin` 與 manifest |
| `run_cmake_build(cmake_args, cwd, build_dir)` | `idf.py -B <build_dir> <cmake_args> build` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | `idf.py -B <build_dir> <cmake_args> reconfigure` |
| `check_variant(config)` | 執行 `run_cmake_check` 並回報通過／失敗 |
| `build_variant(config)` | 完整建置流程（見 §6） |
| `copy_factory_artifacts(cmake_args)` | 將 factory installer 目錄合併進 variant 的 installer 目錄；若不存在則自動建置 factory |
| `installer_dir_for(config)` | 解析指定 variant 組態的輸出 installer 路徑 |
| `generate_flash_map(config)` | 執行 `flash_mgr.py --generate` 產出 `<config>.json` |
| `_get_jobs_env_value()` | 從 `sys.argv` 擷取 `--jobs=N` 作為 `CMAKE_BUILD_PARALLEL_LEVEL` |
| `_show_size_report(build_dir, cwd)` | `idf.py size` — 僅輸出至 stdout，不會阻斷流程 |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | 將 `ui_resources_*.bin` 暫存到 installer 目錄 |
| `_package_user_resources_kit(...)` | 執行 `package_user_resources_kit.py` 建立 `ui_resources_kit/` |
| `_log_firmware_artifacts(...)` | 將建置來源資訊附加至 `installer_history.log` |
| `_factory_artifacts_complete(source_dir)` | 檢查 factory installer 目錄中是否存在 `bootloader_*.bin` |
| `_build_missing_factory(source_dir)` | 以遞迴方式為符合的 factory variant 呼叫 `build_variant` |
| `_ensure_clean_build_dir(build_dir)` | 內部使用：IDF_TARGET 不符時清空建置目錄 |

#### IDF_TARGET 防護

`prepare_build_dir` 會在每個建置目錄中寫入一個 `.idf_target` 標記檔案，內容為字串 `esp32s3`。若標記已存在但內容是不同的 target 字串（例如其他開發板殘留的 `esp32`），則在寫入任何新檔案**之前**就會自動清空該目錄。這可避免建置目錄跨不同開發板重複使用時，發生無聲的跨 target 污染。

#### 正式版與開發版建置

除非 `sys.argv` 中存在 `--dev`，否則每次呼叫 CMake 時都會自動附加 `-D PROD_BUILD=ON` 旗標。如此可讓除錯／記錄符號不出現在正式版映像中，而無須呼叫端記住該旗標。

#### 平行建置支援

`_get_jobs_env_value()` 會掃描 `sys.argv` 中的 `--jobs=N`（由 `build_mgr.py` 注入），並在子程序環境中設定 `CMAKE_BUILD_PARALLEL_LEVEL`。`idf.py` CLI 并不直接接受 `-j`/`--jobs`，因此環境變數才是正確的機制。

---

### 4.3 `build_one.py`

包裹 `common.build_variant` 與 `common.check_variant` 的輕量 CLI wrapper。

```
Usage: python build_one.py <variant_name> [--clean] [--check]

Flags:
  --clean   Wipe build dir + installer dir before building.
  --check   Run cmake reconfigure only (no compilation — fast).
```

`main()` 控制流程：

```mermaid
flowchart TD
    A([開始]) --> B{有位置參數嗎？}
    B -- 否 --> C["印出使用說明 + 可用 variant 名稱\nexit 1"]
    B -- 是 --> D["合併 FACTORY_VARIANTS + VARIANTS\n至 all_variants 字典"]
    D --> E{名稱存在於 all_variants？}
    E -- 否 --> F["印出錯誤 + 可用名稱\nexit 1"]
    E -- 是 --> G{參數中有 --check？}
    G -- 是 --> H["check_variant(all_variants[name])\n以回傳碼結束"]
    G -- 否 --> I["build_variant(all_variants[name])\n以回傳碼結束"]
```

The merged lookup (`{**FACTORY_VARIANTS, **VARIANTS}`) ensures factory and regular variants share the same CLI namespace — `python build_one.py factory_16mb` works the same as `python build_one.py 16mb_wifi_fluidnc`.

---

## 5. 變體目錄

### 一般韌體變體

```mermaid
graph LR
    subgraph ESP32S3_4827S043C["ESP32S3-4827S043C - 16 MB 快閃記憶體"]
        V1["16mb_wifi_fluidnc\nFluidNC · WiFi + 序列埠\nMDNS · SocketClient · Lua"]
        V2["16mb_serial_fluidnc\nFluidNC · 序列埠\n更新"]
        V3["16mb_serial_grbl\nGRBL · 序列埠\n更新"]
        V4["16mb_wifi_grblhal\ngrblHAL · WiFi + 序列埠\nMDNS · SocketClient · Lua"]
    end
```

| 變體鍵值 | 記憶體 | 傳輸方式 | CNC 目標 | 其他顯著功能 |
|---|---|---|---|---|
| `16mb_wifi_fluidnc` | 16 MB | WiFi + Serial | FluidNC | MDNS、SocketClient、Lua |
| `16mb_serial_fluidnc` | 16 MB | Serial | FluidNC | 更新 |
| `16mb_serial_grbl` | 16 MB | Serial | GRBL | 更新 |
| `16mb_wifi_grblhal` | 16 MB | WiFi + Serial | grblHAL | MDNS、SocketClient、Lua |

四種變體皆共用：`ESP32S3_4827S043C=ON`、`MEMORY_16_MB=ON`、`TFT_UI_SERVICE=ON`、`TFT_TOUCH_SERVICE=ON`、`SERIAL_SERVICE=ON`。

### 出廠變體

| 變體鍵值 | 記憶體 | CWD | 產出檔案 |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_4827s043c/Factory/` | `bootloader_16MB.bin`、`partitions_16MB.bin`、出廠應用程式二進位檔 |

一般變體在建置時，若出廠檔案不存在或不完整（缺少 `bootloader_*.bin`），會自動呼叫出廠建置。

---

## 6. 建置流程

`build_variant(config)` 所執行的完整順序：

```mermaid
flowchart TD
    Start([呼叫 build_variant]) --> Clean{有 --clean 旗標？}

    Clean -- 是 --> WipeBuild["clean_build_dir(build_dir)\nclean_build_dir(installer_dir)\n若為出廠 CWD：一併清除上層建置目錄"]
    WipeBuild --> Exit0([return 0])

    Clean -- 否 --> PrepDir["prepare_build_dir(build_dir)\n• 檢查 .idf_target 標記檔\n• 若 IDF_TARGET 不符則清除\n• 建立目錄\n• 寫入標記檔"]
    PrepDir --> GenRes["generate_resources(cmake_args, build_dir)\n• 解析 resource_variant_string()\n• 執行 generate_resources.py\n  --variant --resolution --partition-csv --out\n  [若 boards/.../resources/ 存在則加上 --board-resources]"]
    GenRes --> ResOK{returncode == 0?}
    ResOK -- 否 --> FailRes([失敗：ui_resources 產生\n回傳非零值])
    ResOK -- 是 --> CMake["run_cmake_build(cmake_args, cwd, build_dir)\n• idf.py -B build_dir cmake_args [-D PROD_BUILD=ON] build\n• env IDF_TARGET=esp32s3\n• env CMAKE_BUILD_PARALLEL_LEVEL=N（若有 --jobs=N）"]
    CMake --> CMakeOK{returncode == 0?}
    CMakeOK -- 否 --> FailCMake([失敗：韌體建置\n回傳非零值])
    CMakeOK -- 是 --> Size["_show_size_report()\nidf.py size（僅供參考）"]

    Size --> IsRoot{cwd == REPO_ROOT？\n即非出廠變體}
    IsRoot -- 否 --> PrintOK_Factory([成功：出廠變體完成\nreturn 0])

    IsRoot -- 是 --> CopyFactory["copy_factory_artifacts(cmake_args)\n• 尋找 Factory/installer/ESP3D-FACTORY_16MB/\n• 若缺少或不完整：_build_missing_factory()\n• 將 bootloader、partitions、出廠 bin\n  複製到 installer/config_name/"]
    CopyFactory --> FactoryOK{returncode == 0?}
    FactoryOK -- 否 --> FailFactory([失敗：無法取得出廠檔案\nreturn 1])
    FactoryOK -- 是 --> VerifyBL["驗證 installer 目錄中的 bootloader_16MB.bin\n（印出檔案大小以供確認）"]

    VerifyBL --> CopyUI["_copy_ui_resources_bin(build_dir, installer_dir)\n將 ui_resources_*.bin 複製到 installer/config_name/"]
    CopyUI --> PkgKit["_package_user_resources_kit()\n• 在 build_dir 中尋找 ui_resources_manifest_*.json\n• 執行 package_user_resources_kit.py\n  輸出到 installer/config_name/ui_resources_kit/\n失敗時不中止"]
    PkgKit --> Log["_log_firmware_artifacts()\n將 FIRMWARE 與 FACTORY 條目\n附加到 installer_history.log"]
    Log --> FlashMap["generate_flash_map(config)\nflash_mgr.py --variant-dir ... --generate\n輸出到 installer/config_name/config_name.json"]
    FlashMap --> PrintOK([成功：return 0])
```

### 步驟摘要

| Step | Tool invoked | Primary output |
|---|---|---|
| UI resource generation | `tools/build_scripts/generate_resources.py` | `ui_resources_<variant>.bin`, `ui_resources_manifest_<variant>.json`, `esp3d_ui_offsets.h` |
| Firmware compilation | `idf.py build` | `<variant>.elf`, `<variant>.bin`, `bootloader.bin`, `partitions.bin` |
| Size report | `idf.py size` | Stdout only |
| Factory staging | internal `shutil.copy2` | `bootloader_16MB.bin`, `partitions_16MB.bin`, factory bin → `installer/<config>/` |
| UI resource staging | internal `shutil.copy2` | `ui_resources_<variant>.bin` → `installer/<config>/` |
| User kit packaging | `tools/build_scripts/package_user_resources_kit.py` | `installer/<config>/ui_resources_kit/` |
| Provenance logging | internal | `installer/<config>/installer_history.log` (append) |
| Flash map generation | `tools/flash_scripts/flash_mgr.py --generate` | `installer/<config>/<config>.json` |

---

## a14 組建變更

- The installer directory name comes from CMake (`cmake/build_config_name.cmake`, which appends the log level `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` reads `<build_dir>/build_config_name.txt` and falls back to `build_config_name()` before any configure; `copy_factory_artifacts(cmake_args, build_dir)` uses it too.
- `build_config_name()` (no log suffix) is passed to `generate_resources.py` as `--build-name`, so a resources binary fits the variant with or without logs (build trailer, see [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- New `16mb_serial_marlin` variant (Marlin groundwork, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` is regenerated for LVGL 9.6 (see [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## 7. CMake 旗標系統

### 旗標的組合方式

```mermaid
flowchart LR
    A["ROOT_CMAKE_OPTIONS\n40+ 個選項名稱"] --> B["DEFAULT_OFF_CMAKE_ARGS\n-D BOARD_A=OFF\n-D BOARD_B=OFF\n-D MEMORY_4_MB=OFF\n... 所有選項皆為 OFF"]
    B --> C["make_variant_args\n'ESP32S3_4827S043C=ON'\n'MEMORY_16_MB=ON'\n'TARGET_FW_FLUIDNC=ON'\n..."]
    C --> D["最終傳遞給 idf.py 的 cmake 引數清單\n...-D ESP32S3_4827S043C=ON\n...-D MEMORY_16_MB=ON\n...-D TARGET_FW_FLUIDNC=ON\n + -D PROD_BUILD=ON（由 common.py 加入）"]
```

「全部關閉，再依需求啟用」的策略，可確保無論建置目錄中快取了什麼內容，都能產生可重現的組態。

### 組態名稱的推導

`build_config_name()` 將 CMake 旗標對應到標準化的 installer 目錄名稱：

```
Pattern:  ESP32S3_4827S043C_{MEMORY}{_radio}_{firmware}

Examples:
  ESP32S3_4827S043C_16MB_wifi_fluidnc
  ESP32S3_4827S043C_16MB_serial_grbl
  ESP32S3_4827S043C_16MB_wifi_grblhal
```

`resource_variant_string()` 將相同的旗標對應到 `generate_resources.py` 所使用的較短資源變體識別碼：

```
Pattern:  {mem}mb_{transport}_{firmware}

Examples:
  16mb_wifi_fluidnc
  16mb_serial_grbl
  16mb_wifi_grblhal
```

對出廠變體則回傳 `None`——它們沒有 UI 資源分割區。

### 旗標類別與互斥規則

| 類別 | 規則 |
|---|---|
| 開發板選擇 | 只能有一個開發板旗標 `=ON` |
| 記憶體 | 只能有一個記憶體旗標 `=ON` |
| 韌體目標 | 只能有一個 `TARGET_FW_*=ON` |
| WiFi 與 Bluetooth | 互斥——此開發板沒有 PSRAM。`cmake/sanity_check.cmake` 會在設定階段強制執行此規則。 |
| `SOCKET_CLIENT_SERVICE` | 僅在 `WIFI_SERVICE=ON` 時有效。啟用時，禁止使用 `WEBUI_SERVER`、`SSDP_SERVICE` 與 `WS_SERVER_SERVICE`。 |

---

## 8. Installer 輸出結構

一般變體成功執行 `build_variant` 之後：

```
installer/ESP32S3_4827S043C_16MB_wifi_fluidnc/
├── bootloader_16MB.bin                              ← factory artifact
├── partitions_16MB.bin                              ← factory artifact
├── ESP3D-FACTORY_16MB.bin                           ← factory artifact
├── ESP32S3_4827S043C_16MB_wifi_fluidnc.bin          ← main firmware
├── ESP32S3_4827S043C_16MB_wifi_fluidnc.elf          ← debug symbols
├── ui_resources_16mb_wifi_fluidnc.bin               ← UI partition
├── ESP32S3_4827S043C_16MB_wifi_fluidnc.json         ← flash map
├── size_report.txt                                  ← memory usage summary
├── installer_history.log                            ← provenance audit trail
└── ui_resources_kit/                                ← standalone customization kit
    ├── README.md
    ├── ui_resources_manifest_16mb_wifi_fluidnc.json
    ├── build_ui_resources_from_manifest.py
    └── resources/
        └── (default PNG + font sources)
```

出廠變體的輸出：

```
boards/esp32s3_4827s043c/Factory/installer/ESP3D-FACTORY_16MB/
├── bootloader_16MB.bin
├── partitions_16MB.bin
└── ESP3D-FACTORY_16MB.bin
```

`installer_history.log` 依類型區分條目，以追蹤哪些檔案來自出廠建置、哪些來自韌體建置：

```
[2026-08-18 10:30:00] factory artifacts from .../Factory/installer/ESP3D-FACTORY_16MB
  FACTORY  bootloader_16MB.bin
  FACTORY  partitions_16MB.bin
  FACTORY  ESP3D-FACTORY_16MB.bin

[2026-08-18 10:35:42] firmware build: 16mb_wifi_fluidnc
  FIRMWARE ESP32S3_4827S043C_16MB_wifi_fluidnc.bin
  FIRMWARE ESP32S3_4827S043C_16MB_wifi_fluidnc.elf
  FIRMWARE ui_resources_16mb_wifi_fluidnc.bin
```

---

## 9. 相依性地圖

```mermaid
graph TD
    subgraph this_module["esp32s3_4827s043c_build_scripts"]
        BO["build_one.py"]
        CM["common.py"]
        VR["variants.py"]
        BO --> CM
        BO --> VR
        CM --> VR
    end

    subgraph tools_external["tools/（外部指令碼）"]
        GR["build_scripts/generate_resources.py"]
        PK["build_scripts/package_user_resources_kit.py"]
        FM["flash_scripts/flash_mgr.py"]
        BM["build_scripts/build_mgr.py\n針對每個變體呼叫 build_one.py"]
    end

    subgraph firmware_src["韌體原始碼"]
        RL["CMakeLists.txt\ncmake/features.cmake\ncmake/sanity_check.cmake"]
        BSP["boards/esp32s3_4827s043c/\ncomponents/bsp/\nboard_config.cmake"]
    end

    subgraph factory_src["出廠韌體原始碼"]
        FA["boards/esp32s3_4827s043c/Factory/\nCMakeLists.txt 與 main/*.c"]
    end

    subgraph idf["ESP-IDF 5.4.3"]
        IDF["idf.py"]
    end

    CM -->|子程序| GR
    CM -->|子程序| PK
    CM -->|子程序| FM
    CM -->|子程序| IDF
    BM -->|子程序| BO

    IDF -->|讀取| RL
    IDF -->|讀取| BSP
    IDF -->|讀取| FA

    GR -->|從其讀取開發板組態| BSP
    GR -->|使用其 RESOLUTION 常數| CM
```

---

## 10. Usage

### 組建單一變體

```bash
# Navigate to the build scripts directory
cd boards/esp32s3_4827s043c/build_scripts

# Standard firmware build
python build_one.py 16mb_wifi_fluidnc

# Factory application build
python build_one.py factory_16mb

# Clean build — wipes build dir + installer dir first
python build_one.py 16mb_serial_grbl --clean

# CMake reconfigure only — fast config check, no compilation
python build_one.py 16mb_wifi_grblhal --check

# List all available variant names
python build_one.py
```

### 透過 build_mgr 建置所有變體

```bash
# From repository root
python tools/build_scripts/build_mgr.py --board esp32s3_4827s043c

# Parallel build with 8 jobs
python tools/build_scripts/build_mgr.py --board esp32s3_4827s043c --jobs=8
```

### 環境先決條件

| 需求 | 說明 |
|---|---|
| `IDF_PATH` 環境變數 | 必須指向 ESP-IDF 5.4.3 的安裝位置 |
| 已啟動 ESP-IDF 的 Shell | 建置前先執行 `. $IDF_PATH/export.sh`（Linux/Mac）或 `export.bat`（Windows） |
| Python 3.8+ | 所有子程序呼叫都透過 `sys.executable` 使用，確保版本一致 |
| `--dev` 旗標 | 省略 `PROD_BUILD=ON`，以在韌體中保留除錯／詳細記錄的巨集 |

### 新增變體

1. 開啟 `boards/esp32s3_4827s043c/build_scripts/variants.py`。
2. 使用 `make_variant_args()` 在 `VARIANTS` 中新增一筆項目：

```python
"16mb_serial_grblhal": {
    "name": "16mb_serial_grblhal",
    "cmake": make_variant_args(
        "ESP32S3_4827S043C=ON",
        "MEMORY_16_MB=ON",
        "TARGET_FW_GRBLHAL=ON",
        "SERIAL_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_4827s043c_16mb_serial_grblhal"),
},
```

3. 驗證 CMake 組態：`python build_one.py 16mb_serial_grblhal --check`。
4. 執行完整建置：`python build_one.py 16mb_serial_grblhal`。

> **限制提醒：** 在此開發板上，WiFi（`WIFI_SERVICE`）與 Bluetooth（`BT_SERVICE`）互斥（沒有 PSRAM）。`cmake/sanity_check.cmake` 會在設定階段強制執行此規則。新增服務組合前，請先參考 [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)，以及 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) 以瞭解對 RAM 預算的影響。

---

## 11. 相關模組

| 模組 | 關係 |
|---|---|
| [`esp32s3_4827s043c_bsp.md`](esp32s3_4827s043c_bsp.md) | 由這些腳本編譯的 BSP——`board_init`、LVGL 設定、RGB 螢幕驅動程式、GT911 觸控 |
| [`esp32s3_4827s043c_factory.md`](esp32s3_4827s043c_factory.md) | 原廠應用，其安裝器產物會在一般 variant 建置期間被暫存 |
| [`tools_build_scripts.md`](tools_build_scripts.md) | 儲存庫層級的建置工具：`build_mgr.py`、`generate_resources.py`、`package_user_resources_kit.py` |
| [`esp32_3248s035c_build_scripts.md`](esp32_3248s035c_build_scripts.md) | 姊妹板子的建置腳本——相同的三檔案模式，SPI 螢幕 |
| [`esp32_3248s035r_build_scripts.md`](esp32_3248s035r_build_scripts.md) | 姊妹板子的建置腳本——SPI 螢幕、電阻式觸控 |
| [`esp32s3_8048s043c.md`](esp32s3_8048s043c.md) | 姊妹 ESP32-S3 板子——800×480 RGB 螢幕，相同的建置腳本模式 |
| [`esp32s3_8048s070c_build_scripts.md`](esp32s3_8048s070c_build_scripts.md) | 姊妹 ESP32-S3 板子——800×480 7 吋螢幕 |
| [`docs/guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | 跨板子的建置慣例與指引 |
| [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | 功能相容性矩陣——在變更 transport 或 service 旗標前請先查閱 |
| [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | UI 資源分割格式；說明 `generate_resources.py` 的輸入與輸出 |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 與 variant 選擇相關的 ESP32-S3 堆疊記憶體限制 |
