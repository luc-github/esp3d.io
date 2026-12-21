---
title: "Factory App Core — 進入點（`factory_app_core_factory_app_entry`）"
---

# Factory App Core — 進入點（`factory_app_core_factory_app_entry`）

## 簡介

本模組是工廠還原韌體的 **ESP-IDF 應用程式進入點**。它在 `factory_app_core` 群組中五種仍在支援的開發板變體上，實作了 ESP-IDF 所需的唯一彙出符號 —— `app_main`。其職責為：

1. 從快閃備份還原 OTA 分割區的記錄（在任何其他工作之前）。
2. 依各開發板正確的順序啟動顯示與輸入硬體。
3. 偵測可用的快閃分割區與 SD 卡上的負載檔案。
4. 建立並繪製還原選單。
5. 執行無限事件迴圈，接收來自實體按鍵、旋轉編碼器與觸控螢幕的輸入。

本模組以五份幾乎相同、各對應一塊開發板的原始碼檔案存在，並編譯為彼此獨立的二進位檔。差異僅限於 LCD 驅動程式呼叫、螢幕幾何常數，以及在兩塊開發板上因硬體共用限制而額外加入的匯流排／擴充晶片初始化步驟。

| 開發板原始檔 | 顯示驅動程式 | 工廠進入方式 |
|---|---|---|
| `boards/esp32s3_8048s070c/Factory/main/main.c` | EK9716（RGB 並行，800 × 480） | 軟體 `[ESP444]FACTORY` 指令 |
| `boards/esp32s3_bzm_tft35_gt911/Factory/main/main.c` | ST7796（SPI，320 × 480） | 軟體 `[ESP444]FACTORY` 指令 |
| `boards/esp32s3_hmi43v3/Factory/main/main.c` | RM68120（i80 並行） | 軟體 `[ESP444]FACTORY` 指令 |
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/main.c` | ST7796（i80 並行） | 軟體 `[ESP444]FACTORY` 指令 |
| `boards/pibot_pendant_v1_0/Factory/main/main.c` | ILI9341（SPI，240 × 320） | 自訂 bootloader 鉤子（開機時按住按鍵）**或**軟體指令 |

---

## 模組在系統中的位置

`factory_app_core_factory_app_entry` 是 `factory_core` 子樹的一片葉節點。所有更上層的脈絡都在 [factory_core.md](factory_core.md) 與 [factory_app.md](factory_app.md) 中。`app_main` 在執行時期會委派給以下同層子模組：

| 同層模組文件 | 職責 |
|---|---|
| [factory_menu_system.md](factory_menu_system.md) | 選單資料模型、導覽、繪製 |
| [factory_update_actions.md](factory_update_actions.md) | 韌體／資源燒錄、OTA 分割區選擇 |
| [factory_visual_feedback.md](factory_visual_feedback.md) | 進度條、燒錄畫面、結果顯示 |
| [factory_snapshot.md](factory_snapshot.md) | 將除錯畫面擷圖至 SD 卡 |
| [factory_input_dispatch.md](factory_input_dispatch.md) | 按鍵／觸控／編碼器的統一派送 |
| [factory_hardware_drivers.md](factory_app.md) | 開發板 LCD、觸控、按鍵、編碼器、蜂鳴器驅動程式 |
| [factory_graphics.md](factory_graphics.md) | 底層像素繪製（`gfx_*`） |
| [factory_sdcard.md](factory_sdcard.md) | SD 卡掛載／卸載／檔案存在性偵測 |
| [factory_logging.md](factory_logging.md) | 記錄輸出靜音工具 |

---

## 架構總覽

```mermaid
graph TD
    subgraph "factory_app_core_factory_app_entry - app_main"
        A[app_main] --> B[restore_otadata_from_backup]
        A --> C[硬體初始化]
        A --> D[分割區偵測]
        A --> E[選單建構]
        A --> F[主事件迴圈]
    end

    subgraph "硬體初始化 - 依序"
        C --> C1[factory_log_silence_sd_stack]
        C --> C2["I2C 匯流排 + TCA9554 IO 擴充器\nhmi43v3 限定"]
        C --> C3[顯示驅動初始化]
        C --> C4[背光啟用]
        C --> C5[gfx_init]
        C --> C6[buttons_init]
        C --> C7[encoder_init]
        C --> C8[touch_init]
        C --> C9[buzzer_init]
    end

    subgraph "主事件迴圈"
        F --> F1["snapshot_check()\nif ENABLE_SNAPSHOT"]
        F --> F2[encoder_read]
        F --> F3["button_wait_press(100 ms)"]
        F --> F4[touch_read]
        F2 --> G[menu_move]
        F3 --> H[dispatch_button]
        F4 --> I[touch_hint_hit_test]
        I --> H
    end

    subgraph "同層模組"
        H --> J[factory_input_dispatch]
        J --> K[factory_menu_system]
        J --> L[factory_update_actions]
    end
