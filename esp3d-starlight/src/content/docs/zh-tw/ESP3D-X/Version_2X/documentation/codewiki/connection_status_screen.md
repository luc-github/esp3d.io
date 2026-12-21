---
title: "連線狀態畫面"
---

# 連線狀態畫面

## 簡介

**連線狀態畫面（Connection Status Screen）**是一個全螢幕的 LVGL UI 元件，可即時且互動地呈現目前作用中的 CNC 傳輸連結——無論是 WiFi (STA)、Bluetooth Classic (SPP)、Bluetooth BLE (GATT)、Serial/UART、USB Serial、TCP Socket 或 WebSocket。當連線失敗、停滯或需要手動管理時，這裡就是使用者會前往的診斷中心。

與嵌入在操作畫面中的精簡 `ConnectionStatusComponent` 元件不同，這是一個*專屬*的模組（modal）畫面，會呈現完整的連線生命週期：以顏色區分的標題列、通訊協定詳細資訊、裝置資訊，以及會依據傳輸層回報的精確連線狀態字元而調整的情境操作按鈕。

**來源檔案：**
- `main/display/screens/connection_status_screen.h`
- `main/display/screens/connection_status_screen.cpp`

---

## 架構總覽

```mermaid
graph TD
    subgraph "UI 層 - LVGL / Core 1"
        CSS["connectionStatusScreen\n(命名空間)"]
        GS["GenericScreen\n(基底)"]
        VBC["VirtualButtonsComponent\n(3 個按鈕)"]
        IS["inputScreen\n(PIN / 密碼輸入)"]
    end

    subgraph "數值系統"
        EV["ESP3DValues\n(可觀察的儲存區)"]
        CS_IDX["connection_status\n(傳輸層字元)"]
        SS_IDX["server_status\n(伺服器字元)"]
        SOC_IDX["socket_server_status\n(選填)"]
    end

    subgraph "傳輸客戶端 - 背景任務"
        WiFi["ESP3DWifiClient\n(WiFi STA)"]
        BTS["ESP3DBTSerialClient\n(BT Classic SPP)"]
        BTLE["ESP3DBTBleClient\n(BT BLE GATT)"]
        SER["ESP3DSerialClient\n(UART)"]
        SOC["ESP3DSocketClient\n(TCP)"]
        WSC["ESP3DWebsocketClient\n(WebSocket)"]
    end

    subgraph "UIManager"
        UM["UIManager\n(畫面註冊表)"]
    end

    CSS -->|"擁有"| GS
    GS -->|"擁有"| VBC
    CSS -->|"訂閱"| CS_IDX
    CSS -->|"訂閱"| SS_IDX
    CSS -->|"訂閱 (選填)"| SOC_IDX
    CS_IDX --> EV
    SS_IDX --> EV
    SOC_IDX --> EV
    EV -->|"回呼\n(LVGL 任務)"| CSS
    CSS -->|"註冊"| UM
    CSS -->|"派發至"| WiFi
    CSS -->|"派發至"| BTS
    CSS -->|"派發至"| BTLE
    CSS -->|"派發至"| SER
    CSS -->|"派發至"| SOC
    CSS -->|"派發至"| WSC
    CSS -->|"導覽至\n(驗證失敗時)"| IS
```

The screen follows the same lifecycle patterns as `firmware_status_screen` — static module-level state, timer-based transitions, `prepareForDestruction()` guard, and UIManager registration — so developers already familiar with that screen can navigate this one immediately. See [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) for the general screen system description.

---

## 狀態字元通訊協定

The connection model uses a single `char` per logical layer, published through `ESP3DValues`. See [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) for the full protocol definition.

| Char | Meaning | Title bar color token |
|------|---------|-----------------------|
| `C`  | Connected (transport or server fully established) | `ESP3D_ACCENT_SELECT_COLOR` (green) |
| `R`  | Read-only / Passive (connected but CNC control limited) | `ESP3D_ACCENT_ACTION_COLOR` (orange) |
| `T`  | Connecting (in progress, spinner shown) | `ESP3D_ACCENT_ACTIVE_COLOR` (blue) |
| `A`  | Authentication failed (wrong PIN / password) | `ESP3D_ACCENT_ACTION_COLOR` (orange) |
| `.`  | Radio/transport off (not attempting to connect) | `ESP3D_DISABLED_COLOR` (grey) |
| `?`  | Disconnected / unknown | `ESP3D_ACCENT_ALERT_COLOR` (red) |

