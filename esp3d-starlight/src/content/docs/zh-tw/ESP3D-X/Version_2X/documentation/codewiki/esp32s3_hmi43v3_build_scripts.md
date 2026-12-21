---
title: "ESP32-S3 HMI43V3 建置指令碼"
---

# ESP32-S3 HMI43V3 建置指令碼

`esp32s3_hmi43v3_build_scripts` 模組提供 **ESP32-S3 HMI43V3** 面板專屬的 Python 建置協調流程——這是一塊 4.3 吋、800×480 的顯示器板，採用 RM68120 控制器，並透過 Intel 8080（i80）並列介面連接。這些指令碼定義了所有支援的韌體變體、驅動 ESP-IDF 工具鏈、重新產生 UI 資源分割區、組裝出廠產物，並產生可直接燒錄的安裝程式目錄——全部只需一道指令即可完成。

---

## 模組總覽

此模組位於 `boards/esp32s3_hmi43v3/build_scripts/`，且僅由三個檔案組成。此結構與專案中每個開發板所使用的**模式相同**（請參見 [esp32s3_bzm_tft35_gt911_build_scripts.md](esp32s3_bzm_tft35_gt911_build_scripts.md)、[pibot_pendant_v1_0_build_scripts.md](pibot_pendant_v1_0_build_scripts.md) 等）。

| 檔案 | 角色 |
|---|---|
| `build_one.py` | CLI 進入點——解析引數、解析變體、委派給 `common.py` |
| `common.py` | 建置協調引擎——所有管線邏輯、路徑輔助函式、IDF 呼叫 |
| `variants.py` | 變體登錄表——每種支援韌體組態的 CMake 旗標矩陣 |

### 開發板識別

| 屬性 | 值 |
|---|---|
| MCU | ESP32-S3 |
| Flash | 8 MB |
| 顯示器 | 4.3″ 800×480 RM68120，採用 Intel 8080（i80） |
| 觸控 | 電容式（I²C） |
| `IDF_TARGET` | `esp32s3` |
| 解析度標記 | `res_800_480` |
| 分割區 CSV | `partitions_8mb.csv` |

在執行階段初始化此硬體的 BSP 層，記錄於 [esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md)。出廠救援應用程式則記錄於 [esp32s3_hmi43v3_factory_app.md](esp32s3_hmi43v3_factory_app.md)。

---

## 架構

```mermaid
graph TD
    subgraph Developer["開發者 / CI"]
        A["build_one.py &lt;variant&gt;"]
        B["build_mgr.py"]
    end

    subgraph BuildScripts["boards/esp32s3_hmi43v3/build_scripts/"]
        C["build_one.py\n（CLI 進入點）"]
        D["common.py\n（管線引擎）"]
        E["variants.py\n（變體註冊表）"]
    end

    subgraph ExternalTools["外部工具"]
        F["tools/build_scripts/generate_resources.py"]
        G["tools/build_scripts/package_user_resources_kit.py"]
        H["tools/flash_scripts/flash_mgr.py"]
        I["ESP-IDF idf.py"]
    end

    subgraph Outputs["建置輸出"]
        J["build/esp32s3_hmi43v3_&lt;variant&gt;/\n（CMake / ELF / .bin）"]
        K["installer/ESP32S3_HMI43V3_&lt;variant&gt;/\n（可燒錄產物）"]
        L["Factory/installer/ESP3D-FACTORY_8MB/\n（開機載入程式 + 分割區）"]
    end

    A --> C
    B --> C
    C --> E
    C --> D
    E --> D
    D --> F
    D --> I
    D --> G
    D --> H
    D --> L
    I --> J
    F --> J
    D --> K
    L --> K
    J --> K
```

---

## 檔案說明

### `build_one.py` — CLI 進入點

提供直接的單一變體建置指令。它是供人員直接操作的介面；自動化的多變體建置則使用 `build_mgr.py`（請參閱 [tools_build_scripts.md](tools_build_scripts.md)）。

**函式：`main()`**

```
Usage: python build_one.py <variant_name> [--clean] [--check]
```

