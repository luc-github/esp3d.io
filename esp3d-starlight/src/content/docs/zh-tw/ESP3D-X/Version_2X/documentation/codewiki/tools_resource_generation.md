---
title: "工具：資源產生"
---

# 工具：資源產生

提供給開發者使用的離線工具，用於產生、轉換與稽核韌體在執行階段所使用的
三類 UI 資源：**字型**、**圖片**與**語言包**。

這些指令碼在主机 PC 上執行，而非在 ESP32 上。它們會產出二進位產物，
這些產物會被燒錄到 `ui_resources` 分割區內，或透過 SD 卡更新流程部署，
該流程記錄於
[`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

---

## 模組總覽

```
tools/
├── fonts/                        # Font conversion tools
│   ├── font_c_to_fnt.py          # LVGL .c  → .fnt blob (cross-check path)
│   └── ttf_to_fnt.py             # TTF/OTF  → .fnt blob (primary authoring path)
├── images/                       # Image conversion tools
│   └── image_c_to_bin.py         # LVGL image .c → .bin (cross-check path)
├── images_converter/             # Snapshot diagnostic tools
│   ├── raw2png.py                # Single ESP32 .raw snapshot → PNG
│   └── raws2pngs.py              # Batch wrapper around raw2png.py
└── language_packs/               # Localisation tooling
    ├── audit_translations.py     # Detect unused / undefined translation IDs
    └── build_template.py         # Generate template.lng from *_defs.inc
```

三組工具、三類資產：

| 工具家族 | 資產類型 | 執行時期消費者 |
|--------|-----------|-----------------|
| `fonts/` | `.fnt` 二進位資料區塊 | `esp3d_resources.cpp` → LVGL 字型載入器 |
| `images/` + `images_converter/` | `.bin` 影像 / PNG 快照 | UI 圖示；螢幕快照除錯 |
| `language_packs/` | `.lng` / `template.lng` | `ESP3DTranslationService` |

---

## 架構

```mermaid
graph TD
    subgraph Host["主機電腦工具（tools_resource_generation）"]
        subgraph FT["fonts/"]
            ttf_to_fnt["ttf_to_fnt.py\n（FreeType + fontTools）"]
            font_c_to_fnt["font_c_to_fnt.py\n（lv_font_conv 交叉驗證）"]
        end
        subgraph IMG["images/"]
            img_c_to_bin["image_c_to_bin.py\n（LVGL .c → .bin）"]
        end
        subgraph IC["images_converter/"]
            raw2png["raw2png.py\n（ESP32 快照 → PNG）"]
            raws2pngs["raws2pngs.py\n（批次包裝程式）"]
        end
        subgraph LP["language_packs/"]
            build_template["build_template.py\n（→ template.lng）"]
            audit_translations["audit_translations.py\n（程式碼庫稽核）"]
        end
    end

    subgraph BS["tools/build_scripts（同層模組）"]
        lv_font_c_parser["lv_font_c_parser.py"]
        font_blob["font_blob.py"]
        generate_resources["generate_resources.py\n（主流程）"]
        pkg_kit["package_user_resources_kit.py"]
    end

    subgraph SRC["來源素材"]
        TTF["TTF / OTF / WOFF\n字型檔"]
        LV_C_FONT["lv_font_conv .c\n字型檔"]
        LV_C_IMG["LVGL 圖片 .c\n檔"]
        RAW_FILES["ESP32 .raw\n快照檔"]
        DEFS_INC["*_defs.inc\n翻譯巨集"]
        SRC_CODE["C++ 原始碼檔\n（ESP3DLabel:: 的使用）"]
    end

    subgraph FW["韌體 / 分割區"]
        FNT_BLOB[".fnt blob\n（ui_resources 分割區）"]
        BIN_BLOB[".bin 映像檔 blob"]
        LNG_TEMPLATE["template.lng\n（隨套件附贈）"]
        LNG_PACK[".lng 語言包\n（SD 卡／快閃記憶體）"]
        PNG_OUT["PNG 圖片\n（除錯檢視）"]
    end

    TTF --> ttf_to_fnt
    LV_C_FONT --> font_c_to_fnt
    LV_C_FONT --> lv_font_c_parser

    lv_font_c_parser --> font_c_to_fnt
    lv_font_c_parser --> ttf_to_fnt
    font_blob --> font_c_to_fnt
    font_blob --> ttf_to_fnt

    font_c_to_fnt --> FNT_BLOB
    ttf_to_fnt --> FNT_BLOB
    FNT_BLOB --> generate_resources

    LV_C_IMG --> img_c_to_bin
    img_c_to_bin --> BIN_BLOB

    RAW_FILES --> raw2png
    raw2png --> PNG_OUT
    raws2pngs --> raw2png

    DEFS_INC --> build_template
    DEFS_INC --> audit_translations
    SRC_CODE --> audit_translations
    build_template --> LNG_TEMPLATE
    LNG_TEMPLATE --> LNG_PACK

    pkg_kit --> LNG_TEMPLATE
```

---

## 元件分組

### 1. 字型工具 (`tools/fonts/`)

產出 `.fnt` 二進位資料區塊，這些資料區塊會註冊到 `ui_resources`
分割區，並在執行時期由 `esp3d_resources.cpp` 載入。
資料區塊格式規格請見 [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)，
端到端工作流程請見 [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)。

兩項工具透過 [tools_build_scripts.md](tools_build_scripts.md) 中的共用函式庫配對，
使用相同的輸出格式：

| 共用函式庫 | 角色 |
|------------|------|
| `lv_font_c_parser.py` | 將 `lv_font_conv` 產生的 `.c` 檔案解析為 `ParsedFont` 結構 |
| `font_blob.py` | 將 `ParsedFont` 序列化為二進位 `.fnt` 資料區塊 |

工具會自動尋找這些檔案：先搜尋
`tools/build_scripts/`，找不到時再回退到相同目錄（由
`package_user_resources_kit.py` 所產生的平面式 `ui_resources_kit` 目錄結構）。

#### `font_c_to_fnt.py` — LVGL C → .fnt

將現有的 `lv_font_conv` 所產生之 `.c` 檔案**直接**轉換為
`.fnt` 資料區塊，不需要 manifest 項目或 Node.js 工具鏈。它的主要用途
是作為與 `ttf_to_fnt.py` 相互比對的**交叉驗證基準**。

```bash
python font_c_to_fnt.py --c orbitron_10.c --out orbitron_10.fnt
```

**處理流程：**

```mermaid
flowchart LR
    A[".c 檔案\n（lv_font_conv 輸出）"] --> B["parse_font_c_file()\nlv_font_c_parser.py"]
    B --> C["ParsedFont\n結構體"]
    C --> D["build_font_blob()\nfont_blob.py"]
    D --> E[".fnt 二進位資料區塊"]
```

#### `ttf_to_fnt.py` — TTF/OTF → .fnt

純 Python 的 TTF/OTF/WOFF → `.fnt` 轉檔程式，使用 **FreeType** 進行點陣化，
並使用 **fontTools** 處理 GPOS 字距調整。不需要 Node.js 或
`lv_font_conv`。支援將多個來源字型合併為單一輸出（例如 Orbitron 用於文字字形
＋ FontAwesome 用於圖示字形）。

```bash
# Single font
python ttf_to_fnt.py --font Orbitron-Bold.ttf --range "32-126,176,192-253" \
    --size 10 --bpp 4 --out orbitron_10.fnt

# Merged: icon subset from a second font in the same .fnt
python ttf_to_fnt.py --size 14 --bpp 4 \
    --font Orbitron-Bold.ttf   --range "32-126,176,192-253" \
    --font FontAwesome.woff    --range "61451,61452,61787" \
    --out orbitron_14.fnt
```

已逐位元組比對 `lv_font_conv` 驗證過的關鍵實作細節：

| 細節 | 實作方式 |
|--------|---------------|
| FreeType 載入旗標 | `FT_LOAD_FORCE_AUTOHINT \| FT_LOAD_TARGET_LIGHT` |
| 前移寬度（Advance width） | `linearHoriAdvance / 65536 * 16`（未套用 hinting，1/16 px 定點數） |
| `line_height` / `base_line` | 推導自算繪後的墨水範圍（ink extents），而非 face 度量值 |
| `underline_position/thickness` | 設計單位度量值，朝零截斷 |
| Cmap 拆分 | 移植自 `lv_font_conv` 的 `cmap_build_subtables.js` 之 DP（動態規劃）演算法 |
| 字距調整來源 | 透過 fontTools 的 GPOS PairPos Format 1 與 2（非舊版 `kern` 表） |
| 字形打包 | 緊密列、字形起始位元組對齊（`stride=1`、`align=1`） |
| 多字型合併 | 出現重複碼位時，較前面的 `--font` 參數優先；字形 ID 為全域，依碼位排序 |

**處理流程：**

```mermaid
flowchart TD
    A["來源字型\n(TTF/OTF/WOFF)\n+ 碼位範圍"] --> B["FreeType\nrasterize_glyph()"]
    B --> C["glyph_bitmap\n(封裝取樣)"]
    B --> D["GlyphDsc 清單"]
    A --> E["fontTools\ngpos_kern_pairs()"]
    E --> F["kern_pairs 字典\n(縮放為 px)"]
    D --> G["_split_cmap_blocks()\nDP：位元組最少分割\nformat0_tiny / format0 / sparse_tiny"]
    G --> H["CmapEntry 清單"]
    C & D & H & F --> I["ParsedFont\n結構"]
    I --> J["build_font_blob()\nfont_blob.py"]
    J --> K[".fnt 二進位區塊"]
```

---

### 2. 影像工具（`tools/images/`）

#### `image_c_to_bin.py` — LVGL 影像 .c → .bin

將 LVGL `lv_image_dsc_t` 的 `.c` 檔案轉換為 12 位元組標頭加上原始像素資料的
`.bin`，也就是 `LVGLImage.py --ofmt BIN` 會產生的輸出。使用情境：**差異比對**
已提交的 `.c` 圖示與其來源 PNG，而不用重新執行整個圖示處理流程。

```bash
python image_c_to_bin.py --c back_b.c --out back_b.bin
```

**二進位標頭配置（12 位元組，小端序）：**

```
Offset  Size  Field
  0       1   magic  = 0x19
  1       1   cf     (color format code, see table below)
  2       2   flags  (u16)
  4       2   w      (u16, pixels)
  6       2   h      (u16, pixels)
  8       2   stride (u16, bytes per row)
 10       2   reserved
 12       ?   raw pixel data (palette + pixels for indexed; pixels only otherwise)
```

支援的 `LV_COLOR_FORMAT_<NAME>` 值：
`UNKNOWN`、`RAW`、`RAW_ALPHA`、`L8`、`I1`–`I8`、`A1`–`A8`、`ARGB8888`、
`XRGB8888`、`RGB565`、`ARGB8565`、`RGB565A8`、`RGB888`。

---

### 3. 影像轉換工具（`tools/images_converter/`）

這些工具處理的是韌體在執行階段擷取（透過出廠應用程式或除錯鉤子觸發）、
並以 `.raw` 檔案形式儲存在 SD 卡上的**螢幕快照**。關於擷取端，請參考各開發板
專屬出廠 `gfx.c` 檔案中的 `gfx_snapshot_begin` / `gfx_snapshot_end`。

#### `raw2png.py` — 單一快照轉換器

`ESP32RawConverter` 封裝了完整的轉換流程；`main()` 則提供 CLI 介面。

```bash
python raw2png.py screen.raw                   # → screen.png
python raw2png.py screen.raw -o debug.png      # explicit output name
python raw2png.py -d ./screenshots/            # built-in batch mode
```

**ESP32 RAW 檔案格式：**

```
Offset  Size  Field
  0       4   Signature: b'E3D\x00'
  4       4   Width   (uint32 LE)
  8       4   Height  (uint32 LE)
 12       4   Format  (uint32 LE): 0 = RGB565, 1 = RGB888
 16       4   Reserved
 20       ?   Pixel data
              RGB565: 2 bytes/pixel  → total = w × h × 2
              RGB888: 4 bytes/pixel  → total = w × h × 4
```

**RGB565 → RGB888 轉換：**

```mermaid
flowchart LR
    A["RGB565\nuint16 numpy 陣列"] --> B["位元擷取\nR5 = px >> 11\nG6 = px >> 5 & 0x3F\nB5 = px & 0x1F"]
    B --> C["位元展開\nR8 = R5<<3 | R5>>2\nG8 = G6<<2 | G6>>4\nB8 = B5<<3 | B5>>2"]
    C --> D["numpy 堆疊\nHxWx3 uint8"]
    D --> E["PIL 影像\n→ PNG"]
```

#### `raws2pngs.py` — 批次處理程式

`BatchRawProcessor` 會針對在設定輸入目錄中找到的每個 `.raw` 檔案，
以子程序方式呼叫 `raw2png.py`。

```bash
python raws2pngs.py                            # convert raw/ → png/
python raws2pngs.py --script ../raw2png.py     # custom script path
python raws2pngs.py --list                     # list files, no conversion
python raws2pngs.py --clean                    # remove all PNG output
```

**預期的目錄結構：**

```
working_dir/
├── raw/         ← input .raw files (copied from SD card)
│   ├── snap_001.raw
│   └── snap_002.raw
├── png/         ← output PNGs (auto-created)
│   ├── snap_001.png
│   └── snap_002.png
├── raw2png.py
└── raws2pngs.py
```

---

### 4. 語言包工具（`tools/language_packs/`）

韌體的翻譯系統仰賴兩種產物：

- **`*_defs.inc` 檔案** — 透過 `ESP3D_TR_DEF(label, id, "text")` 巨集，
  定義每個 `ESP3DLabel` 列舉值及其預設英文文字。
- **`.lng` 語言包檔案** — 鍵值檔案（`l_<id>=<translated text>`），
  於執行階段由 `ESP3DTranslationService` 載入。

執行階段的架構請參見 [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md)
中的 `ESP3DTranslationService`。

#### 翻譯 ID 範圍

| 範圍 | 類別 | 來源檔案 |
|-------|----------|-------------|
| `0 – 499` | 核心 UI 翻譯 | `esp3d_translations_defs.inc` |
| `500 – 999` | CNC 系統翻譯 | `esp3d_system_translations_defs.inc` |
| `1000+` | 目標韌體翻譯 | `esp3d_target_translations_defs.inc`（每個目標一個） |

> **關於目標範圍的說明：**多個目標 `.inc` 檔案可能重複使用相同的
> `1000` 範圍 ID 並具有相同的標籤／文字，因為一次只會編譯一個 CNC 目標。
> `build_template.py` 會將所有目標合併至模板（相同項目去重、衝突項目報錯），
> 因此單一 `.lng` 檔案即可套用到任何韌體建置。

**a14 標籤：**`template.lng` 與 `migration_map.txt` 已使用新標籤重新產生，例如 `factory_reboot`／`confirm_factory_reboot`（l_109–110）、滾輪靈敏度標籤（`jog_wheel_sensitivity`、`wheel_sens_off/low/medium/high`，l_111–115）、輸入溢位與遺失行提示（`input_overflow_title`、`input_overflow_msg`、`low_memory_cmd_dropped`、`controller_restarted`、`buffer_full_lines_lost`、`cnc_responses_lost`、`cnc_lines_not_sent`，l_116–122）、單位標籤（`unit_per_min`、`unit`，l_561–562）、`probe_tool_change_hint`、`show_all_axes`、`jog_position_unit`（l_563–565），以及 FluidNC 換刀機訊息（`tool_change_no_atc`、`tool_change_no_atc_m6_off`、`tool_change_reading_config`，l_1007–1009）。

#### `build_template.py` — 產生 `template.lng`

```bash
cd tools/language_packs
python build_template.py
# → template.lng        (for distribution to translators)
# → migration_map.txt   (label → numeric ID lookup aid)
```

**處理流程：**

```mermaid
flowchart TD
    A["*_defs.inc 檔案\n（核心＋系統＋所有目標）"] --> B["parse_defs_file()\nESP3D_TR_DEF 正規表示式\n跳過 // 註解"]
    B --> C["所有（label、id、text）項目\n跨檔案合併"]
    C --> D["validate_entries()\nID 範圍有缺口時提出警告"]
    D --> E["generate_template()\n依 ID 排序\n去除重複的相同目標項目\nID 衝突時報錯"]
    E --> F["template.lng\n[translations] 與 [info] 區塊"]
    E --> G["migration_map.txt\nlabel = l_ID"]
```

**輸出 `template.lng` 結構：**

```ini
[translations]
# Core translations (0-499)
l_0=English
l_1=Settings
...
# System translations (500-999)
l_500=Position
...
# Target translations (1000+)
l_1000=FluidNC
...

[info]
code=<code>
name=<name>
target_slot=<1|2|3>
creator=<creator>
creation_date=<creation_date>
maintainer=<maintainer>
last_update=<last_update>
target_language=<target_language>
target_version=3.0
```

#### `audit_translations.py` — 程式碼庫翻譯稽核

透過比對定義檔與 `main/` 下的所有 C++/C/H 原始檔案，偵測四類問題：

| 問題類別 | 說明 | 結束碼 |
|------------|-------------|------|
| **未使用** | `ESP3D_TR_DEF` 項目在原始碼中沒有對應的 `ESP3DLabel::xxx` | 0（警告） |
| **未定義** | 原始碼中有 `ESP3DLabel::xxx`，但 `.inc` 中缺少 | 1（錯誤） |
| **重複 ID** | 相同的數字 ID 出現在兩個不同的 `ESP3D_TR_DEF` 項目中 | 1（錯誤） |
| **重複文字** | 多個項目使用相同的英文預設文字（可能是刻意為之） | 0（資訊） |

```bash
cd tools/language_packs
python audit_translations.py                        # default paths
python audit_translations.py \
    --main-dir ../../main --defs-dir ../../main/display
python audit_translations.py -o report.txt          # save report
python audit_translations.py -e unused.csv          # export unused IDs to CSV
```

掃描器會刻意跳過：
- 以 `//`、`/*` 或 `*` 開頭的行（註解）
- 以 `#define` 開頭的行（巨集定義處）
- 標籤 `unknown_index` 與 `label`（列舉型別的哨兵值）
- 含有 `ESP3D_TR_DEF` 的行（定義處，而非使用處）

**稽核資料流：**

```mermaid
flowchart TD
    A["*_defs.inc 檔案"] --> B["parse_all_definitions()\nfind_defs_files() 遍歷"]
    B --> C["definitions 字典\nlabel → TranslationDef"]

    D["main/ 原始碼樹\n.cpp .c .h .inc"] --> E["scan_directory_for_usage()\nESP3DLabel::\\w+ 正規表示式\n跳過註解與 define"]
    E --> F["usages 字典\nlabel → list[TranslationUsage]"]

    C & F --> G["find_unused_translations()\ndefined_labels − used_labels"]
    C & F --> H["find_undefined_usages()\nused_labels − defined_labels"]
    C --> I["find_duplicate_ids()\n依數值 ID 分組"]
    C --> J["find_duplicate_texts()\n依正規化文字分組"]

    G & H & I & J --> K["generate_report()"]
    K --> L["主控台 / .txt 檔案\nexit 0 或 1"]
```

---

## 相依性地圖

```mermaid
graph LR
    subgraph This["tools_resource_generation"]
        ttf["ttf_to_fnt.py"]
        fc2fnt["font_c_to_fnt.py"]
        ic2bin["image_c_to_bin.py"]
        r2p["raw2png.py"]
        r2ps["raws2pngs.py"]
        bt["build_template.py"]
        at["audit_translations.py"]
    end

    subgraph BS["tools_build_scripts"]
        parser["lv_font_c_parser.py"]
        blob["font_blob.py"]
    end

    subgraph Ext["外部 Python 程式庫"]
        FT["freetype-py"]
        FTL["fontTools"]
        PIL["Pillow"]
        NP["numpy"]
    end

    subgraph FWSrc["韌體原始碼"]
        DEFS["*_defs.inc\n（翻譯巨集）"]
        SRC["main/ C++ 原始碼\n（ESP3DLabel:: 用法）"]
    end

    fc2fnt --> parser & blob
    ttf --> parser & blob & FT & FTL
    r2p --> PIL & NP
    r2ps --> r2p
    bt --> DEFS
    at --> DEFS & SRC
```

---

## 與主要資源管線的整合

這些工具是**撰寫與除錯的輔助工具**，並非自動化
建置管線的一部分。與主要管線的關聯性請見
[tools_build_scripts.md](tools_build_scripts.md)：

```mermaid
sequenceDiagram
    participant Dev as 開發者
    participant ttf as ttf_to_fnt.py
    participant fc2f as font_c_to_fnt.py
    participant gen as generate_resources.py<br/>（build_scripts）
    participant fw as 韌體<br/>（ui_resources 分割區）

    Note over Dev,fw: 字型製作與驗證工作流程
    Dev->>ttf: python ttf_to_fnt.py --font F.ttf ...
    ttf-->>Dev: orbitron_10.fnt（候選）
    Dev->>fc2f: python font_c_to_fnt.py --c orbitron_10.c
    fc2f-->>Dev: orbitron_10.fnt（由 .c 轉出的參照）
    Note over Dev: diff 兩個 .fnt 檔案以驗證位元組完全一致

    Note over Dev,fw: 正式建置（自動化、CI）
    Dev->>gen: python generate_resources.py --variant ...
    Note over gen: 讀取 resources_config.py<br/>使用 lv_font_c_parser + font_blob<br/>處理所有已設定的字型／圖片
    gen-->>fw: ui_resources.bin（已燒錄至裝置）
```

對於語言包：

```mermaid
sequenceDiagram
    participant Dev as 開發者
    participant at as audit_translations.py
    participant bt as build_template.py
    participant Tr as 譯者
    participant SD as SD 卡／燒錄

    Dev->>at: python audit_translations.py
    at-->>Dev: 報告：未使用／未定義的 ID
    Note over Dev: 修正 *_defs.inc 或原始碼中的錯誤，並提交

    Dev->>bt: python build_template.py
    bt-->>Dev: template.lng + migration_map.txt
    Dev->>Tr: 發布 template.lng
    Tr->>Tr: 填入翻譯 → fr.lng
    Tr->>SD: 透過 SD 卡更新工作流程部署
```

---

## 快速參考

### 字型工具

```bash
# TTF → .fnt  (primary authoring path; no Node.js required)
python tools/fonts/ttf_to_fnt.py \
    --font Orbitron-Bold.ttf --range "32-126,176,192-253" \
    --size 10 --bpp 4 --out orbitron_10.fnt

# LVGL .c → .fnt  (cross-check / reference, no Node.js required)
python tools/fonts/font_c_to_fnt.py \
    --c resources/fonts/res_320_240/orbitron_10.c \
    --out orbitron_10_ref.fnt
```

### 圖片工具

```bash
# LVGL image .c → .bin  (cross-check against source PNG)
python tools/images/image_c_to_bin.py --c resources/icons/back_b.c
```

### 快照轉換工具

```bash
# Single file
python tools/images_converter/raw2png.py snap_001.raw

# Batch (run from images_converter/; expects a raw/ sub-directory)
python tools/images_converter/raws2pngs.py
```

### 語言套件工具

```bash
cd tools/language_packs
python build_template.py                           # generate template.lng
python audit_translations.py                       # audit the whole codebase
python audit_translations.py -o audit_report.txt   # save report to file
python audit_translations.py -e unused.csv         # export unused IDs to CSV
```

---

## 相關文件

| 文件 | 主題 |
|----------|-------|
| [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | `.fnt` / `.bin` 二進位區塊格式、`ui_resources` 分割區配置、完整建置流程 |
| [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) | 端對端指南：新增／修改圖示與字型、重新產生並燒錄分割區 |
| [tools_build_scripts.md](tools_build_scripts.md) | `generate_resources.py`、`resources_config.py`、`package_user_resources_kit.py` |
| [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) | 色彩權杖系統（同一分割區中的獨立資源類型） |
| [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) | LVGL 樣式系統；產生的圖示與字型套用的位置 |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | `ESP3DTranslationService` 執行階段（語言套件的取用端） |
