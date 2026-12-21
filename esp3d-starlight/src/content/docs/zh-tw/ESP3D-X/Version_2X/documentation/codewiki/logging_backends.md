---
title: "logging_backends — 記錄輸出後端實作"
---

# logging_backends — 記錄輸出後端實作

本模組包含 `esp3d_log` 子系統的五種依附於應用的記錄輸出後端：SD 卡、第二組 UART、Telnet、WebSocket 與 USB CDC（a14 新增）。完整的系統總覽（巨集、等級篩選、格式、hook、建置設定）請參見 [esp3d_log.md](esp3d_log.md)。

---

## 背景

`esp3d_log` 元件（`components/esp3d_log/`）維持無外部依賴，以便能納入任何建置。依賴應用層服務（檔案系統、網路、UART 驅動程式）的後端無法放在該元件內。它們放在這裡 —— `main/modules/log/` 下每個後端一個子目錄 —— 並由 `main/CMakeLists.txt` 在選取對應的 `ESP3D_LOG_BACKEND` 值時有條件地編入。

```
main/modules/log/
├── sd/
│   └── esp3d_log_sd_backend.cpp        # Backend 1: SD card
├── uart2/
│   └── esp3d_log_uart2_backend.cpp     # Backend 2: secondary UART
├── telnet/
│   └── esp3d_log_telnet_backend.cpp    # Backend 3: reuses esp3dSocketServer
├── websocket/
│   └── esp3d_log_websocket_backend.cpp # Backend 4: reuses esp3dWsServerDataService
└── usb_cdc/
    └── esp3d_log_usb_cdc_backend.cpp   # Backend 5: native USB CDC #1
```

無外部依賴的序列後端（值 0）位於元件內的 `components/esp3d_log/backends/esp3d_log_serial.c`，且永遠可用。

---

## 共用介面

每個後端都實作定義於 `components/esp3d_log/esp3d_log_backend.h` 的相同四函式結構：

```c
typedef struct {
    void (*init)(void);                       // called once from esp3d_log_init()
    void (*write)(const char *data, int len); // called per formatted line
    void (*flush)(void);                      // called after each write()
    void (*deinit)(void);                     // release resources
} esp3d_log_backend_t;

// Each backend source file provides exactly one of these:
const esp3d_log_backend_t *esp3d_log_get_backend(void);
```

核心派工器（`esp3d_log.c` 中的 `esp3d_log_output()`）會為每一行格式化後的資料呼叫 `backend->write()`，隨後立即呼叫 `backend->flush()`。傳入 `write()` 的 `data` 指標是一個靜態緩衝區，僅在該次呼叫期間有效 —— 後端必須同步消費它或自行複製。

### 編譯守衛

五個後端都由與核心相同的條件把關：

```cpp
#if ESP3D_LOG || ESP3D_X_BENCHMARK
// ... implementation ...
#endif
```

因此即使一般記錄功能被停用，後端仍會參與基準測試建置（`ESP3D_X_BENCHMARK`）。

---

## 共用設計原則

五個後端都遵循相同的限制：

| 原則 | 理由 |
|---|---|
| **絕不阻塞呼叫它的任務** | `write()` 可能由核心 1 上的 LVGL 任務呼叫。在該處的任何阻塞都會延遲 UI 繪製。 |
| **盡力而為／忙碌時捨棄** | 在 `write()` 中重試或等待，會讓記錄呼叫變成可能卡住即時任務的流程控制事件。SD 與 USB CDC 後端將行緩衝在靜態 RAM 串流緩衝區中，由其自身的低優先任務排空，並在緩衝區已滿時捨棄（並計數）行。 |
| **不做堆積配置** | 僅使用靜態初始子、靜態緩衝區與任務、以及堆疊區域狀態；`write()` 內不使用 `malloc()`。 |
| **必要處加入可重入防護** | 某些後端會經由內部呼叫 `esp3d_log_*` 的服務，形成一條經過 `esp3d_log_output()` 的重入路徑。`volatile bool s_in_write` 可防止無限遞迴。 |
| **除序列外，`flush()` 皆為空操作** | SD 與 USB CDC 是非同步的（由其寫入任務執行 flush）。UART2 與 WebSocket 則必須阻塞等待硬體排空。只有序列後端會執行 flush（`fflush(stdout)`）。 |

