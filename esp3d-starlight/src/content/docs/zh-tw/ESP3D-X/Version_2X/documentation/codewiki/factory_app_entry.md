---
title: "工廠應用程式進入點（`factory_app_entry`）"
---

# 工廠應用程式進入點（`factory_app_entry`）

`factory_app_entry` 模組是工廠救援韌體的**應用程式進入點**。它為每一種支援的開發板變體實作了 `app_main()`——也就是 ESP-IDF 在 RTOS 排程器啟動後立即呼叫的函式。它唯一的任務，就是將所有工廠子系統連接起來，並執行互動式救援選單迴圈。

此模組是 `factory_core` 階層中的一個葉節點。它依賴其他所有工廠子模組，但本身不包含任何可重複使用的邏輯；所有選單、快閃記憶體、視覺與輸入邏輯，都放在 [factory_app.md](factory_app.md) 中所說明的兄弟模組裡。

---

## 模組階層

```
Factory_Application_&_Bootloader
└── factory_app
    └── factory_core
        ├── factory_app_entry          ← THIS MODULE (app_main per board)
        ├── factory_menu_system
        ├── factory_update_actions
        ├── factory_visual_feedback
        ├── factory_snapshot
        └── factory_input_dispatch
```

---

## 支援的開發板版本

每塊開發板都有各自的 `boards/<board>/Factory/main/main.c`，會編譯成獨立二進位檔。所有開發板的進入點邏輯在結構上完全相同；差異僅限於 LCD 驅動、螢幕幾何尺寸，以及選擇性的 IO 擴展器初始化。

| 開發板 | 顯示驅動 | 邏輯解析度 | 特殊硬體 |
|---|---|---|---|
| `esp32_2432s028r` | ILI9341（SPI） | 240 × 320 直向 | — |
| `esp32_3248s035c` | ST7796（SPI） | 320 × 480 直向 | — |
| `esp32_3248s035r` | ST7796（SPI） | 320 × 480 直向 | — |
| `esp32s3_4827s043c` | ILI9485（SPI） | 272 × 480（玻璃已旋轉） | — |
| `esp32s3_8048s043c` | ST7262（RGB） | 480 × 272（玻璃已旋轉） | — |
| `esp32s3_8048s050c` | ST7262（RGB） | 480 × 272（玻璃已旋轉） | — |
| `esp32s3_8048s070c` | ST7262（RGB） | 480 × 272（玻璃已旋轉） | — |
| `esp32s3_8048_touch_lcd_7` | ST7262（RGB） | 800 × 480 | **CH422G IO 擴展器**（SD_CS 經 EXIO3） |
| `esp32s3_bzm_tft35_gt911` | ST7796（SPI） | 320 × 480 直向 | — |
| `esp32s3_hmi43v3` | RM68120（I80） | 因型而異 | I80 並列匯流排 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796（I80） | 因型而異 | I80 並列匯流排 |
| `pibot_pendant_v1_0` | ILI9341（SPI） | 240 × 320 直向 | 實體按鍵＋編碼器＋電位器 |

---

## 如何進入出廠應用程式

出廠救援應用程式從 ESP-IDF 的 **factory 分割區**執行——這是與 `app0`/`app1` 分開的獨立快閃記憶體區域。進入機制有兩種：

```mermaid
flowchart LR
    A([開機 / 重置])
    A --> B{是否存在自訂\n開機載入程式？}

    B -- "是（pibot_pendant_v1_0）" --> C[開機載入程式勾點\n檢查實體按鈕]
    C -- 按住按鈕 --> D[開機載入程式抹除 otadata\n→ 出廠設定成為預設開機]
    C -- 未按住按鈕 --> E[正常開機\n→ 主韌體]

    B -- "否（其他所有板子）" --> E

    E --> F[主韌體執行中]
    F -- "使用者傳送 [ESP444]FACTORY" --> G["esp444.cpp：\n1. 備份 otadata → 0xB000\n2. 將出廠設定設為開機分割區\n3. esp_restart()"]
    G --> H

    D --> H([factory app_main 啟動])
```

