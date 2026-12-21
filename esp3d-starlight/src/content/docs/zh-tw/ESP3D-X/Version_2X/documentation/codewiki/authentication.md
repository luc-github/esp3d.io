---
title: "驗證模組"
---

# 驗證模組

`main/modules/authentication/` 的參考文件。內容涵蓋資料
結構、完整的 `ESP3DAuthenticationService` API、工作階段機制、NVS
設定以及整合點。關於服務生命週期、由
`ESP3DNetworkServices` 進行協調，以及各服務的防衛性清除，請見
[authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md)。

---

## 建置期功能旗標

```cmake
# CMakeLists.txt
option(ESP3D_AUTHENTICATION_FEATURE ...)
```

| `ESP3D_AUTHENTICATION_FEATURE` | 效果 |
|---|---|
| **ON** | 完整的型工作階段驗證已啟用。密碼與逾時值會從 NVS 載入。所有工作階段管理 API 都會編譯進去。 |
| **OFF** | 每個驗證檢查都無條件回傳 `ESP3DAuthenticationLevel::admin`。沒有工作階段、沒有 mutex、沒有 NVS 讀取。零執行期額外開銷。 |

整個模組以及每個命令處理函式（`esp0.cpp`、`esp550.cpp`、`esp555.cpp`、
`esp510.cpp`……）都會以 `#if ESP3D_AUTHENTICATION_FEATURE` 檢查此旗標。

---

## 驗證等級

定義於 `main/modules/authentication/esp3d_authentication_types.h`：

```cpp
enum class ESP3DAuthenticationLevel : uint8_t {
  guest,            // unauthenticated / unknown
  user,             // logged in as the user account
  admin,            // logged in as the admin account
  not_authenticated,
};
```

命令處理函式會隱含地使用 `guest < user < admin` 的順序——
需要 `admin` 的命令會拒絕任何低於它的等級。

當 `ESP3D_AUTHENTICATION_FEATURE` 為 **OFF** 時，`getAuthenticatedLevel()`
無論傳入任何密碼參數都一律回傳 `admin`，因此所有命令
都可以在無憑證的情況下存取。

---

## 資料結構

### `ESP3DAuthenticationRecord`

定義於 `main/modules/authentication/esp3d_authentication_records.h`。
僅在 `ESP3D_AUTHENTICATION_FEATURE` 為 ON 時作用。

```cpp
struct ESP3DAuthenticationRecord {
  ESP3DAuthenticationLevel level;   // granted level for this session
  int socket_id;                    // underlying socket fd (-1 = any)
  ESP3DClientType client_type;      // which service owns this session
  char session_id[25];              // 24-char hex string + NUL
  int64_t last_time;                // esp3d_hal::millis() at record creation
};
```

**`client_type`** 用來區共用同一清單中、來自不同傳輸方式的
工作階段。目前使用的值如下：

| `ESP3DClientType` | 建立該記錄的服務 |
|---|---|
| `webui` | HTTP 登入處理函式（`esp3d_login.cpp`）、cookie `ESP3D_SESSIONID` |
| `webui_websocket` | WebSocket `/ws` 端點（`esp3dWsWebUiService`） |
| `websocket_server` | WebSocket `/wsdata` 端點（`esp3dWsServerDataService`） |
| `socket_server` | Telnet／原始 socket 伺服器（`esp3d_socket_server.cpp`） |

**`last_time`** 在建立記錄時設為 `esp3d_hal::millis()`，並在使用者活動時
更新，因此兩種逾時都是**閒置**逾時：HTTP 服務在每次通過驗證的請求時更新它
（以及 `/ws` 上的 WebUI `PING`），串流用戶端則透過 `touchRecord()` 在每收到一行或一個訊框時更新。

**記憶體成本**：每筆記錄約 50 位元組（固定大小的結構體，各欄位不做堆積
配置）。在 `MAX_SESSION_RECORDS = 10` 時，工作階段清單最多消耗
約 500 位元組的堆積記憶體（含 `std::list` 節點額外開銷）——即使在最糟的
藍牙組態下（可用堆積約 10 KB）也可以接受。

---

## `ESP3DAuthenticationService`

在 `esp3d_authentication.h` 中以 `extern` 宣告的單例：

