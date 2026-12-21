---
title: "ESP32-S3-Touch-LCD-1.47 — 開發板支援套件"
---

# ESP32-S3-Touch-LCD-1.47 — 開發板支援套件

**ESP32_S3_TOUCH_LCD_1_47** BSP 是針對 Waveshare ESP32-S3-Touch-LCD-1.47 所設計：搭載 ESP32-S3R8（8 MB octal PSRAM）與 16 MB flash、1.47" 172 × 320 IPS 面板（由 **JD9853** 控制器透過 SPI 驅動）、**AXS5106L** 電容式觸控控制器（透過 I²C）、以 SDIO 4-bit 模式連接的 TF 卡槽，以及原生 USB-C 接頭（GPIO19/20）。

它是兩塊**小型狀態顯示**開發板之一（另一塊為其姊妹板 [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md)）。它們不執行 pendant UI：在 `UI_TIER=SMALL` 之下，韌體會建置 `main/display/small_ui/` 中自我contained 的唯讀儀表板（請參見 [UI_Framework_&_Screens](UI_Framework_and_Screens.md)）。CNC 連線使用 UART0；WiFi 負責遠端服務（WebUI、mDNS、SSDP）；原生 USB 埠是 USB **device**（USB CDC command client，請參見 [usb_cdc_device](usb_cdc_device.md)）。

BSP 位於 `boards/ESP32_S3_TOUCH_LCD_1_47/` 之下。它使用共用驅動程式 `disp_jd9853`（[display_spi_drivers](display_spi_drivers.md)）與 `touch_axs5106`（[touch_drivers](touch_drivers.md)）。

---

## 目錄

