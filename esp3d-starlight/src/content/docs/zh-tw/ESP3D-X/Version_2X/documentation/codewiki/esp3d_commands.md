---
title: "ESP3D 指令模組"
---

# ESP3D 指令模組

## 簡介

`esp3d_commands` 模組是 ESP3D 韌體的核心指令分派引擎。它實作了 `ESP3DCommands` 類別，負責偵測、解析、驗證、路由，並回應從任何傳輸通道收到的所有 `[ESPxxx]` 控制指令。

每一條通訊路徑 — Serial UART、Bluetooth SPP/BLE、USB Serial、TCP Socket、WebSocket — 都會把收到的文字導入了這個模組。當訊息中偵測到 `[ESPxxx]` 指令權杖時，模組便會接手：它會抽取參數、強制執行呼叫端的驗證層級、執行對應的處理方法，然後以純文字或 JSON 格式將回應分派回來源客戶端。

本模組也負責透過目前作用的傳輸通道，將非指令訊息轉發給 CNC 韌體，以及管理多段式回應串流（head / core / tail 訊息類型）。

---

## 架構總覽

```
                    ┌─────────────────────────────────┐
                    │     Communication Transports     │
                    │  Serial │ BT │ USB │ Socket │ WS │
                    └──────────────┬──────────────────┘
                                   │ ESP3DMessage
                                   ▼
                    ┌──────────────────────────────────┐
                    │         ESP3DCommands            │
                    │  process() → is_esp_command()    │
                    │  → execute_internal_command()    │
                    └───┬──────────────────────────────┘
                        │
            ┌───────────┼──────────────────────────────┐
            ▼           ▼                              ▼
  ESP3DAuthentication  ESP3DSettings            ESP3DValues
  (auth gate)          (NVS read/write)         (runtime events)
            │
            ▼
    ┌──────────────────────────────────────────────────┐
    │               Command Handlers                   │
    │  System │ Network │ Files │ Display │ Auth │ …   │
    └──────────────────────────────────────────────────┘
            │
            ▼  dispatch() / dispatchAnswer()
                    ┌───────────────────┐
                    │  Target Transport │
                    └───────────────────┘
```

---

## 模組位置

| 項目 | 路徑 |
|---|---|
| 類別宣告 | `main/core/includes/esp3d_commands.h` |
| 指令實作 | `main/core/commands/esp*.cpp` |
| 模組樹群組 | `Core_Platform_&_Infrastructure` → `esp3d_commands` |

---

## 主要資料型別

### `ESP3DMessage`

通用訊息容器，流經每一種傳輸層以及本模組。

```cpp
struct ESP3DMessage {
    uint8_t              *data;                    // Raw payload bytes
    size_t                size;                    // Payload size
    ESP3DClientType       origin;                  // Sending client type
    ESP3DClientType       target;                  // Receiving client type
    ESP3DAuthenticationLevel authentication_level; // guest / user / admin
    ESP3DRequest          request_id;              // Response routing key
    ESP3DMessageType      type;                    // head | core | tail
    ESP3DMessagePriority  priority;                // normal (back) | high (front)
};
```

`ESP3DMessageType` 可驅動多分段串流：單一邏輯回應會被拆成 `head`（起始分段）、零或多個 `core` 分段（內文項目），以及 `tail`（含摘要的結尾分段）。這樣可避免為目錄清單或設定傾印配置大型堆積記憶體。

### `ESP3DCommands`（公開 API 摘要）

