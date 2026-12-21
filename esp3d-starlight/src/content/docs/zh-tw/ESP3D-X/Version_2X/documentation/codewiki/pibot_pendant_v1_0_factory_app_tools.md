---
title: "pibot_pendant_v1_0_factory_app_tools"
---

# pibot_pendant_v1_0_factory_app_tools

## 簡介

`pibot_pendant_v1_0_factory_app_tools` 模組是一組**主機端 Python 工具程式**，用於支援 **PiBot CNC Pendant v1.0** 的出廠燒錄、測試與開發流程。這些工具執行在開發用 PC 上，而非 ESP32 目標板本身。

本模組包含四個獨立的指令碼，位於 `boards/pibot_pendant_v1_0/Factory/tools/`：

| 指令碼 | 用途 |
|---|---|
| `flash_all.py` | 多種燒錄模式：還原、完整或僅韌體 |
| `flash_factory.py` | 燒錄指定的出廠分割區 |
| `generate_font/generate_font.py` | 為出廠應用程式的螢幕產生點陣字型 C/H 檔案 |
| `raw2png/snap2png.py` | 將 RGB565 螢幕快照的原始資料轉換為 PNG 圖片 |

這些工具是[嵌入式出廠應用程式](pibot_pendant_v1_0_factory_app_main.md)（pibot_pendant_v1_0_factory_app_main.md）在上位端的操作對應工具。其他受支援的開發板也有類似的工具組（請參考同層模組 `esp32s3_8048s070c_factory_app`、`esp32s3_bzm_tft35_gt911_factory_app` 等）。

---

## 模組在出廠應用程式中的位置

```mermaid
graph TD
    subgraph pibot_pendant_v1_0_factory_app["pibot_pendant_v1_0_factory_app（父層）"]
        MAIN["pibot_pendant_v1_0_factory_app_main\n(main.c - 選單、OTA、SD 更新)"]
        DISPLAY["pibot_pendant_v1_0_factory_app_display\n(gfx.c, ili9341.c)"]
        INPUT["pibot_pendant_v1_0_factory_app_input\n(buttons.c, encoder.c, touch.c, buzzer.c)"]
        STORAGE["pibot_pendant_v1_0_factory_app_storage\n(sdcard.c)"]
        TOOLS["pibot_pendant_v1_0_factory_app_tools\n(主機端 Python 工具)"]
    end

    TOOLS -->|"燒錄"| TARGET["ESP32 目標\n(PiBot Pendant v1.0)"]
    TOOLS -->|"為…產生字型"| DISPLAY
    TOOLS -->|"從…解碼快照"| DISPLAY

    style TOOLS fill:#e8f5e9,stroke:#388e3c
```

tools 模組在**執行階段與嵌入式程式碼是分離的**——它只在建置階段，以及主機上的工廠／開發工作流程中運作。

---

## 架構總覽

```mermaid
graph LR
    subgraph Host["主機電腦（Python 3）"]
        FA["flash_all.py\n─────────────\n還原 / 完整 / 韌體"]
        FF["flash_factory.py\n─────────────\n僅出廠分割區"]
        GF["generate_font.py\n─────────────\n點陣字型產生器"]
        S2P["snap2png.py\n─────────────\nRGB565 → PNG 轉換器"]
    end

    subgraph Deps["Python 相依套件"]
        ESPTool["esptool\n（pip install esptool）"]
        Pillow["Pillow / PIL\n（pip install pillow）"]
        PySerial["pyserial\n（serial.tools.list_ports）"]
    end

    subgraph Artifacts["建置產物 / 輸入"]
        CSV["partitions*.csv"]
        BOOT["installer/bootloader.bin"]
        PART["installer/partitions.bin"]
        FACT["installer/factory.bin"]
        FW["firmware.bin（app0）"]
        TTF["*.ttf（系統或自訂字型）"]
        RAW[".raw 快照檔案（來自 SD 卡）"]
    end

    subgraph Outputs["產生的輸出"]
        PNG[".png 圖片檔案"]
        FONT_H["fontWxH.h"]
        FONT_C["fontWxH.c"]
    end

    FA --> ESPTool
    FA --> PySerial
    FA --> CSV
    FA --> BOOT
    FA --> PART
    FA --> FACT
    FA --> FW

    FF --> ESPTool
    FF --> PySerial
    FF --> CSV
    FF --> FACT

    GF --> Pillow
    GF --> TTF
    GF --> FONT_H
    GF --> FONT_C

    S2P --> Pillow
    S2P --> RAW
    S2P --> PNG
```