```cpp
extern ESP3DAuthenticationService esp3dAuthenthicationService;
```

該實體定義於 `esp3d_authentication.cpp`。不要建立
其他實體——mutex、工作階段清單與密碼都是
實體區域的。

### 生命週期 API

| 方法 | 作用 |
|---|---|
| `begin()` | 從 NVS 讀取 `_admin_pwd`、`_user_pwd`、`_session_timeout` 與 `_stream_session_timeout`（a14）。**不會**更動 `_sessions`。 |
| `handle()` | 呼叫 `purgeExpiredSessions()`。每次迴圈 tick 都由 `ESP3DNetworkServices::handle()` 呼叫。 |
| `end()` | 清除密碼並呼叫 `clearAllSessions()`。 |

只有 `ESP3DNetworkServices` 會呼叫這些方法——HTTP、WebSocket 與 socket 伺服器
都不會直接呼叫。完整的協調順序請見
[authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md)。

### 密碼驗證

```cpp
ESP3DAuthenticationLevel getAuthenticatedLevel(const char *pwd = nullptr);
bool isAdmin(const char *pwd);
bool isUser(const char *pwd);
```

`getAuthenticatedLevel()` 先檢查 admin，再檢查 user，若兩者都不符合則回傳
`guest`。`isAdmin()` 與 `isUser()` 在參數為
`nullptr` 時都回傳 `false`。此功能為 OFF 時，它們一律回傳 `true` / `admin`。

密碼以 `std::string::operator==` 比較——與 NVS 中儲存的值進行
精確、區分大小寫的二進位比對。

### 工作階段 ID 產生

```cpp
const char *create_session_id(struct sockaddr_storage source_addr,
                               int socketId);
```

由**硬體 RNG 的 12 位元組**（`esp_fill_random()`，96 個隨機位元）產生
24 字元的大寫十六進位字串。自 a14 起不再摻入任何可預測的內容：不使用
`millis()`、IP 或 socket（舊版 ID 是將 8 個隨機位元組與 4 位元組的 `millis()` 混合）。長度維持 24，
因為 cookie 解析器、`clearSession()` 與 `/ws` 交握都會檢查此長度。只要 WiFi 或藍牙開啟，`esp_random()`
就是真正的 RNG，而能建立網路工作階段時這兩者必定已開啟。

結果會寫入一個 `static char[25]` 緩衝區——**非執行緒安全且
不可重入**。呼叫端必須在任何其他呼叫之前先複製回傳的指標。
`source_addr` 與 `socketId` 參數僅為 API 相容性而保留，
並未使用。

### 工作階段管理 API

當 `ESP3D_AUTHENTICATION_FEATURE` 為 OFF 時，所有方法都是空操作
或回傳安全的預設值。

#### 建立

```cpp
bool createRecord(const char *sessionId, int socketId,
                  ESP3DAuthenticationLevel level,
                  ESP3DClientType client_type);
```

若 `sessionId` 為 null、空字串或超過 24 字元則回傳 `false`。
取得 `_sessions_mutex` 後：

1. 呼叫 `purgeExpiredSessions_nolock()`，在插入前先縮減清單。
2. 若 `_sessions.size() >= MAX_SESSION_RECORDS`（10），則在所有用戶端類型中
   淘汰 `last_time` 最小的記錄。
3. 將新記錄推入 `_sessions` 的尾端。

#### 讀取

```cpp
ESP3DAuthenticationRecord *getRecord(const char *sessionId);
ESP3DAuthenticationRecord *getRecord(int socketId,
                                     ESP3DClientType client_type);
```

兩者都回傳指向前清單內部的原始指標，未命中時回傳 `NULL`。只有在
沒有並行的 `clearSession()` 或 `clearAllSessions()` 執行時，該指標才有效。
請在同一個請求處理函式的作用域內立即使用。
`getRecord(-1, client_type)` 在 `socketId == -1` 時會比對任何 socket。

#### 更新

```cpp
bool updateRecord(int socketId, ESP3DClientType client_type,
                  ESP3DAuthenticationLevel newlevel);
```

更新第一筆符合記錄的 `level` 欄位。若找不到符合的
記錄則回傳 `false`。

#### 清除——單一工作階段