```

---

## 出廠分割區常式進入路徑

裝置在出廠分割區中抵達 `app_main` 的方式,pibot 板與所有其他板並不相同:

```mermaid
flowchart LR
    subgraph "pibot_pendant_v1_0"
        PB1["Power on\n+ button held"] --> PB2["Custom bootloader hook\nbootloader_before_init in hooks.c"]
        PB2 --> PB3["backup_and_erase_otadata()\nat offset 0xB000"]
        PB3 --> PB4["設定開機 → 出廠分割區"]
        PB4 --> PB5["esp_restart()"]
        PB5 --> PB6["app_main - 出廠分割區"]
    end

    subgraph "所有其他開發板"
        OB1["主韌體執行中"] --> OB2["User sends\n[ESP444]FACTORY command"]
        OB2 --> OB3["esp444.cpp:\n1. Back up otadata → 0xB000\n2. Erase otadata\n3. Set boot → factory\n4. esp_restart()"]
        OB3 --> OB4["app_main - 出廠分割區"]
    end
```

> **關鍵不變式：**在兩條路徑中，呼叫端都會在將開機指標切換為 factory *之前*，先將目前的 `otadata` 備份到 flash 偏移位置 `0xB000`。`app_main` 中的 `restore_otadata_from_backup()` 對這兩條路徑而言都是對稱的。

---

## OTA 資料還原

`app_main` 的第一個動作——在顯示之前、在任何使用者互動之前——就是 `restore_otadata_from_backup()`。這會還原 ESP-IDF 的 OTA slot 選擇器，讓從 recovery 內部斷電重啟後，會回到先前正確使用中的應用程式分割區，而不是 factory 分割區。

### Flash 佈局（備份區域）

```
0x00000  Bootloader
         ...
0x0B000  ◄── OTADATA_BACKUP_OFFSET (4 KB sector, below partition table)
         [0x00 – 0x1F]  OTA Entry 1     (32 bytes)
         [0x20 – 0x3F]  OTA Entry 2     (32 bytes)
         [0x40 – 0x43]  BACKUP_MAGIC    = 0xAA55AA55
         ...
0x0C000  Partition table
0x0D000  NVS
         ...
0x10000  ◄── OTADATA_OFFSET (active otadata — two 4 KB sectors)
0x11000
```

> **⚠ 需要 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。** 位址 `0xB000` 位於第一個正常分割區之前。ESP-IDF 預設會中止對該區域的寫入。出廠應用程式是一個刻意設計為特权的救援工具。

### 還原決策流程圖

```mermaid
flowchart TD
    A[app_main 開始執行] --> B["esp_flash_read magic\n位於 0xB040"]
    B --> C{magic ==\n0xAA55AA55？}
    C -- 否 --> D[無有效備份 - 跳過還原]
    C -- 是 --> E["從 0xB000 讀取 32 位元組的 Entry1\n從 0xB020 讀取 32 位元組的 Entry2"]
    E --> F{兩個項目\n是否全為 0xFF？}
    F -- 是 --> G[跳過寫入 - flash 已抹除]
    F -- 否 --> H["抹除 0x10000 磁區\n抹除 0x11000 磁區"]
    H --> I["若不為空則寫入 Entry1 → 0x10000\n若不為空則寫入 Entry2 → 0x11000"]
    I --> J[OTA 資料已還原]
    J --> K["抹除備份磁區 0xB000\n防止再次觸發"]
    G --> K
    D --> L[繼續硬體初始化]
    K --> L
