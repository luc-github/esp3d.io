---
title: "esp32s3_hmi43v3_factory_app_main"
---

# esp32s3_hmi43v3_factory_app_main

## 總覽

`esp32s3_hmi43v3_factory_app_main` 模組是 **ESP32S3-HMI43V3** 開發板出廠／救援韌體的**應用程式邏輯核心**。它執行於專屬的 `factory` 快閃分割區，並提供可透過觸控操作的救援選單，讓開發者與現場操作人員能夠：

- 開機進入特定的 OTA 應用程式分割區（`app0` 或 `app1`）
- 從 SD 卡燒錄新的韌體映像檔（`esp3dfw.bin` → `app0` 或 `app1`）
- 從 SD 卡燒錄 UI 資源映像檔（`ui_resources.bin` → `ui_resources` 分割區）
- 在進入救援模式前，還原由主韌體所寫入的 OTA 後設資料備份

**開發板專屬特性：**

- **沒有實體按鍵、編碼器或蜂鳴器** — 在此開發板上全部為 `GPIO_NUM_NC`。導覽完全透過 **GT911 電容式觸控螢幕**，以顯示畫面底部算繪的三個虛擬按鍵圖示來完成。
- **RM68120 顯示器**透過 **Intel 8080（i80）並列匯流排**驅動，與 BSP 家族中多數使用 SPI 的其他開發板不同。
- **TCA9554 IO 延伸器**（I²C）控制 LCD 背光致能位元與 GT911 觸控重定位元 — 必須在顯示器驅動程式與觸控控制器**之前**完成初始化。
- **僅能以軟體方式進入出廠模式**：只能透過主韌體中的 `[ESP444]FACTORY` 軟體命令進入此分割區。由於沒有實體 BOOT 按鍵可在重設時按住，因此沒有自訂開機載入程式的鉤子（`ENABLE_CUSTOM_BOOT_LOADER = OFF`）。
- **邏輯畫布**：玻璃實體上為 480 × 272（橫向），但吊掛式外殼以旋轉 90° 的方式安裝，因此 `gfx` 邏輯畫布為 **272 × 480 直向** — 與 `esp32_3248s035r` 及 `esp32s3_bzm_tft35_gt911` 相同拓撲。版面配置常數是以 320 × 480 直向為基準，按比例 ×0.85 縮放。

> 關於主韌體所使用的開發板層級 BSP，請參見 [`esp32s3_hmi43v3_bsp`](esp32s3_hmi43v3_bsp.md)。關於 RM68120 面板驅動程式，請參見 [`display_i80_drivers`](display_i80_drivers.md)。

---

## 模組結構

此模組為 [`esp32s3_hmi43v3_factory_app`](esp32s3_hmi43v3_factory_app.md) 的子模組，包含兩個原始碼檔案：

| 檔案 | 用途 |
|------|---------|
| `boards/esp32s3_hmi43v3/Factory/main/main.c` | 應用程式進入點、選單邏輯、OTA 操作、UI 算繪 |
| `boards/esp32s3_hmi43v3/Factory/main/factory_log.h` | 編譯期除錯記錄開關與 SD 堆疊靜音器 |

### 兄弟模組（相同父模組）

| 模組 | 職責 |
|--------|----------------|
| [`esp32s3_hmi43v3_factory_app_display`](esp32s3_hmi43v3_factory_app_display.md) | Framebuffer GFX API（`gfx.c`）+ RM68120 flush-ready 回呼（`rm68120.c`） |
| [`esp32s3_hmi43v3_factory_app_input`](esp32s3_hmi43v3_factory_app_input.md) | 按鍵（無操作）、編碼器（無操作）、GT911 觸控、蜂鳴器（無操作） |
| [`esp32s3_hmi43v3_factory_app_storage`](esp32s3_hmi43v3_factory_app_storage.md) | SD 卡掛載／卸載 |
| [`esp32s3_hmi43v3_factory_app_tools`](esp32s3_hmi43v3_factory_app_tools.md) | 主機端燒錄腳本、字型產生器、快照轉換器 |

---

## 架構

### 高層元件關係

