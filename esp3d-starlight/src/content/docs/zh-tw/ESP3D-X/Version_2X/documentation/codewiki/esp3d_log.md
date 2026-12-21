---
title: "esp3d_log — 日誌模組"
---

# esp3d_log — 日誌模組

`esp3d_log`（`components/esp3d_log/`）是韌體的日誌子系統。它提供四個依嚴重程度分級的巨集（`esp3d_log`、`esp3d_log_d`、`esp3d_log_w`、`esp3d_log_e`）、一個編譯時期可插拔的輸出後端（序列埠、SD 卡、次要 UART、Telnet、WebSocket 或 USB CDC），以及一個選擇性的執行期鉤子（hook）機制，可讓其他模組觀察日誌呼叫，而 `esp3d_log` 完全不需要知道它們的存在。

---

## 架構總覽

```mermaid
graph TD
    subgraph "Call Sites (任何任務)"
        M1["esp3d_log(...)"]
        M2["esp3d_log_d(...)"]
        M3["esp3d_log_w(...)"]
        M4["esp3d_log_e(...)"]
    end

    subgraph "components/esp3d_log/"
        GATE["層級閘門\n（編譯期 #if）"]
        CORE["esp3d_log_output()\nesp3d_log.c"]
        MUTEX["FreeRTOS 互斥鎖\n（序列化靜態緩衝區）"]
        FORMAT["格式：\n前置詞 + 時間戳記\n標頭 [file:line] func()\n多行拆分"]
        HOOKS["Hook 分派\n（最多 2 個 hook）"]
        BACKEND_IF["esp3d_log_backend_t\nesp3d_log_backend.h"]
    end

    subgraph "Backends (編譯期選擇)"
        B0["序列埠（0）\ncomponents/esp3d_log/backends/\nesp3d_log_serial.c"]
        B1["SD 卡（1）\nmain/modules/log/sd/\nesp3d_log_sd_backend.cpp"]
        B2["第二組 UART（2）\nmain/modules/log/uart2/\nesp3d_log_uart2_backend.cpp"]
        B3["Telnet（3）\nmain/modules/log/telnet/\nesp3d_log_telnet_backend.cpp"]
        B4["WebSocket（4）\nmain/modules/log/websocket/\nesp3d_log_websocket_backend.cpp"]
    end

    subgraph Hook 消費者
        H1["esp3d_system_message_history\n（錯誤 → UI 狀態畫面）"]
    end

    M1 & M2 & M3 & M4 --> GATE
    GATE -->|ESP3D_LOG >= level| CORE
    GATE -->|層級過低| NOOP["（編譯時被排除－零成本）"]
    CORE --> MUTEX
    MUTEX --> FORMAT
    FORMAT --> HOOKS
    FORMAT --> BACKEND_IF
    HOOKS --> H1
    BACKEND_IF --> B0 & B1 & B2 & B3 & B4
```

---

## 模組檔案結構

```
components/esp3d_log/
├── esp3d_log.h                         # Public API: macros, levels, hook interface
├── esp3d_log.c                         # Core: esp3d_log_output(), mutex, hook dispatch
├── esp3d_log_backend.h                 # Backend interface (esp3d_log_backend_t)
├── CMakeLists.txt                      # Backend selection; -u linker flag for backends 1–5
└── backends/
    └── esp3d_log_serial.c              # Serial backend (built inside this component)

main/modules/log/                       # App-dependent backends (added by main/CMakeLists.txt)
├── sd/
│   └── esp3d_log_sd_backend.cpp        # Backend 1: SD card (async, RAM buffer + writer task, 1 MB rotation)
├── uart2/
│   └── esp3d_log_uart2_backend.cpp     # Backend 2: secondary UART (board-config gated)
├── telnet/
│   └── esp3d_log_telnet_backend.cpp    # Backend 3: reuses esp3dSocketServer
├── websocket/
│   └── esp3d_log_websocket_backend.cpp # Backend 4: reuses esp3dWsServerDataService
└── usb_cdc/
    └── esp3d_log_usb_cdc_backend.cpp   # Backend 5: native USB CDC #1 (a14)
```

---

## 日誌巨集

共有四個巨集，構成日誌功能的完整公開 API：

```c
esp3d_log(format, ...)     // verbose  — level ALL     (4)
esp3d_log_d(format, ...)   // debug    — level DEBUG   (3)
esp3d_log_w(format, ...)   // warning  — level WARNING (2)
esp3d_log_e(format, ...)   // error    — level ERROR   (1)
```