| 旗標 | 效果 |
|---|---|
| _（無）_ | 完整建置：資源 + 韌體 + 建置後步驟 |
| `--clean` | 清除建置與安裝程式目錄，然後結束 |
| `--check` | 僅進行 CMake 設定（`idf.py reconfigure`）— 不編譯 |

**解析邏輯：**

```mermaid
flowchart TD
    Start([已叫用 build_one.py]) --> ParseArgs[解析 sys.argv]
    ParseArgs --> MergeVariants["all_variants = FACTORY_VARIANTS ∪ VARIANTS"]
    MergeVariants --> HasName{有提供\n名稱引數嗎？}
    HasName -- 否 --> PrintUsage[列印使用說明＋變體清單\nexit 1]
    HasName -- 是 --> KnownVariant{名稱存在於\nall_variants 中？}
    KnownVariant -- 否 --> PrintError[列印錯誤訊息\nexit 1]
    KnownVariant -- 是 --> CheckFlag{引數中有\n--check 嗎？}
    CheckFlag -- 是 --> CheckVariant["check_variant(config)"]
    CheckFlag -- 否 --> BuildVariant["build_variant(config)"]
    CheckVariant --> Exit([以返回碼結束])
    BuildVariant --> Exit
```

---

### `variants.py` — 變體註冊庫

以 Python 字典的形式定義所有支援的韌體設定。每個項目都是一個供 `build_variant()` 使用的**變體設定**。

#### `make_variant_args(*on_flags)`

這是建構乾淨且可重現的 CMake 引數串列的核心輔助函式。其運作方式為**先全部設為 OFF、再開啟所需項目**的原則:

1. `ROOT_CMAKE_OPTIONS` 列出了整個專案中所有已知的 CMake 選項(開發板、記憶體大小、傳輸方式、韌體目標、服務)。
2. `DEFAULT_OFF_CMAKE_ARGS` 將每個選項展開為 `-D <OPTION>=OFF`,把所有選項重設為已知的基準狀態。
3. `make_variant_args(*on_flags)` 會複製 `DEFAULT_OFF_CMAKE_ARGS`,並將每個要求的旗標以 `-D <FLAG>` 的形式附加上去(該旗標必須自帶 `=ON` 後綴)。

```python
# Example internal expansion for 8mb_wifi_fluidnc:
make_variant_args(
    "ESP32S3_HMI43V3=ON",
    "MEMORY_8_MB=ON",
    "TARGET_FW_FLUIDNC=ON",
    "SERIAL_SERVICE=ON",
    "WIFI_SERVICE=ON",
    "TFT_UI_SERVICE=ON",
    "TFT_TOUCH_SERVICE=ON",
    "MDNS_SERVICE=ON",
    "SOCKET_CLIENT_SERVICE=ON",
    "UPDATE_SERVICE=ON",
    "LUA_INTERPRETER_SERVICE=ON",
)
# Result: [..., -D ESP32S3_HMI43V3=OFF, ..., -D ESP32S3_HMI43V3=ON, ...]
#   All 60+ options forced OFF first, then only the 11 above set ON.
```

這可確保先前建置殘留的 CMakeCache 值不會滲入新的設定。

#### 變體設定綱要

`VARIANTS` 與 `FACTORY_VARIANTS` 中的每個項目都是含有四個鍵的 dict：

| 鍵 | 類型 | 說明 |
|---|---|---|
| `name` | `str` | 供人閱讀的識別名稱，同時用作建置目錄的後綴 |
| `cmake` | `list[str]` | 由 `make_variant_args()` 產生的完整 cmake 參數清單 |
| `cwd` | `str` | `idf.py` 的工作目錄——一般變體為 `REPO_ROOT`，factory 為 `FACTORY_DIR` |
| `build_dir` | `str` | 專用 CMake 建置目錄的絕對路徑 |

#### 已定義的變體

##### 韌體變體（`VARIANTS`）

| 變體名稱 | 記憶體 | 傳輸方式 | CNC 韌體 | 附加服務 |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | 序列埠 + WiFi | FluidNC | mDNS、Socket Client、Lua |
| `8mb_serial_fluidnc` | 8 MB | 序列埠 | FluidNC | — |
| `8mb_serial_grbl` | 8 MB | 序列埠 | GRBL | — |
| `8mb_wifi_grblhal` | 8 MB | 序列埠 + WiFi | grblHAL | mDNS、Socket Client |

