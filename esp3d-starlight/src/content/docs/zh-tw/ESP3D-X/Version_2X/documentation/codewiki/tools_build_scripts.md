---
title: "工具 — 建置指令碼"
---

# 工具 — 建置指令碼

## 簡介

`tools/build_scripts/` 模組是用於建置、驗證、尺寸計算與封裝 Pibot CNC 手持控制器韌體的核心 Python 工具鏈。它協調多開發板、多變體的 ESP-IDF 建置；強制維持 CMake 設定的一致性；量測並回報二進位檔大小；並驅動整個 UI 資源產生流程，產生執行階段由 LVGL 取用的 `ui_resources` 快閃分割區。

本模組設計為由開發者在主機上執行 — 絕不在目標 ESP32 上執行。所有指令碼皆為 Python 3，並透過子程序呼叫 `idf.py`（ESP-IDF 5.x）與 LVGL 工具來運作。

---

## 架構總覽

本模組分為三個功能層，透過定義完善的檔案與資料介面彼此協作：

```mermaid
graph TD
    subgraph Build_Management["建置管理層"]
        BM[build_mgr.py\n建置協調器]
        VBS[validate_build_scripts.py\nCMake 選項防護]
        SR[size_report.py\n各變體指標]
        ASS[aggregate_size_summary.py\n跨變體摘要]
    end

    subgraph UI_Resources["UI 資源管線"]
        RC[resources_config.py\n圖片＋字型登錄表]
        GR[generate_resources.py\n韌體建置資源產生器]
        GUR[generate_user_resources.py\nSD 卡覆寫產生器]
        GSR[generate_single_resource.py\n單一素材修補檔]
        BUM[build_ui_resources_from_manifest.py\n清單驅動的獨立建置器]
        PUK[package_user_resources_kit.py\n可發布套件組裝器]
    end

    subgraph Utilities["工具指令碼"]
        GDS[gen_dlc32_split_sdkconfig.py\nsdkconfig 分割工具]
        GOI[gen_ota_initial.py\nOTA 資料產生器]
        PLV[png_to_lvgl_c.py\nPNG 轉 LVGL .c 轉換器]
    end

    BM -->|前置檢查| VBS
    BM -->|各開發板 build_one.py| BoardScripts[開發板 build_scripts/]
    BM -->|建置後| SR
    SR -->|指標| ASS
    BM -->|觸發條件| GR
    GR -->|讀取| RC
    GR -->|產生| Manifest[ui_resources_manifest_*.json]
    GR -->|產生| BIN[ui_resources_*.bin]
    GR -->|產生| Headers[esp3d_ui_offsets.h\nesp3d_theme_palettes.h\nesp3d_lang_packs.h]
    Manifest -->|被…使用| BUM
    Manifest -->|被…使用| GSR
    Manifest -->|被…使用| PUK
    GUR -->|讀取| RC
    GUR -->|讀取| UserOverrides[使用者覆寫檔案]
    GUR -->|產生| SDBin[ui_resources.bin\nSD 卡根目錄]
    PUK -->|套件包| Kit[ui_resources_kit/\ndefaults/ + scripts + README]
    PLV -->|包裝| LVGL[LVGLImage.py]
    GR -->|包裝| LVGL
```

### 關鍵資料流程

```mermaid
flowchart LR
    VPY[variants.py\n每種開發板] -->|偵測| BM[build_mgr.py]
    BM -->|build_one.py 變體| ESP[idf.py build\nESP-IDF]
    ESP -->|ELF + map| SR[size_report.py]
    SR -->|size_report.txt| INST[installer/variant/]
    INST -->|彙總| SUM[installer/size_summary.txt]

    RC[resources_config.py] --> GR[generate_resources.py]
    PNG[resources/res/*.png] --> GR
    FC[resources/fonts/res/*.c] --> GR
    GR --> BIN[ui_resources_*.bin\n燒錄]
    GR --> MAN[manifest JSON]
    GR --> HDR[C 標頭檔\n韌體原始碼]
    MAN --> PUK[package_user_resources_kit.py]
    PUK --> KIT[ui_resources_kit/\n提供給終端使用者的 zip]
```

---

## 子模組

### 1. 建置管理

核心建置協調與品質強制執行指令碼。

| 指令碼 | 角色 |
|---|---|
| `build_mgr.py` | 最頂層進入點。從 `boards/*/build_scripts/variants.py` 探索所有開發板／變體組合，提供互動模式與 CLI 模式，將建置工作委派給各開發板的 `build_one.py`，並收集大小指標。 |
| `validate_build_scripts.py` | 每次建置前自動執行。交叉檢查開發板建置指令碼中使用的所有 CMake 選項都存在於 `CMakeLists.txt` 中，且 `ROOT_CMAKE_OPTIONS` 已列出該處宣告的每個選項。 |
| `size_report.py` | 每次建置成功後呼叫 `idf.py size --format json`，解析 JSON（並提供純文字備援機制），並在 `installer/` 下為每個變體寫入易於閱讀的 `size_report.txt`。 |
| `aggregate_size_summary.py` | 在完整執行後走訪所有 `installer/<variant>/size_report.txt` 檔案，並產生對齊的表格 `installer/size_summary.txt`，比較所有變體的 DRAM／IRAM／Flash。 |