所有項目都共用相同的 `printf` 簽名，宣告於 `esp3d_log.h` 中，並經由 `esp3d_log_output()` 輸出。舊版別名 `esp3d_log_error()` 與 `esp3d_log_warning()` 分別是以 `esp3d_log_e` 與 `esp3d_log_w` 為基礎的薄封裝。

> **`%llu` / `%llx` 在 ESP-IDF 連結所使用的 nanolib printf 中，預設不受支援**。請使用 `U64_STR(x)` 輔助巨集將 `uint64_t` 格式化為字串：
> ```c
> esp3d_log("Free heap: %s bytes", U64_STR(esp_get_free_heap_size()));
> ```

### 等級門控（編譯期）

每個巨集只有在建置時的 `ESP3D_LOG` 常數達到或超過其所需等級時才會被編譯；否則會展開為空——格式字串不會被保留，且執行期成本為零。

| `ESP3D_LOG` 值 | 生效的巨集 |
|---|---|
| `0`（`NONE`） | 無——四個全部編譯為空 |
| `1`（`ERROR`） | 僅 `esp3d_log_e` |
| `2`（`WARNING`） | `esp3d_log_e`、`esp3d_log_w` |
| `3`（`DEBUG`） | `esp3d_log_e`、`esp3d_log_w`、`esp3d_log_d` |
| `4`（`ALL`） | 全部四個，包含 `esp3d_log`（詳細輸出） |

```mermaid
graph LR
    L4["ESP3D_LOG=4（全部）"]    --> A["esp3d_log ✓"]    & B["esp3d_log_d ✓"]    & C["esp3d_log_w ✓"]    & D["esp3d_log_e ✓"]
    L3["ESP3D_LOG=3（除錯）"]  --> A2["esp3d_log ✗"]   & B2["esp3d_log_d ✓"]   & C2["esp3d_log_w ✓"]   & D2["esp3d_log_e ✓"]
    L1["ESP3D_LOG=1（錯誤）"]  --> A3["esp3d_log ✗"]   & B3["esp3d_log_d ✗"]   & C3["esp3d_log_w ✗"]   & D3["esp3d_log_e ✓"]
    L0["ESP3D_LOG=0（NONE）"]   --> A4["esp3d_log ✗"]   & B4["esp3d_log_d ✗"]   & C4["esp3d_log_w ✗"]   & D4["esp3d_log_e ✗"]
```

### 專案慣例（另請參見 `CLAUDE.md`）

- **`esp3d_log(...)`** — 一律保留在程式碼中以供長期追蹤，但除非設定 `ESP3D_LOG=4`，否則處於休眠狀態。請勿移除這些呼叫。
- **`esp3d_log_d(...)`** — 僅供除錯使用，屬暫時性的。當要調查特定區域時，請將相關的 `esp3d_log(` 呼叫重新命名為 `esp3d_log_d(`（或新增 `_d` 呼叫），讓它們以第 3 級顯示。完成後再重新命名回 `esp3d_log(`。
- **`esp3d_log_w` / `esp3d_log_e`** — 真正的警告／失敗情形，在兩種出貨設定檔中一律會編入。

### 大括號規則（重要）

由於這些巨集可能被編譯為空，在條件式中使用它們時若未加大括號，當日誌被移除時就會產生殘留的 `if`：

```c
// WRONG — becomes "if (cond) ;" in production
if (cond)
    esp3d_log("value=%d", x);

// CORRECT
if (cond) {
    esp3d_log("value=%d", x);
}
```

---

## 設定選項

