---
title: "esp32s3_hmi43v3_factory_app — 工廠／復原應用程式"
---

# esp32s3_hmi43v3_factory_app — 工廠／復原應用程式

## 簡介

`esp32s3_hmi43v3_factory_app` 是適用於 ESP32-S3 HMI 4.3" v3 電路板的獨立復原韌體。
它佔用 `factory` OTA 分割區，並在主手控器韌體透過 `[ESP444]FACTORY` 軟體指令
觸發復原開機時執行。此應用程式提供可用觸控操作的選單， able 開機至任何 OTA 槽位、
從 SD 卡燒錄新韌體，以及更新 UI 資源分割區——全部都不需要連接電腦。

此電路板**沒有實體按鍵、沒有旋轉編碼器，也沒有蜂鳴器**。所有導覽操作都是透過
繪製在螢幕底部固定提示列上的三個虛擬圖示來完成，並由 FT5x06 電容式觸控控制器驅動。
按鍵、編碼器與蜂鳴器的硬體驅動程式碼自姊妹電路板原封不動保留（請參見
[pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md)），
當所有接腳都為 `GPIO_NUM_NC` 時會平順地不執行任何動作。

---

## 模組總覽

| 屬性 | 值 |
|---|---|
| 目標 MCU | ESP32-S3 |
| 顯示控制器 | RM68120、16 位元 i80（8080 並列）匯流排 |
| 實體面板方向 | 480 × 272 橫向 |
| 邏輯畫布（在外殼中旋轉 90°） | 272 × 480 直向 |
| 觸控控制器 | FT5x06（I2C） |
| IO 擴展器 | TCA9554（I2C）— 背光致能、觸控重設 |
| 實體按鍵 | **無**（全部為 `GPIO_NUM_NC`） |
| 旋轉編碼器 | **無**（全部為 `GPIO_NUM_NC`） |
| 蜂鳴器 | **無**（`GPIO_NUM_NC`） |
| SD 卡介面 | SPI（`SD_SPI_HOST`） |
| 復原進入方式 | 僅軟體觸發（主韌體 `[ESP444]FACTORY` 指令） |
| 自訂 bootloader 鉤子 | **無** — `ENABLE_CUSTOM_BOOT_LOADER` 為關閉 |
| OTA 備份撰寫者 | 主韌體（`esp444.cpp`） |
| Snapshot 除錯功能 | 選填（`ENABLE_SNAPSHOT`），GPIO0 觸發 |

---

## 架構

```mermaid
graph TD
    subgraph "Main Firmware (任意目標)"
        ESP444["[ESP444]FACTORY 指令\n(esp444.cpp)"]
        BACKUP["備份 otadata → 0xB000\n(esp_flash_write)"]
        SETBOOT["設定開機分割區 → factory\n(esp_ota_set_boot_partition)"]
    end

    subgraph "出廠分割區 - esp32s3_hmi43v3_factory_app"
        APPMAIN["app_main()"]
        RESTORE["restore_otadata_from_backup()\n讀取 0xB000，重新寫入 0x10000\n清除備份磁區"]
        HW_INIT["硬體初始化\n(I2C → TCA9554 → RM68120 → GFX → 觸控)"]
        MENU["救援選單\ndraw_menu()"]
        INPUT["輸入迴圈\n(觸控 / 編碼器 / 按鈕)"]

        subgraph "Actions"
            BOOT["action_boot_partition(label)\nesp_ota_set_boot_partition + 重新啟動"]
            FWFLASH["action_sd_update(label)\nSD → OTA API → 重新啟動"]
            RESFLASH["action_sd_update_res()\nSD → esp_partition_write → 重新啟動"]
        end
    end

    ESP444 --> BACKUP --> SETBOOT --> APPMAIN
    APPMAIN --> RESTORE
    RESTORE --> HW_INIT
    HW_INIT --> MENU
    MENU --> INPUT
    INPUT --> BOOT
    INPUT --> FWFLASH
    INPUT --> RESFLASH
```

---

## 元件參考

```mermaid
graph LR
    subgraph "Factory App 原始碼  boards/esp32s3_hmi43v3/Factory/main/"
        MAIN["main.c\n救援選單、UI、動作"]
        GFX["gfx.c\n簡易圖形函式庫"]
        RM68120C["rm68120.c\nRM68120 驅動程式包裝"]
        TOUCH["touch.c / touch.h\nFT5x06 輪詢驅動程式"]
        BTN["buttons.c\nGPIO 按鈕驅動程式 - 此電路板上未連接"]
        ENC["encoder.c\nPCNT 編碼器驅動程式 - 此電路板上未連接"]
        BUZ["buzzer.c\n位元翻轉式蜂鳴器 - 此電路板上未連接"]
        SD["sdcard.c\nSPI SD 掛載／卸載"]
        LOG["factory_log.h\n編譯時期日誌開關"]
    end

    subgraph "共用硬體驅動程式"
        RM68120_DRV["disp_rm68120\n請參見 display_drivers_i80.md"]
        FT5X06_DRV["touch_ft5x06\n請參閱 touch_drivers.md"]
        TCA9554_DRV["io_tca9554\n請參閱 io_expander_drivers.md"]
        I2C_BUS["bus_i2c\n請參閱 communication_bus_drivers.md"]
    end

    subgraph "Tools  Factory/tools/"
        FLASH_ALL["flash_all.py\n--recovery / --full / --fw"]
        FLASH_FACT["flash_factory.py\n僅限 Factory 分割區"]
    end

    MAIN --> GFX
    MAIN --> RM68120C
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    GFX --> RM68120C
    RM68120C --> RM68120_DRV
    TOUCH --> FT5X06_DRV
    TOUCH --> I2C_BUS
    MAIN --> TCA9554_DRV
    MAIN --> I2C_BUS
```

