---
title: "tools_build_scripts_utilities"
---

# tools_build_scripts_utilities

## 簡介

`tools_build_scripts_utilities` 模組是一個經過精選的集合，內含三支獨立的下檔期輔助指令碼，各自處理韌體發布流程中特定且彼此不相干的任務。它們與更大的建置管理系統（請參見 [tools_build_scripts_build_management.md](tools_build_scripts_build_management.md)）以及 UI 資源處理流程（請參見 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）並存，但彼此相互獨立。

| 指令碼 | 用途 |
|---|---|
| `gen_dlc32_split_sdkconfig.py` | 從主 BT/WiFi 設定衍生出 DLC32 MAX LCD 板各傳輸方式的 `sdkconfig` 變體 |
| `gen_ota_initial.py` | 產生 8 KB 的 `otadata` 二進位檔，讓 ESP-IDF 開機程式在首次上電時開機至 `ota_0` |
| `png_to_lvgl_c.py` | 將 PNG 圖示檔轉換為 LVGL v9 的 C 圖示原始碼（`.c`），供**靜態編譯**的圖示集合使用 |

這三支指令碼皆為純 Python 3，不需要韌體建置環境，可直接於命令列執行，或由 CI 流程與板級 `build_scripts/` 包裝腳本呼叫（請參見 [Board_Support_Packages.md](Board_Support_Packages.md)）。

---

## 架構總覽

```mermaid
graph TD
    subgraph Build_and_Development_Tools["建置與開發工具"]
        BM["tools_build_scripts_build_management<br/>(build_mgr.py、size_report.py、……)"]
        UIR["tools_build_scripts_ui_resources<br/>(generate_resources.py、resources_config.py、……)"]
        UTIL["tools_build_scripts_utilities<br/><b>← 此模組</b>"]
    end

    subgraph UTIL_scripts["公用指令碼"]
        DLC["gen_dlc32_split_sdkconfig.py"]
        OTA["gen_ota_initial.py"]
        PNG["png_to_lvgl_c.py"]
    end

    UTIL --> UTIL_scripts

    DLC -->|讀取／寫入| SDKCFG["boards/dlc32_max_lcd/sdkconfig.*"]
    OTA -->|寫入| OTABIN["ota_data_initial_*.bin"]
    PNG -->|讀取| RESCFG["resources_config.py<br/>(IMAGES 清單)"]
    PNG -->|呼叫| LVGL_SCRIPT["components/lvgl/scripts/LVGLImage.py"]
    PNG -->|產生| C_FILES["main/display/cnc/fw/res/images/*.c<br/>main/display/res/images/*.c"]
    RESCFG -.->|共用於| UIR

    OTABIN -->|使用於| FLASH["Flash／OTA 部署"]
    SDKCFG -->|使用於| BM
    C_FILES -->|編譯為| FW["韌體二進位檔"]
```

## 元件關係

```mermaid
graph LR
    subgraph gen_dlc32_split_sdkconfig["gen_dlc32_split_sdkconfig.py"]
        PARSE["parse()"]
        TRANSFORM["transform()"]
        SET_OR_UNSET["set_or_unset()"]
        REMOVE_KEYS["remove_keys()"]
        BLE_KEYS["BLE_ONLY_KEYS（常數集合）"]
        CLASSIC_KEYS["CLASSIC_ONLY_KEYS（常數集合）"]
    end

    subgraph gen_ota_initial["gen_ota_initial.py"]
        CRC32["crc32()"]
        MAKE_ENTRY["make_ota_entry()"]
        GEN_OTA["generate_ota_initial()"]
        MAIN_OTA["main()"]
    end

    subgraph png_to_lvgl_c["png_to_lvgl_c.py"]
        RESIZE["resize_png()"]
        CONVERT_ONE["convert_one()"]
        LOAD_IMG_CFG["load_image_configs()"]
        FIND_SRC["find_source_png()"]
        BATCH_CNC["batch_cnc_images()"]
        BATCH_SHARED["batch_shared_images()"]
        CONVERT_DIR["_convert_dir()"]
        MAIN_PNG["main()"]
    end

    TRANSFORM --> PARSE
    TRANSFORM --> SET_OR_UNSET
    TRANSFORM --> REMOVE_KEYS
    TRANSFORM --> BLE_KEYS
    TRANSFORM --> CLASSIC_KEYS

    MAIN_OTA --> GEN_OTA
    GEN_OTA --> MAKE_ENTRY
    MAKE_ENTRY --> CRC32

    MAIN_PNG --> CONVERT_ONE
    MAIN_PNG --> BATCH_CNC
    MAIN_PNG --> BATCH_SHARED
    BATCH_CNC --> CONVERT_DIR
    BATCH_SHARED --> CONVERT_DIR
    CONVERT_DIR --> FIND_SRC
    CONVERT_DIR --> CONVERT_ONE
    FIND_SRC --> LOAD_IMG_CFG
    CONVERT_ONE --> RESIZE
```

