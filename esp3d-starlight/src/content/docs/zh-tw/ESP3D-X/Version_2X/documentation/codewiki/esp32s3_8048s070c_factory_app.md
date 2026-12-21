---
title: "esp32s3_8048s070c 工廠應用程式"
---

# esp32s3_8048s070c 工廠應用程式

## 簡介

`esp32s3_8048s070c_factory_app` 是 **ESP32-S3 8048S070C** 開發板的復原分割區應用程式——一款 800×480 RGB 面板的吊掛式顯示器，具電容式觸控（GT911）。它從專屬的 `factory` flash 分割區執行，並提供可觸控操作的復原選單，用於：

- 選擇要開機進入的 OTA 分割區（`app0` / `app1`）
- 從 SD 卡將更新後的韌體（`esp3dfw.bin`）燒錄至 `app0` 或 `app1`
- 從 SD 卡將更新後的 UI 資源（`ui_resources.bin`）燒錄至 `ui_resources` 分割區
- 還原主韌體在進入復原模式前所備份的 OTA 開機選擇後設資料（otadata）

本模組採用與本儲存庫中所有其他 factory app 相同的原始碼架構（例如 [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md)、[`factory_app`](factory_app.md)），但有數項針對本開發板的調整：

- **僅觸控操作**：所有實體按鈕、編碼器與蜂鳴器引腳皆為 `GPIO_NUM_NC`——其驅動程式仍會編譯進去且具空操作安全性，但在執行階段不做任何事。
- **EK9716 RGB 並列介面顯示驅動**（不同於其他開發板所使用的 SPI 介面 `st7796` 或 `ili9341`）。
- **GT911 I2C 電容式觸控螢幕**（不同於某些其他開發板所使用的電阻式 XPT2046）。
- **無自訂 bootloader 掛鉤**：`ENABLE_CUSTOM_BOOT_LOADER` 為 OFF。復原模式專門透過主韌體中的 `[ESP444]FACTORY` 命令觸發，該命令會寫入 OTA 備份、以程式方式切換開機分割區，然後重新啟動。

---

## 架構總覽

```mermaid
graph TD
    MAIN["app_main()"]
    RESTORE["restore_otadata_from_backup()"]
    DISP["EK9716 顯示器初始化\nek9716_init() + ek9716_backlight()"]
    GFX["gfx.c\n軟體繪圖函式庫"]
    MENU["復原選單\n繪製與事件迴圈"]
    INPUT["輸入層"]
    TOUCH["touch.c\nGT911 / I2C（使用中）"]
    BTN["buttons.c\nGPIO_NUM_NC 保護 - 無動作"]
    ENC["encoder.c\nGPIO_NUM_NC 保護 - 無動作"]
    BUZZ["buzzer.c\nGPIO_NUM_NC 保護 - 無動作"]
    SDCARD["sdcard.c\nSPI SD 掛載 / 卸載"]
    ACTIONS["選單動作"]
    BOOT["action_boot_partition()\nesp_ota_set_boot_partition()"]
    FW["action_sd_update()\n從 SD 進行 OTA 燒錄"]
    RES["action_sd_update_res()\n從 SD 寫入分割區"]
    OTA["ESP OTA API\nesp_ota_begin / write / end"]
    PART["esp_partition API\nerase_range / write"]

    MAIN --> RESTORE
    MAIN --> DISP
    DISP --> GFX
    GFX --> MENU
    MAIN --> INPUT
    INPUT --> TOUCH
    INPUT --> BTN
    INPUT --> ENC
    MENU --> ACTIONS
    ACTIONS --> BOOT
    ACTIONS --> FW
    ACTIONS --> RES
    FW --> SDCARD
    RES --> SDCARD
    FW --> OTA
    RES --> PART
    TOUCH -.->|"虛擬按鈕\n點擊判定"| MENU
    BTN -.->|"無動作 - NC 引腳"| MENU
    ENC -.->|"無動作 - NC 引腳"| MENU
    BUZZ -.->|"觸控按下時發出嗶聲\n（無動作 - NC 引腳）"| MENU
```

