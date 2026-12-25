---
title: "設定參考"
---

# 設定參考
相關原始檔

- [main/core/commands/esp132.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp)
- [main/core/commands/esp133.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp133.cpp)
- [main/core/includes/esp3d_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc)
- [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc)
- [main/target/cnc/grblhal/esp3d_data_type.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_data_type.h)
- [main/target/cnc/grblhal/esp3d_target.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target.h)
- [main/target/cnc/grblhal/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc)

本頁提供 PiBot CNC Pendant 韌體中所有可設定項目的完整參考。每個設定項目都由一個 `ESP3DSettingIndex` 列舉值識別，以唯一金鑰（最多 15 個字元）儲存於 NVS 快閃記憶體中，並具有相關的中繼資料，包括類型、大小、預設值，以及選擇性的 INI 檔案對應。

如需用於產生這些資料的設定架構與 X-macro 模式相關資訊，請參閱 **4.1 設定架構** 如需驗證方法與預設值處理方式，請參閱 **4.2 驗證系統** 如需透過 ESP400 指令匯出設定，請參閱 **4.4 ESP400 指令**

---

## 設定定義結構

所有設定項目均使用 X-macro 模式在下列檔案中定義：

- [main/core/includes/esp3d_settings_defs.inc#47-240](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L47-L240) - 核心系統、網路與 UI 設定。
- [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#25-275](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L25-L275) - FluidNC 目標專屬設定。
- [main/target/cnc/grblhal/esp3d_target_settings_defs.inc#25-250](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L25-L250) - grblHAL 目標專屬設定。

每個設定定義會展開為多個程式碼構件：

### 定義與程式碼的對應

下圖將自然語言的設定定義連接至其各自的程式碼實體。

```mermaid
flowchart TD
    subgraph subGraph3 ["執行期物件"]
        DESC["ESP3DSettingDescription 結構 {index, nvs_key, type, size}"]
        CLASS["ESP3DSettings 類別 esp3dXsettings 實體"]
    end
    subgraph subGraph2 ["產生的構件"]
        ENUM["ESP3DSettingIndex 列舉 esp3d_baud_rate esp3d_x_jog_steps"]
        DATA["ESP3DSettingsData#91;#93; ESP3DSettingDescription 陣列"]
    end
    subgraph subGraph1 ["X-Macro 展開（程式碼實體空間）"]
        XMACRO["ESP3D_SET_DEF 巨集 (enum_name, nvs_key, type, size, default, ini_info)"]
    end
    subgraph subGraph0 ["定義檔案（自然語言空間）"]
        CORE_DEF["esp3d_settings_defs.inc '序列鮑率'"]
        TARGET_DEF["esp3d_target_settings_defs.inc 'X 軸點動步數'"]
    end
    CORE_DEF --> XMACRO
    TARGET_DEF --> XMACRO
    XMACRO --> ENUM
    XMACRO --> DATA
    DATA --> DESC
    DESC --> CLASS
```

來源：[main/core/includes/esp3d_settings_defs.inc#1-26](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L1-L26)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#1-18](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L1-L18)[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#1-18](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L1-L18)

---

## 設定類型

設定使用 `ESP3DSettingType` 列舉進行強型別定義：

| 類型 | C 類型 | 儲存空間 | 說明 |
| --- | --- | --- | --- |
| `byte_t` | `uint8_t` | 1 位元組 | 布林旗標、列舉值 0-255 |
| `integer_t` | `uint32_t` | 4 位元組 | 連接埠編號、逾時時間、鮑率 |
| `string_t` | `const char*` | 變數 | 主機名稱、SSID、密碼、指令碼 |
| `ip_t` | `uint32_t` | 4 位元組 | IPv4 位址（以緊密整數儲存） |
| `float_t` | `const char*` | 最多 15 個字元 | 以字串儲存的浮點數值 |

Sources:[main/core/includes/esp3d_settings_defs.inc#49-149](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L49-L149)

---

## NVS 儲存詳細資訊

設定會以特定的前綴規則儲存在 NVS 燒錄記憶體中，以確保在 15 字元的鍵值限制內維持唯一性。

| 前綴 | 類別 | 鍵值範例 |
| --- | --- | --- |
| `sys_` | 系統／版本 | `sys_baud` |
| `net_` | 網路／主機名稱 | `net_hostname` |
| `sta_` | WiFi Station | `sta_ssid` |
| `ap_` | WiFi 存取點 | `ap_ssid` |
| `ui_` | 使用者介面 | `ui_lang` |
| `scr_` | 螢幕／顯示 | `scr_bright` |
| `tgt_` | 目標特定 | `tgt_mpg` |
| `jog_` | 點動設定 | `jog_x_steps` |

來源：[main/core/includes/esp3d_settings_defs.inc#12-15](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L12-L15)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#12-15](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L12-L15)

---

## 核心設定參考

### 系統設定

控制核心系統行為與序列通訊的設定。

| 設定 | NVS 鍵 | 類型 | 大小 | 預設值 | INI 區段／鍵 | 說明 |
| --- | --- | --- | --- | --- | --- | --- |
| `esp3d_version` | `sys_version` | string_t | 25 | `"Invalid data"` | NO_INI | 內部版本追蹤 |
| `esp3d_baud_rate` | `sys_baud` | integer_t | 4 | `UART_BAUD_RATE_STR` | system/Baud_rate | UART 序列鮑率 |
| `esp3d_spi_divider` | `sys_spi_div` | byte_t | 1 | `1` | NO_INI | SD 卡的 SPI 分頻器 |
| `esp3d_radio_boot_mode` | `net_radio_boot` | byte_t | 1 | `1` | services/Radio_enabled | 開機時啟用無線模組（0＝關閉，1＝開啟） |

Sources:[main/core/includes/esp3d_settings_defs.inc#47-76](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L47-L76)

---

### 網路與 WiFi 設定

連線與無線服務的設定。

| 設定 | NVS 鍵 | 類型 | 大小 | 預設值 | 說明 |
| --- | --- | --- | --- | --- | --- |
| `esp3d_radio_mode` | `net_radio_mode` | byte_t | 1 | `3` (WiFi) / `4` (BT) | 0=OFF, 1=STA, 2=AP, 3=Setup, 4=BT, 5=BLE |
| `esp3d_fallback_mode` | `sta_fallback` | byte_t | 1 | `3` | STA 連線失敗時的備援模式 |
| `esp3d_hostname` | `net_hostname` | string_t | 32 | `ESP3D_HOSTNAME` | 裝置網路名稱 |
| `esp3d_sta_ssid` | `sta_ssid` | string_t | 32 | `""` | WiFi Station SSID |
| `esp3d_sta_ip_mode` | `sta_ip_mode` | byte_t | 1 | `0` | 0=DHCP, 1=Static |
| `esp3d_ap_ssid` | `ap_ssid` | string_t | 32 | `"esp3dx"` | WiFi 存取點 SSID |
| `esp3d_http_port` | `http_port` | integer_t | 4 | `80` | Web Server 連接埠 |

Sources:[main/core/includes/esp3d_settings_defs.inc#79-240](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L79-L240)

---

### UI 與顯示設定

以 LVGL 為基礎的觸控螢幕介面與電源管理設定。

| 設定 | NVS 金鑰 | 類型 | 大小 | 預設值 | 說明 |
| --- | --- | --- | --- | --- | --- |
| `esp3d_ui_language` | `ui_lang` | string_t | 16 | `"en"` | UI 語言代碼 |
| `esp3d_ui_theme` | `ui_theme` | byte_t | 1 | `0` | UI Theme (0=Light, 1=Dark) |
| `esp3d_screen_brightness` | `scr_bright` | byte_t | 1 | `255` | 使用中背光亮度（0-255） |
| `esp3d_screen_dim_brightness` | `scr_dim_bright` | byte_t | 1 | `50` | 調暗後的背光亮度 |
| `esp3d_screen_timeout` | `scr_timeout` | integer_t | 4 | `60` | 調暗前的秒數 |
| `esp3d_screen_off_timeout` | `scr_off_timeout` | integer_t | 4 | `300` | 進入休眠前的秒數 |

Sources:[main/core/includes/esp3d_settings_defs.inc#630-675](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L630-L675)

---

## 目標專屬設定（FluidNC / grblHAL）

這些設定定義於目標專屬的 `.inc` 檔案中，用於管理 CNC 手持控制器的行為。

### Jog 設定（步進與進給速率）

Jogging（點動）數值以分號分隔的字串儲存，以便動態填入 UI 選擇選單的內容。

| 設定 | NVS 金鑰 | 類型 | 大小 | 預設值 | 軸 |
| --- | --- | --- | --- | --- | --- |
| `esp3d_x_jog_steps` | `jog_x_steps` | string_t | 128 | `"0.01;0.1;1;10;50;100"` | X |
| `esp3d_z_jog_steps` | `jog_z_steps` | string_t | 128 | `"0.01;0.1;1;10;50"` | Z |
| `esp3d_x_jog_feedrates` | `jog_x_feed` | string_t | 128 | `"100;500;1000;2000;5000"` | X |
| `esp3d_a_jog_feedrates` | `jog_a_feed` | string_t | 128 | `"60;180;360;720;1440"` | A |

來源：[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#75-172](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L75-L172)[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#90-187](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L90-L187)

### UI 功能旗標與硬體調整

| 設定 | NVS 鍵 | 類型 | 大小 | 預設 | 說明 |
| --- | --- | --- | --- | --- | --- |
| `esp3d_probe_enabled` | `tgt_probe` | byte_t | 1 | `1` | 在網頁介面中顯示探測畫面 |
| `esp3d_macros_enabled` | `tgt_macros` | byte_t | 1 | `1` | 在網頁介面中顯示巨集畫面 |
| `esp3d_change_tool_enabled` | `tgt_tool_chg` | byte_t | 1 | `1` | 在網頁介面中顯示換刀畫面 |
| `esp3d_mpg_enabled` | `tgt_mpg` | byte_t | 1 | `0` | grblHAL MPG 權杖模式（僅限 grblHAL） |
| `esp3d_swap_rx_tx` | `tgt_swap_rxtx` | byte_t | 1 | `0` | 交換 UART RX/TX 引腳 |
| `esp3d_bypass_safety_focus` | `tgt_byp_safe` | byte_t | 1 | `0` | 略過安全焦點檢查 |
| `esp3d_jog_show_all_axes` | `tgt_all_axes` | byte_t | 1 | `0` | 設定清單：點動設定顯示 6 軸（1）或僅顯示偵測到的軸（0） |
| `esp3d_jog_position_unit` | `tgt_jog_pos_u` | byte_t | 1 | `0` | 以回報單位進行點動與探測，且每一行 `$J`／探測指令都附上單位字（1），或使用模態 G20/G21（0）。標籤為 *以位置單位下指令*（Commands in position unit）。INI `[pendant] Jog_in_position_unit` |

來源：[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#25-83](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L25-L83)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#25-68](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L25-L68)

---

## 設定資料流程與存取

下圖說明資料從 NVS 儲存體，經過 `ESP3DSettings` 類別，流向特定指令處理器的流程，例如 `ESP132`（Socket Address）與 `ESP133`（Socket Port）。

### 指令存取流程

```mermaid
flowchart LR
    subgraph subGraph2 ["指令（程式碼實體）"]
        ESP132["ESP3DCommands::ESP132（Socket 客戶端位址）"]
        ESP133["ESP3DCommands::ESP133（Socket 客戶端連接埠）"]
    end
    subgraph Management
        CLASS["ESP3DSettings esp3dXsettings"]
        READ_INT["readUint32()"]
        READ_STR["readString()"]
    end
    subgraph Storage
        NVS["NVS Flash 'ESP3D_X'"]
    end
    NVS --> READ_INT
    NVS --> READ_STR
    READ_INT --> CLASS
    READ_STR --> CLASS
    CLASS --> ESP132
    CLASS --> ESP133
```

來源：[main/core/commands/esp132.cpp#29-86](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp#L29-L86)[main/core/commands/esp133.cpp#29-83](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp133.cpp#L29-L83)

---

## 執行期狀態保存

某些設定並非用於 INI 設定，而是會保存到 NVS，以便在重新開機後維持 UI 狀態。這些設定會使用 `NO_INI` 巨集。

- 點動索引（Jog Indices）：`esp3d_x_jog_step_idx`、`esp3d_x_jog_feedrate_idx` 等。[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#179-275](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L179-L275)
- 目標平台專屬設定（Target Specifics）：`esp3d_swap_rx_tx` 用於硬體 UART 設定。[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#25-30](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L25-L30)

來源：[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#179-275](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L179-L275)[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#194-250](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L194-L250)
