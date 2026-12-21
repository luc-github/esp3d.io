---
title: "建置管理 — 建置腳本"
---

# 建置管理 — 建置腳本

## 簡介

`tools_build_scripts_build_management` 模組是 Pibot CNC Pendant 專案中，用於建置、清理、驗證及回報所有開發板專屬韌體變體的核心協調層。它同時提供命令列與互動式終端機介面，可管理多開發板、多變體的 ESP-IDF 韌體建置，強制維持所有開發板建置腳本之間的 CMake 選項一致性，並收集建置後的記憶體與燒錄大小報告。

本模組屬於更大範圍的 [`tools_build_scripts`](tools_build_scripts.md) 工具組。關於 UI 資源產生請參見 [`tools_build_scripts_ui_resources`](tools_build_scripts_ui_resources.md)。關於其他建置工具請參見 [`tools_build_scripts_utilities`](tools_build_scripts_utilities.md)。

---

## 架構

本模組由四個 Python 腳本組成，它們協同運作形成一條管線：

```mermaid
graph TD
    A["build_mgr.py\n協調器"] -->|"在任何建置之前先行驗證"| B["validate_build_scripts.py\nCMake 選項防護"]
    A -->|"依變體分派"| C["boards/&lt;board&gt;/build_scripts/build_one.py\n各開發板建置器"]
    A -->|"建置後分析"| D["size_report.py\n大小指標輔助工具"]
    A -->|"所有建置完成後"| E["aggregate_size_summary.py\n摘要彙整器"]
    D -->|"寫入"| F["installer/&lt;variant&gt;/size_report.txt"]
    E -->|"讀取並合併"| F
    E -->|"寫入"| G["installer/size_summary.txt"]
```

### 元件角色

| 指令碼 | 角色 |
|---|---|
| `build_mgr.py` | 最頂層協調器：CLI 與互動模式、變體探索、建置分派、摘要產生 |
| `validate_build_scripts.py` | 建置前檢查：驗證每個開發板的 `variants.py` 中的 `ROOT_CMAKE_OPTIONS` 與根目錄的 `CMakeLists.txt` 一致 |
| `size_report.py` | 建置後輔助程式：執行 `idf.py size`、解析結果（JSON，無法使用時退回文字），並為每個變體撰寫報告 |
| `aggregate_size_summary.py` | 獨立彙整程式：從磁碟重新讀取所有 `size_report.txt` 檔案，並寫入統一的 `size_summary.txt` |

---

## 變體探索

開發板變體**並非硬式寫死**在 `build_mgr.py` 中。管理程式會掃描 `boards/` 目錄，動態探索各開發板的 `build_scripts/variants.py`。這讓協調器與開發板專屬的細節保持解耦。

```mermaid
flowchart TD
    Start(["collect_variants()"])
    Start --> ListBoards["列出 boards/ 目錄"]
    ListBoards --> ForEachBoard["針對每個開發板目錄"]
    ForEachBoard --> CheckFiles{"variants.py 與\nbuild_one.py 是否存在？"}
    CheckFiles -->|否| Skip["跳過此開發板"]
    Skip --> ForEachBoard
    CheckFiles -->|是| LoadMod["載入 variants.py 模組"]
    LoadMod --> MergeVars["合併 FACTORY_VARIANTS 與 VARIANTS 字典\n（原廠項目優先）"]
    MergeVars --> RegisterTargets["在 targets 字典中\n註冊 'board/variant' 鍵"]
    RegisterTargets --> AliasCheck{"簡短別名是否已存在\n於 aliases 中？"}
    AliasCheck -->|否| AddAlias["新增簡短別名 → 項目"]
    AliasCheck -->|是| MarkAmbiguous["Mark alias → None\n(ambiguous)"]
    AddAlias --> ForEachBoard
    MarkAmbiguous --> ForEachBoard
    ForEachBoard --> Return(["返回 (targets, aliases)"])
```

每個探索到的目標都會以兩個鍵來儲存：