所有選項都是 C 前置處理器巨集定義。它們透過 `cmake/dev_tools.cmake` 中的 `add_compile_options()` 設定（請參閱[建置設定](#建置設定)），並在 `esp3d_log.h` 中提供以 `#ifndef` 保護的預設值。

| 定義 | 預設值 | 說明 |
|---|---|---|
| `ESP3D_LOG` | *（必須設定）* | 作用中的日誌等級：0–4。 |
| `ESP3D_LOG_BACKEND` | `0`（序列埠） | 輸出目的地。請參閱[後端](#後端)。 |
| `ESP3D_LOG_PREFIX` | `";"` | 加在每一行輸出前面的字串。預設的 `";"` 會讓各行看起來像 G-code 註解——若同一個 UART 與 CNC 控制器共用，目標韌體會忽略它們。設為 `""` 可停用。 |
| `ESP3D_LOG_TIMESTAMP` | `0` | 設為 `1` 時，會在每一行前面加上 `[+SSSSs.MMM]`（開機以來的秒．毫秒）。 |
| `ESP3D_LOG_BUFFER_SIZE` | `512` | 單一行格式化日誌的最大位元組數（靜態緩衝區）。若訊息被截斷請增加數值；請留意 DRAM 預算——請參閱 [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。 |
| `DISABLE_COLOR_LOG` | *（未設定 = 啟用彩色）* | 設為 `1` 時，會以純文字的 `[LOG]`／`[ERR]`／`[WNG]`／`[DBG]` 標籤取代 ANSI 色彩跳脫序列，供不支援 ANSI 色彩的終端機使用。 |

---

## 建置設定

`cmake/dev_tools.cmake` 透過 `PROD_BUILD` 這個 CMake 選項控制作用中的設定檔：

```bash
python tools/build_scripts/build_mgr.py <variant>        # PROD_BUILD=ON (default)
python tools/build_scripts/build_mgr.py <variant> --dev  # PROD_BUILD=OFF
```

| 設定 | `PROD_BUILD=ON`（預設） | `PROD_BUILD=OFF`（`--dev`） |
|---|---|---|
| `ESP3D_LOG` | **0**（已停用） | **3**（除錯 + 警告 + 錯誤） |
| `DISABLE_COLOR_LOG` | 1 | 1 |
| `ESP3D_LOG_TIMESTAMP` | *（標頭預設值：0）* | **1** |
| `ESP3D_LOG_BACKEND` | *（標頭預設值：0/serial）* | 0（serial） |
| `ESP3D_LOG_BUFFER_SIZE` | *（標頭預設值：512）* | 512 |

> **正式版本建置**（`PROD_BUILD=ON`）會設定 `ESP3D_LOG=0`——四個巨集都會編譯為空，執行期零額外負擔。若要在開發期間啟用詳細的 `esp3d_log()` 輸出，請在 `cmake/dev_tools.cmake` 的 `else()` 分支中，將 `set(ESP3D_LOG_LEVEL 3)` 變更為 `set(ESP3D_LOG_LEVEL 4)`（僅影響 `--dev` 建置）。

---

## 輸出格式

每次呼叫 `esp3d_log_output()` 時，會依序組裝出該行：

```
<PREFIX><TIMESTAMP><COLOR>[filename:line] function(): <message><COLOR_RESET>\n
```

**範例**（使用 `ESP3D_LOG_PREFIX=";"`、`ESP3D_LOG_TIMESTAMP=1`、`DISABLE_COLOR_LOG=1`）：

```
;[+0042.318] [esp3d_serial_client.cpp:127] begin(): Serial transport initialized
```

### 顏色標籤

| 層級 | ANSI 顏色 | 純文字標籤（`DISABLE_COLOR_LOG=1`） |
|---|---|---|
| ALL (verbose) | 青色 `\e[0;36m` | `[LOG]` |
| ERROR | 紅色 `\e[0;31m` | `[ERR]` |
| WARNING | 粗體黃色 `\e[1;33m` | `[WNG]` |
| DEBUG | 粗體洋紅色 `\e[1;95m` | `[DBG]` |

### 多行訊息

若格式字串包含 `\n` 或 `\r`，`esp3d_log_output()` 會在這些字元處進行拆分。第一個子行會取得完整的 `[file:line] func():` 標頭；後續的子行則縮排至相同寬度，以便在視覺上對齊：

```
;[+0042.319] [esp3d_socket_client.cpp:88] connect(): Resolving host: 192.168.1.100
;                                                      port: 8080
;                                                      timeout: 5000 ms
```

### 執行緒安全

`esp3d_log_output()` 使用由 `esp3d_log_init()` 建立的 FreeRTOS mutex（`s_log_mutex`）。所有靜態格式化緩衝區（`msg_buf`、`header_buf`、`indent_buf`、`line_buf`）都在此 mutex 的保護之下，因此來自多個任務的並行日誌呼叫（例如 Core 1 上的 LVGL 任務與 Core 0 上的 `esp3d_serial_rx_task`）會被安全地序列化。若在 200 ms 內無法取得 mutex，該行會被**靜默丟棄**，而不會造成阻塞。

在 `esp3d_log_init()` 之前發出的呼叫（開機初期、排程器啟動之前）會以無競爭的方式執行——當 `s_log_mutex` 仍為 `NULL` 時，會跳過 mutex 檢查。

---

## 後端

每次建置只會啟用一個後端，於編譯時期由 `ESP3D_LOG_BACKEND` 選擇。每個後端都實作了 `esp3d_log_backend.h` 中所定義的四個函式介面：

```c
typedef struct {
    void (*init)(void);                       // called once from esp3d_log_init()
    void (*write)(const char *data, int len); // called per formatted line
    void (*flush)(void);                      // called after each write()
    void (*deinit)(void);                     // release resources
} esp3d_log_backend_t;

// Provided by exactly one backend source file (linked at compile time):
const esp3d_log_backend_t *esp3d_log_get_backend(void);
```

### 後端選擇總覽

```mermaid
graph TD
    subgraph "components/esp3d_log/ (元件函式庫)"
        CORE2["esp3d_log.c\nesp3d_log_init() 呼叫\nesp3d_log_get_backend()"]
    end

    subgraph "Compile-time selection (ESP3D_LOG_BACKEND 值)"
        S0{"0 - 序列埠"}
        S1{"1 - SD 卡"}
        S2{"2 - UART2"}
        S3{"3 - Telnet"}
        S4{"4 - WebSocket"}
        S5{"5 - USB CDC"}
    end

    subgraph "後端物件檔"
        F0["backends/esp3d_log_serial.c\n在此元件中\n（無 app 相依性）"]
        F1["main/modules/log/sd/\nesp3d_log_sd_backend.cpp\n（在 libmain.a 中）"]
        F2["main/modules/log/uart2/\nesp3d_log_uart2_backend.cpp\n(in libmain.a)"]
        F3["main/modules/log/telnet/\nesp3d_log_telnet_backend.cpp\n(in libmain.a)"]
        F4["main/modules/log/websocket/\nesp3d_log_websocket_backend.cpp\n(in libmain.a)"]
        F5["main/modules/log/usb_cdc/\nesp3d_log_usb_cdc_backend.cpp\n(in libmain.a)"]
    end

    CORE2 --> S0 & S1 & S2 & S3 & S4 & S5
    S0 --> F0
    S1 --> F1
    S2 --> F2
    S3 --> F3
    S4 --> F4
    S5 --> F5
```

### 為何後端 1–5 會放在 `main/` 目錄

`esp3d_log` 元件必須維持無外部相依，才能被納入任何建置中。後端 1–5 相依於應用層服務（`ESP3DSd`、網路服務等），而元件不應該對這些服務有任何認識。因此它們放在 `main/modules/log/`，並由 `main/CMakeLists.txt` 有條件地加入建置——而且一次最多隻能啟用一個，因為每個後端都各自提供 `esp3d_log_get_backend()`，若有兩個就會在連結階段產生衝突。在 `components/esp3d_log/CMakeLists.txt` 中，只有單一一個分支（`ESP3D_LOG_BACKEND` 為 1 到 5）在元件內不編譯任何內容；其他任何值都會回退為序列輸出並發出警告。新增一個後端＝擴充該範圍以及 `main/CMakeLists.txt`。

### `-u esp3d_log_get_backend` 連結器旗標

`components/esp3d_log/CMakeLists.txt` 會在 `ESP3D_LOG_BACKEND != 0` 時加入以下內容：

```cmake
target_link_libraries(${COMPONENT_LIB} INTERFACE "-u esp3d_log_get_backend")
```

**此旗標為必要。** 若缺少它，即使後端的 `.cpp` 能乾淨編譯完成，後端 1–5 仍會在使用 `esp3d_log_get_backend` 時出現「undefined reference to `esp3d_log_get_backend`」的連結錯誤。根本原因：ESP-IDF 只會連結 `libmain.a` 一次，而且是在此元件的函式庫*之前*。等到連結程式看見 `esp3d_log.c.obj` 的參照時，它已經越過 `libmain.a`，不會再回頭取用。`-u` 旗標會強制該符號從連結的一開始就被視為「需要的」，無論掃描順序為何，都會把該目標檔從 `libmain.a` 中取出來 —— 這與 ESP-IDF 自身元件所用的手法相同（例如 `components/esp_timer/CMakeLists.txt`）。

> **變更 `ESP3D_LOG_BACKEND` 時，一律使用全新的建置目錄。** 既有的 `build/` 目錄可能會無聲地保留舊後端，而不會出現任何錯誤或警告。

---

### 後端細節

#### 後端 0 —— 序列埠（預設）

**檔案：** `components/esp3d_log/backends/esp3d_log_serial.c`  
**狀態：** 已實作。一律可用，不依賴任何應用層元件。

- 透過 `esp_log_write(ESP_LOG_ERROR, "[ESP3D-X]", ...)` 輸出，因此不會被 ESP-IDF 自身的記錄等級過濾掉。
- `init()` 會透過 `esp_log_level_set("*", ESP_LOG_NONE)` 抑制所有其他 ESP-IDF 記錄標籤（`wifi`、`sdmmc`、`vfs_fat_sdmmc` 等），讓主控台保持乾淨 —— 除非有定義 `SHOW_ESP_LOG`。
- `flush()` 會呼叫 `fflush(stdout)`。

#### 後端 1 —— SD 卡

**檔案：** `main/modules/log/sd/esp3d_log_sd_backend.cpp`
**狀態：** 已實作。需要 `SD_CARD_SERVICE=ON`（由 `cmake/sanity_check.cmake` 強制檢查）。
**相依性：** `ESP3DSd`（`main/modules/filesystem/esp3d_sd.h`）

自 a14 起為非同步（記錄用戶端是觀察者，絕不可干擾被觀察的系統）：

- `write()` 永不阻塞，也永不直接存取 SD 卡：它會把整行複製到靜態的 4 KB 串流緩衝區，緩衝區已滿時則丟棄並計數。
- 一個低優先權的寫入任務（核心 0）每 200 ms 清空一次緩衝區：每次 flush 只進行一次開啟／附加／關閉，且每次 flush 都有上限，以縮短共用 SD 的佔用時間；當 `accessFS()` 回報 SD 忙碌時，稍後再重試。
- 在 SD 卡掛載之前所記錄的行會被保留（最多到緩衝區大小）；每次開機都會以 `===== boot (reset reason: …) =====` 標記開始；被丟棄的行會記錄在檔案中。
- 1 MB 時輪替：`/esp3dlog.txt` 會被重新命名為 `/esp3dlog.old.txt`（前一個舊檔會被覆寫）。

細節與時序圖請見：[logging_backends.md](logging_backends.md#backend-1--sd-card)。

#### 後端 2 —— 第二組 UART

**檔案：** `main/modules/log/uart2/esp3d_log_uart2_backend.cpp`  
**狀態：** 已實作。**本儲存庫中目前沒有任何開發板定義了所需的引腳。**

此後端要求目標開發板的 `board_config.h` 定義一個與主要 CNC 序列連線（`UART_PORT_IDX`）**真正獨立**的 UART：

```c
#define ESP3D_LOG_UART_PORT_IDX  UART_NUM_1   // not UART_PORT_IDX
#define ESP3D_LOG_UART_TX_PIN    GPIO_NUM_xx
#define ESP3D_LOG_UART_RX_PIN    GPIO_NUM_xx
// optional — defaults to 115200 if omitted:
#define ESP3D_LOG_UART_BAUD_RATE_BPS 115200
```

若前三個定義中有任何一個不存在，編譯時就會觸發 `#error` — 不會退回使用其他連接埠的引腳。

- `init()` 會安裝 UART 驅動程式，並配置 512 位元組的 TX 環形緩衝區（由 ISR 抽取資料，因此 `write()` 只是複製進去就立即返回），以及 256 位元組的 RX 緩衝區（驅動程式要求必須配置，但從不讀取 — 因為這是僅供記錄單向輸出的通道）。
- `write()` 會呼叫 `uart_write_bytes()`。可從任何任務安全呼叫，包括 LVGL。
- `flush()` 是空操作 — 在此阻塞於 `uart_wait_tx_done()` 會卡住呼叫端的任務。

#### 後端 3 — Telnet

**檔案：** `main/modules/log/telnet/esp3d_log_telnet_backend.cpp`  
**狀態：** 已實作。需要 `SOCKET_SERVER_SERVICE=ON`（由 `cmake/sanity_check.cmake` 強制檢查）。  
**相依性：** `ESP3DSocketServer`（`main/modules/socket_server/esp3d_socket_server.h`）

重複使用專案既有的 telnet／原始 TCP 主控台伺服器，而不是另外再建立一個：

- `write()` 會建立一個 `ESP3DMessage`（`ESP3DClient::newMsg(..., ESP3DClientType::socket_server, ...)`）並交給 `esp3dSocketServer.process()` — 與其他所有導向 socket 的文字走相同路徑。`process()` 只是入列（有 mutex 保護）就立即返回，可從任何任務安全呼叫，包括 LVGL。
- 在真正有 telnet 用戶端連線之前什麼都不做（`isConnected()` 檢查）— 開機初期不會有網路相依性。
- **再入保護**（`s_in_write`）：`process()` 本身在佇列額滿時會呼叫 `esp3d_log_e()`。若沒有這個保護，就會透過 `esp3d_log_output()` 再次進入 `write()`，並在佇點持續額滿時無限遞迴。

> `SOCKET_SERVER_SERVICE` 與 `SOCKET_CLIENT_SERVICE`（CNC-over-WiFi）是互斥的 — Telnet 後端無法與 CNC-over-WiFi-TCP 系列並用。

#### 後端 4 — WebSocket

**檔案：** `main/modules/log/websocket/esp3d_log_websocket_backend.cpp`  
**狀態：** 已實作。需要 `WIFI_SERVICE=ON`、`WEB_SERVICES=ON` 與 `WS_SERVER_SERVICE=ON` 三者同時成立（由 `cmake/sanity_check.cmake` 強制檢查）。  
**相依性：** `ESP3DWsDataService`（`main/modules/websocket_server/esp3d_ws_data_service.h`）

與 Telnet 後端使用 `esp3dSocketServer` 的方式相同，重複使用既有的 WS 資料伺服器：

- `write()` 會建立一個 `ESP3DMessage`（`ESP3DClient::newMsg(..., ESP3DClientType::websocket_server, ...)`）並交給 `esp3dWsServerDataService.process()`，最終呼叫 `httpd_ws_send_frame_async()` — 這是 ESP-IDF 的 `httpd` API，明確設計為可從任何任務安全呼叫。
- 在 WS 用戶端連接之前什麼都不做（`isConnected()` 檢查）。
- **再入保護**（`s_in_write`）：需求比 Telnet 更嚴格 — `process()` 在每次呼叫時都無條件呼叫 `esp3d_log()`（不只是在錯誤時）。若沒有這個保護，第一次呼叫就會立刻再次進入 `write()` 並無限遞迴。

- 廣播 id（a14 修正）：訊息以 `request_id.id = 0` 傳送；`newMsg()` 設定的時間戳曾導致 `process()` 推送到不存在的 socket。Telnet 後端也做了相同的修正。

> 沒有任何 PiBot 系列版本預設包含這個組合 — 所有 WiFi 系列版本都使用 `SOCKET_CLIENT_SERVICE`，而它與 `WS_SERVER_SERVICE` 互斥。要測試這個後端，需要一個暫時的自訂系列版本，設定 `WS_SERVER_SERVICE=ON`（以及 `WEBUI_SERVER=ON`，以繞過 `esp3d_http_service.cpp` 中一個無關的編譯缺口）。

#### 後端 5 — USB CDC（a14）

**檔案：** `main/modules/log/usb_cdc/esp3d_log_usb_cdc_backend.cpp`
**狀態：** 已實作。需要 `USB_CDC_DEVICE_SERVICE=ON`（由 `cmake/sanity_check.cmake` 強制檢查）。常數 `ESP3D_LOG_BACKEND_USB_CDC` = 5。
**相依性：** `usb_cdc_device` 驅動程式（CDC #1 = 記錄，CDC #0 = 指令）

設計與 SD 後端相同：靜態 4 KB 串流緩衝區、低優先權的寫入任務，且僅在有終端機保持開啟連接埠（DTR）時才寫入 CDC #1。它永遠不會安裝 TinyUSB（USB CDC 指令用戶端才會安裝）。細節請見：[logging_backends.md](logging_backends.md#backend-5--usb-cdc-1-a14)。

---

## 執行期 Hook

自 2026-07 起，`esp3d_log_output()` 除了正常的後端寫入之外，還會把每一次記錄呼叫派發給已註冊的 hook **以外 additionally**。`esp3d_log` 完全不管 hook 對訊息做了什麼。

```c
// esp3d_log.h
typedef void (*esp3d_log_hook_t)(int level, const char *message);

#define ESP3D_LOG_HOOKS_MAX 2   // fixed-size slots — no dynamic allocation

bool esp3d_log_register_hook(esp3d_log_hook_t hook);   // false if full or NULL
void esp3d_log_unregister_hook(esp3d_log_hook_t hook); // no-op if not found
```

- **`level`** — 為 `ESP3D_LOG_LEVEL_ERROR / WARNING / DEBUG / ALL` 其中之一。
- **`message`** — 純格式化訊息（不含檔案／行號／時間戳記等裝飾），僅在該次呼叫期間有效。若有需要請自行複製。
- **層級篩選是 hook 本身的責任** — `esp3d_log` 無論如何都會轉送每一次呼叫。
- 當 `ESP3D_LOG == 0`（正式版本）時，`register_hook` 與 `unregister_hook` 會編譯為 no-op stub — 註冊呼叫的周圍不需要加上 `#if ESP3D_LOG` 的防護。
- 第三次呼叫 `register_hook()`（超過 `ESP3D_LOG_HOOKS_MAX = 2`）會回傳 `false`。
- **在日誌 mutex 釋放之後才派發（a14）。** 訊息會先複製到區域緩衝區（`msg_buf` 是共用的靜態緩衝區，可能被其他工作覆寫），接著歸還 mutex，然後才執行 hook。若在 mutex（非可遞迴）之下派發，當某個 hook 又去寫日誌時，會造成 200 ms 的停頓，並且每一條掛了 hook 的日誌都會遺失一行。
- **可重入防護（`s_hook_dispatch_active`，a14）。** 在派發執行期間，巢狀的派發會被跳過，因此再次寫日誌的 hook 不會遞迴；該巢狀行仍會寫入後端。

```mermaid
sequenceDiagram
    participant Caller
    participant Core as esp3d_log_output()
    participant Backend as 作用中的後端
    participant Hook as onLogHook
    participant Hist as esp3d_system_message_history

    Caller->>Core: esp3d_log_e("message")
    Core->>Core: 格式化 + 多行拆分
    Core->>Backend: write(formatted_line)
    Core->>Core: 複製訊息，釋放記錄互斥鎖
    Core->>Hook: hook(ESP3D_LOG_LEVEL_ERROR, "message")（若已有派送正在執行則跳過）
    Hook->>Hook: level == ERROR？
    Hook->>Hist: esp3d_system_message_add(error, "message")
    Hist->>Hist: 推入 deque（上限 20 筆）
    Hist->>Values: esp3dXValues.set_value(local_message_history, ...)
```

### 參考消費者：`esp3d_system_message_history`

`main/core/esp3d_system_message_history.cpp` 註冊了一個 hook，會將 error 等級的訊息擷取到一小段 volatile 歷史記錄中（僅存在 RAM、最多 20 筆、重新開機時清空），並顯示在韌體狀態畫面的 **Local** 訊息清單上：

```c
// main/core/esp3d_system_message_history.cpp
static void onLogHook(int level, const char *message) {
    if (level == ESP3D_LOG_LEVEL_ERROR) {
        esp3d_system_message_add(ESP3DSystemMessageType::error, message);
    }
}

void esp3d_system_message_hook_log_errors() {
    esp3d_log_register_hook(onLogHook);
}
```

於 `main/display/esp3d_ui.cpp` 的 `UIManager::initialize()` 中註冊一次——只有在已有可用來顯示錯誤的畫面時才註冊。韌體中所有現有的 `esp3d_log_e(...)` 呼叫之後便會自動顯示在該畫面上，無需在每個呼叫點個別修改。

### 何時使用 Hook、何時直接呼叫

| 情境 | 建議做法 |
|---|---|
| 希望現有的 `esp3d_log_e(...)` 也能提供給某個消費者 | **註冊 hook**——不需修改呼叫點 |
| 該事件本身並非錯誤（例如 UI 警告） | **直接呼叫消費者**——`esp3d_system_message_add(warning, ...)` 完全繞過 hook |

---

## 初始化順序

`esp3d_log_init()` 會在 `main/main.cpp` 的 `ESP3DX::begin()` 中被呼叫一次：

```mermaid
flowchart LR
    A["esp3d_log_init()"]
    B["建立 FreeRTOS 互斥鎖\ns_log_mutex"]
    C["抑制吵鬧的 ESP-IDF\n日誌標籤（wifi、sdmmc……）\n除非 SHOW_ESP_LOG"]
    D["esp3d_log_get_backend()\n→ 作用中的後端描述子"]
    E["backend->init()"]

    A --> B --> C --> D --> E
```

---

## 資料流程

```mermaid
flowchart TD
    A["esp3d_log_e('Failed: %d', err)"]
    B{{"層級門檻：\nESP3D_LOG >= 1?"}}
    C["esp3d_log_output(\n  ESP3D_LOG_LEVEL_ERROR, LOG_COLOR_ERROR,\n  __FILE__, __LINE__, __FUNCTION__,\n  'Failed: %d', err\n)"]
    D["取得互斥鎖（200 ms 或捨棄）"]
    E["vsnprintf → msg_buf\n例如 'Failed: 5'"]
    F{{"s_hooks[i] != NULL?\n（最多 2 個）"}}
    G["hook(ERROR, 'Failed: 5')"]
    H["建構標頭字串：\n'[esp3d_serial_client.cpp:127] begin(): '"]
    I["建構續行縮排\n（與標頭相同寬度）"]
    J["依 \n / \r 分割"]
    K["write_line(color, header|indent, segment)"]
    L["Assemble line:\nprefix + timestamp + color\n+ header + text + reset + \\n"]
    M["backend->write(line_buf, len)"]
    N["backend->flush()"]
    O["釋放互斥鎖"]

    A --> B
    B -->|"Yes"| C
    B -->|"否"| Z["（無－零成本）"]
    P["將 msg_buf 複製到區域緩衝區"]
    C --> D --> E --> H --> I --> J --> K --> L --> M --> N --> P --> O --> F
    F -->|"是，沒有 dispatch 正在執行"| G --> F
    F -->|"完成"| END["return"]
```

Hooks 會在最後執行，於 mutex 釋放之後（a14）。

---

## 整合點

| 模組 | 關係 |
|---|---|
| `main/main.cpp` → `ESP3DX::begin()` | 啟動時呼叫 `esp3d_log_init()` |
| `main/display/esp3d_ui.cpp` → `UIManager::initialize()` | 呼叫 `esp3d_system_message_hook_log_errors()` 以註冊 UI 錯誤 hook |
| `main/core/esp3d_system_message_history.cpp` | 實作 `onLogHook`；將錯誤轉傳給 `esp3dXValues`（`local_message_history`）與韌體狀態畫面 |
| `main/modules/socket_server/` | Telnet backend（3）依賴 `esp3dSocketServer` |
| `main/modules/websocket_server/` | WebSocket backend（4）依賴 `esp3dWsServerDataService` |
| `main/modules/filesystem/esp3d_sd.h` | SD backend（1）依賴共用的 SD 存取器——請參見 [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) |
| `cmake/dev_tools.cmake` | 設定 `ESP3D_LOG`、`ESP3D_LOG_BACKEND`、`ESP3D_LOG_TIMESTAMP`、`DISABLE_COLOR_LOG`、`ESP3D_LOG_BUFFER_SIZE` |
| `cmake/sanity_check.cmake` | 若選取了 SD/Telnet/WebSocket backend 卻缺少其所需的服務，則回報致命錯誤 |

---

## 使用範例

**例行追蹤（routine trace）——長期保留，除非設定 `ESP3D_LOG=4`，否則處於休眠狀態：**
```c
esp3d_log("Connection state: %d -> %d", old_state, new_state);
```

**專注除錯工作階段** — 暫時提升為 `_d`,完成後再還原:
```c
esp3d_log_d("Parsed value=%d from '%s'", value, raw);
```

**可恢復／降級狀態：**
```c
esp3d_log_w("MTU negotiation failed (status %d), using default: %d", status, mtu);
```

**使用者可能需要知道的失敗** — 也會透過 hook 顯示在韌體狀態畫面上：
```c
esp3d_log_e("Failed to connect to %s:%d", host, port);
```

**`uint64_t` 格式化（nanolib printf 不支援 `%llu`）：**
```c
esp3d_log("Free heap: %s bytes", U64_STR(esp_get_free_heap_size()));
```

**多行訊息 — 自動拆分並縮排以對齊：**
```c
esp3d_log("Connecting:\n  host=%s\n  port=%d\n  timeout=%dms", host, port, timeout_ms);
```
