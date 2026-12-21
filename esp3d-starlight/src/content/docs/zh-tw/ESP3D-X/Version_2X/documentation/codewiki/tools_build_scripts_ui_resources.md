---
title: "tools_build_scripts_ui_resources"
---

# tools_build_scripts_ui_resources

**UI Resources Build Scripts** 模組是完整的工具鏈，可將原始來源資產（PNG 圖示、lv_font_conv 的 `.c` 檔案、主題調色盤 INI 檔案、語言包 `.lng` 檔案、UI 音效定義 INI）轉換為韌體在執行階段所使用的二進位 `ui_resources` 快閃分割區。它也會產生韌體與終端使用者所依賴的每一份衍生產物：具穩定 ID 的 C 標頭檔、供下游工具使用的 JSON 清單（manifest）、SD 卡更新二進位檔，以及可獨立運作的散佈套件——而且完全不需要手動管理偏移量。

---

## 目錄

1. [總覽](#1-總覽)
2. [架構](#2-架構)
3. [元件參考](#3-元件參考)
   - 3.1 [resources_config.py — 資產註冊表](#31-resources_configpy--資源登錄)
   - 3.2 [generate_resources.py — 建置時分割區產生器](#32-generate_resourcespy--建置時分割區產生器)
   - 3.3 [generate_user_resources.py — SD 卡完整更新建置器](#33-generate_user_resourcespy--sd-卡完整更新建置器)
   - 3.4 [generate_single_resource.py — 單一插槽修補程式](#34-generate_single_resourcepy--單一-slot-修補程式)
   - 3.5 [build_ui_resources_from_manifest.py — 獨立清單建置器](#35-build_ui_resources_from_manifestpy--獨立的-manifest-建置工具)
   - 3.6 [package_user_resources_kit.py — 套件打包程式](#36-package_user_resources_kitpy--kit-封裝器)
4. [分割區二進位格式](#4-分割區二進位格式)
5. [資源群組系統](#5-資源群組系統)
6. [資源 ID 系統](#6-資源-id-系統)
7. [開發板覆寫系統](#7-開發板覆寫系統)
8. [資料流：建置管線](#8-資料流建置管線)
9. [資料流：SD 更新機制](#9-資料流sd-更新機制)
10. [分割區配置演算法](#10-分割區配置演算法)
11. [產生的 C 標頭檔](#11-產生的-c-標頭檔)
12. [使用參考](#12-使用參考)
13. [相依性與關係](#13-相依性與關係)

---

## 1. 總覽

韌體的全部 UI 都是依據存放在專屬 `ui_resources` 快閃分割區中的資產來繪製——圖示、字型、主題色彩調色盤、語言包，以及 UI 音效定義。本模組包含所有的 Python 工具，負責：

- **定義** 有哪些資產存在，以及哪些韌體／傳輸組合會納入它們（`resources_config.py`）。
- **建置** 韌體編譯時期的二進位分割區（`generate_resources.py`）。
- **重建** 分割區，使用使用者提供的 PNG／字型覆寫，而無需更動儲存庫（`generate_user_resources.py`、`build_ui_resources_from_manifest.py`）。
- **修補** 單一圖示或字型插槽，而無需重新燒錄整個分割區（`generate_single_resource.py`）。
- **打包** 由建置輸出所組成的可獨立運作終端使用者套件（`package_user_resources_kit.py`）。

韌體是透過在分割區自身的二進位目錄中查詢穩定 16 位元 djb2 ID 來解析每一項資源——不需要寫死在韌體裡的偏移量——因此分割區配置可以在不同建置之間變動，而無需重新編譯韌體。

> **另請參見：**
> - [UI Resources 開發參考](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — 二進位格式細節、`esp3d_resources.h/.cpp` API、分割區表格。
> - [UI Resources 指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) — 修改圖示／字型、重新產生與燒錄的逐步工作流程。
> - [主題調色盤參考](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — 26 個語意色彩權杖及其用途。
> - [建置管理指令碼](tools_build_scripts_build_management.md) — 統籌本模組的 `build_mgr.py`。

---

## 2. 架構

```mermaid
graph TD
    RC["resources_config.py\n（資源註冊表）"]
    GR["generate_resources.py\n（建置時產生器）"]
    GUR["generate_user_resources.py\n（SD 完整更新產生器）"]
    GSR["generate_single_resource.py\n（單一插槽修補程式）"]
    MAN["build_ui_resources_from_manifest.py\n（獨立資訊清單產生器）"]
    PKG["package_user_resources_kit.py\n（套件封裝程式）"]

    RC -->|"IMAGES / FONTS / active_groups()"| GR
    RC -->|"IMAGES / FONTS / active_groups()"| GUR

    GR -->|"ui_resources_manifest_*.json"| MAN
    GR -->|"ui_resources_manifest_*.json"| GSR
    GR -->|"ui_resources_manifest_*.json"| PKG
    GR -->|"esp3d_ui_offsets.h\nesp3d_theme_palettes.h\nesp3d_lang_packs.h\nesp3d_sound_defaults.h"| FW["韌體\n(main/display/)"]
    GR -->|"ui_resources_*.bin"| FLASH["Flash 分割區\n(ui_resources)"]

    GUR -->|"ui_resources.bin"| SD["SD 卡根目錄\n（完整更新）"]
    GSR -->|"*.bin / *.fnt"| SDRES["SD 卡 /esp3dres/\n（插槽修補）"]
    MAN -->|"ui_resources.bin"| SD

    PKG -->|"defaults/ + scripts"| KIT["可散布套件資料夾"]

    subgraph Deps["共用輔助模組（相同目錄）"]
        LFP["lv_font_c_parser.py"]
        FB["font_blob.py"]
        TP["theme_palettes.py"]
        LP["lang_packs.py"]
        SDF["sound_defs.py"]
        LVGL["LVGLImage.py\n（LVGL 元件）"]
    end

    GR --> Deps
    GUR --> Deps
    MAN --> Deps
    GSR --> LFP
    GSR --> FB
```

## 3. 元件參考

### 3.1 `resources_config.py` — 資源登錄

**檔案:** `tools/build_scripts/resources_config.py`

**用途:** 作為 `ui_resources` 分割區中所有圖片與字型資源的單一權威來源。它定義了有哪些資源存在、其來源位置在哪裡、使用何種 LVGL 格式,以及由哪個韌體/傳輸群組控制是否將其納入。

#### 資料結構

**`ImageConfig`**

```python
@dataclass
class ImageConfig:
    resource_subdir: str          # subfolder under resources/<resolution>/
    source_file:     str          # PNG filename
    format_type:     str          # LVGL color format ('I4', 'RGB565', ...)
    group:           str          # inclusion group (see §5)
    output_name:     Optional[str] = None  # override output symbol name
```

**`FontConfig`**

```python
@dataclass
class FontConfig:
    source_file:     str          # .c filename (lv_font_conv output)
    group:           str          # inclusion group
    output_name:     Optional[str] = None  # override output symbol name
```

`.c` 檔案由 `lv_font_c_parser.py` 解析（而非編譯），再由 `font_blob.py` 重新序列化為位置無關的 blob 格式——建置時不需要編譯器工具鏈的相依性。

#### 資源清單

| 清單 | 數量 | 涵蓋群組 |
|------|-------|----------------|
| `FONTS` | 3 | `shared` |
| `IMAGES` | ~80 | `shared`、`cnc`、`fluidnc`、`grblhal`、`grbl`、`wifi`、`bt`、`sound`、`light`、`emulation` |

**已定義的字型：**

```python
FONTS = [
    FontConfig("orbitron_10.c", "shared", output_name="small_font"),
    FontConfig("orbitron_14.c", "shared", output_name="medium_font"),
    FontConfig("orbitron_22.c", "shared", output_name="large_font"),
]
```

**圖片群組（範例）：**

| 群組 | 圖片範例 |
|-------|---------------|
| `grblhal` | `logo_grblhal/logo.png`、`read_only_s.png` |
| `fluidnc` | `logo_fluidnc/logo.png` |
| `grbl` | `logo_grbl/logo.png` |
| `cnc` | `M3_b`、`M4_b`、`Alarm_s`、`Home_s`、`Jog_s`、`Hold_feed_b`、`Soft_reset_b`、`Status_query_b`、…… |
| `shared` | `Settings_m`、`Files_m`、`back_b`、`Ok_b`、`Lock_b`、`Edit_b`、`Play_b`、`Stop_b`、…… |
| `wifi` | `Wifi_s`、`No_wifi_s`、`Connect_telnet_b`、`scan_wifi_b`、`scan_server_b` |
| `bt` | `bluetooth_m`、`bluetooth_ble_m`、`Connect_bt_b`、`Disconnect_bt_b`、`scan_m`（a14 版自 `shared` 移出：僅設定畫面的 BT 案例會用到它） |
| `sound` | `sound_m`、`no_sound_m` |
| `light` | `light_m` |
| `emulation` | `Arrow_up_b`、`Arrow_down_b`、`Snowflake_mini_b`、`Code_mini_b`、…… |

#### 群組選取函式

```python
GROUPS_ALWAYS = {"shared", "sound", "light", "emulation"}

GROUPS_BY_FW = {
    "fluidnc": {"fluidnc", "cnc"},
    "grblhal": {"grblhal", "cnc"},
    "grbl":    {"grbl", "cnc"},
}

GROUPS_BY_TRANSPORT = {
    "wifi":      {"wifi"},
    "bt":        {"bt"},
    "bt_serial": {"bt"},
    "bt_ble":    {"bt"},
    "serial":    set(),
}

def active_groups(fw: str, transport: str) -> set:
    groups = set(GROUPS_ALWAYS)
    groups |= GROUPS_BY_FW.get(fw, set())
    groups |= GROUPS_BY_TRANSPORT.get(transport, set())
    return groups
```

### 3.2 `generate_resources.py` — 建置時分割區產生器

**檔案:** `tools/build_scripts/generate_resources.py`

**用途:** 在韌體編譯時,將來源素材轉換為完整的 `ui_resources` 二進位分割區,以及所有衍生的 C 標頭檔。由每個開發板的 `build_scripts/common.py` 在執行 `idf.py build` 時呼叫。

#### 主要函式

| 函式 | 說明 |
|----------|-------------|
| `main()` | CLI 進入點;統籌所有階段 |
| `parse_variant(variant)` | 解析 `"8mb_wifi_grblhal"` → `{mem, transport, fw}` |
| `convert_png_to_bin(png, fmt, out_dir)` | 呼叫 `LVGLImage.py --ofmt BIN`,並回傳原始位元組 |
| `parse_lvgl_bin_header(data)` | 讀取 12 位元組的 LVGL 9.x 影像二進位標頭 |
| `resolve_board_source(board_root, rel_path, default)` | 路徑解析,開發板覆寫值具有優先權 |
| `read_ui_resources_partition_size(csv_path)` | 從 `partitions_*.csv` 讀取分割區容量配置 |
| `djb2_id(name)` | 由小寫 djb2 雜湊產生穩定的 `uint16_t` ID |
| `make_variant_key(transport, fw)` | 不會碰撞的 12 位元組 ASCII 分割區標頭鍵值 |
| `check_id_collisions(names, kind)` | 若兩個名稱共用同一個 16 位元 djb2 ID,則中止建置 |
| `align4(offset)` | 無條件進位至 4 位元組邊界 |
| `symbol_name(name)` | 將 `"ok_b"` 轉為 `"OK_B`,供 C 符號產生使用 |

#### 處理階段

```mermaid
flowchart TD
    A["解析 CLI：--variant、--resolution\n載入 resources_config.py\n從 CSV 讀取分割區大小"]
    B["篩選 IMAGES 與 FONTS\n依 active_groups(fw, transport)"]
    C["階段 1：轉換 PNG\n每張圖片以 LVGLImage.py 轉為 .bin\n去除 12 位元組 LVGL 標頭成為 pixel_data"]
    D["階段 2a：序列化字型\nlv_font_c_parser.py 解析 .c\nfont_blob.py 產生 FNT1 blob"]
    E["階段 2b：建立主題調色盤\nload_default_palettes(themes_default.ini)\n若存在則套用開發板 overlay\nbuild_palette_blob() x 4 個主題"]
    F["階段 2c：載入語言包\nload_lang_packs(resources/lang/)\n一律保留 3 個固定槽位"]
    F2["階段 2b'：建立音效 blob\nload_default_sounds(sounds_default.ini)\n若存在則套用開發板 sounds/esp3dsound.ini\nbuild_sound_blob()"]
    G["階段 3：計算版面配置\n圖片：緊密排列\n字型：等寬對齊槽位\n語言、調色盤、音效：固定保留槽位\n最後為 96 位元組建置尾部"]
    H["階段 4：組裝二進位檔\nESP3 標頭 + 目錄 + 資料區\n填滿至分割區大小 + 建置尾部"]
    I["寫入輸出：\nui_resources_*.bin\nesp3d_ui_offsets.h 至 main/display/\nesp3d_theme_palettes.h 至 main/display/\nesp3d_lang_packs.h 至 main/display/\nesp3d_sound_defaults.h 至 main/modules/buzzer/\nui_resources_manifest_*.json"]

    A --> B --> C --> D --> E --> F --> F2 --> G --> H --> I
```

#### 輸出

| 輸出檔案 | 目的地 | 消費者 |
|-------------|-------------|----------|
| `ui_resources_{mem}MB_{transport}_{fw}.bin` | `build/<variant>/` | 燒錄器 |
| `esp3d_ui_offsets.h` | `build/<variant>/` + `main/display/` | 韌體 C++（影像／字型 ID、X-macros） |
| `esp3d_theme_palettes.h` | `build/<variant>/` + `main/display/` | 韌體 C++（備援調色盤數值） |
| `esp3d_lang_packs.h` | `build/<variant>/` + `main/display/` | 韌體 C++（語言槽 ID） |
| `esp3d_sound_defaults.h` | `build/<variant>/` + `main/modules/buzzer/` | 韌體 C++（聲音 blob ID、內建備援聲音） |
| `ui_resources_manifest_*.json` | `build/<variant>/` | `generate_single_resource.py`、`package_user_resources_kit.py` |

#### 運作模式

| 模式 | 條件 | 行為 |
|------|-----------|----------|
| **一般建置** | 有提供 `--partition-csv`（此時 `--build-name` 為必填） | 強制執行分割區大小上限；字型會取得大小相同的補齊槽位，以吸收所有剩餘空間；二進位檔會補齊至完整分割區大小，並以建置結尾資料（build trailer）收尾 |
| **大小估算** | 未提供 `--partition-csv` | 不強制執行大小上限；字型緊密打包；會計算結尾資料的大小；列印緊密符合的大小與建議大小（+10%／8 KB，捨入至 4 KB） |

#### 建置尾部 (a14)

分割區二進位檔的最後 96 位元組會標識它所屬的確切建置：`'ESPB'` 魔術值（4 位元組）、建置名稱（60 位元組，以 null 填補）、韌體版本（32 位元組，以 null 填補）。建置名稱就是透過 `--build-name` 傳入的安裝程式變體名稱（各開發板的 `build_scripts/common.py` 會傳入 `build_config_name()`，例如 `ESP32_PIBOT_CNC_PENDANT_V1_8MB_serial_grbl`）。版本則是從 `main/core/includes/esp3d_version.h` 讀取的 `ESP3D_X_VERSION`（`read_fw_version()`）。所需的空間取自字型配置槽的預留空間，因此版面配置中的其他內容都不會變動。`esp3d_ui_offsets.h` 會取得 `#define RESOURCES_BUILD_NAME "<build name>"`。

標頭中的變體鍵無法區分開發板、解析度或發布版本；尾部才可以。使用 SD 卡更新時，韌體要求檔案大小必須正好等於分割區大小，且其尾部的名稱與版本必須符合 `RESOURCES_BUILD_NAME` 與 `ESP3D_X_VERSION`；否則韌體將拒絕更新，並把檔案重新命名為 `ui_resources.bad`（`main/modules/update/esp3d_update_service.cpp` 中的 `executeResourcesUpdate()`）。此版面配置也在 `build_ui_resources_from_manifest.py`（獨立工具包腳本）中重複定義：請讓兩者保持同步。

#### CLI 使用方式

```bash
# Normal build with partition size enforcement
python tools/build_scripts/generate_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal

# With board-level asset overrides
python tools/build_scripts/generate_resources.py \
    --variant 4mb_bt_fluidnc \
    --resolution res_320_240 \
    --partition-csv boards/pibot_pendant_v1_0/partitions_4mb.csv \
    --build-name <installer variant name> \
    --board-resources boards/pibot_pendant_v1_0/resources \
    --out build/4mb_bt_fluidnc/

# Estimate partition size for a new board (no CSV required)
python tools/build_scripts/generate_resources.py \
    --variant 8mb_serial_fluidnc \
    --resolution res_800_480

# List known variants
python tools/build_scripts/generate_resources.py --list-variants

# Dry run: show which images would be included without converting
python tools/build_scripts/generate_resources.py \
    --variant 8mb_wifi_grblhal --resolution res_480_320 --dry-run
```

### 3.3 `generate_user_resources.py` — SD 卡完整更新建置器

**檔案：** `tools/build_scripts/generate_user_resources.py`

**用途：** 產生用於 SD 卡配送的 `ui_resources.bin`，並在使用者提供的 PNG／字型／主題覆寫套用於儲存庫預設值之上。輸出檔案名稱正是韌體在 SD 卡根目錄所掃描的名稱。

#### 覆寫解析方式

對於每個資源，指令碼會先在 `--overrides` 中依檔案名稱比對；若找不到，則退回使用儲存庫的 `resources/` 目錄樹。字型覆寫可以是替代的 `.c`（lv_font_conv 輸出）或已序列化的 `.fnt` 資料區塊——會先嘗試以主檔名比對（`orbitron_14.fnt` 優先於 `orbitron_14.c`）。

```mermaid
flowchart LR
    OVR["--overrides/\n（使用者檔案）"]
    DEF["resources/\n（儲存庫預設值）"]

    OVR -->|"檔案名稱相符"| PICK["使用覆寫"]
    OVR -->|"無相符項目"| DEF
    DEF --> PICK2["使用儲存庫預設值"]
```

#### 覆寫類型

| 資產類型 | 覆寫格式 | 查詢鍵 |
|------------|----------------|------------|
| 圖片 | `.png` | 來自 `ImageConfig` 的 `source_file` |
| 字型 | `.fnt`（已序列化的資料區塊） | `<stem>.fnt` — 優先嘗試 |
| 字型 | `.c`（lv_font_conv） | 來自 `FontConfig` 的 `source_file` |
| 主題 | `esp3dtheme.ini` | 固定檔名；部分覆寫會合併到預設值上 |
| 語言 | `*.lng` | 依目標 slot 編號比對 |
| 音效 | `esp3dsound.ini` | 固定檔名；部分覆寫會合併到 `resources/sounds/sounds_default.ini` 上 |

#### 與 `generate_resources.py` 的主要差異

| 項目 | `generate_resources.py` | `generate_user_resources.py` |
|--------|------------------------|------------------------------|
| 來源解析 | 僅 `resources/` 目錄樹 | 先 `--overrides/`，再 `resources/` |
| 分割區大小 | 來自 `--partition-csv`（必填） | 來自 `--partition-csv`（必填） |
| 建置名稱 | `--build-name`（與 `--partition-csv` 併用時為必填） | `--build-name`（必填）：燒錄至裝置上的變體版本 |
| 輸出名稱 | `ui_resources_{mem}MB_{transport}_{fw}.bin` | 一律為 `ui_resources.bin` |
| C 標頭檔 | 會產生並複製到 `main/display/` | 不會產生 |
| JSON 資訊清單 | 會產生 | 不會產生 |
| 開發板覆寫 | `--board-resources` 旗標 | 不適用（由使用者的 `--overrides` 擔任此角色） |

#### `symbol_name(name)` 輔助函式

```python
def symbol_name(name: str) -> str:
    return name.upper()
```

會將資源名稱（例如 `"ok_b"`）轉換為 `"OK_B"`。`generate_resources.py` 中也有相同版本的輔助函式；此處的複本用於使用者建置時的詳細輸出標籤。

#### CLI 用法

```bash
# Rebuild stock binary for a variant (no overrides)
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --out ui_resources.bin

# With custom icons and a custom font
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --overrides ~/my_icons/ \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --out ui_resources.bin

# Dry run: show which files are overridden before converting
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --overrides ~/my_icons/ --dry-run
```

### 3.4 `generate_single_resource.py` — 單一 Slot 修補程式

**檔案：** `tools/build_scripts/generate_single_resource.py`

**用途：** 為 `/esp3dres/` SD 卡機制產生單一資源的修補檔案。不需要重新燒錄整個分割區 —— 韌體只會針對分割區目錄驗證該修補檔，並就地只寫入有變動的那個 slot。

#### 子指令

| 指令 | 輸出 | SD 卡路徑 | 韌體動作 |
|---------|--------|--------------|-----------------|
| `list` | 主控台清單 | — | — |
| `image` | 含 `ESPI` 標頭的 `<name>.bin` | `/esp3dres/<name>.bin` | 驗證 ID 與大小、寫入像素資料、重新命名為 `.ok`/`.bad` |
| `font` | 含 `ESPF` 標頭的 `<name>.fnt` | `/esp3dres/<name>.fnt` | 驗證 ID 與資料區塊大小是否符合 slot_size、寫入資料區塊、重新命名為 `.ok`/`.bad` |

#### 修補檔標頭

**圖片修補檔標頭（`ESPI`，20 位元組，小端序）：**

| 欄位 | 型別 | 說明 |
|-------|------|-------------|
| magic | `4s` | `b'ESPI'` |
| id | `u16` | 圖片名稱的 djb2 雜湊值 |
| cf | `u8` | LVGL 色彩格式位元組 |
| reserved | `u8` | 0 |
| w | `u16` | 寬度（像素） |
| h | `u16` | 高度（像素） |
| stride | `u16` | 每列跨距（位元組） |
| reserved2 | `u16` | 0 |
| data_size | `u32` | 像素資料的位元組數 |

**字型修補檔標頭（`ESPF`，12 位元組，小端序）：**

| 欄位 | 型別 | 說明 |
|-------|------|-------------|
| magic | `4s` | `b'ESPF'` |
| id | `u16` | 字型名稱的 djb2 雜湊值 |
| reserved | `u16` | 0 |
| data_size | `u32` | 字型資料區塊的位元組數 |

#### Slot 大小驗證

資訊清單中的 `slot_size` 是韌體在就地寫入時所能接受的最大資料區塊：

- **含 `slot_size` 的資訊清單**：`len(blob) <= slot_size` —— 允許任何大小的自訂字型，上限為預留的餘量。
- **不含 `slot_size` 的舊資訊清單**：`len(blob) == data_size` 必須完全相等 —— 該分割區建置時未預留任何餘量。

#### CLI 用法

```bash
# List available resources in a manifest
python tools/build_scripts/generate_single_resource.py list \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json

# Generate an image patch
python tools/build_scripts/generate_single_resource.py image \
    --name wifi_client \
    --png ~/my_wifi.png \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json \
    --out wifi_client.bin

# Generate a font patch from a lv_font_conv .c file
python tools/build_scripts/generate_single_resource.py font \
    --name medium_font \
    --font ~/orbitron_14_custom.c \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json

# Generate a font patch from a pre-serialized .fnt blob
python tools/build_scripts/generate_single_resource.py font \
    --name medium_font \
    --font ~/orbitron_14.fnt \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json
```

### 3.5 `build_ui_resources_from_manifest.py` — 獨立的 Manifest 建置工具

**檔案:** `tools/build_scripts/build_ui_resources_from_manifest.py`

**用途:** 完全由韌體建置時所產生的 JSON manifest 驅動、與 repo 無關的分割區建置工具。**不會**匯入 `resources_config.py`。設計為可作為 `ui_resources_kit/` 的一部分進行散布 — 使用者不需要複製 repo。

#### 設計原則

- **無群組邏輯**:manifest 已完整編碼某一次特定建置的、已完全解析的資產清單。
- **寫入前的健全性檢查**:PNG 尺寸會依 manifest 的預期值進行驗證(需要 Pillow);字型的 bpp 會在序列化前驗證。任何不符都會以清楚的錯誤訊息中止。
- **依實際 blob 重新計算版面配置**:與 `generate_resources.py` 相同的演算法(緊密圖片打包、等距補齊的字型槽位),因此在沒有 override 的情況下執行,會產生位元組完全相同的分割區。
- **部分覆寫**:只提供您要變更的檔案;其餘的會從 `--overrides` 沿用到 `--defaults`。

#### 來源解析順序

```mermaid
flowchart LR
    A["資訊清單項目\n(source_file)"]
    OV1["--overrides/stem.fnt\n(預先序列化的字型二進位資料)"]
    OV2["--overrides/source_file\n(替代的 .c 或 .png)"]
    DEF["--defaults/source_file\n(套件預設值)"]

    A -->|"字型：先嘗試 .fnt 主名稱"| OV1
    OV1 -->|"找不到"| OV2
    OV2 -->|"找不到"| DEF
    A -->|"影像：直接使用檔案名稱"| OV2
```

#### CLI 使用方式

```bash
# Full rebuild with custom overrides
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --overrides my_custom_files/ \
    --out ui_resources.bin

# Validate sources and print plan without writing
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --dry-run

# Point at an external LVGLImage.py when running outside the repo
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --lvgl-image-script /path/to/LVGLImage.py \
    --out ui_resources.bin
```

### 3.6 `package_user_resources_kit.py` — Kit 封裝器

**檔案：** `tools/build_scripts/package_user_resources_kit.py`

**用途：** 從已完成的建置結果，組裝出可獨立運作的散佈資料夾。當 `generate_resources.py` 成功後，會由 `build_mgr.py` 自動呼叫。

#### Kit 內容

```
ui_resources_kit/
├── ui_resources_manifest_*.json          <- from generate_resources.py
├── build_ui_resources_from_manifest.py   <- standalone builder
├── generate_single_resource.py           <- slot patcher
├── lv_font_c_parser.py                   <- font .c parser
├── font_blob.py                          <- font blob serializer
├── theme_palettes.py                     <- palette helpers
├── lang_packs.py                         <- language pack helpers
├── sound_defs.py                         <- sound definitions helpers
├── LVGLImage.py                          <- LVGL image converter
├── ttf_to_fnt.py                         <- TTF to .fnt converter
├── font_c_to_fnt.py                      <- .c to .fnt converter
├── image_c_to_bin.py                     <- .c to .bin converter
├── requirements_font_tools.txt           <- deps for font converters
├── README.md                             <- built from docs/user documentation/ui_resources_customization.md
├── LICENSES/                             <- GPL-3.0.txt, MIT-Feather.txt, OFL-1.1-Orbitron.txt, MIT-LVGL.txt
└── defaults/
    ├── ok_b.png, back_b.png, ...         <- all default PNGs for this variant
    ├── orbitron_10.c, ...                <- all default font .c files
    ├── themes_default.ini                <- default (or board-baked) theme palettes
    ├── sounds_default.ini                <- default (or board-baked) sounds
    ├── en.lng, ...                       <- default language packs (if any)
    └── Orbitron-*.ttf, FontAwesome*.ttf  <- source TTFs (discovered from .c Opts: comments)
```

工具包會寫入到 `installer/<variant>/ui_resources_kit/`。自 a14 起：

- 會先清空 `defaults/`，因此先前打包殘留的檔案（從該變體移除的圖片、被移動的授權檔案）不會被發布出去。
- 工具包所散布的所有內容之授權條款都放在 `LICENSES/`（Orbitron 的 OFL 授權文字已從 `defaults/` 移到該處）。
- Manifest 必須帶有 `build_name` 與 `fw_version`（由 `generate_resources.py --build-name` 寫入），否則打包會中止。`build_ui_resources_from_manifest.py` 也會拒絕這種舊的 manifest，因為其輸出會被韌體拒絕。
- 打包程式會從 `cmake/postbuild.cmake` 所寫入的 `installer/<variant>/features/<OPTION>.tag` 檔案讀取建置的 CMake OPTION。若沒有 `TFT_UI_SERVICE`，就不會打包任何工具包（沒有螢幕資源）。

#### 工具包 README

`build_readme()` 會從使用者文件 `ui_resources_customization.md`，製作該工具包變體專屬的 README：

- 一個頁首，包含韌體變體與版本、目標 CNC 韌體、CNC 連線方式、快閃記憶體大小、螢幕解析度、語言包，以及在 feature tag 存在時，SD 卡槽／觸控螢幕／蜂鳴器（有／無）。
- 一則警告，說明此工具包只適用於該變體與該韌體版本（否則檔案會被改名為 `ui_resources.bad`），以及在没有 `SD_CARD_SERVICE` 時，說明吊掛盒（pendant）無法自行套用該檔案。
- 使用者文件中的標記：`<!-- kit:remove -->` 區塊會被捨棄；`<!-- kit:images -->` 區塊會被該變體的圖片與字型表格取代（圖片說明取自文件本身的表格；開發板覆寫處會被標記出來）；`<!-- kit:requires OPTION -->` 區塊只有在該 CMake OPTION 為 ON 時才會保留（當 feature 未知時則全部保留）。
- 一個致謝與授權章節（Font Awesome、Feather、Orbitron、LVGL、GPL-3.0 授權下的 ESP3D-X）。

#### 開發板覆寫烘焙

當建置使用了 `--board-resources` 時，開發板的主題覆寫層會被**合併進** `defaults/themes_default.ini`，而不是以獨立的覆寫圖層發布，這樣使用者就會把開發板所帶的外觀視為自己的基準。開發板的 `sounds/esp3dsound.ini` 也會以同樣方式烘焙進 `defaults/sounds_default.ini`；而工具包自己的 `esp3dsound.ini` 位置（在 `overrides/`）則留給終端使用者。

```mermaid
flowchart TD
    A["已執行 generate_resources.py\n並加上 --board-resources"]
    B{開發板的 themes/esp3dtheme.ini\n存在嗎？}
    C["load_default_palettes + apply_overrides\nformat_theme_ini() 寫入內建的\ndefaults/themes_default.ini"]
    D["shutil.copy2 將 repo 的 themes_default.ini\n複製到 defaults/themes_default.ini"]
    E["最終使用者的 esp3dtheme.ini\n= 僅含其自訂內容"]

    A --> B
    B -->|是| C --> E
    B -->|否| D --> E
```

#### TTF 探索

封裝程式會檢視每個預設字型 `.c` 檔案的 `Opts:` 註解(透過 `font_opts.py`),以找出使用了哪些來源 TTF/WOFF 檔案,然後將這些檔案從 `resources/fonts/ttf/` 或 LVGL 的內建字型目錄複製到 `defaults/`。這讓套組使用者能以不同大小重新產生任何字型,或合併圖示字型,而無需重新提供套組已包含的檔案。

#### CLI 用法

```bash
python tools/build_scripts/package_user_resources_kit.py \
    --variant 8mb_wifi_grblhal \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json \
    --out installer/8mb_wifi_grblhal/ui_resources_kit
```

---

## 4. 分割區二進位格式

`ui_resources` 分割區使用自訂的二進位格式，由 `esp3d_resources_init()` 在韌體啟動時讀取。所有整數皆為**小端序（little-endian）**。

### 配置總覽

```
Offset 0:
  [0..3]   'ESP3' magic (4 bytes)
  [4..15]  variant_key (12 bytes, ASCII null-padded)

Offset 16 — Directory Header (8 bytes):
  [16..17] num_images (u16)
  [18..19] num_fonts  (u16)  — includes fonts + lang slots + palettes + sounds
  [20..23] data_section_offset (u32)

Offset 24 — Image Directory (N x 20 bytes each)
After images — Font Directory (M x 16 bytes each)
  (covers font blobs, language slots, palette slots, and the sounds slot)

Padding to 4-byte boundary.

Offset data_section_offset — Data Section:
  · Image pixel blobs   (tightly packed, each 4-byte aligned)
  · Font FNT1 blobs     (equal padded slots)
  · Language pack blobs (fixed LANG_SLOT_SIZE slots x 3)
  · Theme palette blobs (fixed slots x 4 themes)
  · Sounds blob        (one fixed SOUNDS_SLOT_SIZE slot)
  · zero padding up to partition_size - 96

Last 96 bytes — Build trailer (normal build):
  'ESPB' magic (4) + build_name (60) + fw_version (32), null-padded
```

### 圖片目錄項目（20 位元組）

| 偏移 | 欄位 | 類型 | 說明 |
|--------|-------|------|-------------|
| 0 | `id` | `u16` | 圖片名稱的 djb2 雜湊值 |
| 2 | `cf` | `u8` | LVGL 色彩格式位元組 |
| 3 | `reserved` | `u8` | — |
| 4 | `w` | `u16` | 寬度（像素） |
| 6 | `h` | `u16` | 高度（像素） |
| 8 | `stride` | `u16` | 每列的位元組跨距 |
| 10 | `reserved2` | `u16` | — |
| 12 | `data_offset` | `u32` | 相對於 `data_section_offset` 的偏移 |
| 16 | `data_size` | `u32` | 像素資料大小（位元組） |

結構格式：`<HBBHHHHII`

### 字型／調色盤／語言目錄項目（16 位元組）

| 偏移 | 欄位 | 類型 | 說明 |
|--------|-------|------|-------------|
| 0 | `id` | `u16` | 插槽名稱的 djb2 雜湊值 |
| 2 | `reserved` | `u16` | — |
| 4 | `data_offset` | `u32` | 相對於 `data_section_offset` 的偏移 |
| 8 | `data_size` | `u32` | 實際二進位區塊大小（必須 <= `slot_size`） |
| 12 | `slot_size` | `u32` | 為此插槽保留的總位元組數 |

結構格式：`<HHIII`

### 字型目錄中的插槽類型

| 名稱 | 內容 | 大小原則 |
|------|---------|-------------|
| `small_font`、`medium_font`、`large_font` | FNT1 字型二進位區塊 | 大小相同的填補插槽，吸收圖片、lang 與調色盤之後剩餘的所有空間 |
| `lang1`、`lang2`、`lang3` | 語言包二進位區塊或空白 | 各自固定為 `LANG_SLOT_SIZE`——即使沒有 `.lng` 來源也一律保留 |
| `theme1`、`theme2`、`theme3`、`theme4` | 主題調色盤二進位區塊 | 各自固定為 `align4(PALETTE_BLOB_SIZE + THEME_NAME_SIZE)` |
| `sounds` | 所有 UI 音效事件的音效定義（`sound_defs.build_sound_blob()`） | 單一固定的 `SOUNDS_SLOT_SIZE` 插槽（1640 位元組），其大小足以容納 `SLOT_EVENTS_MAX` = 24 個事件、每個事件最多 `MAX_NOTES` = 16 個音符，因此之後韌體新增的事件也能放得下，無需重新打包 |

---

## 5. 資源群組系統

群組決定哪些資源會被封裝進某個韌體建置變體。變體字串（`<mem>mb_<transport>_<fw>`）會完整決定啟用的群組集合。

```mermaid
graph TD
    GS["一律包含：\n共用、聲音、燈光、模擬"]

    FW{"韌體目標"}
    FW -->|"fluidnc"| GF["+ fluidnc + cnc"]
    FW -->|"grblhal"| GG["+ grblhal + cnc"]
    FW -->|"grbl"| GR["+ grbl + cnc"]

    TR{"傳輸"}
    TR -->|"wifi"| TW["+ wifi"]
    TR -->|"bt / bt_serial / bt_ble"| TB["+ bt"]
    TR -->|"serial"| TS["（未加入傳輸群組）"]

    GS --> MERGE["active_groups(fw, transport)"]
    GF --> MERGE
    TW --> MERGE
    MERGE --> RESULT["最終群組集合\n→ 已篩選的 IMAGES + FONTS"]
```

### 群組定義

| 群組 | 何時納入 | 備註 |
|-------|--------------|-------|
| `shared` | 一律 | 一般 UI 元素（按鈕、圖示、導覽） |
| `cnc` | 任何 CNC 韌體 | CNC 專屬狀態圖示、jog、警報、測針 |
| `fluidnc` | `fw == "fluidnc"` | FluidNC 圖示；FluidNC 專屬圖示 |
| `grblhal` | `fw == "grblhal"` | grblHAL 圖示；唯讀狀態圖示 |
| `grbl` | `fw == "grbl"` | GRBL 舊版圖示 |
| `wifi` | 傳輸方式為 `wifi` | WiFi 狀態、掃描與 telnet 連線圖示 |
| `bt` | 傳輸方式為任何 BT 類型 | Bluetooth 經典與 BLE 圖示 |
| `sound` | 一律 | 無條件建置；韌體透過 `#ifdef BUZZER_SERVICE` 控制開關 |
| `light` | 一律 | 無條件建置；韌體透過 `#ifdef TFT_BRIGHTNESS_CONTROL` 控制開關 |
| `emulation` | 一律 | 無條件建置；韌體透過 `#ifdef EMULATE_INPUT_HARDWARE` 控制開關 |

---

## 6. 資源 ID 系統

每個圖片與字型在執行階段都由其名稱經 djb2 雜湊演算法所產生的穩定 16 位元 ID 來識別。韌體透過 ID 解析資源——分割區的位置與大小是在開機時從目錄讀取，而非編譯在韌體裡。

```python
def djb2_id(name: str) -> int:
    """Stable uint16_t ID from lowercase djb2 hash of the asset name."""
    h = 5381
    for c in name.lower():
        h = ((h << 5) + h) + ord(c)
    return h & 0xFFFF
```

### ID 碰撞預防

`check_id_collisions()` 在 `generate_resources.py` 中分別針對圖片以及字型／調色盤／語言執行檢查。任何碰撞都會中止建置，並顯示明確的錯誤訊息，指出兩個碰撞的字串。碰撞可透過重新命名其中一個素材來避免。

### Variant Key 格式

12 位元組的 variant key 會嵌入分割區二進位檔的標頭中，並以 `RESOURCES_VARIANT` 的形式輸出到 `esp3d_ui_offsets.h`。韌體在開機時會檢查此值，以偵測分割區是否為其他韌體變體所建置。

| 條件 | Key 格式 | 範例 |
|-----------|-----------|---------|
| `transport_fw` 可放入 12 位元組 | 原樣使用 | `wifi_grblhal` |
| `transport_fw` 超過 12 位元組 | 前 8 個字元 + djb2(full) 的 4 位十六進位數字 | `bt_seria3f2a` |

雜湊後綴可避免兩個共用相同 8 字元前綴的完整字串得到相同的 key。

---

## 7. 開發板覆寫系統

個別開發板可以提供自己的素材檔案（自訂 logo、開發板專屬圖示、不同字型），而不必修改共用的 `resources/` 目錄樹。覆寫路徑是隱含地依解析範圍區隔，因此 FluidNC 子資料夾中的 `logo.png` 覆寫不會影響 grblHAL 子資料夾。

### 路徑解析

```mermaid
flowchart LR
    BR["boards/board/resources/"]
    RES["resources/resolution/"]
    FONTSDEF["resources/fonts/resolution/"]

    BR -->|"resolution/subdir/file.png\n（與 repo 相同的相對路徑）"| PICK
    RES -->|"若 board_root 中不存在則使用備用值"| PICK
    PICK["resolve_board_source():\n若存在則以 board 路徑優先"]

    BR -->|"fonts/resolution/font.c"| PICKF
    FONTSDEF -->|"備用"| PICKF
    PICKF["字型路徑解析"]

    BR -->|"themes/esp3dtheme.ini\n（部分覆寫）"| PICKT
    THEMES["resources/themes/themes_default.ini\n（基礎調色盤）"]
    THEMES --> PICKT
    PICKT["apply_overrides():\n將部分 ini 合併至基礎預設值"]
```

### 覆寫路徑範圍界定

傳遞給 `resolve_board_source()` 的 `rel_path` 包含了 resolution 與 subdir 兩個部分：

```
<resolution>/<resource_subdir>/<source_file>
e.g.  res_320_240/logo_fluidnc/logo.png
```

因此 `boards/pibot_pendant_v1_0/resources/res_320_240/logo_fluidnc/logo.png` 只會在 320×240 解析度下、且只針對 FluidNC 子目錄，覆寫 FluidNC 的 logo。其他任何變體或解析度都不會受到影響。

### CLI 旗標

```bash
--board-resources boards/<board>/resources
```

如果該目錄不存在，這個旗標會被默默忽略，建置會以儲存庫的預設值繼續進行（並印出警告）。開發板的 `build_scripts/common.py` 只有在確認目錄存在時，才會傳遞這個旗標。

---

## 8. 資料流：建置管線

```mermaid
sequenceDiagram
    participant BM as build_mgr.py
    participant GR as generate_resources.py
    participant RC as resources_config.py
    participant LVGL as LVGLImage.py
    participant Font as lv_font_c_parser + font_blob
    participant Theme as theme_palettes.py
    participant Lang as lang_packs.py
    participant PKG as package_user_resources_kit.py
    participant FW as main/display/

    BM->>GR: --variant 8mb_wifi_grblhal --resolution res_480_320 ...
    GR->>RC: active_groups("grblhal", "wifi")
    RC-->>GR: {shared, cnc, grblhal, wifi, sound, light, emulation}
    GR->>GR: 依群組篩選 IMAGES + FONTS
    loop 每個 PNG
        GR->>LVGL: convert_png_to_bin(png, "I4", tmp/)
        LVGL-->>GR: 含 12 位元組標頭的原始 BIN 位元組
        GR->>GR: 移除標頭以取得 pixel_data
    end
    loop 每個字型 .c
        GR->>Font: parse_font_c_file(text)
        Font-->>GR: 解析後的字型物件
        GR->>Font: build_font_blob(parsed)
        Font-->>GR: FNT1 位元組
    end
    GR->>Theme: load_default_palettes(themes_default.ini)
    Theme-->>GR: 4 個調色盤符記字典
    GR->>Lang: load_lang_packs(resources/lang/)
    Lang-->>GR: 3 個語言槽二進位區塊或留空
    GR->>GR: 檢查 ID 衝突（圖片，接著是字型＋語言＋調色盤）
    GR->>GR: 階段 3：計算版面配置
    GR->>GR: 階段 4：組裝二進位檔
    GR-->>BM: 已寫入 ui_resources_*.bin
    GR->>FW: esp3d_ui_offsets.h（複製）
    GR->>FW: esp3d_theme_palettes.h（複製）
    GR->>FW: esp3d_lang_packs.h（複製）
    GR-->>BM: 已寫入 ui_resources_manifest_*.json
    BM->>PKG: --manifest ... --out installer/.../ui_resources_kit
    PKG->>PKG: 將預設資源複製到 kit/defaults/
    PKG->>PKG: 將建置腳本複製到 kit/
    PKG-->>BM: ui_resources_kit/ 已組裝
```

## 9. 資料流：SD 更新機制

三條彼此獨立的更新路徑，各自涵蓋不同的範圍與深度取捨。它們全部由韌體在開機時自動套用——除了把檔案放到 SD 卡上之外，不需要任何使用者操作。

```mermaid
flowchart TD
    subgraph U1["透過 generate_user_resources.py 進行完整分割區更新"]
        A1["generate_user_resources.py\n使用 --overrides 資料夾"]
        A2["ui_resources.bin"]
        A3["SD 卡根目錄 /"]
        A4["韌體：ESP3DUpdateService\n檢查建置結尾標記\n寫入整個分割區後重新開機"]
        A1 --> A2 --> A3 --> A4
    end

    subgraph U2["透過 kit 進行完整分割區更新（不需要儲存庫）"]
        B1["build_ui_resources_from_manifest.py\n--defaults kit/defaults/ --overrides ..."]
        B2["ui_resources.bin"]
        B3["SD 卡根目錄 /"]
        B4["相同的韌體偵測路徑"]
        B1 --> B2 --> B3 --> B4
    end

    subgraph U3["單一插槽修補"]
        C1["generate_single_resource.py\nimage 或 font 子命令"]
        C2["*.bin 或 *.fnt 修補檔案"]
        C3["SD 卡 /esp3dres/"]
        C4["韌體：驗證 ID 與大小\n就地寫入插槽\n重新命名為 .ok 或 .bad"]
        C1 --> C2 --> C3 --> C4
    end

    subgraph U4["僅主題更新"]
        D1["esp3dtheme.ini\n（部分權杖覆寫）"]
        D2["SD 卡根目錄 /"]
        D3["韌體：將權杖合併\n至分割區中的調色盤插槽"]
        D1 --> D2 --> D3
    end
```

### 更新路徑比較

| 路徑 | 範圍 | 需要 Repo | 二進位格式 | 驗證 |
|------|-------|---------------|---------------|------------|
| `generate_user_resources.py` | 整個分割區 | 是 | 完整分割區二進位檔 | 分割區大小檢查；韌體檢查建置結尾資料 |
| `build_ui_resources_from_manifest.py` | 整個分割區 | 否（僅 kit） | 完整分割區二進位檔 | 尺寸 + bpp + 大小檢查；韌體檢查建置結尾資料 |
| `generate_single_resource.py` | 單一插槽 | 僅 manifest | `ESPI`/`ESPF` 修補檔案 | ID + slot_size 檢查 |
| SD 上的 `esp3dtheme.ini` | 僅調色盤插槽 | 否 | INI 文字檔 | Token 索引鍵驗證 |
| SD 上的 `esp3dsound.ini` | 僅音效插槽 | 否 | INI 文字檔 | 事件名稱與上限檢查 |

音效更新（`/esp3dsound.ini`）的說明請參見 [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) 與 [buzzer.md](buzzer.md)。

---

## 10. 分割區配置演算法

此配置演算法在 `generate_resources.py`、`generate_user_resources.py` 與 `build_ui_resources_from_manifest.py` 之間**完全相同**。這確保了未使用任何覆寫（no-overrides）的使用者建置，會產生與韌體建置輸出位元組完全相同的分割區。

```mermaid
flowchart TD
    A["data_pos = 0"]
    B["影像：指派 data_offset = data_pos\n推進 data_pos = align4(data_pos + pixel_data_size)"]
    C["palette_total = N_palettes x align4(PALETTE_BLOB_SIZE + THEME_NAME_SIZE)"]
    D["lang_total = LANG_SLOT_COUNT x LANG_SLOT_SIZE"]
    E{"有字型嗎？"}
    F["avail_for_fonts =\n  partition_size - data_section_offset\n  - data_pos - palette_total - lang_total\nslot_size = (avail / n_fonts) 無條件捨棄至 4 位元組\n夾限：slot_size >= max(align4(各字型 blob 大小))"]
    G["字型：指派 data_offset = data_pos\n推進 data_pos += slot_size（每個字型）"]
    H["語言槽：指派 data_offset = data_pos\n推進 data_pos += LANG_SLOT_SIZE（每個槽）"]
    I["調色盤槽：指派 data_offset = data_pos\n推進 data_pos += palette_slot_size（每個主題）"]

    A --> B --> C --> D --> E
    E -->|"是"| F --> G --> H --> I
    E -->|"否"| H --> I
```

### 設計理由

| 元素 | 尺寸配置策略 | 原因 |
|---------|----------------|--------|
| 圖片 | 緊密排列 | 大小可由像素尺寸＋格式精確決定；覆寫值必定吻合 |
| 字型 | 等距且含填充量的配置槽，吸收所有剩餘空間 | 自訂字型資料區塊很少與原始位元組大小完全相同；預留空間可讓 SD 上的字型就地更新而無需重新打包 |
| 語言配置槽 | 固定 `LANG_SLOT_SIZE`，在字型切割前先行保留 | 避免字型槽的切割侵蝕語言更新所需的空間 |
| 調色盤配置槽 | 固定 `PALETTE_BLOB_SIZE + THEME_NAME_SIZE` | 額外的位元組可讓後續 SD 上的 `esp3dtheme.ini` 更新就地新增顯示名稱，而無需重新打包 |

**退化情況：**若分割區緊迫到 `slot_size < max(font_blob_sizes)`，該配置槽會被壓縮至所需的最小值，並印出 `TIGHT (no headroom)` 警告。此時只要 SD 字型更新增加了 1 位元組，就需要透過 `generate_user_resources.py` 或 `build_ui_resources_from_manifest.py` 重新打包整個分割區。

---

## 11. 產生的 C 標頭檔

### `esp3d_ui_offsets.h`

包含穩定的圖片／字型 ID 與 X-macro。**不含原始位移或大小** — 這些資料存放在分割區目錄中，於開機時由 `esp3d_resources_init()` 讀取。會自動從 `build/<variant>/` 複製到 `main/display/`。

```c
// Variant key — firmware checks this against the partition header at boot.
#define RESOURCES_VARIANT "wifi_grblhal"

// Canonical icon size for this resolution (from generic_img dimensions).
#define RESOURCES_ICON_SIZE 48U

// Image IDs (stable djb2 hash — independent of partition layout).
#define IMG_ID_OK_B    0x3A2FU  // ok_b  48x48  LV_COLOR_FORMAT_I4
#define IMG_ID_BACK_B  0x1C10U  // back_b  48x48  LV_COLOR_FORMAT_I4
// ...

// X-macro — iterate all images:
// #define X(name, SYM, id)  ...
// ESP3D_IMAGES_LIST
// #undef X
#define ESP3D_IMAGES_LIST         \
    X(ok_b, OK_B, IMG_ID_OK_B)   \
    X(back_b, BACK_B, IMG_ID_BACK_B) \
    // ...

// Font IDs.
#define FONT_ID_SMALL_FONT  0x1B7EU
// ...

// X-macro — iterate all fonts:
#define ESP3D_FONTS_LIST                                      \
    XFONT(small_font, SMALL_FONT, FONT_ID_SMALL_FONT) \
    // ...
```

### `esp3d_theme_palettes.h`

編譯時內建的備用調色盤數值，用於分割區不存在或已損毀的情況。由與建置調色盤二進位資料時相同的 `themes_default.ini` 產生 —— 兩者永遠不會不一致。

```c
#define ESP3D_THEME_PALETTE_COUNT  4U
#define ESP3D_THEME_TOKEN_COUNT   26U

#define ESP3D_THEME_PALETTE_ID_THEME1  0x...U
// ...

// Brace initializer for ThemeTokens[4] — field order matches TOKEN_ORDER.
#define ESP3D_THEME_PALETTES_FALLBACK_INIT { \
    { 0xRRGGBBAA, /* ... 26 tokens */ },  /* theme1 */ \
    /* theme2, theme3, theme4 ... */       \
}
```

### `esp3d_sound_defaults.h`

會寫入 `build/<variant>/`，並複製到 `main/modules/buzzer/`。它與分割區二進位檔（blob）同樣由 `resources/sounds/sounds_default.ini` 產生，因此編譯進程式中的備援音效與該 blob 不會出現不一致。各音效槽位依 `sound_defs.EVENT_ORDER` 的順序輸出，而此順序必須與 `ESP3DSoundEvent` 列舉的順序一致。

```c
#define ESP3D_SOUND_BLOB_ID 0x...U
#define ESP3D_SOUND_EVENT_COUNT <N>U
#define ESP3D_SOUND_SLOT_EVENTS_MAX 24U

// ESP3DSoundSlot[ESP3D_SOUND_EVENT_COUNT], in ESP3DSoundEvent order:
// { note_count, reserved, { {freq_hz, duration_ms}, ... } }
#define ESP3D_SOUND_DEFAULTS_INIT { ... }
```

### `esp3d_lang_packs.h`

分割區字型目錄中三個語言插槽位置的 djb2 ID。

```c
#define ESP3D_LANG_SLOT_COUNT  3U
#define ESP3D_LANG_SLOT_SIZE   <N>U

#define ESP3D_LANG_SLOT_ID_LANG1  0x...U
#define ESP3D_LANG_SLOT_ID_LANG2  0x...U
#define ESP3D_LANG_SLOT_ID_LANG3  0x...U

#define ESP3D_LANG_SLOT_IDS_INIT { \
    ESP3D_LANG_SLOT_ID_LANG1,      \
    ESP3D_LANG_SLOT_ID_LANG2,      \
    ESP3D_LANG_SLOT_ID_LANG3       \
}
```

## 12. 使用參考

### 一般韌體建置（透過 `build_mgr.py` 自動執行）

```
idf.py build
  └─ board's build_scripts/common.py
       ├─ generate_resources.py   -> partition binary + C headers + manifest
       └─ package_user_resources_kit.py  -> distributable kit folder
```

### 透過 SD 卡自訂圖示／字型（需要 repo）

```bash
# Place replacement PNGs (same filename) in ~/my_icons/
python tools/build_scripts/generate_user_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_480_320 \
    --partition-csv boards/dlc32_max_lcd/partitions_8mb.csv \
    --overrides ~/my_icons/ \
    --build-name DLC32_MAX_LCD_8MB_wifi_grblhal \
    --out ui_resources.bin
# Copy ui_resources.bin to SD card root, insert, power on.
```

### 透過 Distributable Kit 自訂（不需要 repo）

```bash
# Unzip the ui_resources_kit for your board variant.
# Place replacement files in overrides/
python build_ui_resources_from_manifest.py \
    --manifest ui_resources_manifest_8MB_wifi_grblhal.json \
    --defaults defaults/ \
    --overrides overrides/ \
    --out ui_resources.bin
# Copy ui_resources.bin to SD card root, insert, power on.
```

### 修補單一圖示（不需完整重建）

```bash
python tools/build_scripts/generate_single_resource.py image \
    --name wifi_client \
    --png ~/my_wifi.png \
    --manifest build/8mb_wifi_grblhal/ui_resources_manifest_8MB_wifi_grblhal.json
# Copy wifi_client.bin to SD card /esp3dres/ — firmware patches slot on next boot.
```

### 為新開發板估算分割區大小

```bash
python tools/build_scripts/generate_resources.py \
    --variant 8mb_wifi_grblhal \
    --resolution res_800_480
# Output: "Recommended size: NNNN bytes (0xNNNN) — use in partitions_*.csv"
```

## 13. 相依性與關係

### 內部相依性（同一個 `tools/build_scripts/` 目錄）

| 模組 | 使用方 | 用途 |
|--------|---------|---------|
| `lv_font_c_parser.py` | `generate_resources.py`、`generate_user_resources.py`、`build_ui_resources_from_manifest.py`、`generate_single_resource.py` | 將 lv_font_conv 的 `.c` 輸出解析為結構化的字型物件 |
| `font_blob.py` | 與上述相同 | 將解析後的字型序列化為位置無關的 `FNT1` 二進位 blob |
| `theme_palettes.py` | `generate_resources.py`、`generate_user_resources.py`、`build_ui_resources_from_manifest.py`、`package_user_resources_kit.py` | 載入、套疊、序列化並格式化主題調色盤 |
| `lang_packs.py` | `generate_resources.py`、`generate_user_resources.py`、`build_ui_resources_from_manifest.py` | 載入並序列化語言包 `.lng` 檔案；定義 `LANG_SLOT_COUNT` / `LANG_SLOT_SIZE` |
| `sound_defs.py` | `generate_resources.py`、`generate_user_resources.py`、`build_ui_resources_from_manifest.py`、`package_user_resources_kit.py` | 載入 `sounds_default.ini`、套用部分的 `esp3dsound.ini`、檢查上限並組建音效 blob；定義 `EVENT_ORDER`、`MAX_NOTES`、`SLOT_EVENTS_MAX`、`SOUNDS_SLOT_SIZE` |
| `font_opts.py` | `package_user_resources_kit.py` | 解析 `.c` 檔案中的 `Opts:` 註解，以找出來源 TTF 檔案名稱供套件打包使用 |
| `build_mgr.py` | — | 將 `generate_resources.py` 與 `package_user_resources_kit.py` 作為建置步驟呼叫 |

### 外部相依性

| 工具 | 來源 | 所需用途 |
|------|--------|-------------|
| `LVGLImage.py` | `components/lvgl/scripts/` | PNG 轉 LVGL BIN（所有產生器都需要） |
| Pillow (Python) | `pip install Pillow` | 在 `build_ui_resources_from_manifest.py` 與 `generate_single_resource.py` 中驗證 PNG 尺寸 |
| `partitions_*.csv` | `boards/<board>/` | 供所有分割區產生器讀取的分割區大小配置 |

### 與韌體執行階段的關係

此模組產生的 C 標頭檔會由 UI 資源載入器以 `#include` 引入。分割區二進位檔在開機時由 `esp3d_resources_init()` 使用基於 ID 的目錄進行對應。

```mermaid
graph LR
    GR["generate_resources.py"]
    H1["esp3d_ui_offsets.h"]
    H2["esp3d_theme_palettes.h"]
    H3["esp3d_lang_packs.h"]
    BIN["ui_resources 快閃分割區"]
    RES["esp3d_resources.cpp\n(main/display/)"]
    UI["UIManager 與畫面\n(main/display/)"]

    GR -->|"發出"| H1
    GR -->|"發出"| H2
    GR -->|"發出"| H3
    GR -->|"寫入"| BIN

    H1 -->|"#include"| RES
    H2 -->|"#include"| RES
    H3 -->|"#include"| RES
    BIN -->|"開機時讀取 SPI 快閃\n依 ID 查詢目錄"| RES
    RES -->|"lv_img_dsc_t, lv_font_t,\n主題 token、語言字串"| UI
```

> **相關模組：**
> - [建置管理指令碼](tools_build_scripts_build_management.md) — 封裝此模組的 `build_mgr.py` 與 `validate_build_scripts.py`。
> - [工具資源產生](tools_resource_generation.md) — 套件內附的字型與圖片轉換程式（`ttf_to_fnt.py`、`font_c_to_fnt.py`、`image_c_to_bin.py`）。
> - [UI 框架與畫面](UI_Framework_and_Screens.md) — 在執行期讀取該分割區的 `esp3d_resources.cpp`。
> - [開發板支援套件](Board_Support_Packages.md) — 各開發板的 `build_scripts/common.py`，會呼叫此模組並提供 `--board-resources`。