- **完整鍵**：`"board_name/variant_name"` — 永遠不會有歧義，可直接在 CLI 上使用。
- **別名鍵**：`"variant_name"` — 簡短形式的別名。若相同的變體名稱出現在多個開發板上，則設為 `None`（有歧義）；在這種情況下，使用者必須使用完整的 `board/variant` 形式。

開發板的 `variants.py` 檔案定義了兩個在探索期間使用的字典：

| 字典 | 用途 |
|---|---|
| `FACTORY_VARIANTS` | 出廠韌體變體（開機載入程式、分割區、OTA 初始映像檔） |
| `VARIANTS` | 一般應用程式韌體變體 |

關於各開發板的 `variants.py`、`common.py` 與 `build_one.py` 的結構，請參閱[開發板支援套件](Board_Support_Packages.md)文件。

---

## 建置流程

### 完整編排流程

```mermaid
sequenceDiagram
    participant User
    participant build_mgr as build_mgr.py
    participant validate as validate_build_scripts.py
    participant build_one as build_one.py（每塊開發板）
    participant idf as idf.py（ESP-IDF）
    participant size_report as size_report.py
    participant aggregate as aggregate_size_summary.py

    User->>build_mgr: --build_all / --build_board / --build_variant
    build_mgr->>validate: run_validation()
    validate->>validate: 從所有 variants.py 檔案解析 ROOT_CMAKE_OPTIONS
    validate->>validate: 從 CMakeLists.txt 解析 OPTION() 宣告
    validate-->>build_mgr: OK（回傳 0）或在不一致時 exit(1)

    build_mgr->>build_mgr: 先執行 collect_variants()，再解析所選目標
    build_mgr->>build_mgr: 排序：先列 FACTORY_VARIANTS，再依開發板／變體名稱排序

    loop 針對每個所選變體
        build_mgr->>build_one: 以子程序執行 python build_one.py variant [--dev] [--jobs=N]
        build_one->>idf: idf.py build（CMake 設定＋編譯＋連結）
        idf-->>build_one: ELF 與二進位產物
        build_one-->>build_mgr: returncode 0 = 成功

        alt 建置成功
            build_mgr->>size_report: run_idf_size_json(build_dir, cwd)
            size_report->>idf: idf.py -B build_dir size --format json --output-file tmp.json
            idf-->>size_report: JSON 度量資料（或退回文字格式）
            size_report-->>build_mgr: Dict[str, Optional[int]] metrics
            build_mgr->>size_report: write_variant_report(installer_dir, label, metrics)
            size_report-->>size_report: 已寫入 installer/variant/size_report.txt
            Note over build_mgr: 僅限一般變體：再次呼叫 copy_factory_artifacts()<br/>以還原被 idf.py size 的 cmake 重新執行所覆寫的檔案
        else 建置失敗
            build_mgr->>build_mgr: _write_failed_variant_report(installer_dir, label)
            Note over build_mgr: 寫入 FAILED 標記，讓彙整程式能看到失敗
        end
    end

    build_mgr->>aggregate: aggregate_size_summary.main()
    aggregate->>aggregate: 走訪 installer/ 並解析所有 size_report.txt 檔案
    aggregate->>size_report: write_summary(repo_root, reports)
    aggregate-->>build_mgr: installer/size_summary.txt 路徑

    build_mgr-->>User: 建置摘要表格與程式結束代碼
```

### 變體排序順序

`run_all()` 會排序所選目標，使**原廠變體一律先於一般變體建置**。這樣可確保在一般安裝程式嘗試打包這些內容之前，bootloader、分割區表與 OTA 初始映像檔產物都已存在。

```python
# Sort key in run_all(): factory variants → 0, others → 1; then board name, then variant name
selected = sorted(selected, key=lambda e: (0 if "factory" in e[2] else 1, e[1], e[2]))
```

---

## CMake 選項驗證

在任何建置或檢查之前，`build_mgr.py` 都會無條件執行 `validate_build_scripts.py`（僅在 `--list` 時跳過）。這可避免在建置腳本引用了 `CMakeLists.txt` 中不存在的 CMake 選項時浪費編譯時間，因為那種情況會默默產出設定錯誤的韌體。

