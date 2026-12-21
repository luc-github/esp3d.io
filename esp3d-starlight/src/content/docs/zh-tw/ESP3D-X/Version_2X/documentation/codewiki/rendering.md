---
title: "渲染模組 — 開發者文件"
---

# 渲染模組 — 開發者文件

> **範圍：** `main/modules/rendering/` — 內部的訊息匯流接收端（sink），負責將命令派發給 CNC GCode 處理常式
> **最後更新：** 2026-09-03

---

## 總覽

渲染模組是一個內部的**傳輸用戶端**，負責將韌體訊息匯流橋接到目前作用中的 CNC GCode 處理常式。它遵循與所有實體傳輸（serial、BT、socket、WebSocket）相同的 `ESP3DClient` 契約，但並非將資料轉傳到外部裝置，而是在本地端將命令傳遞給 `esp3dGcodeHandler`。

它是必須在手持裝置（pendant）本身上執行之命令的最終傳遞點 — 由 GCode 回應觸發的畫面更新、狀態輪詢結果，以及類似的本地派發作業。

---

## 架構位置

```
ESP3DCommands / other clients
         │
         │  renderingClient.process(ESP3DMessage*)
         ▼
 ESP3DRenderingClient  ←── RX queue  (pthread_mutex protected)
         │
         │  FreeRTOS task  esp3d_rendering_rx_task  (10 ms poll)
         ▼
    esp3dGcodeHandler.processCommand(char*)
         │
         ▼
 Active CNC target  (FluidNC / grbl / grblHAL)
```

渲染用戶端位於**Communication Transports**（傳輸）層，與其他 `ESP3DClient` 實作並列。與它們不同，它沒有實體或網路端點 — 它是純粹的行程內接收端（sink）。

---

## 檔案結構

```
main/modules/rendering/
├── esp3d_rendering_client.h    — class declaration, global extern
└── esp3d_rendering_client.cpp  — implementation, FreeRTOS task entry
```

---

## 核心元件

### 類別 `ESP3DRenderingClient`

**檔案：** `main/modules/rendering/esp3d_rendering_client.h`

繼承自 `ESP3DClient`（請參見 [esp3d_core.md](esp3d_core.md)、`main/core/includes/esp3d_client.h`），該類別提供 RX/TX 訊息佇列原語與互斥鎖註冊。

```cpp
class ESP3DRenderingClient : public ESP3DClient {
 public:
  bool    begin();
  void    handle();
  void    end();
  void    process(ESP3DMessage* msg);
  void    flush();       // deprecated — no-op
  bool    started();
 private:
  TaskHandle_t      _xHandle;
  bool              _started;
  SemaphoreHandle_t _xGuiSemaphore;
  pthread_mutex_t   _rx_mutex;
};

extern ESP3DRenderingClient renderingClient;
```

`.cpp` 檔案中定義了單一全域實體 `renderingClient`。韌體其餘部分透過呼叫 `renderingClient.process(msg)` 將命令路由給它。

---

### 任務 `esp3d_rendering_rx_task`

**檔案：** `main/modules/rendering/esp3d_rendering_client.cpp`

由 `begin()` 建立的 FreeRTOS 任務進入點。以固定的 10 ms 間隔永久執行，每次 tick 呼叫 `renderingClient.handle()`。

```c
static void esp3d_rendering_rx_task(void *pvParameter) {
    while (1) {
        esp3d_hal::wait(10);
        renderingClient.handle();
    }
    vTaskDelete(NULL);  // never reached
}
```

任務參數取自 `tasks_def.h`：

| 常數 | 角色 |
|---|---|
| `ESP3D_RENDERING_RX_TASK_SIZE` | 堆疊大小（位元組） |
| `ESP3D_RENDERING_TASK_PRIORITY` | FreeRTOS 優先權 |
| `ESP3D_RENDERING_TASK_CORE` | CPU 核心親和性（0 或 1） |