```cpp
bool clearSession(const char *sessionId);
bool clearSession(int socketId, ESP3DClientType client_type);
```

`clearSession(sessionId)` 要求必須正好是 24 字元的字串，否則回傳
`false`。`clearSession(socketId, client_type)` 會移除符合該配對的**所有**
記錄，若至少移除了一筆則回傳 `true`。

#### 清除——大量

```cpp
void clearSessions(ESP3DClientType client_type);
void clearAllSessions();
```

`clearSessions(type)` 由每個服務在自己的 `end()` 中呼叫，以清除
其所屬的分類。`clearAllSessions()` 由 `ESP3DNetworkServices::end()` 呼叫。

#### 串流安全檢查（a14）

```cpp
bool touchRecord(const char *sessionId, ESP3DAuthenticationLevel &level,
                 int64_t *idle_ms = nullptr);
bool isValidSession(const char *sessionId, ESP3DClientType client_type);
uint64_t timeoutFor(ESP3DClientType client_type);
```

- `touchRecord()`：在**同一個鎖內**完成查詢、逾期檢查與更新，因此不會有任何記錄指標離開服務。當工作階段有效時回傳 `true` 與等級（其閒置計時器會重新開始；`idle_ms` 提供此次更新前的閒置時間，供 WebUI `PING` 回覆使用）。尚未被 `handle()` 清除的逾期記錄會被清除並回傳 `false`。WebSocket 與 telnet 服務會在每一行／每一訊框时使用。
- `isValidSession()`：僅讀取地檢查此用戶端類型的工作階段；**不會**重新開始計時（供 `/ws` 的週期性檢查使用：送出資料與檢查都不應讓工作階段保持存活）。
- `timeoutFor()`：回傳 `socket_server`（telnet）與 `websocket_server`（`/wsdata`）的串流逾時值，這兩者沒有像 WebUI `PING` 那樣的保活機制；其他用戶端類型則回傳 HTTP 逾時值。

逐行模型請見 [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)。

#### 計數

```cpp
uint8_t activeSessionsCount(ESP3DClientType type);
```

回傳指定用戶端類型的記錄數量。不會區分
已逾期但尚未清除的記錄與有效記錄。

### 工作階段逾期與淘汰

有兩種獨立的策略來限制工作階段清單：

| 策略 | 觸發時機 | 規則 |
|---|---|---|
| **依時間逾期** | 由 `handle()` → `purgeExpiredSessions()` 週期性執行 | 移除所有符合 `millis() − last_time ≥ timeoutFor(client_type)` 的記錄。逾時值為 `0` 時，只會停用該類型工作階段的逾期。 |
| **容量淘汰** | 在 `createRecord()` 時，當 `size >= 10` | 淘汰 `last_time` 最小的記錄，不論其用戶端類型。 |

逾時值的取得函式會將儲存的分鐘轉換為毫秒：

```cpp
uint64_t getSessionTimeout()       { return 60 * 1000 * _session_timeout; }        // HTTP / WebUI
uint64_t getStreamSessionTimeout() { return 60 * 1000 * _stream_session_timeout; } // telnet, /wsdata
```

兩者都以 `[ESP510]` 設定（`HTTP=` / `STREAM=`，單位為分鐘，0–255）。自 a14 起，即使 HTTP 逾時為 0，清除程序也不再提前回傳：每筆記錄都會依自己的逾時值檢查。

### 執行緒安全

`_sessions_mutex`（POSIX 的 `pthread_mutex_t`）會將 `_sessions` 上的
每一次讀取與寫入序列化。

- 取得、操作、釋放——持有 mutex 期間不會呼叫任何外部服務。鎖內的
  `esp3d_log` 呼叫是可以接受的。
- `purgeExpiredSessions_nolock()` 是不上鎖的版本，只會由
  已持有 mutex 的 `createRecord()` 內部呼叫。
- `getRecord()` 在釋放 mutex 後回傳原始指標。這是已知且被接受的
  TOCTOU 殘餘風險：呼叫端在同一個請求處理函式內立即使用該指標，
  此處預期不會有並行的清除動作。串流路徑則改用
  `touchRecord()` / `isValidSession()`（沒有指標會離開服務）。

---

## NVS 設定