---

## 後端 1 —— SD 卡

**檔案：** `main/modules/log/sd/esp3d_log_sd_backend.cpp`
**需求：** `SD_CARD_SERVICE=ON`（由 `cmake/sanity_check.cmake` 強制檢查）
**依賴：** 透過 `filesystem/esp3d_sd.h` 使用 `ESP3DSd`、FreeRTOS 靜態串流緩衝區與任務

a14 版本依 [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) 中的一條規則重寫：記錄用戶端只是觀察者，絕不可干擾被觀察的系統。

```mermaid
sequenceDiagram
    participant Task as 記錄任務
    participant W as sd_log_write()
    participant BUF as 串流緩衝區（4 KB，靜態）
    participant WT as sd_log 任務（核心 0，idle+1）
    participant SD as ESP3DSd

    Task->>W: 在 esp3d_log_output() 的互斥鎖下執行 write(line, len)
    alt 空間不足以容納整行
        W->>W: s_dropped++（捨棄該行）
    else
        W->>BUF: xStreamBufferSend(line, 0 timeout)
    end
    loop 每 200 ms（或有資料到達時）
        WT->>BUF: 最多接收 512 B
        alt SD 未掛載或 accessFS() 忙碌
            WT->>WT: 保留此資料區塊，稍後重試
        else SD 可用
            WT->>SD: open("/esp3dlog.txt", "a")
            WT->>SD: 開機標記（首次 flush）或「log continued」（輪替之後）
            WT->>SD: 寫入該區塊 + 最多再 8 個區塊
            WT->>SD: 若有捨棄行，在行尾寫入 "[log] N line(s) dropped"
            WT->>SD: close、超過 1 MB 時輪替、releaseFS()
        end
    end
```

### Behaviour

- **`write()` never blocks and never touches the SD.** It copies the whole line into a static 4 KB RAM stream buffer (`SD_LOG_BUF_SIZE`), or drops it and counts it when the buffer is full (whole line or nothing: a partial line would corrupt the file). The observer loses, never the system.
- **A dedicated writer task drains the buffer** (`sd_log`, 4 KB static stack, priority `tskIDLE_PRIORITY + 1`, pinned to core 0, off the LVGL core). It wakes every 200 ms (`SD_LOG_FLUSH_MS`) and writes in chunks of 512 bytes: one open / append / close per flush, not per line, bounded to 8 extra chunks (`SD_LOG_MAX_CHUNKS_PER_FLUSH`) to keep the SD hold short for the other SD users. The tasks that log (serial RX, gcode host, LVGL) never wait on SD I/O.
- **Boot lines are kept.** Lines logged before the SD is mounted stay in the buffer (up to its size) and are written as soon as the SD is available.
- **Boot marker.** The file accumulates boots (append mode): the first flush writes `===== boot (reset reason: <reason>) =====` (`esp3d_hal::resetReason()`). After a rotation, the new file starts with `===== log continued (boot reset reason: <reason>) =====`.
- **Dropped lines are reported** as `[log] N line(s) dropped (log buffer full)`, only when the data written so far ends a line, so the notice never lands in the middle of a line.
- **Rotation instead of truncation.** Past `SD_LOG_MAX_SIZE` (1 MB), `/esp3dlog.txt` is renamed `/esp3dlog.old.txt` (the previous old file is replaced) and a new file starts.
- **Shared SD.** The writer takes the SD only for the few ms of a flush, and simply retries later when `accessFS()` reports it busy (job running, shared-SD MCU).
- **`flush()` is a no-op** (asynchronous by design). `init()` creates the stream buffer and the task, everything statically allocated (debug-only backend). If the buffer cannot be created, every `write()` is dropped.
- **Single writer / single reader**, as FreeRTOS stream buffers require: `write()` is always called under the `esp3d_log_output()` mutex, and the writer task is the only reader.