> **關鍵不變式：** 主韌體一律會*先*把目前的 `otadata` 備份到 flash 偏移位置 `0xB000`，*才*將開機分割區切換為 factory。這樣可確保從 recovery 內部斷電重啟時，會回到正確的 OTA 槽位，而不僅是 `app0`。

---

## OTA 資料備份／還原

`app_main()` 最早執行的動作之一——在顯示之前、在任何使用者互動之前——就是 `restore_otadata_from_backup()`。此函式會直接使用 `esp_flash_*` API 讀寫原始 flash。

### Flash 佈局

```
0x0000  ┌──────────────────────────────┐
        │ Bootloader                   │
        │     ...                      │
0xB000  ├──────────────────────────────┤  ← OTADATA_BACKUP_OFFSET (4 KB sector)
        │ [0x00 – 0x1F] OTA Entry 1   │  (32 bytes)
        │ [0x20 – 0x3F] OTA Entry 2   │  (32 bytes)
        │ [0x40 – 0x43] BACKUP_MAGIC  │  = 0xAA55AA55
        │     ...                      │
0xC000  ├──────────────────────────────┤  Partition table
0xD000  ├──────────────────────────────┤  NVS
        │     ...                      │
0x10000 ├──────────────────────────────┤  ← OTADATA_OFFSET
        │ OTA data sector 0 (4 KB)     │  slot 0 descriptor
0x11000 ├──────────────────────────────┤
        │ OTA data sector 1 (4 KB)     │  slot 1 descriptor
        │     ...                      │
```

### 還原決策邏輯

```mermaid
flowchart TD
    A([restore_otadata_from_backup]) --> B{讀取 magic 於\n0xB040}
    B -- "≠ 0xAA55AA55" --> C([無有效備份 - 傳回 false])
    B -- "== 0xAA55AA55" --> D[從 0xB000 讀取 Entry1\n從 0xB020 讀取 Entry2]
    D --> E{兩個項目\n是否都是 0xFF？}
    E -- 是 --> F[跳過寫入 - flash 已乾淨]
    E -- 否 --> G[抹除 otadata 磁區\n0x10000 與 0x11000]
    G --> H[寫入 Entry1 → 0x10000\n寫入 Entry2 → 0x11000]
    H --> F
    F --> I[抹除備份磁區 0xB000\n避免再次觸發]
    I --> J([傳回 true])
```

> **⚠ 移植注意事項：** `OTADATA_BACKUP_OFFSET`（`0xB000`）必須以 4 KB 對齊，且位於 bootloader 之後、分割區表之前。此數值**必須與**主韌體 `esp444.cpp` 中所使用的常數**完全一致**。出廠的 `sdkconfig` 必須包含 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`，因為此磁區位於第一個使用者分割區之下。

### OTA 常數參考

所有開發板共用相同的數值。這些數值必須與 `esp444.cpp` 保持同步：

| 常數 | 值 | 說明 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 作用中 OTA 資料分割區的 Flash 位址 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 一個 OTA 資料磁區的大小（4 KB） |
| `OTADATA_ENTRY_SIZE` | `32` | 一個 OTA 槽位描述子的內容大小（位元組） |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 備份磁區的 Flash 位址 |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 備份磁區內魔術字所在的偏移量 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 確認有效備份存在的魔術字 |

---

## 初始化順序

`app_main()` 會執行嚴格且依序進行的初始化。所有開發板的流程在結構上完全相同；只有開發板專屬的驅動程式呼叫會出現在顯示器初始化步驟。

```mermaid
sequenceDiagram
    participant RTOS as FreeRTOS
    participant Entry as app_main()
    participant Flash as esp_flash / OTA API
    participant LCD as 開發板 LCD 驅動程式
    participant GFX as gfx 圖形層
    participant HW as 按鍵 / 編碼器 / 觸控 / 蜂鳴器
    participant IO as CH422G IO 擴展器
    participant SD as SD 卡 / 選單

    RTOS->>Entry: 已呼叫 app_main()
    Entry->>Entry: factory_log_silence_sd_stack()
    Note over Entry,Flash: 必須為第一項 —— 在任何其他動作之前保護 otadata
    Entry->>Flash: restore_otadata_from_backup()
    Flash-->>Entry: 已還原備份（或不存在 —— 兩者皆安全）
    Entry->>LCD: <board>_init()
    Note over Entry,LCD: 若回傳值 != ESP_OK 則呼叫 abort()
    Entry->>LCD: <board>_backlight(true)
    Entry->>GFX: gfx_init()
    Entry->>HW: buttons_init()
    Entry->>HW: encoder_init()
    Entry->>HW: touch_init()
    opt 開發板需要 IO 擴展器（esp32s3_8048_touch_lcd_7）
        Entry->>IO: io_ch422g_configure()
        Note over Entry,IO: 必須在 touch_init()（I2C 匯流排）之後、SD 存取之前執行
    end
    Entry->>HW: buzzer_init()
    Entry->>Flash: esp_partition_find_first(APP, "app1")
    Entry->>SD: probe_sd_files()
    Entry->>SD: draw_menu()
    opt 已定義 ENABLE_SNAPSHOT
        Entry->>HW: gpio_config(GPIO_NUM_0)－BOOT 按鈕作為快照觸發
    end
    Entry->>Entry: 進入無限事件迴圈