```cpp
class ESP3DCommands {
public:
    // Command detection and dispatch
    bool is_esp_command(uint8_t *sbuf, size_t len);
    void process(ESP3DMessage *msg);
    void execute_internal_command(int cmd, int cmd_params_pos, ESP3DMessage *msg);

    // Structured response helpers
    bool dispatchAnswer(ESP3DMessage *msg, uint cmdid, bool json,
                        bool hasError, const char *answerMsg);
    bool dispatchIdValue(bool json, const char *Id, const char *value,
                         ESP3DClientType target, ESP3DRequest requestId,
                         bool isFirst = false);
    bool dispatchKeyValue(bool json, const char *key, const char *value,
                          ESP3DClientType target, ESP3DRequest requestId,
                          bool nested = false, bool isFirst = false);
    bool dispatchSetting(bool json, const char *filter,
                         ESP3DSettingIndex index, const char *help,
                         const char **optionValues, const char **optionLabels,
                         uint32_t maxsize, uint32_t minsize, uint32_t minsize2,
                         uint8_t precision, const char *unit, bool needRestart,
                         ESP3DClientType target, ESP3DRequest requestId,
                         bool isFirst = false);
    bool dispatchAuthenticationError(ESP3DMessage *msg, uint cmdid, bool json);

    // Command channels without a session record (UART0 console, USB CDC
    // device): pwd= handling and guest refusal per line (AUTHENTICATION builds)
    bool checkCommandChannelLine(ESP3DAuthenticationLevel &level,
                                 const uint8_t *msg, size_t size);

    // FACTORY builds: point the next boot to the factory partition
    bool rebootToFactory();

    // Low-level dispatch overloads
    bool dispatch(ESP3DMessage *msg);
    bool dispatch(ESP3DMessage *msg, const char *sbuf);
    bool dispatch(ESP3DMessage *msg, uint8_t *sbuf, size_t len);
    bool dispatch(const char *sbuf, ESP3DClientType target,
                  ESP3DRequest requestId,
                  ESP3DMessageType type = ESP3DMessageType::head,
                  ESP3DClientType origin = ESP3DClientType::command,
                  ESP3DAuthenticationLevel authentication_level =
                      ESP3DAuthenticationLevel::guest);

    // Parameter extraction
    const char *get_param(ESP3DMessage *msg, uint start,
                          const char *label, bool *found = nullptr);
    const char *get_clean_param(ESP3DMessage *msg, uint start);
    bool        hasTag(ESP3DMessage *msg, uint start, const char *label);
    bool        has_param(ESP3DMessage *msg, uint start);

    // Output client management
    ESP3DClientType getOutputClient(bool fromSettings = false);
    void            setOutputClient(ESP3DClientType output_client);
    bool            canSendData();
    void            flush();
};
```

---

## 指令處理流程

```
Transport RX task
      │
      │  ESP3DMessage (raw bytes from wire)
      ▼
ESP3DCommands::process(msg)
      │
      ├── is_esp_command() ─── No ──► forward to CNC transport (GCode path)
      │
      └── Yes: extract cmd number + params_pos
                │
                ▼
      execute_internal_command(cmd, params_pos, msg)
                │
                ├── [ESP3D_AUTHENTICATION_FEATURE]
                │   check msg->authentication_level
                │   insufficient? ──► dispatchAuthenticationError()
                │
                └── route to ESPxxx(cmd_params_pos, msg)
                            │
                            ├── get_param() / hasTag() / get_clean_param()
                            ├── business logic (FS, settings, network…)
                            │
                            ├── dispatch(msg, head_payload)       [type=head]
                            ├── dispatch(newMsg, entry_payload)   [type=core] ×N
                            └── dispatch(newMsg, tail_payload)    [type=tail]
                                        │
                                        ▼
                               Target client TX queue
```

---

## 回應格式

每個處理程式都會辨識指令參數中選擇性的 `json` 標籤。沒有這個標籤時,輸出為可供人閱讀的文字;加上 `json` 時,輸出為與 WebUI 相容的結構化 JSON。

**純文字範例(ESP720 目錄清單):**
```
Directory on Flash : /
[config]
boot.txt            2024-01-15 10:23:01   512 B
Files: 1, Dirs: 1
Total: 1.00 MB, Used: 24.00 KB, Available: 1.00 MB
```