Two independent status indices are tracked simultaneously:

- **`connection_status`** → `transport_char_`: state of the *transport layer* (WiFi association, BT link, Serial readiness).
- **`server_status`** → `server_char_`: state of the *CNC server* connection on top of that transport (TCP socket peer, WebSocket handshake). Only meaningful when the output client is a socket or WebSocket client.

The **displayed** status character is computed by `computeDisplayChar()`, which mirrors the same logic used by the embedded `ConnectionStatusComponent::compute_display_state()`:

```mermaid
flowchart LR
    A{transport_char_?}
    A -- "≠ 'C'" --> B["display = transport_char_"]
    A -- "== 'C'" --> C{server_char_?}
    C -- "'?'" --> D["display = 'T'\nWiFi 已啟動，CNC 正在連線"]
    C -- "其他" --> E["display = server_char_"]
```

這樣可確保當 WiFi 已連線、但 TCP/WS 對方尚未回應時，畫面會正確顯示「連線中」（藍色、轉圈圖示），而不是僅依據傳輸層而產生的誤導性「已連線」。

---

## 元件版面配置

```mermaid
graph TD
    Screen["lv_screen\n(整個顯示畫面)"]
    Container["GenericScreen 容器\n(可旋轉)"]
    TitleSection["標題列\n(顏色：getStatusColor())"]
    Icon["status_s 圖示\n(標題左側)"]
    TitleLabel["狀態文字標籤\n(Connected / Connecting / ...)"]
    ContentBox["內容區域\n(欄向 flex)"]
    TransportLabel["傳輸方式標籤\n(Socket-TCP / Bluetooth / Serial)"]
    NetworkLabel["WiFi: SSID 標籤\n(僅 WiFi 模式，以顏色區分)"]
    DetailLabel["裝置資訊標籤\n(host:port / BT 名稱+MAC / 鮑率)"]
    SocketLabel["Socket 伺服器狀態\n(僅限 ESP3D_SOCKET_SERVER_FEATURE)"]
    Spinner["LVGL 轉圈圖示\n(當 display == 'T' 時顯示)"]
    VButtons["VirtualButtonsComponent\n(3 個按鈕)"]

    Screen --> Container
    Container --> TitleSection
    TitleSection --> Icon
    TitleSection --> TitleLabel
    Container --> ContentBox
    ContentBox --> TransportLabel
    ContentBox --> NetworkLabel
    ContentBox --> DetailLabel
    ContentBox --> SocketLabel
    ContentBox --> Spinner
    Container --> VButtons
```

The content area uses LVGL `LV_FLEX_FLOW_COLUMN` with center alignment. The spinner is always created in the column but hidden via `LV_OBJ_FLAG_HIDDEN` when not in connecting state, avoiding object creation/deletion overhead inside callbacks.

---

## 按鈕佈局與狀態機

The three virtual buttons are positioned **left / center / right** and their icon and enabled state are recalculated on every subscription callback via `updateButtonsForStatus()`.

### 按鈕 0 — 傳輸動作（左）

Controls the *transport layer*: WiFi association, BT link, Serial open/close.

```mermaid
stateDiagram-v2
    [*] --> Disconnected : transport_char_ == '?'
    [*] --> Connected : transport_char_ == 'C'
    [*] --> Connecting : transport_char_ == 'T'
    [*] --> AuthFailed : transport_char_ == 'A'

    Disconnected --> Connecting : 按下 → connect()
    Connected --> Disconnected : 按下 → disconnect()
    AuthFailed --> InputScreen : 按下 → 開啟密碼或 PIN 輸入
    Connecting --> Connecting : 按鈕停用 - 無法中止
```