```

### OTA 常數（五塊開發板皆相同）

| 常數 | 數值 | 用途 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 作用中 otadata 的快閃位址 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 KB 磁區大小 |
| `OTADATA_ENTRY_SIZE` | `32` | 每個 OTA 槽位描述子的位元組數 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 備份磁區位址 |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 備份磁區內 magic word 的偏移量 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 確認有效備份存在的標記值 |

> 這些常數**必須與**主韌體中使用的數值**完全一致**（pibot 以外的所有板子為 `esp444.cpp`，pibot 為 `hooks.c`）。

---

## 硬體初始化順序

`app_main` 會嚴格按照既定順序初始化硬體。偏離此順序會造成難以察覺的故障（螢幕空白、觸控無回應）。

### 共用順序（所有開發板）

```mermaid
sequenceDiagram
    participant RTOS as FreeRTOS
    participant AM as app_main
    participant LOG as factory_log
    participant FL as esp_flash / OTA API
    participant DISP as 開發板顯示驅動程式
    participant GFX as gfx 圖層
    participant HW as 按鈕 / 編碼器 / 觸控 / 蜂鳴器

    RTOS->>AM: 已呼叫 app_main()
    AM->>LOG: factory_log_silence_sd_stack()
    AM->>FL: restore_otadata_from_backup()
    FL-->>AM: 完成（找到或未找到備份——兩者皆安全）
    Note over AM,DISP: 此處可能會執行開發板專屬的額外作業——請參見下一節
    AM->>DISP: <board>_init()
    DISP-->>AM: ESP_OK 或 abort()
    AM->>DISP: <board>_backlight(true)
    AM->>GFX: gfx_init()
    AM->>HW: buttons_init()
    AM->>HW: encoder_init()
    AM->>HW: touch_init()
    AM->>HW: buzzer_init()
    AM->>AM: 分割區偵測 + 選單建立 + draw_menu()
    AM->>AM: 進入無限事件迴圈
```

### 與開發板相關的排序限制

有兩塊開發板因為硬體共用而帶來額外排序限制：

```mermaid
graph LR
    subgraph "esp32s3_hmi43v3"
        H1["bus_i2c_init()\n共用 I2C 匯流排"] --> H2["io_tca9554_configure()\nTCA9554 控制：\n• LCD 背光位元\n• 觸控控制器重定位元"]
        H2 --> H3["rm68120_init()\n顯示器初始化"]
        H3 --> H4["touch_init()\nI2C 匯流排已啟用"]
    end

    subgraph "esp32s3_zx3d50ce02s_usrc_4832"
        Z1["st7796_i80_init()\n面板重設脈衝在此發出"] --> Z2["GPIO TFT_LED 拉高\n純 GPIO 背光"]
        Z2 --> Z3["touch_init()\n必須在顯示器之後：\n共用 TFT_RST_PIN"]
    end

    subgraph "所有其他開發板"
        O1["<board>_init()\n顯示器初始化"] --> O2["<board>_backlight(true)"]
        O2 --> O3["touch_init()"]
    end