**JSON 範例（ESP720 目錄清單）：**
```json
{
  "cmd": "720",
  "status": "ok",
  "data": {
    "path": "/",
    "files": [
      {"name": "config", "size": "-1"},
      {"name": "boot.txt", "size": "512 B", "time": "2024-01-15 10:23:01"}
    ],
    "total": "1.00 MB",
    "used": "24.00 KB",
    "occupation": "2"
  }
}
```

---

## 驗證模型

所有命令在執行前都會檢查 `msg->authentication_level`。此模型分為三個層級：

| 層級 | 符號 | 存取權限 |
|---|---|---|
| 無驗證 | `guest` | 僅限唯讀的公開命令 |
| 一般使用者 | `user` | 多數讀取命令＋部分寫入命令 |
| 系統管理員 | `admin` | 所有命令，包含寫入設定 |

當存取被拒絕時，`dispatchAuthenticationError()` 會傳送一個結構化的錯誤訊息，而不會洩漏系統狀態。每個處理函式所使用的標準防護模式如下：

```cpp
#if ESP3D_AUTHENTICATION_FEATURE
if (msg->authentication_level == ESP3DAuthenticationLevel::guest) {
    dispatchAuthenticationError(msg, COMMAND_ID, json);
    return;
}
#endif
```

各傳輸方式如何指派權限等級：[connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)、[authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md)。在指令通道（telnet、`/wsdata`、USB CDC 裝置、UART0 主控台）上，權限等級會在**每一行**檢查：guest 行會被拒絕，除非它是 ESP 指令；密碼錯誤則降為 guest。Telnet 與 `/wsdata` 工作階段會在 `[ESP510]` 的 `STREAM=` 閒置逾時後失效（0 = 無，預設值）；USB CDC 裝置與 UART0 主控台沒有工作階段記錄，並透過 `checkCommandChannelLine()` 維持其自身的等級。`DISABLE_SERIAL_AUTHENTICATION`（預設為 ON）會將 `admin` 授予每一行序列類型的行，同時也在 USB CDC 裝置通道上關閉驗證（實體存取視為可信）。`[ESP500]LOGOUT` 會關閉工作階段。請參閱 [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)。

---

## 指令參考

指令依功能領域分組。每個群組是透過 `CMakeLists.txt` 中定義的 CMake 功能旗標來編入或排除，並由 `cmake/features.cmake` 轉換為 C 前置處理器巨集定義。互斥關係則在 `cmake/sanity_check.cmake` 中強制執行。

下方的說明與守衛條件取自各處理函式的標頭註解（`main/core/commands/espNNN.cpp`），以及 `ESP3DCommands::execute_internal_command()` 中其 `case` 周圍的 `#if` 區塊。功能名稱會去掉 `ESP3D_` 前綴與 `_FEATURE` 後綴。

### 系統指令

| 指令 | 守衛條件 | 說明 |
|---|---|---|
| `[ESP0]` | — | 說明：列出所有指令，或 `[ESP0]<command>` 取得單一指令的說明 |
| `[ESP290]` | `DISPLAY` | 延遲／暫停（ms） |
| `[ESP400]` | — | 取得所有 ESP3D 設定（JSON，admin） |
| `[ESP401]` | — | 設定單一項目：`P=<position> T=<type> V=<value>` |
| `[ESP402]` | `SD_CARD` + `UPDATE` | 取得／設定「開機時檢查更新」（ON / OFF） |
| `[ESP420]` | — | 目前狀態，含「NVS 使用量」（`used / total entries (free, namespaces)`，預設 NVS 分割區；當剩餘空間約剩一頁時即為滿，126 個項目）；`debug` 會加上診斷資訊（堆積、`dbg:reset_reason`、建置變體…） |
| `[ESP421]` | `DISPLAY` | LVGL 內部記憶體池統計（total / used / peak / free） |
| `[ESP444]` | — | `RESET`（設定）、`RESTART`、`FACTORY`（開機進入出廠程式，`FACTORY` 建置版本；otadata 備份與 PiBot 自訂開機載入程式共用） |
| `[ESP800]` | — | 韌體／目標資訊；也會接收來自 WebUI 的 `time=`、`version=`、`setup=` |