```mermaid
graph TD
    subgraph factory_app_main["esp32s3_hmi43v3_factory_app_main（此模組）"]
        AM[app_main]
        ROB[restore_otadata_from_backup]
        DM["draw_menu／UI 繪製函式"]
        THHT[touch_hint_hit_test]
        DB[dispatch_button]
        ESA[execute_selected_action]
        ABP[action_boot_partition]
        ASU[action_sd_update]
        ASUR[action_sd_update_res]
        ST["snapshot_take／snapshot_check（可選）"]
    end

    subgraph display["factory_app_display"]
        GFX["gfx_*（繪圖、清除、輸出、快照）"]
        LCD["rm68120_init / rm68120_flush_ready_cb"]
    end

    subgraph input["factory_app_input"]
        TOUCH["touch_init / touch_read - GT911"]
        BTN["buttons_init / button_wait_press - 無動作"]
        ENC["encoder_init / encoder_read - 無動作"]
        BUZ["buzzer_init / buzzer_beep_short - 無動作"]
    end

    subgraph storage["factory_app_storage"]
        SD[sdcard_mount / sdcard_unmount]
    end

    subgraph hw["主機板硬體（I2C 鏈）"]
        I2C[bus_i2c_init]
        TCA[io_tca9554_configure]
    end

    subgraph flash["ESP-IDF OTA API"]
        OTA["esp_ota_begin / write / end / set_boot_partition"]
        PART["esp_partition_write / erase_range"]
        EFLASH["esp_flash_read / write / erase_region"]
    end

    AM --> ROB
    AM --> I2C --> TCA --> LCD
    AM --> GFX
    AM --> TOUCH & BTN & ENC & BUZ
    AM --> DM
    AM --> DB
    DB --> ESA
    ESA --> ABP & ASU & ASUR
    ABP --> OTA
    ASU --> SD & OTA
    ASUR --> SD & PART
    ROB --> EFLASH
    DM --> GFX
    THHT --> DB
    ST --> GFX & SD
```

---

## 開機與進入流程

出廠分割區是由主韌體的 `ESP444` 指令（`esp444.cpp`）所啟用。在切換開機分割區之前，主韌體：

1. 從 flash 偏移位置 `0x10000` 讀取目前的 OTA 資料磁區
2. 將其寫入位於 `0xB000` 的備份磁區
3. 在備份偏移位置 `0x40` 處，以魔術值 `0xAA55AA55` 標記該備份
4. 將開機分割區設為 `factory` 並重新開機

在下一次呼叫 `app_main` 時，`restore_otadata_from_backup()` 會偵測並還原這份備份，而且**早於任何其他初始化**，確保在還原過程中發生意外斷電時，下次開機仍會回到正確的 OTA 分割區。

```mermaid
sequenceDiagram
    participant Main as 主韌體（esp444.cpp）
    participant Boot as ESP-IDF 開機載入程式
    participant Factory as 出廠版 app_main

    Main->>Main: 備份 otadata 至 0xB000 + magic 標記
    Main->>Boot: esp_ota_set_boot_partition("factory")
    Main->>Boot: esp_restart()
    Boot->>Factory: 啟動 factory 分割區
    Factory->>Factory: factory_log_silence_sd_stack()
    Factory->>Factory: restore_otadata_from_backup()
    Factory->>Factory: 偵測 0xB040 處的 magic
    Factory->>Factory: 抹除 0x10000，回寫 OTA 項目
    Factory->>Factory: 抹除備份磁區（0xB000）
    Factory->>Factory: bus_i2c_init() - 共用 I2C 匯流排
    Factory->>Factory: io_tca9554_configure() - 背光開啟 + 觸控重置釋放
    Factory->>Factory: rm68120_init() + gfx_init()
    Factory->>Factory: 按鈕 / 編碼器 / 觸控 / 蜂鳴器 初始化
    Factory->>Factory: 偵測分割區，建立選單項目
    Factory->>Factory: probe_sd_files()
    Factory->>Factory: draw_menu()
    Factory->>Factory: 進入主事件迴圈
```

> **在此開發板上，I2C 初始化順序至關重要**：TCA9554 IO 擴充器控制著 LCD 背光致能位元與 GT911 觸控重設位元。在 `rm68120_init()` 之前先初始化它，可確保繪製第一張畫面時背光已開啟，且觸控 IC 在 `touch_init()` 之前已脫離重設狀態。

---

## OTA 備份／還原架構