### Consequence

During an active job or while the SD is owned elsewhere, lines wait in the buffer instead of being lost, as long as they fit in 4 KB. See [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) for the SD arbitration model.

---

## 後端 2 — 次要 UART

**File:** `main/modules/log/uart2/esp3d_log_uart2_backend.cpp`  
**Requires:** Board `board_config.h` must define three macros (see below). **No board in this repo currently defines them.**  
**Dependency:** ESP-IDF `driver/uart.h`, `driver/gpio.h`

### 必要的開發板定義

```c
// Must be a UART port genuinely separate from UART_PORT_IDX (the CNC serial link).
#define ESP3D_LOG_UART_PORT_IDX   UART_NUM_1    // e.g. UART_NUM_1 or UART_NUM_2
#define ESP3D_LOG_UART_TX_PIN     GPIO_NUM_xx
#define ESP3D_LOG_UART_RX_PIN     GPIO_NUM_xx
// Optional — defaults to 115200 if omitted:
#define ESP3D_LOG_UART_BAUD_RATE_BPS  115200
```

若前三者中任一個不存在，編譯時會觸發 `#error` 並顯示說明訊息。不會有靜默的降級替代方案。若靜默地重用主 UART 的引腳，會破壞 CNC 通訊。

### 行為

- **`init()`** 以下列設定安裝 UART 驅動程式：
  - TX 環形緩衝區：512 位元組（由 ISR 排空 —— `write()` 複製資料進去後立即返回）
  - RX 環形緩衝區：256 位元組（ESP-IDF 驅動程式 API 要求；永不讀取 —— 這是單向的記錄通道）
  - 若任何 ESP-IDF 初始化呼叫失敗，`s_initialized` 會保持 `false`，之後所有 `write()` 呼叫都成為空操作。
- **`write()`** 呼叫 `uart_write_bytes()`。可安全地從任何任務（包含 LVGL）呼叫。
- **`flush()`** 是空操作 —— 阻塞在 `uart_wait_tx_done()` 上會卡住呼叫它的任務。
- **`deinit()`** 呼叫 `uart_driver_delete()` 以釋放該埠。

### 測試

由於目前沒有任何開發板定義所需的引腳，要驗證此後端能編譯，必須暫時在開發板的 `board_config.h` 中加入這三個定義並給予任意的 `GPIO_NUM_*` 值，建置之後再還原。

---

## 後端 3 —— Telnet

**檔案：** `main/modules/log/telnet/esp3d_log_telnet_backend.cpp`  
**需求：** `SOCKET_SERVER_SERVICE=ON`（由 `cmake/sanity_check.cmake` 強制檢查）  
**依賴：** 透過 `socket_server/esp3d_socket_server.h` 使用 `ESP3DSocketServer`，透過 `esp3d_client.h` 使用 `ESP3DClient`

```mermaid
sequenceDiagram
    participant Task
    participant Backend as telnet_log_write()
    participant Server as esp3dSocketServer

    Task->>Backend: write(line, len)
    alt s_in_write == true
        Backend-->>Task:（可重入防護 —— 捨棄）
    else
        Backend->>Server: isConnected()?
        alt 沒有用戶端連線
            Server-->>Backend: false
            Backend-->>Task:（靜默捨棄）
        else 用戶端已連線
            Server-->>Backend: true
            Backend->>Backend: s_in_write = true
            Backend->>Backend: ESP3DClient::newMsg(system, socket_server, data, len)
            Backend->>Server: process(msg)
            note over Server: 僅加入佇列（受互斥鎖保護），<br>實際傳送在 socket server 自己的任務上進行
            Backend->>Backend: s_in_write = false
        end
    end
```