**各傳輸方式的圖示對應：**

| 傳輸方式 | `?` 狀態 | `C` 狀態 | `T` 狀態 | `A` 狀態 |
|-----------|-----------|-----------|-----------|-----------|
| WiFi STA | `wifi_s`（已啟用） | `no_wifi_s` | `wifi_s`（已停用） | `unlock_b` |
| BT Classic | `connect_bt_b` | `disconnect_bt_b` | `connect_bt_b`（已停用） | `unlock_b` |
| BT BLE | `connect_bt_b` | `disconnect_bt_b` | `connect_bt_b`（已停用） | `unlock_b` |
| Serial / UART | `serial_m` | `disconnect_serial_m` | `serial_m`（已停用） | — |
| UART Ext | `ext_module_m` | `disconnect_ext_module_m` | `ext_module_m`（已停用） | — |

### 按鈕 1 — 伺服器操作（中央）

僅在特定的建置組態中出現。行為取決於作用中的功能旗標：

- **WiFi + Socket Client 或 WebSocket Client**（`ESP3D_SOCKET_CLIENT_FEATURE` 或 `ESP3D_WS_CLIENT_SERVICE_FEATURE`）：控制與 CNC 主機之間的 TCP/WS 連線。當作用中的輸出客戶端並非基於 IP 的 CNC 客戶端時會隱藏。
- **Serial / UART（無 BT、無 WiFi socket）**：顯示「重新整理初始化命令」按鈕，僅在傳輸層已連線時可見。
- **BT 建置版本**：一律隱藏（BT 主機即伺服器、單一連線層、沒有獨立的伺服器控制）。
- **grblHAL、serial / USB 輸出 + MPG 模式**（`isMpgTokenControlAvailable()`，任何建置版本，優先於重新整理按鈕）：手動 MPG token 控制（2026-12-02）。當手持控制器持有 token 時（`server_char_ == 'C'`）顯示 `give_token_b`：按下 → `releaseMpgToken()` 傳送 `0x8B`，grblHAL 回報 `|MPG:0`，手持控制器轉為唯讀（`R`、`read_only_s`）且**不會**重新要求 token，因此其他傳送端（WebUI）可取得控制權。當處於唯讀或已歸還 token 時顯示 `take_token_b`：按下 → `takeMpgToken()`，PASSIVE 狀態機傳送 `0x8B`。傳輸層未連線時隱藏；伺服器未就緒時 `take_token_b` 為停用狀態。當手持控制器持有 token 時，左側（serial 中斷連線）按鈕也會歸還 token（在 `disconnect()` 之前執行 `onUserDisconnect()` + `writeRawNow(0x8B)`）。除非手持控制器為 ACTIVE 且機器為 `Idle` 或 `Alarm`，否則歸還要求會被拒絕（錯誤嗶聲）。不會保存：開機時手持控制器仍如往常般取得 token。請參閱 [grblHAL_pendant_connection_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md) §4.5。
- **grblHAL 自動 token 流程**（2026-12-02）：在 `esp3d_mpg_idle_release` 秒內沒有手持控制器命令之後，token 也會被歸還（預設 30，0 = 永不），並由下一條手持控制器的一般命令重新取得，該命令會被靜默丟棄（`wasDiscardedForToken()`）；按鈕仍會保留以供手動控制。除非 `firmware_status` 為 Idle / Alarm，否則 `give_token_b` 為停用（`machineAllowsTokenRelease()`，此畫面也會訂閱 `firmware_status`）。請參閱 `docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md` §4.5。
- **grblHAL 唯讀顯示**：當顯示字元為 `R` 時，標題圖示為 `read_only_s`（在建立時與 `updateDisplayForStatus()` 中設定）；serial / BT 詳細資訊標籤（鮑率、BT 位址）的顏色由 `linkDetailColor()` 決定：傳輸層中斷時為停用色，已連線但非 `C` 時為警告色，變成 `C` 後為正常色。