```

---

## 啟動流程摘要

```mermaid
flowchart TD
    Start([ESP-IDF 呼叫 app_main]) --> SilenceLog[靜默 SD 堆疊日誌]
    SilenceLog --> Restore[restore_otadata_from_backup]
    Restore --> InitLCD[board_init - LCD 初始化 + 開啟背光]
    InitLCD --> Abort{初始化成功嗎？}
    Abort -- 否 --> Die["延遲 200 ms → abort()"]
    Abort -- 是 --> InitGFX[gfx_init]
    InitGFX --> InitInput["buttons_init\nencoder_init\ntouch_init"]
    InitInput --> InitIO["io_ch422g_configure()\n若電路板需要才執行"]
    InitIO --> InitBuzz[buzzer_init]
    InitBuzz --> DetectParts["esp_partition_find_first('app1')\n→ has_app1 旗標"]
    DetectParts --> BuildMenu[建置 menu_items 陣列]
    BuildMenu --> ProbeSD[probe_sd_files]
    ProbeSD --> DrawMenu[draw_menu]
    DrawMenu --> SnapCfg["gpio_config(GPIO_NUM_0)\n若 ENABLE_SNAPSHOT"]
    SnapCfg --> Loop([主事件迴圈 - 無限])
```

---

## 主要事件迴圈

初始化之後,`app_main()` 會進入無限輪詢迴圈。不會建立任何其他 RTOS 任務;整個工廠應用程式都在單一的 `app_main` 任務內執行。

```mermaid
flowchart TD
    L([迴圈開始]) --> S{ENABLE_SNAPSHOT?}
    S -- 是 --> SC["snapshot_check()\nGPIO0 去抖動 + 原始資料擷取至 SD"]
    S -- 否 --> ENC
    SC --> ENC["encoder_read() - 非阻塞"]
    ENC -- CW > 0 --> MU["menu_move(-1)  ↑"]
    ENC -- CCW < 0 --> MD["menu_move(+1)  ↓"]
    ENC -- 0 --> BTN
    MU --> BTN
    MD --> BTN
    BTN["button_wait_press(100 ms)"] -- "BTN_1 / BTN_2 / BTN_3" --> DISP["dispatch_button(btn)"]
    BTN -- BTN_NONE --> TCH
    DISP --> TCH
    TCH["touch_read() - 非阻塞"] -- "pressed && !was_pressed" --> HIT["touch_hint_hit_test(x, y)"]
    TCH -- 沒有新的按下 --> DONE
    HIT -- BTN_NONE --> DONE
    HIT -- vbtn --> FB["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay(80 ms)\ndraw_button_hints()"]
    FB --> VD["dispatch_button(vbtn)"]
    VD --> DONE[更新 touch_was_pressed]
    DONE --> L
