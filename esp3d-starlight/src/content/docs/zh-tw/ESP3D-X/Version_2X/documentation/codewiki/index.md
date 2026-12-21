---
title: "ESP3D-X 儲存庫總覽"
---

# ESP3D-X 儲存庫總覽

## 目的

`ESP3D-X` 是一個 ESP-IDF 5.x 韌體專案,供在 ESP32/ESP32-S3 硬體上運行的觸控螢幕 CNC 手控器使用。它為由 FluidNC、grbl 或 grblHAL 控制的 CNC 機械,提供多傳輸、多韌體目標的手控器 UI。此韌體負責即時 GCode 串流、機械狀態顯示、jog 控制、工件探測、檔案管理與遠端存取——全部在主要目標電路板上沒有外部 PSRAM 的單一受限 MCU 上完成。

---

## 端對端架構

### 頂層模組地圖

```mermaid
graph TD
    subgraph Host["主機／開發者電腦"]
        TOOLS["建置與開發工具\ntools/ · build_scripts/\nui_studio · fw_simulator · comm 用戶端"]
    end

    subgraph ESP32["ESP32 / ESP32-S3 目標板"]
        subgraph BSP["開發板支援套件\nboards/*/components/bsp/"]
            BOARD["board_init.c\n顯示 · 觸控 · LVGL tick\n按鈕 · 編碼器 · 電位器"]
        end

        subgraph HAL["硬體週邊驅動程式\nhardware/"]
            DISP["顯示驅動程式\nSPI · I80 · RGB"]
            TOUCH["觸控驅動程式\nFT5x06 · FT6336U · GT911 · XPT2046"]
            INPUT["實體輸入\n按鈕 · 編碼器 · 開關 · 電位器"]
            BUZZ["蜂鳴器\nLEDC PWM"]
        end

        subgraph CORE["核心平台與基礎設施\nmain/core/ · components/esp3d_log/"]
            ENTRY["app_main → ESP3DX::begin()"]
            SETTINGS["ESP3DSettings (NVS)"]
            VALUES["ESP3DValues\n可觀察的發布／訂閱匯流排"]
            CMD["ESP3DCommands\n[ESPxxx] 處理常式"]
            LOG["esp3d_log\n巨集 · 後端 · 鉤子"]
            TRANS["ESP3DTranslationService\nLNG1 二進位區塊"]
        end

        subgraph UI["UI 框架與畫面\nmain/display/"]
            UICORE["UIManager · ESP3DXUi\ntft_ui_task (Core 1)"]
            THEME["主題系統\n26 個語意權杖 · 4 種主題"]
            RES["esp3d_resources\nFlash 分割區 XIP"]
            COMP["可重複使用元件\nCircularMenu · ListMenu\nPanel · VirtualButtons · Keyboard"]
            SCREENS["畫面\nSplash · Main · Jog · Status\nFiles · Probe · Settings · …"]
            CNC_UI["CNC 專屬 UI\ncnc/fluidnc · cnc/grbl · cnc/grblhal"]
        end

        subgraph CNC["CNC 韌體整合\nmain/modules/gcode_host/ · main/target/"]
            GHOST["ESP3DGCodeHostService\n雙佇列 · 狀態機\n流量控制閘門"]
            HANDLER["ESP3DGCodeHandlerService\nFluidNC / grbl / grblHAL\n通訊協定解析器"]
            FLOW["gcodeHostFlow*\nOk 額度 · 規劃器 · RX 視窗"]
        end

        subgraph TRANSPORT["通訊傳輸層\nmain/modules/"]
            SER["序列埠 UART"]
            BTS["藍牙 SPP"]
            BLE["藍牙 BLE GATT"]
            USB["USB 序列 OTG"]
            SOCK["Socket TCP"]
            WSC["WebSocket 用戶端"]
        end

        subgraph NETWORK["網路與 Web 服務\nmain/modules/network/"]
            WIFI["ESP3DWifiClient\nSTA · AP"]
            HTTP["HTTP 伺服器\nWebUI · 檔案 · WebDAV"]
            WSRV["WebSocket 伺服器\nWebUI · 資料串流"]
            MDNS["mDNS"]
            SSDP["SSDP / UPnP"]
        end

        subgraph STORAGE["儲存與設定\nmain/modules/filesystem/"]
            FLASH["Flash FS\n/fs（FAT 或 LittleFS）"]
            SD["SD 卡\n/sd（SPI 或 SDIO）"]
            UPD["更新服務\n開機時 SD 更新"]
            CFG["設定檔\nINI 解析器"]
        end
    end

    TOOLS -->|idf.py build / flash| ESP32
    BOARD --> HAL
    ENTRY --> CORE
    CORE --> VALUES
    VALUES --> UI
    VALUES --> CNC
    UICORE --> COMP
    COMP --> SCREENS
    SCREENS --> CNC_UI
    CNC_UI --> GHOST
    GHOST <--> HANDLER
    HANDLER --> VALUES
    GHOST --> TRANSPORT
    TRANSPORT <-->|UART 位元組| CNC_HW["CNC 控制器\nFluidNC · grbl · grblHAL"]
    WIFI --> NETWORK
    NETWORK --> VALUES
    CORE --> STORAGE
    UPD --> VALUES
    LOG --> LOGBE["記錄後端\nSD · UART2 · Telnet · WebSocket"]
```

