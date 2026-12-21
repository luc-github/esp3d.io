---
title: "esp32s3_bzm_tft35_gt911_factory_app_main"
---

# esp32s3_bzm_tft35_gt911_factory_app_main

## 總覽

`esp32s3_bzm_tft35_gt911_factory_app_main` 模組是 **ESP32S3-BZM-TFT35-GT911** 開發板出廠／救援韌體的**應用程式邏輯核心**。它從專屬的 `factory` 快閃分割區執行，並提供可透過觸控操作的救援選單，讓現場操作人員與開發者能夠：

- 啟動特定的 OTA 應用程式分割區（`app0` 或 `app1`）
- 從 SD 卡燒錄新的韌體映像檔（`esp3dfw.bin` → `app0` 或 `app1`）
- 從 SD 卡燒錄 UI 資源映像檔（`ui_resources.bin` → `ui_resources` 分割區）
- 在進入救援模式前，還原由主韌體寫入的 OTA 後設資料備份

與 BSP 家族中大多數其他開發板不同，**ESP32S3-BZM-TFT35-GT911 沒有實體按鍵、編碼器或蜂鳴器**（全部皆為 `GPIO_NUM_NC`）。導覽完全透過 **GT911 電容式觸控螢幕**進行，操作方式為顯示畫面底部繪製的虛擬按鍵。所有硬體空操作（no-op）路徑都在驅動程式層級受到保護，因此程式碼與參考設計 `pibot_pendant_v1_0` 保持完全相同，若日後組裝了實體控制元件也能自動運作。

> **進入路徑**：出廠分割區只能透過主韌體中的 `[ESP444]FACTORY` 軟體命令進入。由於此開發板沒有實體 BOOT 按鍵可在重設時按住，因此沒有自訂的 bootloader 掛載點。關於主韌體所使用的開發板層級 BSP，請參見 [`esp32s3_bzm_tft35_gt911_bsp`](esp32s3_bzm_tft35_gt911_bsp.md)。

---

## 模組結構

本模組是 [`esp32s3_bzm_tft35_gt911_factory_app`](esp32s3_bzm_tft35_gt911_factory_app.md) 的子模組，包含兩個原始碼檔案：

| 檔案 | 用途 |
|------|---------|
| `boards/esp32s3_bzm_tft35_gt911/Factory/main/main.c` | 應用程式進入點、選單邏輯、OTA 操作、UI 繪製 |
| `boards/esp32s3_bzm_tft35_gt911/Factory/main/factory_log.h` | 編譯時期除錯記錄開關與 SD 堆疊靜音器 |

### 同層模組（相同父模組）

