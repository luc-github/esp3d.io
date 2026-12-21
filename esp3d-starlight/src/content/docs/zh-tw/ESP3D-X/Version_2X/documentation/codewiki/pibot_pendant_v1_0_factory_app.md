---
title: "pibot_pendant_v1_0_factory_app"
---

# pibot_pendant_v1_0_factory_app

## 總覽

**PiBot Pendant v1.0 Factory App** 是一套獨立的救援韌體，它從專屬的 `factory` 快閃分割區執行，與主應用程式的 OTA 分割區完全獨立。它提供一個可用觸控與按鍵操作的救援選單，讓使用者能夠：

- **開機進入** `app0` 或 `app1` OTA 分割區
- **燒錄韌體**：從 SD 卡（`esp3dfw.bin`）透過 ESP-IDF OTA API 燒錄至某個 OTA 分割區
- **燒錄 UI 資源**：從 SD 卡（`ui_resources.bin`）燒錄至 `ui_resources` 分割區
- **還原 otadata**：使用由 bootloader 寫入的備份，使救援過程中的任何斷電都會回到先前作用中的 OTA 分割區

此模組刻意保持精簡——它使用輕量、自我包含的 C 驅動程式（不使用 LVGL，也不使用 esp3d 框架），並直接與硬體溝通，讓救援分割區保持小巧且可靠。

> **相關模組：**
> - [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) — 自訂 bootloader，會偵測是否長按進入救援的按鍵、備份並抹除 `otadata`，然後跳至此 factory app
> - [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) — 主韌體的 BSP（基於 LVGL）；共用相同硬體，但是獨立且功能完整的韌體

---

## 架構總覽

```mermaid
flowchart TD
    BL["自訂開機程式\n(pibot_pendant_v1_0_bootloader)"]
    FA["原廠應用程式 - app_main\npibot_pendant_v1_0_factory_app_main"]
    DISP["顯示層\npibot_pendant_v1_0_factory_app_display"]
    INPUT["輸入層\npibot_pendant_v1_0_factory_app_input"]
    STOR["儲存層\npibot_pendant_v1_0_factory_app_storage"]
    TOOLS["Python 工具\npibot_pendant_v1_0_factory_app_tools"]

    BL -->|"開機時按住 BTN3：\n備份 otadata → 跳轉"| FA
    FA --> DISP
    FA --> INPUT
    FA --> STOR
    TOOLS -.->|"透過 esptool 部署\n（開發／量產）"| FA
```

### 分割區配置內容

```mermaid
block-beta
    columns 1
    block:FLASH["ESP32 SPI 快閃記憶體（8 MB）"]:1
        BL2["開機程式  0x0001000"]
        BK["otadata 備份（原始）  0x000B000"]
        PT["分割表  0x000C000"]
        OD["otadata  0x0010000"]
        NVS["nvs"]
        APP0["app0 (ota_0)  0x0020000"]
        APP1["app1 (ota_1)"]
        RES["ui_resources"]
        FS["flashfs"]
        FAC["factory  0x07A0000"]
    end
```

`factory` 分割區位於 8 MB 配置中的 `0x7A0000`。每次進入 recovery 時，自訂 bootloader 會：
1. 讀取兩個 `otadata` 項目，並將其原封不動地備份到 `0xB000`（所有分割區之外的原始磁區），並標記上 magic word `0xAA55AA55`
2. 抹除 `otadata`，以防止 ROM 在 factory app 有機會回覆它之前就載入 OTA app
3. 跳轉到 `factory` 分割區

啟動時，`app_main` 會在初始化任何硬體之前**立即從備份回覆** `otadata`，因此從 recovery 選單重新開機一律會回到最後已知正常的 OTA 分割區。

---

## 子模組結構

```mermaid
graph LR
    subgraph pibot_pendant_v1_0_factory_app["工廠應用模組"]
        MAIN["主應用程式\nmain.c\n─────────────────\n選單系統\nOTA 燒錄動作\nOtadata 還原\n快照擷取"]
        DISP["顯示\ngfx.c · ili9341.c\n─────────────────\nILI9341 SPI 驅動程式\n軟體 GFX 圖層\n快照管道"]
        INPUT["輸入驅動程式\nbuttons.c · encoder.c\ntouch.c\n─────────────────\n去抖動按鍵\nPCNT 編碼器\nFT6336U I²C 觸控"]
        STOR["儲存\nsdcard.c\n─────────────────\nSPI SD 掛載／卸載\nOTA 分割區寫入"]
        TOOLS["Python 工具\nflash_all.py · flash_factory.py\ngenerate_font.py · snap2png.py\n─────────────────\n燒錄 · 字型產生\n快照轉換"]
    end

    MAIN --> DISP
    MAIN --> INPUT
    MAIN --> STOR
```