---

### 啟動與初始化順序

```mermaid
sequenceDiagram
    participant IDF as ESP-IDF 執行階段
    participant Main as app_main（核心 0）
    participant X as ESP3DX::begin()
    participant BSP as board_init()
    participant UI as tft_ui_task（核心 1）
    participant NET as networkTask（核心 0）
    participant STR as streamTask（核心 0）

    IDF->>Main: app_main()
    Main->>X: ESP3DX::begin()
    X->>X: esp3d_log_init()
    X->>X: nvs_flash_init()
    X->>BSP: board_init() - 顯示 · 觸控 · LVGL tick
    X->>X: ESP3DSettings::validate / 重設 NVS
    X->>X: ESP3DValues::initialize()
    X->>X: ESP3DTranslationService::begin()
    X->>UI: 建立 tft_ui_task 並綁定至核心 1
    UI->>UI: UIManager::initialize() - 載入資源／主題
    UI->>UI: splash_screen::create()
    X->>X: ESP3DUpdateService::begin() - SD 更新檢查
    X->>STR: ESP3DXStream::begin() - GCode 處理管線
    X->>NET: ESP3DXNetwork::begin() - WiFi 或 BT
    loop 每次 LVGL tick（核心 1）
        UI->>UI: ESP3DValues::handle() - 清空更新佇列
        UI->>UI: lv_timer_handler()
    end
```

---

### 核心資料流

```mermaid
flowchart LR
    subgraph Inputs["使用者輸入（核心 1）"]
        TOUCH2["觸控／按鈕\n編碼器／開關"]
    end

    subgraph UILayer["UI 層（核心 1）"]
        SCR["使用中畫面\n（點動／狀態／檔案／……）"]
    end

    subgraph Bus["ESP3DValues\n（可觀察匯流排）"]
        PUB(("publish\nset_value()"))
        SUB(("subscribe\ncallback"))
    end

    subgraph CNCLayer["CNC 整合（核心 0）"]
        GH["GCodeHostService\n排程器＋流量控制"]
        PARSE["GCodeHandlerService\n通訊協定解析器"]
    end

    subgraph Wire["傳輸層"]
        UART["UART／BT／USB\n／TCP／WS"]
    end

    subgraph HW["CNC 控制器"]
        FW["FluidNC / grbl / grblHAL"]
    end

    TOUCH2 --> SCR
    SCR -->|"send_gcode(jog cmd)"| GH
    GH -->|流量閘控的 TX| UART
    UART <-->|位元組| FW
    FW -->|狀態回報 / ok| UART
    UART -->|RX 線| PARSE
    PARSE -->|"set_value(positions / status / …)"| PUB
    PUB --> Bus
    Bus --> SUB
    SUB -->|Core 1 上的回呼函式| SCR
    SCR -->|"lv_obj_set_text(…)"| SCR
```

---

### FreeRTOS 任務佈局

```mermaid
graph LR
    subgraph Core0["核心 0"]
        NET2["networkTask\nWiFi 生命週期 + 服務啟動"]
        STREAM["streamTask\nGCode 主機 + 傳輸層派遣"]
        RXSER["esp3d_serial_rx_task\n或 BT / USB / Socket 接收（RX）任務"]
    end

    subgraph Core1["核心 1"]
        LVGL2["tft_ui_task\nLVGL 處理常式 · 畫面更新"]
    end

    subgraph Shared["共用（互斥鎖保護）"]
        VAL2["ESP3DValues"]
        SET2["ESP3DSettings（NVS）"]
        GFS2["GlobalFileSystem"]
        LOG2["esp3d_log"]
    end

    NET2 <--> VAL2
    STREAM <--> VAL2
    LVGL2 <--> VAL2
    NET2 <--> SET2
    STREAM <--> GFS2
    LVGL2 <--> SET2
```

---

### CNC GCode 流量控制狀態機

