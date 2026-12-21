---
title: "開發板支援套件"
---

# 開發板支援套件

## 總覽

**開發板支援套件**（Board Support Packages）超模組將 `boards/` 下的所有內容歸納在一起——也就是讓單一韌體程式碼庫能執行於 18 種不同硬體目標的各開發板專屬調整，從無螢幕的 WiFi 轉序列橋接器、1.47" 狀態顯示器，到功能完整的觸控手持盒。

每個開發板目錄都遵循共通的三層結構：

- **`components/bsp/`** — 主韌體所使用的硬體抽象層：`board_init.c` / `board_config.h` 實作共通的 C 介面（顯示面板設定、LVGL 設定、觸控／按鈕／編碼器輸入註冊、背光與活動管理），讓應用層永遠不必直接接觸硬體。
- **`Factory/`** — 燒錄至專用 `factory` 分割區的獨立救援應用程式。它可以開機至 OTA 分割區、從 SD 卡燒錄 `esp3dfw.bin` 韌體與 `ui_resources.bin`，並還原 `otadata`，使更新失敗時一律能安全地回滾。它刻意保持精簡（自成一格的 C 驅動程式、無 LVGL、無 esp3d 框架）。
- **`build_scripts/`** — Python 工具（`build_one.py`、`variants.py`、`common.py`），負責組建各開發板的韌體變體（快閃大小、傳輸選項）並產出可燒錄的套件。

> **相關的超模組：**
> - [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) — 各 BSP 所設定之共用的顯示／觸控／輸入驅動程式
> - [Build_&_Development_Tools](Build_and_Development_Tools.md) — 儲存庫層級的工具（開發板建置腳本遵循相同的模式）

---

## 架構總覽

```mermaid
flowchart TD
    APP["主韌體\n(ESP3DX::begin)"]
    BSP["components/bsp\nboard_init() - 共通 C 介面"]
    HAL["硬體週邊驅動程式\n(顯示 / 觸控 / 輸入 / 匯流排)"]
    FACT["Factory 救援應用程式\n(factory 分割區)"]
    BL["自訂開機程式\n(otadata 備份 → 進入救援模式)"]
    BUILD["build_scripts\nPython 變體建置工具"]

    APP --> BSP --> HAL
    BL -->|"開機時按住救援按鈕"| FACT
    FACT -->|"從 SD 卡燒錄 esp3dfw.bin / ui_resources.bin"| APP
    BUILD -.->|"組建與封裝"| APP
    BUILD -.-> FACT
```

### 支援的開發板

**完整手持盒（顯示 + 觸控 + 實體控制）**

| 開發板 | 顯示器 | 匯流排 | 觸控 | 其他輸入 |
|---|---|---|---|---|
| [pibot_pendant_v1_0](pibot_pendant_v1_0_bsp.md) (ESP32) | ILI9341 320×240 | SPI | FT6336U | 3 個按鈕、旋轉編碼器、4 段開關、電位器、蜂鳴器 |

**顯示 + 觸控開發板（僅觸控輸入）**