### `main.c` — 還原應用程式核心

進入點與協調器。職責如下：

- 在任何其他操作之前，先呼叫 `restore_otadata_from_backup()`。
- 依正確順序初始化週邊：I2C 匯流排 → TCA9554 → RM68120 → GFX → 按鍵 → 編碼器 → 觸控 → 蜂鳴器。
- 探測 SD 卡中是否有 `esp3dfw.bin` / `ui_resources.bin`，並依結果建立選單。
- 執行輸入迴圈：編碼器點擊、實體按鍵（無動作）與觸控事件全都導向 `dispatch_button()`。
- 在 BTN_3（虛擬 OK 鍵）上執行所選的選單動作。

主要的型別與函式：

| 符號 | 說明 |
|---|---|
| `menu_item_t` | `{ label, action, color }` — 一個選單項目 |
| `restore_otadata_from_backup()` | 讀取位於 `0xB000` 的備份、回寫至 `0x10000`，並清除備份磁區 |
| `boot_partition(label)` | 呼叫 `esp_ota_set_boot_partition`，接著呼叫 `esp_restart` |
| `probe_sd_files()` | 掛載 SD 卡、檢查 `esp3dfw.bin` 與 `ui_resources.bin`，然後卸載 |
| `draw_menu()` | 全螢幕重繪：標題列、作用中分割區資訊、SD 指示圖示、所有項目、頁尾、提示列 |
| `draw_menu_item(index)` | 重繪單一項目；被選取時繪製高亮框 |
| `menu_move(direction)` | 環繞選取索引，並重繪受影響的兩個項目 |
| `dispatch_button(btn)` | 將 BTN_1→上移、BTN_2→下移、BTN_3→執行 進行路由 |
| `touch_hint_hit_test(x, y)` | 以圖示中心的中點（而非將螢幕三等分）將觸控點指派給 BTN_1/2/3 |
| `draw_button_hints()` | 在底部提示列繪製三個圓形圖示 |
| `draw_button_hint_pressed(btn)` | 短暫變換某個圖示的顏色，提供觸控按壓的視覺回饋 |
| `show_status(msg, color)` | 將訊息寫入頁尾區域 |
| `clear_status()` | 還原「Power off to cancel」的預設頁尾 |
| `draw_progress(percent)` | 在燒錄期間繪製進度條與百分比標籤 |
| `action_boot_partition(label)` | 開機至指定的分割區；找不到時顯示錯誤 |
| `action_sd_update(label)` | 將 `esp3dfw.bin` 燒錄至指定的 OTA 分割區 |
| `action_sd_update_res()` | 將 `ui_resources.bin` 燒錄至 `ui_resources` 資料分割區 |
| `snapshot_take()` | 除錯：將全螢幕重繪內容以 `.raw` 檔案儲存到 SD 卡 |
| `snapshot_check()` | 輪詢 GPIO0，並在按下時呼叫 `snapshot_take()` |

---

### `gfx.c` — 圖形函式庫

極簡的軟體繪圖層，每次只處理一條**水平掃描
線**，使用靜態的 `line_buf[SCREEN_WIDTH]` 陣列。不使用堆積
配置；所有操作都寫入 `line_buf`，並透過 `gfx_flush()` 輸出。

**像素編碼**：每個像素都以**大端序 RGB565** 儲存（SPI
慣例：`swapped = (color >> 8) | (color << 8)`）。`rm68120.c` 封裝層在送往顯示控制器之前，會先位元組交換回本機端序。此慣例為所有開發板的 `gfx.c` 共用；各開發板的顯示封裝層負責還原此交換。