```

**hmi43v3 理由：** TCA9554 IO 擴充器同時控制 LCD 背光致能位元與觸控控制器的硬體重置線。必須在顯示器初始化之前完成擴充器的設定（否則顯示器將看不見任何內容），也必須在 `touch_init()` 之前完成設定（否則觸控 IC 會一直停留在重置狀態）。

**zx3d50ce02s_usrc_4832 rationale：** 顯示面板與 FT6336U 觸控控制器共用同一支實體 `TFT_RST_PIN`。`st7796_i80_init()` 程序會發出重置脈衝，同時讓觸控 IC 脫離重置狀態。若在顯示器初始化之前就呼叫 `touch_init()`，會與這個重置順序產生衝突。

---

## 啟動流程

```mermaid
flowchart TD
    Start([ESP-IDF 呼叫 app_main]) --> SilenceLog[factory_log_silence_sd_stack]
    SilenceLog --> Restore[restore_otadata_from_backup]
    Restore --> BoardInit["開發板顯示器初始化\n開發板背光開啟"]
    BoardInit --> Abort{初始化回傳值\nESP_OK？}
    Abort -- 否 --> Die["esp3d_log_e 錯誤\nvTaskDelay 200 ms\nabort()"]
    Abort -- 是 --> GFX[gfx_init]
    GFX --> Input["buttons_init\nencoder_init\ntouch_init"]
    Input --> Buzzer[buzzer_init]
    Buzzer --> Parts["esp_partition_find_first app1\n→ has_app1 旗標"]
    Parts --> BuildMenu[建立 menu_items 陣列]
    BuildMenu --> ProbeSD["probe_sd_files()\n→ sd_has_fw / sd_has_res"]
    ProbeSD --> DrawMenu[draw_menu]
    DrawMenu --> SnapCfg["gpio_config GPIO_NUM_0\nif ENABLE_SNAPSHOT"]
    SnapCfg --> Loop([主事件迴圈])
```

---

## 分割區偵測與選單建構

硬體初始化之後,`app_main` 會偵測 flash 配置,並據此建立選單:

```mermaid
flowchart TD
    A[開始建置功能表] --> B["新增：開機 app0 - 一律"]
    B --> C{app1 分割區\n存在？}
    C -- 是 --> D["新增：開機 app1"]
    C -- 否 --> E
    D --> E["新增：燒錄韌體 SD → app0 - 一律"]
    E --> F{app1 存在？}
    F -- 是 --> G["新增：燒錄韌體 SD → app1"]
    F -- 否 --> H
    G --> H["新增：燒錄 UI 資源 SD - 一律"]
    H --> I["probe_sd_files()\n掛載 SD,檢查 esp3dfw.bin\n與 ui_resources.bin,然後卸載"]
    I --> J[draw_menu\n在標題列顯示 FW / RES 指示圖示]
```

`probe_sd_files()` 會掛載 SD 卡、測試檔案是否存在，然後立即卸載。其結果（`sd_has_fw`、`sd_has_res`）會驅動選單標題列中的「FW」與「RES」視覺指示器。SD 檔案的命名慣例記錄於 [factory_sdcard.md](factory_sdcard.md)。

---

## 主要事件迴圈

初始化之後，`app_main` 會進入無限輪詢迴圈。不會建立任何其他 RTOS 任務；整個 factory app 都在單一的 `app_main` 任務內執行。

```mermaid
flowchart TD
    LOOP["while (1)"] --> SNAP{"ENABLE_SNAPSHOT\n已定義？"}
    SNAP -- 是 --> SC["snapshot_check()\nGPIO0 / BOOT 按鈕去抖動\n+ 擷取至 SD"]
    SNAP -- 否 --> ENC
    SC --> ENC

    ENC["encoder_read()\n非阻塞"] --> ENC_UP{enc > 0？}
    ENC_UP -- 是 --> MU["menu_move(-1)  向上捲動"]
    ENC_UP -- 否 --> ENC_DN{enc < 0？}
    ENC_DN -- 是 --> MD["menu_move(+1)  向下捲動"]
    ENC_DN -- 否 --> BTN
    MU --> BTN
    MD --> BTN

    BTN["button_wait_press(100 ms)\n阻塞式，含逾時"] --> DB["dispatch_button(btn)"]
    DB --> TCH

    TCH["touch_read()\n非阻塞式"] --> TP{"pressed &&\n!touch_was_pressed?"}
    TP -- 否 --> TWP
    TP -- 是 --> HT["touch_hint_hit_test(x, y)"]
    HT --> VB{vbtn != BTN_NONE?}
    VB -- 否 --> TWP
    VB -- 是 --> VFDB["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay 80 ms\ndraw_button_hints()"]
    VFDB --> DB2["dispatch_button(vbtn)"]
    DB2 --> TWP
    TWP["touch_was_pressed = touch.pressed"] --> LOOP
