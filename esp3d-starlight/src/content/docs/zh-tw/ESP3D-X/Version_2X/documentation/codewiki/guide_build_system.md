---
title: "建置系統與功能旗標"
---

# 建置系統與功能旗標
相關原始碼檔案

- [CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt)
- [boards/ESP32_C3_BARE/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/ESP32_C3_BARE/build_scripts/common.py)
- [boards/ESP32_S3_WROOM_CAM/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/ESP32_S3_WROOM_CAM/build_scripts/common.py)
- [boards/fysetc_wifi_pro/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/fysetc_wifi_pro/build_scripts/common.py)
- [boards/pibot_pendant_v1_0/board_config.cmake](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake)
- [boards/pibot_pendant_v1_0/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.bt](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.bt)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_ble](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_ble)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_serial](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_serial)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.wifi](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.wifi)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.bt](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.bt)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_ble](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_ble)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_serial](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_serial)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.wifi](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.wifi)
- [cmake/features.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake)
- [cmake/postbuild.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake)
- [cmake/sanity_check.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake)
- [dependencies.lock](https://github.com/luc-github/ESP3D-X/blob/main/dependencies.lock)
- [main/CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt)
- [tools/build_scripts/build_mgr.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py)
- [tools/build_scripts/gen_ota_initial.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/gen_ota_initial.py)
- [tools/flash_scripts/flash_mgr.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/flash_scripts/flash_mgr.py)

## 目的與範圍

本文檔說明 PiBot CNC Pendant 韌體中所使用的、以 CMake 為基礎的建置系統與編譯期功能旗標。內容涵蓋多層次的組態策略（開發板、記憶體、無線通訊與目標韌體）、元件相依性模型，以及如何運用前置處理旗標，針對特定硬體能力與記憶體限制最佳化二進位檔。

---

## 建置系統架構

此韌體採用建基於 ESP-IDF 建置系統之上的精密 CMake 結構，可自動選取開發板組態、記憶體大小與目標 CNC 韌體。

### 組態階層

建置程序遵循根目錄 `CMakeLists.txt` 中定義的特定解析順序：

1. 硬體選取：定義實體開發板（例如 `ESP32_PIBOT_CNC_PENDANT_V1`）。[CMakeLists.txt#6](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L6-L6)
2. Flash 與 PSRAM 大小：設定分割表與應用程式層級的緩衝區大小。[CMakeLists.txt#30-44](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L30-L44)
3. 目標韌體：設定 G-code 方言與 UI 版面配置（FluidNC、grblHAL、Marlin 等）。[CMakeLists.txt#49-55](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L49-L55)
4. 通訊服務：啟用或停用 Serial、USB、WiFi 或 Bluetooth。[CMakeLists.txt#62-68](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L62-L68)

### 各開發板的專屬組態

每個開發板都有一個專屬目錄（例如 `boards/pibot_pendant_v1_0/`），其中包含一個 `board_config.cmake` 檔案。此檔案會強制設定硬體專屬的預設值：

- SDK Config 選取：根據記憶體大小與無線通訊堆疊動態選取 `sdkconfig` 變體。對於 PiBot 開發板，由於缺少 PSRAM，WiFi 與 BT 為互斥。[boards/pibot_pendant_v1_0/board_config.cmake#11-32](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L11-L32)
- 硬體預設值：強制將 `TFT_UI_SERVICE`、`SD_CARD_SERVICE` 以及硬體輸入旗標（`HARDWARE_ENCODER`、`HARDWARE_BUTTONS`、`HARDWARE_SWITCH`、`HARDWARE_POTENTIOMETER`）設為 `ON`。[boards/pibot_pendant_v1_0/board_config.cmake#49-101](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L49-L101)
- 解析度與版面配置：設定 `RESOLUTION_SCREEN`（例如 `res_320_240`）並停用動態旋轉，以最佳化 LVGL 效能。[boards/pibot_pendant_v1_0/board_config.cmake#63-72](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L63-L72)

來源：[CMakeLists.txt#1-135](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L1-L135)[boards/pibot_pendant_v1_0/board_config.cmake#1-112](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L1-L112)

---

## 功能旗標與前置處理巨集

功能旗標在 `cmake/features.cmake` 中由 CMake 的 `OPTION` 變數對應至 C++ 前置處理巨集。這些旗標可讓編譯器移除未使用的程式碼，減少 flash 與 RAM 的佔用空間。

### 對應邏輯（程式碼實體空間）

| CMake 選項 | 前置處理器巨集 | 受影響的功能 |
| --- | --- | --- |
| `TFT_UI_SERVICE` | `ESP3D_DISPLAY_FEATURE` | 啟用 LVGL、UIManager 與 Screen 堆疊。[cmake/features.cmake#189](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L189-L189) |
| `TFT_TOUCH_SERVICE` | `ESP3D_TOUCH_FEATURE` | 啟用觸控控制器驅動程式。[cmake/features.cmake#191](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L191-L191) |
| `HARDWARE_ENCODER` | `ESP3D_HARDWARE_ENCODER_FEATURE` | 啟用基於 PCNT 的旋轉編碼器支援。[cmake/features.cmake#208](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L208-L208) |
| `WIFI_SERVICE` | `ESP3D_WIFI_FEATURE` | 啟用網路堆疊與基於 WiFi 的用戶端。[cmake/features.cmake#141](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L141-L141) |
| `BT_SERVICE` | `ESP3D_BT_FEATURE` | 啟用 Bluetooth Classic（SPP）與 BLE。[cmake/features.cmake#132](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L132-L132) |
| `SOCKET_CLIENT_SERVICE` | `ESP3D_SOCKET_CLIENT_FEATURE` | 啟用用於 CNC-over-IP 的 TCP 用戶端。[cmake/features.cmake#177](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L177-L177) |
| `PROD_BUILD` | `ESP3D_LOG=0` | 關閉所有開發記錄與快照。[cmake/dev_tools.cmake#17-27](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L17-L27) |

### 目標韌體專門化

`cmake/features.cmake` 檔案會依據 `TARGET_FW_*` 旗標注入 include 路徑。這確保只有與所選 CNC 控制器（例如 FluidNC）相關的 G-code 剖析器與 UI 元件對編譯器可見。[cmake/features.cmake#6-64](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L6-L64)

來源：[cmake/features.cmake#1-213](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L1-L213)[cmake/dev_tools.cmake#1-90](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L1-L90)

---

## 元件相依性與原始碼管理

`main/CMakeLists.txt` 檔案扮演動態清單（manifest）的角色，只有在對應的功能旗標啟用時，才會把原始碼目錄附加到 `SOURCES` 清單。

### 動態原始碼納入圖

```mermaid
flowchart LR
    ROOT["main/CMakeLists.txt"]
    CORE["核心原始碼（core、core/commands、modules/gcode_host、modules/values）"]
    subgraph subGraph0 ["條件式模組"]
        SERIAL["modules/serial"]
        WIFI["modules/wifi"]
        BT["modules/bt_serial / modules/bt_ble"]
        TFT["display/cnc/fluidnc"]
        LOG_BACKEND["modules/log/sd 或 telnet"]
    end
    ROOT --> CORE
    ROOT --> SERIAL
    ROOT --> WIFI
    ROOT --> BT
    ROOT --> TFT
    ROOT --> LOG_BACKEND
```

來源：[main/CMakeLists.txt#1-200](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt#L1-L200)

---

## 建置健全性檢查

為避免出現無效的硬體／軟體組合，`cmake/sanity_check.cmake` 會在產生（generation）階段進行驗證。

### 不相容規則

- WiFi 與 Bluetooth：在沒有 PSRAM 的開發板（例如 PiBot Pendant）上兩者互斥，因為 ESP32 無法同時將兩個通訊堆疊常駐於 RAM 中。[cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77)
- Socket 伺服器與用戶端：單一裝置在同一連接埠範圍內，不能同時擔任 TCP 伺服器（被動連線）與 TCP 用戶端（主動連線至 CNC）。[cmake/sanity_check.cmake#87-93](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L87-L93)
- CNC over IP 資源鎖定：若啟用 `SOCKET_CLIENT_SERVICE`，則禁止使用 `SSDP_SERVICE` 與 `WEBUI_SERVER` 等功能，以確保 WiFi station 模式專供 CNC 連線使用。[cmake/sanity_check.cmake#98-125](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L98-L125)
- 記錄後端：後端 1（SD）需要 `SD_CARD_SERVICE=ON`，後端 3（Telnet）需要 `SOCKET_SERVER_SERVICE=ON`。[cmake/sanity_check.cmake#144-156](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L144-L156)

來源：[cmake/sanity_check.cmake#1-160](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L1-L160)

---

## 建置後處理與安裝程式產生

建置系統在 `cmake/postbuild.cmake` 中包含一個建置後步驟，會將產生的二進位檔打包成標準化的目錄結構。

### 建置產物工作流程

1. 偵測：根據記憶體、無線模組與韌體偵測組態名稱（例如 `ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc`）。[cmake/postbuild.cmake#11-68](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L11-L68)
2. 打包：建立 `installer/` 目錄。[cmake/postbuild.cmake#73-86](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L73-L86)
3. 二進位檔命名：複製韌體二進位檔並重新命名，使其包含組態詳細資訊。[cmake/postbuild.cmake#89-96](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L89-L96)
4. OTA 與分割區：產生 `ota_data_initial.bin`，並複製 `partition-table.bin` 以供燒錄。[cmake/postbuild.cmake#98-115](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L98-L115)
5. 燒錄管理員：產生該變體的燒錄映射 JSON，並附上 `flash_mgr.py` 以便散布。[cmake/postbuild.cmake#122-132](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L122-L132)

來源：[cmake/postbuild.cmake#1-148](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L1-L148)

---

## 建置變體自動化

韌體支援使用 Python 腳本自動建置多個變體，這些腳本會帶入特定的 CMake 參數。變體是自各開發板的 `build_scripts/variants.py` 中偵測取得的。[tools/build_scripts/build_mgr.py#125-164](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py#L125-L164)

### 變體對應圖

```mermaid
flowchart LR
    CM["cmake .. && idf.py build"]
    subgraph subGraph1 ["CMake 參數"]
        ARG1["-DMEMORY_4_MB=ON -DWIFI_SERVICE=ON"]
        ARG2["-DMEMORY_8_MB=ON -DBT_SERVICE=ON"]
    end
    subgraph variants_py ["variants.py"]
        V1["4mb_wifi_fluidnc"]
        V2["8mb_bt_serial_fluidnc"]
    end
    V1 --> ARG1
    V2 --> ARG2
    ARG1 --> CM
    ARG2 --> CM
```

### 資源產生

各開發板的 `common.py` 腳本負責產生 `ui_resources` 分割區的二進位檔。這可確保開機圖示、圖標與字型符合特定版本的解析度與目標韌體。[boards/pibot_pendant_v1_0/build_scripts/common.py#142-168](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py#L142-L168)

來源：[tools/build_scripts/build_mgr.py#1-164](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py#L1-L164)[boards/pibot_pendant_v1_0/build_scripts/common.py#1-168](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py#L1-L168)