```mermaid
flowchart TD
    A(["validate_build_scripts.main()"])
    A --> B["collect_root_option_table()\nParse ROOT_CMAKE_OPTIONS = [...]\nfrom every boards/*/build_scripts/variants.py"]
    B --> C["collect_cmake_options()\nParse OPTION(NAME ...) lines\nfrom root CMakeLists.txt"]
    C --> D{"ROOT_CMAKE_OPTIONS\nmatches CMakeLists.txt?"}
    D -->|"Missing options\nin CMake but not in list"| E["報告：ROOT_CMAKE_OPTIONS 中缺少"]
    D -->|"Stale options\nin list but not in CMake"| F["報告：過時的項目"]
    E --> Z["return 1 → build_mgr 在進行任何建置前就結束"]
    F --> Z
    D -->|"集合相符"| G["collect_build_script_paths()\nAll *.py in boards/*/build_scripts/\nexcluding common.py"]
    G --> H["extract_used_options(path)\nRegex: -DOPTION= patterns\nin each build script"]
    H --> I{"ROOT_CMAKE_OPTIONS 中的所有 -D 選項？"}
    I -->|發現無效的選項| J["依指令碼檔案回報不支援的 CMake 選項"]
    J --> Z
    I -->|全部有效| K["列印：OK - 一致"]
    K --> Return(["return 0"])
```

**驗證排除項目**：`PROD_BUILD` 不納入檢查。它由 `build_mgr.py` 本身直接管理（在分派時注入，而非透過開發板的 `ROOT_CMAKE_OPTIONS`）。

### 驗證內容

| 檢查項目 | 來源 A | 來源 B | 錯誤條件 |
|---|---|---|---|
| 選項完整性 | `CMakeLists.txt` 的 `OPTION(...)` 名稱 | 所有 `variants.py` 中的 `ROOT_CMAKE_OPTIONS` 清單 | 選項存在於 CMake，但未出現在任何開發板清單中 |
| 選項過時 | `variants.py` 中的 `ROOT_CMAKE_OPTIONS` | `CMakeLists.txt` 的 `OPTION(...)` 名稱 | 選項存在於開發板清單，但已從 CMake 移除 |
| 腳本正確性 | 任何 `*.py` 建置腳本中使用的 `-D<OPTION>=` | `ROOT_CMAKE_OPTIONS` 聯集 | 腳本使用了 CMake 中未宣告的選項 |

---

## 大小回報

每次建置成功後，`build_mgr.py` 會透過 `size_report.py` 收集記憶體與 Flash 使用量指標，並寫入易於閱讀的報告。

### 指標收集流程

```mermaid
flowchart TD
    A["run_idf_size_json(build_dir, cwd)"]
    A --> B["從 build_dir 的 CMakeCache.txt\n讀取 IDF_TARGET"]
    B --> C["在子行程環境中設定 IDF_TARGET\n覆寫任何過期的 shell 變數"]
    C --> D["執行：idf.py -B build_dir size\n--format json --output-file tmp.json"]
    D --> E{"JSON 輸出\n是否成功寫入？"}
    E -->|是| F["_extract_from_json(data)\n解析扁平的 JSON 字典"]
    E -->|否 / returncode != 0| G["備援：idf.py -B build_dir size\n純文字輸出"]
    G --> H["_parse_text_size_output(stdout)\n以正則比對 ASCII 或 Unicode 表格"]
    F --> I["字典：dram_used、dram_total、dram_free\niram_used、iram_total、iram_free\nflash_code、flash_data"]
    H --> I
    I --> J["write_variant_report(installer_dir, label, metrics)\n寫入 installer/variant/size_report.txt"]
```

### 晶片架構處理

大小回報工具會自動處理兩種 ESP32 RAM 架構：