```

### 由 `dispatch_button` 統一的輸入來源

三種輸入來源最終都導向 `dispatch_button(button_id_t)`：

| 輸入來源 | 條件 | 對應至 |
|---|---|---|
| 實體 `BTN_1` | 按下 | `menu_move(-1)` — 向上捲動 |
| 實體 `BTN_2` | 按下 | `menu_move(+1)` — 向下捲動 |
| 實體 `BTN_3` | 按下 | `execute_selected_action()` — 確認 |
| 編碼器順時針（CW）單步 | `encoder_read() > 0` | `menu_move(-1)` |
| 編碼器逆時針（CCW）單步 | `encoder_read() < 0` | `menu_move(+1)` |
| 觸控 BTN_1 區域 | 輕觸 | `menu_move(-1)` |
| 觸控 BTN_2 區域 | 輕觸 | `menu_move(+1)` |
| 觸控 BTN_3 區域 | 輕觸 | `execute_selected_action()` |

在沒有實體硬體的 ESP32-S3 開發板上，`BUTTON_n_PIN` 與 `ENCODER_n_PIN` 皆為 `GPIO_NUM_NC`。相對應的初始化與讀取呼叫會靜默地不做任何事；觸控是唯一可用的輸入方式。

關於派發機制的實作細節，請參見 [factory_input_dispatch.md](factory_input_dispatch.md)。

### 觸控去彈跳

上升緣偵測器可避免手指按住時重複觸發：

```c
touch_point_t touch = touch_read();
if (touch.pressed && !touch_was_pressed) {
    /* rising edge only — handle once per press */
    button_id_t vbtn = touch_hint_hit_test(touch.x, touch.y);
    if (vbtn != BTN_NONE) {
        draw_button_hint_pressed(vbtn);
        buzzer_beep_short();
        vTaskDelay(pdMS_TO_TICKS(80));
        draw_button_hints();
        dispatch_button(vbtn);
    }
}
touch_was_pressed = touch.pressed;
```

`draw_button_hint_pressed` 與 `dispatch_button` 之間的 80 ms 暫停，可在執行動作之前提供可見的按壓回饋。

### 觸控命中測試策略

三個虛擬按鈕區域覆蓋畫面底部。命中測試會依畫布寬度採用不同的行邊界策略：

| 畫布寬度 | 策略 |
|---|---|
| ≤ 320 px（直向） | 簡單三等分：`x < W/3` → BTN_1、`x < 2W/3` → BTN_2，否則 BTN_3 |
| ≥ 480 px（橫向／大尺寸） | 以實際繪製的圓心 X 座標之間的中點作為邊界——可避免在寬螢幕上，因簡單三等分與實際繪製的圖示未對齊而導致區域誤判 |

---

## 選用的快照子系統

當定義了 `ENABLE_SNAPSHOT` 時，`app_main` 會將 `GPIO_NUM_0`（BOOT 按鈕）設定為額外的輸入。在任何時候按下它，都會將整個畫面擷取成 SD 卡上具編號的 `.raw` 檔案。這是 QA／除錯功能；正式版本建置時不會定義 `ENABLE_SNAPSHOT`。

```mermaid
flowchart LR
    GPIO0["已按下 GPIO_NUM_0"] --> SC["snapshot_check()"]
    SC --> ST["snapshot_take()"]
    ST --> MNT["sdcard_mount()"]
    MNT --> FN["snap_find_next_number()\n掃描 snap000.raw … snap999.raw"]
    FN --> GB["gfx_snapshot_begin(filepath)"]
    GB --> RD{"目前\n正在燒錄？"}
    RD -- 是 --> RF["draw_flashing_screen()\ndraw_progress(last %)"]
    RD -- 否 --> RM["draw_menu()"]
    RF --> GE["gfx_snapshot_end()\n關閉檔案、卸載"]
    RM --> GE