```mermaid
stateDiagram-v2
    [*] --> WiFi_Down : transport_char_ ≠ 'C'
    [*] --> WiFi_Up : transport_char_ == 'C'

    WiFi_Down --> WiFi_Down : 顯示 connect_telnet_b 但停用
    WiFi_Up --> CNC_Disconnected : server_char_ == '?'
    WiFi_Up --> CNC_Connected : server_char_ == 'C' 或 'R' 或 'T'
    WiFi_Up --> CNC_AuthFailed : server_char_ == 'A'

    CNC_Disconnected --> CNC_Connected : 按下 → socketClient.connect()
    CNC_Connected --> CNC_Disconnected : 按下 → socketClient.disconnect()
    CNC_AuthFailed --> InputScreen : 按下 → 輸入憑證
```

**a14 變更（IP CNC 客戶端建置版本）：**

- **未儲存伺服器：**按下伺服器按鈕（或在 WiFi 設定流程中 WiFi 連線時，`open_server_scan_when_connected`）會開啟[伺服器掃描畫面](network_scan_screens.md)，而不是嘗試連線到不存在的目標。
- **客戶端執行中與已停止：**單靠 `server_status` 無法區分「正在重試」與「被使用者停止」（在 TCP 連結建立之前兩者都回報 `?`），因此畫面也會檢查 IP CNC 客戶端任務是否仍在執行。執行中涵蓋已連線、唯讀與重試；被使用者停止的客戶端會顯示為未連線，而非連線中。按下之後，按鈕狀態會依客戶端狀態重新整理，因為 `server_status` 可能不會改變。
- **退回伺服器掃描：**當畫面顯示客戶端正在嘗試連線其伺服器時，會啟動一個一次性計時器（`SERVER_AUTO_CONNECT_TIMEOUT_MS` = 20 秒：一次 TCP 嘗試可能耗時 10 秒 + 5 秒重試延遲）；一旦伺服器已連線或客戶端已停止，就會取消該計時器。逾時後會開啟伺服器掃描，讓使用者確認或選擇其他伺服器（客戶端會在背景持續重試）。
- **WiFi 設定流程：**當 SSID 變更後 WiFi 連線時（此變更會封鎖 CNC 自動重連），若未儲存任何伺服器，畫面會開啟伺服器掃描；否則會連線到已儲存的伺服器，並採用相同的退回機制。

### 按鈕 2 — 返回（右）

一律存在且一律啟用。它會觸發標準的 `cleanup_timer → transition_timer` 鏈，安全地銷毀此畫面並導覽至 `config.return_screen`（通常為 `ESP3DScreenType::main`）。

### 畫面顯示內容（a14）

此畫面只關於 **CNC 連線**：

- 只有在 WiFi 承載 CNC 連線（socket / WebSocket 用戶端輸出）時，才會顯示並更新 WiFi 列，且與無線模式無關（在 `wifi_ap_config` 的備援模式中，使用者仍需要看到 WiFi 狀態才能修正它）。若使用 serial / UART Ext 輸出，則 WiFi（遠端 / 除錯 telnet）保持隱藏。
- socket（telnet）伺服器狀態標籤只會在 WiFi STA 且使用 WiFi CNC 用戶端輸出時顯示。
- 當設定 `UART_EXT_SAME_AS_SERIAL` 時，UART Ext 會使用 serial 鮑率設定。
- 開啟 BT 掃描畫面的動作包裹在 `try` / `catch` 中；畫面透過 `registerScreen(type, screen, prepareForDestruction)` 註冊。

---

## 訂閱資料流

```mermaid
sequenceDiagram
    participant Transport as 傳輸任務（核心 0）
    participant Values as ESP3DValues
    participant LVGL as LVGL 任務（核心 1）
    participant Screen as connectionStatusScreen

    Transport->>Values: set_value(connection_status, "C")
    Values->>Values: 將更新排入佇列
    LVGL->>Values: handle() - 每個 LVGL tick 都會呼叫
    Values->>Screen: onConnectionStatusUpdate(connection_status, "C")
    Screen->>Screen: transport_char_ = 'C'
    Screen->>Screen: updateDisplayForStatus()
    Screen->>Screen: updateButtonsForStatus()
    Screen->>LVGL: lv_label_set_text(title_label_, "Connected")
    Screen->>LVGL: lv_obj_set_style_bg_color(title_section_, green)
    Screen->>LVGL: lv_obj_add_flag(spinner_, LV_OBJ_FLAG_HIDDEN)
    Screen->>LVGL: vb->update_button(0, &no_wifi_s, true)
```