> **LVGL 限制：** LVGL 只在 Core 1 上執行。請確認 `ESP3D_RENDERING_TASK_CORE` 未將此任務綁定到 Core 1，除非已與 LVGL 任務排程器明確協調。請參見 [screen_base_infrastructure.md](screen_base_infrastructure.md)。

---

## 生命週期

### `begin()`

1. 呼叫 `end()` — 即使是重新進入，也能確保乾淨的起始狀態。
2. 呼叫 `setRxMaxSize(4096)` — 將每則 RX 訊息上限設為 4 096 位元組。
3. 初始化 `_rx_mutex`（POSIX `pthread_mutex_t`），並透過 `setRxMutex()` 向基底類別註冊。
4. 建立 `_xGuiSemaphore`（FreeRTOS 互斥號誌）— 將 `handle()` 中的命令派發序列化。
5. 設定 `_started = true`。
6. 透過 `esp3d_task_create_pinned()` 產生 `esp3d_rendering_rx_task`。
7. 呼叫 `flush()`（無操作）。

成功時回傳 `true`。若互斥鎖或任務建立失敗，則回傳 `false` 並設定 `_started = false`。

### `end()`

1. 若已啟動：呼叫 `flush()`（無操作）、清除 `_started`、以 `clearRxQueue()` 清空 RX 佇列、等待 1 000 ms 讓進行中的作業完成，然後銷毀 `_rx_mutex`。
2. 若已設定，則透過 `vTaskDelete()` 刪除 FreeRTOS 任務控代。

### `flush()`

已棄用。目前是無操作。保留以符合其他傳輸方式所使用的 `ESP3DClient` 介面契約。

---

## 訊息流程

### `process(ESP3DMessage* msg)` — 傳入派發

由 `ESP3DCommands` 或任何其他用戶端呼叫，將命令傳遞給渲染用戶端。

1. **正常路徑：** `addRxData(msg)` 將訊息加入佇列。完成。
2. **佇列額滿時的復原：** 若 `addRxData` 失敗、`_started` 為 true 且佇列非空，此方法會將舊訊息出列並立即派發（`esp3dGcodeHandler.processCommand()` + `deleteMsg()`），直到釋放出足夠的位元組，然後重試 `addRxData`。
3. **失敗：** 若復原失敗或用戶端尚未啟動，訊息會以 `deleteMsg()` 刪除，並透過 `esp3d_log_e` 記錄錯誤。

此復原策略將新訊息的傳遞優先於維持背壓，這符合手持裝置的即時命令模型。

### `handle()` — 派發（由任務呼叫，每 10 ms 一次）

1. 若 `_started` 為 false 或 RX 佇列為空，則立即返回。
2. 取得 `_xGuiSemaphore`（阻塞式，`portMAX_DELAY`）。
3. 以 `popRx()` 從佇列彈出一則訊息。
4. 呼叫 `esp3dGcodeHandler.processCommand((char*)msg->data)`。
5. 以 `deleteMsg(msg)` 釋放該訊息。
6. 歸還 `_xGuiSemaphore`。

**每次 tick 處理一則訊息**是刻意設計。這能限制每次 tick 的 CPU 預算，並防止命令處理餓死其他任務。若未重新評估任務優先權預算，請勿在單次 `handle()` 呼叫中批次處理多則訊息。

---

## 執行緒安全

針對不同範圍使用了兩種獨立的鎖定原語：

| 原語 | 保護標的 | 備註 |
|---|---|---|
| `pthread_mutex_t _rx_mutex` | RX 佇列的入列／出列 | 透過 `setRxMutex()` 向 `ESP3DClient` 基底類別註冊 |
| `SemaphoreHandle_t _xGuiSemaphore` | `handle()` 中的 `esp3dGcodeHandler.processCommand()` 呼叫 | 防止重入式派發 |

號誌一律是在訊息從（受互斥鎖保護的）佇列中彈出*之後*才取得，因此這兩種原語不會死鎖 — RX 互斥鎖會在取得號誌之前先釋放。