## 腳本參考

### 1. `gen_dlc32_split_sdkconfig.py`

**位置:** `tools/build_scripts/gen_dlc32_split_sdkconfig.py`

#### 用途

DLC32 MAX LCD 板支援三種不同的無線傳輸模式——Classic Bluetooth Serial、BT BLE,以及一般 Serial/WiFi。每種模式都需要不同的 ESP-IDF `sdkconfig`,因為藍牙控制器通訊堆疊的選項彼此互斥,而且會占用可觀的 RAM。若以手工方式維護三份獨立的 `sdkconfig` 檔案,難免產生差異漂移;因此此腳本從單一權威來源檔案,以程式方式衍生出 `bt_serial`、`bt_ble` 與 `serial` 三種變體。

#### 輸入與輸出

| 來源檔案 | 模式引數 | 輸出檔案 |
|---|---|---|
| `sdkconfig.8mb.bt` | `bt_serial` | `sdkconfig.8mb.bt_serial` |
| `sdkconfig.8mb.bt` | `bt_ble` | `sdkconfig.8mb.bt_ble` |
| `sdkconfig.8mb.wifi` | `serial` | `sdkconfig.8mb.serial` |

所有路徑皆相對於 `boards/dlc32_max_lcd/`。

#### 轉換模式

```mermaid
flowchart TD
    SRC["來源 sdkconfig<br/>（解析為 lines + keys 字典）"]
    SRC --> MODE{模式？}
    MODE -->|bt_serial| BS["停用 BLE 按鍵<br/>設定控制器：僅 BR/EDR<br/>移除 BLE_ONLY_KEYS 各行"]
    MODE -->|bt_ble| BB["停用 Classic BT 按鍵<br/>設定控制器：僅 BLE<br/>移除 CLASSIC_ONLY_KEYS 各行"]
    MODE -->|serial| SER["完全停用 BT<br/>停用 WiFi<br/>停用共存堆疊"]
    BS --> OUT["寫入輸出 sdkconfig"]
    BB --> OUT
    SER --> OUT
```

#### 主要函式

**`parse(path: Path) → (lines, keys)`**
將 sdkconfig 檔案讀入為原始行清單，以及一個把每個 `CONFIG_*` 金鑰對應到其 `(state, value, line_index)` 介面的字典。可辨識 `KEY=value` 與 `# CONFIG_KEY is not set` 兩種形式。

**`transform(source, mode, out)`**
最上層進入點。呼叫 `parse`，透過 `set_or_unset` 與 `remove_keys` 套用模式專屬的變更，然後將結果寫入 `out`。

**`set_or_unset(lines, keys, key, enable)`**
就地修補單一行：當 `enable=True` 時設為 `KEY=y`，當 `False` 時設為 `# KEY is not set`。若該金鑰不存在則不做任何事——對於在較舊 IDF 版本中可能不存在的設定選項而言相當安全。

**`remove_keys(lines, keys, key_set)`**
傳回過濾後的行清單，其中對應到 `key_set` 成員的行已被移除。用於移除在所選控制器模式下完全沒有意義的金鑰（例如 Classic BT 關閉時的 `CONFIG_BT_GATTS_ENABLE`）。

#### 常數金鑰集

| 常數 | 內容 |
|---|---|
| `BLE_ONLY_KEYS` | 約 50 個 `CONFIG_BT_*` / `CONFIG_BTDM_BLE_*` / `CONFIG_GATTS_*` 金鑰，僅在 BLE 啟用時才套用 |
| `CLASSIC_ONLY_KEYS` | 約 40 個 `CONFIG_BT_SPP_*` / `CONFIG_BT_A2DP_*` / `CONFIG_BTDM_CTRL_BR_EDR_*` 金鑰，僅在 Classic BT 啟用時才套用 |

#### 直接呼叫