所有韌體變體皆共用：`ESP32S3_HMI43V3=ON`、`TFT_UI_SERVICE=ON`、`TFT_TOUCH_SERVICE=ON`、`UPDATE_SERVICE=ON`。

##### Factory 變體（`FACTORY_VARIANTS`）

| 變體名稱 | 用途 | `cwd` |
|---|---|---|
| `factory_8mb` | 燒錄至 factory 分割區的復原／測試程式 | `boards/esp32s3_hmi43v3/Factory/` |

factory 建置會產出 `bootloader_8MB.bin` 與分割區表二進位檔，這些是所有一般韌體變體的**必要前置條件**（請參閱 [esp32s3_hmi43v3_factory_app.md](esp32s3_hmi43v3_factory_app.md)）。

#### 變體命名慣例

```
{memory_mb}mb_{transport}_{firmware}

Examples:
  8mb_wifi_fluidnc
  8mb_serial_grbl
  8mb_wifi_grblhal
```

相同的慣例也驅動 `common.py` 中的 `build_config_name()` 來推導安裝程式輸出目錄名稱（`ESP32S3_HMI43V3_8MB_wifi_fluidnc` 等），以及 `resource_variant_string()` 來選取正確的 UI 分割區設定。

---

### `common.py` — 建置協調引擎

包含所有流程邏輯。`build_one.py` 與全專案共用的 `build_mgr.py` 都會匯入它。

#### 路徑常數

| 常數 | 值 | 用途 |
|---|---|---|
| `SCRIPT_DIR` | `boards/esp32s3_hmi43v3/build_scripts/` | 這些腳本的位置 |
| `BOARD_ROOT` | `boards/esp32s3_hmi43v3/` | 此開發板目錄樹的根目錄 |
| `REPO_ROOT` | 儲存庫根目錄 | 一般韌體變體所用的 `cwd` |
| `IDF_PATH` | `$IDF_PATH` 環境變數或 Windows 預設值 | ESP-IDF 安裝位置 |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` | ESP-IDF 建置進入點 |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` | UI 分割區產生器 |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` | 資源包封裝程式 |
| `RESOLUTION` | `"res_800_480"` | 開發板螢幕解析度代符 |
| `EXPECTED_IDF_TARGET` | `"esp32s3"` | 此開發板強制指定的 IDF target |

#### `build_variant(config)` — 完整建置流程

主要的公開函式。執行完整的序列，產出可燒錄的安裝程式目錄：

```mermaid
flowchart TD
    Start([已呼叫 build_variant]) --> CleanCheck{argv 中有\n--clean？}
    CleanCheck -- 是 --> CleanBuildDir[clean_build_dir\nbuild_dir]
    CleanBuildDir --> CleanFactory{cwd !=\nREPO_ROOT？}
    CleanFactory -- 是 --> CleanParent[若存在 CMakeCache 則一併清理\n上層建置目錄]
    CleanFactory -- 否 --> CleanInstaller[清理 installer_dir]
    CleanParent --> CleanInstaller
    CleanInstaller --> ReturnZero([return 0])

    CleanCheck -- 否 --> PrepareDir["prepare_build_dir(build_dir)\n→ 建立目錄 + 寫入 .idf_target 標記"]
    PrepareDir --> GenResources["generate_resources(cmake_args, build_dir)\n→ ui_resources_*.bin + esp3d_ui_offsets.h"]
    GenResources --> ResourceOK{result == 0?}
    ResourceOK -- 否 --> FailResources([失敗：resources\nreturn rc])
    ResourceOK -- 是 --> CMakeBuild["run_cmake_build(cmake_args, cwd, build_dir)\n→ idf.py -B build_dir &lt;cmake_args&gt; build"]
    CMakeBuild --> BuildOK{result == 0?}
    BuildOK -- 否 --> FailBuild([失敗：cmake\nreturn rc])
    BuildOK -- 是 --> SizeReport["_show_size_report()\n→ idf.py size"]
    SizeReport --> IsRegular{cwd ==\nREPO_ROOT?}
    IsRegular -- 否 --> SuccessFactory([OK：出廠變體])
    IsRegular -- 是 --> CopyFactory["copy_factory_artifacts(cmake_args)\n→ bootloader + 分割區"]
    CopyFactory --> FactoryOK{result == 0?}
    FactoryOK -- 否 --> FailFactory([失敗：出廠產物\nreturn 1])
    FactoryOK -- 是 --> CopyUI["_copy_ui_resources_bin()\n→ ui_resources_*.bin → installer_dir"]
    CopyUI --> PackageKit["_package_user_resources_kit()\n→ installer_dir/ui_resources_kit/"]
    PackageKit --> LogArtifacts["_log_firmware_artifacts()\n→ installer_history.log"]
    LogArtifacts --> FlashMap["generate_flash_map()\n→ flash_map.json"]
    FlashMap --> SuccessRegular([OK：一般變體])