> **Thread safety**: All `lv_obj_*` calls happen on the LVGL task (Core 1) because `ESP3DValues::handle()` is called from the LVGL tick timer and subscription callbacks are invoked synchronously from `handle()`. Transport tasks on Core 0 only call `set_value()`, which enqueues the update into a thread-safe ring buffer without touching LVGL objects.

---

## 螢幕生命週期

```mermaid
flowchart TD
    A["connectionStatusScreen::create(config)"] --> B["重設過渡狀態\nESP3D_TRANSITION_RESET 巨集"]
    B --> C["讀取最初的 transport_char_ 與 server_char_\n取自 ESP3DValues::get_value()"]
    C --> D["設定 3 個 virtual_button_conf_t 項目"]
    D --> E["new GenericScreen - 不拋出例外"]
    E --> F["建立 LVGL 元件樹\n標題列、內容框、標籤、spinner"]
    F --> G["updateButtonsForStatus()"]
    G --> H["subscribe(connection_status)\nsubscribe(server_status)\nsubscribe(socket_server_status) - 選用"]
    H --> I["UIManager::registerScreen()"]
    I --> J["掛上 LV_EVENT_DELETE → onScreenDestroy"]
    J --> K["畫面已啟用 - 接收即時更新"]

    K --> L{使用者按下返回}
    L --> M["on_back_release()"]
    M --> N["cleanup_timer_cb\nESP3D_CLEANUP_TIMER_BODY"]
    N --> O["prepareForDestruction()\n取消所有訂閱\nscreen_instance_->prepareForDestruction()\n將所有 UI 指標設為 null"]
    O --> P["transition_timer_cb 在\nESP3D_TRANSITION_SCREEN_DELAY_MS 後觸發"]
    P --> Q["createScreen(return_screen)"]
    Q --> R["LV_EVENT_DELETE → onScreenDestroy\nUIManager::unregisterScreen()\ndelete screen_instance_"]
```

`prepareForDestruction()` 防護機制（`is_prepared_for_destruction_` + `cleanup_executed_`）可避免在計時器回呼與 `onScreenDestroy` 短時間之內接續觸發時發生重複取消訂閱 —— 這在 LVGL 事件模型中於快速切換畫面時是真實存在的風險。此模式的詳細說明請見 [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)。

---

## 驗證流程

### WiFi 驗證失敗（`transport_char_ == 'A'`）

使用者在傳輸狀態為 `'A'` 時按下了 Btn 0。畫面會以英數字（密碼）模式開啟 `inputScreen`，並在完成後返回 `wifi_scan`。

```mermaid
sequenceDiagram
    participant User
    participant Screen as connectionStatusScreen
    participant IS as inputScreen（密碼）
    participant Network as ESP3DNetwork

    User->>Screen: 按下 Btn 0（unlock_b 圖示）
    Screen->>Screen: on_transport_release()
    Screen->>Screen: 從 NVS 讀取已儲存的 sta_password
    Screen->>IS: inputScreen::create(data)\nkeyboard=Alphanumeric, return=wifi_scan
    User->>IS: 輸入新密碼 → OK
    IS->>Network: writeString(sta_password, new_pwd)
    IS->>Network: setModeAsync(wifi_sta)
    Network-->>Screen: connection_status → 'T' 然後 'C' 或 'A'
```

### 藍牙 PIN / BLE 通行密鑰失敗（`transport_char_ == 'A'`）

The `openBTPinInput()` helper selects the correct PIN length (4 digits for BT Classic HC-06, 6 digits for BLE passkey) and NVS setting index based on the active output client. Passing `allow_empty=true` permits an empty PIN, which means no authentication (SEC_NONE).