```mermaid
graph LR
    subgraph flash_map["Flash 地圖（相關區域）"]
        BL["0x0000  Bootloader"]
        BACKUP["0xB000  備份磁區（4 KB）"]
        PT["0xC000  分割表"]
        NVS["0xD000  NVS"]
        OTADATA["0x10000 otadata（2 x 4 KB）"]
    end

    OTADATA -- "backed up by main firmware\n(magic + entry1 + entry2)" --> BACKUP
    BACKUP -- "restored by factory app_main\non startup" --> OTADATA
```

### 限制條件

| 限制 | 值 | 原因 |
|------------|-------|--------|
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 位於開機程式結束之後、分割區表格（`0xC000`）之前，且為 4 KB 對齊 |
| `OTADATA_OFFSET` | `0x10000` | ESP-IDF otadata 的固定位置 |
| `OTADATA_ENTRY_SIZE` | `32 bytes` | 一筆 ESP-IDF OTA 狀態記錄 |
| `BACKUP_MAGIC` | `0xAA55AA55` 位於 `+0x40` | 還原前的存在性檢查 |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | 必須為 `y` | `esp_flash_erase_region` 的目標位址位於第一個分割區之前 |

> **移植備註**：將此出廠應用程式調整到採用不同快閃記憶體配置的開發板時，請重新計算 `OTADATA_BACKUP_OFFSET`，並以相同的值同時更新本檔案與主韌體的 `esp444.cpp`。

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

選單項目是在啟動時，依偵測到的分割區動態建立：

| 標籤 | 動作 | 顯示時機 |
|-------|--------|-----------|
| `Boot app0` | `MENU_ACTION_BOOT_APP0` | 一律顯示 |
| `Boot app1` | `MENU_ACTION_BOOT_APP1` | 偵測到 `app1` 分割區 |
| `SD -> app0` | `MENU_ACTION_SD_UPDATE_APP0` | 一律顯示 |
| `SD -> app1` | `MENU_ACTION_SD_UPDATE_APP1` | 偵測到 `app1` 分割區 |
| `SD -> resources` | `MENU_ACTION_SD_UPDATE_RES` | 一律顯示 |

### 螢幕版面配置（272 x 480 直向邏輯畫布）

版面配置常數是以 320 x 480 直向參考版面（`esp32_3248s035r` / `esp32s3_bzm_tft35_gt911`）為基準，按 x0.85 縮放。邊框與外框粗細的常數值（1-2 px 內縮）則維持不縮放。

```
+------------------------------+  <- Y=0
|   Recovery vX.Y.Z  (title)  |  Y=13   CYAN
| ---------------------------  |  Y=40   separator
|   Active: <partition>        |  Y=45   YELLOW
|   SD: FW  RES                |  Y=68   SD indicators
| ---------------------------  |  Y=88   separator
|                              |
|  [ Boot app0              ]  |  Y=94   (MENU_START_Y)
|  [ Boot app1              ]  |  Y=128  each item H=34
|  [ SD -> app0             ]  |  Y=162
|  [ SD -> app1             ]  |  Y=196
|  [ SD -> resources        ]  |  Y=230
|                              |
| ---------------------------  |  STATUS_Y-7  separator
|   <status / "Power off">    |  STATUS_Y  footer zone
| ---------------------------  |  BTN_HINT_BASE_Y  separator
|   (UP)    (DOWN)    (OK)    |  BTN_HINT_CY  virtual buttons
+------------------------------+  <- Y=479
```

### 虛擬按鈕觸控區域

實體按鈕未焊接（`GPIO_NUM_NC`）。三個虛擬按鈕以雙圓圈圖示（半徑 30 px）繪製，並在螢幕底部以置中的箭頭／核取圖示呈現。

觸控熱區使用**圖示中心之間的中點**作為欄位邊界，而非將螢幕寬度三等分。這是必要的，因為在寬 272 px 的畫布上，三個圖示（位於 `W/2-100`、`W/2`、`W/2+100`，即 x=36、x=136、x=236）集中在中間。若改用螢幕寬度三等分，會將 BTN_1 與 BTN_3 錯誤對應到錯誤的欄位：

```
Screen width: 272 px
|  x < 86   |  86 <= x < 186  |  x >= 186  |
|  BTN_1 UP |   BTN_2 DOWN    |  BTN_3 OK  |
|  CX1=36   |    CX2=136      |  CX3=236   |
|   BLUE    |     BLUE        |   GREEN    |
```

`touch_hint_hit_test(x, y)` 對任何 `y < BTN_HINT_BASE_Y` 都傳回 `BTN_NONE`，因此選單項目上的點擊永遠不會被誤判為按鈕按下。