### 無線與網路

| 指令 | 守衛條件 | 說明 |
|---|---|---|
| `[ESP100]` | `WIFI` 或 BT | 取得／設定 STA SSID，或 BT 裝置名稱（`WIFI=` / `BTSERIAL=` / `BTBLE=`） |
| `[ESP101]` | `WIFI` 或 BT | 設定 STA 密碼，或 BT 密碼（`WIFI=` / `BTSERIAL=` / `BTBLE=`） |
| `[ESP102]` | `WIFI` | STA IP 模式（DHCP / STATIC） |
| `[ESP103]` | `WIFI` | STA 靜態 IP / 子網遮罩 / 閘道 / DNS |
| `[ESP104]` | `WIFI` | 開機時的 STA 備援模式：`BT`、`WIFI-SETUP`（原為 `CONFIG`）、`OFF`、`STA` |
| `[ESP105]` / `[ESP106]` | `WIFI` | AP SSID / AP 密碼 |
| `[ESP107]` / `[ESP108]` | `WIFI` | AP IP / AP 頻道 |
| `[ESP109]` | `WIFI` | 從 setup 備援模式重新加入 STA（ON / OFF）：當沒有任何站台使用 setup AP 時，網路工作每 2 分鐘搜尋一次 STA SSID |
| `[ESP110]` | — | 開機時的無線模式：`BT`、`WIFI-SETUP`（原為 `CONFIG`）、`STA`、`AP`、`OFF`。儲存至 NVS 並由網路工作非同步套用：`ok` 表示已接受，請以 `[ESP111]` 或連線狀態畫面確認 |
| `[ESP111]` | `WIFI` | 目前 IP（`ALL` 為詳細資訊） |
| `[ESP112]` | — | 主機名稱 |
| `[ESP114]` | — | 開機時的無線狀態（ON / OFF） |
| `[ESP115]` | — | 立即的網路狀態（ON / OFF），與 `[ESP110]` 一樣非同步套用 |
| `[ESP410]` | `WIFI` 或 BT | 掃描：WiFi AP 或 BT 裝置（`WIFI` / `BTSERIAL` / `BTBLE`） |

### Web 服務

| 指令 | 守衛 | 說明 |
|---|---|---|
| `[ESP120]` / `[ESP121]` | `HTTP` | HTTP 狀態／連接埠（`HTTP=`／`HTTPS=` 連接埠） |
| `[ESP160]` | `HTTP` + `WS_SERVER_SERVICE` | WebSocket 伺服器狀態：ON／OFF／CLOSE |
| `[ESP190]` | `HTTP` + `WEBDAV_SERVICES` | WebDAV 狀態 |

### CNC-over-IP 傳輸

| 指令 | 守衛 | 說明 |
|---|---|---|
| `[ESP130]` / `[ESP131]` | `SOCKET_SERVER` | Socket（telnet）伺服器狀態／連接埠 |
| `[ESP132]` / `[ESP133]` | `SOCKET_CLIENT` 或 `WS_CLIENT_SERVICE` | 用戶端目標位址（IP 或主機名稱）／連接埠 |
| `[ESP134]` | `SOCKET_CLIENT` 或 `WS_CLIENT_SERVICE` | CNC-over-IP 用戶端狀態（ON／OFF），與 `[ESP130]` 對稱 |
| `[ESP135]` | `WS_CLIENT_SERVICE` | WebSocket 用戶端子通訊協定（0 無、1 webui-v3、2 esp3d-v1、3 arduino） |
| `[ESP455]` | `IP_CNC_CLIENT` + `MDNS` | 透過 mDNS 探索 CNC-over-IP 服務（`_telnet._tcp`、`_ws._tcp`） |

傳輸生命週期模型請參見 [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)。

### 時間 `[TIMESTAMP]`

| 指令 | 說明 |
|---|---|
| `[ESP140]` | 同步／設定／取得時間：NTP 伺服器 `srv1..3`、時區、`sync` |