| 子模組 | 來源檔案 | 文件 |
|---|---|---|
| **主應用程式** | `main.c`、`factory_log.h` | [pibot_pendant_v1_0_factory_app_main.md](pibot_pendant_v1_0_factory_app_main.md) |
| **顯示** | `gfx.c`、`ili9341.c` | [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md) |
| **輸入驅動程式** | `buttons.c`、`encoder.c`、`touch.c/h` | [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md) |
| **儲存** | `sdcard.c` | [pibot_pendant_v1_0_factory_app_storage.md](pibot_pendant_v1_0_factory_app_storage.md) |
| **Python 工具** | `flash_all.py`、`flash_factory.py`、`generate_font.py`、`snap2png.py` | [pibot_pendant_v1_0_factory_app_tools.md](pibot_pendant_v1_0_factory_app_tools.md) |

---

## 應用程式啟動流程

```mermaid
sequenceDiagram
    participant BL as 自訂 Bootloader
    participant APP as app_main
    participant FLASH as ESP Flash
    participant DISP as ILI9341 顯示器
    participant SD as SD 卡

    BL->>FLASH: 讀取 otadata,將備份寫入 0xB000 + magic 0xAA55AA55
    BL->>FLASH: 抹除 otadata(兩個磁區)
    BL->>APP: 跳至 factory 分割區

    APP->>APP: factory_log_silence_sd_stack()
    APP->>FLASH: restore_otadata_from_backup()
    note right of FLASH: 讀取 0xB000,檢查 magic,<br/>還原項目,抹除備份
    APP->>DISP: ili9341_init() → 背光開啟
    APP->>APP: gfx_init()
    APP->>APP: buttons_init()
    APP->>APP: encoder_init() [PCNT]
    APP->>APP: touch_init() [FT6336U I²C]
    APP->>APP: buzzer_init()
    APP->>SD: sdcard_mount() → 偵測 FW 與 RES 檔案
    APP->>DISP: draw_menu()

    loop 主事件迴圈
        APP->>APP: encoder_read() → menu_move()
        APP->>APP: button_wait_press(100ms) → dispatch_button()
        APP->>APP: touch_read() → touch_hint_hit_test() → dispatch_button()
    end
```

---

## 救援選單

選單會在啟動時，依據偵測到的 flash 分割區與 SD 卡內容動態建立：

| 選單項目 | 顯示時機 | 動作 |
|---|---|---|
| **Boot app0** | 一律顯示 | `esp_ota_set_boot_partition("app0")` → `esp_restart()` |
| **Boot app1** | 存在 `app1` 分割區時 | `esp_ota_set_boot_partition("app1")` → `esp_restart()` |
| **SD → app0** | 一律顯示 | 透過 OTA API 將 SD 卡中的 `esp3dfw.bin` 刷入 `app0` |
| **SD → app1** | 存在 `app1` 分割區時 | 透過 OTA API 將 SD 卡中的 `esp3dfw.bin` 刷入 `app1` |
| **SD → resources** | 一律顯示 | 將 SD 卡中的 `ui_resources.bin` 刷入 `ui_resources` 分割區 |

### 導覽模型

```mermaid
flowchart LR
    BTN1["BTN1 ▲ 上"] --> MoveUp["menu_move(-1)"]
    BTN2["BTN2 ▼ 下"] --> MoveDown["menu_move(+1)"]
    BTN3["BTN3 ✓ 選取"] --> Execute["execute_selected_action()"]
    ENC_CW["編碼器順時針"] --> MoveUp
    ENC_CCW["編碼器逆時針"] --> MoveDown
    TOUCH["輕觸虛擬按鈕列"] --> HitTest["touch_hint_hit_test(x,y)"] --> Dispatch["dispatch_button(vbtn)"]
```

### SD 檔案生命週期

| SD 檔案 | 用途 | 成功時 | 失敗時 |
|---|---|---|---|
| `esp3dfw.bin` | 韌體二進位檔 | 重新命名為 → `esp3dfw.ok` | 重新命名為 → `esp3dfw.bad` |
| `ui_resources.bin` | UI 資源包 | 重新命名為 → `ui_resources.ok` | 重新命名為 → `ui_resources.bad` |

重新命名的做法提供了清楚的稽核軌跡：燒錄成功後，原始檔案會以 `.ok` 附註檔名保留下來，因此再次插入同一張 SD 卡不會意外觸發另一次燒錄。

---

## 關鍵設計決策

### 不使用 LVGL / 不使用 esp3d 框架
出廠應用程式使用一個自我包含的軟體 GFX 層（`gfx.c`），透過 SPI 輪詢直接將像素列寫入 ILI9341。這讓出廠分割區保持精簡，並避免任何對耗用大量堆積（heap）的 LVGL 任務基礎設施的依賴。