```

#### `check_variant(config)` — 設定驗證

執行 `idf.py reconfigure`（僅進行 CMake 設定步驟，不做編譯）。用於快速驗證 CMake 旗標，無須完整編譯。

```mermaid
sequenceDiagram
    participant CLI as build_one.py --check
    participant CV as check_variant()
    participant IDF as idf.py reconfigure

    CLI->>CV: 設定字典
    CV->>CV: prepare_build_dir()
    CV->>IDF: subprocess(idf.py -B build_dir cmake_args reconfigure)
    IDF-->>CV: 結束代碼
    CV-->>CLI: 結束代碼（0 = OK）
```

#### 輔助函式參考

| 函式 | 傳回值 | 用途 |
|---|---|---|
| `parse_cmake_flags(cmake_args)` | `dict` | 從 cmake 參數清單中取出 `-D KEY=VALUE` 配對 |
| `build_config_name(cmake_args)` | `str` | 推導出 `ESP32S3_HMI43V3_8MB_wifi_fluidnc` 風格的安裝程式目錄名稱 |
| `resource_variant_string(cmake_args)` | `str or None` | 推導出 `8mb_wifi_fluidnc` 風格的字串，供 `generate_resources.py --variant` 使用 |
| `installer_dir_for(config)` | `str or None` | 傳回某個 config 對應的安裝程式輸出目錄絕對路徑 |
| `prepare_build_dir(build_dir)` | — | 建立建置目錄並寫入 `.idf_target`；若 target 已變更則先清空 |
| `_ensure_clean_build_dir(build_dir)` | — | 若 `.idf_target` 與 `EXPECTED_IDF_TARGET` 不符，則清空 build_dir |
| `clean_build_dir(build_dir)` | — | 附有日誌記錄的 `shutil.rmtree` 包裝函式 |
| `ensure_idf_py()` | — | 驗證 `IDF_PY` 是否存在；若不存在則以操作說明退出，結束碼為 1 |
| `run_cmake_build(cmake_args, cwd, build_dir)` | `int` | 以正確的環境變數呼叫 `idf.py -B build_dir … build` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | `int` | 呼叫 `idf.py -B build_dir … reconfigure` |
| `generate_resources(cmake_args, build_dir)` | `int` | 呼叫 `generate_resources.py` 產出 UI 分割區二進位檔 |
| `copy_factory_artifacts(cmake_args)` | `int` | 從出廠安裝程式目錄複製 bootloader／partition 二進位檔；若不存在則自動建置出廠版本 |
| `_factory_artifacts_complete(source_dir)` | `bool` | 僅當出廠安裝程式目錄中存在 `bootloader_*.bin` 時才傳回 True |
| `_build_missing_factory(source_dir)` | `int` | 尋找並重新建置與指定安裝程式目錄相符的出廠版本 |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | — | 將 `ui_resources_*.bin` 從 build_dir 複製到 installer_dir |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | `int` | 執行 `package_user_resources_kit.py`，組裝獨立客製化套件 |
| `_log_firmware_artifacts(variant_name, build_dir, installer_dir, cmake_args)` | — | 將含時間戳記的 FIRMWARE 區段附加至 `installer_history.log` |
| `_show_size_report(build_dir, cwd)` | — | 在建置成功後執行 `idf.py size` |
| `generate_flash_map(config)` | — | 呼叫 `flash_mgr.py --generate` 產出 `flash_map.json` |
| `_get_jobs_env_value()` | `str or None` | 從 argv 讀取 `--jobs=N`，作為 `CMAKE_BUILD_PARALLEL_LEVEL` 使用 |

---

## 資料流程

```mermaid
flowchart LR
    subgraph Inputs
        V["variants.py\n（cmake 旗標）"]
        ENV["環境\nIDF_PATH、--jobs=N"]
        CSV["partitions_8mb.csv"]
        BR["boards/esp32s3_hmi43v3/\nresources/（選填）"]
    end

    subgraph Pipeline["common.py 管線"]
        GR["generate_resources.py\n--variant --resolution\n--partition-csv"]
        IDF["idf.py build\n（CMake + ninja）"]
        FA["copy_factory_artifacts\nbootloader_8MB.bin\npartitions_8MB.bin"]
        KIT["package_user_resources_kit.py"]
        FM["flash_mgr.py --generate"]
    end

    subgraph BuildDir["build/esp32s3_hmi43v3_&lt;variant&gt;/"]
        UB["ui_resources_8mb_*.bin"]
        OH["esp3d_ui_offsets.h"]
        ELF[".elf"]
        BIN["firmware.bin"]
        UM["ui_resources_manifest_*.json"]
    end

    subgraph InstallerDir["installer/ESP32S3_HMI43V3_8MB_&lt;transport&gt;_&lt;fw&gt;/"]
        BL["bootloader_8MB.bin"]
        PT["partitions_8MB.bin"]
        FW["firmware_8MB.bin"]
        UIB["ui_resources_8mb_*.bin"]
        KD["ui_resources_kit/"]
        FM2["flash_map.json"]
        LOG["installer_history.log"]
    end

    V --> GR
    CSV --> GR
    BR --> GR
    GR --> UB
    GR --> OH
    GR --> UM
    V --> IDF
    OH --> IDF
    ENV --> IDF
    IDF --> ELF
    IDF --> BIN
    FA --> BL
    FA --> PT
    UB --> UIB
    UM --> KIT
    KIT --> KD
    BIN --> FW
    FM --> FM2