---

## 相依性

| 相依項目 | 符號 | 定義於 |
|---|---|---|
| `ESP3DClient`（基底類別） | `addRxData`、`popRx`、`getRxMsgsCount`、`setRxMaxSize`、`setRxMutex`、`clearRxQueue`、`deleteMsg` | [esp3d_core.md](esp3d_core.md) — `main/core/includes/esp3d_client.h` |
| `esp3dGcodeHandler` | `processCommand(char*)` | [cnc_fluidnc.md](cnc_fluidnc.md) / [cnc_grbl.md](cnc_grbl.md) / [cnc_grblhal.md](cnc_grblhal.md) — `main/target/cnc/*/esp3d_gcode_handler_service.h` |
| `esp3d_hal::wait()` | 10 ms 任務延遲 | [esp3d_core.md](esp3d_core.md) — `main/core/includes/esp3d_hal.h` |
| `esp3d_task_create_pinned` | 核心綁定任務建立輔助函式 | `esp3d_task_create.h` |
| `ESP3DCommands` | 將訊息路由至此用戶端 | [esp3d_commands.md](esp3d_commands.md) — `main/core/includes/esp3d_commands.h` |
| `esp3d_log` / `esp3d_log_e` / `esp3d_log_w` | 結構化日誌巨集 | [esp3d_log.md](esp3d_log.md) — `components/esp3d_log/` |
| FreeRTOS | `TaskHandle_t`、`xSemaphoreCreateMutex`、`xSemaphoreTake`、`xSemaphoreGive`、`vTaskDelete` | ESP-IDF |
| `pthread_mutex_t` | RX 佇列用的 POSIX 互斥鎖 | ESP-IDF POSIX 層 |

---

## 與其他傳輸方式的關係

所有傳輸方式都實作 `ESP3DClient`。渲染用戶端是唯一沒有外部端點的：

| 傳輸方式 | 外部端點 | 文件 |
|---|---|---|
| `ESP3DSerialClient` | UART | [serial_client.md](serial_client.md) |
| `ESP3DBTSerialClient` | 藍牙 SPP | [bluetooth_serial.md](bluetooth_serial.md) |
| `ESP3DBTBleClient` | 藍牙 BLE GATT | [bluetooth_ble.md](bluetooth_ble.md) |
| `ESP3DUsbSerialClient` | USB OTG 序列埠 | [usb_serial.md](usb_serial.md) |
| `ESP3DSocketClient` | WiFi TCP | [socket_server.md](socket_server.md) |
| `ESP3DSocketServer` | WiFi TCP（伺服器） | [socket_server.md](socket_server.md) |
| `ESP3DWebsocketClient` | WebSocket | [websocket_client.md](websocket_client.md) |
| **`ESP3DRenderingClient`** | **本地 GCode 處理常式（行程內）** | **本檔案** |

關於哪些傳輸方式可以共存的建置期排除規則，会在 `cmake/sanity_check.cmake` 中強制執行，並記錄在主專案的 `docs/features/feature_resource_matrix.md`。

---

## 限制

- **本模組內不得呼叫 LVGL。** 渲染用戶端是路由到 GCode 處理常式，而非 UI 層。任何隨之而來的 LVGL 互動都必須在正確核心上的 GCode 處理常式內進行。
- **`handle()` 中除了等待號誌之外，不得有阻塞作業。** 重量級處理屬於 GCode 處理常式任務，而非此處。
- **記憶體：** `ESP3DMessage` 物件是在堆積上配置。負載內容須維持在 4 096 位元組的 RX 上限之內。在資源受限的建置（藍牙模式，約 10 KB 可用堆積）中，配置壓力最高。請參見主專案的 `docs/guides/esp32_memory_constraints.md`。
- **每次 tick 處理一則訊息**是設計上的負載限制。若未重新評估所有作用中傳輸方式的任務時序，請勿變更此設計。
