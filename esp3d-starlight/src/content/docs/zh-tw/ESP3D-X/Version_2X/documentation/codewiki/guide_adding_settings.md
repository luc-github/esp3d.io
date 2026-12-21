---
title: "新增設定"
---

# 新增設定
相關原始程式檔

- [main/core/commands/esp0.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp0.cpp)
- [main/core/commands/esp100.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp100.cpp)
- [main/core/commands/esp132.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp)
- [main/core/commands/esp133.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp133.cpp)
- [main/core/commands/esp281.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp281.cpp)
- [main/core/commands/esp400.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp)
- [main/core/commands/esp950.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp950.cpp)
- [main/core/esp3d_commands.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_commands.cpp)
- [main/core/esp3d_settings.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp)
- [main/core/includes/esp3d_commands.h](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_commands.h)
- [main/core/includes/esp3d_settings.h](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h)
- [main/core/includes/esp3d_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc)
- [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc)

本指南說明如何透過以 X-macro 為基礎的設定系統，將新的保存式設定新增至 Pibot CNC Pendant 韌體。設定會儲存於 NVS（Non-Volatile Storage，非揮發性儲存區），並可選擇在韌體更新期間透過 INI 檔案進行設定。

---

## 設定系統總覽

設定系統使用 X-macro 進行編譯期的程式碼產生，可從單一定義產生型別安全的列舉（enum）、中介資料表格與驗證檢查。設定分為以下幾類：