僅在 `ESP3D_AUTHENTICATION_FEATURE` 為 ON 時作用。
定義於 `main/core/includes/esp3d_settings_defs.inc`：

| 設定索引 | 類型 | 預設值 | 說明 |
|---|---|---|---|
| `esp3d_admin_password` | string | `"admin"` | 管理員等級密碼 |
| `esp3d_user_password` | string | `"user"` | 使用者等級密碼 |
| `esp3d_session_timeout` | uint8 | `0` | HTTP 工作階段閒置逾時（分鐘）；`0` = 永不逾期 |
| `esp3d_stream_session_timeout` (a14) | uint8 | `0` | 串流（telnet、`/wsdata`）閒置逾時（分鐘），NVS 鍵值 `auth_stream_to`，INI `[services] Stream_session_timeout`；`0` = 永不逾期 |

**讀寫這些設定的 ESP 命令：**

| 命令 | 涉及的設定 |
|---|---|
| `ESP550` | 管理員密碼（讀／寫） |
| `ESP555` | 使用者密碼（讀／寫） |
| `ESP510` | 工作階段逾時（讀／寫） |
| `ESP400` / `ESP401` | 大量設定傾印／寫入（包含上述三者） |

在變更任何密碼或逾時值之後，必須呼叫 `begin()`
才能從 NVS 重新載入記憶體中的值。目前只有完整的網路重啟
（`ESP3DNetworkServices::end()` + `begin()`）這條程式碼路徑會
觸發此事。

---

## 整合點

### HTTP 服務 (`ESP3DHttpService`)

- 登入成功時透過 `createRecord()` 建立工作階段；工作階段 ID 會以 `ESP3D_SESSIONID` cookie 傳送。
- 每個已驗證的請求都會透過 `getRecord(sessionId)` 查詢工作階段。
- 明確登出時呼叫 `clearSession(sessionId)`。
- 在其本身的 `end()` 中呼叫 `clearSessions(ESP3DClientType::webui)`。

HTTP 工作階段以 cookie 為基礎，且其存續時間超過底層 TCP socket，因此除了針對單一 socket 的拆除之外，仍需要在 `ESP3DHttpService::end()` 中進行批次清除。

### WebSocket 服務 (`ESP3DWsService`)

兩個執行個體共用 `ESP3DWsService`，以 `authClientType()` 區分：`/ws` 使用 `webui_websocket`，`/wsdata` 使用 `websocket_server`。
`pushMsgToRxQueue()` 會呼叫 `createRecord()`，並以相同的 `ESP3DClientType` 標記所產生訊息的 `origin`，確保指令回覆被路由回正確的端點，而不是錯誤的廣播池。每個執行個體都會在其本身的 `end()` 中呼叫 `clearSessions(authClientType())`。

完整的路由說明請參見 [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) §「共用工作階段清單的用戶端類型」，以及 [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)。

### Socket 伺服器 / Telnet (`ESP3DSocketServer`)

- 連線時透過 `createRecord()` 建立工作階段 (`ESP3DClientType::socket_server`)。
- 透過 `getRecord(socketId, socket_server)` 查詢工作階段。
- 中斷連線時呼叫 `clearSession(socketId, socket_server)`。
- 在其本身的 `end()` 中呼叫 `clearSessions(ESP3DClientType::socket_server)`。

### 設定介面

`main/display/cnc/screens/settings_list_screen.cpp` 中的 `onNetworkAuthClick` 會啟動 PIN 輸入畫面，用於變更管理員密碼。儲存後，該值會透過 `ESP550` 寫入 NVS；需要完整重新啟動網路才會套用。

---

## 相關文件

- [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) — 服務協調、`begin()`/`end()` 的時序、各服務的防禦性清除，以及用戶端類型路由修正。
- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) — WebSocket 端點路由，以及 `authClientType()` 如何將驗證與訊息派送連接起來。
- [websockets_protocol_V2_0_draft.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/websockets_protocol_V2_0_draft.md) — 規劃中的 WebSocket 驗證改進 (`esp3d-v2` 草案)。
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — 更廣泛的網路服務生命週期，其會驅動 `ESP3DNetworkServices::begin()`/`end()`。
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — 與工作階段清單大小設定相關的堆積空間預算與碎片化指引。