---

## 工具 1：`flash_all.py` — 多重模式燒錄腳本

### 目的

提供工廠端設定與韌體開發期間所有燒錄情境的單一進入點。它將 `esptool` 包裝起來，具備模式感知邏輯、自動連接埠偵測，以及可依據分割區表格解析偏移位址的能力。

### 操作模式

```mermaid
flowchart TD
    Start([開始]) --> ParseArgs["解析參數"]
    ParseArgs --> ModeCheck{模式？}

    ModeCheck -->|"--recovery"| Recovery["Flash:\n• bootloader @ 0x1000\n• partitions @ 0xC000\n• factory @ auto-offset"]
    ModeCheck -->|"--full --fw-file fw.bin"| Full["Flash:\n• bootloader @ 0x1000\n• partitions @ 0xC000\n• factory @ auto-offset\n• firmware @ 0x20000"]
    ModeCheck -->|"--fw fw.bin"| FwOnly["Flash:\n• firmware @ 0x20000 only"]

    Recovery --> PortDetect["自動偵測或使用 --port"]
    Full --> PortDetect
    FwOnly --> PortDetect

    PortDetect --> FileCheck["驗證所有檔案是否存在"]
    FileCheck --> FlashCmd["esptool write_flash"]
    FlashCmd --> Done([完成])

    style Recovery fill:#fff3e0
    style Full fill:#e3f2fd
    style FwOnly fill:#f3e5f5
```

### 燒錄位址對照表

| 區域 | 偏移位址 | 檔案 |
|---|---|---|
| Bootloader | `0x1000` | `installer/bootloader.bin` |
| 分割區表格 | `0xC000` | `installer/partitions.bin` |
| OTA 資料 | `0x10000` | _（不由此工具直接燒錄）_ |
| app0（主韌體） | `0x20000` | 使用者提供的 `fw.bin` |
| 工廠應用程式 | 自動偵測 | `installer/factory.bin`（自 a14 起，8 MB 配置通常為 `0x780000`） |

> 工廠分割區的偏移位址**並非寫死在程式碼中**。`find_factory_offset()` 會讀取專案目錄樹中第一個符合的 `partitions*.csv`，並從 subtype 欄位等於 `factory` 的那一列取出偏移位址。預設的備用值為 `0x780000`（8 MB 配置；a14 之前的腳本使用的是 `0x7A0000`）。`flash_all.py` 中的參考註解給出 `FLASHFS_OFFSET` 0x660000（8 MB）／0x2E0000（4 MB），以及 `FACTORY_OFFSET` 0x780000（8 MB）。

### 連接埠自動偵測邏輯

`find_esp32_port()` 會走訪 `serial.tools.list_ports.comports()`，並將描述字串與已知的 USB-UART 晶片關鍵字進行比對：`CP210`、`CH340`、`CH910`、`FTDI`、`USB Serial`、`USB-SERIAL`。若沒有任何關鍵字符合，則退回使用第一個可用的連接埠。

### 使用範例

```bash
# First-time factory setup (bootloader + partitions + factory only)
python flash_all.py --recovery

# Complete flash: all partitions + main firmware
python flash_all.py --full --fw-file build/pibot_pendant_v1_0.bin

# Development iteration: update firmware only
python flash_all.py --fw build/pibot_pendant_v1_0.bin

# Specify port explicitly
python flash_all.py --recovery --port COM3
python flash_all.py --recovery --port /dev/ttyUSB0

# Custom baud rate
python flash_all.py --fw build/app.bin --port /dev/ttyUSB0 --baud 115200
```