```

---

## a14 建置變更

- 安裝程式目錄名稱來自 CMake（`cmake/build_config_name.cmake`，其會附加日誌層級 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 會讀取 `<build_dir>/build_config_name.txt`，並在進行任何 configure 之前回退至 `build_config_name()`；`copy_factory_artifacts(cmake_args, build_dir)` 也使用它。
- `build_config_name()`（不含日誌後綴）會以 `--build-name` 傳遞給 `generate_resources.py`，因此資源二進位檔可符合有日誌或無日誌的變體（建置尾端資訊，請參見 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）。
- 新增 `8mb_serial_marlin` 變體（Marlin 前置作業，`TARGET_FW_MARLIN=ON`）。
- `components/bsp/lv_conf.h` 已針對 LVGL 9.6 重新產生（請參見 [Board_Support_Packages.md](Board_Support_Packages.md)）。

---

## 元件互動

```mermaid
graph TD
    subgraph build_one["build_one.py"]
        BO_main["main()"]
    end

    subgraph variants["variants.py"]
        MV["make_variant_args()"]
        VDICT["VARIANTS 字典"]
        FDICT["FACTORY_VARIANTS 字典"]
        MV --> VDICT
        MV --> FDICT
    end

    subgraph common["common.py"]
        BV["build_variant()"]
        CV["check_variant()"]
        GR["generate_resources()"]
        RCB["run_cmake_build()"]
        RCC["run_cmake_check()"]
        PBD["prepare_build_dir()"]
        CFA["copy_factory_artifacts()"]
        BMF["_build_missing_factory()"]
        FAC["_factory_artifacts_complete()"]
        CUB["_copy_ui_resources_bin()"]
        PUK["_package_user_resources_kit()"]
        GFM["generate_flash_map()"]
        LFA["_log_firmware_artifacts()"]
        BCN["build_config_name()"]
        RVS["resource_variant_string()"]
        PCF["parse_cmake_flags()"]

        BV --> PBD
        BV --> GR
        BV --> RCB
        BV --> CFA
        BV --> CUB
        BV --> PUK
        BV --> LFA
        BV --> GFM
        CV --> PBD
        CV --> RCC
        CFA --> FAC
        CFA --> BMF
        BMF --> BV
        GR --> RVS
        RVS --> PCF
        BCN --> PCF
    end

    BO_main --> VDICT
    BO_main --> FDICT
    BO_main --> BV
    BO_main --> CV