| 開發板 | 顯示器 | 匯流排 | 觸控 |
|---|---|---|---|
| [dlc32_max_lcd](dlc32_max_lcd.md) (ESP32) | ST7796 3.5″ 480×320 | SPI | 電容式 |
| [esp32_2432s028r](esp32_2432s028r.md) "CYD" (ESP32) | ILI9341 2.8″ | SPI | XPT2046 電阻式 |
| [esp32_3248s035c](esp32_3248s035c.md) (ESP32) | 3.5″ IPS | SPI | GT911 電容式 |
| [esp32_3248s035r](esp32_3248s035r.md) (ESP32) | 3.5″ | SPI | XPT2046 電阻式 |
| [esp32s3_4827s043c](esp32s3_4827s043c.md) | ILI9485 4.3″ 480×272 | RGB 並列 | GT911 |
| [esp32s3_8048s043c](esp32s3_8048s043c.md) | ST7262 4.3″ 800×480 | RGB 並列 | GT911 |
| [esp32s3_8048s050c](esp32s3_8048s050c.md) | ST7262 5″ 800×480 | RGB 並列 | GT911 |
| [esp32s3_8048s070c](esp32s3_8048s070c_bsp.md) | EK9716 7″ 800×480 | RGB 並列 | GT911 |
| [esp32s3_8048_touch_lcd_7](esp32s3_8048_touch_lcd_7.md) | ST7262 7″ 800×480 | RGB 並列 | 電容式（SD CS 經 CH422G 擴充器） |
| [esp32s3_bzm_tft35_gt911](esp32s3_bzm_tft35_gt911_bsp.md) | ST7796 3.5″ 480×320 | SPI | GT911 |
| [esp32s3_hmi43v3](esp32s3_hmi43v3_bsp.md) | RM68120 4.3″ 800×480 | I80 | FT5x06（+ TCA9554 IO 擴充器） |
| [esp32s3_zx3d50ce02s_usrc_4832](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | ST7796 3.5″ 480×320 | I80 | FT5x06 |

**小型狀態顯示器（Small UI 層級、ESP32-S3、16 MB 快閃 + PSRAM）**

| 開發板 | 顯示器 | 觸控 | UI |
|---|---|---|---|
| [ESP32_S3_TOUCH_LCD_1_47](esp32_s3_touch_lcd_1_47.md) (Waveshare ESP32-S3-Touch-LCD-1.47) | JD9853 1.47" 172×320、SPI | AXS5106L | 基本唯讀儀表板（`UI_TIER=SMALL`，請參見 [UI_Framework_&_Screens](UI_Framework_and_Screens.md)） |
| [ESP32_S3_LCD_1_47B](esp32_s3_lcd_1_47b.md) (Waveshare ESP32-S3-LCD-1.47B) | ST7789 1.47" 172×320、SPI | 無（BOOT 鍵 = 換頁按鈕） | 相同的基本儀表板 |

兩款開發板皆為：SD 卡走 SDIO 4-bit、原生 USB 搭配 USB CDC 裝置端用戶端（[usb_cdc_device](usb_cdc_device.md)、`sdkconfig.usb_cdc_device`）、單一建置變體（`16mb_wifi_fluidnc`）、無 factory 應用程式。`BOARD_DISPLAY_TEST` 選項會從 `board_init()` 執行 LCD（及觸控）的硬體點亮測試，而非啟動 UI。

**無螢幕橋接器（無顯示器、無 LVGL）**

| 開發板 | 角色 |
|---|---|
| [esp32_c3_bare](esp32_c3_bare.md) (ESP32-C3) | 位於 CNC 控制器（UART）與遠端 Web UI 之間的最小 WiFi 轉序列橋接器 |
| [esp32_s3_wroom_cam](esp32_s3_wroom_cam.md) (ESP32-S3、16 MB 快閃 / 8 MB PSRAM) | WiFi CNC 橋接器，可選攝影機串流、USB OTG |
| [fysetc_wifi_pro](fysetc_wifi_pro_bsp.md) | WiFi 橋接模組；BSP 為滿足共通介面的最小實作骨架 |

---

## Factory／救援模式

所有顯示器開發板都內建救援堆疊，並依複雜度分為兩種形式：

1. **簡易 factory 應用程式**（多數開發板）：由觸控（或按鈕）驅動的自成一格選單，可從 SD 卡燒錄韌體與 UI 資源，並管理 OTA 分割區選擇——例如請參見 [esp32s3_8048s050c_factory](esp32s3_8048s050c_factory.md)。
2. **自訂開機程式 + factory 應用程式**（[pibot_pendant_v1_0_bootloader](pibot_pendant_v1_0_bootloader.md) + [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md)）：開機時按住按鈕，會使開機程式將 `otadata` 備份到原始快閃磁區、將其抹除，並跳至 factory 分割區；factory 應用程式在離開時還原 `otadata`，因此救援過程中斷電也絕不會使裝置變磚。

RGB 並列匯流排的開發板還需要 `bsp_accessFs` / `bsp_releaseFs` 保護機制，以仲裁共用匯流排上 SD 卡與顯示器的存取；SPI 顯示器開發板（例如 pibot）則不需要。

兩款 1.47" 開發板沒有 factory 應用程式（其 `variants.py` 中的 `FACTORY_VARIANTS = {}`）。

自 a14 起 PiBot 的 8 MB 版面配置：兩個 3 MB OTA 槽（`app0` 0x20000、`app1` 0x320000）、`ui_resources` 256 KB 位於 0x620000、`flashfs` 0x660000；factory 映像燒錄於 0x780000（請參見 [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md)）。

---

## 建置系統

每個開發板都帶有 `build_scripts/` 套件（`build_one.py`、`common.py`、`variants.py`），它會依該開發板的變體矩陣——快閃大小（4/8/16 MB）、傳輸方式（serial、BT serial、BLE）與目標韌體（FluidNC / grblHAL / grbl）——驅動 `idf.py`，然後組建出可燒錄的套件。共用邏輯（清理建置目錄、大小報告、快閃對映表、安裝程式目錄）位於各開發板的 `common.py` 中，與 [tools_build_scripts](tools_build_scripts.md) 所記錄的儲存庫層級工具相互對應。

---

## 跨開發板的設定變更（a14）

- **LVGL 9.6**：其 Kconfig 將 `LV_CONF_SKIP` 預設為 `y`，這會忽略各開發板調整過的 `components/bsp/lv_conf.h`（`LV_MEM_SIZE`、依開發板 DRAM 預算調整的功能集），並退回使用 LVGL 大得許多的預設值。所有顯示器開發板的主要 `sdkconfig.*` 都設定 `CONFIG_LV_CONF_SKIP=n`（無螢幕開發板沒有 LVGL）。
- **系統事件任務堆疊**在 WiFi 的 `sdkconfig` 檔案中由 2048 提升至 3072 位元組（PiBot、dlc32_max_lcd）。
- **Factory `postbuild.cmake`**：`app` 現在依賴 `bootloader` 子建置，因為後置建置步驟會複製 `bootloader.bin`，而乾淨建置可能先執行複製而導致失敗。

---

## 模組地圖

- **小型狀態顯示器：** [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md) · [esp32_s3_lcd_1_47b](esp32_s3_lcd_1_47b.md)
- **無螢幕橋接器：** [esp32_c3_bare](esp32_c3_bare.md) · [esp32_s3_wroom_cam](esp32_s3_wroom_cam.md) · [fysetc_wifi_pro_bsp](fysetc_wifi_pro_bsp.md) · [fysetc_wifi_pro_build_scripts](fysetc_wifi_pro_build_scripts.md)
- **ESP32 顯示器開發板：** [dlc32_max_lcd](dlc32_max_lcd.md) · [esp32_2432s028r](esp32_2432s028r.md) · [esp32_3248s035c](esp32_3248s035c.md) · [esp32_3248s035r](esp32_3248s035r.md)
- **ESP32-S3 顯示器開發板：** [esp32s3_4827s043c](esp32s3_4827s043c.md) · [esp32s3_8048s043c](esp32s3_8048s043c.md) · [esp32s3_8048s050c](esp32s3_8048s050c.md) · [esp32s3_8048_touch_lcd_7](esp32s3_8048_touch_lcd_7.md) · [esp32s3_8048s070c_bsp](esp32s3_8048s070c_bsp.md) · [esp32s3_bzm_tft35_gt911_bsp](esp32s3_bzm_tft35_gt911_bsp.md) · [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) · [esp32s3_zx3d50ce02s_usrc_4832_bsp](esp32s3_zx3d50ce02s_usrc_4832_bsp.md)
- **PiBot Pendant v1.0：** [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) · [pibot_pendant_v1_0_bootloader](pibot_pendant_v1_0_bootloader.md) · [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md) · [pibot_pendant_v1_0_build_scripts](pibot_pendant_v1_0_build_scripts.md)
- **Factory 應用程式（各開發板）：** [esp32_3248s035c_factory](esp32_3248s035c_factory.md) · [esp32_3248s035r_factory](esp32_3248s035r_factory.md) · [esp32s3_4827s043c_factory](esp32s3_4827s043c_factory.md) · [esp32s3_8048s043c_factory](esp32s3_8048s043c_factory.md) · [esp32s3_8048s050c_factory](esp32s3_8048s050c_factory.md) · [esp32s3_8048_touch_lcd_7_factory](esp32s3_8048_touch_lcd_7_factory.md) · [esp32s3_8048s070c_factory_app](esp32s3_8048s070c_factory_app.md) · [esp32s3_bzm_tft35_gt911_factory_app](esp32s3_bzm_tft35_gt911_factory_app.md) · [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) · [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md)


## 設計文件（儲存庫）

- [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)
- [pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)