### 主要函式

| 函式 | 說明 |
|---|---|
| `main()` | 解析引數、分派模式、驗證檔案，並呼叫 `flash()` |
| `find_factory_offset()` | 解析 `partitions*.csv` 以找出 factory 分割區的偏移位置 |
| `find_esp32_port()` | 自動偵測 ESP32 的 USB 序列埠 |
| `check_file(path, name)` | 驗證必要的二進位檔案是否存在，並列印其大小 |
| `flash(port, baud, files)` | 透過 subprocess 建構並執行 `esptool write_flash` 命令 |

---

## 工具 2：`flash_factory.py` — 燒錄 Factory 分割區

### 目的

`flash_all.py` 的單一任務精簡版本，**只燒錄 factory/recovery 分割區**。當開機程式與分割區表已存在，只需要重新整理 factory 韌體時（例如在未變更分割區配置的情況下更新 factory 應用程式之後）非常實用。

### 流程

```mermaid
flowchart TD
    Start([開始]) --> ParseArgs["解析 --port、--bin、--offset、--baud"]
    ParseArgs --> BinCheck{"installer/factory.bin\n存在？"}
    BinCheck -->|否| Err1(["結束：找不到檔案"])
    BinCheck -->|是| OffsetCheck{"--offset\n已指定？"}
    OffsetCheck -->|是| UseManual["使用手動偏移量"]
    OffsetCheck -->|否| FindCSV["find_factory_offset()\n搜尋 partitions*.csv"]
    FindCSV --> Found{"找到了嗎？"}
    Found -->|否| Err2(["結束：無法判斷偏移量\n提示：請使用 --offset"])
    Found -->|是| UseAuto["使用 CSV 中的偏移量"]
    UseManual --> PortDetect["若無 --port 則使用 find_esp32_port()"]
    UseAuto --> PortDetect
    PortDetect --> Flash["esptool write_flash\n<offset> factory.bin"]
    Flash --> Done([完成])
```

### CSV 搜尋模式

`flash_factory.py` 在搜尋分割區 CSV 時，使用的樣式範圍比 `flash_all.py` 更廣：

```python
PARTITION_CSV_PATTERNS = [
    "partitions*.csv",
    "boards/*/partitions*.csv",
    "boards/*/*/partitions*.csv",
]
```

### 使用範例

```bash
# Auto-detect everything (port and offset)
python flash_factory.py

# Specify port only
python flash_factory.py --port /dev/ttyUSB0

# Override offset (e.g., for a 4 MB flash layout)
python flash_factory.py --offset 0x3A0000

# Custom binary path and explicit port
python flash_factory.py --bin path/to/my_factory.bin --port COM4
```

### 主要函式

| 函式 | 說明 |
|---|---|
| `main()` | 進入點：解析 offset、連接埠，並呼叫 `esptool` 子程序 |
| `find_factory_offset()` | 在 `PARTITION_CSV_PATTERNS` 中搜尋 factory 子類型列 |
| `find_esp32_port()` | USB-UART 晶片自動偵測（與 `flash_all.py` 邏輯相同） |

---

## 工具 3：`generate_font/generate_font.py` — 點陣字型產生器

### 用途

產生 **C 原始碼與標頭檔案**，內含點陣化的點陣字型，供 factory app 的軟體Framebuffer 繪圖器使用（`gfx.c` / `ili9341.c` — 請參見 [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)）。factory app 不使用 LVGL；它是以自訂的像素繪圖器直接驅動 ILI9341 螢幕，該繪圖器會取用這些點陣字形。

### 字型資料格式

每個字元佔用固定的 `W × H` 像素儲存格，以**每個像素 1 位元、MSB = 最左側像素**的方式打包。字形資料以列優先（row-major）順序儲存：

