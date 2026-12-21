---
title: "esp32s3_8048s070c_factory_app_tools"
---

# esp32s3_8048s070c_factory_app_tools

**ESP32-S3 8048S070C** 開發板（800×480、7 吋電容式觸控）在主機端進行的製造、開發與素材管線工作所使用的 Python 工具（800×480、7 吋電容式觸控）。這些指令碼是在開發者的電腦上執行，絕不是在嵌入式裝置上執行，並涵蓋三種用途：

1. **燒錄** —— 透過序列埠將韌體與分割區映像檔寫入裝置。
2. **字型產生** —— 將 TTF 字型編譯為點陣 C 陣列，供工廠應用程式的顯示層使用。
3. **快照轉換** —— 將執行中的工廠應用程式所產生的 RGB565 原始擷取資料，解碼為可檢視的 PNG 檔案。

> **上層模組：** [esp32s3_8048s070c_factory_app](esp32s3_8048s070c_factory_app.md)  
> **其他開發板的對應工具：** [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md)

---

## 目錄結構

```
boards/esp32s3_8048s070c/Factory/tools/
├── flash_all.py                  # Multi-mode full-device flash utility
├── flash_factory.py              # Single-partition factory flash utility
├── generate_font/
│   └── generate_font.py          # Bitmap font C-source generator
└── raw2png/
    └── snap2png.py               # RGB565 raw → PNG converter
```

---

## 架構總覽

```mermaid
graph TD
    subgraph Host["主機電腦（Python）"]
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph Artifacts["建置／二進位產物"]
        BOOT[installer/bootloader.bin]
        PART[installer/partitions.bin]
        FACT[installer/factory.bin]
        FW[firmware.bin]
        CSV[partitions*.csv]
        TTF[TrueType 字型 .ttf]
        RAW[快照 .raw 檔案]
    end

    subgraph Device["ESP32-S3 裝置"]
        FLASH[(SPI 快閃記憶體)]
        UART[UART／USB-UART 橋接器]
    end

    subgraph Outputs["產生的輸出"]
        CSRC[fontWxH.c / .h]
        PNG[snapshot .png]
    end

    FA -- 讀取 --> BOOT
    FA -- 讀取 --> PART
    FA -- 讀取 --> FACT
    FA -- 讀取 --> FW
    FA -- 讀取偏移位址 --> CSV
    FA -- esptool --> UART --> FLASH

    FF -- 讀取 --> FACT
    FF -- 讀取偏移位址 --> CSV
    FF -- esptool --> UART --> FLASH

    GF -- 讀取 --> TTF
    GF -- 寫入 --> CSRC

    S2P -- 讀取 --> RAW
    S2P -- 寫入 --> PNG
```

---

## 工具參考

### 1. `flash_all.py` — 多重模式燒錄工具

#### 用途

統籌所有燒錄情境，從第一次點亮開發板到韌體開發的逐步迭代。三種互斥的模式涵蓋了所有使用情境。

#### 燒錄模式

| 選項 | 使用情境 | 寫入內容 |
|---|---|---|
| `--recovery` | 初次設定、變磚後還原 | bootloader + partition table + factory app |
| `--full --fw <bin>` | 乾淨的完整安裝 | bootloader + partition table + factory app + main firmware |
| `--fw <bin>` | 開發迭代 | 僅 main firmware → 寫入 `app0` 的 `0x20000` |

#### 燒錄位址配置表

```
SPI Flash (8 MB layout)
─────────────────────────────────────────────────────────────────
0x001000   bootloader.bin          (44 KB reserved space)
0x00C000   partitions.bin
0x010000   otadata
0x020000   app0   ← --fw / --full target
  ...
0x660000   filesystem partition
0x7A0000   factory.bin  ← offset auto-detected from partitions*.csv
```

> **注意：** 出廠分區的偏移量會從工作目錄樹中找到的第一個符合的 `partitions*.csv` 動態讀取。硬式編碼的備用值為 `0x7A0000`（8 MB 版面配置）。

#### 連接埠自動偵測邏輯

```mermaid
flowchart LR
    Start([開始]) --> Check{--port 已指定？}
    Check -- 是 --> Use[使用指定的連接埠]
    Check -- 否 --> Scan[list_ports.comports]
    Scan --> Keyword{描述中有 CP210x / CH340 /\nCH910 / FTDI 關鍵字嗎？}
    Keyword -- 是 --> First[第一個符合的連接埠]
    Keyword -- 否 --> Fallback[清單中的第一個連接埠]
    First --> Use
    Fallback --> Use
    Use --> Flash[esptool write_flash]
```