```bash
# Regenerate all three dlc32_max_lcd variants from their sources
python tools/build_scripts/gen_dlc32_split_sdkconfig.py
```

直接執行指令碼會執行上表中所述的三個標準轉換（即檔案底部的 `if __name__ == "__main__"` 區塊）。

---

### 2. `gen_ota_initial.py`

**位置：** `tools/build_scripts/gen_ota_initial.py`

#### 用途

當開發板沒有 factory 分割區時（這是本專案分割區表中的常見情況），ESP-IDF 開機程式必須找到有效的 `otadata` 磁區，才能知道要從哪個應用程式槽位啟動。這個指令碼會產出一個最小且正確的 8 KB `otadata` 二進位檔，指向 `ota_0`（`app0`）。若缺少這個檔案，開機程式便會退回至未定義的狀態。

#### OTA 資料二進位格式

ESP-IDF 的 `otadata` 區域由兩個 4 KB 磁區組成，每個磁區存放一個 `esp_ota_select_entry_t`（32 位元組，小端序）：

```
Offset  Size  Field          Notes
------  ----  -----------    -----------------------------------------------
 0       4    ota_seq        Sequence number. 1 → ota_0 (odd = slot 0)
 4      20    seq_label      Unused, filled 0xFF
24       4    ota_state      OTA_IMG_VALID = 0xFFFFFFFF
28       4    crc            CRC32 of bytes [0:28], Ethernet polynomial
```

只有 sector 1（offset 0）會收到有效的項目（`seq=1`）；sector 2 則維持為 `0xFF`。

#### 資料流程

```mermaid
sequenceDiagram
    participant CLI as 命令列
    participant main as main()
    participant gen as generate_ota_initial()
    participant entry as make_ota_entry()
    participant crc as crc32()
    participant fs as 檔案系統

    CLI->>main: --output path [--template path]
    alt 已提供範本且存在
        main->>fs: shutil.copyfile(template, output)
    else 產生全新檔案
        main->>gen: generate_ota_initial(output_path)
        gen->>entry: make_ota_entry(seq=1)
        entry->>crc: crc32(entry[0:28])
        crc-->>entry: uint32 檢查總和
        entry-->>gen: 32 位元組項目位元組
        gen->>gen: 建置 4096 位元組的 sector1（項目位於偏移量 0）
        gen->>gen: 建置 4096 位元組的 sector2（全部為 0xFF）
        gen->>fs: 寫入 sector1 + sector2（8192 位元組）
    end
```

#### 主要函式

**`crc32(data: bytes) → int`**
實作 ESP-IDF 的 OTA 完整性檢查所使用的標準乙太網路 CRC32（多項式 `0xEDB88320`）。純 Python 實作，不依賴任何外部套件。

**`make_ota_entry(seq: int) → bytes`**
建立 32 位元組的 `esp_ota_select_entry_t` 結構。將 `ota_state` 設為 `0xFFFFFFFF`（`OTA_IMG_VALID`），並附加前 28 個位元組的 CRC。

**`generate_ota_initial(output_path: str)`**
組裝兩個 4 KB 磁區，並寫入 resulting 的 8192 位元組二進位檔案。會自動建立缺少的上層目錄。

**`main()`**
CLI 進入點。接受 `--output`/`-o`（必填）以及選擇性的 `--template`/`-t` 路徑。當開發板供應商提供已先行驗證過的 `otadata` 映像檔，且該映像檔應原封不動地使用而非使用自動產生的映像檔時，範本路徑就相當有用。

#### 用法

```bash
# Generate a fresh otadata binary
python tools/build_scripts/gen_ota_initial.py \
    --output build/ota_data_initial_8MB.bin

# Use a board-specific template if present, fall back to generation otherwise
python tools/build_scripts/gen_ota_initial.py \
    --output build/ota_data_initial_8MB.bin \
    --template boards/esp32_3248s035r/ota_data_template.bin
```

#### 插槽選擇邏輯

| `seq` 值 | 開機插槽 |
|---|---|
| 奇數（1、3、…） | `ota_0` / `app0` |
| 偶數（2、4、…） | `ota_1` / `app1` |

設定 `seq=1` 一律會開機進入 `ota_0`，這是出廠燒錄後預期的預設值。

---

### 3. `png_to_lvgl_c.py`

**位置：** `tools/build_scripts/png_to_lvgl_c.py`

#### 用途

韌體中內嵌了兩組不同的圖示影像：