```
bytes_per_row   = ceil(W / 8)
bytes_per_glyph = bytes_per_row × H
```

涵蓋範圍：ASCII 可列印字元範圍 `0x20`（空格）到 `0x7E`（波浪號）— 共 95 個字元。

### 產生流程

```mermaid
flowchart LR
    TTF["TTF 字型檔\n（系統或 --font）"] --> FindSize["find_best_font_size()\n可放入 W×H 的最大 pt 值"]
    FindSize --> Render["render_font()\n逐一字形使用 Pillow ImageDraw\nASCII 0x20-0x7E"]
    Render --> Align["全域垂直對齊：\n將所有字形置中於儲存格內\n使用邊界方塊掃描"]
    Align --> Threshold["閾值：像素 > 127 → 位元 1"]
    Threshold --> Pack["以 MSB 優先打包各列\n1 位元／像素 → 位元組"]
    Pack --> GenC["generate_c_files()\n寫入 fontWxH.c\n寫入 fontWxH.h"]

    subgraph Output["輸出檔案"]
        HC["fontWxH.h\n──────────────\n#define FONT_WIDTH W\n#define FONT_HEIGHT H\n#define FONT_BYTES_PER_ROW\nconst uint8_t *fontWxH_get_glyph(char c)"]
        CC["fontWxH.c\n──────────────\nstatic const uint8_t font_data[][B]\nfontWxH_get_glyph() 實作"]
    end

    GenC --> HC
    GenC --> CC
```

### 垂直對齊策略

此工具不使用硬編碼的基線常數，而是掃描全部 95 個字形以決定整體邊界框，再將整個字形集合在目標儲存格內垂直置中：

```
max_top    = min(bbox.top)    across all glyphs   (most negative y)
max_bottom = max(bbox.bottom) across all glyphs
total_height = max_bottom - max_top
y_offset = max(0, (target_h - total_height) / 2) - max_top
```

這能在不同的 TTF 檔案與點數大小之間產生一致的基線。

### 產生的 API

```c
// fontWxH.h
#define FONT_WIDTH         W
#define FONT_HEIGHT        H
#define FONT_BYTES_PER_ROW ceil(W/8)

// Returns pointer to (FONT_BYTES_PER_ROW × FONT_HEIGHT) bytes of glyph bitmap.
// Characters outside [0x20, 0x7E] map to the space glyph (font_data[0]).
const uint8_t *fontWxH_get_glyph(char c);
```

### 字型搜尋優先順序

```mermaid
flowchart TD
    CLI{"--font path.ttf\n有指定嗎？"}
    CLI -->|是| Validate["驗證路徑是否存在"]
    CLI -->|否| Search["find_monospace_font()\n搜尋系統路徑"]
    Search --> Linux["Linux:\nDejaVuSansMono.ttf\nLiberationMono-Regular.ttf"]
    Search --> Mac["macOS:\nMenlo.ttc, Monaco.dfont\nCourier New.ttf"]
    Search --> Win["Windows:\nconsola.ttf, cour.ttf\nlucon.ttf"]
    Validate --> Use["使用所選字型繪製"]
    Linux --> Use
    Mac --> Use
    Win --> Use
    Search -->|"找不到"| Error(["結束並顯示安裝提示\n與下載網址"])
```

### 使用範例

```bash
# 8×16 cell, current directory, system monospace font
python generate_font.py 8x16

# Output to factory main source directory
python generate_font.py 8x16 boards/pibot_pendant_v1_0/Factory/main

# Use a specific DOS-style font (recommended for readability)
python generate_font.py 8x16 . --font "Perfect DOS VGA 437.ttf"

# Smaller font for dense info display
python generate_font.py 6x12 ./main

# Larger font with explicit path
python generate_font.py 10x20 ./main --font /path/to/MyFont.ttf
```

### 燒錄空間估算