| 架構 | 代表性晶片 | JSON 鍵 | 對應至 |
|---|---|---|---|
| 獨立的 DRAM + IRAM | ESP32 | `dram_total`、`iram_total` | 分別對應至 `dram_*` 與 `iram_*` |
| 合併的 DIRAM | ESP32-S3、ESP32-C3 | `diram_total` | 對應至 `dram_*`（受限的堆積區預算） |

### IDF_TARGET 隔離

`run_idf_size_json()` 會直接從 `CMakeCache.txt` 讀取目標晶片，並以 `IDF_TARGET` 的形式注入子程式的環境中。這可避免在單一工作階段中建置多個開發板（可能針對不同晶片）時，因未在各開發板之間清除 shell 變數而產生相互污染的問題。

### 各變體報告格式

寫入至 `installer/<variant>/size_report.txt`：

```
Size report for pibot_pendant_v1_0/8mb_wifi_fluidnc
======================================================================
DRAM         used=      80,596  total=     180,736  free=     100,140 (44.59%)
IRAM         used=      65,400  total=     131,072  free=      65,672 (49.90%)
Flash Code         648,880
Flash Data          72,400
======================================================================
```

當建置失敗時，會改為寫入 `FAILED` 標記，讓彙總程式能夠偵測到：

```
Size report for pibot_pendant_v1_0/8mb_wifi_fluidnc
======================================================================
FAILED
======================================================================
```

### 彙總摘要

`aggregate_size_summary.py` 完全依據磁碟上的 `size_report.txt` 檔案運作。在部分完成或中斷的批次建置之後，可單獨執行它以重新產生 `installer/size_summary.txt`，而無需重新建置。

```mermaid
flowchart TD
    A(["aggregate_size_summary.main()"])
    A --> B["Walk installer/ directory\nfor all size_report.txt files"]
    B --> C["parse_size_report(path)\nExtract label + DRAM/IRAM/Flash metrics\nvia regex on report text"]
    C --> D{"Report contains\n'FAILED'?"}
    D -->|是| E["Store (label, None)\nFAILED row in table"]
    D -->|否| F["Store (label, metrics dict)\nData row in table"]
    E --> G["size_report.write_summary(repo_root, all_reports)"]
    F --> G
    G --> H["Sort: successful variants first,\nfailed last; both alphabetical"]
    H --> I["Format padded table:\nVariant | DRAM used | DRAM free | DRAM % | IRAM free | Flash code | Flash data"]
    I --> J["寫入 installer/size_summary.txt"]
    J --> K(["返回摘要路徑"])
```

彙總輸出範例：

```
Firmware size summary
================================================================
              Variant | DRAM used | DRAM free | DRAM % | IRAM free | Flash code | Flash data
----------------------------------------------------------------
pibot_pendant.../8mb_wifi_fluidnc |    80,596 |   100,140 |  44.6% |    65,672 |    648,880 |     72,400
esp32_3248s035c/4mb_wifi_grbl     |    75,200 |   105,536 |  41.6% |    70,144 |    601,200 |     68,800
================================================================
Generated: 2 ok, 0 failed
```

---

## 互動模式

在未提供任何 CLI 參數的情況下執行時，`build_mgr.py` 會顯示一個編號的互動式提示。上一次工作階段的選項會還原為預設值（在選項旁以 `<-- last` 標示，並在提示中顯示以括號包住的預設索引）。

```mermaid
flowchart TD
    A(["沒有 CLI 參數\ninteractive_select()"])
    A --> B["載入 .build_mgr_prefs.json\n若不存在則預設為空字典"]
    B --> C["編號提示：\n選擇動作\nBuild / Clean / Check\n突顯上次選擇"]
    C --> D["編號提示：\n選擇開發板\n所有開發板或特定開發板\n突顯上次選擇"]
    D --> E{"已選取\n所有開發板？"}
    E -->|是| F["selected = 所有偵測到的目標"]
    E -->|否| G["編號提示：\n為該開發板選擇變體\n所有變體或特定變體\n突顯上次選擇"]
    G --> H["selected = 相符的目標子集"]
    F --> I{"action == build?"}
    H --> I
    I -->|是| J["是／否提示：開發模式？\n保持記錄與快照為啟用"]
    I -->|否| K["是／否提示：在第一個錯誤時停止？"]
    J --> K
    K --> L["將偏好設定儲存至 .build_mgr_prefs.json\n鍵值：action、scope、variant、dev、stop_on_error"]
    L --> M(["run_all(selected, do_clean, do_check,\ndev_mode, stop_on_error)"])
```