### 相機 `[HTTP + CAMERA]`

| 指令 | 說明 |
|---|---|
| `[ESP170]` | 設定相機參數／列出所有數值 |
| `[ESP171]` | 將畫面儲存至某個路徑／檔案名稱 |

#### ESP171 — 相機快照

```
[ESP171] path=<target_path> filename=<target_filename> pwd=<password>
```

- 兩個參數皆為選填。預設值：path = 今日日期（`YYYY-MM-DD`）、filename = Unix 時間戳記 + `.jpg`。
- 日期以 `localtime_r()` 推算 —— 需要 `ESP3D_TIMESTAMP_FEATURE` 或有效的系統時鐘。
- 若 `esp3d_camera.started()` 傳回 false，則失敗並回傳 `"No camera initialized"`。
- 實際的影像擷取委派給 `esp3d_camera.handle_snap()`。
- 最低權限：`user`。

### SD 卡 `[SD_CARD]`

| 指令 | 啟用條件 | 說明 |
|---|---|---|
| `[ESP200]` | — | SD 卡狀態；`RELEASE`、`REFRESH` |
| `[ESP202]` | `SD_INTERFACE_TYPE == 0`（SPI） | SD 速度係數（1 2 4 6 8 16 32） |

### 感測器 `[SENSOR]`

| 指令 | 說明 |
|---|---|
| `[ESP210]` | 感測器類型、取樣間隔與目前數值 |

### 顯示／使用者介面 `[DISPLAY]`

| 指令 | 啟用條件 | 說明 |
|---|---|---|
| `[ESP214]` | `HAS_STATUS_BAR` | 將文字寫入螢幕狀態列 |
| `[ESP216]` | `SNAPSHOT` | 螢幕快照：`SNAP [name=<file>]`（`/screenshots/<file>.raw`，否則為 `/snapshot<millis>.raw`） |
| `[ESP250]` | `BUZZER` | 播放音效：`F=<frequency> D=<duration>` |
| `[ESP270]` | `BRIGHTNESS_CONTROL` | 亮度（0–100） |
| `[ESP280]` | — | 方向（0 / 90 / 180 / 270） |
| `[ESP281]` | — | 主題（1..THEME_COUNT） |
| `[ESP460]` | — | 使用者介面語言；`DUMP` 會輸出翻譯包範本（所有標籤） |

### Lua `[LUA_INTERPRETER]`

| 指令 | 說明 |
|---|---|
| `[ESP300]` | 非同步執行 Lua 腳本（管理員） |
| `[ESP301]` | 腳本狀態；`action=PAUSE` / `RESUME` / `ABORT` |

### 探索 `[MDNS]`

| 指令 | 說明 |
|---|---|
| `[ESP450]` | 列出網路上找到的 ESP3D 裝置 |

### 驗證 `[AUTHENTICATION]`

| 指令 | 說明 |
|---|---|
| `[ESP500]` | 驗證狀態／登入（`pwd=`）；`[ESP500]LOGOUT` 關閉工作階段 |
| `[ESP510]` | 工作階段閒置逾時（分鐘，0–255，0 = 不過期）：`HTTP=`（網頁工作階段）與 `STREAM=`（telnet、`/wsdata`） |
| `[ESP550]` | 變更管理員密碼 |
| `[ESP555]` | 變更使用者密碼 |

### 通知 `[NOTIFICATIONS]`

| 指令 | 說明 |
|---|---|
| `[ESP600]` | 發送通知 |
| `[ESP610]` | 通知設定：`type=` NONE / PUSHOVER / EMAIL / IFTTT / WHATSAPP / HOMEASSISTANT、權杖、各項設定 |

### 檔案與串流