| 儲存格大小 | 位元組/字形 | 總計（95 個字元） |
|---|---|---|
| 6×12 | 12 | ~1.1 KB |
| 8×16 | 16 | ~1.5 KB |
| 10×20 | 30 | ~2.8 KB |
| 16×32 | 64 | ~6.1 KB |

### 主要函式

| 函式 | 說明 |
|---|---|
| `main()` | 解析 CLI 參數，統籌整個流程 |
| `find_monospace_font()` | 依作業系統搜尋合適的 TTF 字型 |
| `find_best_font_size(font_path, w, h)` | 找出算繪後字形可符合 `W×H` 的最大點數尺寸 |
| `render_font(font_path, w, h)` | 使用 Pillow 算繪全部 95 個字形，並保持一致的垂直對齊 |
| `generate_c_files(glyphs, w, h, output_dir)` | 輸出含點陣圖資料的 `.c` 與 `.h` 檔案 |

---

## 工具 4：`raw2png/snap2png.py` — 快照轉換程式

### 目的

將出廠應用程式擷取的原始顯示快照檔案（`.raw`）轉換為可檢視的 `.png` 圖片。出廠應用程式的 `gfx_snapshot_begin()` / `gfx_snapshot_end()` / `snap_write()` 函式（請參見 [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)）會以緊湊的二進位格式，將緩衝區內容寫入 SD 卡。本工具在主機端解碼這些檔案，以便檢視與除錯。

### 原始檔案格式

```
Offset    Size       Type        Field
────────────────────────────────────────────
0x00      4 bytes    uint32_le   Image width  (pixels)
0x04      4 bytes    uint32_le   Image height (pixels)
0x08      W×H×2      uint16_le[] RGB565 pixels, row-major order
```

`8 + width × height × 2` 位元組。

### RGB565 → RGB888 轉換

每個 16 位元的 RGB565 像素會使用**位元複製**（而非零填充）展開為 24 位元的 RGB888，以便在整個數值範圍內維持亮度精確度：

```python
r = (r5 << 3) | (r5 >> 2)   # 5-bit → 8-bit  (0x1F → 0xFF)
g = (g6 << 2) | (g6 >> 4)   # 6-bit → 8-bit  (0x3F → 0xFF)
b = (b5 << 3) | (b5 >> 2)   # 5-bit → 8-bit  (0x1F → 0xFF)
```

### 轉換流程

```mermaid
flowchart LR
    RAW[".raw 檔案\n（SD 卡輸出）"] --> Header["讀取 uint32_le 寬度\n讀取 uint32_le 高度"]
    Header --> ReadPixels["讀取 W × H × 2 位元組\n（RGB565 像素資料）"]
    ReadPixels --> Loop["針對每個像素：\nrgb565_to_rgb888()"]
    Loop --> PillowImg["建立 PIL Image RGB\nW × H 個像素"]
    PillowImg --> SavePNG[".png 輸出\n（相同主檔名或以 -o 覆寫）"]
```

### 使用範例

```bash
# Single file — output: snap000.png
python snap2png.py snap000.raw

# Batch conversion of all snapshots from the SD card
python snap2png.py snap*.raw

# Custom output filename (single input only)
python snap2png.py snap000.raw -o before_update.png

# Convert from a mounted SD card path
python snap2png.py /media/sdcard/snap*.raw
```

### 主要功能

| 功能 | 說明 |
|---|---|
| `main()` | 解析引數、遍歷檔案、分派 `convert_raw_to_png()` |
| `convert_raw_to_png(raw_path, output_path)` | 讀取標頭、解碼像素資料、透過 Pillow 儲存 PNG |
| `rgb565_to_rgb888(pixel)` | 針對單一 RGB565 像素進行位元複製的色深擴展 |

---

## 工具關聯性與工作流程整合