---

## 輸入事件處理

```mermaid
flowchart TD
    LOOP([Main Loop]) --> SNAP{ENABLE_SNAPSHOT?}
    SNAP -- 是 --> SC[snapshot_check GPIO0]
    SNAP -- 否 --> ENC_RD
    SC --> ENC_RD["encoder_read - 在此開發板上無操作"]
    ENC_RD -->|clicks > 0| MU[menu_move -1 UP]
    ENC_RD -->|clicks < 0| MD[menu_move +1 DOWN]
    ENC_RD -->|0| BTN_RD["button_wait_press 100ms - 無操作"]
    MU --> BTN_RD
    MD --> BTN_RD
    BTN_RD -->|BTN_NONE| TOUCH_RD[touch_read GT911]
    BTN_RD -->|BTN_1/2/3| DISP[dispatch_button]
    TOUCH_RD -->|已按下 AND 非 was_pressed| HIT[touch_hint_hit_test x y]
    TOUCH_RD -->|否則| LOOP
    HIT -->|BTN_NONE| LOOP
    HIT -->|BTN_1/2/3| FB["draw_button_hint_pressed\nbuzzer_beep_short\n80ms delay\ndraw_button_hints"]
    FB --> DISP
    DISP -->|BTN_1| MU2[menu_move -1]
    DISP -->|BTN_2| MD2[menu_move +1]
    DISP -->|BTN_3| ESA[execute_selected_action]
    MU2 --> LOOP
    MD2 --> LOOP
    ESA --> LOOP
```

> **迴圈時序**：`button_wait_press(100)` 最多會阻塞 100 ms。在此電路板上，實體按鈕會立即回傳 `BTN_NONE`，因此迴圈大約以 100 ms 的節奏執行——對於觸控輪詢而言反應相當靈敏。觸控處理常式使用前緣偵測（`pressed && !touch_was_pressed`），確保每次輕觸只觸發一次。

---

## 動作流程

### 開機分割區動作

```mermaid
sequenceDiagram
    participant UI as 選單 UI
    participant OTA as ESP-IDF OTA

    UI->>UI: show_status("Booting label...", CYAN)
    UI->>UI: vTaskDelay 500ms
    UI->>OTA: esp_partition_find_first(label)
    OTA-->>UI: 分割區控制代碼或 NULL
    alt 找到分割區
        UI->>OTA: esp_ota_set_boot_partition(part)
        UI->>UI: esp_restart()
    else 未找到
        UI->>UI: show_status("label not found!", RED)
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
    UI->>UI: 使用 fseek 取得檔案大小，驗證 <= 分割區大小
    UI->>UI: draw_flashing_screen()
    UI->>OTA: esp_ota_begin(target_part, fw_size, &handle)
    loop 讀取 1 KB 區塊直到 EOF
        UI->>SD: fread(buf, 1024)
        UI->>OTA: esp_ota_write(handle, buf, len)
        UI->>UI: draw_progress(percent)
    end
    UI->>OTA: esp_ota_end(handle)
    UI->>OTA: esp_ota_set_boot_partition(target_part)
    alt 成功
        UI->>SD: 將 esp3dfw.bin 重新命名為 esp3dfw.ok
        UI->>SD: sdcard_unmount()
        UI->>UI: draw_result(true, "Success! Rebooting...")
        UI->>UI: esp_restart()
    else 失敗
        UI->>SD: 將 esp3dfw.bin 重新命名為 esp3dfw.bad
        UI->>SD: sdcard_unmount()
        UI->>UI: draw_result(false, ...)
        UI->>UI: probe_sd_files() + draw_menu()
    end
```

### SD 資源燒錄動作（`action_sd_update_res`）

採用相同的 SD 掛載 → 開啟 → 驗證 → 抹除 → 寫入 → 重新命名流程，但目標是 `ui_resources` DATA 分割區，直接透過 `esp_partition_erase_range()` + `esp_partition_write()` 進行（不需要 OTA 控制代碼）。

另外多了一個步驟：燒錄前會從 `ui_resources.bin` 的開頭讀取 **16 位元組的建置標頭**，並將其記錄到日誌。標頭格式為 `"ESP3"`（4 位元組）＋ 12 字元的變體字串。這可以在早期就偵測出變體不匹配的問題（韌體類型或螢幕解析度錯誤）。缺少標頭的舊版二進位檔會發出警告並繼續執行。