| 指令 | 啟用條件 | 說明 |
|---|---|---|
| `[ESP700]` | — | 讀取／串流／處理檔案（gcode 主機串流） |
| `[ESP701]` | — | 查詢並控制 `[ESP700]` 串流：`action=PAUSE` / `RESUME` / `ABORT` / `ABORT_ALL` |
| `[ESP702]` | — | 串流被暫停／停止／恢復時所執行的腳本 |
| `[ESP710]` | — | 格式化 Flash 檔案系統（`FORMATFS`） |
| `[ESP720]` | — | **列出 Flash 檔案系統** |
| `[ESP730]` | — | 對 Flash 檔案系統執行動作（`<Action>=<path>`） |
| `[ESP740]` | `SD_CARD` | **列出 SD 檔案系統** |
| `[ESP750]` | `SD_CARD` | 對 SD 檔案系統執行動作 |
| `[ESP780]` | — | **列出全域檔案系統** |
| `[ESP790]` | — | 對全域檔案系統執行動作 |

#### ESP720 — Flash 檔案系統清單

```
[ESP720] <path> json=<no> pwd=<password>
```

- 預設路徑：`/`（flash 分割區的根目錄）。
- 需要 `flashFs.accessFS()`——若其他任務持有 mutex，就會被封鎖。
- 兩趟式 `readdir` 迴圈：先輸出目錄，再輸出檔案。
- 回報內容：檔案數量、目錄數量、總容量／已使用／可用空間。
- 當啟用 `ESP3D_TIMESTAMP_FEATURE` 時，可選擇性地輸出各檔案的時間戳記。
- 回應以 `head` → N × `core` → `tail` 的方式串流輸出，避免單一次的大型記憶體配置。
- 空間數值由 `esp3d_string::formatBytes()` 格式化。

#### ESP740 — SD 檔案系統清單

```
[ESP740] <path> json=<no> pwd=<password>
```

- 與 ESP720 相同的兩遍串流模式，使用 `sd.accessFS()` / `sd.readdir()`。
- 空間以 `uint64_t` 回報（SD 卡可能超過 4 GB）。
- 不同的錯誤字串：當 `sd.getState() == ESP3DSdState::busy` 時為 `"SD busy"`，否則為 `"No SD"`。

#### ESP780 — 全域檔案系統清單

```
[ESP780] <path> json=<no> pwd=<password>
```

- 操作 `ESP3DGlobalFileSystem`——統一的 VFS,會依掛載前置路徑將路徑導向 Flash 或 SD。
- 使用具路徑感知能力的鎖:`globalFs.accessFS(path)` / `globalFs.releaseFS(path)`。
- 輸出格式與 ESP720/ESP740 相同;空間查詢會帶入路徑,以便依各掛載點分別解析。
- 失敗時的錯誤字串:`"Filesystem not available"`。

### 序列埠、USB 與輸出用戶端

| 指令 | 守衛 | 說明 |
|---|---|---|
| `[ESP900]` | `SERIAL` | 序列通訊狀態:ENABLE / DISABLE |
| `[ESP901]` | — | 序列鮑率(UART0;`UART0=` 為明確指定) |
| `[ESP902]` | `USB_SERIAL` | USB 序列埠(OTG host)鮑率 |
| `[ESP935]` | `USB_CDC_DEVICE` | 原生 USB CDC 裝置用戶端:ENABLE / DISABLE(下次開機時生效)/ CLOSE(停止動作,直到開機或 ENABLE 為止) |
| `[ESP950]` | BT、USB 序列埠、socket… | 預設輸出用戶端:`SERIAL`、`USB-OTG`(原為 `USB`,仍可使用)、`USB-CDC`、`BTSERIAL`、`BTBLE`、`SOCKET`、`WSOCK`、`UARTEXT` |

### 聲音 `[BUZZER]`

| 指令 | 說明 |
|---|---|
| `[ESP910]` | 聲音狀態:ENABLE / DISABLE |

---

## 目錄列表 — 串流資料流程

ESP720、ESP740 與 ESP780 共用相同的內部模式。以下以 ESP720 為例,說明其標準流程:

```
ESP720 called
      │
      ▼
flashFs.accessFS() ─── fail ──► dispatchAnswer(error)
      │
      ▼
flashFs.opendir(path) ── fail ──► dispatchAnswer("Cannot open")
      │
      ▼
dispatch(msg, head)
    "Directory on Flash : /\n"  or  JSON header with path
      │
      ▼
flashFs.getSpaceInfo()
      │
      ▼
readdir pass 1 — directories only
  for each DT_DIR entry:
      dispatch(newMsg, core)
          "[dirname]\n"  or  JSON dir object  {"name":"…","size":"-1"}
      │
      ▼
flashFs.rewinddir()
      │
      ▼
readdir pass 2 — files only
  for each non-DT_DIR entry:
      flashFs.stat()   ← size + mtime
      dispatch(newMsg, core)
          "name  date  size\n"  or  JSON file object
      │
      ▼
dispatch(newMsg, tail)
    totals + space summary  or  JSON closing with total/used/occupation
      │
      ▼
flashFs.closedir()
flashFs.releaseFS()
```

---

## 以傳輸通道區分的命令狀態

本模組會保留 `_lastESP3DCmdOrigin`（型別為 `ESP3DClientType`），用以追蹤是哪一個傳輸通道送出了最近一則 `[ESPxxx]` 命令。如此可避免某個傳輸通道（例如 Serial）送來的結尾換行，因為另一個傳輸通道（例如 BT）剛完成命令而被吞掉。

每個傳輸通道的 RX 處理函式都在單一專屬任務中執行，因此以來源為鍵的狀態可消除跨傳輸通道交錯的問題。此列舉型別為位元組大小，因此不需明確的鎖就不會發生讀寫撕裂。

---

## 訊息優先權

由手持介面 UI（LVGL 任務）注入的命令使用 `ESP3DMessagePriority::high`，並透過 `addFrontTxData()` 置於 TX 佇列的最前面。來自遠端終端機的命令則使用一般優先權，並以 `addTxData()` 附加到佇列末端。

完整的優先權模型請見 [esp3d_message_priority_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md)。

---

## 元件相依性

| 相依項目 | 用途 |
|---|---|
| `ESP3DClient` / `ESP3DMessage`（`esp3d_core.md`） | 基礎訊息佇列管理、`copyMsgInfos()`、`newMsg()` |
| `ESP3DAuthentication` | 等級強制執行、工作階段權杖 |
| `ESP3DSettings`（`esp3d_core.md`） | ESP400/ESP401 與各命令專屬設定的 NVS 後端設定讀寫 |
| `ESP3DValues`（`values.md`） | 發布可供 UI 觀察的執行期數值更新 |
| `ESP3DFlash` | 內部 Flash 檔案系統操作（ESP700–ESP730） |
| `ESP3DSD` | SD 卡檔案系統操作（ESP740、ESP750） |
| `ESP3DGlobalFileSystem` | 統一 VFS（ESP780、ESP790） |
| `esp3d_camera` | 相機快照（ESP171） |
| `ESP3DSound`（`esp3d_sound`、[buzzer.md](buzzer.md)） | 聲音播放與啟用狀態（ESP250、ESP910） |
| `UIManager` / LVGL | 狀態列、主題、語言（ESP214、ESP280、ESP281） |
| `ESP3DmDNS` | 服務探索（ESP450、ESP455） |
| `ESP3DNotificationsService` | 推播通知（ESP600、ESP610） |
| `TimeService` | NTP 同步、時間戳記（ESP140、檔案清單） |
| `EspLuaEngine`（`lua_engine.md`） | Lua 腳本執行（ESP300、ESP301） |
| `esp3d_log` | 所有處理函式中使用的 `esp3d_log()` / `esp3d_log_e()` |

---

## 功能旗標參考