→ 完整細節請參閱 **[tools_build_scripts_build_management.md](tools_build_scripts_build_management.md)**。

---

### 2. UI 資源處理管線

建置、自訂並散布 `ui_resources` 快閃分割區的指令碼。此分割區儲存 LVGL 格式圖片、序列化的字型資料區塊、主題調色盤資料與語言包——執行階段直接從快閃記憶體載入，LVGL 不必將它們納入為 C 陣列。

| 指令碼 | 角色 |
|---|---|
| `resources_config.py` | 單一真實來源：宣告每個 `ImageConfig` 與 `FontConfig` 項目，包含其來源檔案、LVGL 色彩格式，以及變體群組篩選（`shared`、`cnc`、`fluidnc`、`wifi`、`bt`……）。 |
| `generate_resources.py` | 韌體建置時產生器。透過 `LVGLImage.py` 轉換 PNG，將字型 `.c` 檔案序列化為資料區塊，組裝含 ESP3 標頭＋目錄＋資料的二進位分割區，並輸出三個 C 標頭檔。同時會產生供下游工具使用的 JSON 資訊清單。 |
| `generate_user_resources.py` | 供使用者使用的 SD 卡更新產生器。以 `--overrides` 資料夾中的自訂 PNG／字型，疊加在儲存庫預設值之上，重新建置完整的 `ui_resources.bin`。輸出名稱一律為 `ui_resources.bin`，以便韌體更新服務辨識。 |
| `generate_single_resource.py` | 產生單一資源的 SD 卡修補檔案（圖片為 `.bin`，字型為 `.fnt`）。韌體的 `/esp3dres/` 更新路徑會進行驗證、就地寫入，並將檔案重新命名為 `.ok` 或 `.bad`。 |
| `build_ui_resources_from_manifest.py` | 與儲存庫無關的獨立建置器。只需要一份資訊清單 JSON ＋一個預設值資料夾（＋選擇性的覆寫資料夾）——不需要 `resources_config.py`。專為收到套件的終端使用者設計。 |
| `package_user_resources_kit.py` | 組裝可自我包含的散布套件：資訊清單、所有預設資源的平面複本、獨立建置指令碼、轉換器，以及從 `docs/user documentation/` 複製而來的 README。 |

→ 完整細節請參閱 **[tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)**。

---

### 3. 輔助指令碼

處理特定一次性建置工作的獨立輔助工具。

| 指令碼 | 角色 |
|---|---|
| `gen_dlc32_split_sdkconfig.py` | 透過正規表示式進行金鑰操作，啟用／停用藍牙子堆疊與 Wi-Fi，將 DLC32 MAX LCD 共用的 `sdkconfig.8mb.bt` / `.wifi` 基礎設定轉換為三種傳輸方式專用的變體（`bt_serial`、`bt_ble`、`serial`）。 |
| `gen_ota_initial.py` | 產生 8 KB 的 `ota_data_initial.bin`，告知 ESP-IDF 開機程式在首次上電時開機至 `ota_0`（app0）分割區，並在 `esp_ota_select_entry_t` 中提供有效的 CRC32。 |
| `png_to_lvgl_c.py` | 將一或多張 PNG 轉換為 LVGL v9 的 `.c` 圖片原始碼（不是 `ui_resources` 分割區路徑——而是 `main/display/cnc/<fw>/<resolution>/images/` 下靜態編譯的圖示集）。支援針對新的顯示解析度批次重新產生，並可選擇性地縮放。 |

→ 完整細節請參閱 **[tools_build_scripts_utilities.md](tools_build_scripts_utilities.md)**。

---

## 分割區二進位格式

所有資源產生器（`generate_resources.py`、`generate_user_resources.py`、`build_ui_resources_from_manifest.py`）所產生的二進位檔都具有完全相同的版面配置，因此韌體的 `esp3d_resources_init()` 可以接受其中任何一種：