| 函式 | 說明 |
|---|---|
| `gfx_init()` | 無動作；保留擴充空間 |
| `gfx_clear(color)` | 逐列填滿螢幕 |
| `gfx_hline(x, y, w, color)` | 水平線；裁剪至螢幕邊界 |
| `gfx_vline(x, y, h, color)` | 垂直線；每個像素呼叫一次 `gfx_flush()` |
| `gfx_rect(x, y, w, h, color)` | 以四次繪線呼叫繪出四邊外框 |
| `gfx_fill_rect(x, y, w, h, color)` | 填滿矩形，逐列繪製 |
| `gfx_draw_char(x, y, c, fg, bg)` | 使用內嵌 `font12x24` 點陣表的 12×24 點陣字形 |
| `gfx_draw_string(x, y, str, fg, bg)` | 逐一字元呼叫 `gfx_draw_char`；到螢幕邊緣即停止 |
| `gfx_flush(x0,y0,x1,y1,data,count)` | **內部函式**：呼叫 `rm68120_flush`，並選擇性呼叫 `snap_write` |
| `gfx_snapshot_begin(filepath)` | 開啟 `.raw` 檔案、寫入 8 位元組標頭，並先填滿黑色 |
| `gfx_snapshot_end()` | 關閉 `.raw` 檔案 |
| `gfx_snapshot_is_capturing()` | 當快照檔案開啟時回傳 `true` |
| `snap_write(...)` | 將大端序像素位元組交換回本機端序、移動至像素偏移位置後寫入 |

---

### `rm68120.c` — RM68120 顯示驅動程式封裝層

封裝共用的 `disp_rm68120` 元件（請參閱
[display_drivers_i80.md](display_drivers_i80.md)），並加入出廠應用程式同步繪圖模型所需的同步化邏輯。

RM68120 的 i80 匯流排使用**非同步傳輸**：`esp_lcd_panel_draw_bitmap()`
會將傳輸排入佇列後立即返回；ISR 回呼在傳輸完成時才觸發。出廠應用程式在前一次傳輸完成之前，不得覆寫共用的 `scratch[]` 緩衝區。

**同步化**使用一個預先建立的二元號誌：

```
Init:             xSemaphoreGive(s_flush_done_sem)      ← pre-given; first flush proceeds immediately
rm68120_flush():
  1.              xSemaphoreTake(s_flush_done_sem)       ← block until previous done
  2.              byte-swap pixels into scratch[]
  3.              esp_lcd_panel_draw_bitmap(...)          ← queue new transfer
rm68120_flush_ready_cb() [ISR, IRAM_ATTR]:
                  xSemaphoreGiveFromISR(s_flush_done_sem) ← unblock next flush
```

這是 factory app 中對應於 BSP 裡以 LVGL 為導向的
`i80_flush_ready_cb()` → `lv_display_flush_ready()` 模式的寫法（請參見
[esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md)）。

ISR 回呼鏈（callback chain）：

```
ESP-LCD i80 transfer done
  → disp_rm68120_notify_flush_ready()   (internal, registered with esp-lcd)
    → rm68120_flush_ready_cb()          (factory app, passed as user_ctx)
      → xSemaphoreGiveFromISR()
```

**位元組交換（byte-swap）**：`gfx.c` 輸出的是 big-endian RGB565；而 i80 面板需要
native endian。`rm68120_flush()` 會先將位元組順序交換回來，寫入靜態的
`scratch[SCREEN_WIDTH]` 緩衝區（不做堆積配置），再呼叫 `esp_lcd_panel_draw_bitmap()`。
像素數量會被限制在 `SCREEN_WIDTH` 以內，作為安全防護。

| 符號 | 說明 |
|---|---|
| `rm68120_init()` | 建立號誌（預先給出）、呼叫 `disp_rm68120_configure()`、取得面板控制代碼 |
| `rm68120_flush_ready_cb()`（IRAM_ATTR） | ISR：以 `portYIELD_FROM_ISR` 給出 `s_flush_done_sem` |
| `rm68120_flush(x0,y0,x1,y1,data,len)` | 取得號誌、將位元組交換後寫入 `scratch[]`、呼叫 `esp_lcd_panel_draw_bitmap()` |

---

### `touch.c` / `touch.h` — FT5x06 觸控驅動程式

對共用的 `touch_ft5x06` 元件所做的薄封裝（請參閱
[touch_drivers.md](touch_drivers.md)）。

**此開發板需留意的特殊之處**：

- FT5x06 自動偵測出的 x/y 最大值**在此硬體上不可靠**。因此改用 `hw_config.h`
  中硬編碼的 `TOUCH_X_MAX` 與 `TOUCH_Y_MAX`。
- `touch_init()` 執行時，I2C 匯流排已經就緒（`app_main()` 中的 TCA9554
  初始化會先將其啟動）。`touch_init()` 內的 `bus_i2c_init()` 具冪等性，
  不會重新初始化，而是直接回傳 `ESP_OK`。
- 觸控重設引腳是透過 TCA9554 IO 擴充器連接的。TCA9554 的 `initial_output`
  遮罩會在呼叫 `touch_init()` 之前先釋放重設，因此驅動程式進行設定時，
  FT5x06 已經脫離重設狀態。

```c
typedef struct {
    bool     pressed;
    int16_t  x;   /* screen pixel column  (0 … SCREEN_WIDTH-1)  */
    int16_t  y;   /* screen pixel row     (0 … SCREEN_HEIGHT-1) */
} touch_point_t;
```