```mermaid
sequenceDiagram
    participant User
    participant Screen as connectionStatusScreen
    participant IS as inputScreen（PIN）
    participant BT as BTSerialClient 或 BTBleClient

    User->>Screen: 按下 Btn 0（unlock_b 圖示）
    Screen->>Screen: openBTPinInput()
    Screen->>IS: show_pin_input(return_screen, title, stored_pin, ...)\nallow_empty=true 為無驗證模式
    User->>IS: 輸入 PIN 或密碼 → OK
    IS->>BT: writeString(pin_setting, new_pin)
    IS->>BT: clearBondedDevices()
    IS->>BT: connect()
    BT-->>Screen: connection_status → 先為 'T'，再為 'C' 或 'A'
```

PIN 與英數字鍵盤模式的詳細說明請見 [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)。

---

## 與 ConnectionStatusComponent 的關係

精簡的 `ConnectionStatusComponent`（針對每種 CNC 韌體變體分別定義於 `main/display/cnc/fluidnc/components/`、`main/display/cnc/grbl/components/` 與 `main/display/cnc/grblhal/components/`）是一個**輕量可嵌入的元件（widget）**，顯示在操作畫面內部（狀態畫面、jog 畫面、探測畫面）。

| 面向 | `ConnectionStatusComponent` | `connectionStatusScreen` |
|--------|---------------------------|--------------------------|
| 類型 | 行內元件（圖示 + spinner） | 全螢幕模態視窗 |
| 用途 | 被動的狀態指示器 | 互動式診斷與操作中心 |
| 按鈕 | 無 —— 點擊會開啟此畫面 | 3 個自適應操作按鈕 |
| 導覽 | 點擊 → 開啟 `connection_status` 畫面 | 返回按鈕 → 回到 `return_screen` |
| 追蹤的狀態 | `transport_char_` + `server_char_` | `transport_char_` + `server_char_` |
| 顯示邏輯 | `compute_display_state()` | `computeDisplayChar()`（邏輯相同） |
| 驗證重試 | 不提供 | 完整的 PIN / 密碼重新輸入流程 |

當使用者點擊 `ConnectionStatusComponent` 圖示時，計時器會觸發 `createScreen(ESP3DScreenType::connection_status)`，並將父畫面設為 `return_screen`，從而叫出這個全螢幕檢視。

```mermaid
graph LR
    CSC["ConnectionStatusComponent\n（嵌入式元件）"] -- "點擊 → 計時器" --> SCREEN["connectionStatusScreen\n（此模組）"]
    SCREEN -- "返回按鈕" --> PARENT["父 CNC 畫面\nmain / status / jog"]
```

---

## 建置時功能防護

畫面會根據已啟用的傳輸功能有條件地編譯。只有啟用的功能才會貢獻程式碼：

| 前置處理器符號 | 對此畫面的影響 |
|---------------------|-----------------------|
| `ESP3D_WIFI_FEATURE` | 啟用 WiFi 傳輸按鈕、網路標籤（`WiFi: SSID`）、`esp_wifi_sta_get_ap_info()` |
| `ESP3D_BT_SERIAL_FEATURE` | 啟用 BT Classic 連線 / 中斷連線 / PIN 流程 |
| `ESP3D_BT_BLE_FEATURE` | 啟用 BLE 連線 / 中斷連線 / passkey 流程 |
| `ESP3D_SOCKET_CLIENT_FEATURE` | 啟用用於 TCP socket CNC 連線的中央按鈕 |
| `ESP3D_WS_CLIENT_SERVICE_FEATURE` | 啟用用於 WebSocket CNC 連線的中央按鈕 |
| `ESP3D_UART_EXT_FEATURE` | 啟用外部 UART 模組的連線 / 中斷連線 |
| `ESP3D_SOCKET_SERVER_FEATURE` | 新增 `socket_label_`，顯示本機 socket 伺服器狀態（僅限 WiFi STA） |