#### 主要參數

| 參數 | 預設值 | 說明 |
|---|---|---|
| `--port / -p` | 自動偵測 | 序列埠（例如 `/dev/ttyUSB0`、`COM3`） |
| `--baud` | `460800` | 燒錄鮑率 |
| `--fw / --firmware` | — | 主韌體二進位檔路徑（與 `--full` 併用時為必填） |
| `--fw-file` | — | 與 `--full` 併用時 `--fw` 的別名 |

#### 使用範例

```bash
# Restore a bricked device (no firmware needed)
python flash_all.py --recovery

# Complete clean install
python flash_all.py --full --fw build/pibot_pendant.bin

# Dev iteration: firmware only
python flash_all.py --fw build/pibot_pendant.bin

# Specify port explicitly
python flash_all.py --recovery --port /dev/ttyUSB0
python flash_all.py --full --fw build/pibot_pendant.bin --port COM3
```

---

### 2. `flash_factory.py` — 出廠分割區燒錄工具

#### 用途

專門用來**只**重新燒錄出廠還原分割區的精簡工具。當出廠應用程式已獨立於主韌體更新，或需要在不干擾 `app0` 中正在執行韌體的情況下快速更新還原映像時，相當實用。

#### 位址探索

依序搜尋三種 CSV glob 樣式：

```
partitions*.csv
boards/*/partitions*.csv
boards/*/*/partitions*.csv
```

解析每一行 CSV，找出 subtype 欄位等於 `factory`（不區分大小寫）的欄位，並傳回對應的偏移值。

#### 關鍵參數

| 參數 | 預設值 | 說明 |
|---|---|---|
| `--port / -p` | 自動偵測 | 序列埠 |
| `--bin / -b` | `installer/factory.bin` | 要燒錄的二進位檔 |
| `--baud` | `460800` | 燒錄鮑率 |
| `--offset / -o` | 自動由 CSV 決定 | 手動覆寫分割區偏移量 |

#### 使用範例

```bash
# Auto-detect everything
python flash_factory.py

# Specify port only
python flash_factory.py --port /dev/ttyUSB0

# Custom binary and offset
python flash_factory.py --bin my_factory.bin --offset 0x7A0000

# Override offset without a custom binary
python flash_factory.py --port COM4 --offset 0x7A0000
```

---

### 3. `generate_font/generate_font.py` — 點陣字型產生器

#### 目的

將 TrueType 字型轉換為 C 原始碼檔案（`fontWxH.c` / `fontWxH.h`），供出廠應用的顯示層（`gfx.c`）在算繪文字時使用。關於這些陣列如何被 `gfx_draw_char` 與 `gfx_draw_string` 使用，請參閱 [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md)。

#### 字元涵蓋範圍

ASCII 可列印範圍 **0x20（空格）至 0x7E（波浪號）** — 共 95 個字元。不可列印的字元在執行階段會退回使用空白的字形。

#### 產生流程

```mermaid
flowchart TD
    A([開始：WxH + font.ttf]) --> B[find_best_font_size\n以 6 至 H+10 的 pt 尺寸逐步迭代\n讓字形符合 W x H 儲存格]
    B --> C[render_font\n每個字元使用 Pillow ImageDraw]
    C --> D[量測全域的上伸部與下伸部\n涵蓋全部 95 個字元]
    D --> E[將完整字形集合垂直居中\n於目標儲存格高度內]
    E --> F[將每個單獨字形水平居中\n於目標儲存格寬度內]
    F --> G[閾值：像素值大於 127\n產生每像素 1 位元]
    G --> H[以 MSB 在前順序打包位元\nbytes_per_row = W 除以 8 後無條件進位]
    H --> I[generate_c_files\nfontWxH.h + fontWxH.c]
    I --> J([完成])
```

#### 輸出檔案結構

**標頭（`fontWxH.h`）**
```c
#define FONT_WIDTH          W
#define FONT_HEIGHT         H
#define FONT_BYTES_PER_ROW  /* ceil(W / 8) */

const uint8_t *fontWxH_get_glyph(char c);
```