### 行為

- **重用 `esp3dSocketServer`**，而非開啟第二個 TCP 伺服器。一行記錄會變成一個 `ESP3DMessage`，透過 `ESP3DClientType::socket_server` 路由，與其他任何導向 socket 的文字走相同路徑。
- **`process()` 只將資料加入佇列。** 實際的 socket 寫入稍後在 socket 伺服器自己的任務上進行（其直接傳送路徑保留給指令回覆，絕不用於這些系統來源的行）。因此 `write()` 可安全地從任何任務（包含 LVGL）呼叫。
- **廣播 id（a14 修正）。** `ESP3DClient::newMsg()` 會以時間戳記填入 `request_id`，而 socket 伺服器只傳送 id 為 0 或符合某個用戶端 socket 的訊息，因此這些記錄行被捨棄了。此後端現在會設定 `msg->request_id.id = 0`（廣播給每個已連線的用戶端）。
- **不依賴開機早期階段。** `isConnected()` 防護在 telnet 用戶端實際連線之前都會回傳 false。在此之前此後端什麼都不做。
- **可重入防護（`s_in_write`）。** 當傳送佇列已滿時，`ESP3DSocketServer::process()` 會呼叫 `esp3d_log_e()`。若沒有這層防護，該錯誤記錄會透過 `esp3d_log_output()` 重入 `telnet_log_write()`，在佇列持續額滿的情況下無限遞迴。

### 建置限制

