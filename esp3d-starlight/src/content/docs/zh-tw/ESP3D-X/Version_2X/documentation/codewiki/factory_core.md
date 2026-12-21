---
title: "`factory_core` 模組總覽"
---

# `factory_core` 模組總覽

## 目的

`factory_core` 是出廠救援韌體的應用程式邏輯層。它以獨立的 ESP-IDF 應用程式形式，從專屬的 `factory` 快閃分割區執行 — 與主韌體完全分離，且不依賴 LVGL。其職責如下：

- 在救援模式下開機後，立即於顯示器上呈現互動式救援選單。
- 將新韌體（`esp3dfw.bin`）或 UI 資源（`ui_resources.bin`）從 SD 卡燒錄至 OTA 分割區。
- 切換使用中的開機分割區（`app0` / `app1`）並重新啟動。
- 從主韌體在移交給救援模式之前所寫入的備份，還原 ESP32 的 OTA 資料磁區。

此模組刻意保持精簡：不使用基於堆積的 UI 框架、沒有背景任務、僅有單一 `app_main` FreeRTOS 任務，並全程使用靜態緩衝區。

---

## 架構

### 在程式碼庫中的位置

```
Factory_Application_&_Bootloader
└── factory_app  (ESP32 boards)  /  factory_app_core  (ESP32-S3 boards)
    └── factory_core  ◄── this module
        ├── factory_app_entry
        ├── factory_menu_system
        ├── factory_update_actions
        │   ├── factory_update_actions_otadata
        │   ├── factory_update_actions_sd_flash
        │   └── factory_update_actions_dispatch
        ├── factory_visual_feedback
        ├── factory_snapshot
        └── factory_input_dispatch
```

`factory_core` 所使用、但位於其之外的支援模組：

```
factory_graphics  ·  factory_buttons  ·  factory_touch
factory_encoder   ·  factory_buzzer   ·  factory_sdcard
factory_lcd_drivers  ·  factory_logging
```

### 模組互動

```mermaid
graph TD
    BSP["開發板 BSP\n（LCD 驅動程式、GPIO）"]
    GFX["factory_graphics\n（gfx.c - 原始像素圖層）"]
    HW["factory_buttons\nfactory_encoder\nfactory_touch\nfactory_buzzer"]
    SD["factory_sdcard\nsdcard_mount/unmount"]

    ENTRY["factory_app_entry\napp_main()"]
    MENU["factory_menu_system\ndraw_menu, menu_move"]
    UPDATE["factory_update_actions\naction_sd_update\nrestore_otadata_from_backup"]
    VFB["factory_visual_feedback\ndraw_progress, draw_result"]
    SNAP["factory_snapshot\nsnapshot_check"]
    DISP["factory_input_dispatch\ndispatch_button\ntouch_hint_hit_test"]

    ENTRY --> MENU
    ENTRY --> DISP
    ENTRY --> UPDATE
    DISP --> MENU
    DISP --> UPDATE
    UPDATE --> VFB
    UPDATE --> SD
    MENU --> VFB
    MENU --> GFX
    VFB --> GFX
    SNAP --> GFX
    GFX --> BSP
    DISP --> HW
```

### 啟動順序

```mermaid
sequenceDiagram
    participant RTOS as FreeRTOS
    participant E as app_main
    participant F as esp_flash OTA API
    participant LCD as 開發板 LCD 驅動程式
    participant HW as 按鍵／編碼器／觸控／蜂鳴器
    participant SD as SD 卡／選單

    RTOS->>E: 呼叫 app_main()
    E->>E: factory_log_silence_sd_stack()
    E->>F: restore_otadata_from_backup()
    E->>LCD: <board>_init() ＋ 背光開啟
    E->>E: gfx_init()
    E->>HW: buttons_init(), encoder_init(), touch_init()
    E->>HW: buzzer_init()
    E->>F: esp_partition_find_first("app1") → has_app1 旗標
    E->>SD: probe_sd_files()
    E->>SD: draw_menu()
    E->>E: 進入無限事件迴圈
```

### 主事件迴圈

