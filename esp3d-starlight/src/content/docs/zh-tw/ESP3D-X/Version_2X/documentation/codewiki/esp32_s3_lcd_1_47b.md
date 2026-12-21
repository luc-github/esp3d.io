---
title: "ESP32-S3-LCD-1.47B — 開發板支援套件"
---

# ESP32-S3-LCD-1.47B — 開發板支援套件

**ESP32_S3_LCD_1_47B** BSP 的目标為 Waveshare ESP32-S3-LCD-1.47B：採用 ESP32-S3R8（8 MB octal PSRAM）與 W25Q128 16 MB 快閃記憶體，1.47" 172 × 320 IPS 面板由 **ST7789** 控制器經 SPI 驅動、**無觸控**、TF 卡槽以 SDIO 4-bit 模式連接，以及原生 USB-C 連接器（GPIO19/20）。

它是 [ESP32-S3-Touch-LCD-1.47](esp32_s3_touch_lcd_1_47.md) 的無觸控姊妹板，並共用其完整的軟體架構：small UI tier 儀表板（`UI_TIER=SMALL`、`main/display/small_ui/`）、UART0 上的 CNC 連線、供遠端服務使用的 WiFi、device 角色的原生 USB（USB CDC command client，請參見 [usb_cdc_device](usb_cdc_device.md)）。本頁列出不同的部分；共用的內容（LVGL 接線、任務、分割區、sdkconfig、variant）則在姊妹板頁面上說明。

BSP 位於 `boards/ESP32_S3_LCD_1_47B/` 之下。它使用共用的驅動程式 `disp_st7789`（[display_spi_drivers](display_spi_drivers.md)）。

---

## 1. 硬體規格

| 項目 | 數值 |
|---|---|
| SoC | ESP32-S3R8（GPIO35-37 上的 8 MB octal PSRAM） |
| Flash | W25Q128，16 MB（`MEMORY_16_MB` 為必要） |
| 顯示器 | 1.47" IPS 172 × 320、ST7789、SPI（直向）、色彩反轉 ON、可見區域位於第 34 欄。第 0 列為與 USB-C 連接器相反的一側 |
| 觸控 | 無 |
| SD 卡 | TF 卡槽、SDIO 4-bit（SDMMC slot 1）、20 MHz（2026-11-04 已在硬體上確認掛載與列表；未測試更高頻率） |
| USB | GPIO19/20 上的原生 USB-C。VBUS 經二極體 D1 供電至 VSYS：本板無法為 USB 裝置供電，因此沒有 USB host 角色 |
| CNC 連線 | UART0，TX GPIO43／RX GPIO44，115200 bps |
| 按鈕 | BOOT（GPIO0，儀表板頁面按鈕）與 RESET |
| 板上未使用 | RGB LED（GPIO38） |
| 出廠應用程式 | 無 |

**引腳來源。** `board_config.h` 是依據 Waveshare 電路圖（`ESP32-S3-LCD-1.47B_schematic_diagram.pdf`，其中未標明 LCD 控制器）與使用者的板子引腳圖（2026-10-31）撰寫。兩者在 LCD 資料／控制線與 SD 卡上一致，但背光為 **GPIO48**，而非電路圖上的 GPIO46（GPIO46 無法點亮背光）。電路圖可能是另一種版本，因此其其他部分（GPIO47/48 上的 QMI8658 IMU、電池 ADC）不可信且未採用。引腳、色彩、反轉、34 px 偏移與背光已於 2026-11-04 以啟動測試在硬體上確認。

### GPIO 引腳配置

| 功能 | GPIO | 備註 |
|---|---|---|
| LCD SCLK | 40 | SPI2_HOST |
| LCD MOSI | 45 | 無 MISO |
| LCD CS | 42 | |
| LCD DC | 41 | |
| LCD RST | 39 | |
| LCD 背光 | 48 | 高電位有效，可輸出 PWM（以一般 GPIO 驅動） |
| SD CMD / CLK | 15 / 14 | |
| SD D0 / D1 / D2 / D3 | 16 / 18 / 17 / 21 | |
| UART TX / RX | 43 / 44 | UART0 |
| 頁面按鈕 | 0 | BOOT 鍵，低電位有效 |
| USB D- / D+ | 19 / 20 | 保留，切勿重複使用 |

---

## 2. BSP 元件結構