```

---

## 出廠版本構件相依性

一般韌體版本需要由出廠版本所產生的 bootloader 與分割區二進位檔。`common.py` 會自動強制執行此相依性：

```mermaid
sequenceDiagram
    participant BV as build_variant(regular)
    participant CFA as copy_factory_artifacts()
    participant FAC as _factory_artifacts_complete()
    participant BMF as _build_missing_factory()
    participant BVF as build_variant(factory_8mb)
    participant FS as Factory/installer/ESP3D-FACTORY_8MB/

    BV->>CFA: cmake_args（MEMORY_8_MB=ON）
    CFA->>FAC: 檢查 source_dir
    FAC-->>CFA: False（缺少或為空）
    CFA->>BMF: source_dir
    BMF->>BVF: 編譯 factory 版本
    BVF->>FS: 寫入 bootloader_8MB.bin + partitions_8MB.bin
    BMF-->>CFA: 0（成功）
    CFA->>FAC: 再次檢查 source_dir
    FAC-->>CFA: True
    CFA->>CFA: 複製檔案到 installer_dir
    CFA-->>BV: 0（成功）
```

`_factory_artifacts_complete()` 會驗證 `bootloader_*.bin` 檔案是否存在（而不僅是檢查目錄是否存在），這是因為 CMake 在 configure 階段就會建立目標目錄，但只有在 factory 建置成功後才會填入內容。

---

## IDF Target 防護機制

為避免在切換不同的 `IDF_TARGET` 值時產生損壞的建置結果，`prepare_build_dir()` 會寫入一個 `.idf_target` 標記檔案，並在每次呼叫時進行驗證：

```mermaid
flowchart TD
    A["prepare_build_dir(build_dir)"] --> B{build_dir\n存在？}
    B -- 否 --> Create[mkdir + 寫入 .idf_target = 'esp32s3']
    B -- 是 --> C{.idf_target\n檔案存在？}
    C -- 否 --> D[cached = None]
    C -- 是 --> E[讀取快取的目標字串]
    D --> F{cached ==\n'esp32s3'？}
    E --> F
    F -- 否 --> G["shutil.rmtree(build_dir)\n然後 mkdir + 寫入標記"]
    F -- 是 --> H[build_dir 保持原樣即可]
```

---

## 建置輸出結構

完成一般變體（regular variant）的完整建置後，會產生以下目錄結構：

```
build/
└── esp32s3_hmi43v3_8mb_wifi_fluidnc/        # CMake build artifacts
    ├── .idf_target                            # Target marker ('esp32s3')
    ├── esp3d_ui_offsets.h                     # Generated UI offset header
    ├── ui_resources_8mb_wifi_fluidnc.bin      # UI resources partition binary
    ├── ui_resources_manifest_8mb_wifi_fluidnc.json
    ├── firmware.elf
    └── ...

installer/
└── ESP32S3_HMI43V3_8MB_wifi_fluidnc/         # Flashable artifacts
    ├── bootloader_8MB.bin                     # From factory build
    ├── partitions_8MB.bin                     # From factory build
    ├── firmware_8MB.bin                       # Main application binary
    ├── ui_resources_8mb_wifi_fluidnc.bin      # UI partition binary
    ├── flash_map.json                         # Flash addresses + offsets
    ├── installer_history.log                  # Timestamped build provenance
    └── ui_resources_kit/                      # Standalone customization kit
        ├── build_ui_resources_from_manifest.py
        ├── ui_resources_manifest_*.json
        └── ...