```

### 輸入來源與時序

| 來源 | 輪詢方式 | 最大延遲 |
|---|---|---|
| BOOT 按鈕（僅快照） | GPIO 直接讀取＋軟體去抖動 | ~50 ms |
| 旋轉編碼器 | `encoder_read()` 非阻塞 | < 1 ms |
| 實體按鈕 | `button_wait_press(100 ms)` 阻塞 | 100 ms |
| 觸控螢幕（虛擬按鈕） | `touch_read()` 非阻塞＋命中測試 | < 1 ms |

> 沒有實體按鈕或編碼器的開發板，仍會以所有引腳皆設定為 `GPIO_NUM_NC` 的方式呼叫 `buttons_init()` / `encoder_init()`，使這些呼叫成為安全的空操作。這讓 `app_main()` 在各開發板系列之間的結構保持一致。

---

## 按鈕分派

所有輸入來源都會匯聚到單一的 `dispatch_button()` 呼叫，將邏輯按鈕 ID 對應至選單動作：

```mermaid
flowchart LR
    EncCW["編碼器 CW → BTN_1"] --> DB["dispatch_button(btn)"]
    EncCCW["編碼器 CCW → BTN_2"] --> DB
    PhysBtns["實體 BTN_1 / BTN_2 / BTN_3"] --> DB
    Touch["觸控 → 命中測試 → vbtn"] --> DB

    DB -- BTN_1 --> MU["menu_move(-1)  ↑"]
    DB -- BTN_2 --> MD["menu_move(+1)  ↓"]
    DB -- BTN_3 --> EA["execute_selected_action()"]
    EA --> UpdateActions["factory_update_actions"]
```

請參閱 [factory_app.md](factory_app.md) → `factory_input_dispatch` 與 `factory_update_actions`，以了解下游的動作處理邏輯。

---

## 選單建構

選單項目清單是在 `app_main()` 中依偵測到的硬體（雙槽與單槽 OTA）以及 SD 卡探測結果動態建立：

```mermaid
flowchart TD
    A([開始功能表建構]) --> B["一律加入：開機 app0"]
    B --> C{app1 分割區\n存在？}
    C -- 是 --> D["加入：開機 app1"]
    C -- 否 --> E
    D --> E["一律加入：從 SD 燒錄韌體 → app0"]
    E --> F{app1 存在？}
    F -- 是 --> G["加入：從 SD 燒錄韌體 → app1"]
    F -- 否 --> H
    G --> H["一律加入：從 SD 燒錄 UI 資源"]
    H --> I["probe_sd_files()\n→ 設定 fw_found / res_found 旗標"]
    I --> J["draw_menu() - 繪製全螢幕"]