---

## 模組結構

```
boards/esp32s3_8048s070c/Factory/
├── main/
│   ├── main.c              — 復原選單、OTA 邏輯、輸入分派、主迴圈
│   ├── gfx.c / gfx.h       — 輕量軟體繪圖圖元
│   ├── touch.c / touch.h   — GT911 電容式觸控輪詢驅動程式
│   ├── buttons.c / buttons.h  — GPIO 按鈕驅動程式（NC 引腳具空操作安全性）
│   ├── buzzer.c / buzzer.h    — 位元翻轉蜂鳴器驅動程式（NC 引腳具空操作安全性）
│   ├── encoder.c / encoder.h  — PCNT 旋轉編碼器驅動程式（NC 引腳具空操作安全性）
│   ├── sdcard.c / sdcard.h    — SPI SD 卡掛載 / 卸載（VFS 上的 FAT）
│   └── factory_log.h       — 由編譯期開關控制的除錯記錄巨集
└── tools/
    ├── flash_all.py        — 完整燒錄開發板（bootloader + 分割區 + factory ± 韌體）
    └── flash_factory.py    — 僅燒錄 factory 分割區
```

---

## 元件詳細說明

### `main.c` — 救援應用程式進入點

`app_main()` is the FreeRTOS application entry point. Its startup sequence initialises hardware and the recovery menu, then runs the main input/dispatch loop.

#### 啟動順序

```mermaid
sequenceDiagram
    participant PM as 開機 / 重新啟動
    participant FA as app_main()
    participant OTA as OTA 還原
    participant HW as 硬體初始化
    participant UI as 選單迴圈

    PM->>FA: FreeRTOS 排程執行 app_main
    FA->>OTA: restore_otadata_from_backup()
    Note over OTA: 讀取 0xB000+0x40 的 magic 標記<br/>若有效則還原 otadata 項目<br/>完成後抹除備份磁區
    FA->>HW: ek9716_init() + ek9716_backlight(true)
    FA->>HW: gfx_init()
    FA->>HW: buttons_init()  [過早退出，全部 NC]
    FA->>HW: encoder_init()  [過早退出，全部 NC]
    FA->>HW: touch_init()    [GT911 經 I2C - 使用中]
    FA->>HW: buzzer_init()   [過早退出，NC]
    FA->>UI: 偵測 SD 分割區 + probe_sd_files()
    FA->>UI: draw_menu()
    loop 主事件迴圈
        UI->>UI: snapshot_check() [若 ENABLE_SNAPSHOT]
        UI->>UI: encoder_read()   [回傳 0 - NC]
        UI->>UI: button_wait_press(100ms) [BTN_NONE - NC]
        UI->>UI: touch_read()
        UI->>UI: touch_hint_hit_test(x, y)
        UI->>UI: dispatch_button(vbtn)
    end
```

#### 選單系統

復原選單在啟動時，透過偵測可用的 flash 分割區與 SD 卡內容動態建立：

| 選單項目 | 動作 | 顯示條件 |
|-----------|--------|----------------|
| `Boot app0` | `esp_ota_set_boot_partition` + 重新啟動 | 一律顯示 |
| `Boot app1` | `esp_ota_set_boot_partition` + 重新啟動 | 僅當 flash 中存在 `app1` 時 |
| `SD -> app0` | 透過 OTA API 將 `esp3dfw.bin` 燒錄至 `app0` | 一律顯示 |
| `SD -> app1` | 透過 OTA API 將 `esp3dfw.bin` 燒錄至 `app1` | 僅當 `app1` 存在時 |
| `SD -> resources` | 將 `ui_resources.bin` 燒錄至 `ui_resources` 分割區 | 一律顯示 |

所選項目会以藍色外框方塊與亮藍色文字標示。導覽是透過繪製在畫面底部列上的三個虛擬按鈕圖示來進行。

#### 畫面版面配置