`touch_read()` 中套用的座標對應：

```
x_screen = data.x * SCREEN_WIDTH  / touch_ft5x06_get_x_max()
y_screen = data.y * SCREEN_HEIGHT / touch_ft5x06_get_y_max()
```

---

### `buttons.c` — 按鍵驅動程式

實作了 `buttons_init()`、`button_is_pressed()` 與 `button_wait_press()`。
在此開發板上，每個按鍵引腳皆為 `GPIO_NUM_NC`；`buttons_init()` 會計算出
零引腳遮罩（pin-mask）後直接返回，不會更動 GPIO 硬體。
`button_wait_press(100 ms)` 會在每次主迴圈迭代時被呼叫，且一律返回
`BTN_NONE`，因此 `dispatch_button` 不會有任何動作。為維持可移植性，
此程式碼與姊妹開發板相同，未做任何修改。

`pin_bit()` 輔助常式在執行階段使用 `GPIO_IS_VALID_GPIO()` 來轉換 `gpio_num_t`，避免對 `GPIO_NUM_NC`（其值等於 `-1`）進行負數位移而產生未定義行為。

---

### `buzzer.c` — 蜂鳴器驅動程式

位元翻轉（bit-bang）方波蜂鳴器（2 700 Hz、40 ms）。技術與 pibot_pendant_v1_0 自訂開機程式的 `beep_short()` 相同（請參見 [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md)）。在此電路板上 `BUZZER_PIN` 為 `GPIO_NUM_NC`；`buzzer_init()` 與 `buzzer_beep_short()` 都會先以 `GPIO_IS_VALID_GPIO(BUZZER_PIN)` 進行檢查，並立即返回。

---

### `encoder.c` — 旋轉編碼器驅動程式

基於 PCNT 的正交解碼器（100 段定位、`PULSES_PER_DETENT = 4`、突波過濾 1 000 ns）。在此電路板上 `ENCODER_A_PIN` 與 `ENCODER_B_PIN` 為 `GPIO_NUM_NC`；`encoder_init()` 會偵測到這種情況並直接返回 `ESP_OK`，不更動 PCNT 週邊。`encoder_read()` 會檢查 `s_initialized` 並一律返回 `0`。在主迴圈中：順時針（CW）→ `menu_move(-1)`（上）、逆時針（CCW）→ `menu_move(+1)`（下）。

---

### `sdcard.c` — SD 卡驅動程式

透過 ESP-IDF 的 `esp_vfs_fat_sdspi_mount()` 以 SPI 模式讀取 SD 卡。

| 設計決策 | 細節 |
|---|---|
| 冪等掛載 | 以 `card != NULL` 檢查避免重複掛載 |
| SPI 匯流排生命週期 | 僅初始化一次（`spi_bus_inited` 檢查）；卸載時**永不釋放**——釋放可能會干擾 TFT 的 SPI；重新掛載時再次沿用 |
| 掛載點 | `/sdcard` |
| 最大開啟檔案數 | 4 |
| 失敗時格式化 | `false`——出廠應用程式永不格式化 SD 卡 |

---

### `factory_log.h` — 日誌閘門

獨立於 `sdkconfig` 的編譯時期日誌等級閘門：

```c
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`FACTORY_LOG_LEVEL` 是由 `Factory/CMakeLists.txt` 中的 `ENABLE_FACTORY_DEBUG_LOG` 所設定。警告與錯誤（`ESP_LOGW` / `ESP_LOGE`）一律為作用中狀態，不受此開關影響。

`factory_log_silence_sd_stack()` 會在執行階段靜音八個 ESP-IDF SD/FAT 驅動程式的日誌標籤（`sdmmc`、`vfs_fat_sdmmc`、`sdmmc_periph`、`sdmmc_req`、`sdmmc_common`、`fatfs`、`sdspi`、`sd_diskio`）。在 sdkconfig 日誌上限提升到 `INFO` 的除錯建置中，這是必要的——若沒有這個設定，SD 堆疊會以內部訊息灌滿 UART，而這些訊息對於除錯 factory app 並沒有幫助。

---

## 顯示系統

```mermaid
flowchart TD
    APP["main.c\ndraw_menu / draw_progress / draw_flashing_screen"]
    GFX["gfx.c\ngfx_hline / gfx_fill_rect / gfx_draw_string\nbig-endian RGB565 in line_buf"]
    RM["rm68120.c  rm68120_flush()\n1. xSemaphoreTake\n2. byte-swap big-endian → native in scratch[]\n3. esp_lcd_panel_draw_bitmap()"]
    ISR["rm68120_flush_ready_cb()  ISR\nxSemaphoreGiveFromISR"]
    DRV["disp_rm68120 component\n(display_drivers_i80)"]
    HW["RM68120 Panel\n16-bit i80 parallel bus\nnative RGB565"]

    APP --> GFX
    GFX -->|"gfx_flush()"| RM
    RM --> DRV
    DRV --> HW
    HW -->|"傳輸完成中斷"| DRV
    DRV -->|"disp_rm68120_notify_flush_ready()"| ISR
    ISR -->|"號誌釋放"| RM