---

## 螢幕繪製函式

所有繪圖呼叫都透過 [`esp32s3_hmi43v3_factory_app_display`](esp32s3_hmi43v3_factory_app_display.md) 中定義的 GFX API。

### 版面配置常數

| 常數 | 值 | 說明 |
|----------|-------|-------------|
| `SCREEN_WIDTH` | 272 | 邏輯直向寬度（像素） |
| `SCREEN_HEIGHT` | 480 | 邏輯直向高度（像素） |
| `FONT_WIDTH` | 12 | 每個字元欄的像素數 |
| `FONT_HEIGHT` | 24 | 每個字元列的像素數 |
| `MENU_START_Y` | 94 | 第一個選單項目的 Y 座標 |
| `MENU_ITEM_H` | 34 | 每個選單項目列的高度 |
| `MENU_PAD_X` | 20 | 選單項目的水平內距 |
| `BTN_CIRCLE_R` | 30 | 虛擬按鈕圓形半徑 |
| `BTN_HINT_H` | 69 | 按鈕提示列的總高度 |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | 按鈕提示列的上緣 |
| `BTN_HINT_CX1/2/3` | `W/2-100`, `W/2`, `W/2+100` | 按鈕圖示中心的 X 座標 |
| `STATUS_Y` | `SCREEN_HEIGHT - 28 - BTN_HINT_H` | 頁脚訊息的 Y 座標 |

### UI 函式參考

| 函式 | 說明 |
|----------|-------------|
| `draw_header()` | 清除螢幕、繪製雙層邊框、版本標題（CYAN）、水平分隔線 |
| `draw_menu()` | 完整重繪選單：頁首＋目前分割區（YELLOW）＋SD 指示圖示＋所有項目＋頁脚＋按鈕提示 |
| `draw_menu_item(index)` | 重繪單一選單項目，可含或不含深藍色選取反白與亮藍色文字 |
| `draw_sd_indicators()` | 若偵測到 SD 卡上有檔案，顯示 `FW`（綠色）及／或 `RES`（青色）徽章 |
| `draw_footer_zone()` | 顯示目前的狀態訊息，若無則顯示 `"Power off to cancel"`（深灰色） |
| `draw_flashing_screen()` | 燒錄進行中的全螢幕覆蓋畫面：標題（YELLOW）＋ `"Do NOT power off!"`（RED） |
| `draw_progress(percent)` | 白色外框進度條，內部以綠色填充，下方顯示百分比文字 |
| `draw_result(success, msg)` | 綠色的成功字串，或紅色的 `"FAILED! Power cycle."` 結果行 |
| `draw_button_hints()` | 水平分隔線＋三個雙圓圈圖示，內含上／下／勾號圖示 |
| `draw_button_hint_pressed(btn)` | 以紫色重繪單一按鈕，作為觸控按壓的視覺回饋 |
| `draw_circle(cx, cy, r, color)` | 中點圓演算法，僅繪製外框 |
| `draw_up_arrow(cx, cy, color)` | 以 (cx, cy) 為中心的上箭頭，依 r=30 縮放 |
| `draw_down_arrow(cx, cy, color)` | 以 (cx, cy) 為中心的下箭頭，依 r=30 縮放 |
| `draw_check_mark(cx, cy, color)` | 勾號，筆畫粗 4 px，依 r=30 縮放 |

### 色彩配置

| 常數 | RGB | 用途 |
|----------|-----|---------|
| `MENU_HIGHLIGHT` | 深藍（0, 80, 160） | 選取反白方塊的背景 |
| `MENU_HIGHLIGHT_TXT` | 亮藍（80, 160, 255） | 已選取項目的文字 |
| `BTN_NAV_COLOR` | 藍（100, 160, 255） | 靜止狀態的上／下按鈕圖示 |
| `BTN_OK_COLOR` | 綠（100, 220, 100） | 靜止狀態的 OK／選取按鈕圖示 |
| `BTN_PRESSED_COLOR` | 紫（180, 80, 220） | 按壓回饋期間的任何按鈕 |

---

## 快照系統（選用）

以 `ENABLE_SNAPSHOT` 編譯時，按下 **GPIO0**（評估轉接板上的 BOOT 按鈕）會觸發全螢幕擷取，並以原始像素檔案儲存到 SD 卡。開發與 QA 期間可在不連接 USB 的情況下，擷取工廠 UI 狀態。