```
Offset  Size   Content
------  -----  -------
0       4      Magic: 'ESP3'
4       12     Variant key (ASCII, NUL-padded): e.g. 'wifi_grblhal\0'
16      2      num_images  (uint16_t LE)
18      2      num_fonts   (uint16_t LE, includes palettes + lang slots)
20      4      data_section_offset (uint32_t LE)
24      N×20   Image directory entries (id, cf, flags, w, h, stride, reserved, offset, size)
...     M×16   Font directory entries (id, reserved, offset, size, slot_size)
...     pad    Alignment to 4 bytes
[dso]   ...    Image pixel blobs (4-byte aligned, tightly packed)
...     ...    Font blobs (equal padded slots)
...     ...    Language pack slots (LANG_SLOT_SIZE each, 3 total)
...     ...    Theme palette slots (PALETTE_BLOB_SIZE + THEME_NAME_SIZE each)
```

資源在執行階段是**由 16 位元 djb2 ID**（由資源名稱雜湊計算而得）來解析，而非依位元組偏移量——即使素材大小改變，也能讓版面配置維持可安全升級。

---

## 建置流程

```mermaid
sequenceDiagram
    participant Dev as 開發者
    participant BM as build_mgr.py
    participant VBS as validate_build_scripts.py
    participant BO as build_one.py（每塊開發板）
    participant IDF as idf.py（ESP-IDF）
    participant SR as size_report.py
    participant GR as generate_resources.py
    participant ASS as aggregate_size_summary.py

    Dev->>BM: python build_mgr.py --build_all
    BM->>VBS: 執行驗證
    VBS-->>BM: 通過／失敗
    loop 針對每塊開發板／變體
        BM->>BO: python build_one.py variant
        BO->>IDF: idf.py build（cmake + ninja）
        IDF-->>BO: 韌體產物
        BO->>GR: generate_resources.py（透過 postbuild）
        GR-->>BO: ui_resources_*.bin + 標頭檔
        BO-->>BM: 傳回碼
        BM->>SR: idf.py size --format json
        SR-->>BM: metrics 字典
        BM->>BM: 寫入 installer/variant/size_report.txt
    end
    BM->>ASS: 彙整所有報告
    ASS-->>BM: installer/size_summary.txt
    BM-->>Dev: 摘要表格 + 結束代碼
```

---

## 與其他模組的關係

- **開發板支援套件**：`boards/*/build_scripts/` 下的每個開發板都提供 `variants.py`、`common.py` 與 `build_one.py`，由 `build_mgr.py` 讀取並統籌調度。各開發板的變體定義，請參見該開發板的專屬文件。
- **UI 框架與畫面**：`generate_resources.py` 所產生的 C 標頭檔（`esp3d_ui_offsets.h`、`esp3d_theme_palettes.h`、`esp3d_lang_packs.h`）會直接編譯進韌體，並由 `main/display/esp3d_resources.cpp` 使用。這些資源在執行階段如何載入，請參閱 [UI 框架與畫面](UI_Framework_and_Screens.md) 模組。
- **儲存與設定**：當觸發 SD 卡更新時，`ui_resources` 分割區的映像檔會由 `ESP3DUpdateService`（請參見 `main/modules/update/esp3d_update_service.cpp`）寫入 flash。更新服務的說明請參閱 [儲存與設定](Storage_and_Configuration.md) 模組。
- **[Tools — UI Studio](tools_ui_studio.md)**：UI Studio 使用相同的 `resources_config.py` 與資源處理流程，來進行即時預覽與匯出。

---

## 常見呼叫方式

```bash
# Interactive build (prompts for board, variant, action)
python tools/build_scripts/build_mgr.py

# Build all variants across all boards
python tools/build_scripts/build_mgr.py --build_all

# Build one board
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0

# Build one specific variant (disambiguate with board/variant if needed)
python tools/build_scripts/build_mgr.py --build_variant 4mb_bt_fluidnc

# List all available targets
python tools/build_scripts/build_mgr.py --list

# Validate CMake options without building
python tools/build_scripts/validate_build_scripts.py

# Generate UI resources for a specific variant + board
python tools/build_scripts/generate_resources.py \
    --variant 4mb_bt_fluidnc \
    --resolution res_320_240 \
    --partition-csv boards/pibot_pendant_v1_0/partitions_4mb.csv

# Build a customized ui_resources.bin for SD-card flashing
python tools/build_scripts/generate_user_resources.py \
    --variant 4mb_bt_fluidnc \
    --resolution res_320_240 \
    --partition-csv boards/pibot_pendant_v1_0/partitions_4mb.csv \
    --overrides my_custom_icons/ \
    --out ui_resources.bin

# Generate a single-asset SD patch file
python tools/build_scripts/generate_single_resource.py image \
    --name wifi_client \
    --png my_wifi_client.png \
    --manifest build/4mb_bt_fluidnc/ui_resources_manifest_4MB_bt_fluidnc.json

# Generate OTA data initial binary
python tools/build_scripts/gen_ota_initial.py --output ota_data_initial_4MB.bin
```


## 設計文件（儲存庫）

- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)
- [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)