```

### 像素位元組序慣例

```
gfx.c layer     big-endian     (color >> 8) | (color << 8)
rm68120.c        un-swap        (v >> 8) | (v << 8)  into scratch[]
Panel            native RGB565  transmitted on i80 bus
```

### 實體解析度與邏輯解析度

RM68120 面板的實體尺寸為 480 × 272（橫向）。吊掛式外殼將其安裝時旋轉了 90°，
因此出廠應用程式的邏輯畫布為 **寬 272 × 高 480**（直向）。`hw_config.h` 中的所有版面
配置常數（`SCREEN_WIDTH`、`SCREEN_HEIGHT`、`MENU_START_Y` 等）皆反映**邏輯**上的直向
尺寸。RM68120 驅動程式設定為 `DISP_RM68120_ORIENTATION_LANDSCAPE`，
由它處理實體旋轉。

---

## 輸入系統

此開發板**僅支援觸控**。在底部提示列中算繪的三個虛擬導覽圖示分別作為
BTN_1（▲ 上）、BTN_2（▼ 下）與 BTN_3（✔ 確認）。

```mermaid
flowchart LR
    TC["FT5x06\nI2C via shared bus"]
    TR["touch_read()\nrescale → screen pixels"]
    EDGE{"leading edge?\ntouch_was_pressed flag"}
    HT["touch_hint_hit_test(x, y)\nBTN_1 / BTN_2 / BTN_3 / BTN_NONE"]
    FB["Visual feedback\ndraw_button_hint_pressed(vbtn)\n80 ms delay\ndraw_button_hints()"]
    DB["dispatch_button(vbtn)\nBTN_1 → menu_move(-1)\nBTN_2 → menu_move(+1)\nBTN_3 → execute_selected_action()"]

    TC --> TR --> EDGE
    EDGE -->|"新按下"| HT --> FB --> DB
    EDGE -->|"按住／放開"| TC
```

### 觸控點擊判定

三個圖示中心位於固定的水平位置：

```
BTN_HINT_CX1 = SCREEN_WIDTH/2 - 100    ▲  Up
BTN_HINT_CX2 = SCREEN_WIDTH/2          ▼  Down
BTN_HINT_CX3 = SCREEN_WIDTH/2 + 100    ✔  OK / Select
```

觸控熱區是以**圖示中心之間的中點**來劃分，而非將螢幕寬度三等分。
在 272 px 寬的畫布上，圖示大約橫跨中間的 200 px；若按三等分劃分，
會將錯誤的區域指派給 BTN_1 與 BTN_3。

```
x < (CX1+CX2)/2   →  BTN_1
x < (CX2+CX3)/2   →  BTN_2
x ≥ (CX2+CX3)/2   →  BTN_3
```

`touch_was_pressed` 旗標可避免按住觸控時重複觸發；
`dispatch_button` 只在每次按壓的**前緣（leading edge）**觸發。

---

## 進入救援模式與 OTA 備份／還原

### 進入路徑比較

| 具實體按鍵的開發板 | esp32s3_hmi43v3 |
|---|---|
| 自訂 bootloader（`hooks.c`）在開機時偵測到按鍵被按住，便備份並抹除 otadata | 無自訂 bootloader |
| otadata 被抹除後即由 recovery 分割區開機 | 由主韌體的 `[ESP444]FACTORY` 指令觸發 recovery |
| 備份由 bootloader 寫入（`esp_rom_spiflash_write`） | 備份由主韌體寫入（`esp444.cpp`、`esp_flash_write`） |

關於 bootloader 端的備份細節，請參見
[pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md)。

### 備份磁區配置（flash 偏移位址 `0xB000`，4 KB 磁區）

```
Offset  Size  Content
0x00    32    entry1 — first OTA data record
0x20    32    entry2 — second OTA data record
0x40     4    magic  — 0xAA55AA55 (confirms valid backup)
0x44    …    0xFF padding
```

備份磁區位於 bootloader 結束處與分割表（`0xC000`）之間，在所有支援的 flash 配置中，這都是未用於分割的空白空間。

### `restore_otadata_from_backup()` 流程

```mermaid
flowchart TD
    A["從 0xB040 讀取 magic"]
    B{magic == 0xAA55AA55？}
    C["找不到備份\nreturn false"]
    D["從 0xB000 讀取 entry1\n從 0xB020 讀取 entry2"]
    E{"兩個項目\n全是 0xFF？"}
    F["otadata 為空 - 跳過還原"]
    G["抹除 otadata 扇區 0x10000\n抹除 otadata 扇區 0x11000"]
    H["寫入 entry1 → 0x10000\n寫入 entry2 → 0x11000"]
    I["抹除備份扇區 0xB000\n（防止下次開機時再次還原）"]
    J["return true"]

    A --> B
    B -->|否| C
    B -->|是| D --> E
    E -->|是| F --> I
    E -->|否| G --> H --> I
    I --> J