boards/esp32s3_hmi43v3/Factory/installer/
└── ESP3D-FACTORY_8MB/                         # Factory variant outputs
    ├── bootloader_8MB.bin
    └── partitions_8MB.bin
```

---

## CMake 旗標類別

`variants.py` 中的 `ROOT_CMAKE_OPTIONS` 列出了所有專案層級的選項。與此開發板相關的類別如下：

| 類別 | 此開發板使用的選項 |
|---|---|
| **開發板選擇** | `ESP32S3_HMI43V3` |
| **Flash 記憶體** | `MEMORY_8_MB` |
| **PSRAM** | _（目前的 variant 未使用）_ |
| **CNC 韌體目標** | `TARGET_FW_FLUIDNC`、`TARGET_FW_GRBLHAL`、`TARGET_FW_GRBL` |
| **通訊** | `SERIAL_SERVICE`、`WIFI_SERVICE`、`SOCKET_CLIENT_SERVICE` |
| **顯示／觸控** | `TFT_UI_SERVICE`、`TFT_TOUCH_SERVICE` |
| **探索服務** | `MDNS_SERVICE` |
| **指令碼** | `LUA_INTERPRETER_SERVICE` |
| **OTA** | `UPDATE_SERVICE` |

`ROOT_CMAKE_OPTIONS` 中所有其他選項都會由 `make_variant_args()` 強制設為 `OFF`，以避免任何殘留的 CMakeCache 狀態影響輸出結果。

關於完整的選項清單及其相互關係（合理性檢查、互斥設定），請參閱 [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)。

---

## 平行建置支援

`idf.py` 沒有原生的 `-j` / `--jobs` 選項。平行處理是透過 `CMAKE_BUILD_PARALLEL_LEVEL` 環境變數來傳遞，底層的 `cmake --build` 步驟無論使用哪種產生器（Ninja 或 Make）都會遵守此變數：

```python
# _get_jobs_env_value() reads --jobs=N injected by build_mgr.py,
# then sets env["CMAKE_BUILD_PARALLEL_LEVEL"] = N before subprocess.run().
```

`build_mgr.py`（請參閱 [tools_build_scripts.md](tools_build_scripts.md)）在平行呼叫各開發板的建置指令碼時會注入 `--jobs=N`。

---

## UI 資源整合

在進行任何韌體編譯之前，`generate_resources()` 會以完全相符的 variant 旗標呼叫 `generate_resources.py`，以確保：

1. `ui_resources` 分割區的二進位檔符合 `partitions_8mb.csv` 所定義的快閃記憶體佈局。
2. 產生的 `esp3d_ui_offsets.h` 標頭檔會在 C++ 編譯器讀取它之前，就已存在於建置目錄中。
3. 當 `boards/esp32s3_hmi43v3/resources/` 目錄存在時，會套用該開發板專用的 UI 覆寫設定（圖示、字型、主題色彩）。

`resource_variant_string()` 函式負責將 CMake 旗標的領域對應到 `generate_resources.py` 所採用的命名慣例：

```
cmake flags                    →    resource variant string
MEMORY_8_MB=ON                 →    "8"  → "8mb"
WIFI_SERVICE=ON                →    "wifi"
TARGET_FW_FLUIDNC=ON           →    "fluidnc"
──────────────────────────────      ──────────────────────────
combined                       →    "8mb_wifi_fluidnc"
```

如需 UI 資源系統、分割區二進位格式以及 `ui_resources_kit/` 的完整細節，請參閱 [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

---

## 完整 Regular 變體建置：時序圖

```mermaid
sequenceDiagram
    participant User
    participant BO as build_one.py
    participant VR as variants.py
    participant CM as common.py
    participant GR as generate_resources.py
    participant IDF as idf.py (ESP-IDF)
    participant FK as factory 建置（如有需要）
    participant KT as package_user_resources_kit.py
    participant FM as flash_mgr.py

    User->>BO: python build_one.py 8mb_wifi_fluidnc
    BO->>VR: 查詢變體設定
    VR-->>BO: 設定字典（cmake 參數、build_dir、cwd=REPO_ROOT）
    BO->>CM: build_variant(config)

    CM->>CM: prepare_build_dir() - mkdir + 寫入 .idf_target
    CM->>GR: generate_resources --variant 8mb_wifi_fluidnc --resolution res_800_480
    GR-->>CM: ui_resources_8mb_wifi_fluidnc.bin + esp3d_ui_offsets.h

    CM->>IDF: idf.py -B build_dir -D ESP32S3_HMI43V3=ON ... build
    IDF-->>CM: 韌體 ELF + BIN

    CM->>CM: _show_size_report() - idf.py size

    CM->>CM: copy_factory_artifacts()
    Note over CM,FK: 檢查 Factory/installer/ESP3D-FACTORY_8MB/bootloader_8MB.bin
    alt 產物缺失或不完整
        CM->>FK: build_variant(factory_8mb)
        FK-->>CM: bootloader_8MB.bin + partitions_8MB.bin
    end
    CM->>CM: 複製 bootloader + partitions → installer_dir

    CM->>CM: _copy_ui_resources_bin() - 將 .bin 複製到 installer_dir
    CM->>KT: package_user_resources_kit --variant 8mb_wifi_fluidnc
    KT-->>CM: installer_dir/ui_resources_kit/
    CM->>CM: _log_firmware_artifacts() - 附加至 installer_history.log
    CM->>FM: flash_mgr.py --generate --variant-dir installer_dir
    FM-->>CM: flash_map.json

    CM-->>BO: return 0
    BO-->>User: exit 0（OK）