**來源（`fontWxH.c`）**
```c
static const uint8_t font_data[][bytes_per_glyph] = {
    { 0x00, 0x00, ... },  /* 0x20 ' ' */
    { 0x00, 0x18, ... },  /* 0x21 '!' */
    ...                   /* 0x7E '~' */
};

const uint8_t *fontWxH_get_glyph(char c) {
    if (c < 0x20 || c > 0x7E) return font_data[0];  /* fallback: space */
    return font_data[c - 0x20];
}
```

#### 字形記憶體佔用量

| 儲存格尺寸 | 每列位元組數 | 每個字形位元組數 | 總計（95 個字元） |
|---|---|---|---|
| 6×12 | 1 | 12 | 1,140 位元組 |
| 8×16 | 1 | 16 | 1,520 位元組 |
| 10×20 | 2 | 40 | 3,800 位元組 |
| 16×32 | 2 | 64 | 6,080 位元組 |

這些尺寸可以輕鬆放入 ESP32 的 flash 中，並可置於 DRAM 以加快存取速度。

#### 字型探索（未使用 `--font` 旗標）

在作業系統特定的路徑中搜尋等寬 TTF 字型（DejaVu Sans Mono、Liberation Mono、Menlo、Consolas、Courier New、Lucida Console）。若找不到任何字型，程式會結束並顯示可據以處理的錯誤訊息。

#### 建議字型

由 Zeh Fernando 提供的 **Perfect DOS VGA 437**（免費）最接近出廠 UI 所使用的 CP437/DOS 外觀。建議以 8 的倍數尺寸使用：`8x16`、`16x32`、`24x48`。  
下載：https://www.dafont.com/perfect-dos-vga-437.font

#### 主要參數

| 位置參數 / 旗標 | 說明 |
|---|---|
| `<WxH>` | 儲存格尺寸，例如 `8x16`、`10x20`（範圍：寬 4–32、高 6–64） |
| `[output_dir]` | `.h` / `.c` 輸出檔案的目錄（預設值：`.`） |
| `--font <path.ttf>` | 覆寫字型檔案；若省略則自動偵測系統等寬字型 |

#### 使用範例

```bash
# 8×16 with auto-detected font, output to current directory
python generate_font.py 8x16 .

# 8×16 with CP437 DOS font, output into ./main
python generate_font.py 8x16 ./main --font "Perfect DOS VGA 437.ttf"

# Smaller 6×12 font into ./main
python generate_font.py 6x12 ./main

# Large font with an explicit system path
python generate_font.py 10x20 ./main --font /usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf
```

---

### 4. `raw2png/snap2png.py` — RGB565 快照轉換器

#### 目的

解碼由執行中的工廠測試應用程式所擷取的二進位快照檔案（[esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md) 中的 `gfx_snapshot_begin` / `gfx_snapshot_end` / `snap_write`），並輸出標準 PNG 圖片。支援單一檔案與批次轉換，可用於工廠測試期間的視覺品質檢查、文件截圖與 UI 版面配置除錯。

#### 原始檔案格式

```
Offset    Size       Field
───────   ────────   ────────────────────────────────────────────
0         4 bytes    Width  (uint32, little-endian)
4         4 bytes    Height (uint32, little-endian)
8         W×H×2 B    Pixel data (RGB565, row-major, little-endian)
```

#### RGB565 → RGB888 轉換

```mermaid
flowchart LR
    IN["16 位元 RGB565 像素"] --> R["R5 = 位元 15:11\nR8 = R5 shl 3 OR R5 shr 2"]
    IN --> G["G6 = 位元 10:5\nG8 = G6 shl 2 OR G6 shr 4"]
    IN --> B["B5 = 位元 4:0\nB8 = B5 shl 3 OR B5 shr 2"]
    R --> OUT["PIL RGB 元組\n(R8, G8, B8)"]
    G --> OUT
    B --> OUT
```

`(channel << upshift) | (channel >> downshift)` 公式會將高位元複製到空出的低位元，在不使用查詢表的情況下產生最接近的 8 位元近似值。

#### 主要參數

| 參數 | 說明 |
|---|---|
| `files`（位置參數） | 一或多個 `.raw` 檔案；支援 shell glob 展開 |
| `-o / --output` | 自訂輸出檔案名稱（僅限單一檔案模式） |

#### 輸出命名

未使用 `-o` 時，輸出檔案名稱會與輸入檔案相同，僅將副檔名取代為 `.png`（例如 `snap000.raw` → `snap000.png`）。

