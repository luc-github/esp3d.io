---
title: "esp3d_core"
---

# esp3d_core

`esp3d_core` 模組是 ESP3D-X 韌體的基礎層。它負責韌體的啟動生命週期、所有永久設定、模組之間的訊息匯流排、`[ESP...]` 命令分派器、硬體抽象層、LVGL 顯示工具（含螢幕快照）、系統層級的診斷訊息歷史記錄，以及一系列記憶體安全的字串輔助工具。其他所有模組都依賴此處定義的服務。

---

## 目錄

1. [架構總覽](#架構總覽)
2. [元件](#元件)
   - [ESP3DX — 開機啟動](#esp3dx--bootstrap)
   - [ESP3DSettings — NVS 永久設定](#esp3dsettings--nvs-永久設定)
   - [ESP3DJsonSettings — INI / JSON 設定解析器](#esp3djsonsettings--ini--json-設定解析器)
   - [ESP3DClient 與 ESP3DMessage — 訊息匯流排](#esp3dclient-與-esp3dmessage--訊息匯流排)
   - [ESP3DCommands — 命令分派器](#esp3dcommands--命令分派器)
   - [esp3d_hal / Esp3dTimout — 硬體抽象層](#esp3d_hal--esp3dtimout--硬體抽象層)
   - [LVGL 工具 — 快照與計時器控制](#lvgl-工具快照與計時器控制)
   - [系統訊息歷史](#系統訊息歷史)
   - [esp3d_string — 字串工具](#esp3d_string--字串工具)
3. [元件相依圖](#元件相依圖)
4. [初始化時序](#初始化時序)
5. [訊息匯流排資料流](#訊息匯流板資料流)
6. [設定系統流程](#設定系統流程)
7. [快照擷取流程](#快照擷取流程)
8. [記憶體與執行緒安全限制](#記憶體與執行緒安全限制)
9. [關鍵型別參考](#關鍵型別參考)
10. [相關文件](#相關文件)

---

## 架構總覽

```mermaid
graph TB
    subgraph esp3d_core["esp3d_core - 核心平台與基礎設施"]
        direction TB
        ESP3DX["ESP3DX\n啟動生命週期"]
        Settings["ESP3DSettings\n以 NVS 為後端的設定"]
        JsonSettings["ESP3DJsonSettings\nINI / JSON 設定解析器"]
        Client["ESP3DClient\n訊息佇列（RX/TX）"]
        Message["ESP3DMessage\n訊息載體結構"]
        Commands["ESP3DCommands\n[ESP...] 指令分派器"]
        HAL["esp3d_hal\nHAL · 時序 · Esp3dTimout"]
        LvglUtils["esp3d_lvgl\n快照 · 計時器暫停/恢復"]
        SysMsg["系統訊息歷史\n環形緩衝區 + 日誌掛鉤"]
        StringUtils["esp3d_string\n字串輔助函式（執行緒區域）"]
    end

    entry_point["entry_point\nmain/main.cpp"] -->|"ESP3DX::begin()"| ESP3DX
    ESP3DX --> Settings
    ESP3DX --> Client
    ESP3DX --> Commands

    Commands --> Settings
    Commands --> Client
    Client --> Message

    LvglUtils -->|"快照 → sd"| Storage["儲存與設定\n(esp3d_sd)"]
    SysMsg -->|"set_value()"| Values["values\nESP3DValues"]
    SysMsg -->|"日誌掛鉤"| Log["esp3d_log"]

    Commands -->|"ESP900/ESP901/..."| CNCModules["CNC / 傳輸模組"]
    Settings -->|"讀寫 NVS"| NVS[("NVS 快閃記憶體")]
    JsonSettings -->|"INI 檔案"| FlashFS[("燒錄 FS / SD")]
```

---

## 元件

### ESP3DX — Bootstrap

**檔案：** `main/core/includes/esp3d_x.h`

`ESP3DX` 是整個韌體唯一的頂層生命週期擁有者。它只会被實例化一次（`main/main.cpp → app_main`），並且僅對外提供兩個方法：

| 方法 | 說明 |
|--------|-------------|
| `begin()` | 依相依順序初始化所有子系統（如下所述） |
| `end()` | 過渡實作，回傳 `true`（不會關閉任何東西） |

此類別被標記為 `final` —— 它並非設計為可被繼承。它扮演組合根（composition root）的角色：內部啟動順序的任何細節都不會洩漏到其他模組。

```mermaid
sequenceDiagram
    participant main as app_main
    participant X as ESP3DX
    participant S as ESP3DSettings
    participant V as ESP3DValues
    participant UI as UI（esp3dXui / esp3dSmallUi）
    participant ST as esp3dXstream
    participant N as esp3dXnetwork

    main->>X: begin()
    X->>X: 記錄重置原因，nvs_flash_init()、board_init()
    X->>S: 驗證 NVS 結構（無效時重設為預設值）
    X->>X: 可選服務：音效、Lua、感測器、USB 序列埠、攝影機
    X->>X: 燒錄 FS + SD，偵測待處理的更新（尚未執行）
    X->>V: initialize()
    X->>UI: 翻譯 + UI 任務（或 Small UI 儀表板）
    X->>X: 以無頭模式或 UI 驅動執行更新，然後重新開機
    X->>ST: begin() - CNC 輸出客戶端與 gcode 主機
    X->>X: USB CDC 裝置客戶端（PC 指令，於啟用時）
    X->>N: begin() - WiFi / BT
    X-->>main: 成功
```

- **重啟原因**會刻意以錯誤等級記錄（在任何日誌等級都能看到）。
- 若有顯示器，**非預期的**重啟原因也會以錯誤訊息加入螢幕的系統訊息歷史，`Unexpected reboot: <reason>`（`UIManager::initialize()`），這樣在 `esp3d_log` 已被編譯移除的正式版本中也能讀取。正常啟動不會回報：開機、重置接腳、`esp_restart()`、深度睡眠喚醒、USB / JTAG 重置（燒錄或除錯工具）。典型情況：`BROWNOUT` = 供電電壓下降（USB 集線器／線材供電不足、電池電量低），而非韌體錯誤。
- 待處理的更新（韌體、設定、資源、資源修補程式）只會在 UI 啟動前被**偵測到**；若有顯示器，更新畫面會等第一幀繪製完成後才執行（`waitFirstFrameRendered()`）；若無顯示器，則只記錄日誌。Small UI 層級沒有更新畫面：它透過 `update_progress` / `update_status` 值顯示進度。
- **USB CDC 裝置**（`ESP3D_USB_CDC_DEVICE_FEATURE`）：當它不是 CNC 輸出時，CDC #0 上的 PC 命令客戶端會在串流之後啟動；啟動失敗不會導致開機失敗。`[ESP935]DISABLE` 會讓客戶端保持停止，但驅動程式仍會安裝（CDC #1 上的日誌連接埠仍可用）。當它是 CNC 輸出時（`[ESP950]USB-CDC`），串流已經啟動了它。
- `esp3d_heap_milestone()` 會在每個階段之後記錄堆積記憶體（`after_nvs_board`、`after_fs`、`after_lvgl_ui`、`after_gcode_stream`、`before_network_task`、`boot_complete`）。

> 關於 `app_main` 的上下文，請參見 [entry_point.md](entry_point.md)。

---

### ESP3DSettings — NVS 永久設定

**檔案：** `main/core/includes/esp3d_settings.h`

`ESP3DSettings` 將所有韌體設定儲存在 ESP-IDF 的非揮發性儲存區（NVS）中。它是所有永久狀態的**單一資料來源**——沒有任何其他模組會直接寫入 NVS。

#### 設計原則

- **型別安全的存取** — 每種型別（`byte`、`uint32`、`string`、`IP`）都有各自的讀寫方法。
- **執行緒安全的寫入** — 使用 `pthread_mutex_t` 將 NVS 的寫入＋提交序列與 `reset()` 序列化。讀取則不需上鎖，因為 NVS 本身內部已是執行緒安全，且只會回傳已提交的舊值或新值，不會出現撕裂讀取。
- **結構描述版本管理** — `checkSchemaVersion()` 會在韌體升級後偵測過期的 NVS 版面配置，並觸發重設為預設值。`reset()` 本身會在預設值儲存之後寫入結構描述版本：若沒有這樣做，下次開機會看到版本 0（主要版本不符）而再次重設，導致第一次重設後所變更的每個設定都遺失（例如燒錄清除後第一次開機時所選擇的輸出客戶端）。
- **驗證** — 每個公開的寫入方法在動到 NVS 之前，都會先經過驗證方法。與建置相關的規則範例：
  - `esp3d_radio_mode` 只接受此建置中已編入的無線模式（關閉、WiFi STA / AP / 設定 AP、BT 序列、BLE）；`esp3d_fallback_mode`（WiFi 建置）只接受關閉、STA、設定 AP、受限 AP 與 BT 序列；
  - 點動步進／進給速率清單（`esp3d_<axis>_jog_steps` / `_jog_feedrates`）除了數字之外，也接受 `mm` / `in` 區段標籤（不分大小寫），請參見 [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)；
  - `esp3d_jog_wheel_sensitivity`（編碼器建置、CNC 目標）接受 0–100（0 = 傳統步進點動）。
- **IP 設定** — 在 WiFi 建置中，`readUint32()` 也會讀取 `ip_t` 設定（並在失敗時傳回預設 IP）；設定 API 過去對這些設定會傳回錯誤的值。

#### 設定索引

設定在 `ESP3DSettingIndex` 中以列舉方式定義（由 `.inc` X-巨集檔案產生）。這樣能讓標頭檔保持簡短，同時允許特定開發板的目標設定擴充列舉，而無需修改共用程式碼。

```mermaid
classDiagram
    class ESP3DSettingDescription {
        +ESP3DSettingIndex index
        +const char* nvs_key
        +ESP3DSettingType type
        +uint16_t size
        +const char* default_val
        +const char* ini_section
        +const char* ini_key
    }

    class ESP3DSettings {
        +bool begin()
        +uint8_t readByte(index)
        +uint32_t readUint32(index)
        +const char* readString(index, buf, len)
        +bool writeByte(index, value)
        +bool writeUint32(index, value)
        +bool writeString(index, value)
        +bool isValidStringSetting(value, index)
        +bool reset()
        -pthread_mutex_t _mutex
        -bool writeByte_nolock(index, value)
        -bool writeUint32_nolock(index, value)
    }

    ESP3DSettings --> ESP3DSettingDescription : 使用資料表
    ESP3DSettings --> NVS : 讀取／寫入
```

#### 設定類型

| `ESP3DSettingType` | 儲存方式 | 備註 |
|--------------------|---------|-------|
| `byte_t`           | 1 位元組  | 列舉、旗標 |
| `integer_t`        | 4 位元組 | 連接埠編號、鮑率 |
| `string_t`         | 可變長度| SSID、主機名稱、密碼 |
| `ip_t`             | 4 位元組 | IP 以 `uint32_t` 儲存 |
| `float_t`          | ≤15 個字元 | 以 ASCII 字串儲存 |
| `mask` / `bitsfield` | 可變長度 | 功能旗標 |

#### 全域實體

```cpp
extern ESP3DSettings esp3dXsettings;
```

---

### ESP3DJsonSettings — INI / JSON 設定解析器

**檔案：** `main/core/includes/esp3d_json_settings.h`

`ESP3DJsonSettings` 會從 INI 風格的設定檔（存放於 flash 或 SD 卡）讀取與寫入 section/key 數值。它由**更新服務**使用，以便在使用者提供的設定檔下套用設定，而無需完整重寫 flash。

| 方法 | 說明 |
|--------|-------------|
| `readString(section, key)` | 傳回 `[section] key =` 的字串數值 |
| `writeString(section, key, value)` | 將數值保存至檔案 |

`pthread_mutex_t` 會在 `readString` 與 `writeString` 的整個執行期間保護內部的解析狀態（`_value`、`_valueIndex`）——在走訪檔案時必須持有該 mutex，否則兩個工作（task）可能會破壞共用的解析器狀態。

`ESP3DParseError` 會將結構化的失敗原因回傳給呼叫端，而非僅傳回一個单纯的布林值。

```cpp
extern ESP3DJsonSettings esp3dXJsonSettings;
```

> 相關：[Storage & Configuration module](Storage_and_Configuration.md)（update service 會使用此模組來套用來自 SD 的 INI 修補）。

---

### ESP3DClient 與 ESP3DMessage — 訊息匯流排

**檔案：** `main/core/includes/esp3d_client.h`

這兩種型號是韌體中所有模組間通訊的骨幹。每一種傳輸方式（Serial、BT、USB、Socket、WebSocket）以及每一個生產或消費服務的類別，都繼承自 `ESP3DClient`。

#### ESP3DMessage

在元件之間傳遞的單一資料封包：

```cpp
struct ESP3DMessage {
    uint8_t*                 data;
    size_t                   size;
    ESP3DClientType          origin;       // Sender identity
    ESP3DClientType          target;       // Intended receiver
    ESP3DAuthenticationLevel authentication_level;
    ESP3DRequest             request_id;   // HTTP request handle or numeric ID
    ESP3DMessageType         type;         // head | core | tail | unique
    ESP3DMessagePriority     priority;     // normal → back of queue; high → front
};
```

- `origin` / `target` 使用 `ESP3DClientType`（所有傳輸／服務類型的列舉）。
- `type` 支援多分段串流：`head` 開啟回應、`core` 承載負載資料區塊、`tail` 關閉回應，`unique` 則是獨立完整的訊息。
- **優先權**：`high` 訊息會透過 `addFrontTxData()` 被推送到 TX 佇列的**最前端**，使其優先於已排隊的一般訊息立即送出。

#### ESP3DClient

雙向佇列管理員。每個具體的傳輸實作皆繼承自它：

```mermaid
classDiagram
    class ESP3DClient {
        +bool addRxData(msg)
        +bool addTxData(msg)
        +bool addFrontTxData(msg)
        +bool enqueueTxByPriority(msg)
        +ESP3DMessage* popRx()
        +ESP3DMessage* popTx()
        +bool clearRxQueue()
        +bool clearTxQueue()
        +size_t getRxMsgsCount()
        +size_t getTxMsgsCount()
        +static ESP3DMessage* newMsg(...)
        +static void deleteMsg(msg)
        +static ESP3DMessage* copyMsg(msg)
        -deque~ESP3DMessage*~ _rx_queue
        -deque~ESP3DMessage*~ _tx_queue
        -pthread_mutex_t* _rx_mutex
        -pthread_mutex_t* _tx_mutex
        -size_t _rx_max_size
        -size_t _tx_max_size
    }

    class ESP3DSerialClient { }
    class ESP3DBTSerialClient { }
    class ESP3DSocketClient { }
    class ESP3DWebsocketClient { }

    ESP3DClient <|-- ESP3DSerialClient
    ESP3DClient <|-- ESP3DBTSerialClient
    ESP3DClient <|-- ESP3DSocketClient
    ESP3DClient <|-- ESP3DWebsocketClient
```

> 傳輸層實作請參見 [Communication_Transports.md](Communication_Transports.md)。

#### 佇列排程規則

```mermaid
flowchart LR
    Producer -->|"一般優先順序"| BackOfQueue["TX 佇列\n（後端）"]
    Producer -->|"高優先順序"| FrontOfQueue["TX 佇列\n（前端）"]
    FrontOfQueue --> Dispatcher
    BackOfQueue --> Dispatcher
    Dispatcher -->|"popTx()"| Transport
```

- 最大佇列大小是依用戶端分別透過 `setRxMaxSize()` / `setTxMaxSize()` 設定（預設為 1024 位元組）。
- `purgeRxByOrigin()` / `purgeTxByOrigin()` 可在某個傳輸通道中斷連線時，進行選擇性的清除。
- `addRxData()` / `addTxData()` 會捕捉 deque 拋出的 `std::bad_alloc`，並記錄總剩餘空間與最大可用區塊。

#### 低記憶體准入防護

每個傳輸通道都會在其 `pushMsgToRxQueue()` 中呼叫 `ESP3DClient::rxAdmit(origin, data, size)`，且是在**任何記憶體配置之前**進行。門檻值（`main/core/esp3d_client.cpp`）：保留量為剩餘 6144 B／最大區塊 2048 B；CNC 連線的硬性下限為 3072／1024 B。

| 來源 | 堆積記憶體高於保留量 | 低於保留量 | 低於 CNC 硬性下限 |
|---|---|---|---|
| CNC 連線（輸出用戶端） | 准入 | 僅准入關鍵行（`ok`、`error`、`ALARM:`、`Grbl…` 橫幅、`<…>` 狀態回報）；回顯、`[MSG:…]`、`[GC:…]` 則跳過 | 關鍵行也被拒絕：記憶體飽和（溢位） |
| 任何其他輸入 | 准入 | 拒絕；若位於連續資料流中（前一行間隔 < 500 ms）或為 1 秒內第 3 次拒絕 → 溢位，否則僅丟棄這一行（孤立丟棄） | — |

一旦發生溢位（`esp3d_rx_overflow_raise()`），系統會**關閉輸入**：除 CNC 連線外的所有輸入都會被拒絕，直到執行 Restart / Recover（`esp3d_rx_input_reopen()`）為止，但單一安全即時命令（`! ~ ? 0x18 0x85`，`esp3d_rx_is_safety_realtime()`）除外。同一檔案中還有其他不需配置記憶體的丟行旗標，供 gcode 主機任務讀取：`esp3d_rx_line_lost()` / `esp3d_rx_buffer_lost()`（准入後遺失的行，依來源區分）、`esp3d_tx_line_lost()`（未傳送給控制器的行）。主機的對應處理方式：[CNC_Firmware_Integration.md](CNC_Firmware_Integration.md)「Lost Lines, Input Overflow and Resets」；設計文件：[esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) §3。

---

### ESP3DCommands — 命令分派器

**檔案：** `main/core/includes/esp3d_commands.h`

`ESP3DCommands` 會解析並分派從任何傳輸通道收到的 `[ESPNNN]` 命令。它是透過 ESP3D 命令集進行所有韌體設定與控制的統一進入點。

#### 分派流程

```mermaid
flowchart TD
    RX["來自任何傳輸層傳入的\nESP3DMessage"] --> Check{"is_esp_command()"}
    Check -->|"否"| GCode["轉發至 GCode 主機"]
    Check -->|"是"| Auth{"身分驗證\n層級檢查"}
    Auth -->|"失敗"| AuthErr["dispatchAuthenticationError()"]
    Auth -->|"通過"| Exec["execute_internal_command(cmd, pos, msg)"]
    Exec --> Handler["ESP0 … ESP950\n專屬處理常式"]
    Handler --> Dispatch["dispatch() → 目標客戶端 TX 佇列"]
```

- `is_esp_command()` 會掃描訊息緩衝區，尋找 `[ESP` 前置字元。
- `get_param()` / `hasTag()` 從命令字串中取出具名參數。
- `dispatch()` 多載為可接受原始緩衝區、C 字串或完整的 `ESP3DMessage*`。
- `dispatchAnswer()` 格式化 JSON 或純文字的回應訊息。
- `_lastESP3DCmdOrigin` **僅在送出命令的同一個傳輸通道**上吞掉結尾的 `\n`/`\r` —— 避免 Serial 上多出的換行因為一則 BT 命令而被無聲地丟棄。
- `checkCommandChannelLine(level, msg, size)`（驗證建置版本）為沒有工作階段記錄的命令通道把關 —— UART0 主控台與 USB CDC 裝置用戶端各自保有自身的 `level`。ESP 命令上的 `pwd=` 會設定層級（密碼錯誤則給 guest）；在其他行上它只能以 guest 身分登入。當層級為 guest 且該行不是 ESP 命令時，該行會被拒絕。請參見 [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md) §2.2。
- CNC 行的 **Serial 除錯回顯**（當 serial 不是輸出用戶端時）：來自 socket / WebSocket 用戶端的狀態回報 `<…>` 不會被回顯（它們每約 200 ms 送達一次），但對在上一秒內於 serial 主控台輸入的 `?` 的回應除外；裸的行結尾只有在緊接於被跳過的行之後時才會被跳過（FluidNC 送出 `\r\n`，被傳輸層切成兩段）。
- `ESP3DClientType::usb_cdc_device`（18）是原生 USB CDC 裝置用戶端（`ESP3D_USB_CDC_DEVICE_FEATURE`）：`dispatch()` 會路由至 `usbCdcDeviceClient.process()`，並在該用戶端未啟動時拒絕訊息。

#### 命令範圍總覽

| 範圍 | 區域 |
|-------|------|
| ESP0 | 說明 / 命令清單 |
| ESP100–ESP115 | 無線與網路設定（STA / AP、IP、主機名稱、無線模式、`[ESP109]` 從設定備援模式重新加入 STA） |
| ESP120–ESP135 | HTTP、socket 伺服器、CNC-over-IP 用戶端（TCP socket / WebSocket） |
| ESP140 | 時間 / NTP |
| ESP160–ESP190 | WebSocket 伺服器、攝影機、WebDAV |
| ESP200–ESP216 | SD 卡、感測器、螢幕狀態輸出、顯示器快照 |
| ESP250–ESP290 | 聲音、亮度、方向、主題、延遲 |
| ESP300–ESP301 | Lua 指令碼（執行、狀態 / 控制） |
| ESP400–ESP460 | 設定、AP 掃描、狀態（`[ESP420]`，含建置變體）、LVGL 記憶體池、`[ESP444]` RESET / RESTART / FACTORY（開機進入原廠應用程式）、ESP3D 與 CNC-over-IP 探索（mDNS）、UI 語言 |
| ESP500–ESP555 | 驗證 / 密碼 |
| ESP600–ESP610 | 推播通知 |
| ESP700–ESP800 | Flash / SD / 全域檔案系統、檔案串流及其指令碼、韌體版本 |
| ESP900–ESP950 | Serial 與 USB serial、蜂鳴器、原生 USB CDC 裝置用戶端（`[ESP935]`）、預設輸出用戶端（`[ESP950]`，含 `USB-OTG` / `USB-CDC`） |

> 各命令的個別實作位於 [esp3d_commands.md](esp3d_commands.md)。

#### 全域實例

```cpp
extern ESP3DCommands esp3dCommands;
```

---

### esp3d_hal / Esp3dTimout — 硬體抽象層

**檔案：** `main/core/includes/esp3d_hal.h`

`esp3d_hal` 命名空間封裝了 FreeRTOS 的計時原語，讓韌體其餘部分不必直接呼叫 ESP-IDF 的 tick API。

| 函式 / 類別 | 說明 |
|-----------------|-------------|
| `esp3d_hal::millis()` | 開機以來的毫秒數（`int64_t`） |
| `esp3d_hal::micros()` | 開機以來的微秒數（`int64_t`） |
| `esp3d_hal::seconds()` | 開機以來的秒數（`int64_t`） |
| `esp3d_hal::getEfuseMac()` | 唯一的 64 位元晶片 MAC 位址 |
| `esp3d_hal::wait(ms)` | 阻塞式延遲 — 最小值為 `ESP3D_MINIMAL_WAIT`（10 ms = 100 Hz 下的 1 個 FreeRTOS tick）。`wait(0)` = 純粹的 `taskYIELD()`。小於一個 tick 的值只會進行 yield 並記錄錯誤（觸發警示） |
| `esp3d_hal::resetReason()` | 上一次重設的可讀原因（開機上電、外部接腳、軟體重啟、PANIC、中斷／任務／其他看門狗、深度睡眠、BROWNOUT、SDIO）。開機時會記錄，並由 `[ESP420]` 除錯輸出回報，以便區分線材／供電問題與當機或看門狗重置 |
| `Esp3dTimout` | RAII 逾時物件 |

#### `Esp3dTimout`

```cpp
class Esp3dTimout final {
public:
    Esp3dTimout(int64_t timeout);   // timeout in milliseconds
    bool isTimeout();               // true if elapsed > timeout
    void reset();                   // restart the timer
};
```

**典型用法：**

```cpp
Esp3dTimout t(5000); // 5-second timeout
while (!t.isTimeout()) {
    if (done()) { break; }
    esp3d_hal::wait(ESP3D_MINIMAL_WAIT);
}
```

#### 等待常數

| 常數 | 數值 | 意義 |
|----------|-------|---------|
| `ESP3D_MINIMAL_WAIT` | 10 ms | 最短的實際睡眠時間（1 個 FreeRTOS tick） |
| `ESP3D_ONLY_YIELD` | 0 ms | 純 yield——不延遲、不執行 IDLE 餵狗 |

---

### LVGL 工具——快照與計時器控制

**檔案：** `main/core/esp3d_lvgl.cpp`、`main/core/includes/esp3d_lvgl.h`

這些工具將 LVGL 顯示引擎與韌體其餘部分連接起來，以滿足兩種特定需求：**在截圖前暫停所有 LVGL 計時器**，以及**將全螢幕快照擷取**至 SD 檔案。

> ⚠️ 所有 LVGL 操作都在 **Core 1** 上的 LVGL 任務中執行。這些工具絕不可從高頻率的 ISR 或非 LVGL 任務中呼叫，除非有適當的同步處理。

#### 計時器管理

| 函式 | 說明 |
|----------|-------------|
| `lv_timer_pause_all()` | 走訪所有作用中的 LVGL 計時器並逐一暫停；儲存其控制代碼（最多 `MAX_TRACKED_TIMERS = 32` 個）。具冪等性——在已暫停的狀態下呼叫亦安全。 |
| `lv_timer_resume_all()` | 僅恢復由前一次呼叫所暫停的計時器；在恢復之前會先用 `lv_timer_is_valid()` 驗證每個控制代碼。 |
| `lv_timer_is_valid(timer)` | 掃描 LVGL 計時器串列，以驗證某個控制代碼是否仍然有效。 |

#### 快照功能（`ESP3D_SNAPSHOT_FEATURE`）

一個受互斥鎖（mutex）保護的狀態機，會將每次 LVGL flush 回呼的像素擷取到 SD 卡上的一個二進位檔案：

```mermaid
stateDiagram-v2
    [*] --> Uninitialised
    Uninitialised --> Ready: esp3d_snapshot_init()
    Ready --> Capturing: esp3d_snapshot(filename)
    Capturing --> Ready: capture complete / error / abort
    Ready --> [*]: esp3d_snapshot_deinit()

    state Capturing {
        [*] --> Phase1_Prepare: open SD file, write header
        Phase1_Prepare --> Phase2_Config: set expected_pixels, ongoing=true
        Phase2_Config --> Phase3_Capture: lv_obj_invalidate + lv_refr_now
        Phase3_Capture --> Phase4_Finalise: all pixels captured or timeout (5 s)
        Phase4_Finalise --> [*]: close file, clear state
    }
```

**檔案格式（`raw_header_t`）：**

```c
typedef struct {
    char     signature[4];  // "E3D\0"
    uint32_t width;         // horizontal resolution
    uint32_t height;        // vertical resolution
    uint32_t format;        // 0 = RGB565, 1 = RGB888
    uint32_t reserved;
} __attribute__((packed)) raw_header_t;
```

像素資料緊接在標頭之後，以未經處理的緊密像素形式存放（RGB565 為每像素 2 位元組，RGB888 為每像素 4 位元組）。`tools/images_converter/` 中的轉換工具可以將其轉為 PNG。

> **已知的 LVGL 特性：** 使用 ILI9341 驅動程式且 `LV_COLOR_DEPTH == 16` 時，`sizeof(lv_color_t)` 會回報為 3 位元組（錯誤）。快照程式碼會強制將 RGB565 的 `bytes_per_pixel` 設為 2。每次升級 LVGL 時都應重新檢查。

| API | 說明 |
|-----|-------------|
| `esp3d_snapshot_init()` | 建立 mutex（一次性） |
| `esp3d_snapshot(filename)` | 觸發擷取；會封鎖直到完成或逾時 |
| `esp3d_snapshot_is_active()` | 供其他任務輪詢狀態 |
| `esp3d_snapshot_abort()` | 取消進行中的擷取 |
| `esp3d_snapshot_deinit()` | 釋放 mutex |
| `esp3d_snapshot_estimate_size()` | 在擷取前估算預期的檔案大小 |

---

### 系統訊息歷史

**檔案：** `main/core/esp3d_system_message_history.cpp`、`main/core/includes/esp3d_system_message_history.h`

一個執行緒安全的環形緩衝區（最多 20 筆項目），存放手持盒本端的診斷訊息——與 CNC 韌體訊息不同。UI 會使用它來顯示啟動警告、資源載入失敗以及主題自訂錯誤。

#### 訊息類型

```cpp
enum class ESP3DSystemMessageType : uint8_t {
    info    = 0,
    warning = 1,
    error   = 2
};

struct ESP3DSystemMessage {
    ESP3DSystemMessageType type;
    std::string content;
};
```

#### API

| 函式 | 說明 |
|----------|-------------|
| `esp3d_system_message_add(type, content)` | 附加至環形緩衝區；透過 `ESP3DValues` 通知 UI |
| `esp3d_system_message_clear()` | 清空緩衝區；清除 UI 值 |
| `esp3d_system_message_get_history()` | 在鎖下回傳**快照複本**——切勿直接走訪仍在使用的 deque |
| `esp3d_system_message_hook_log_errors()` | 註冊 `esp3d_log` hook：韌體中任何位置的每次 `esp3d_log_e()` 呼叫，都會自動以 `error` 訊息轉傳至此 |

配置失敗會被吸收：`push_back` 或快照複本所發生的 `std::bad_alloc` 會被捕捉，並且只計數（`s_drop_count`）。新增路徑本身不會記錄任何日誌——它是在持有 log mutex 期間於 log error hook 中執行，因此在此處呼叫 `esp3d_log` 會造成自我死結。

#### 與 ESP3DValues 的整合

每次 `add` / `clear` 操作都會呼叫：

```cpp
esp3dXValues.set_value(ESP3DValuesIndex::local_message_history, content);
```

這會觸發任何 UI 訂閱者（例如韌體狀態畫面），而無需輪詢。保護环形緩衝區的互斥鎖在 `set_value()` 呼叫期間**絕不会被持有** —— Values 系統有自己的鎖，巢狀上鎖會造成死結。

Wait — I must use Traditional Chinese characters and full-width punctuation. Let me correct.

這會觸發任何 UI 訂閱者（例如韌體狀態畫面），而無需輪詢。保護環形緩衝區的互斥鎖在 `set_value()` 呼叫期間**絕不會被持有** —— Values 系統有自己的鎖，巢狀上鎖會造成死結。

```mermaid
flowchart LR
    AnyModule -->|"esp3d_log_e(...)"| LogEngine["esp3d_log"]
    LogEngine -->|"onLogHook(ERROR, msg)"| SysHistory["系統訊息歷史\n（環形緩衝區，上限 20 筆）"]
    SysHistory -->|"set_value(local_message_history)"| Values["ESP3DValues\n（可觀察）"]
    Values -->|"訂閱者回呼"| UIScreen["韌體狀態畫面\n／任何訂閱者"]
```

> 鉤子（hook）註冊 API 請參見 [esp3d_log.md](esp3d_log.md)。可觀察系統（observable）請參見 [values.md](values.md)。

---

### esp3d_string — 字串工具

**檔案：** `main/core/esp3d_string.cpp`

整份韌體各處使用的一組輔助函式，用於字串的格式化與處理。所有會回傳指標的函式都使用 **`thread_local` 靜態緩衝區** —— 回傳的指標會維持有效，直到**從同一執行緒**再次呼叫同一個函式為止。切勿將這些指標跨任務儲存，或留著供第二次呼叫使用。

#### 函式

| 函式 | 說明 |
|----------|-------------|
| `set_precision(str, precision)` | 將浮點數字串格式化為 `N` 位小數 |
| `str_replace(str, old, new)` | 取代子字串的所有出現位置 |
| `str_trim(str)` | 去除前端與尾端的空白字元 |
| `str_toUpperCase(str*)` | 原地轉為大寫（`std::string`） |
| `str_toLowerCase(str*)` | 原地轉為小寫（`std::string`） |
| `formatBytes(bytes)` | 易於閱讀的大小字串（`B`、`KB`、`MB`、`GB`） |
| `urlDecode(text)` | 將 URL 字串進行百分比解碼 |
| `urlEncode(text)` | 將 URL 字串進行百分比編碼 |
| `endsWith(str, endpart)` | 尾綴檢查 |
| `startsWith(str, startPart)` | 前綴檢查 |
| `getContentType(filename)` | 將檔案副檔名對應至 MIME 類型 |
| `find(str, sub, start)` | 往後搜尋子字串 |
| `rfind(str, sub, start)` | 往前搜尋子字串 |
| `getPathFromString(str)` | 取出目錄路徑（去除檔案名稱） |
| `getFilenameFromString(str)` | 取出檔案名稱（可處理結尾的 `/`） |
| `getTimeString(time, isGMT)` | 將 `time_t` 格式化為 RFC 1123（GMT）或 ISO 8601（本地時間） |
| `generateUUID(seed)` | 產生偽隨機的 36 字元 UUID |
| `expandString(s, formatspace)` | 展開 `%ESP_IP%`、`%ESP_NAME%`、`%ESP_DATETIME%` 巨集 |
| `char_toUpperCase(char*)` | 原地轉為大寫（C 字串） |

#### 執行緒安全模型

```mermaid
flowchart TD
    TaskA["任務 A\n呼叫 str_trim()"] --> TLSA["thread_local 緩衝區 A"]
    TaskB["任務 B\n呼叫 str_trim()"] --> TLSB["thread_local 緩衝區 B"]
    TLSA -.->|"獨立"| TLSB
```

每個 FreeRTOS 任務（task）都擁有每一份 `thread_local` 緩衝區自己的副本。兩個任務可以同時呼叫同一個輔助函式而不會產生競態。在同一個任務內，第二次呼叫會**覆寫**前一次的結果。

> ⚠️ 這些工具程式中的 `std::string` 操作在堆積記憶體耗盡時可能拋出 `std::bad_alloc`。所有函式都會捕捉此例外並傳回安全的替代值（通常是原始輸入），以符合專案的[記憶體限制](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)規範。

---

## 元件相依圖

```mermaid
graph TD
    ESP3DX --> ESP3DSettings
    ESP3DX --> ESP3DClient
    ESP3DX --> ESP3DCommands
    ESP3DX --> LvglUtils["esp3d_lvgl 公用程式"]
    ESP3DX --> SysMsg["系統訊息歷史"]

    ESP3DCommands --> ESP3DSettings
    ESP3DCommands --> ESP3DClient
    ESP3DCommands --> StringUtils["esp3d_string"]

    ESP3DClient --> ESP3DMessage

    SysMsg --> Values["ESP3DValues\n(數值模組)"]
    SysMsg --> LogEngine["esp3d_log"]

    LvglUtils --> HAL["esp3d_hal"]
    LvglUtils --> SDCard["esp3d_sd\n(快照寫入)"]

    ESP3DJsonSettings --> FlashFS["Flash FS"]
    ESP3DSettings --> NVS[("NVS Flash")]

    StringUtils --> HAL
    StringUtils -.->|"選填"| WiFi["ESP3DWifiClient\n(IP／主機名稱展開)"]
    StringUtils -.->|"選填"| Time["TimeService\n(日期時間展開)"]

    subgraph External
        NVS
        FlashFS
        SDCard
        Values
        LogEngine
        WiFi
        Time
    end
```

---

## 初始化時序

```mermaid
sequenceDiagram
    participant main as app_main
    participant X as ESP3DX::begin()
    participant S as ESP3DSettings
    participant J as ESP3DJsonSettings
    participant V as ESP3DValues
    participant C as ESP3DCommands
    participant T as 傳輸層
    participant UI as LVGL / UIManager
    participant H as 系統訊息歷史

    main->>X: begin()
    X->>S: isValidSettingsNvs() / checkSchemaVersion()
    alt 結構描述無效或首次啟動
        S->>S: reset() → 寫入所有預設值 + 結構描述版本
    end
    X->>J: （已就緒 - 首次使用時延遲初始化）
    X->>V: 初始化數值欄位
    X->>UI: 啟動 LVGL 任務（核心 1）
    UI->>H: esp3d_system_message_hook_log_errors()（於 UIManager::initialize 中）
    X->>T: esp3dXstream.begin() - 輸出端用戶端 + gcode 主機
    X->>T: esp3dXnetwork.begin() - WiFi / BT 傳輸層
    X-->>main: 成功
```

`ESP3DCommands` 是一個全域實體，不需要明確的啟動步驟。完整的啟動順序（含選擇性服務）請參見 [ESP3DX — Bootstrap](#esp3dx--bootstrap)。

---

## 訊息匯流板資料流

```mermaid
flowchart TD
    Serial["序列接收任務\n（核心 0）"] -->|"ESP3DMessage*"| SerialClient["ESP3DSerialClient\n接收佇列"]
    BT["藍牙序列接收任務\n（核心 0）"] -->|"ESP3DMessage*"| BTClient["ESP3DBTSerialClient\n接收佇列"]
    HTTP["HTTP 處理常式\n（httpd 任務）"] -->|"ESP3DMessage*"| Commands

    SerialClient -->|"popRx()"| Commands["ESP3DCommands::process()"]
    BTClient -->|"popRx()"| Commands

    Commands -->|"is_esp_command → execute"| Handler["ESPxxx 處理常式"]
    Commands -->|"非 esp 指令 → 轉發"| GCodeHost["GCode 主機服務"]

    Handler -->|"dispatch() → 一般優先權"| TargetTX["目標客戶端\nTX 佇列（後端）"]
    Handler -->|"dispatch() → 高優先權"| TargetTXFront["目標客戶端\nTX 佇列（前端）"]

    TargetTX --> TX["Transport TX 任務\n→ 實體輸出"]
    TargetTXFront --> TX
```

---

## 設定系統流程

```mermaid
flowchart TD
    Boot["開機 / ESP3DX::begin()"] -->|"isValidSettingsNvs()"| NVS[("NVS 快閃記憶體")]
    NVS -->|"結構描述正確"| Ready["設定就緒"]
    NVS -->|"結構描述不符\n或遺失"| Reset["reset()\n寫入所有預設值"]
    Reset --> NVS

    UIScreen["LVGL 設定畫面"] -->|"[ESP401] key=... val=..."| Commands["ESP3DCommands\nESP401 處理常式"]
    Commands -->|"isValidXxxSetting()"| Validate{"有效？"}
    Validate -->|"否"| ErrResp["錯誤回應"]
    Validate -->|"是"| Write["writeXxx(index, value)"]
    Write -->|"mutex 上鎖 → nvs_set + nvs_commit → mutex 解鎖"| NVS

    SD["SD 更新檔案\n(esp3d.ini)"] -->|"解析 INI"| JsonSettings["ESP3DJsonSettings"]
    JsonSettings -->|"findSettingByIni(section, key)"| Settings["ESP3DSettings"]
    Settings -->|"writeXxx()"| NVS
```

---

## 快照擷取流程

```mermaid
sequenceDiagram
    participant CMD as ESP216 處理常式
    participant Snap as esp3d_snapshot()
    participant LVGL as LVGL 刷新回呼
    participant SD as SD 卡

    CMD->>Snap: esp3d_snapshot("/sd/snap.raw")
    Snap->>Snap: 取得互斥鎖
    Snap->>SD: 開啟檔案，寫入 raw_header_t
    Snap->>Snap: 設定 ongoing=true，釋放互斥鎖
    Snap->>LVGL: lv_obj_invalidate + lv_refr_now
    loop 每次刷新呼叫（像素列）
        LVGL->>SD: fwrite 像素資料
        LVGL->>Snap: 遞增 captured_pixels
    end
    Snap->>Snap: 輪詢直到 captured_pixels == expected（逾時 5 秒）
    Snap->>Snap: 取得互斥鎖，ongoing=false
    Snap->>SD: fclose
    Snap->>Snap: 釋放互斥鎖
    Snap-->>CMD: true（成功）／false（錯誤／逾時）
```

---

## 記憶體與執行緒安全限制

| 關注事項 | 實作方式 |
|---------|----------------|
| NVS 寫入原子性 | `ESP3DSettings` 中的 `pthread_mutex_t`——非遞迴，僅在 `set + commit` 或 `reset()` 期間持有 |
| 訊息佇列存取 | 每個用戶端各有 `pthread_mutex_t*`，分別供 RX 與 TX 佇列使用 |
| 系統訊息歷史 | `pthread_mutex_t`——呼叫 `esp3dXValues.set_value()` 時絕不持有 |
| JSON 設定解析狀態 | `readString` / `writeString` 全程持有 `pthread_mutex_t` |
| 快照狀態 | `SemaphoreHandle_t` FreeRTOS 互斥鎖——取得時 1 秒逾時 |
| 字串工具 | `thread_local` 靜態緩衝區——每個 FreeRTOS 任務一份副本，不共用 |
| 熱路徑中的 `std::string` | 避免使用，或以 `try/catch(std::bad_alloc)` 包裝並提供安全回退 |
| LVGL 操作 | 必須只在 **Core 1** 的 LVGL 任務上執行；絕不可從 Core 0 或 ISR 呼叫 |
| 動態配置 | 需要進行堆積檢查——最壞情況下 BT 模式僅剩約 10 KB 可用 |

> 完整的堆積碎片化處理手冊請參見 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 關鍵型別參考

| 型別 | 標頭檔 | 用途 |
|------|--------|---------|
| `ESP3DX` | `esp3d_x.h` | 韌體生命週期根物件 |
| `ESP3DSettings` | `esp3d_settings.h` | NVS 設定存取 |
| `ESP3DSettingIndex` | `esp3d_settings.h` | 具型別的設定識別碼 |
| `ESP3DSettingDescription` | `esp3d_settings.h` | 各設定項的中繼資料 |
| `ESP3DJsonSettings` | `esp3d_json_settings.h` | INI/JSON 設定解析器 |
| `ESP3DClient` | `esp3d_client.h` | 訊息佇列基底類別 |
| `ESP3DMessage` | `esp3d_client.h` | 訊息載體 |
| `ESP3DMessageType` | `esp3d_client.h` | `head/core/tail/unique` |
| `ESP3DMessagePriority` | （用戶端型別） | `normal/high` |
| `ESP3DCommands` | `esp3d_commands.h` | `[ESP...]` 指令路由器 |
| `Esp3dTimout` | `esp3d_hal.h` | RAII 逾時工具 |
| `raw_header_t` | `esp3d_lvgl.h` | 快照檔案標頭 |
| `ESP3DSystemMessage` | `esp3d_system_message_history.h` | 診斷訊息記錄 |
| `ESP3DSystemMessageType` | `esp3d_system_message_history.h` | `info/warning/error` |
| `ESP3DParseError` | `esp3d_json_settings.h` | JSON 解析錯誤碼 |

---

## 相關文件

| 文件 | 關係 |
|----------|-------------|
| [entry_point.md](entry_point.md) | 呼叫 `ESP3DX::begin()`——韌體啟動 |
| [esp3d_commands.md](esp3d_commands.md) | 實作 `ESP0`–`ESP950` 指令處理常式 |
| [esp3d_log.md](esp3d_log.md) | 記錄基礎設施；`esp3d_core` 註冊錯誤勾點 |
| [values.md](values.md) | `ESP3DValues` 可觀察系統——接收系統訊息通知 |
| [esp3d_activity_manager.md](esp3d_activity_manager.md) | 活動追蹤，使用 `ESP3DClient` 訊息流程 |
| [translations.md](translations.md) | 翻譯服務，由 UI 使用 `esp3d_string` 輔助函式呼叫 |
| [Communication_Transports.md](Communication_Transports.md) | 所有傳輸層皆繼承 `ESP3DClient` |
| [ui_core.md](ui_core.md) | LVGL UI 使用本模組的快照與計時器工具 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 規範此處配置規則的堆積／碎片化限制 |
| [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | `esp3d_log` 巨集層級、後端與勾點註冊 |