- **靜態（編譯進韌體）圖示** —— 直接燒進韌體映像中的小型圖示集，存放於 `main/display/cnc/<fw>/<resolution>/images/` 與 `main/display/<resolution>/images/`。這些圖示在 C++ 原始檔中以 `extern const lv_image_dsc_t icon_name;` 的方式參照。
- **動態（分割區）資源** —— 由 `ui_resources` 分割區處理流程（`generate_resources.py` / `resources_config.py`）管理的大型資源集。

此指令碼**只**處理靜態圖示集。它是官方 LVGL 工具 `components/lvgl/scripts/LVGLImage.py` 的薄封裝，額外提供了可辨識解析度的批次轉換，以及選擇性的、基於 PIL 的縮放功能。

> ⚠️ **請不要**使用此指令碼將圖示加入 `ui_resources` 分割區。該用途請使用 `generate_resources.py` / `resources_config.py`（請參見 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）。

#### 支援的模式

```mermaid
flowchart LR
    CLI["main()"] --> SINGLE["--png + --out-dir<br/>（單一檔案）"]
    CLI --> BATCH_CNC["--batch-cnc-images<br/>+ --from-resolution<br/>+ --to-resolution"]
    CLI --> BATCH_SHARED["--batch-shared-images<br/>+ --from-resolution<br/>+ --to-resolution"]

    SINGLE --> CONV["convert_one()"]
    BATCH_CNC --> BCNC["batch_cnc_images()"]
    BATCH_SHARED --> BSHARED["batch_shared_images()"]
    BCNC --> CDIR["_convert_dir()"]
    BSHARED --> CDIR
    CDIR --> FIND["find_source_png()"]
    CDIR --> CONV
    FIND --> LOAD["load_image_configs()<br/>（resources_config.IMAGES）"]
    CONV --> RESIZE["resize_png() - Pillow<br/>（僅在 --scale != 1.0 時）"]
    CONV --> LVGL["LVGLImage.py<br/>（子程式）"]
```

#### 產生的目錄結構

```
main/display/
├── <to_resolution>/images/           ← --batch-shared-images target
│   ├── icon_a.c
│   ├── icon_b.c
│   └── conditionals/<group>/
│       └── icon_c.c
└── cnc/
    ├── <to_resolution>/images/       ← shared CNC icons
    │   └── alarm_off_b.c
    ├── fluidnc/<to_resolution>/images/
    ├── grbl/<to_resolution>/images/
    └── grblhal/<to_resolution>/images/
```

#### 主要函式

**`convert_one(png_path, out_dir, cf, scale) → Path`**
核心轉換步驟。選擇性地在暫存目錄中調整 PNG 尺寸（透過 `resize_png`），然後在子程序中呼叫 `LVGLImage.py` 並帶入 `--ofmt C --cf <cf>`。傳回所產生 `.c` 檔案的路徑。若找不到 LVGL 指令碼或轉換失敗，則以錯誤結束。

**`resize_png(src, dst, scale)`**
以 RGBA 開啟來源 PNG，使用 `Image.LANCZOS` 依 `scale` 進行縮放，並將結果寫入 `dst`。需要 `Pillow`。

**`load_image_configs() → list[ImageConfig]`**
從同目錄的 `resources_config.py` 匯入 `resources_config.IMAGES`。傳回與 `ui_resources` 流程共用的影像設定清單。僅用於解析 PNG 來源路徑——不會寫入分割區。

**`find_source_png(stem, from_resolution, image_configs) → Path | None`**
將 `.c` 檔案的名稱主體（例如 `alarm_off_b`）對應到 `resources/<from_resolution>/` 下的原始 PNG，方式是比對 `image_configs` 中的 `output_name` 或 `source_file` 名稱主體。不區分大小寫。若找不到符合項目，則傳回 `None`（並發出警告）。

**`batch_cnc_images(from_resolution, to_resolution, scale)`**
迭代來源解析度下 CNC 影像目錄中的所有 `*.c` 檔案，解析其 PNG 來源，並為目標解析度重新產生。名稱為 `logo` 的項目會被跳過（它是另外處理的固定尺寸開機畫面影像）。

**`batch_shared_images(from_resolution, to_resolution, scale)`**
與 `batch_cnc_images` 相同，但處理的是根層級的 `main/display/<resolution>/images/` 目錄樹，並包含 `conditionals/<group>/` 子資料夾（遞迴掃描）。