- 核心設定（[main/core/includes/esp3d_settings_defs.inc#43-250](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L43-L250)）— 系統、網路、服務、UI 與驗證。
- 目標平台設定（[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#21-240](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L21-L240)）— 與 CNC／韌體相關的設定，例如 jog 步進、探測頭設定或換刀行為。

所有設定都由 `ESP3DSettings` 類別管理（[main/core/esp3d_settings.cpp#180-181](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L180-L181)），並具備自動的 NVS 保存機制與結構描述（schema）版本控管。全域實體名稱為 `esp3dXsettings`（[main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)）。

來源：[main/core/includes/esp3d_settings.h#107-113](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L107-L113)[main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)[main/core/esp3d_settings.cpp#127-130](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L127-L130)

---

## X-Macro 模式架構

X-macro 模式可讓每個設定只定義一次，使用 `ESP3D_SET_DEF` 巨集，並在編譯期間展開多次，以產生不同的程式碼產物。

### 自然語言與程式碼實體的對應（架構）

標題：設定系統實體對應

```mermaid
flowchart LR
    subgraph subGraph1 ["程式實體空間（實作）"]
        ENUM["ESP3DSettingIndex（型別安全的識別碼）"]
        DESC["ESP3DSettingDescription（後設資料結構）"]
        TABLE["ESP3DSettingsData#91;#93;（查詢表）"]
        NVS["nvs_handle（儲存引擎）"]
    end
    subgraph subGraph0 ["定義層（自然語言空間）"]
        DEF["ESP3D_SET_DEF 巨集（「唯一真實來源」）"]
    end
    DEF --> ENUM
    DEF --> DESC
    DEF --> TABLE
    TABLE --> NVS
```

Sources:[main/core/includes/esp3d_settings.h#102-113](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L102-L113)[main/core/esp3d_settings.cpp#115-125](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L115-L125)[main/core/esp3d_settings.cpp#156-160](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L156-L160)

---

## 步驟 1：定義你的設定

### 設定定義語法

```
ESP3D_SET_DEF(enum_name,        // Identifier used in code (e.g., esp3d_baud_rate)
              "nvs_key",         // NVS storage key (max 15 chars, e.g., "sys_baud")
              type,              // byte_t, integer_t, string_t, ip_t, float_t
              size,              // Max size (bytes for byte/int, string length)
              "default_value",   // Default as string
              ini_info)          // INI_ENTRY("section", "key") or NO_INI
```

### 範例：加入目標功能標記（Target Feature Flag）

加入至 [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc)：

```
ESP3D_SET_DEF(esp3d_new_feature_enabled,
              "tgt_new_feat",
              byte_t,
              1,
              "1",
              INI_ENTRY("pendant", "New_feature_enabled"))
```

Sources:[main/core/includes/esp3d_settings_defs.inc#34-40](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L34-L40)[main/core/includes/esp3d_settings.h#168-178](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L168-L178)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#39-44](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L39-L44)

---

## 步驟 2：NVS 鍵規則與驗證

### NVS 鍵的限制

| 規則 | 需求 | 理由 |
| --- | --- | --- |
| 最大長度 | 15 個字元 | ESP-IDF NVS API 的限制（[main/core/esp3d_settings.cpp#158-159](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L158-L159)） |
| 唯一性 | 必須全域唯一 | 避免儲存位置互相衝突 |
| 命名慣例 | 使用前置詞 | `sys_`、`net_`、`tgt_`、`jog_`（[main/core/includes/esp3d_settings_defs.inc#15](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L15-L15)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#15](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L15-L15)） |

### 編譯時期驗證

系統會在編譯時期，於實作檔案中的匿名命名空間內，使用 `static_assert` 自動驗證 NVS 鍵（[main/core/esp3d_settings.cpp#157-159](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L157-L159)）：

```
#define ESP3D_SET_DEF_VALIDATE(enum_name, nvs_key, type, size, default_val, ini_section, ini_key) \
    static_assert(const_strlen(nvs_key) <= NVS_KEY_MAX_LEN, \
                  "NVS key '" nvs_key "' exceeds 15 character limit");
```

資料來源：[main/core/esp3d_settings.cpp#145-174](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L145-L174)[main/core/includes/esp3d_settings_defs.inc#12-16](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L12-L16)

---

## 步驟 3：設定類型與大小

### 類型參考（[main/core/includes/esp3d_settings.h#151-162](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L151-L162)）

| 類型 | C 型別 | 大小欄位 | 使用情境 |
| --- | --- | --- | --- |
| `byte_t` | `uint8_t` | 1 | 布林旗標、小型列舉 |
| `integer_t` | `uint32_t` | 4 | 鮑率、連接埠、間隔時間 |
| `string_t` | `char[]` | 最大長度 | SSID、密碼、主機名稱 |
| `ip_t` | `uint32_t` | 4 | IPv4 位址（[main/core/includes/esp3d_settings.h#156](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L156-L156)） |
| `float_t` | `char[]` | 15 | 浮點數值（以字串儲存） |

資料來源：[main/core/includes/esp3d_settings.h#151-162](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L151-L162)[main/core/includes/esp3d_settings.h#171-173](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L171-L173)

---

## 步驟 4：讀取與寫入設定

設定是透過全域的 `esp3dXsettings` 實體來存取（[main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)）。

### 資料流程圖

Title: 設定存取流程

```mermaid
flowchart LR
    subgraph subGraph2 ["儲存空間 (NVS)"]
        FLASH["NVS 快閃分割區 (ESP3D_X)"]
    end
    subgraph subGraph1 ["設定服務 (ESP3DSettings)"]
        READ["readByte / readUint32 / readString"]
        WRITE["writeByte / writeUint32 / writeString"]
    end
    subgraph subGraph0 ["應用程式邏輯"]
        APP["螢幕／服務"]
    end
    APP --> READ
    READ --> FLASH
    APP --> WRITE
    WRITE --> FLASH
```

### 實作範例

```
#include "esp3d_settings.h"
 
// Reading an integer setting
uint32_t baud = esp3dXsettings.readUint32(ESP3DSettingIndex::esp3d_baud_rate);
 
// Writing a string setting
esp3dXsettings.writeString(ESP3DSettingIndex::esp3d_sta_ssid, "MyNetwork");
```

Sources:[main/core/esp3d_settings.cpp#57](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L57-L57)[main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)[main/core/esp100.cpp#80-82](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp100.cpp#L80-L82)[main/core/esp100.cpp#208-209](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp100.cpp#L208-L209)

---

## 步驟 5：在 ESP400 指令中公開

`[ESP400]` 指令會以 JSON 或文字格式將設定匯出給外部客戶端（WebUI、Serial）（[main/core/commands/esp400.cpp#98-100](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L98-L100)）。若要將你的設定納入其中：

1. 定義標籤／數值：若屬於清單型設定，請為 UI 標籤新增字串陣列（[main/core/commands/esp400.cpp#32-36](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L32-L36)）。
2. 分派：在 `ESP400` 函式中呼叫 `dispatchSetting()`（[main/core/commands/esp400.cpp#128-134](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L128-L134)）。

```
// Example in esp400.cpp for a list setting
if (!dispatchSetting(json, "system/system",
                     ESP3DSettingIndex::esp3d_baud_rate, "baud", BaudRateList,
                     BaudRateList, sizeof(BaudRateList) / sizeof(char*), -1,
                     -1, -1, nullptr, true, target, requestId)) {
    esp3d_log_e("Error sending response to clients");
}
```

Sources:[main/core/commands/esp400.cpp#32-36](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L32-L36)[main/core/commands/esp400.cpp#128-134](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L128-L134)[main/core/commands/esp400.cpp#160-166](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L160-L166)

---

## 步驟 6：實作手動指令處理程式

對於需要立即動作的設定（例如變更鮑率或主題），必須在 `ESP3DCommands` 類別中實作特定的 `ESP` 指令（[main/core/includes/esp3d_commands.h#34](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_commands.h#L34-L34)）。

### 指令處理流程

Title: ESP 指令到設定更新流程

```mermaid
flowchart TD
    MSG["ESP3DMessage（例如 #91;ESP281#93;2）"]
    PROC["ESP3DCommands::process()"]
    EXEC["ESP3DCommands::execute_internal_command()"]
    CMD["ESP3DCommands::ESP281()"]
    VAL["esp3dXsettings.isValid*()"]
    SAVE["esp3dXsettings.write*()"]
    ACT["ui_manager.setTheme()（立即執行）"]
    RESP["ESP3DCommands::dispatchAnswer()"]
    MSG --> PROC
    PROC --> EXEC
    EXEC --> CMD
    CMD --> VAL
    VAL --> SAVE
    SAVE --> ACT
    ACT --> RESP
```

來源：[main/core/esp3d_commands.cpp#135-142](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_commands.cpp#L135-L142)[main/core/commands/esp281.cpp#31-108](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp281.cpp#L31-L108)[main/core/commands/esp132.cpp#29-86](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp#L29-L86)

---

## 步驟 7：結構描述版本控管

在新增或修改設定時，您必須更新版本控管系統，以確保 NVS 能正確初始化。

- 主要版本（Major Version）：若您變更了既有設定的大小或型別，請累加 `ESP3D_SETTINGS_VERSION_MAJOR`。這會在 `checkSchemaVersion()` 期間觸發所有設定重置為預設值（[main/core/esp3d_settings.cpp#240-244](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L240-L244)）。
- 次要版本（Minor Version）：若您新增了設定，請累加 `ESP3D_SETTINGS_VERSION_MINOR`。這會保留既有設定，同時初始化新的設定（[main/core/esp3d_settings.cpp#248-251](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L248-L251)）。

來源：[main/core/esp3d_settings.cpp#233-257](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L233-L257)[main/core/includes/esp3d_settings_version.h#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_version.h#L1-L10)