`SOCKET_SERVER_SERVICE` 與 `SOCKET_CLIENT_SERVICE`（CNC-over-WiFi TCP）互斥。Telnet 後端無法與 CNC-over-WiFi 變體併用。相容性表格請見 [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 後端 4 — WebSocket

**檔案:** `main/modules/log/websocket/esp3d_log_websocket_backend.cpp`  
**需要:** `WIFI_SERVICE=ON`、`WEB_SERVICES=ON`,以及必須同時具备 `WS_SERVER_SERVICE=ON`(由 `cmake/sanity_check.cmake` 強制執行)  
**相依性:** 透過 `websocket_server/esp3d_ws_data_service.h` 的 `ESP3DWsDataService`、透過 `esp3d_client.h` 的 `ESP3DClient`

### 行為

- **以 Telnet 後端重用 `esp3dSocketServer` 的相同方式重用 `esp3dWsServerDataService`**。每一行 log 會成為一則 `ESP3DMessage`,並透過 `ESP3DClientType::websocket_server` 路由。
- **呼叫路徑:`process()` → `BroadcastTxt()` → `pushMsgTxt()` → `httpd_ws_send_frame_async()`。** 最後一個呼叫是 ESP-IDF 的 `httpd` API,其設計目的就是在任何工作(task)中都能安全地呼叫——它會將訊框排入 httpd 伺服器自己的工作者佇列。`write()` 在任何工作中都是安全的,包括 LVGL。
- **沒有開機初期的相依性。** `isConnected()` 守衛在 WS 用戶端接上之前都會回傳 false。
- **廣播 id(a14 修正)。與 Telnet 相同,`msg->request_id.id = 0`:非零的 id 會讓 `process()` 推送到那個(不存在的)socket。在有驗證的情況下,廣播資料只會送到已授權的 `/wsdata` socket(參見 [websocket_server.md](websocket_server.md));`process()` 從不呼叫驗證服務,因此 log 工作不可能在它上面死結。
- **可重入守衛(`s_in_write`),比 Telnet 的更嚴格。** `process()` 在*每一次*呼叫時都會無條件地呼叫 `esp3d_log()`(不只是在失敗時)。若沒有這個守衛,第一次的後端呼叫就會立刻透過 `esp3d_log_output()` 再次進入 `ws_log_write()`,並無限遞迴。

### 建置限制

沒有任何 PiBot 變體預設附帶 `WS_SERVER_SERVICE=ON`——所有 WiFi 變體都使用 `SOCKET_CLIENT_SERVICE`,而它與 `WS_SERVER_SERVICE` 互斥。測試這個後端需要一個暫時的自訂變體。在建置這類變體時,也請一併啟用 `WEBUI_SERVER=ON`,以避免 `esp3d_http_service.cpp` 中在 `WS_SERVER_SERVICE=ON` + `WEBUI_SERVER=OFF` 時出現的無關編譯缺口。

---

## 後端 5 — USB CDC #1(a14)

**檔案:** `main/modules/log/usb_cdc/esp3d_log_usb_cdc_backend.cpp`
**需要:** `USB_CDC_DEVICE_SERVICE=ON`(由 `cmake/sanity_check.cmake` 強制執行;具原生 USB 的 ESP32-S2 / S3 開發板)
**相依性:** `usb_cdc_device` 驅動程式(`usb_cdc_device_connected()`、`USB_CDC_DEVICE_PORT_LOG`)、FreeRTOS 靜態串流緩衝區與工作

原生 USB 裝置會提供兩個 CDC 連接埠:CDC #0 承載命令(USB CDC 命令用戶端),CDC #1 承載 log。兩者的工作階段彼此獨立。設計與 SD 後端相同:

- **`write()` 永不阻塞,也永不碰觸 USB。** 它會將該行複製到靜態的 4 KB 串流緩衝區,或在緩衝區已滿時將其丟棄並計數。
- **一個低優先序的寫入工作**(`usb_log`,3 KB 靜態堆疊,`tskIDLE_PRIORITY + 1`,核心 0)會以 256 位元組為區塊將緩衝區排空到 CDC #1,每 50 ms 醒來一次,**且僅在終端機開啟並持有該連接埠(DTR)時才作用**。對於不讀取的主機,每次寫入最多只等待 100 ms。
- **開機行的資料會保留。** 在連接埠被打開之前所記錄的行(開機、TinyUSB 尚未安裝)會留在緩衝區中直到其容量上限;之後的新行會被丟棄並計數,直到終端機讀取為止。當終端機開啟連接埠時,會收到 `===== log (reset reason: <reason>) =====` 標記;被丟棄的行會回報為 `[log] N line(s) dropped (log buffer full)`。
- **這個後端從不安裝 TinyUSB。** 全域驅動程式是由 USB CDC 命令用戶端安裝的,這就是為什麼需要 `USB_CDC_DEVICE_SERVICE`。ROM / 開機載入程式的輸出與 panic 訊息都無法取得。
- **沒有遞迴:**`write()` 與 USB 寫入路徑都不會呼叫 `esp3d_log`,因此不需要可重入守衛。

參見 [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md),「Native USB Device」。

---

## 可重入守衛比較

| 後端 | 是否有守衛 | 再進入的觸發原因 |
|---|---|---|
| Serial (0) | 無 | `esp_log_write()` 不會回呼到 `esp3d_log` |
| SD 卡 (1) | 無 | SD 檔案系統操作不會回呼到 `esp3d_log` |
| 第二組 UART (2) | 無 | `uart_write_bytes()` 不會回呼到 `esp3d_log` |
| Telnet (3) | 有(`s_in_write`) | `esp3dSocketServer::process()` 在佇列已滿時呼叫 `esp3d_log_e()` |
| WebSocket (4) | 有(`s_in_write`) | `esp3dWsServerDataService::process()` 在每次呼叫時都呼叫 `esp3d_log()` |
| USB CDC (5) | 無 | `write()` 與 USB 寫入路徑都不會呼叫 `esp3d_log` |

---

## `-u esp3d_log_get_backend` 連結器旗標

`components/esp3d_log/CMakeLists.txt` 會新增:

```cmake
target_link_libraries(${COMPONENT_LIB} INTERFACE "-u esp3d_log_get_backend")
```

只要 `ESP3D_LOG_BACKEND != 0` 就會新增。**請勿移除此設定。** 若沒有它,後端 1–5 會無法連結,出現「undefined reference」錯誤,即使該後端的 `.cpp` 編譯完全正常。根本原因:ESP-IDF 會在此元件的函式庫之前掃描 `libmain.a`(這些後端位於其中),因此當看到 `esp3d_log.c.obj` 中的參照時,連結器已經走過 `libmain.a`,不會再回頭掃描。`-u` 旗標會從連結開始就強制將該符號視為「需要的」,無論掃描順序為何都會將後端物件從 `libmain.a` 中拉出——這是 ESP-IDF 自身元件所使用的相同手法。

> **切換 `ESP3D_LOG_BACKEND` 時,一律使用全新的建置目錄。** 累加建置可能會無聲地保留先前編譯的後端,並回報成功而沒有任何錯誤。

---

## 新增後端

1. **在 `main/modules/log/` 之下建立一個子目錄**(例如 `main/modules/log/mybackend/`)。

2. **實作四個函式**與工廠,遵循既有後端的模式:

```cpp
#include "esp3d_log_backend.h"

#if ESP3D_LOG || ESP3D_X_BENCHMARK

namespace {

void mybackend_init(void)   { /* open resources — or no-op */ }
void mybackend_flush(void)  { /* flush if buffered — or no-op */ }
void mybackend_deinit(void) { /* close/release — or no-op */ }

void mybackend_write(const char *data, int len) {
    if (!data || len <= 0) { return; }
    // Must never block. Drop on any busy condition.
    // Add a reentrancy guard (volatile bool s_in_write) if the
    // destination service internally calls any esp3d_log_* macro.
}

const esp3d_log_backend_t my_backend = {
    .init   = mybackend_init,
    .write  = mybackend_write,
    .flush  = mybackend_flush,
    .deinit = mybackend_deinit,
};

}  // namespace

extern "C" const esp3d_log_backend_t *esp3d_log_get_backend(void) {
    return &my_backend;
}

#endif
```

3. **指派一個數值**(例如 `6`),並在 `cmake/sanity_check.cmake` 中為任何需要的 CMake 服務旗標新增先決條件檢查。

4. **在 `main/CMakeLists.txt` 中註冊它**,放在 `ESP3D_LOG_BACKEND` 的條件區塊之下,以確保建置時永遠只會加入一個後端子目錄。

5. **撰寫文件**,寫在 `cmake/dev_tools.cmake`(列出後端的註解)以及 [esp3d_log.md](esp3d_log.md)(§4 的後端表格)中。

---

## 整合點

| 模組 | 關係 |
|---|---|
| [esp3d_log.md](esp3d_log.md) | 上層系統:呼叫這些後端的巨集、格式化管線、互斥鎖與 hook 機制 |
| `components/esp3d_log/esp3d_log_backend.h` | 定義 `esp3d_log_backend_t`——所有後端都要實作的介面 |
| `components/esp3d_log/esp3d_log.c` | 在初始化時呼叫 `esp3d_log_get_backend()`;在每次 log 事件時呼叫 `write()` 與 `flush()` |
| `main/modules/filesystem/esp3d_sd.h` | SD 後端 (1) 使用 `ESP3DSd::accessFS()` / `releaseFS()`——參見 [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) |
| [socket_server.md](socket_server.md) | Telnet 後端 (3) 相依於 `esp3dSocketServer` |
| [websocket_server.md](websocket_server.md) | WebSocket 後端 (4) 相依於 `esp3dWsServerDataService` |
| `cmake/dev_tools.cmake` | 設定 `ESP3D_LOG_BACKEND`(預設:`0`);註解中列出了所有有效值 |
| `cmake/sanity_check.cmake` | 強制執行後端 1、3、4 與 5 的服務先決條件 |
| `usb_cdc_device` 驅動程式 | USB CDC 後端 (5) 寫入 CDC #1;參見 [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) |
| `main/CMakeLists.txt` | 根據 `ESP3D_LOG_BACKEND` 只加入一個後端子目錄 |