```mermaid
flowchart TD
    L([迴圈]) --> SNAP{ENABLE_SNAPSHOT?}
    SNAP -- 是 --> SC[snapshot_check\nGPIO0 去彈跳]
    SNAP -- 否 --> ENC
    SC --> ENC[encoder_read]
    ENC -- 增量 --> MV[menu_move ±1]
    ENC -- 0 --> BTN
    MV --> BTN
    BTN[button_wait_press 100ms] -- BTN_1/2/3 --> DB[dispatch_button]
    BTN -- 無 --> TCH
    DB --> TCH
    TCH[touch_read] -- 新的按壓 --> HIT[touch_hint_hit_test]
    HIT -- vbtn --> FB[draw_button_hint_pressed\nbuzzer_beep_short\n80ms 延遲\ndraw_button_hints]
    FB --> DB2[dispatch_button vbtn]
    DB2 --> DONE
    TCH -- 未按壓 --> DONE
    DONE --> L
```

### OTA 資料備份／還原流程

```mermaid
flowchart TD
    A([restore_otadata_from_backup]) --> B{魔術數值 @ 0xB040\n== 0xAA55AA55？}
    B -- 否 --> Z([return false－跳過])
    B -- 是 --> D[從 0xB000 與 0xB020 讀取項目]
    D --> E{兩者是否全為 0xFF？}
    E -- 是 --> I
    E -- 否 --> G[抹除 0x10000 + 0x11000\n寫回項目]
    G --> I[抹除備份磁區 0xB000]
    I --> J([return true])
```

---

## 子模組

| 子模組 | 路徑 | 職責 |
|---|---|---|
| `factory_app_entry` | `boards/*/Factory/main/main.c::app_main` | 硬體初始化、OTA 還原、選單啟動、無限事件迴圈 |
| `factory_menu_system` | `main.c::draw_menu, menu_move, menu_select, …` | 繪製可捲動的回覆選單；處理導覽；顯示狀態 |
| `factory_update_actions` | `main.c::action_sd_update, action_sd_update_res, boot_partition, …` | 從 SD 燒錄韌體／資源；切換開機分割區；OTA 資料還原 |
| `factory_visual_feedback` | `main.c::draw_flashing_screen, draw_progress, draw_result, …` | 進度條、燒錄警告畫面、成功／失敗橫幅、SD 指示 |
| `factory_snapshot` | `main.c::snapshot_check, snapshot_take, snap_find_next_number` | 開發工具：由 GPIO0 觸發，將全螢幕原始 RGB565 影像擷取到 SD（編譯時選擇性啟用） |
| `factory_input_dispatch` | `main.c::dispatch_button, touch_hint_hit_test` | 將旋轉編碼器／實體按鈕／觸控螢幕正規化為 `button_id_t`；分派至選單或更新動作 |

---

## 支援的開發板變體

此模組依開發板各自重複一份。所有開發板共用完全相同的邏輯；差異僅限於 LCD 驅動程式、螢幕尺寸與 IO 擴充器初始化。

| 開發板 | 顯示器 | 匯流排 | 特殊需求 |
|---|---|---|---|
| `esp32_2432s028r` | ILI9341 | SPI | — |
| `esp32_3248s035c/r` | ST7796 | SPI | — |
| `esp32s3_4827s043c` | ILI9485 | SPI | — |
| `esp32s3_8048s043c/050c/070c` | ST7262 | RGB | — |
| `esp32s3_8048_touch_lcd_7` | ST7262 | RGB | SD_CS 使用 CH422G IO 擴充器 |
| `esp32s3_bzm_tft35_gt911` | ST7796 | SPI | — |
| `esp32s3_hmi43v3` | RM68120 | I80 | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 | I80 | — |
| `pibot_pendant_v1_0` | ILI9341 | SPI | 實體按鈕 + 旋轉編碼器 + 電位器 |

---

## 關鍵常數（所有開發板，必須與 `esp444.cpp` 一致）

| 常數 | 值 | 說明 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 使用中的 OTA 資料分割區位址 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 分割區表之前的備份磁區 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 驗證是否存在真正的備份 |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | 韌體二進位檔輸入 |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | UI 資源二進位檔輸入 |

> factory 的 `sdkconfig` 必須設定 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`，因為位於 `0xB000` 的備份磁區在第一筆分割區項目之前。

---

## 參考資料

| 文件 | 主題 |
|---|---|
| `docs/Factory/factory_app_technical_doc.md` | Factory 應用程式設計、開機程式整合 |
| `docs/features/feature_resource_matrix.md` | 分割區配置與 OTA 槽位策略 |
| `docs/architecture/display_drivers.md` | SPI / I80 / RGB 驅動程式架構、方向／旋轉 |
| `docs/guides/esp32_memory_constraints.md` | 影響靜態緩衝區做法的堆積記憶體限制 |
| `docs/hardware/pibot-cnc-pendant-hardware-documentation.md` | `pibot_pendant_v1_0` 的實體按鈕與編碼器接線 |