```

> **sdkconfig 需求**：出廠 sdkconfig 必須設定
> `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。`esp_flash_erase_region(NULL,
> 0xB000, …)` 指向的位址低於第一個分割區；ESP-IDF 預設會對此類位址中止執行。
> 這是刻意設計的——出廠應用程式是直接管理 flash 的特權救援工具。

---

## 救援選單

```mermaid
stateDiagram-v2
    [*] --> DrawMenu : app_main() 完成
    DrawMenu --> Idle : draw_menu() - 全螢幕繪製

    state Idle {
        [*] --> WaitInput
        WaitInput --> MoveUp   : BTN_1 或編碼器 CW
        WaitInput --> MoveDown : BTN_2 或編碼器 CCW
        WaitInput --> Execute  : BTN_3
        MoveUp   --> WaitInput : menu_move(-1) + 重繪兩個項目
        MoveDown --> WaitInput : menu_move(+1) + 重繪兩個項目
    }

    Execute --> BootPartition  : "開機 app0/app1" 已選取
    Execute --> FlashFirmware  : "SD → app0/app1" 已選取
    Execute --> FlashResources : "SD → resources" 已選取

    BootPartition  --> [*]      : esp_restart()
    FlashFirmware  --> [*]      : 成功 → 2 秒後執行 esp_restart()
    FlashFirmware  --> DrawMenu : 失敗 → 延遲 3 秒,重繪
    FlashResources --> [*]      : 成功 → 2 秒後 esp_restart()
    FlashResources --> DrawMenu : 失敗 → 延遲 3 秒，重新繪製
```

### 選單項目

項目會在啟動時，依偵測到的分割區與 SD 內容動態建立：

| 標籤 | Action 列舉值 | 顏色 | 條件 |
|---|---|---|---|
| 啟動 app0 | `MENU_ACTION_BOOT_APP0` | 白色 | 一律 |
| 啟動 app1 | `MENU_ACTION_BOOT_APP1` | 白色 | 僅當 `app1` 分割區存在時 |
| SD → app0 | `MENU_ACTION_SD_UPDATE_APP0` | 綠色 | 一律（執行階段偵測 SD） |
| SD → app1 | `MENU_ACTION_SD_UPDATE_APP1` | 綠色 | 僅當 `app1` 分割區存在時 |
| SD → 資源 | `MENU_ACTION_SD_UPDATE_RES` | 青色 | 一律 |

被選取的項目会以深藍色的方塊（`MENU_HIGHLIGHT`）與亮藍色的文字（`MENU_HIGHLIGHT_TXT`）標示。所有其他項目則使用其指定的 `color`。

### 螢幕版面配置（272 × 480 直向邏輯畫布）

```
┌──────────────────────────────────────────┐  y=0
│  Recovery vX.Y.Z              (header)   │  y=13
├──────────────────────────────────────────┤  y=40
│  Active: app0 (default)  SD: FW RES      │  y=45–68
├──────────────────────────────────────────┤  y=88
│  ┌──────────────────────────────────┐    │  MENU_START_Y=94
│  │  Boot app0    ← selected, blue  │    │  MENU_ITEM_H=34
│  ├──────────────────────────────────┤    │
│  │  SD → app0                      │    │
│  ├──────────────────────────────────┤    │
│  │  SD → resources                 │    │
│  └──────────────────────────────────┘    │
├──────────────────────────────────────────┤  STATUS_Y
│  Power off to cancel  (or status msg)    │  footer zone
├──────────────────────────────────────────┤  BTN_HINT_BASE_Y
│   (▲ BTN_1)  (▼ BTN_2)  (✔ BTN_3)      │  hint bar (BTN_HINT_H px)
└──────────────────────────────────────────┘  SCREEN_HEIGHT=480
     CX1=36      CX2=136     CX3=236        (SCREEN_WIDTH=272)
```

---

## 燒錄操作

### 韌體燒錄 — `action_sd_update(label)`

```mermaid
sequenceDiagram
    participant APP as app_main
    participant SD  as sdcard
    participant OTA as ESP-IDF OTA API
    participant GFX as gfx / rm68120

    APP->>SD:  sdcard_mount()
    SD-->>APP: ESP_OK
    APP->>SD:  fopen("/sdcard/esp3dfw.bin")
    APP->>GFX: draw_flashing_screen()
    APP->>OTA: esp_ota_begin(update_part, fw_size, &handle)
    loop 讀取 1 KB 區塊直到 EOF
        APP->>SD:  fread(buf, 1, 1024, fw_file)
        APP->>OTA: esp_ota_write(handle, buf, read_len)
        APP->>GFX: draw_progress(percent)
    end
    APP->>OTA: esp_ota_end(handle)
    APP->>OTA: esp_ota_set_boot_partition(update_part)
    APP->>SD:  rename("esp3dfw.bin" → "esp3dfw.ok")
    APP->>SD:  sdcard_unmount()
    APP->>GFX: draw_result(true, "Success! Rebooting...")
    APP->>APP: vTaskDelay(2 s) → esp_restart()
```