1. [硬體規格](#1-硬體規格)
2. [BSP 元件結構](#2-bsp-元件結構)
3. [建置設定（`board_config.cmake`）](#3-建置設定board_configcmake)
4. [開發板初始化](#4-開發板初始化)
5. [顯示器與 LVGL](#5-顯示器與-lvgl)
6. [觸控](#6-觸控)
7. [顯示器啟動測試（`BOARD_DISPLAY_TEST`）](#7-顯示器啟動測試board_display_test)
8. [FreeRTOS 任務配置](#8-freertos-任務配置)
9. [Flash 分割區配置](#9-flash-分割區配置)
10. [sdkconfig 檔案](#10-sdkconfig-檔案)
11. [建置腳本與變體](#11-建置腳本與變體)
12. [與 ESP32-S3-LCD-1.47B 的差異](#12-與-esp32-s3-lcd-147b-差異)

---

## 1. 硬體規格

| 項目 | 數值 |
|---|---|
| SoC | ESP32-S3R8（雙核心、240 MHz、GPIO35-37 上 8 MB octal PSRAM） |
| Flash | 16 MB（`MEMORY_16_MB` 為必要：否則 `board_config.cmake` 會以致命錯誤停止） |
| 顯示器 | 1.47" IPS 172 × 320、JD9853、SPI（直向）、色彩反相開啟、可視區域位於 240 欄控制器 RAM 的第 34 欄 |
| 觸控 | AXS5106L、I²C 位址 `0x63`、新的 `driver/i2c_master.h` API |
| SD 卡 | TF 卡槽、SDIO 4-bit（SDMMC 槽 1）、20 MHz、無偵測卡腳位 |
| USB | GPIO19（D-）／GPIO20（D+）上的原生 USB-C，僅 USB device 角色（無 USB OTG host） |
| CNC 連線 | UART0、TX GPIO43／RX GPIO44、115200 bps（同時也是主要主控台） |
| 按鍵 | BOOT（GPIO0，開機後作為儀表板換頁按鈕）與 RESET |
| 蜂鳴器、編碼器、開關、電位器 | 無 |
| 原廠應用程式 | 無 |

`board_config.h` 中引用的來源：Waveshare 腳位定義，以及 ESP3D 3.x 的 PlatformIO 環境 `waveshare_s3_touch_lcd147`。LCD 腳位、色彩、反相、欄位偏移、垂直對齊、觸控接線與直向觸控對應，已於 2026-10-31 以啟動測試在實機上確認。

### GPIO 腳位配置

| 功能 | GPIO | 備註 |
|---|---|---|
| LCD SCLK | 38 | SPI2_HOST |
| LCD MOSI | 39 | 無 MISO |
| LCD CS | 21 | |
| LCD DC | 45 | |
| LCD RST | 40 | |
| LCD 背光 | 46 | 高電壓致動，一般 GPIO（開／關） |
| 觸控 SDA / SCL | 42 / 41 | I²C 埠 0、400 kHz、內部上拉 |
| 觸控 RST / INT | 47 / 48 | INT 未使用（輪詢） |
| SD CMD / CLK | 15 / 16 | |
| SD D0 / D1 / D2 / D3 | 17 / 18 / 13 / 14 | |
| UART TX / RX | 43 / 44 | UART0 |
| 換頁按鈕 | 0 | BOOT 鍵、低電壓致動、外部上拉 |
| USB D- / D+ | 19 / 20 | 保留，切勿重複使用 |

---

## 2. BSP 元件結構

```
boards/ESP32_S3_TOUCH_LCD_1_47/
├── board_config.cmake            # Board selection, forced options, sdkconfig defaults
├── flash_params.json             # esptool parameters (esp32s3, dio, 80m)
├── partitions_16mb.csv           # Dual OTA + flashfs (no factory)
├── sdkconfig.16mb.psram.wifi     # Main sdkconfig defaults
├── sdkconfig.usb_cdc_device      # Added when USB_CDC_DEVICE_SERVICE=ON
├── build_scripts/
│   ├── build_one.py              # CLI: build one variant
│   ├── common.py                 # Build pipeline (same layout as the other boards)
│   └── variants.py               # Variant matrix (one variant)
└── components/bsp/
    ├── CMakeLists.txt            # REQUIRES disp_jd9853, touch_axs5106, lvgl, esp_driver_i2c...
    ├── board_config.h            # Pins, LCD geometry, SD, UART, touch constants
    ├── board_init.c / .h         # board_init(), LVGL setup, bring-up test
    ├── lv_conf.h                 # LVGL 9.6 configuration of the small UI tier
    ├── sd_def.h                  # esp3dSdConfig (SDIO 4-bit)
    ├── serial_def.h              # extern esp3dSerialConfig
    └── tasks_def.h               # Task stacks, priorities, cores, buffer sizes
```

`board_init.h` 提供共同的 BSP 介面：`board_init()`、`board_get_name()`（`"ESP32-S3-Touch-LCD-1.47"`）、`board_get_version()`（`"v1.0"`），以及在小型 UI 建置中由 `main/display/small_ui/` 使用的 `get_lvgl_display()` / `get_lvgl_lock()`。

---

## 3. 建置設定（`board_config.cmake`）

當根選項 `ESP32_S3_TOUCH_LCD_1_47` 為 ON 時生效：

| 設定 | 數值 | 原因 |
|---|---|---|
| `IDF_TARGET` | `esp32s3` | |
| `TFT_TARGET` | `ESP32_S3_TOUCH_LCD_1_47` | |
| `BOARD_USB_CDC_DEVICE_SUPPORTED` | `ON` | USB-C 位於原生接腳且未被占用：由 `cmake/sanity_check.cmake` 檢查是否為自願啟用 |
| `EXTRA_COMPONENT_DIRS` | 當 `USB_CDC_DEVICE_SERVICE=ON` 時 `+ hardware/drivers_usb_device` | TinyUSB 驅動程式元件 |
| `SDKCONFIG_DEFAULTS` | `sdkconfig.16mb.psram.wifi`（+ `sdkconfig.usb_cdc_device`） | 僅在第一次設定時套用（此時尚無 `build/sdkconfig`）：切換 `USB_CDC_DEVICE_SERVICE` 需要乾淨的建置目錄 |
| `TFT_UI_SERVICE` / `TFT_TOUCH_SERVICE` | `ON` / `ON`、`UI_TIER=SMALL` | 小型 UI 層級儀表板 |
| 同上，搭配 `BOARD_DISPLAY_TEST` | `OFF` / `OFF` | 測試在不使用 LVGL 的情況下驅動 LCD 與觸控；會加上 `-DBOARD_DISPLAY_TEST=1` |
| `BUZZER_SERVICE` | `OFF` | 無蜂鳴器 |
| `USB_SERIAL_SERVICE` | `OFF` | USB-C 連接到電腦：無 USB host |
| `HARDWARE_BUTTONS/ENCODER/SWITCH/POTENTIOMETER` | `OFF` | 無實體控制元件（換頁按鈕由小型 UI 自行讀取） |
| `ESP3D_HOSTNAME` | `"ESP32-S3-TOUCH-LCD-147"` | |
| `ESP3D_FALLBACK_MODE` | `"1"` | 連線失敗時停留在 WiFi STA（不回退到 AP） |

---

## 4. 開發板初始化

`board_init()` 在編譯時期三者擇一，且一律回傳 `ESP_OK`：顯示器失敗絕不可中斷韌體其餘部分（WiFi、CNC 連線、USB 必須持續運作）。

```mermaid
flowchart TD
    START["board_init()"] --> T{"BOARD_DISPLAY_TEST?"}
    T -->|是| TEST["display_test_start()\nLCD 與觸控測試任務，不使用 LVGL"]
    T -->|否| S{"ESP3D_UI_SMALL?"}
    S -->|是| UI["init_display_and_lvgl()\nJD9853 + LVGL + AXS5106L"]
    S -->|否| HL["headless：僅記錄日誌"]
    UI -->|"失敗"| NOUI["UI 保持關閉\nget_lvgl_display() 回傳 NULL"]
    TEST --> OK["回傳 ESP_OK"]
    UI --> OK
    NOUI --> OK
    HL --> OK
```

---

## 5. 顯示器與 LVGL

`init_display_and_lvgl()`（僅小型 UI 建置）：

1. `jd9853_spi_configure()`，使用 `SPI2_HOST`、40 MHz（`LCD_SPI_CLOCK_HZ`，保守值：Waveshare 示範程式以 80 MHz 執行）、DMA 自動、背光 GPIO46 高電壓致動、`SPI_JD9853_ORIENTATION_PORTRAIT`、`invert_colors = true`、`col_offset = 34`、RGB 順序。`max_transfer_sz` = 一個 LVGL 緩衝區。
2. `lv_init()`、`lv_display_create(172, 320)`。
3. **一次** `heap_caps_malloc(MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL)` 配置 `2 × 172 × 20 × 2` 位元組（2 × 6880 位元組），並切成兩個局部更新緩衝區（`LCD_BUFFER_LINES_NB = 20`）。失敗時會記錄總剩餘空間與最大可用區塊，並刪除顯示器。
4. 更新（flush）回呼：`lv_draw_sw_rgb565_swap()`（RGB565 在 SPI 上以 MSB 先行）接著 `esp_lcd_panel_draw_bitmap()`。SPI 的 `on_color_trans_done` 回呼會呼叫 `lv_display_flush_ready()`。
5. `esp_timer` 週期性 tick，週期為 `LVGL_TICK_PERIOD_MS`（20 ms）。
6. 觸控（第 6 節）。觸控失敗時仍保留顯示器（「僅顯示」）。

LVGL 任務本身（`tftUI`，核心 1）與儀表板頁面屬於 `main/display/small_ui/`（`ESP3DSmallUi`）。小型 UI 會讀取 BOOT 鍵（`UI_PAGE_BUTTON_PIN`，GPIO0）來切換頁面。

`components/bsp/lv_conf.h` 是小型 UI 層級的設定（內建 Montserrat 字型、較小的 `LV_MEM_SIZE`）；sdkconfig 中的 `CONFIG_LV_CONF_SKIP=n` 可讓它在 LVGL 9.6 之下持續生效。

---

## 6. 觸控

`init_touch()` 使用新 API 自行建立 I²C 匯流排（`i2c_new_master_bus()`、埠 0、SDA 42、SCL 41、內部上拉、雜訊濾波 7），並將控制代碼傳給 `touch_axs5106_configure()`：

| 欄位 | 數值 |
|---|---|
| `i2c_addr` | `TOUCH_AXS5106_I2C_ADDR_DEFAULT`（`0x63`） |
| `i2c_clk_speed` | 400 kHz |
| `rst_pin` | 47 |
| `swap_xy` / `invert_x` / `invert_y` | `false` / `true` / `false`（直向對應已在實機確認：僅 X 鏡像） |
| `x_max` / `y_max` | 172 / 320 |

成功時會註冊一個 LVGL 指標輸入裝置（`touch_read_cb()` → `touch_axs5106_read()`，採輪詢，INT 腳位未使用）。目前的儀表板是唯讀的，沒有觸控小工具：指標裝置已備妥供日後使用。

由於此開發板使用新的 I²C master API，同一個韌體中不得連結舊版的 `driver/i2c.h` 元件（請參見 [i2c_new_api_migration.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)）。

---

## 7. 顯示器啟動測試（`BOARD_DISPLAY_TEST`）

這是 LCD 與觸控驅動程式的硬體測試，由 `board_init()` 在沒有 LVGL 的情況下執行（根層 `OPTION(BOARD_DISPLAY_TEST)`；自硬體驗證之後已不再有建置變體）。緩衝區位於靜態內部 RAM（`172 × 20` 像素的填色緩衝區、4 × 4 的點狀緩衝區）；色彩與 LVGL 路徑一樣採位元組交換。

| 步驟 | 畫面 | 檢查項目 |
|---|---|---|
| 1 | 全紅、全綠、全藍、全白（各 1 秒） | 色彩、反相 |
| 2 | 黑色、左右白色邊緣、頂部 10 列紅色帶狀、底部 10 列藍色帶狀 | 34 px 欄位偏移、垂直偏移（另一色帶出現換行的線）。玻璃圓角會遮住角落像素：屬預期現象 |
| 3 | 30 × 30 的中央方塊，觸控控制器有回應則為綠色，否則為紅色 | 觸控接線 |
| 4 | 每次觸控繪出一個 4 × 4 的白色點 | 觸控對應與顯示器的對照 |

測試任務（`disp_test`，3072 位元組，優先權 1）在重新填入共用填色緩衝區前會等待 50 ms，因為傳輸是非同步排入佇列的（40 MHz 下填滿整個畫面約需 25 ms）。

---

## 8. FreeRTOS 任務配置

取自 `components/bsp/tasks_def.h`：

| 任務 | 堆疊（位元組） | 優先權 | 核心 |
|---|---|---|---|
| `tftNetwork` | 4096 | 0 | 0 |
| `tftUI`（小型 UI LVGL 任務） | 8192 | 15 | 1 |
| `tftStream` | 8192 | 0 | 1 |
| `esp3d_serial_rx_task`（UART0） | 4096 | 10 | 0 |
| `esp3d_usb_cdc_task`（USB CDC command client） | 4096 | 5 | 0 |
| `esp3d_gcode_host_task` | 4096 | 14 | 1 |
| `esp3d_rendering_rx_task` | 4096 | 5 | 1 |
| socket / WebSocket 任務（若有啟用） | 4096 / 8192 | 5 | 0 |
| HTTP 伺服器 | 8192 | （ESP-IDF） | |

其他數值：`STREAM_CHUNK_SIZE` 8192（8 MB PSRAM）、`ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE` 512、HTTP 上下傳讀寫 4096（PSRAM）。TinyUSB 任務執行於核心 0（`CONFIG_TINYUSB_TASK_AFFINITY_CPU0`）。

---

## 9. Flash 分割區配置

`partitions_16mb.csv`，分割區表位於 `0xC000`（`CONFIG_PARTITION_TABLE_OFFSET=0xC000`，48 KB 開機程式區）：

| 名稱 | 類型 | 偏移 | 大小 |
|---|---|---|---|
| `nvs` | data/nvs | `0xD000` | 12 KB |
| `otadata` | data/ota | `0x10000` | 8 KB |
| `app0` | app/ota_0 | `0x20000` | 5.5 MB |
| `app1` | app/ota_1 | `0x5A0000` | 5.5 MB |
| `flashfs` | data/spiffs | `0xB20000` | 4.5 MB |

`factory` 那列（`0xFA0000`，384 KB）已被註解掉：此開發板上沒有原廠應用程式。也沒有 `ui_resources` 分割區：小型 UI 只使用 LVGL 內建的字型與圖示。

---

## 10. sdkconfig 檔案

**`sdkconfig.16mb.psram.wifi`**（主要預設值）：

- Flash 16 MB QIO、240 MHz CPU、`-Os`、C++ exceptions。
- PSRAM 8 MB octal、80 MHz，malloc 配置於 PSRAM（小於 4096 bytes 者來自內部記憶體），WiFi / lwIP 緩衝區位於 PSRAM。未設定 `SPIRAM_FETCH_INSTRUCTIONS` / `SPIRAM_RODATA`（16 KB IRAM-safe 限制）。
- IRAM ISR：保留 UART；SPI master / slave、SPI bus lock 與 GPTimer 的 ISR 移出 IRAM（LCD SPI bus 在沒有它們的情況下仍能運作，已於 bring-up 測試中驗證）。
- `CONFIG_LV_CONF_SKIP=n`（使用開發板的 `lv_conf.h`）。
- HTTPS 伺服器與 WebSocket 支援，`HTTPD_MAX_REQ_HDR_LEN` 為 1024。
- Console 位於 UART0，次要 console 位於 USB-Serial-JTAG（在尚未安裝 TinyUSB 時可透過 USB 進行燒錄／監控）。
- `LWIP_SNTP_MAX_SERVERS=3`、`FATFS_LFN_STACK`、`FREERTOS_TASK_NOTIFICATION_ARRAY_ENTRIES=4`（gcode host），預設 log level 為 NONE，但已編入 VERBOSE。

**`sdkconfig.usb_cdc_device`**（當 `USB_CDC_DEVICE_SERVICE=ON` 時附加）：

- `CONFIG_ESP_CONSOLE_SECONDARY_NONE=y`：一旦 TinyUSB 取得 USB PHY 的控制權，USB-Serial-JTAG 的輸出就無處可去。Console 永遠不會輸出到 TinyUSB CDC 連接埠。
- TinyUSB：`CDC_COUNT=2`（CDC #0 為指令、CDC #1 為 log），RX / TX 緩衝區 512 bytes，字串為 `ESP3D` / `ESP3D-X` / `ESP3D-X CDC`，使用 Espressif VID 與 TinyUSB PID 的預設值，task 位於 core 0。

安裝 TinyUSB 之後，透過 USB 的 esptool 自動重設便失效：燒錄時需要 BOOT + RESET（請參見 [usb_cdc_device](usb_cdc_device.md)）。

---

## 11. 建置腳本與變體

`build_scripts/` 遵循其他開發板的配置（`build_one.py`、`common.py`、`variants.py`，例如請參見 [esp32s3_bzm_tft35_gt911_build_scripts](esp32s3_bzm_tft35_gt911_build_scripts.md)）。`common.py` 將建置組態命名為 `ESP32_S3_TOUCH_LCD_1_47_16MB_<radio>_<firmware>`。

| 變體 | 建置目錄 | 啟用的選項 |
|---|---|---|
| `16mb_wifi_fluidnc` | `build/s3_touch_lcd_147_16mb_wifi_fluidnc` | `ESP32_S3_TOUCH_LCD_1_47`、`MEMORY_16_MB`、`PSRAM_8_MB`、`TARGET_FW_FLUIDNC`、`SERIAL_SERVICE`、`USB_CDC_DEVICE_SERVICE`、`WIFI_SERVICE`、`DISABLE_SERIAL_AUTHENTICATION`、`SD_CARD_SERVICE`、`MDNS_SERVICE`、`SSDP_SERVICE`、`TIME_SERVICE`、`WEB_SERVICES`、`WEBUI_SERVER`、`UPDATE_SERVICE` |

`FACTORY_VARIANTS = {}`：沒有 factory 建置。

```bash
cd boards/ESP32_S3_TOUCH_LCD_1_47/build_scripts
python build_one.py 16mb_wifi_fluidnc           # build
python build_one.py 16mb_wifi_fluidnc --clean   # clean, then build
python build_one.py 16mb_wifi_fluidnc --check   # CMake flags check only
```

---

## 12. 與 ESP32-S3-LCD-1.47B 差異

| | ESP32-S3-Touch-LCD-1.47（本開發板） | [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md) |
|---|---|---|
| LCD 控制器 | JD9853（`disp_jd9853`，自帶面板驅動） | ST7789（`disp_st7789`，ESP-IDF 面板驅動） |
| 觸控 | AXS5106L | 無 |
| LCD 引腳（SCLK/MOSI/CS/DC/RST/BL） | 38 / 39 / 21 / 45 / 40 / 46 | 40 / 45 / 42 / 41 / 39 / 48 |
| SD 引腳（CMD/CLK/D0-D3） | 15 / 16 / 17 / 18 / 13 / 14 | 15 / 14 / 16 / 18 / 17 / 21 |
| 主機名稱 | `ESP32-S3-TOUCH-LCD-147` | `ESP32-S3-LCD-147B` |

其餘部分（SoC、flash、分割區、UART、page 按鈕、LVGL 接線、tasks、變體、USB CDC device）皆相同。

---

## 相關文件

- [Board_Support_Packages](Board_Support_Packages.md) — 所有開發板
- [display_spi_drivers](display_spi_drivers.md) — JD9853 驅動程式
- [touch_drivers](touch_drivers.md) — AXS5106L 驅動程式
- [usb_cdc_device](usb_cdc_device.md) — 原生 USB CDC device 用戶端與驅動程式
- [UI_Framework_&_Screens](UI_Framework_and_Screens.md) — Small UI 層級
- [Display driver architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Display dashboard and UI tiers strategy](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md)
- [USB CDC device client study](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)
- [I²C new API migration](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)
- [Memory constraints](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