與姊妹板相同的檔案（請參見 [esp32_s3_touch_lcd_1_47 §2](esp32_s3_touch_lcd_1_47.md#2-bsp-component-structure)）。差異：

- `components/bsp/CMakeLists.txt` 需要 `disp_st7789`（無 `touch_axs5106`、無 `esp_driver_i2c`）。
- `board_config.h` 沒有 `TOUCH_*` 常數。
- `board_get_name()` 回傳 `"ESP32-S3-LCD-1.47B"`，`board_get_version()` 回傳 `"v1.0"`。

---

## 3. 建置組態（`board_config.cmake`）

與姊妹板相同，除了：

| 設定 | 數值 |
|---|---|
| 根選項 | `ESP32_S3_LCD_1_47B` |
| `TFT_TARGET` | `ESP32_S3_LCD_1_47B` |
| `TFT_UI_SERVICE` | `ON`（`UI_TIER=SMALL`），搭配 `BOARD_DISPLAY_TEST` 時為 `OFF` |
| `TFT_TOUCH_SERVICE` | 一律為 `OFF`（無觸控） |
| `ESP3D_HOSTNAME` | `"ESP32-S3-LCD-147B"` |

`BOARD_USB_CDC_DEVICE_SUPPORTED=ON`、`USB_SERIAL_SERVICE=OFF`（VBUS 無法供電）、`BUZZER_SERVICE=OFF`、無硬體控制、`ESP3D_FALLBACK_MODE="1"`，sdkconfig 預設值僅在第一次設定時套用。

---

## 4. 開發板初始化與 LVGL

`board_init()` 有相同的三條路徑（顯示測試／small UI／headless），且一律回傳 `ESP_OK`。`init_display_and_lvgl()` 是姊妹板的流程，但沒有觸控部分：

1. `st7789_spi_configure()`：`SPI2_HOST`、40 MHz、DMA 自動、背光 GPIO48 高電位有效、`SPI_ST7789_ORIENTATION_PORTRAIT`、`invert_colors = true`（IPS 面板：ST7789 需要開啟反轉才能呈現正確色彩）、`col_offset = 34`、RGB 順序。
2. `lv_init()`、`lv_display_create(172, 320)`、一次內部 DMA 配置切成兩個 20 列的部分緩衝區（2 × 6880 bytes）、在 flush callback 中進行 RGB565 位元組交換、`on_color_trans_done` → `lv_display_flush_ready()`、20 ms 的 `esp_timer` tick。

未註冊任何 LVGL 輸入裝置：儀表板僅由 BOOT 鍵操作（`UI_PAGE_BUTTON_PIN`，由 `main/display/small_ui/` 讀取）。

---

## 5. 顯示啟動測試（`BOARD_DISPLAY_TEST`）

與姊妹板相同的模式，僅顯示部分：

1. 全紅、綠、藍、白（各 1 秒）：色彩與反轉。
2. 黑色、左右白色邊緣、頂部 10 列紅色帶、底部 10 列藍色帶：34 px 偏移與垂直對齊。

任務隨後會刪除自身（無觸控迴圈）。自硬體驗證（2026-11-04）之後，此測試不再有建置 variant。

---

## 6. 任務、分割區、sdkconfig、Variant

- **任務**（`tasks_def.h`）：與姊妹板相同的數值（`tftUI` 8192／優先權 15／核心 1，USB CDC client 4096／5／核心 0，UART RX 4096／10／核心 0……）。
- **分割區**（`partitions_16mb.csv`）：完全相同：`nvs`、`otadata`、`app0`／`app1` 各 5.5 MB、`flashfs` 4.5 MB，factory 行被註解掉，表格位於 `0xC000`。
- **`sdkconfig.16mb.psram.wifi`**：除分割區檔案路徑與主控台註解（TinyUSB 未安裝時以 USB-Serial-JTAG 作為次要主控台）外完全相同。
- **`sdkconfig.usb_cdc_device`**：完全相同（次要主控台為 NONE，TinyUSB 2 個 CDC 埠）。
- **Variant**（`build_scripts/variants.py`）：`16mb_wifi_fluidnc`，建置目錄 `build/s3_lcd_147b_16mb_wifi_fluidnc`，與姊妹板相同的選項組合，並加上 `ESP32_S3_LCD_1_47B=ON`。`common.py` 將建置組態命名為 `ESP32_S3_LCD_1_47B_16MB_<radio>_<firmware>`。`FACTORY_VARIANTS = {}`。

```bash
cd boards/ESP32_S3_LCD_1_47B/build_scripts
python build_one.py 16mb_wifi_fluidnc
```

---

## 相關文件

- [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md) — 姊妹板（共用架構，完整說明）
- [Board_Support_Packages](Board_Support_Packages.md) — 所有開發板
- [display_spi_drivers](display_spi_drivers.md) — ST7789 包裝層
- [usb_cdc_device](usb_cdc_device.md) — 原生 USB CDC 裝置端 client 與驅動程式
- [UI_Framework_&_Screens](UI_Framework_and_Screens.md) — Small UI tier
- [顯示驅動程式架構](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [儀表板與 UI tier 策略](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md)