若失敗,則會透過 `esp_ota_abort()` 中止 OTA 控制代碼,將檔案重新命名為 `esp3dfw.bad`,並在 3 秒延遲後重新繪製選單。

### 資源燒錄 — `action_sd_update_res()`

使用 `esp_partition_erase_range()` + `esp_partition_write()` 而非 OTA API(`ui_resources` 分割區的類型是 `DATA`,而非 `APP`)。

| 步驟 | 詳細說明 |
|---|---|
| 尋找分割區 | `esp_partition_find_first(TYPE_DATA, ANY, "ui_resources")` |
| 變體檢查 | 讀取並記錄前 16 位元組:`ESP3` magic + 12 字元的變體字串 |
| 抹除 | `esp_partition_erase_range(res_part, 0, res_part->size)` |
| 寫入 | `esp_partition_write(res_part, offset, buf, len)`,每次 1 KB |
| 成功時重新命名 | `ui_resources.bin` → `ui_resources.ok` |
| 失敗時重新命名 | `ui_resources.bin` → `ui_resources.bad` |

---

## 快照系統(除錯,`ENABLE_SNAPSHOT`)

編入後,GPIO0(板上的 BOOT 按鈕)會作為快照觸發來源。`snapshot_check()` 會在每次主迴圈迭代的最開頭,以及燒錄進度更新時被輪詢。

```mermaid
flowchart TD
    POLL["snapshot_check()\n於主迴圈中呼叫 + 燒錄期間呼叫"]
    GPIO{"GPIO0 == 0?"}
    DEB["vTaskDelay(50 ms) + 重新檢查"]
    STILL{"仍為 0？"}
    MOUNT["sdcard_mount()"]
    NUM["snap_find_next_number()\n掃描 /sdcard/snap000.raw … snap999.raw"]
    OPEN["gfx_snapshot_begin('/sdcard/snapNNN.raw')\n寫入 8 位元組標頭 + 預先填滿黑色"]
    REDRAW["全螢幕重繪\ndraw_menu()  或  draw_flashing_screen + draw_progress()"]
    CLOSE["gfx_snapshot_end()\nfclose + 計數器加一"]
    WAIT["等待 GPIO0 放開 + 50 ms 去抖動"]

    POLL --> GPIO
    GPIO -->|否| POLL
    GPIO -->|是| DEB --> STILL
    STILL -->|否| POLL
    STILL -->|是| MOUNT --> NUM --> OPEN --> REDRAW --> CLOSE --> WAIT --> POLL
```

### 原始檔案格式

```
Offset   Size      Content
0        4 bytes   uint32_t width  (little-endian) = SCREEN_WIDTH
4        4 bytes   uint32_t height (little-endian) = SCREEN_HEIGHT
8        W×H×2     Native RGB565 pixels, row-major
```

272 × 480 的總大小為：`8 + 272 × 480 × 2 = 261,128 bytes`。

`snap_write()` 在寫入前會先從高位元組優先（`gfx.c` 所使用的 SPI 慣例）轉換回
原生位元組序，因此檔案中的內容是真正的 RGB565，無需進一步處理即可解碼。

完整的快照處理流程請參見 [docs/Factory/Snapshot system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md)。

---

## 初始化順序

```mermaid
flowchart TD
    START["app_main()"]
    SILENCE["factory_log_silence_sd_stack()"]
    RESTORE["restore_otadata_from_backup()"]
    I2C["bus_i2c_init(TOUCH_I2C_PORT_IDX, SDA, SCL, freq)"]
    TCA["io_tca9554_configure()\ndirection_mask + initial_output\n→ backlight ON, touch RST released"]
    DISP["rm68120_init()\ncreate semaphore → disp_rm68120_configure()\n→ retrieve panel handle"]
    GFX["gfx_init()  （無操作）"]
    BTN["buttons_init()  - 無操作（所有引腳皆 NC）"]
    ENC["encoder_init()  - 無操作（所有引腳皆 NC）"]
    TOUCH["touch_init()\nbus_i2c_init (idempotent) → touch_ft5x06_configure()"]
    BUZ["buzzer_init()   - 無操作（引腳 NC）"]
    PART["Detect app1 partition\n(esp_partition_find_first)"]
    PROBE["probe_sd_files()\nMount SD, check esp3dfw.bin + ui_resources.bin"]
    BUILD["建立 menu_items[]"]
    MENU["draw_menu()"]
    SNAP["(ENABLE_SNAPSHOT)\ngpio_config(GPIO_NUM_0)"]
    LOOP["主輸入迴圈"]

    START --> SILENCE --> RESTORE --> I2C --> TCA --> DISP --> GFX
    GFX --> BTN --> ENC --> TOUCH --> BUZ --> PART --> PROBE --> BUILD --> MENU --> SNAP --> LOOP
```