| 模組 | 職責 |
|--------|----------------|
| [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) | Framebuffer GFX API ＋ ST7796 SPI 顯示驅動程式 |
| [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | 按鍵（空操作）、編碼器（空操作）、GT911 觸控、蜂鳴器（空操作） |
| [`esp32s3_bzm_tft35_gt911_factory_app_storage`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | SD 卡掛載／卸載 |
| [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) | 主機端的燒錄與字型產生腳本 |

---

## 架構

### 高層元件關係

```mermaid
graph TD
    subgraph factory_app_main["esp32s3_bzm_tft35_gt911_factory_app_main（本模組）"]
        AM[app_main]
        ROB[restore_otadata_from_backup]
        DM[draw_menu / UI 繪製函式]
        THHT[touch_hint_hit_test]
        DB[dispatch_button]
        ESA[execute_selected_action]
        ABP[action_boot_partition]
        ASU[action_sd_update]
        ASUR[action_sd_update_res]
        ST[snapshot_take / snapshot_check]
    end

    subgraph display["factory_app_display"]
        GFX["gfx_*（繪圖、清除、輸出、快照）"]
        LCD[st7796_init / st7796_flush / st7796_backlight]
    end

    subgraph input["factory_app_input"]
        TOUCH[touch_init / touch_read - GT911]
        BTN[buttons_init / button_wait_press - 無操作]
        ENC[encoder_init / encoder_read - 無操作]
        BUZ[buzzer_init / buzzer_beep_short - 無操作]
    end

    subgraph storage["factory_app_storage"]
        SD[sdcard_mount / sdcard_unmount]
    end

    subgraph flash["ESP-IDF OTA API"]
        OTA[esp_ota_begin / write / end / set_boot_partition]
        PART[esp_partition_write / erase_range]
        EFLASH[esp_flash_read / write / erase_region]
    end

    AM --> ROB
    AM --> LCD
    AM --> GFX
    AM --> TOUCH
    AM --> BTN
    AM --> ENC
    AM --> BUZ
    AM --> DM
    AM --> DB
    DB --> ESA
    ESA --> ABP & ASU & ASUR
    ABP --> OTA
    ASU --> SD
    ASU --> OTA
    ASUR --> SD
    ASUR --> PART
    ROB --> EFLASH
    DM --> GFX
    THHT --> DB
    ST --> GFX
    ST --> SD
```

---

## 啟動與進入流程

出廠分区由主韌體的 `ESP444` 指令（`esp444.cpp`）啟用。在切換啟動分区之前，主韌體會：

1. 從 flash 位址 `0x10000` 讀取目前的 OTA 資料扇區
2. 將其寫入位於 `0xB000` 的備份扇區
3. 在備份位址 `0x40` 處寫入 magic 值 `0xAA55AA55` 作為標記
4. 將啟動分区設為 `factory` 並重新啟動

在接下來的第一次 `app_main` 呼叫時，`restore_otadata_from_backup()` 會偵測並還原這份備份，而且是在**任何其他初始化之前**進行，確保還原過程中若發生意外斷電，下次啟動時仍會回到正確的 OTA 分区。

```mermaid
sequenceDiagram
    participant Main as 主韌體（esp444.cpp）
    participant Boot as ESP-IDF 開機載入程式
    participant Factory as 出廠 app_main

    Main->>Main: 備份 otadata → 0xB000 + 魔術標記
    Main->>Boot: esp_ota_set_boot_partition("factory")
    Main->>Boot: esp_restart()
    Boot->>Factory: 啟動出廠分割區
    Factory->>Factory: restore_otadata_from_backup()
    Factory->>Factory: 偵測 0xB000 + 0x40 處的魔術標記
    Factory->>Factory: 抹除 0x10000，寫回 OTA 項目
    Factory->>Factory: 抹除備份磁區（0xB000）
    Factory->>Factory: st7796_init() + gfx_init()
    Factory->>Factory: 按鈕／編碼器／觸控／蜂鳴器初始化
    Factory->>Factory: 建立選單項目，probe_sd_files()
    Factory->>Factory: draw_menu()
    Factory->>Factory: 進入主事件迴圈
```

---

## OTA 備份／還原架構

```mermaid
graph LR
    subgraph flash_map["Flash 記憶體地圖（相關區域）"]
        BL["0x0000  Bootloader"]
        BACKUP["0xB000  備份磁區（4 KB）"]
        PT["0xC000  分割表"]
        NVS["0xD000  NVS"]
        OTADATA["0x10000 otadata（2 × 4 KB）"]
    end

    OTADATA -- "由主韌體備份\n（magic + entry1 + entry2）" --> BACKUP
    BACKUP -- "於啟動時由原廠 app_main 還原" --> OTADATA
```

### 限制

| 限制 | 值 | 原因 |
|------------|-------|--------|
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 位於 bootloader 結束之後、分割區表（`0xC000`）之前，且 4 KB 對齊 |
| `OTADATA_OFFSET` | `0x10000` | ESP-IDF otadata 的固定位置 |
| `OTADATA_ENTRY_SIZE` | `32 bytes` | 一筆 ESP-IDF OTA 狀態記錄 |
| `BACKUP_MAGIC` | `0xAA55AA55` 位於 `+0x40` | 還原前的存在性檢查 |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | 必須為 `y` | `esp_flash_erase_region` 指向第一個分割區之前的位址 |

> ⚠️ **移植注意事項**：將此 factory app 移植到 flash 配置不同的開發板時，請重新計算 `OTADATA_BACKUP_OFFSET`，並以相同的值同時更新本檔案與主韌體的 `esp444.cpp`。

---

## 選單系統

### 資料模型

```c
typedef struct {
    const char *label;     /* Display label */
    menu_action_t action;  /* Action dispatched by execute_selected_action */
    uint16_t color;        /* Text color when item is not selected */
} menu_item_t;
```

功能表項目會在啟動時，根據偵測到的分割區與 SD 卡內容動態建立：

| 標籤 | 動作 | 顯示時機 |
|-------|--------|-----------|
| `Boot app0` | `MENU_ACTION_BOOT_APP0` | 一律顯示 |
| `Boot app1` | `MENU_ACTION_BOOT_APP1` | 偵測到 `app1` 分割區 |
| `SD -> app0` | `MENU_ACTION_SD_UPDATE_APP0` | 一律顯示 |
| `SD -> app1` | `MENU_ACTION_SD_UPDATE_APP1` | 偵測到 `app1` 分割區 |
| `SD -> resources` | `MENU_ACTION_SD_UPDATE_RES` | 一律顯示 |

### 螢幕版面配置（320 × 480 直向）

```
┌────────────────────────────────┐  ← Y=0
│   Recovery vX.Y.Z  (title)    │  Y=13   CYAN
│ ─────────────────────────────  │  Y=40   separator
│   Active: <partition>          │  Y=53   YELLOW
│   SD: FW  RES                  │  Y=81   SD indicators
│ ─────────────────────────────  │  Y=104  separator
│                                │
│  [ Boot app0              ]    │  Y=111  (MENU_START_Y)
│  [ SD -> app0             ]    │  Y=151  each item H=40
│  [ SD -> app1             ]    │  Y=191
│  [ SD -> resources        ]    │  Y=231
│                                │
│ ─────────────────────────────  │  STATUS_Y − 7  separator
│   <status / "Power off">       │  STATUS_Y  footer zone
│ ─────────────────────────────  │  BTN_HINT_BASE_Y  separator
│   (↑)       (↓)       (✓)     │  BTN_HINT_CY  virtual buttons
└────────────────────────────────┘  ← Y=479
```

### 虛擬按鈕觸控區域

實體按鈕未焊接(`GPIO_NUM_NC`)。三個虛擬按鈕以圓形輪廓圖示的形式繪製在畫面底部。**觸控熱區是整個螢幕寬度的三分之一欄** —— 比繪製出的圓形大上許多的 —— 方便點擊。

```
Screen width: 320 px
│     col 0–106      │    col 107–213    │    col 214–320    │
│  BTN_1 (↑ Up)      │  BTN_2 (↓ Down)  │  BTN_3 (✓  OK)   │
│  CX1 = 60          │  CX2 = 160        │  CX3 = 260        │
│  BLUE              │  BLUE             │  GREEN            │
```

`touch_hint_hit_test(x, y)` 對任何 `y < BTN_HINT_BASE_Y` 都會回傳 `BTN_NONE`，確保對選單項目的點擊絕不會被誤判為按鈕按下。

---

## 輸入事件處理

```mermaid
flowchart TD
    LOOP([Main Loop]) --> SNAP{ENABLE_SNAPSHOT?}
    SNAP -- 是 --> SC[snapshot_check GPIO0]
    SNAP -- 否 --> ENC_RD
    SC --> ENC_RD[encoder_read - 在此開發板上無操作]
    ENC_RD -->|clicks > 0| MU[menu_move -1 向上]
    ENC_RD -->|clicks < 0| MD[menu_move +1 向下]
    ENC_RD -->|0| BTN_RD[button_wait_press 100ms - 無操作]
    MU --> BTN_RD
    MD --> BTN_RD
    BTN_RD -->|BTN_NONE| TOUCH_RD[touch_read GT911]
    BTN_RD -->|BTN_1/2/3| DISP[dispatch_button]
    TOUCH_RD -->|pressed AND not was_pressed| HIT[touch_hint_hit_test x y]
    TOUCH_RD -->|否則| LOOP
    HIT -->|BTN_NONE| LOOP
    HIT -->|BTN_1/2/3| FB[draw_button_hint_pressed\nbuzzer_beep_short\n80ms 延遲\ndraw_button_hints]
    FB --> DISP
    DISP -->|BTN_1| MU2[menu_move -1]
    DISP -->|BTN_2| MD2[menu_move +1]
    DISP -->|BTN_3| ESA[execute_selected_action]
    MU2 --> LOOP
    MD2 --> LOOP
    ESA --> LOOP
```

> **迴圈時序**：`button_wait_press(100)` 每次迭代最多會阻塞 100 ms。在此開發板上，由於實體按鈕會立即傳回 `BTN_NONE`，因此迴圈約以 100 ms 的節奏執行，可提供反應靈敏的觸控輪詢。

---

## 動作流程

### 開機分割區動作

```mermaid
sequenceDiagram
    participant UI as 選單 UI
    participant OTA as ESP-IDF OTA

    UI->>UI: show_status("Booting <label>...", CYAN)
    UI->>UI: vTaskDelay 500ms
    UI->>OTA: esp_partition_find_first(label)
    OTA-->>UI: 分割區控制代碼或 NULL
    alt 找到分割區
        UI->>OTA: esp_ota_set_boot_partition(part)
        UI->>UI: esp_restart()
    else 未找到
        UI->>UI: show_status("<label> not found!", RED)
        UI->>UI: 重新繪製選單
    end
```

### SD 韌體燒錄動作（`action_sd_update`）

```mermaid
sequenceDiagram
    participant UI as 選單 UI
    participant SD as SD 卡
    participant OTA as ESP-IDF OTA API

    UI->>SD: sdcard_mount()
    UI->>SD: fopen("/sdcard/esp3dfw.bin")
    UI->>UI: fseek → 取得檔案大小
    UI->>UI: 驗證大小 ≤ 分割區大小
    UI->>UI: draw_flashing_screen()
    UI->>OTA: esp_ota_begin(target_part, fw_size, &handle)
    loop 讀取 1 KB 區塊直到 EOF
        UI->>SD: fread(buf, 1024)
        UI->>OTA: esp_ota_write(handle, buf, len)
        UI->>UI: draw_progress(percent)
    end
    UI->>OTA: esp_ota_end(handle)
    UI->>OTA: esp_ota_set_boot_partition(target_part)
    UI->>SD: 重新命名 esp3dfw.bin → esp3dfw.ok
    UI->>SD: sdcard_unmount()
    UI->>UI: draw_result(success, "Success! Rebooting...")
    alt 成功
        UI->>UI: esp_restart()
    else 失敗
        UI->>SD: 重新命名 esp3dfw.bin → esp3dfw.bad
        UI->>UI: probe_sd_files() + draw_menu()
    end
```

### SD 資源燒錄動作（`action_sd_update_res`）

與韌體燒錄採用相同的模式，但直接使用 `esp_partition_erase_range()` + `esp_partition_write()` 寫入 `ui_resources` DATA 分割區（不使用 OTA handle）。燒錄前會先讀取並記錄二進位標頭（`ESP3` magic + 12 字元的變體字串），以便及早偵測出變體不符的情形（韌體類型或傳輸方式錯誤）。

---

## 顯示繪製函式

所有繪圖呼叫都透過 [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) 中定義的 GFX API 進行。

### 版面配置常數

| 常數 | 值 | 說明 |
|----------|-------|-------------|
| `SCREEN_WIDTH` | 320 | 直向顯示寬度（像素） |
| `SCREEN_HEIGHT` | 480 | 直向顯示高度（像素） |
| `FONT_WIDTH` | 11 | 每個字元行的像素數 |
| `FONT_HEIGHT` | 21 | 每個字元列的像素數 |
| `MENU_START_Y` | 111 | 第一個選單項目的 Y 座標 |
| `MENU_ITEM_H` | 40 | 每個選單項目列的高度 |
| `MENU_PAD_X` | 20 | 選單項目的水平內距 |
| `BTN_CIRCLE_R` | 27 | 虛擬按鈕圓形半徑 |
| `STATUS_Y` | `SCREEN_HEIGHT - 33 - BTN_HINT_H` | 頁尾訊息的 Y 座標 |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | 按鈕提示列的上緣 |

> 版面配置常數是相對於 240×320 參考版面（`pibot_pendant_v1_0`）放大 ×4/3，以符合 320×480 螢幕以及按比例放大的 11×21 字型。

### UI 函式參考

| 函式 | 說明 |
|----------|-------------|
| `draw_header()` | 清除螢幕、繪製雙邊框、標題與分隔線 |
| `draw_menu()` | 完整重繪選單：頁首 + 使用中的分割區 + SD 指示圖示 + 所有項目 + 頁尾 + 按鈕提示 |
| `draw_menu_item(index)` | 重新繪製單一選單項目，可含或不含選取反白 |
| `draw_sd_indicators()` | 若偵測到 SD 卡上有檔案，顯示 `FW`（綠色）及／或 `RES`（青色）徽章 |
| `draw_footer_zone()` | 狀態訊息，或在使用者未設定訊息時顯示「斷開電源以取消」 |
| `draw_flashing_screen()` | 全螢幕的燒錄進行中覆蓋畫面，並顯示「切勿斷開電源！」警告 |
| `draw_progress(percent)` | 外框式進度條 + 百分比文字 |
| `draw_result(success, msg)` | 綠色的成功或紅色的失敗結果訊息 |
| `draw_button_hints()` | 水平分隔線 + 三個圓形圖示，含 ↑ ↓ ✓ |
| `draw_button_hint_pressed(btn)` | 以紫色重新繪製單一按鈕，提供觸控按壓的視覺回饋 |
| `draw_circle(cx,cy,r,color)` | 中點圓演算法，僅繪製外框 |
| `draw_up_arrow(cx,cy,color)` | 以 (cx, cy) 為中心的上箭頭圖示，可完整置於 r=27 範圍內 |
| `draw_down_arrow(cx,cy,color)` | 以 (cx, cy) 為中心的下箭頭圖示，可完整置於 r=27 範圍內 |
| `draw_check_mark(cx,cy,color)` | 以 (cx, cy) 為中心的核取符號圖示，線條粗 4 px |

### 色彩配置

| 常數 | RGB565 值 | 用途 |
|----------|-------------|---------|
| `MENU_HIGHLIGHT` | 深藍 | 選取反白框 |
| `MENU_HIGHLIGHT_TXT` | 亮藍 | 已選取項目的文字 |
| `BTN_NAV_COLOR` | 藍 | 上／下按鈕圖示 |
| `BTN_OK_COLOR` | 綠 | OK／選取按鈕圖示 |
| `BTN_PRESSED_COLOR` | 紫 | 觸控按壓回饋 |

---

## 快照系統（選用）

以 `-DENABLE_SNAPSHOT` 編譯時，按下 **GPIO0**（評估轉接板上的 BOOT 按鈕）會觸發全螢幕擷取，並以原始像素檔案的形式儲存到 SD 卡。

```mermaid
flowchart TD
    GPIO0["snapshot_check 中偵測到 GPIO0 LOW"]
    DEBOUNCE["50ms 去抖動重新檢查"]
    MOUNT["sdcard_mount()"]
    NEXT["snap_find_next_number()\n→ 第一個可用的 snap###.raw"]
    BEGIN["gfx_snapshot_begin('/sdcard/snap###.raw')"]
    HEADER["寫入寬度＋高度標頭\n（2 × uint32 LE ＝ 8 位元組）"]
    PREFILL["以零預填像素區域"]
    REDRAW{燒錄進行\n中？}
    FLASH["draw_flashing_screen()\ndraw_progress(last_percent)"]
    MENU["draw_menu()\nshow_status（若有）"]
    END["gfx_snapshot_end() - fclose"]
    INCR["s_snapshot_count++"]
    RELEASE["等待 GPIO0 HIGH ＋ 50ms 去抖動"]

    GPIO0 --> DEBOUNCE --> MOUNT --> NEXT --> BEGIN
    BEGIN --> HEADER --> PREFILL --> REDRAW
    REDRAW -- 是 --> FLASH --> END
    REDRAW -- 否 --> MENU --> END
    END --> INCR --> RELEASE
```

快照檔案名稱為 `snap000.raw` 至 `snap999.raw`。`snap_find_next_number()` 會掃描 SD 卡上已有的檔案，找出第一個未使用的索引。raw 格式（寬＋高的 `uint32` 小端序標頭，後接 RGB565 像素資料，依列優先排列）可以使用 [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) 中的上位機工具轉換為 PNG。

---

## 日誌（`factory_log.h`）

此模組採用兩層式的日誌機制，與主韌體的 `esp3d_log` 系統完全獨立（請參見 [`factory_logging`](factory_logging.md)）：

```mermaid
graph LR
    FLAG{ENABLE_FACTORY_DEBUG_LOG\n於 CMakeLists.txt 中}
    FLAG -- 關閉 --> PROD["FACTORY_LOG_LEVEL = 0\nFACTORY_LOGD → 無動作\n套用 sdkconfig.prod_log\n（讓 ESP-IDF 的開機訊息保持安靜）"]
    FLAG -- 開啟  --> DEV["FACTORY_LOG_LEVEL = 1\nFACTORY_LOGD → ESP_LOGI\n僅使用基礎 sdkconfig"]
    BOTH["factory_log_silence_sd_stack()\n於 app_main 開頭呼叫\n→ 在執行期靜音 sdmmc / fatfs / sdspi\n標籤（兩種模式皆適用）"]
    PROD --> BOTH
    DEV  --> BOTH
```

| 巨集 / 函式 | 行為 |
|-----------------|----------|
| `FACTORY_LOGD(tag, fmt, ...)` | → 當 `FACTORY_LOG_LEVEL=1` 時使用 `ESP_LOGI`，否則為空操作 |
| `ESP_LOGW` / `ESP_LOGE` | 一律啟用，不受日誌層級影響 |
| `factory_log_silence_sd_stack()` | 在執行階段對 8 個 SD/FAT 驅動程式標籤呼叫 `esp_log_level_set(ESP_LOG_NONE)` |

SD 堆疊靜音器會作為 `app_main` 中的第一條陳述式被呼叫，以便即使在除組態建置下，也能抑制內部 SD 驅動程式的雜訊污染序列監控視窗。

---

## 硬體組態摘要

| 週邊裝置 | 介面 | 備註 |
|------------|-----------|-------|
| ST7796 顯示器 | SPI (`TFT_HOST`) | 320×480 直向、RGB565、SPI DMA 分段傳輸 |
| 顯示器 DC | GPIO `TFT_DC` | 資料/指令選擇 |
| 顯示器 RST | GPIO `TFT_RST` | 低電位有效，10 ms 脈衝，之後 120 ms 休眠 |
| 顯示器 CS | GPIO `TFT_CS` | SPI 晶片選擇 |
| 顯示器背光 | GPIO `TFT_LED` | 高電位有效；`st7796_init` 期間關閉，`gfx_init` 之後開啟 |
| GT911 觸控 | I2C (`TOUCH_I2C_PORT_IDX`) | SDA = `TOUCH_I2C_SDA_PIN`、SCL = `TOUCH_I2C_SCL_PIN` |
| GT911 RST | GPIO `TOUCH_RST_PIN` | 觸控控制器重置 |
| GT911 INT | GPIO `TOUCH_IRQ_PIN` | 中斷線（在工廠應用中以輪詢處理，無 ISR） |
| 實體按鈕 | `GPIO_NUM_NC` | 未焊接——`buttons_init` 跳過 GPIO 設定，`button_wait_press` 回傳 `BTN_NONE` |
| 旋轉編碼器 | `GPIO_NUM_NC` | 未焊接——`encoder_init` 提前返回，`encoder_read` 回傳 `0` |
| 蜂鳴器 | `GPIO_NUM_NC` | 未焊接——`buzzer_beep_short` 為空操作 |
| 快照觸發 | GPIO0 | 僅在編入 `ENABLE_SNAPSHOT` 時 |
| SD 卡 | SPI 或 SDIO | 透過 `sdcard_mount()` / `sdcard_unmount()` |

---

## SD 卡檔案慣例

| 路徑 | 用途 | 成功後 | 失敗後 |
|------|---------|---------------|---------------|
| `/sdcard/esp3dfw.bin` | 待燒錄的韌體映像檔 | 重新命名 → `esp3dfw.ok` | 重新命名 → `esp3dfw.bad` |
| `/sdcard/esp3dfw.ok` | 記錄上次成功燒錄韌體 | — | — |
| `/sdcard/esp3dfw.bad` | 記錄上次燒錄韌體失敗 | — | — |
| `/sdcard/ui_resources.bin` | 待燒錄的 UI 資源映像檔 | 重新命名 → `ui_resources.ok` | 重新命名 → `ui_resources.bad` |
| `/sdcard/ui_resources.ok` | 記錄上次成功燒錄資源 | — | — |
| `/sdcard/ui_resources.bad` | 記錄上次燒錄資源失敗 | — | — |
| `/sdcard/snap###.raw` | 螢幕快照（選填，`ENABLE_SNAPSHOT`） | — | — |

`probe_sd_files()` 會掛載 SD 卡，檢查 `esp3dfw.bin` 與 `ui_resources.bin` 是否存在，然後卸載。它會在啟動時以及任何燒錄失敗後再次被呼叫，以更新選單標題列中的 `FW`/`RES` 指示徽章。

---

## 與其他板子工廠應用的比較

本模組在架構上與參考實作 [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) 完全相同。板子專屬的差異僅限於：

| 面向 | ESP32S3-BZM-TFT35-GT911 | pibot_pendant_v1_0 |
|--------|-------------------------|---------------------|
| 顯示器驅動程式 | ST7796 SPI | ILI9341 SPI |
| 螢幕解析度 | 320 × 480 | 240 × 320 |
| 觸控控制器 | GT911 (I2C，電容式) | XPT2046 (SPI，電阻式) |
| 實體按鈕 | 無 (`GPIO_NUM_NC`) | 3× GPIO（已焊接） |
| 旋轉編碼器 | 無 (`GPIO_NUM_NC`) | 正交 PCNT 編碼器（已焊接） |
| 蜂鳴器 | 無 (`GPIO_NUM_NC`) | GPIO PWM 蜂鳴器（已焊接） |
| 開機程式勾點 | 未使用（僅軟體進入） | 開機時的 `is_button_pressed` |
| 字型尺寸 | 11 × 21 px（×4/3 縮放） | 8 × 16 px（參考值） |
| UI 版面配置縮放 | 相對於參考實作 ×4/3 | 參考值 |
| 自訂開機程式 | 不存在 | [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) |

---

## 相關文件

- [`esp32s3_bzm_tft35_gt911_factory_app`](esp32s3_bzm_tft35_gt911_factory_app.md) — 上層模組：完整工廠應用、所有同級模組、建置指令碼
- [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) — GFX API 與 ST7796 SPI 驅動程式
- [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) — GT911 觸控、按鈕（空操作）、編碼器（空操作）、蜂鳴器（空操作）
- [`esp32s3_bzm_tft35_gt911_factory_app_storage`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) — SD 卡掛載/卸載
- [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) — 主機端燒錄工具與 raw→PNG 轉換器
- [`esp32s3_bzm_tft35_gt911_bsp`](esp32s3_bzm_tft35_gt911_bsp.md) — 主韌體所使用的板級支援套件（BSP）
- [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) — 本模組所依據的參考實作
- [`factory_logging`](factory_logging.md) — 工廠應用共用的日誌慣例
- [`factory_update_actions_otadata`](factory_update_actions_otadata.md) — 各板共用的 OTA 資料備份/還原設計
- [`factory_update_actions_sd_flash`](factory_update_actions_sd_flash.md) — 基於 SD 的韌體與資源燒錄模式