```
┌────────────────────────────────────────────────────────────────────┐ y=0
│             Recovery vX.Y.Z                (header)                │ y=13
│ ───────────────────────────────────────────────────────────────── │ y=40
│             Active: app0                   (OTA status)            │ y=45
│  SD: FW  RES                               (SD indicators)         │ y=68
│ ───────────────────────────────────────────────────────────────── │ y=88
│  ┌──────────────────────────────────────┐  MENU_START_Y=94          │
│  │  Boot app0                           │  MENU_ITEM_H=34           │
│  ├──────────────────────────────────────┤                           │
│  │▓▓  SD -> app0  (selected)  ▓▓▓▓▓▓▓▓│  blue highlight            │
│  ├──────────────────────────────────────┤                           │
│  │  SD -> resources                     │                           │
│  └──────────────────────────────────────┘                           │
│ ───────────────────────────────────────────────────────────────── │ STATUS_Y-7
│             Power off to cancel            (footer / status)       │ STATUS_Y
│ ───────────────────────────────────────────────────────────────── │ BTN_HINT_BASE_Y
│      ↑ (BTN_1)     ↓ (BTN_2)     ✓ (BTN_3)   (virtual buttons)   │
└────────────────────────────────────────────────────────────────────┘ y=479
 x=0                   x=400                  x=799
```

> **方向備註**：實體面板為 800×480 橫向，但吊掛外殼是以旋轉 90° 的方式安裝它。因此 gfx/LVGL 的邏輯畫布在內部視為直向處理（與其他 480 寬度開發板所使用的參考設計一致）。版面配置常數以這些參考開發板的數值 ×0.85 縮放，以符合本開發板較寬的實體畫布。

---

### `gfx.c` — 繪圖函式庫

一個輕量的軟體繪圖器，透過 `ek9716_flush()` 直接寫入 EK9716 顯示器。RAM 中不保留完整的幀緩衝區；每次繪圖呼叫會立即將像素推送至面板。單一靜態的 `line_buf[SCREEN_WIDTH]` 提供列層級的暫存緩衝區，以便批次處理水平連續的像素。

```mermaid
graph LR
    APP["main.c\n繪圖呼叫"]
    GFX["gfx.c\n基本圖形\ngfx_clear / gfx_fill_rect\ngfx_rect / gfx_hline / gfx_vline\ngfx_draw_char / gfx_draw_string"]
    FLUSH["gfx_flush() - 內部包裝函式"]
    EK["ek9716_flush()\nRGB565 大端序輸出至 RGB 面板"]
    SNAP["snap_write()\nRGB565 原生位元組序輸出至 SD 檔案"]

    APP --> GFX
    GFX --> FLUSH
    FLUSH --> EK
    FLUSH -.->|"若 ENABLE_SNAPSHOT\n且 s_snap_file != NULL"| SNAP
```