```mermaid
stateDiagram-v2
    direction LR
    [*] --> start
    start --> ready_to_read_cursor
    ready_to_read_cursor --> read_cursor : 沒有待處理的請求
    read_cursor --> send_gcode_command : 讀取一行
    read_cursor --> end : EOF
    send_gcode_command --> wait_for_ack : 已達進行中上限
    send_gcode_command --> ready_to_read_cursor : 額度正常
    wait_for_ack --> ready_to_read_cursor : 已收到 ok
    wait_for_ack --> error : 逾時 10 秒
    ready_to_read_cursor --> paused : 已要求暫停
    paused --> ready_to_read_cursor : 繼續
    error --> end
    end --> [*]
```

---

### 傳輸方式選擇（建置時）

```mermaid
graph TD
    BUILD["CMakeLists.txt\n功能標記"]

    BUILD --> SER2["Serial UART\n（預設）"]
    BUILD --> BTS2["BT SPP\nESP3D_BT_SERIAL_FEATURE"]
    BUILD --> BLE2["BT BLE GATT\nESP3D_BT_BLE_FEATURE"]
    BUILD --> USB2["USB Serial OTG\nESP3D_USB_SERIAL_FEATURE"]
    BUILD --> SOC2["Socket Client TCP\nSOCKET_CLIENT_SERVICE"]
    BUILD --> WSC2["WebSocket Client\nESP3D_WS_CLIENT_SERVICE_FEATURE"]

    BTS2 -- "無 PSRAM：互斥" --> WIFI2["WiFi 傳輸方式\n（SOC / WSC）"]
    BLE2 -- "無 PSRAM：互斥" --> WIFI2
    BTS2 -- "one radio" --- BLE2
    SOC2 -- "same CNC-over-WiFi role" --- WSC2

    SANITY["cmake/sanity_check.cmake\n強制套用所有互斥規則"]
    BUILD --> SANITY
```

---

### WiFi / CNC 產品型號

```mermaid
graph LR
    subgraph SKU_A["SKU A - 序列 CNC + WiFi 遙控"]
        SA_CNC["序列 / USB UART → CNC 控制器"]
        SA_WIFI["WiFi → HTTP WebUI · WS Data · mDNS · SSDP"]
    end

    subgraph SKU_B["SKU B - 僅 WiFi CNC"]
        SB_CNC["Socket Client TCP → CNC 控制器"]
        note["WebUI · SSDP · WS Server 已停用\n(cmake/sanity_check.cmake)"]
    end

    subgraph SKU_C["SKU C - 藍牙 CNC"]
        SC_CNC["BT SPP 或 BLE → CNC 控制器"]
        SC_note["WiFi 已停用（無 PSRAM）\n僅有約 10 KB 堆積記憶體可用"]
    end
```

---

## 核心模組參考

| 模組 | 路徑 | 主要文件 |
|---|---|---|
| **開發板支援套件** | `boards/*/components/bsp/` | `docs/guides/board_build_guidelines.md` |
| **硬體週邊驅動程式** | `hardware/` | `docs/architecture/display_drivers.md`、`docs/architecture/Input_system.md` |
| **核心平台與基礎設施** | `main/core/`、`components/esp3d_log/` | `docs/guides/esp32_memory_constraints.md`、`docs/guides/esp3d_log_guide.md` |
| **UI 框架與畫面** | `main/display/` | `docs/architecture/screens_architecture.md`、`docs/architecture/screen_transitions_flow.md`、`docs/ui_resources/theme_palette.md`、`docs/ui_resources/ui_style_guide.md` |
| **CNC 韌體整合** | `main/modules/gcode_host/`、`main/target/` | `docs/architecture/gcode_host_architecture.md`、`docs/architecture/gcode_host_streaming_flow.md` |
| **通訊傳輸層** | `main/modules/serial/`、`bt_serial/`、`bt_ble/`、`usb_serial/`、`usb_cdc_device/`、`socket_client/`、`websocket_client/` | `docs/architecture/connection_management.md`、`esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` |
| **網路與 Web 服務** | `main/modules/network/`、`wifi/`、`http/`、`websocket_server/`、`mdns/`、`ssdp/` | `docs/features/feature_resource_matrix.md`、`docs/features/mdns.md` |
| **儲存與設定** | `main/modules/filesystem/`、`update/`、`config_file/` | `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md`、`docs/ui_resources/development.md` |
| **建置與開發工具** | `tools/` | `docs/guides/tools.md`、`docs/guides/board_build_guidelines.md` |
| **記錄後端** | `main/modules/log/` | `docs/guides/esp3d_log_guide.md` |

### 關鍵架構文件