**`_convert_dir(src_dir, dst_dir, from_resolution, image_configs, scale, skip_stems, recursive)`**
內部輔助函式。列舉 `src_dir` 中的 `.c` 檔案（若 `recursive=True` 則遞迴），解析每個檔案的 PNG 來源，並呼叫 `convert_one`。會保留相對於 `src_dir` 的子資料夾結構。

#### CLI 參考

```bash
# Single file, no resize
python tools/build_scripts/png_to_lvgl_c.py \
    --png resources/res_320_240/Ok_b/ok_b.png \
    --out-dir /tmp/out

# Single file, scale 2x before conversion
python tools/build_scripts/png_to_lvgl_c.py \
    --png resources/res_320_240/Ok_b/ok_b.png \
    --out-dir /tmp/out \
    --scale 2

# Batch: regenerate CNC static icons for a new resolution
python tools/build_scripts/png_to_lvgl_c.py \
    --batch-cnc-images \
    --from-resolution res_320_240 \
    --to-resolution res_800_480 \
    --scale 2

# Batch: regenerate shared (non-CNC) static icons
python tools/build_scripts/png_to_lvgl_c.py \
    --batch-shared-images \
    --from-resolution res_320_240 \
    --to-resolution res_800_480 \
    --scale 2
```

#### 相依套件

| 相依套件 | 需要的情境 | 備註 |
|---|---|---|
| `Pillow`（PIL） | `--scale != 1.0` | 以原始尺寸進行一般轉換時不需要 |
| `components/lvgl/scripts/LVGLImage.py` | 所有轉換 | 必須存在於已複製的儲存庫中 |
| `resources_config.py` | 批次模式 | 僅供讀取；與 UI 資源處理流程共用 `IMAGES` 清單 |

---

## 模組相依關係圖

```mermaid
graph TD
    UTIL["tools_build_scripts_utilities"]

    UTIL --> DLC["gen_dlc32_split_sdkconfig.py"]
    UTIL --> OTA["gen_ota_initial.py"]
    UTIL --> PNG["png_to_lvgl_c.py"]

    DLC -- "讀取／寫入" --> DLC_CFG["boards/dlc32_max_lcd/sdkconfig.*"]
    DLC_CFG --> BSP["Board_Support_Packages<br/>(build_scripts/build_one.py)"]
    BSP --> BUILD_MGR["tools_build_scripts_build_management"]

    OTA -- "寫入" --> OTA_BIN["ota_data_initial_*.bin"]
    OTA_BIN --> BUILD_MGR

    PNG -- "匯入" --> RES_CFG["resources_config.py<br/>(tools_build_scripts_ui_resources)"]
    PNG -- "subprocess" --> LVGL_PY["components/lvgl/scripts/LVGLImage.py"]
    PNG -- "產生" --> C_ICONS["main/display/**/*.c<br/>(UI_Framework_and_Screens)"]
```

## 處理流程

### DLC32 設定拆分流程

```mermaid
sequenceDiagram
    participant DEV as 開發者 / CI
    participant SCRIPT as gen_dlc32_split_sdkconfig.py
    participant FS as boards/dlc32_max_lcd/

    DEV->>SCRIPT: python gen_dlc32_split_sdkconfig.py
    SCRIPT->>FS: parse(sdkconfig.8mb.bt)
    FS-->>SCRIPT: lines[]，keys{}

    SCRIPT->>SCRIPT: transform(..., "bt_serial", ...)
    note right of SCRIPT: 停用 BLE，僅設定 BR/EDR，<br/>移除 BLE_ONLY_KEYS
    SCRIPT->>FS: 寫入 sdkconfig.8mb.bt_serial

    SCRIPT->>SCRIPT: transform(..., "bt_ble", ...)
    note right of SCRIPT: 停用 Classic BT，僅設定 BLE，<br/>移除 CLASSIC_ONLY_KEYS
    SCRIPT->>FS: 寫入 sdkconfig.8mb.bt_ble

    SCRIPT->>FS: parse(sdkconfig.8mb.wifi)
    FS-->>SCRIPT: lines[]，keys{}
    SCRIPT->>SCRIPT: transform(..., "serial", ...)
    note right of SCRIPT: 停用 BT + WiFi，<br/>停用共存堆疊
    SCRIPT->>FS: 寫入 sdkconfig.8mb.serial
```

### OTA 二進位檔產生流程