偏好設定儲存在 `tools/build_scripts/.build_mgr_prefs.json`。該檔案會在第一次互動式執行時自動建立，並已加入 gitignore。

**精靈（a14）：** 提示現在是 `_run_wizard()` 的各個步驟，與 `flash_mgr.py` 相同：第一項之後的每個步驟都有 `B) Back` 選項，而且最後一律顯示摘要（Enter 開始、數字只變更該步驟、`B` 返回上一個步驟、`Q` 離開）。變更某個步驟時，會重新詢問因此失效的後續步驟（例如變更開發板之後的變體）。在建置時，**Clean first** 步驟（是 / 否，儲存為 `clean_first`）會在建置前先進行清理，也就是不使用快取進行建置。

---

## CLI 參考

```bash
python tools/build_scripts/build_mgr.py [MODE FLAG] [MODIFIERS]
```

### 模式旗標（互斥）

| 旗標 | 說明 |
|---|---|
| *（無旗標）* | 啟動互動模式 |
| `--list` / `--list-all` | 列出所有探索到的開發板與變體 |
| `--build_all` | 跨所有開發板建置所有變體 |
| `--build_board BOARD` | 為單一開發板建置所有變體 |
| `--build_variant VARIANT` | 建置單一變體；若有歧義請使用 `board/variant` |
| `--clean_all` | 移除所有變體的建置與安裝程式目錄（不重新建置） |
| `--clean_board BOARD` | 清理單一開發板的所有變體 |
| `--clean_variant VARIANT` | 清理單一變體 |
| `--check_all` | 驗證所有變體的指令碼 + `idf.py reconfigure`（不編譯） |
| `--check_board BOARD` | 檢查單一開發板的所有變體 |
| `--check_variant VARIANT` | 檢查單一變體 |

### 修飾旗標

| 旗標 | 說明 |
|---|---|
| `--dev` | 開發模式：保持開發工具啟用（記錄、快照）。預設：`PROD_BUILD=ON` 會停用所有開發工具 |
| `--stop_on_error` | 在第一次建置失敗後立即結束 |
| `--jobs N` | 將 `-j N` 傳遞給 `idf.py`/ninja。若在記憶體壓力下發生 GCC internal-compiler-error 當機，請調降此值 |
| `--clean_first`（a14） | 搭配 `--build_*`：在第一次建置**之前**清理所有選取的變體（建置與安裝程式目錄），然後再建置它們（不使用快取）。一律先全部清理：若在 factory 建置之後才清理某個變體，會清除掉 factory 建置已複製的安裝程式產物 |

### 使用範例

```bash
# List all available boards and variants
python tools/build_scripts/build_mgr.py --list

# Build all variants in production mode across all boards
python tools/build_scripts/build_mgr.py --build_all

# Build one board, stop immediately if any variant fails
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0 --stop_on_error

# Build a variant by short name (only works if unique across all boards)
python tools/build_scripts/build_mgr.py --build_variant 8mb_wifi_fluidnc

# Build a variant on a specific board using the unambiguous full form
python tools/build_scripts/build_mgr.py --build_variant pibot_pendant_v1_0/8mb_wifi_fluidnc

# Build with dev tools enabled and 4 parallel compile jobs
python tools/build_scripts/build_mgr.py --build_all --dev --jobs 4

# Clean all boards (removes build + installer dirs; does NOT rebuild)
python tools/build_scripts/build_mgr.py --clean_all

# CMake-only check: validate scripts and reconfigure without compiling
python tools/build_scripts/build_mgr.py --check_all

# Re-aggregate size reports from disk without rebuilding
python tools/build_scripts/aggregate_size_summary.py
```

---

## 目錄與檔案慣例