| 文件 | 主題 |
|---|---|
| `docs/architecture/connection_management.md` | 傳輸生命週期、連線狀態（`U/T/C/?/A`） |
| `docs/architecture/gcode_host_architecture.md` | 核心 + CNC 網域切割、CMake 接線 |
| `docs/architecture/gcode_host_streaming_flow.md` | 狀態機、暫停／恢復／中止、流量閘門 |
| `docs/architecture/esp3d_message_priority_system.md` | 一般訊息與高優先權訊息的路由 |
| `docs/architecture/screens_architecture.md` | 畫面註冊、`GenericScreen` 基底類別 |
| `docs/architecture/screen_transitions_flow.md` | 安全的計時器式轉場寫法 |
| `docs/architecture/Input_system.md` | 編碼器、按鈕、開關、電位器管線 |
| `docs/architecture/display_drivers.md` | SPI/I80/RGB 驅動堆疊、方向換算 |
| `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md` | ESP32 與 MCU 之間的 SD 匯流排仲裁 |
| `docs/features/feature_resource_matrix.md` | 功能相容性、WiFi/CNC SKU 模型 |
| `docs/guides/esp32_memory_constraints.md` | 堆積區碎片化、最壞情況的 RAM 預算 |
| `docs/guides/esp3d_log_guide.md` | 記錄巨集、後端、執行期掛鉤 |
| `docs/ui_resources/development.md` | `ui_resources` 分割區二進位格式、SD 更新管線 |
| `docs/ui_resources/theme_palette.md` | 26 個語意色彩權杖、各主題的 RGBA 值 |
| `docs/ui_resources/ui_style_guide.md` | `ThemeStyles` 架構、`apply*` 函式目錄 |
| `docs/guides/ui_resources_guide.md` | 新增圖示與字型、SD 卡更新工作流程 |
| `docs/hardware/pibot-cnc-pendant-hardware-documentation.md` | 實體手持盒硬體參考 |

### 建置命令

```bash
# Build for a specific board/variant
idf.py build

# Flash and monitor
idf.py flash monitor

# Multi-board build (via build manager)
python tools/build_scripts/build_mgr.py

# Generate UI resources partition
python tools/build_scripts/generate_resources.py

# Launch UI Studio (theme/image/font editor)
cd tools/ui_studio && python app.py
```

---

## 模組文件

| 模組 | 內容 |
|---|---|
| [Board_Support_Packages](Board_Support_Packages.md) | 支援的 18 種開發板：BSP、出廠應用程式、開機載入程式、建置指令碼 |
| [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) | 顯示器驅動程式（SPI/I80/RGB）、觸控、實體輸入、匯流排、蜂鳴器 |
| [Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md) | 進入點、esp3d_core、[ESPxxx] 指令、可觀察值、記錄、翻譯 |
| [UI_Framework_&_Screens](UI_Framework_and_Screens.md) | LVGL 框架、可重複使用的元件、通用與 CNC 畫面（FluidNC/grbl/grblHAL） |
| [CNC_Firmware_Integration](CNC_Firmware_Integration.md) | G-code 主機、串流傳輸、FluidNC / grbl / grblHAL 通訊協定解析器 |
| [Communication_Transports](Communication_Transports.md) | UART、Bluetooth SPP/BLE、USB OTG、TCP 通訊端、WebSocket 用戶端 |
| [Network_&_Web_Services](Network_and_Web_Services.md) | WiFi、HTTP/WebUI 伺服器、WebSocket 伺服器、mDNS、SSDP、驗證 |
| [Storage_&_Configuration](Storage_and_Configuration.md) | 檔案系統（flash/SD）、更新服務、INI 設定檔 |
| [Build_&_Development_Tools](Build_and_Development_Tools.md) | 建置指令碼、韌體模擬器、UI Studio、通訊用戶端 |
| [embedded_webui](embedded_webui.md) | 由 flash 提供的精簡嵌入式網頁（終端機、檔案、更新） |
| [logging_backends](logging_backends.md) | 日誌後端（序列監控器、SD、網路） |

---

## 相關模組

- [logging_backends](logging_backends.md)


## 開發者指南（教學）

**擴充**韌體的實務指南（取自 DeepWiki 分析）：

- [guide_development](guide_development.md) — 指南總覽
- [guide_build_system](guide_build_system.md) — 建置系統與功能旗標
- [guide_adding_screens](guide_adding_screens.md) — 新增畫面
- [guide_adding_settings](guide_adding_settings.md) — 新增永久設定
- [guide_adding_realtime_values](guide_adding_realtime_values.md) — 新增即時值
- [guide_extending_gcode](guide_extending_gcode.md) — 擴充 G-code 支援
- [guide_translations](guide_translations.md) — 處理翻譯
- [guide_custom_ui_components](guide_custom_ui_components.md) — 建立 UI 元件
- [guide_debugging](guide_debugging.md) — 除錯與測試

其他參考資料：

- [settings_reference](settings_reference.md) — 完整設定目錄（NVS 金鑰、類型、預設值）
- [glossary](glossary.md) — 專案詞彙表


## 設計文件（儲存庫）

- [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md)
- [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
- [user_documentation](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/user_doc/user_documentation.md)