```

完整細節請參閱 [factory_snapshot.md](factory_snapshot.md)。

---

## SD 檔案命名慣例

| 路徑 | 意義 |
|---|---|
| `/sdcard/esp3dfw.bin` | 要燒錄的韌體映像檔 |
| `/sdcard/esp3dfw.ok` | 燒錄成功後由 `.bin` 改名而來 |
| `/sdcard/esp3dfw.bad` | 燒錄失敗後由 `.bin` 改名而來 |
| `/sdcard/ui_resources.bin` | UI 資源分割區映像檔 |
| `/sdcard/ui_resources.ok` | 燒錄成功後改名 |
| `/sdcard/ui_resources.bad` | 燒錄失敗後改名 |
| `/sdcard/snap000.raw` … | 除錯畫面快照（僅限 `ENABLE_SNAPSHOT` 建置） |

---

## 移植到新開發板

新增開發板時：

1. **複製**最接近的現有 `main.c`（依顯示bus類型比對：SPI、i80 或 RGB）。
2. **取代**顯示的 include 與初始化呼叫（`<board>_init()`、`<board>_backlight()`）。
3. **檢查重設腳位共用：**若顯示與觸控共用同一支重設腳，`touch_init()` **必須**在顯示初始化之後執行（請參考 `zx3d50ce02s_usrc_4832`）。
4. **檢查 IO 擴展器：**若任何擴展器控制背光或觸控重設，請在顯示初始化之前加入 bus + 擴展器初始化（請參考 `hmi43v3`）。
5. **保持 `OTADATA_BACKUP_OFFSET` 同步**，與主韌體的 `esp444.cpp`（或採用 bootloader 之開發板的 `hooks.c`）中的數值一致。若新開發板的 bootloader 超過 `0xB000`，請重新計算。
6. **確認**出廠 `sdkconfig` 已設定 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。
7. **依目標解析度調整版面常數**（`MENU_START_Y`、`MENU_ITEM_H`、`FONT_WIDTH`、`BTN_CIRCLE_R`、觸控行邊界）。現有檔案中的原始碼註解已記錄所使用的縮放比例。

---

## 元件相依圖

```mermaid
graph TD
    AM["factory_app_core_factory_app_entry\napp_main()"]

    AM --> ESPAPI["ESP-IDF\nesp_flash · esp_ota_ops\nesp_partition · esp_system"]
    AM --> FLOG["factory_logging\nfactory_log_silence_sd_stack"]
    AM --> DISP["開發板顯示驅動程式\nfactory_hardware_drivers"]
    AM --> GFX["factory_graphics\ngfx_init"]
    AM --> BTN["factory_buttons\nbuttons_init / button_wait_press"]
    AM --> ENC["factory_encoder\nencoder_init / encoder_read"]
    AM --> TCH["factory_touch\ntouch_init / touch_read"]
    AM --> BUZ["factory_buzzer\nbuzzer_init / buzzer_beep_short"]

    AM --> MENU["factory_menu_system\ndraw_menu / menu_move"]
    AM --> UPD["factory_update_actions\nexecute_selected_action"]
    AM --> VIS["factory_visual_feedback\ndraw_flashing_screen / draw_progress"]
    AM --> SNAP["factory_snapshot\nsnapshot_check"]
    AM --> INP["factory_input_dispatch\ndispatch_button / touch_hint_hit_test"]

    MENU --> GFX
    UPD --> ESPAPI
    SNAP --> GFX
    INP --> MENU
    INP --> UPD

    subgraph "僅限 hmi43v3"
        AM --> I2C["esp_lcd I2C bus\nbus_i2c_init"]
        AM --> EXPR["TCA9554 IO expander\nio_tca9554_configure"]
    end
```