### Otadata 備份/還原協定
開機程式（bootloader）會將 `otadata` 備份到位址 `0xB000` 的原始 flash 磁區（位於 bootloader 結束處與分割區表之間，在所有分割區項目之外），並以魔術數字 `0xAA55AA55` 標記。出廠應用程式在啟動時會讀取此備份，並在執行任何其他動作之前先還原 `otadata`。系統維持兩項不變式：
- **斷電安全：**還原過程中若發生斷電重啟，仍會回到正確的 OTA 分割區，因為 `otadata` 是在 `app_main` 最前面的幾行就完成還原
- **單次還原：**還原完成後會立即抹除該備份磁區，因此之後冷啟動進入出廠應用程式時不會重複還原

> ⚠️ `OTADATA_BACKUP_OFFSET`（`0xB000`）在 `main.c` 與 `hooks.c` 中必須**完全相同**。移植到新板子時，請針對新的 bootloader 大小重新計算此值，並同時更新兩個檔案。

### Flash 安全旗標
必須在出廠用的 `sdkconfig` 中設定 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。出廠應用程式會抹除 `0xB000` 備份磁區——這個位址低於第一個分割區項目——而 ESP-IDF 預設會拒絕這類操作。這是刻意為之：出廠應用程式是一個直接管理 flash 的特權救援工具。

### 快照擷取（`ENABLE_SNAPSHOT`）
以 `ENABLE_SNAPSHOT` 編譯時，按下 GPIO0（實體 BOOT 按鈕）會將目前畫面狀態擷取到 SD 卡上的一個 `.raw` 檔案。`gfx.c` 層會將所有繪圖呼叫同時寫入顯示器與已開啟的擷取檔案（在繪製的同時逐列寫入），因此即使在燒錄操作進行中也 able 擷取畫面。隨附的 Python 工具 `snap2png.py` 會將 `.raw` 轉為 `.png` 以供檢視。檔案格式細節請見 [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)。

### 以 1 KB 為單位的韌體燒錄
flash 的讀取與寫入是以 1024 位元組的靜態區塊（`uint8_t buf[1024]`）進行。這可限制堆疊用量、避免觸及 SPI DMA 單次傳輸上限，並能逐步顯示進度。

---

## 硬體引腳對應參考

所有引腳指派都定義在 `hw_config.h`（依板子而異，由每個驅動程式引用）。PiBot Pendant v1.0 的主要指派如下：

| 訊號群組 | 引腳 | 驅動程式 |
|---|---|---|
| TFT SPI（ILI9341） | `TFT_MOSI`、`TFT_CLK`、`TFT_CS`、`TFT_DC`、`TFT_LED` | `ili9341.c` |
| SD 卡 SPI | `SD_MOSI`、`SD_MISO`、`SD_CLK`、`SD_CS` | `sdcard.c` |
| 旋轉編碼器 | `ENCODER_A_PIN`、`ENCODER_B_PIN` | `encoder.c`（PCNT） |
| 按鍵 | `BUTTON_1_PIN`、`BUTTON_2_PIN`、`BUTTON_3_PIN` | `buttons.c`（低電位有效、上拉） |
| 觸控 I²C | `TOUCH_SDA_PIN`、`TOUCH_SCL_PIN` | `touch.c`（FT6336U、輪詢） |
| 蜂鳴器 | `BUZZER_PIN` | `buzzer.c`（位元翻轉方波） |
| 快照觸發 | `GPIO_NUM_0`（BOOT 按鈕） | `main.c`（僅限 `ENABLE_SNAPSHOT`） |

---

## 元件相依性圖

```mermaid
graph TD
    MAIN["main.c - app_main"]
    ILI["ili9341.c\nSPI 顯示驅動程式"]
    GFX["gfx.c\n軟體 GFX + 快照"]
    BTN["buttons.c\n去抖動 GPIO"]
    ENC["encoder.c\nPCNT 正交編碼"]
    TCH["touch.c\nFT6336U I²C 輪詢"]
    BUZ["buzzer.c\n位元翻轉方波"]
    SDC["sdcard.c\nSPI VFS FAT 掛載"]
    LOG["factory_log.h\n編譯期日誌開關"]
    HW["hw_config.h\n引腳定義"]

    MAIN --> GFX
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> TCH
    MAIN --> BUZ
    MAIN --> SDC
    MAIN --> LOG
    GFX --> ILI
    ILI --> HW
    BTN --> HW
    ENC --> HW
    TCH --> HW
    BUZ --> HW
    SDC --> HW
```

---

## 相關文件

- [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) — 自訂 bootloader 掛鉤：`is_button_pressed`、`backup_and_erase_otadata`、`beep_confirm`
- [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) — 主韌體 BSP：LVGL、完整的控制事件系統、量產驅動程式堆疊
- [`docs/Factory/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/) — 出廠設計筆記與分割區配置細節