```

SD 檔案存在狀態指示（`FW` / `RES`）會顯示在選單標題列。每當 SD 卡重新掛載時（例如燒錄失敗之後），系統都會重新評估這些指示。

---

## 各開發板差異

### LCD 驅動程式初始化

每個開發板在啟動時會呼叫不同的驅動程式組合：

| 開發板群組 | `_init()` 呼叫 | 匯流排類型 |
|---|---|---|
| `esp32_2432s028r`、`pibot_pendant_v1_0` | `ili9341_init()` | SPI |
| `esp32_3248s035c/r`、`esp32s3_bzm_tft35_gt911` | `st7796_init()` | SPI |
| `esp32s3_4827s043c` | `ili9485_init()` | SPI |
| `esp32s3_8048s043c/050c/070c`、`esp32s3_8048_touch_lcd_7` | `st7262_init()` | RGB 並行 |
| `esp32s3_hmi43v3` | RM68120 初始化 | I80 並行 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 I80 初始化 | I80 並行 |

若 `<board>_init()` 傳回 `ESP_OK` 以外的任何值，`app_main()` 會記錄錯誤、等待 200 ms 讓 UART 緩衝區清空，然後呼叫 `abort()`。在工廠測試應用程式中，顯示失敗沒有任何復原途徑。

### CH422G IO 擴展器（僅限 `esp32s3_8048_touch_lcd_7`）

此開發板透過 CH422G I2C IO 擴展器（EXIO3）連接 SD_CS。工廠測試的 `app_main()` 必須在 `touch_init()`（會建立共用的 I2C 匯流排）**之後**，以及在使用 `probe_sd_files()` 進行第一次 SD 存取**之前**呼叫 `io_ch422g_configure()`。`CH422G_INITIAL_OUTPUT` 位元遮罩（`0x2E & ~(1<<3)`）必須與主韌體中的 `board_init.c` 完全一致，以避免匯流排衝突。

### 觸控命中測試策略

三個虛擬按鈕圓形（BTN_1 = ↑、BTN_2 = ↓、BTN_3 = ✓）繪製在螢幕底部。命中測試會將觸控區域劃分為數個分區：

| 螢幕寬度 | 策略 |
|---|---|
| ≤ 320 px（直向） | 簡單三等分：`x < W/3` → BTN_1、`x < 2W/3` → BTN_2，否則 BTN_3 |
| ≥ 480 px（橫向／大尺寸） | 以實際按鈕中心 X 座標之間的中點作為邊界——可避免在寬螢幕上採用簡單三等分時，分區與實際繪製的圓形按鈕無法對齊的情形 |

### 版面縮放常數

繪圖常數會依開發板進行縮放，以在不同螢幕尺寸之間維持一致的比例：

| 開發板／邏輯解析度 | 字型大小 | `BTN_CIRCLE_R` | `MENU_START_Y` | `MENU_ITEM_H` |
|---|---|---|---|---|
| 240 × 320（ILI9341） | 8 × 16 | 20 | 預設值 | 預設值 |
| 320 × 480（ST7796 SPI） | 11 × 21（×4/3） | 27 | 111 | 40 |
| 272 × 480（ILI9485） | 8 × 16 | 22 | 94 | 34 |
| 480 × 272 / 800 × 480（ST7262） | 12 × 24 | 30 | 依開發板而定 | 依開發板而定 |

---

## SD 檔案路徑常數

| 常數 | 路徑 | 狀態 |
|---|---|---|
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | 輸入：要燒錄的韌體二進位檔 |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | 燒錄成功後重新命名 |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | 燒錄失敗後重新命名 |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | 輸入：UI 資源二進位檔 |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` | 燒錄成功後重新命名 |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` | 燒錄失敗後重新命名 |

---

## 元件相依圖

```mermaid
graph TD
    Entry["出廠應用進入點\napp_main()"]

    Entry --> FLog["出廠日誌記錄\nfactory_log_silence_sd_stack"]
    Entry --> OTA["ESP-IDF esp_flash / esp_ota_ops\nrestore_otadata_from_backup"]
    Entry --> LCD["開發板 LCD 驅動程式\nboard_init / board_backlight"]
    Entry --> GFX["出廠圖形顯示\ngfx_init"]
    Entry --> Btn["出廠按鈕處理\nbuttons_init / button_wait_press"]
    Entry --> Enc["出廠編碼器\nencoder_init / encoder_read"]
    Entry --> Tch["出廠觸控\ntouch_init / touch_read"]
    Entry --> Buz["出廠蜂鳴器\nbuzzer_init / buzzer_beep_short"]
    Entry --> IOExp["CH422G BSP 驅動程式\nio_ch422g_configure\n僅限特定開發板使用"]

    Entry --> Menu["出廠選單系統\ndraw_menu / menu_move"]
    Entry --> Upd["出廠更新操作\nexecute_selected_action"]
    Entry --> Vis["出廠視覺回饋\ndraw_flashing_screen / draw_progress"]
    Entry --> Snap["出廠快照\nsnapshot_check"]
    Entry --> Inp["出廠輸入分派\ndispatch_button / touch_hint_hit_test"]

    Menu --> GFX
    Upd --> OTA
    Snap --> GFX
    Inp --> Menu
    Inp --> Upd
```

---

## 相關文件

| 文件 | 關聯性 |
|---|---|
| [factory_app.md](factory_app.md) | 上層模組——描述完整的 factory app 範圍以及所有同階層的子模組 |
| [docs/Factory/](Factory/) | 補充性的 factory app 設計說明與 bootloader 整合 |
| [docs/architecture/screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 與主韌體的 LVGL 畫面模型相對照；factory 使用無 LVGL 的裸機（bare-metal）GFX |
| [docs/features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | 備份／還原機制所依賴的分區配置與 OTA 槽位策略 |
| [docs/hardware/pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md) | `pibot_pendant_v1_0` 的實體按鍵與編碼器接線 |