> **初始化順序限制**：TCA9554 必須在 `rm68120_init()` 之前完成初始化
> （背光致能位於擴展器的 `initial_output` 暫存器中），也必須在
> `touch_init()` 之前完成初始化（觸控重設同樣是透過擴展器路由）。
> 因此共用的 I2C 匯流排必須先在這兩者之前就緒。

---

## 燒錄工具

### `flash_all.py`

透過 Python subprocess 使用 `esptool` 的多模式燒錄工具。

| 模式 | 燒錄的檔案 | 使用情境 |
|---|---|---|
| `--recovery` | bootloader + partitions + factory | 板子首次燒錄初始化 |
| `--full --fw <bin>` | bootloader + partitions + factory + firmware | 完整的工廠設定 |
| `--fw <bin>` | 僅韌體（app0 位於 `0x20000`） | 開發迭代 |

所有模式：
- 從 `CP210x`、`CH340`、`CH910`、`FTDI` 或 `USB Serial` 描述元自動偵測序列埠；偵測不到時退回使用第一個可用的埠。
- 從 `partitions*.csv` 自動偵測 factory 分割區偏移量（偵測不到時退回 `0x7A0000`）。
- 檔案預設取自 `installer/` 子目錄。
- 固定偏移量：bootloader `0x1000`、分割區表 `0xC000`、app0 `0x20000`。

### `flash_factory.py`

僅燒錄 factory 分割區的單一用途工具，適合在反覆迭代救援 app 時，
不必重新燒錄 bootloader 或韌體。

- 從分割區 CSV 自動偵測 factory 偏移量（與 `flash_all.py` 相同的 CSV 搜尋邏輯）。
- `--offset` 可覆寫自動偵測結果。
- 預設為 `installer/factory.bin`。
- `--port`、`--baud`、`--bin` 可覆寫自動偵測的預設值。

---

## 與其他 Factory App 的差異

| 功能 | **esp32s3_hmi43v3** | pibot_pendant_v1_0 | esp32_3248s035r |
|---|---|---|---|
| 顯示匯流排 | 16 位元 i80 並行（RM68120） | SPI（ILI9341） | SPI（ST7796） |
| 顯示驅動檔案 | `rm68120.c` | `ili9341.c` | `st7796.c` |
| Flush 同步方式 | 二值號誌（binary semaphore）— 非同步 i80 | 同步 SPI | 同步 SPI |
| 觸控控制器 | FT5x06（I2C、電容式） | XPT2046（SPI、電阻式） | XPT2046（SPI、電阻式） |
| 觸控 x/y 最大值 | **固定值**（自動偵測會給出錯誤數值） | 從晶片讀取 | 已校準 |
| IO 擴展器 | TCA9554 — 背光 + 觸控 RST | 無 | 無 |
| 實體按鈕 | **無**（全部為 `GPIO_NUM_NC`） | 3 × GPIO | 3 × GPIO |
| 旋轉編碼器 | **無**（全部為 `GPIO_NUM_NC`） | PCNT 編碼器 | PCNT 編碼器 |
| 蜂鳴器 | **無**（`GPIO_NUM_NC`） | GPIO 軟體翻轉（bit-bang） | GPIO 軟體翻轉（bit-bang） |
| 自訂 bootloader | **否** | 是 — 備份並抹除 otadata | 是 |
| 進入救援模式 | 僅軟體 `[ESP444]FACTORY` | 開機時按住按鈕 | 開機時按住按鈕 |
| OTA 備份執行者 | 主韌體（`esp444.cpp`） | 自訂 bootloader（`hooks.c`） | 自訂 bootloader（`hooks.c`） |

---

## 相關文件

| 文件 | 相關性 |
|---|---|
| [esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md) | BSP 的 `board_init.c` — 與主韌體相同的 RM68120 + FT5x06 + TCA9554 堆疊 |
| [esp32s3_hmi43v3_build.md](esp32s3_hmi43v3_build_scripts.md) | 此板子的 variant 建置腳本 |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | 姊妹實作，含實體按鈕、編碼器、蜂鳴器與自訂 bootloader |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | 自訂 bootloader 的 hook，負責執行此板子略過的 otadata 備份 |
| [display_drivers_i80.md](display_drivers_i80.md) | 共用的 `disp_rm68120` 元件，由 `rm68120.c` 包裝 |
| [touch_drivers.md](touch_drivers.md) | 共用的 `touch_ft5x06` 元件，由 `touch.c` 包裝 |
| [io_expander_drivers.md](io_expanders.md) | `io_tca9554` 元件，用於背光致能與觸控重設 |
| [docs/Factory/factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md) | Factory app 的整體設計；所有板子共用的模式 |
| [docs/Factory/Snapshot system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) | Snapshot 擷取流程參考 |
| [docs/architecture/display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | SPI 與 RGB/i80 並行驅動程式架構；旋轉與方向運算 |