```

---

## 快速使用參考

```bash
# Activate ESP-IDF environment first
. $IDF_PATH/export.sh          # Linux / macOS
# or: %IDF_PATH%\export.bat   (Windows)

cd boards/esp32s3_hmi43v3/build_scripts/

# List all available variants
python build_one.py

# Build specific firmware variants
python build_one.py 8mb_wifi_fluidnc
python build_one.py 8mb_serial_fluidnc
python build_one.py 8mb_serial_grbl
python build_one.py 8mb_wifi_grblhal

# Build the factory recovery app
python build_one.py factory_8mb

# Validate CMake configuration without compiling
python build_one.py 8mb_wifi_fluidnc --check

# Full clean then rebuild
python build_one.py 8mb_wifi_fluidnc --clean
python build_one.py 8mb_wifi_fluidnc

# Development build (skips -DPROD_BUILD=ON)
python build_one.py 8mb_wifi_fluidnc --dev

# Build all variants via build manager (parallel)
python tools/build_scripts/build_mgr.py --board esp32s3_hmi43v3 --jobs=4
```

---

## 相關模組

| 模組 | 關係 |
|---|---|
| [esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md) | 執行期 BSP：`board_init()`、LVGL 設定、i80 flush 回呼——由本頁定義的韌體變體所建置 |
| [esp32s3_hmi43v3_factory_app.md](esp32s3_hmi43v3_factory_app.md) | 由 `factory_8mb` 建置的工廠還原應用程式；提供所有正式變體所需的 bootloader 與分割區二進位檔 |
| [tools_build_scripts.md](tools_build_scripts.md) | 共用建置工具：`build_mgr.py`（多板子協調器）、`generate_resources.py`（UI 分割區產生器）、`package_user_resources_kit.py`（套組組裝器）、`flash_mgr.py`（flash map 產生器） |
| [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | UI 資源分割區：二進位格式、`esp3d_ui_offsets.h` API、資源變體命名、板子專屬覆寫 |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | 板子層級的建置慣例、CMake 選項互動，以及所有 BSP 共用的健全性檢查 |
| [esp32s3_bzm_tft35_gt911_build_scripts.md](esp32s3_bzm_tft35_gt911_build_scripts.md) | 姊妹板子的建置腳本——相同的三檔案模式，不同的顯示器（SPI ST7796 + GT911 觸控） |
| [pibot_pendant_v1_0_build_scripts.md](pibot_pendant_v1_0_build_scripts.md) | 姊妹板子的建置腳本——相同的三檔案模式，採用 ILI9341 的吊掛式硬體 |
| [esp32s3_8048s070c_build_scripts.md](esp32s3_8048s070c_build_scripts.md) | 姊妹板子的建置腳本——RGB 面板（ST7262），較大的 7″ 顯示器 |