```
tools/build_scripts/
├── build_mgr.py                    # Orchestrator (this module)
├── validate_build_scripts.py       # CMake option guard (runs before every build)
├── size_report.py                  # Size reporting helpers (idf.py size wrapper)
├── aggregate_size_summary.py       # Standalone disk-based report aggregator
└── .build_mgr_prefs.json           # Interactive mode preferences (auto-created, gitignored)

boards/
└── <board_name>/
    └── build_scripts/
        ├── variants.py             # Defines FACTORY_VARIANTS, VARIANTS, ROOT_CMAKE_OPTIONS
        ├── common.py               # Board helpers: build_variant, check_variant, installer_dir_for
        └── build_one.py            # Entry point invoked by build_mgr per variant

installer/                          # Generated artifacts (gitignored)
├── <variant_name>/
│   ├── size_report.txt             # Per-variant memory/flash report (or FAILED marker)
│   └── *.bin, *.json, ...          # Flashable firmware files produced by CMake
└── size_summary.txt                # Aggregated table across all variants
```

---

## 關鍵設計決策

### 每次建置前的驗證

`validate_build_scripts.py` 會在分派任何建置或檢查操作之前無條件地被呼叫（但在 `--list` 之前不會）。這能提早偵測到 `ROOT_CMAKE_OPTIONS` 的漂移——在任何變體被編譯之前——而不是在 `CMakeLists.txt` 選項被重新命名後，才悄悄以錯誤的功能旗標進行建置。

### 出廠優先的建置順序

`run_all()` 會排序所選目標，讓所有出廠變體都在任何一般韌體變體之前完成。出廠建置會產出韌體安裝程式所打包的 bootloader 二進位檔、分割區表格與 OTA 初始映像。若無此順序，一般安裝程式可能打包到過期或缺失的出廠產出物。

### 大小報告後的出廠產出物還原

執行 `idf.py size` 會在內部重新觸發 CMake，這可能重新執行韌體建置後鉤子，並覆寫已複製到一般韌體安裝程式目錄中的出廠產出物。僅針對**一般**變體（`cwd` 為儲存庫根目錄者），`build_mgr.py` 會在大小收集之後，重新呼叫開發板 `common.py` 中的 `copy_factory_artifacts()` 來還原它們。出廠變體本身絕不可呼叫此函式——它們自己的安裝程式目錄沒有跨開發板的出廠產出物關係。

### 大小報告中的 IDF_TARGET 隔離

多開發板工作階段會依序建置不同晶片（ESP32、ESP32-S3、ESP32-C3）。若 `IDF_TARGET` 因上一塊開發板而設定在 shell 中，`idf.py size` 會拒絕此不符並失敗。`size_report.py` 會從 `CMakeCache.txt` 讀取實際目標，並強制套用到子程式環境中，使大小收集不受開發板之間的 shell 狀態影響。

### 基於磁碟的彙總

`aggregate_size_summary.py` 會從磁碟讀取 `size_report.txt` 檔案，而非收集即時指標。這使得在部分或中斷的批次建置之後，可以不必重新建置就再次執行彙總，並允許部分建置——只更新一部分變體，而其他變體保留其上次寫入的報告。

---

## 與其他模組的關係

| 模組 | 關係 |
|---|---|
| [開發板支援套件](Board_Support_Packages.md) | 每個開發板的 `build_scripts/` 目錄是 `collect_variants()` 的探索來源。`variants.py`、`common.py` 與 `build_one.py` 檔案定義了此建置系統中各開發板的對應部分。 |
| [tools_build_scripts_ui_resources](tools_build_scripts_ui_resources.md) | 用於產生 UI 資源分割區（圖片、字型、主題）的兄弟模組。其運作獨立於韌體建置，但會依相同的 `installer/` 慣例寫入產出物。 |
| [tools_build_scripts_utilities](tools_build_scripts_utilities.md) | 包含輔助工具的兄弟模組：OTA 初始映像產生、sdkconfig 拆分，以及 PNG 轉 LVGL 轉換。 |