```mermaid
sequenceDiagram
    participant Dev as 開發者／產線
    participant FA as flash_all.py
    participant FF as flash_factory.py
    participant GF as generate_font.py
    participant S2P as snap2png.py
    participant ESP as ESP32 目標板
    participant SD as SD 卡

    Note over Dev,ESP: 初始板子設定（產線）
    Dev->>FA: python flash_all.py --recovery
    FA->>ESP: esptool：開機程式（0x1000）＋分割區（0xC000）＋出廠程式（自動偏移）

    Note over Dev,ESP: 韌體開發週期
    Dev->>FA: python flash_all.py --fw firmware.bin
    FA->>ESP: esptool：韌體 → app0 @ 0x20000

    Note over Dev,ESP: 僅更新出廠應用程式
    Dev->>FF: python flash_factory.py
    FF->>ESP: esptool：factory.bin → CSV 偵測到的偏移量

    Note over Dev,GF: 顯示字型準備（建置時期）
    Dev->>GF: python generate_font.py 8x16 ./main
    GF-->>Dev: font8x16.c + font8x16.h
    Note over Dev: 使用新字型重新建置 factory 應用程式 → factory.bin

    Note over Dev,S2P: 除錯／截圖工作流程
    ESP->>SD: Factory 應用程式會寫入 snap000.raw、snap001.raw……
    Dev->>S2P: python snap2png.py snap*.raw
    S2P-->>Dev: snap000.png、snap001.png（可檢視的截圖）
```

---

## 相依套件與先決條件

| 相依套件 | 使用於 | 安裝方式 |
|---|---|---|
| Python ≥ 3.8 | 所有工具 | 系統 Python 或虛擬環境 |
| `esptool` | `flash_all.py`、`flash_factory.py` | `pip install esptool` |
| `pyserial` | `flash_all.py`、`flash_factory.py` | `pip install pyserial` |
| `Pillow` | `generate_font.py`、`snap2png.py` | `pip install pillow` |
| TTF 等寬字型 | `generate_font.py` | 系統提供或手動下載 |

> **建議字型**（供 `generate_font.py` 使用）：Zeh Fernando 的 *Perfect DOS VGA 437*（免費，完整支援 CP437）。  
> 下載：https://www.dafont.com/perfect-dos-vga-437.font  
> 以 8 px 高度的倍數效果最佳：`8x16`、`16x32`。

---

## 安裝程式目錄結構

燒錄指令碼會從相對於指令碼位置的 `installer/` 子目錄中，取用已預先建置好的二進位檔：

```
boards/pibot_pendant_v1_0/Factory/tools/
├── flash_all.py
├── flash_factory.py
├── installer/
│   ├── bootloader.bin     ← custom bootloader (see pibot_pendant_v1_0_bootloader.md)
│   ├── partitions.bin     ← compiled partition table binary
│   └── factory.bin        ← compiled factory app binary
├── generate_font/
│   └── generate_font.py
└── raw2png/
    └── snap2png.py
```

`installer/` 中的二進位檔為建置輸出：
- `bootloader.bin` 與 `factory.bin` — 由 `boards/pibot_pendant_v1_0/Factory/` 內執行 `idf.py build` 所產生
- `partitions.bin` — 由 `gen_esp32part.py` 根據專案的 `partitions*.csv` 所產生
- 主要韌體二進位檔 — 由根專案透過 `idf.py build` 另行建置

---

## 相關文件

| 文件 | 關係 |
|---|---|
| [pibot_pendant_v1_0_factory_app_main.md](pibot_pendant_v1_0_factory_app_main.md) | 在目標裝置上執行的內嵌 factory app；這些工具負責燒錄並支援它 |
| [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md) | `gfx.c` / `ili9341.c` — 使用 `generate_font.py` 產生的字型；輸出由 `snap2png.py` 解碼的 `.raw` 快照 |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | 由 `flash_all.py --recovery` 燒錄的客製 bootloader 二進位檔 |
| [Factory/factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md) | 整個 factory app 系統的深入技術參考 |
| [guides/tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | 全專案主機端工具指南（WebSocket 測試、橋接器、模擬器、建置腳本） |
| [guides/board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | 建置系統脈絡：分割區表配置、二進位檔路徑、變體系統 |
