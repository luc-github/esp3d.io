---
title: "工廠視覺回饋模組"
---

# 工廠視覺回饋模組

**factory_visual_feedback** 模組是工廠還原應用程式的顯示繪製層。所有向操作者傳達
運作狀態的畫面元素都由它負責：「燒錄中…」警告畫面、即時進度條、成功／失敗結果橫幅、
選單標題列中的 SD 卡檔案指示圖示，以及按鈕提示列所使用的圓形／核對記號圖形元素。

它刻意保持輕量——本身不含任何狀態。所有關於*何時*繪製的決策都由同層模組
（[factory_menu_system](factory_menu_system.md)、
[factory_update_actions](factory_update_actions.md)）決定；本模組只負責決定*如何*
繪製。

---

## 目錄

1. [模組在工廠應用程式中的位置](#1-模組在工廠應用程式中的位置)
2. [元件架構](#2-元件架構)
3. [畫面區塊版面配置](#3-螢幕區域配置)
4. [函式參考](#4-功能參考)
5. [各開發板專屬縮放](#5-各開發板專屬的縮放)
6. [燒錄作業資料流](#6-燒錄操作資料流)
7. [繪圖圖層相依性](#7-圖形層相依性)
8. [Snapshot 整合](#8-快照整合)
9. [移植檢查清單](#9-移植檢查清單)

---

## 1. 模組在工廠應用程式中的位置

工廠還原應用程式（`boards/<board>/Factory/main/main.c`）被編譯為独立的 ESP-IDF
應用程式，佔用 `factory` OTA 分割區。當主韌體執行 `[ESP444]FACTORY` 時會進入此模式；
在 PiBot Pendant 上，則是在自訂 bootloader 於開機期間按住 BOOT 按鈕時進入。

`factory_visual_feedback` 是位於 `main.c` 之中的六個邏輯模組之一：

```mermaid
graph TD
    subgraph factory_core["工廠應用（main.c）"]
        FAE["factory_app_entry\n(app_main)"]
        FMS["factory_menu_system\n(draw_menu, menu_move …)"]
        FUA["factory_update_actions\n(action_sd_update …)"]
        FVF["factory_visual_feedback\n← 此模組 →"]
        FSN["factory_snapshot\n(snapshot_take …)"]
        FID["factory_input_dispatch\n(dispatch_button …)"]
    end

    FAE --> FMS
    FAE --> FID
    FID --> FMS
    FID --> FUA
    FUA --> FVF
    FMS --> FVF

    subgraph deps["支援模組"]
        GFX["factory_graphics\n(gfx.c)"]
        LCD["開發板 LCD 驅動程式\n(st7796 / st7262 / ili9341 …)"]
        SD["factory_sdcard\n(sdcard.c)"]
    end

    FVF --> GFX
    GFX --> LCD
    FUA --> SD
    FSN --> GFX
```

`factory_visual_feedback` 位於商業邏輯（更新動作、選單系統）
與原始像素輸出層（factory_graphics / `gfx.c`）之間。它對 FreeRTOS 任務或 OTA API
沒有向上的依賴。

---

## 2. 元件架構

```mermaid
classDiagram
    class factory_visual_feedback {
        +draw_flashing_screen()
        +draw_progress(int percent)
        +draw_result(bool success, const char* msg)
        +draw_sd_indicators()
        +draw_circle(int cx, int cy, int r, uint16_t color)
        +draw_check_mark(int cx, int cy, uint16_t color)
    }

    class factory_menu_system {
        +draw_menu()
        +draw_header()
        +draw_menu_item(int index)
        +draw_footer_zone()
        +draw_button_hints()
        +draw_button_hint_at(int cx, int cy, btn, color)
        +draw_button_hint_pressed(button_id_t btn)
        +draw_up_arrow(int cx, int cy, uint16_t color)
        +draw_down_arrow(int cx, int cy, uint16_t color)
    }

    class factory_graphics {
        +gfx_hline(x, y, w, color)
        +gfx_vline(x, y, h, color)
        +gfx_fill_rect(x, y, w, h, color)
        +gfx_rect(x, y, w, h, color)
        +gfx_draw_string(x, y, str, fg, bg)
        +gfx_clear(color)
        +gfx_flush(x0, y0, x1, y1, buf, n)
        +gfx_snapshot_begin(filepath)
        +gfx_snapshot_end()
    }

    class factory_update_actions {
        +action_sd_update(target_label)
        +action_sd_update_res()
        +action_boot_partition(label)
    }

    factory_visual_feedback --> factory_graphics : 呼叫 gfx_* 基礎繪圖函式
    factory_menu_system --> factory_visual_feedback : 呼叫 draw_circle\ndraw_check_mark\ndraw_sd_indicators
    factory_update_actions --> factory_visual_feedback : 呼叫 draw_flashing_screen\ndraw_progress\ndraw_result
    factory_menu_system --> factory_graphics : 直接呼叫 gfx_* 基礎繪圖函式
```

> **關鍵設計原則：** `draw_circle` 與 `draw_check_mark` 位於
> `factory_visual_feedback`，儘管它們是由 `factory_menu_system` 的
> `draw_button_hint_at` 所取用。這反映了歸屬權的概念——確認圖示在概念上
> 是一個「結果」符號。導覽箭頭（`draw_up_arrow`、`draw_down_arrow`）屬於
> 選單導覽，因此位於 `factory_menu_system`。

---

## 3. 螢幕區域配置

復原 UI 在所有開發板上都使用一致的區域配置圖。絕對像素座標會依開發板而
異（請參閱[開發板專屬縮放](#5-各開發板專屬的縮放)），但區域層級永遠是：

```
┌──────────────────────────────────────────────┐
│  ┌────────────────────────────────────────┐  │  ← double-border  (gfx_rect × 2)
│  │  Recovery VERSION            (CYAN)    │  │  y = 13
│  │  ─────────────────────────────────────  │  │  y = 40  (separator)
│  │  Active OTA partition label (YELLOW)   │  │  y = 53
│  │  SD: FW RES  ← draw_sd_indicators()   │  │  y = 81
│  │  ─────────────────────────────────────  │  │  y = 104 (separator)
│  │                                         │  │
│  │  ▶ Menu item 0              (WHITE)     │  │  MENU_START_Y
│  │    Menu item 1              (GRAY)      │  │  + MENU_ITEM_H
│  │    Menu item 2              (GRAY)      │  │  + MENU_ITEM_H × 2
│  │                                         │  │
│  │  ─────────────────────────────────────  │  │  STATUS_Y − 7
│  │  Status text                (YELLOW)   │  │  STATUS_Y
│  │  ─────────────────────────────────────  │  │  BTN_HINT_BASE_Y
│  │  ↑     ↓     ✓                          │  │  BTN_HINT_CY
│  └────────────────────────────────────────┘  │
└──────────────────────────────────────────────┘
```

### 閃爍畫面區域疊加

當呼叫 `draw_flashing_screen()` 時，頁首會保留，但其下方的所有內容都會被取代：

```
┌──────────────────────────────────────────────┐
│  Recovery VERSION              (CYAN)         │  ← draw_header() preserved
│  ───────────────────────────────────────────  │
│                                               │
│      Flashing firmware...     (YELLOW)        │  ← SCREEN_HEIGHT/2 − 13
│      Do NOT power off!        (RED)           │  ← SCREEN_HEIGHT/2 + 7
│                                               │
│  ┌─────────────────────────────────────────┐  │  ← draw_progress()
│  │  ███████████░░░░░░░░░░░░░░░░░░░░░░░░░  │  │    y = SCREEN_HEIGHT/2 + 27
│  └─────────────────────────────────────────┘  │    height = 27 px
│                   42%                         │
│                                               │
│      Success! Rebooting...    (GREEN)         │  ← draw_result()
│      — OR —                                   │    y = SCREEN_HEIGHT/2 + 93
│      FAILED! Power cycle.     (RED)           │
└──────────────────────────────────────────────┘
```

### 色彩編碼慣例

| 色彩  | 語意用途 |
|---------|-------------|
| 青色    | 標題／版本標籤 |
| 黃色  | 作用中分割區標籤、操作標題 |
| 綠色   | `"FW"` SD 指示器、進度條填充、成功結果 |
| 青色    | `"RES"` SD 指示器 |
| 白色   | 功能表項目（未選取）、進度條外框 |
| 灰色    | 功能表項目（已取消選取） |
| 藍色    | 導覽按鈕提示（↑ ↓） |
| 綠色    | 確認按鈕提示（✓） |
| 紫色    | 按鈕按下的視覺回饋 |
| 紅色     | `"Do NOT power off!"` 警告、失敗結果 |

---

## 4. 功能參考

### `draw_circle`

```c
static void draw_circle(int cx, int cy, int r, uint16_t color);
```

使用 **Bresenham 中點演算法**（Bresenham midpoint algorithm）繪製以 `(cx, cy)` 為圓心、半徑為 `r` 的 1 像素寬圓形輪廓。每次迭代都會發出八個寬度為 1 的對稱 `gfx_hline()` 呼叫，產生八個扇區鏡射的圓形，完全不使用浮點運算，且除了 `gfx_hline` 的線緩衝區批次處理已提供的效果之外，不會額外產生逐像素 LCD 刷新的開銷。

由 `draw_button_hint_at()`（位於 `factory_menu_system`）使用，用以繪製**雙重圓形**輪廓（`BTN_CIRCLE_R` 與 `BTN_CIRCLE_R − 1`），在每個虛擬按鈕圖示周圍形成 2 像素厚的圓環。

| 參數 | 說明 |
|-----------|-------------|
| `cx`, `cy` | 圓心在邏輯螢幕座標中的位置 |
| `r` | 半徑（像素） |
| `color` | RGB565 前景色 |

---

### `draw_check_mark`

```c
static void draw_check_mark(int cx, int cy, uint16_t color);
```

使用一連串 `gfx_hline()` 呼叫，在以 `(cx, cy)` 為中心的位置繪製 ✓ 核對符號。此標記的筆畫寬度為 4 像素，由兩個筆臂構成：

- **左筆臂** —— 較短，從左上方下降至頂點
- **右筆臂** —— 較長，從頂點上升至右上方
- **接合列** —— 在兩個筆臂之間乾淨地收合頂點

專供 `draw_button_hint_at()` 繪製 BTN_3（OK／確認）圖示使用。像素座標會依各開發板版本，按 `BTN_CIRCLE_R` 等比例縮放。

---

### `draw_flashing_screen`

```c
static void draw_flashing_screen(void);
```

繪製出工廠應用程式寫入 flash 時一律顯示的**全螢幕警告版面**：

1. 呼叫 `draw_header()`（由 `factory_menu_system` 擁有）— 清除畫布、繪製標題列與分隔線。
2. 在 `SCREEN_HEIGHT/2 − 13` 的位置，以**黃色**繪製操作標題字串（`s_flash_title`，由呼叫端設定）。
3. 在 `SCREEN_HEIGHT/2 + 7` 的位置，以**紅色**繪製 `"Do NOT power off!"`。

呼叫端會在呼叫前先設定標題：

```c
s_flash_title = "Flashing firmware...";
draw_flashing_screen();
```

> ⚠️ 會清除整個螢幕。必須只在破壞性燒錄作業的開始時呼叫。

---

### `draw_progress`

```c
static void draw_progress(int percent);
```

繪製或更新一個綠色進度條，帶有白色外框與百分比標籤。進度條外框**一律完整重繪**——這樣可確保
快照擷取無論在何時觸發，都能重現完整且一致的畫面。

| 元素 | 位置 |
|---------|----------|
| 進度條外框（WHITE） | `y = SCREEN_HEIGHT/2 + 27`，`h = 27 px`，`w = SCREEN_WIDTH − 53` |
| 綠色填充 | 外框內縮 3 px；寬度與 `percent` 成正比 |
| 百分比標籤（WHITE） | `y = bar_y + bar_h + 11`，置中；重繪前先清除文字區域 |

在 SD 讀寫迴圈中，每當百分比改變時呼叫：

```c
int percent = (int)((written * 100) / total_size);
if (percent != last_percent) {
    draw_progress(percent);
    last_percent = percent;
}
```

> **效能備註：** 每次快閃操作最多 100 次呼叫。每次呼叫會透過 `gfx.c` 的線緩衝區批次處理，
> 執行 2–3 次填滿矩形操作——對工廠應用程式而言這是可接受的，因為該程式執行時不會使用
> LVGL，也沒有任何並行的 UI 任務。

---

### `draw_result`

```c
static void draw_result(bool success, const char *success_msg);
```

在 `y = SCREEN_HEIGHT/2 + 93` 處繪製燒錄作業的最終結果，並會先清除該區域。

| `success` | 顯示文字 | 顏色 |
|-----------|---------------|--------|
| `true` | `success_msg`（例如 `"Success! Rebooting..."`） | GREEN |
| `false` | `"FAILED! Power cycle."`（寫死於程式碼中） | RED |

每次燒錄嘗試時，於 OTA 或分割區寫入迴圈完成後呼叫一次。

---

### `draw_sd_indicators`

```c
static void draw_sd_indicators(void);
```

在頁首區域繪製 SD 卡檔案可用性指示器。狀態變數
`sd_has_fw` 與 `sd_has_res` 由 [factory_update_actions](factory_update_actions.md) 中的
`probe_sd_files()` 設定；此函式只讀取它們。

版面配置（在頁首中靠右對齊）：

```
SD:                      FW     RES
(DARK GRAY label)    (GREEN)  (CYAN)
```

- 當 `/sdcard/esp3dfw.bin` 存在時，以綠色顯示 `"FW"`。
- 當 `/sdcard/ui_resources.bin` 存在時，以青色顯示 `"RES"`。
- 相對應的檔案不存在時，該標籤會個別省略。

每次功能表重新繪製時，都會由 `draw_menu()`（位於 `factory_menu_system`）呼叫。

---

## 5. 各開發板專屬的縮放

六種開發板實作共用相同的繪製邏輯，但會透過編譯期常數調整像素座標。
相對於 240×320 的直向參考尺寸，共有三種縮放家族：

```mermaid
graph LR
    subgraph REF["參考 - 240 × 320 直向"]
        R["pibot_pendant_v1_0\nesp32_2432s028r\n字型 8×16 | BTN_CIRCLE_R = 20"]
    end
    subgraph MED["中等 - 320 × 480 直向"]
        M["esp32_3248s035c\nesp32_3248s035r\n字型 11×21 | BTN_CIRCLE_R = 27\n(× 4/3 縮放)"]
    end
    subgraph SML["緊湊 - 272 × 480 邏輯直向"]
        S["esp32s3_4827s043c\n(480×272 玻璃，旋轉)\n字型 8×16 | BTN_CIRCLE_R = 22\n(× 0.85 縮放)"]
    end
    subgraph LRG["大型 - 800 × 480 / 480 × 272 邏輯"]
        L["esp32s3_8048_touch_lcd_7\nesp32s3_8048s043c\nesp32s3_8048s050c\n字型 12×24 | BTN_CIRCLE_R = 30\n(× 1.5 縮放)"]
    end
    REF -->|"× 4/3"| MED
    REF -->|"× 0.85"| SML
    REF -->|"× 1.5"| LRG
```

| 常數 | 240×320 參考值 | 320×480（3248s035） | 272×480（4827s043） | 800×480（8048 系列） |
|----------|:-----------:|:------------------:|:------------------:|:---------------------:|
| `FONT_WIDTH` | 8 | 11 | 8 | 12 |
| `FONT_HEIGHT` | 16 | 21 | 16 | 24 |
| `BTN_CIRCLE_R` | 20 | 27 | 22 | 30 |
| `MENU_START_Y` | 83 | 111 | 94 | 94 |
| `MENU_ITEM_H` | 30 | 40 | 34 | 34 |

### 觸控命中測試策略

`touch_hint_hit_test()` 函式會將點擊座標對應到三種按鈕區域其中之一。
直向原生與橫向旋轉的電路板會採用不同的策略：

```mermaid
flowchart TD
    T["touch_hint_hit_test(x, y)"]
    T --> C1{"y < BTN_HINT_BASE_Y?"}
    C1 -->|"是"| NONE["return BTN_NONE"]
    C1 -->|"否"| C2{"螢幕方向類別"}
    C2 -->|"直向原生\n(3248s035c/r, 4827s043c)"| P["將邏輯寬度除以 3\n欄 0 → BTN_1  (↑)\n欄 1 → BTN_2  (↓)\n欄 2 → BTN_3  (✓)"]
    C2 -->|"旋轉橫向\n(8048s043c, 050c, lcd7)"| L["使用圖示中心中點\nboundary_1_2 = (CX1 + CX2) / 2\nboundary_2_3 = (CX2 + CX3) / 2\n可避免在較寬的邏輯畫布上\n產生錯誤的欄位對應"]
```

> **為什麼會有差異？** 在 8048 系列的主機板上，邏輯畫布寬度可能為 800 px，
> 但三個按鈕圖示集中在螢幕中心 ±100 px 的範圍內。若將整個寬度三等分，
> 會使 BTN_1 與 BTN_3 落在錯誤的欄位。使用實際圖示中心之間的中點，
> 無論畫布寬度為何，都能得到正確的點擊區域。

---

## 6. 燒錄操作資料流

```mermaid
sequenceDiagram
    participant UA as factory_update_actions
    participant VF as factory_visual_feedback
    participant GFX as factory_graphics (gfx.c)
    participant LCD as LCD 驅動程式

    UA->>UA: 設定 s_flash_title 字串
    UA->>VF: draw_flashing_screen()
    VF->>GFX: gfx_clear(BLACK)，透過 draw_header()
    VF->>GFX: gfx_draw_string("燒錄中…", YELLOW)
    VF->>GFX: gfx_draw_string("請勿關閉電源！", RED)
    GFX->>LCD: SPI / I80 / RGB 刷新

    loop 從 SD 讀取 1 024 位元組的資料區塊
        UA->>UA: esp_ota_write() 或 esp_partition_write()
        alt 百分比已變更
            UA->>VF: draw_progress(percent)
            VF->>GFX: gfx_rect(進度條外框, WHITE)
            VF->>GFX: gfx_fill_rect(填滿, GREEN)
            VF->>GFX: gfx_draw_string("42%", WHITE)
            GFX->>LCD: 刷新
        end
    end

    UA->>VF: draw_result(ok, "成功！正在重新啟動…")
    VF->>GFX: gfx_fill_rect(清除區域, BLACK)
    VF->>GFX: gfx_draw_string(msg, GREEN 或 RED)
    GFX->>LCD: 刷新

    UA->>UA: esp_restart()  或  draw_menu()
```

### SD 指示器重新整理流程

```mermaid
sequenceDiagram
    participant UA as 工廠更新動作
    participant MS as 工廠選單系統
    participant VF as 工廠視覺回饋

    UA->>UA: probe_sd_files()
    Note over UA: 設定 sd_has_fw 與 sd_has_res

    UA->>MS: draw_menu()
    MS->>MS: draw_header()
    MS->>VF: draw_sd_indicators()
    Note over VF: 讀取 sd_has_fw / sd_has_res\n在標題列繪製 FW / RES 標籤
    MS->>MS: draw_menu_items()
    MS->>MS: draw_button_hints()
    Note over MS: 呼叫 draw_circle() + draw_check_mark()\n來自此模組
```

---

## 7. 圖形層相依性

本模組中的所有繪圖最終都會透過 `gfx.c` 呼叫。圖形層在此提供了五種基本圖形：

| 基本圖形 | 使用於 |
|-----------|---------|
| `gfx_hline(x, y, w, color)` | `draw_circle`、`draw_check_mark`、rect/string 輔助函式的內部繪製 |
| `gfx_fill_rect(x, y, w, h, color)` | `draw_progress`（長條填滿＋文字清除）、`draw_result`（區域清除） |
| `gfx_rect(x, y, w, h, color)` | `draw_progress`（長條外框） |
| `gfx_draw_string(x, y, str, fg, bg)` | `draw_flashing_screen`、`draw_progress`、`draw_result`、`draw_sd_indicators` |
| `gfx_clear(color)` | 透過 `factory_menu_system` 中的 `draw_header()` |

```mermaid
graph LR
    VF["factory_visual_feedback"]
    GFX["gfx.c\n(factory_graphics)"]
    SPI["ST7796 / ILI9341\n(SPI 驅動程式)"]
    I80["RM68120 / ST7796-I80\n(I80 並行)"]
    RGB["ST7262 / EK9716\n(RGB 並行)"]

    VF -->|"gfx_hline\ngfx_fill_rect\ngfx_rect\ngfx_draw_string"| GFX
    GFX -->|"SPI 開發板"| SPI
    GFX -->|"I80 開發板"| I80
    GFX -->|"RGB 開發板"| RGB
```

> 出廠應用程式**不使用** LVGL。所有繪圖都是透過 `gfx.c` 直接呼叫像素。
> 這樣可避免 LVGL 的堆積記憶體與任務相依性,讓復原應用程式維持輕量（程式碼小於 100 KB）
> 且具確定性。驅動程式層的詳細資訊請參見
> [`display_drivers_spi.md`](display_drivers_spi.md)、
> [`display_drivers_i80.md`](display_drivers_i80.md) 與
> [`display_drivers_rgb.md`](display_drivers_rgb.md)。

### RGB565 色彩格式

`gfx.c` 將所有色彩視為 16 位元 RGB565（`uint16_t`）。`gfx_hline()` 在寫入 SPI/I80 線緩衝區之前，
會在內部進行位元組交換，因此呼叫端一律傳遞原生的 RGB565 值。請使用 `gfx.h` 中定義的
`GFX_RGB565(r, g, b)` 巨集：

```c
#define GFX_RGB565(r, g, b) \
    (uint16_t)(((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3))
```

---

## 8. 快照整合

當定義了 `ENABLE_SNAPSHOT` 時,factory_snapshot 模組(由 BOOT 按鈕觸發)可以在任何時間點將 `.raw` 像素傾印擷取到 SD 卡。由於 `gfx_snapshot_begin()` 掛入的是所有 `gfx.c` 繪圖呼叫都會使用的同一條 `gfx_flush()` 路徑,因此在更新過程中擷取的快照,能準確複製目前螢幕顯示的狀態,而且完全不需要額外撰寫繪圖程式碼。

```mermaid
sequenceDiagram
    participant BTN as BOOT 按鈕 ISR
    participant FSN as 工廠快照
    participant GFX as 工廠繪圖 (gfx.c)
    participant SD as SD 卡
    participant VF as 工廠視覺回饋

    BTN->>FSN: snapshot_take()
    FSN->>GFX: gfx_snapshot_begin("/sdcard/snap.raw")
    Note over GFX: 寫入寬度與高度標頭\n以黑色像素預填檔案\n啟用雙輸出模式

    FSN->>VF: draw_flashing_screen() + draw_progress(last_percent)
    Note over VF: 重新繪製完整的當前畫面
    VF->>GFX: gfx_hline / gfx_fill_rect / …
    GFX->>SD: 將每次 flush 呼叫鏡像輸出至 .raw 檔案
    GFX-->>LCD: （亦如常傳送至顯示器）

    FSN->>GFX: gfx_snapshot_end()
    Note over GFX: 關閉 .raw 檔案\n停用雙輸出模式
```

### 快照安全繪製需求

`draw_progress` 的設計是**一律重新繪製進度條外框**（而不僅是填滿部分），
因此由 `snapshot_take()` 觸發的完整重繪能够重現完整的進度條，
而不會殘留孤立無依的填滿矩形：

```c
/* Always draw outline — required for consistent snapshot full-redraw */
gfx_rect(bar_x, bar_y, bar_w, bar_h, COLOR_WHITE);
/* Then draw proportional fill */
gfx_fill_rect(bar_x + 3, bar_y + 3, fill_w, bar_h - 6, COLOR_GREEN);
```

---

## 9. 移植檢查清單

在為工廠應用程式新增開發板時：

```mermaid
flowchart TD
    A["判斷邏輯螢幕尺寸\n（原生直向或旋轉後的橫向？）"] --> B
    B["在 main.c 中設定 SCREEN_WIDTH / SCREEN_HEIGHT\n（旋轉後的邏輯方向）"] --> C
    C["選擇縮放方案\n（見 §5 表格）"] --> D
    D["設定 FONT_WIDTH / FONT_HEIGHT\nBTN_CIRCLE_R\nMENU_START_Y / MENU_ITEM_H\nSTATUS_Y 公式"] --> E
    E{"邏輯寬度 > 約 500 px？"}
    E -->|"是－寬畫布"| F["使用以中點為基準的點擊測試\nboundary_1_2 = (CX1 + CX2) / 2\nboundary_2_3 = (CX2 + CX3) / 2"]
    E -->|"否－窄畫布"| G["使用 SCREEN_WIDTH / 3 的點擊測試"]
    F --> H["驗證 draw_check_mark\n能完整落在 BTN_CIRCLE_R 內\n（最大像素跨度 ≤ 2 × r）"]
    G --> H
    H --> I["建置原廠應用程式\n燒錄並目視確認所有區域"]
```

**每塊板子都必須驗證的關鍵偏移量：**

| 檢查項目 | 應注意的事項 |
|-------|-----------------|
| `draw_progress` 進度條 | 完整可見；未被 `STATUS_Y` 或按鈕列裁切 |
| `draw_result` 文字 | 在 `SCREEN_HEIGHT/2 + 93` 處可見；未與按鈕列重疊 |
| `draw_sd_indicators` 右緣 | 靠右對齊的標籤不會超出螢幕寬度 |
| `draw_check_mark` 頂點 | 轉折列與 BTN_CIRCLE_R 的視覺中心對齊 |
| `draw_circle` 雙環 | `BTN_CIRCLE_R` 與 `BTN_CIRCLE_R − 1` 的圓環都完整位於螢幕內 |