All pixel data is byte-swapped from native to big-endian RGB565 before being sent to `ek9716_flush()` (the panel's wire format). `snap_write()` un-swaps back to native endian for the file format.

#### 快照功能（`ENABLE_SNAPSHOT`）

When compiled with `ENABLE_SNAPSHOT`, every `gfx_flush()` call also writes into an open snapshot file on the SD card:

- `gfx_snapshot_begin(filepath)` — opens the file, writes an 8-byte header (`uint32_t width LE` + `uint32_t height LE`), then pre-fills the pixel area with zeros.
- Any subsequent `gfx_flush()` call seeks to the correct file offset and writes that region.
- `gfx_snapshot_end()` — closes and finalises the file.
- `gfx_snapshot_is_capturing()` — returns `true` while a capture is in progress.
- In the main loop, `snapshot_check()` debounce-polls GPIO0 (the BOOT button) and calls `snapshot_take()` on press. `snapshot_take()` triggers a full screen redraw so the capture file contains a complete frame.
- Files are named `snap000.raw`, `snap001.raw`, … with the counter persisting across presses within a single boot.

**Snapshot file format**:
```
偏移    大小    內容
0       4       uint32_t width  （小端序）
4       4       uint32_t height （小端序）
8       W×H×2   RGB565 像素、原生位元組序、列優先
```

---

### `touch.c` / `touch.h` — 觸控驅動程式

Thin polling wrapper over the shared [`touch_drivers`](touch_drivers.md) `touch_gt911` component, using the same hardware paths as the main firmware's `board_init.c`.

```c
typedef struct {
    bool    pressed;
    int16_t x;   // calibrated screen coordinates (0 … SCREEN_WIDTH-1)
    int16_t y;   // calibrated screen coordinates (0 … SCREEN_HEIGHT-1)
} touch_point_t;
```

**座標縮放**：GT911 從裝置暫存器讀回的 `x_max` / `y_max`，在此硬體上與實體 800×480 面板解析度不符。原始座標會在 `touch_read()` 中重新縮放：

```c
pt.x = data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

#### 虛擬按鈕點擊判定

`touch_hint_hit_test(x, y)` 會將觸控座標對應到三個虛擬導覽按鈕之一。欄位邊界是實際圖示中心位置（`BTN_HINT_CX1`、`BTN_HINT_CX2`、`BTN_HINT_CX3`）之間的中點，而非將螢幕寬度三等分——圖示群聚在寬橫向畫布的水平中心附近，因此等寬的三等分會使點擊目標錯位。

```mermaid
graph LR
    T["touch_read()\nx、y、pressed"]
    HIT["touch_hint_hit_test(x, y)"]
    NONE["BTN_NONE\ny 位於 BTN_HINT_BASE_Y 上方"]
    B1["BTN_1  向上箭頭\nx 位於 boundary_1_2 左側"]
    B2["BTN_2  向下箭頭\n位於 boundary_1_2 與 boundary_2_3 之間"]
    B3["BTN_3  核取記號\nx 位於 boundary_2_3 右側"]

    T --> HIT
    HIT --> NONE
    HIT --> B1
    HIT --> B2
    HIT --> B3
```

在提示列上確認觸控後：
1. `draw_button_hint_pressed(vbtn)` 以 `BTN_PRESSED_COLOR`（紫色）重新繪製圖示。
2. 會呼叫 `buzzer_beep_short()`（在本開發板上為無動作）。
3. 延遲 80 ms 以提供視覺回饋。
4. `draw_button_hints()` 以正常顏色重新繪製該列。
5. `dispatch_button(vbtn)` 執行對應的動作。

---

### `buttons.c` — 按鈕驅動程式

標準的主動低電位 GPIO 輸入驅動程式，具 50 ms 軟體去抖動與放開偵測。`pin_bit()` 輔助函式對任何 `GPIO_NUM_NC` 引腳都回傳 `0ULL`，避免組出無效的位元遮罩。當組合引腳遮罩為零時（本開發板上三個按鈕皆為 NC），`buttons_init()` 會立即返回，因此不會誤設定任何 GPIO。

`button_wait_press(timeout_ms)`：
- 以 20 ms 為間隔輪詢，直到 `timeout_ms` 為止。
- 偵測到按下時，再等待 50 ms 去彈跳、重新檢查，然後等待放開 + 50 ms 放開去彈跳。
- 在主迴圈中以 `timeout_ms = 100` 呼叫，以便在不阻塞的情況下維持編碼器的反應速度。

---

### `encoder.c` — 旋轉編碼器驅動程式

使用 ESP32 的 PCNT（脈衝計數器）外設進行完整正交解碼。在此開發板上，`ENCODER_A_PIN` 與 `ENCODER_B_PIN` 皆為 `GPIO_NUM_NC`；`encoder_init()` 會跳過 PCNT 設定，`encoder_read()` 則無條件回傳 `0`。

若其他開發板有焊接這些引腳：
- PCNT 上限／下限設為 ±1000，可防止計數器回繞。
- 1000 ns 突波濾波器與主韌體的設定一致。
- 正交解碼：通道 A 取 A 腳的緣觸發、B 腳的電位；通道 B 取 B 腳的緣觸發、A 腳的電位。
- 每段定位感有 4 個脈衝（`PULSES_PER_DETENT`）。
- 每次非零讀取後即清除計數器；未滿一段定位感的餘數會被捨棄（在約 100 ms 的輪詢間隔下可以接受）。
- 順時針旋轉 → `menu_move(-1)`（向上）；逆時針 → `menu_move(+1)`（向下）。

---

### `buzzer.c` — 蜂鳴器驅動程式

使用 `esp_rom_delay_us()` 以軟體模擬方式輸出 2700 Hz 方波，持續 40 ms。在此開發板上 `BUZZER_PIN` 為 `GPIO_NUM_NC`；`buzzer_init()` 與 `buzzer_beep_short()` 都會提前返回，不更動 GPIO。若其他開發板有焊接蜂鳴器，则在點擊虛擬按鍵時提供聲音確認回饋。

---

### `sdcard.c` — SD 卡驅動程式

採用 SPI 介面的 SD 卡，使用 ESP-IDF 的 `esp_vfs_fat_sdspi_mount()` / `esp_vfs_fat_sdcard_unmount()`。靜態的 `spi_bus_inited` 旗標確保 SPI _bus 只初始化一次，即使重複進行掛載／卸載循環也是如此。`sdcard_unmount()` 之後刻意保持 SPI _bus 為已初始化狀態，以避免干擾 TFT 顯示器的 SPI _bus。

掛載設定重點：
- `format_if_mount_failed = false` — 永不格式化無法識別的卡。
- `max_files = 4` — 足以應付韌體讀取與重新命名的操作。
- `disk_status_check_enable = true` — 偵測卡片是否被拔出。

---

### `factory_log.h` — 除錯記錄閘門

```mermaid
graph LR
    CFG["CMakeLists.txt\nENABLE_FACTORY_DEBUG_LOG"]
    ON["FACTORY_LOG_LEVEL = 1\nFACTORY_LOGD 對應到 ESP_LOGI(...)"]
    OFF["FACTORY_LOG_LEVEL = 0\nFACTORY_LOGD 編譯後不存在"]
    SIL["factory_log_silence_sd_stack()\nesp_log_level_set 將各 tag 設為 NONE\nsdmmc / vfs_fat_sdmmc / sdmmc_periph\nsdmmc_req / sdmmc_common\nfatfs / sdspi / sd_diskio"]

    CFG -->|開啟| ON
    CFG -->|關閉| OFF
    ON -.->|"無論如何都會在 app_main 中呼叫"| SIL
    OFF -.->|"無論如何都會在 app_main 中呼叫"| SIL
```

`ESP_LOGW` / `ESP_LOGE` are always active regardless of `FACTORY_LOG_LEVEL`. ESP-IDF internal startup logs (emitted before `app_main()`) are silenced by a separate `sdkconfig.prod_log` overlay applied at build time when `ENABLE_FACTORY_DEBUG_LOG` is OFF. `factory_log_silence_sd_stack()` mutes the SD/FAT driver tags at runtime; in debug builds (`FACTORY_LOG_LEVEL=1`) the sdkconfig ceiling is raised to INFO for everything, which would otherwise flood output with SD stack internals.

---

## OTA 備份／還原機制

This board does not use a custom bootloader hook. Recovery is entered when the main firmware executes the `[ESP444]FACTORY` command (`esp444.cpp`), which:

1. Backs up the two 32-byte otadata entries to `OTADATA_BACKUP_OFFSET` (0xB000).
2. Writes the magic word `0xAA55AA55` at `OTADATA_BACKUP_OFFSET + 0x40`.
3. Calls `esp_ota_set_boot_partition(factory)` and reboots.

On every startup the factory app checks for and processes this backup before touching the display:

```mermaid
sequenceDiagram
    participant F as 出廠 app_main
    participant BK as Flash 位置 0xB000（備份磁區）
    participant OD as Flash 位置 0x10000（otadata）

    F->>BK: esp_flash_read(+0x40 偏移處的 magic，4 位元組)
    alt magic == 0xAA55AA55
        BK-->>F: 存在有效的備份
        F->>BK: 讀取 entry1（+0x00 處的 32 位元組）
        F->>BK: 讀取 entry2（+0x20 處的 32 位元組）
        alt 兩個項目皆非空（非全為 0xFF）
            F->>OD: esp_flash_erase_region(0x10000, 4 KB)
            F->>OD: esp_flash_erase_region(0x11000, 4 KB)
            F->>OD: esp_flash_write(entry1 至 0x10000)
            F->>OD: esp_flash_write(entry2 至 0x11000)
        else 項目為空
            Note over F: 跳過寫入，otadata 維持為已抹除狀態
        end
        F->>BK: esp_flash_erase_region(0xB000, 4 KB) 以清除 magic
        F-->>F: 回傳 true
    else 無有效的 magic
        F-->>F: 跳過還原，回傳 false
    end
```

> ⚠️ **`OTADATA_BACKUP_OFFSET`（0xB000）的關鍵限制**：
> - 必須位於 bootloader 結束之後。
> - 必須位於分割區表（`CONFIG_PARTITION_TABLE_OFFSET = 0xC000`）之前。
> - 必須以 4 KB 對齊。
> - 不得與任何分割區重疊。
>
> 出廠應用的 `sdkconfig` **必須**設定 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`，因為 `esp_flash_erase_region(NULL, 0xB000, …)` 指向的位址低於第一個資料分割區，ESP-IDF 預設會拒絕此操作。這是刻意為之：出廠應用是具特權的還原工具。
>
> 移植到新開發板時，請重新計算 `OTADATA_BACKUP_OFFSET`，並以相同值更新**本檔案**與 `main/core/commands/esp444.cpp`。

---

## SD 卡韌體／資源燒錄流程

```mermaid
flowchart TD
    START["execute_selected_action()"]
    MOUNT["sdcard_mount()"]
    FOPEN["fopen esp3dfw.bin 或 ui_resources.bin"]
    SIZE_CHECK["驗證：0 < size <= 分割區大小"]
    SCREEN["draw_flashing_screen()\n切勿關閉電源！"]
    BEGIN["esp_ota_begin() 用於韌體\n或 esp_partition_erase_range() 用於資源"]
    LOOP["讀取 1024 B 區塊\nfread 後接 esp_ota_write 或 esp_partition_write\ndraw_progress(percent)"]
    FINISH["esp_ota_end() + esp_ota_set_boot_partition()\n僅韌體路徑"]
    RESULT_OK["draw_result 成功\n重新命名為 .ok\nvTaskDelay 2s\nesp_restart()"]
    RESULT_FAIL["draw_result 失敗\n重新命名為 .bad\nvTaskDelay 3s\nprobe_sd_files() + draw_menu()"]
    ABORT["esp_ota_abort(ota_handle)"]

    START --> MOUNT
    MOUNT -->|失敗| RESULT_FAIL
    MOUNT -->|成功| FOPEN
    FOPEN -->|失敗| RESULT_FAIL
    FOPEN -->|成功| SIZE_CHECK
    SIZE_CHECK -->|無效| RESULT_FAIL
    SIZE_CHECK -->|有效| SCREEN
    SCREEN --> BEGIN
    BEGIN -->|失敗| RESULT_FAIL
    BEGIN -->|成功| LOOP
    LOOP -->|讀取或寫入錯誤| ABORT
    ABORT --> RESULT_FAIL
    LOOP -->|所有位元組已寫入| FINISH
    FINISH -->|失敗| RESULT_FAIL
    FINISH -->|成功| RESULT_OK
```

**SD probe**: `probe_sd_files()` mounts the SD card, checks for `esp3dfw.bin` and `ui_resources.bin`, sets `sd_has_fw` / `sd_has_res` flags, then unmounts. These flags drive the SD indicator row (`draw_sd_indicators()`), but **not** whether SD menu items appear — those are always present regardless of card content.

**Resources variant check**: when flashing `ui_resources.bin`, the first 16 bytes are inspected for the `ESP3` magic. If present, the embedded 12-byte variant string is logged so firmware/resource mismatches can be caught before the flash completes.

---

## 輸入派送流程

```mermaid
flowchart TD
    LOOP["主迴圈迭代"]
    SNAP["snapshot_check()\nGPIO0 去抖動輪詢 - 僅限 ENABLE_SNAPSHOT"]
    ENC["encoder_read()\n在此開發板上回傳 0 - NC 引腳"]
    BTN["button_wait_press(100ms)\n在此開發板上回傳 BTN_NONE - NC 引腳"]
    TOUCH["touch_read()\nGT911 輪詢 - 在此開發板上啟用"]
    HITTEST["touch_hint_hit_test(x, y)\n虛擬按鈕欄位對應"]
    FEEDBACK["draw_button_hint_pressed()\nbuzzer_beep_short() 無動作\nvTaskDelay 80ms\ndraw_button_hints()"]
    DISPATCH["dispatch_button(btn_id)"]
    UP["menu_move(-1)\nBTN_1 或 CW 編碼器"]
    DOWN["menu_move(+1)\nBTN_2 或 CCW 編碼器"]
    SELECT["execute_selected_action()\nBTN_3"]

    LOOP --> SNAP
    SNAP --> ENC
    ENC -->|enc 大於 0| UP
    ENC -->|enc 小於 0| DOWN
    ENC -->|enc 等於 0| BTN
    BTN --> TOUCH
    TOUCH -->|未按下或位於提示列外| LOOP
    TOUCH -->|在提示列內按下| HITTEST
    HITTEST --> FEEDBACK
    FEEDBACK --> DISPATCH
    DISPATCH --> UP
    DISPATCH --> DOWN
    DISPATCH --> SELECT
    UP --> LOOP
    DOWN --> LOOP
    SELECT --> LOOP
```

---

## 建置系統

出廠應用是一個獨立的 ESP-IDF 專案，根目錄為 `boards/esp32s3_8048s070c/Factory/`。它與此開發板上的主韌體目標共用建置腳本基礎設施；完整的變體清單與建置流程請見 [`esp32s3_8048s070c_build`](esp32s3_8048s070c_build_scripts.md)。

### 建置命令

```bash
# From the repository root — using the board's build script:
python boards/esp32s3_8048s070c/build_scripts/build_one.py factory
python boards/esp32s3_8048s070c/build_scripts/build_one.py factory --clean

# Check-only (CMake configure without building):
python boards/esp32s3_8048s070c/build_scripts/build_one.py factory --check

# Directly with idf.py (from the factory app directory):
cd boards/esp32s3_8048s070c/Factory
idf.py -B build/factory build
idf.py -B build/factory flash monitor
```

### 主要 CMake 建置旗標

| 旗標 | 效果 |
|------|--------|
| `ENABLE_FACTORY_DEBUG_LOG` | 設定 `FACTORY_LOG_LEVEL=1`；啟用 `FACTORY_LOGD` → `ESP_LOGI` 輸出 |
| `ENABLE_SNAPSHOT` | 新增 GPIO0 快照擷取；使用時需要 SD 卡可存取 |
| `ENABLE_CUSTOM_BOOT_LOADER` | 在此開發板上**一律為 OFF** — 不需要 bootloader 掛鉤 |

---

## 燒錄工具

### `tools/flash_all.py` — 完整開發板燒錄

透過 `subprocess` 呼叫 `esptool`，協調完整或部分燒錄。三種互斥模式：

| 模式 | 命令 | 燒錄檔案 |
|------|---------|---------------|
| `--recovery` | 首次／替換設定 | `bootloader.bin` + `partitions.bin` + `factory.bin` |
| `--full --fw <bin>` | 含韌體的完整映像 | `--recovery` 的全部內容 + 燒錄至 `app0` 的韌體 |
| `--fw <bin>` | 開發迭代：僅韌體 | 燒錄至 `0x20000` 的 `esp3dfw.bin` |

固定燒錄位址對照表：

| 位址偏移 | 內容 |
|--------|---------|
| `0x1000` | `bootloader.bin` |
| `0xC000` | `partitions.bin`（44 KB 的 bootloader 區域 — 比 ESP-IDF 預設的 `0x8000` 更大） |
| `0x20000` | `app0` 韌體 |
| 自動偵測 | `factory.bin`（從 `partitions*.csv` 解析；8 MB 佈局預設為 `0x7A0000`） |

連接埠會透過掃描 CP210x、CH340、CH910、FTDI USB-UART 描述自動偵測；可用 `--port` 覆寫。

### `tools/flash_factory.py` — 僅出廠分割區

適合在不影響主韌體的情況下更新還原應用。會自動從分割區表 CSV 讀取出廠分割區的偏移量。

```bash
python flash_factory.py                           # auto-detect port and offset
python flash_factory.py --port /dev/ttyUSB0      # specify port
python flash_factory.py --port COM3 --offset 0x7A0000   # manual offset
python flash_factory.py --bin custom_factory.bin          # custom binary
```

---

## 與其他模組的關係

| 模組 | 關係 |
|--------|-------------|
| [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) | 共用相同的實體硬體（EK9716 面板、GT911 觸控、`hw_config.h` 引腳定義），但出廠應用不使用 LVGL，直接驅動外設 |
| [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md) | 主要參考設計 — 選單架構與 OTA 備援機制完全相同；差異在於 ILI9341 SPI 顯示器、電阻式 XPT2046 觸控，以及實體按鍵／編碼器／蜂鳴器 |
| [`factory_app`](factory_app.md) | 跨開發板的模式文件 — 說明所有出廠應用共用的原始碼佈局 |
| [`esp32s3_8048s070c_build`](esp32s3_8048s070c_build_scripts.md) | 此出廠應用與該板所有主韌體變體共用的建置腳本 |
| [`touch_drivers`](touch_drivers.md) | 直接沿用 `hardware/common/drivers/touch_gt911` 的 `touch_gt911` 元件 |
| [`display_drivers_rgb`](display_drivers_rgb.md) | `gfx.c` 透過 `ek9716_flush()` 引用的 EK9716 RGB 並列面板驅動程式 |

---

## 關鍵常數參考

| 常數 | 數值 | 說明 |
|----------|-------|-------------|
| `OTADATA_OFFSET` | `0x10000` | OTA 資料分割區的 Flash 位址 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 每個 otadata 扇區的大小（4 KB） |
| `OTADATA_ENTRY_SIZE` | `32` | 一筆 otadata 項目的位元組大小 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 備份扇區位址（位於 bootloader 與分割區表之間） |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 備份扇區內 magic 字的偏移量 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 確認存在有效備份的 magic 值 |
| `SCREEN_WIDTH` | `800` | 邏輯螢幕寬度（像素） |
| `SCREEN_HEIGHT` | `480` | 邏輯螢幕高度（像素） |
| `FONT_WIDTH` | `12` | 字形寬度（像素）（font12x24） |
| `FONT_HEIGHT` | `24` | 字形高度（像素）（font12x24） |
| `MENU_START_Y` | `94` | 第一個選單項目的 Y 座標 |
| `MENU_ITEM_H` | `34` | 每個選單項目列的高度（像素） |
| `BTN_CIRCLE_R` | `30` | 虛擬按鈕圓形圖示的半徑 |
| `BEEP_FREQ_HZ` | `2700` | 蜂鳴器輸出頻率 |
| `BEEP_DURATION_MS` | `40` | 蜂鳴器鳴響持續時間 |
| `DEBOUNCE_MS` | `50` | 按鈕按下／放開的彈跳消除時間 |
| `PULSES_PER_DETENT` | `4` | 每個編碼器定位段（detent）的 PCNT 原始脈衝數 |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | SD 卡上預期的韌體二進位檔 |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | SD 卡上預期的 UI 資源二進位檔 |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | 燒錄成功後重新命名的韌體二進位檔 |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | 燒錄失敗後重新命名的韌體二進位檔 |


## 設計文件（儲存庫）

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