| C 前置處理器巨集 | 啟用的命令 |
|---|---|
| `ESP3D_WIFI_FEATURE` | ESP100–109、ESP111、ESP410（ESP110、ESP112、ESP114、ESP115 一律會編入） |
| `ESP3D_BT_SERIAL_FEATURE` 或 `ESP3D_BT_BLE_FEATURE` | ESP100、ESP101、ESP410、ESP950 |
| `ESP3D_HTTP_FEATURE` | ESP120、ESP121、ESP160、ESP170、ESP171、ESP190 |
| `ESP3D_SOCKET_SERVER_FEATURE` | ESP130、ESP131 |
| `ESP3D_SOCKET_CLIENT_FEATURE` 或 `ESP3D_WS_CLIENT_SERVICE_FEATURE` | ESP132–134 |
| `ESP3D_WS_CLIENT_SERVICE_FEATURE` | ESP135 |
| `ESP3D_TIMESTAMP_FEATURE` | ESP140；ESP720/ESP740/ESP780 中的檔案時間戳記 |
| `ESP3D_CAMERA_FEATURE` | ESP170、ESP171 |
| `ESP3D_WEBDAV_SERVICES_FEATURE` | ESP190 |
| `ESP3D_SD_CARD_FEATURE` | ESP200、ESP202、ESP402、ESP740、ESP750 |
| `ESP3D_SENSOR_FEATURE` | ESP210 |
| `ESP3D_DISPLAY_FEATURE` | ESP214、ESP216、ESP250、ESP270、ESP280、ESP281、ESP290、ESP421、ESP460 |
| `ESP3D_HAS_STATUS_BAR` | ESP214 |
| `ESP3D_SNAPSHOT_FEATURE` | ESP216 |
| `ESP3D_BUZZER_FEATURE` | ESP250、ESP910 |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | ESP270 |
| `ESP3D_AUTHENTICATION_FEATURE` | ESP500、ESP510、ESP550、ESP555；所有處理函式中的驗證防護 |
| `ESP3D_NOTIFICATIONS_FEATURE` | ESP600、ESP610 |
| `ESP3D_USB_SERIAL_FEATURE` | ESP902、ESP950 |
| `ESP3D_USB_CDC_DEVICE_FEATURE` | ESP935；ESP950 的 `USB-CDC` 值 |
| `ESP3D_SERIAL_FEATURE` | ESP900 |
| `ESP3D_UPDATE_FEATURE` + `ESP3D_SD_CARD_FEATURE` | ESP402 |
| `ESP3D_MDNS_FEATURE` | ESP450 |
| `ESP3D_IP_CNC_CLIENT_FEATURE` + `ESP3D_MDNS_FEATURE` | ESP455 |
| `ESP3D_LUA_INTERPRETER_FEATURE` | ESP300、ESP301 |
| `ESP3D_FACTORY_FEATURE` | ESP444 的 `FACTORY` 值（`rebootToFactory()`） |
| `SD_INTERFACE_TYPE == 0` | ESP202 |
| `ESP3D_UART_EXT_FEATURE` | ESP950 |

建置限制規則會在 `cmake/sanity_check.cmake` 中強制執行——例如 `SOCKET_CLIENT_SERVICE` 與 `WEBUI_SERVER` 為互斥。完整的 SKU × 功能矩陣請見 `docs/features/feature_resource_matrix.md` 與 `docs/features/features.md`。

---

## 相關文件

| 文件 | 內容 |
|---|---|
| [esp3d_core.md](esp3d_core.md) | `ESP3DClient`、`ESP3DMessage`、`ESP3DSettings`、`ESP3DX`——本模組所建立於其上的核心平台型別 |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 傳輸通道生命週期、狀態碼、各傳輸通道的驗證等級指派 |
| [esp3d_message_priority_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | 高優先權與一般命令佇列的細節 |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | 命令處理程式如何轉送非 ESP 訊息（GCode） |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | 與命令分派並行執行的 GCode 串流狀態機 |
| [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) | ESP740/ESP750 所使用的 SD 存取鎖 |
| [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) | WebSocket 命令框架與本模組所發出的 JSON 通訊協定 |
| [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) | 完整的驗證服務生命週期 |