#### 使用範例

```bash
# Single file
python snap2png.py snap000.raw

# Batch convert all snapshots in current directory
python snap2png.py snap*.raw

# Custom output name (single file only)
python snap2png.py snap000.raw -o screenshot.png
```

---

## 元件互動地圖

```mermaid
flowchart TD
    subgraph Factory_App["Factory App - 於裝置上"]
        GFX["gfx.c\ngfx_snapshot_begin / end\nsnap_write"]
        SD["sdcard.c\nsdcard_mount / unmount"]
    end

    subgraph Tools["esp32s3_8048s070c_factory_app_tools - 主機端"]
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph BuildOutput["建置產物"]
        BINS["installer/bootloader.bin\ninstaller/partitions.bin\ninstaller/factory.bin"]
        CSV["partitions*.csv"]
        FNT["fontWxH.c / fontWxH.h"]
    end

    subgraph SnapshotFlow["快照工作流程"]
        RAW["SD 卡上的 snap*.raw"]
        PNG["主機端的 snap*.png"]
    end

    BINS --> FA
    BINS --> FF
    CSV --> FA
    CSV --> FF

    FA -- "透過 UART 執行 esptool" --> Device[(ESP32-S3\nSPI Flash)]
    FF -- "透過 UART 執行 esptool" --> Device

    GF -- 產生 --> FNT
    FNT -- "編入 Factory App" --> Factory_App

    GFX -- "寫入原始像素" --> SD --> RAW
    RAW -- "複製到主機" --> S2P
    S2P -- 轉換 --> PNG
```

---

## Python 相依套件

| 工具 | 套件 | 安裝方式 |
|---|---|---|
| `flash_all.py` | `esptool`、`pyserial` | `pip install esptool pyserial` |
| `flash_factory.py` | `esptool`、`pyserial` | `pip install esptool pyserial` |
| `generate_font.py` | `Pillow` | `pip install pillow` |
| `snap2png.py` | `Pillow` | `pip install pillow` |

所有工具都需要 **Python 3.6+**,且僅在主機上執行——字型產生與快照轉換不需要 ESP-IDF,也不需要連線到裝置。

---

## 端到端工作流程

```mermaid
sequenceDiagram
    participant Dev as 開發者
    participant GF as generate_font.py
    participant Build as idf.py build
    participant FA as flash_all.py
    participant FF as flash_factory.py
    participant S2P as snap2png.py

    Note over Dev,S2P: 開發板初始上線
    Dev->>GF: python generate_font.py 8x16 ./main
    GF-->>Build: font8x16.c / font8x16.h
    Dev->>Build: idf.py build（出廠 + 韌體）
    Build-->>FA: installer/*.bin + partitions.csv
    Dev->>FA: python flash_all.py --full --fw firmware.bin
    FA-->>Dev: 裝置執行出廠應用程式 + 韌體

    Note over Dev,S2P: 僅更新出廠分割區
    Dev->>Build: 僅重新建置出廠應用程式
    Dev->>FF: python flash_factory.py
    FF-->>Dev: 出廠分割區已更新，韌體未變動

    Note over Dev,S2P: 快照視覺品質檢查
    Dev->>Dev: 在裝置觸控 UI 上觸發快照
    Dev->>S2P: python snap2png.py snap*.raw
    S2P-->>Dev: snap*.png 已可供檢查
```

---

## 相關模組

| 模組 | 關係 |
|---|---|
| [esp32s3_8048s070c_factory_app](esp32s3_8048s070c_factory_app.md) | 上層 — 此開發板的完整出廠應用程式 |
| [esp32s3_8048s070c_factory_app_main](esp32s3_8048s070c_factory_app_main.md) | 主迴圈 — 驅動選單、觸發快照動作 |
| [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md) | GFX 圖層 — 產生 `.raw` 快照檔案；使用 `generate_font.py` 提供的字型陣列 |
| [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) | SD 卡 — `.raw` 快照檔案的實體儲存媒介 |
| [esp32s3_8048s070c_bsp](esp32s3_8048s070c_bsp.md) | BSP — 主韌體所使用的板級硬體初始化 |
| [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md) | PiBot Pendant v1.0 開發板的相同工具集 |
| [tools_build_scripts](tools_build_scripts.md) | 專案層級的資源與建置工具鏈（範圍不同） |