```mermaid
flowchart TD
    START([gen_ota_initial.py --output 路徑]) --> HAS_TPL{--template<br/>有提供嗎？}
    HAS_TPL -->|是，檔案存在| COPY["shutil.copyfile(template, output)"]
    HAS_TPL -->|否／檔案缺少| GEN["generate_ota_initial(output)"]
    GEN --> S1["配置 4096 位元組的 sector1（0xFF）"]
    S1 --> ENTRY["make_ota_entry(seq=1)"]
    ENTRY --> CRC["crc32(entry[0:28])"]
    CRC --> PACK["將項目打包進 sector1[0:32]"]
    PACK --> S2["配置 4096 位元組的 sector2（0xFF）"]
    S2 --> WRITE["將 sector1 + sector2 寫入為 8192 位元組"]
    WRITE --> DONE([輸出：ota_data_initial_*.bin])
    COPY --> DONE
```

### PNG 轉 LVGL 批次轉換流程

```mermaid
flowchart TD
    START([png_to_lvgl_c.py --batch-cnc-images]) --> LOAD_CFG["load_image_configs()<br/>(resources_config.IMAGES)"]
    LOAD_CFG --> ENUM["列舉<br/>main/display/cnc/from_res/... 中的 *.c"]
    ENUM --> NEXT{下一個 .c 檔案}
    NEXT -->|stem 在 skip_stems 中| SKIP[跳過]
    SKIP --> NEXT
    NEXT -->|未跳過| FIND["find_source_png(stem, from_res, configs)"]
    FIND -->|找不到| WARN[記錄警告並跳過]
    WARN --> NEXT
    FIND -->|找到| MAYBE_RESIZE{scale != 1.0？}
    MAYBE_RESIZE -->|是| RESIZE["resize_png() 透過 Pillow<br/>輸出至暫存目錄"]
    MAYBE_RESIZE -->|否| PASS[使用原始 PNG]
    RESIZE --> CONV
    PASS --> CONV["subprocess：LVGLImage.py<br/>--ofmt C --cf I4"]
    CONV --> PLACE[".c 檔案已寫入<br/>main/display/cnc/to_res/..."]
    PLACE --> NEXT
    NEXT -->|完成| END([所有圖示皆已轉換])
```

---

## 與建置流程的整合

這些工具只會在整體建置生命週期中特定且不常出現的時間點被呼叫：

```mermaid
timeline
    title Firmware Build Lifecycle - Utility Script Touch Points
    section Preparation (per master-config change)
        Developer or CI : run gen_dlc32_split_sdkconfig.py
    section Asset Generation (per new resolution)
        Developer : run png_to_lvgl_c.py --batch-cnc-images
    section Per-Variant Build
        build_mgr.py : invokes board build_scripts/build_one.py
                     : build_one.py calls idf.py build
    section Flash Bundle Assembly (per variant)
        build_mgr.py / CI : run gen_ota_initial.py --output ota_data_initial.bin
        esptool : flashes firmware + otadata binary
```

`gen_dlc32_split_sdkconfig.py` 與 `png_to_lvgl_c.py` 屬於**不常執行**的指令碼（僅在其權威來源變更時才執行）。`gen_ota_initial.py` 則會**針對每個建置變體**執行，作為組裝燒錄組合的一環，並由 `build_mgr.py` 驅動（請參閱 [tools_build_scripts_build_management.md](tools_build_scripts_build_management.md)）。

---

## 相關文件

| 文件 | 關係 |
|---|---|
| [tools_build_scripts_build_management.md](tools_build_scripts_build_management.md) | 統籌多變體建置；會使用 `gen_ota_initial.py` 產生的 OTA 二進位檔，以及 `gen_dlc32_split_sdkconfig.py` 產生的 sdkconfig |
| [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md) | 管理 `ui_resources` 分割區的處理流程；共用 `png_to_lvgl_c.py` 所讀取的 `resources_config.IMAGES` |
| [Board_Support_Packages.md](Board_Support_Packages.md) | 各開發板的 `build_scripts/` 包裝腳本會觸發依賴這些工具輸出結果的建置鏈 |
| [dlc32_max_lcd.md](dlc32_max_lcd.md) | DLC32 MAX LCD 開發板——唯一使用 `gen_dlc32_split_sdkconfig.py` 的開發板 |
| [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) | 使用 `png_to_lvgl_c.py` 所產生的靜態 `.c` 圖示檔 |