> **互斥**：`ESP3D_SOCKET_CLIENT_FEATURE` 與 `ESP3D_BT_SERIAL_FEATURE` / `ESP3D_BT_BLE_FEATURE` 在建置層級是互斥的，由 `cmake/sanity_check.cmake` 強制執行。中央按鈕的邏輯也反映了這點：BT 建置一律隱藏 Btn 1；WiFi + Socket 建置僅在目前的輸出用戶端為 IP 用戶端時才顯示它。完整的相容性矩陣請見 [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 關鍵設計決策與限制

### 背景任務不得存取 LVGL 物件

所有 `lv_obj_*` 呼叫（標籤文字、顏色、可見性、spinner）都只在訂閱回呼與按鈕放開回呼內部發生，而兩者都在 **LVGL 任務（核心 1）** 上執行。核心 0 上的傳輸任務只呼叫 `ESP3DValues::set_value()`，它會將更新放入執行緒安全的環形緩衝區，而不觸碰任何 LVGL 物件。這是本專案所有 UI 更新的必要模式 —— 請見 `CLAUDE.md` 中的 LVGL 限制章節。

### 導覽前先呼叫 `prepareForDestruction()`

任何會建立新畫面的程式碼路徑（按下返回、PIN 輸入畫面、WiFi 掃描重新導向）都必須先呼叫 `prepareForDestruction()`，或將其提供為 `prepare_current_screen_destruction` 回呼。這會在 LVGL 物件樹開始被拆解之前取消訂閱所有數值回呼，避免在切換延遲期間回呼在已部分銷毀的元件樹上觸發。

### `std::nothrow` 配置

`GenericScreen` 以 `new (std::nothrow)` 配置，以避免在 LVGL 環境中產生未捕捉的例外。LVGL 回呼中若有未捕捉的例外，會導致開發板重置。配置失敗時會記錄堆積（heap）診斷資訊，並讓函式提前返回，保留既有畫面不受影響。

### I4 圖示影像 —— 不重新著色

標題列中的 `status_s` 圖示使用 LVGL 9.2 的 I4（4 位元索引）影像格式。對索引影像套用带有 `LV_OPA_COVER` 的 `image_recolor` 會無聲地遺失像素 alpha，使圖示看不見。調色盤已預先烘焙為接近白色的像素，在所有標題列背景顏色都能正確算繪，不需要在執行階段重新著色。

### Spinner 一律放在 Flex 欄中

spinner 在畫面建立時只建立一次，並插入內容的 flex 欄中。它會根據 `computeDisplayChar() == 'T'` 以 `LV_OBJ_FLAG_HIDDEN` 顯示或隱藏。這樣可避免在每次狀態變更都會觸發的訂閱回呼內部產生 LVGL 物件建立與刪除的開銷。

### 依顏色區分的標籤（WiFi + Socket 模式）

在 WiFi + socket/WebSocket 建置中，網路標籤與裝置資訊標籤使用三層顏色編碼，並在每次狀態回呼時更新：

- **灰色**（`ESP3D_DISABLED_COLOR`）：WiFi 未關聯 —— 無法連上 CNC 主機。
- **橘色**（`ESP3D_INDICATOR_WARNING_COLOR`）：WiFi 已連線但 CNC 未連線。
- **正常文字**（`ESP3D_SCREEN_BACKGROUND_TEXT_COLOR`）：兩層都已連線。

---

## 相關文件

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) —— 畫面系統總覽、`GenericScreen` 基底類別、UIManager 畫面註冊表
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) —— 以計時器為基礎的畫面切換模式：`cleanup_timer`、`transition_timer`、`prepareForDestruction()` 防護
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) —— 完整的連線狀態通訊協定（`U`、`T`、`C`、`?`、`A`）、各傳輸方式共用的初始化順序
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) —— 用於驗證重試流程的 `inputScreen` PIN / 密碼輸入模態視窗
- [ui_components.md](ui_components.md) —— `VirtualButtonsComponent`、`GenericScreen` 及其他共用的 UI 建構區塊
- [values.md](values.md) —— `ESP3DValues` 可觀察儲存區、訂閱 API、執行緒安全模型
- [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) —— WiFi / BT / socket-client 互斥規則、資源預算