```mermaid
flowchart TD
    GPIO0["snapshot_check 中偵測到 GPIO0 LOW"]
    DEBOUNCE["50ms 去彈跳後重新檢查"]
    MOUNT["sdcard_mount()"]
    NEXT["snap_find_next_number()\n掃描 snap000.raw 至 snap999.raw\n回傳第一個缺少的編號"]
    BEGIN["gfx_snapshot_begin('/sdcard/snapNNN.raw')"]
    REDRAW{燒錄\n進行中？}
    FLASH["draw_flashing_screen()\ndraw_progress(last_percent)"]
    MENU["draw_menu()\nshow_status（若有）"]
    END["gfx_snapshot_end() - fclose"]
    INCR["s_snapshot_count++"]
    WAIT["等待 GPIO0 釋放 + 50ms 去彈跳"]

    GPIO0 --> DEBOUNCE --> MOUNT --> NEXT --> BEGIN --> REDRAW
    REDRAW -- 是 --> FLASH --> END
    REDRAW -- 否 --> MENU --> END
    END --> INCR --> WAIT
```

原始檔案可使用 [`esp32s3_hmi43v3_factory_app_tools`](esp32s3_hmi43v3_factory_app_tools.md) 中的 `snap2png.py` 轉換為 PNG。

---

## 日誌閘門（`factory_log.h`）

### `FACTORY_LOGD` 巨集

由 `FACTORY_LOG_LEVEL` 控制（透過 `CMakeLists.txt` 中的 `ENABLE_FACTORY_DEBUG_LOG` 設定），與 sdkconfig 日誌上限無關：

| `FACTORY_LOG_LEVEL` | `FACTORY_LOGD` 行為 |
|---------------------|------------------------|
| `0`（預設／生產） | 展開為無操作；僅 `ESP_LOGW` / `ESP_LOGE` 保持作用 |
| `1`（除錯建置） | 展開為 `ESP_LOGI`；所有日誌層級作用 |

ESP-IDF 內部日誌（啟動橫幅、spi_flash、sdmmc……）在生產環境中由建置時套用的獨立 `sdkconfig.prod_log` 覆疊設定靜音——這些日誌在 `app_main()` 之前觸發，無法在執行階段進行閘控。

### `factory_log_silence_sd_stack()`

在 `app_main()` 中最先呼叫。於執行階段使用 `esp_log_level_set(..., ESP_LOG_NONE)` 動態靜音 SD/FAT 驅動程式日誌標籤：`sdmmc`、`vfs_fat_sdmmc`、`sdmmc_periph`、`sdmmc_req`、`sdmmc_common`、`fatfs`、`sdspi`、`sd_diskio`。這可防止 SD 堆疊在 `FACTORY_LOG_LEVEL=1` 將 sdkconfig 上限提升至所有項目皆為 INFO 的除錯建置中變得過於冗長。

---

## 與參考電路板（`pibot_pendant_v1_0`）的主要差異

| 面向 | `pibot_pendant_v1_0` | `esp32s3_hmi43v3`（此模組） |
|--------|---------------------|----------------------------------|
| 顯示匯流排 | SPI（ILI9341） | Intel 8080 並行（RM68120） |
| IO 擴展器 | 無 | TCA9554（背光＋觸控重置） |
| I2C 初始化 | 僅在 `touch_init()` 中 | 顯示前明確呼叫 `bus_i2c_init()` |
| 實體按鈕 | 有（已焊接） | 無（`GPIO_NUM_NC`） |
| 自訂開機程式 | 有 | 無 |
| 進入工廠模式 | 按住 BOOT 按鈕或 ESP444 | 僅 ESP444 軟體命令 |
| 畫布尺寸 | 240 x 320 直向 | 272 x 480 直向（旋轉 90 度） |
| 版面比例 | 參考（x1.0） | 以 320 px 為基準水平 x0.85 |
| 觸控熱區 | 欄位三等分 | 圖示中心中點 |
| 快照 GPIO | GPIO0 | GPIO0（相同） |

對於具有相同工廠邏輯模式的電路板，另請參見 [`esp32s3_bzm_tft35_gt911_factory_app_main`](esp32s3_bzm_tft35_gt911_factory_app_main.md) 與 [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md)。
