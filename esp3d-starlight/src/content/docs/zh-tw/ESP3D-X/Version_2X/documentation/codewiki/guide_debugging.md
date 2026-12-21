---
title: "除錯與測試"
---

# 除錯與測試
相關原始碼檔案

- [boards/pibot_pendant_v1_0/components/bsp/board_init.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/board_init.h)
- [boards/pibot_pendant_v1_0/components/bsp/control_event.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/control_event.h)
- [cmake/dev_tools.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake)
- [components/esp3d_log/CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/CMakeLists.txt)
- [components/esp3d_log/esp3d_log.c](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c)
- [components/esp3d_log/esp3d_log.h](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h)
- [components/esp3d_log/esp3d_log_backend.h](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log_backend.h)
- [components/esp3d_log/library.json](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/library.json)
- [docs/architecture/authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md?plain=1)
- [docs/features/features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md?plain=1)
- [docs/guides/esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md?plain=1)
- [main/display/components/panel_component.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp)
- [main/display/components/panel_component.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h)
- [main/modules/log/sd/esp3d_log_sd_backend.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/sd/esp3d_log_sd_backend.cpp)
- [main/modules/log/uart2/esp3d_log_uart2_backend.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/uart2/esp3d_log_uart2_backend.cpp)
- [main/modules/log/websocket/esp3d_log_websocket_backend.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/websocket/esp3d_log_websocket_backend.cpp)
- [sdkconfig](https://github.com/luc-github/ESP3D-X/blob/main/sdkconfig)
- [tools/bt_client/fluidnc_ble.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/bt_client/fluidnc_ble.py)
- [tools/bt_client/fluidnc_bt.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/bt_client/fluidnc_bt.py)
- [tools/fonts/Conversions.txt](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/Conversions.txt)
- [tools/fw_simulator/fluidnc.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fluidnc.py)
- [tools/fw_simulator/fw_simulator.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py)
- [tools/fw_simulator/grbl.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/grbl.py)

## 目的與範圍

本頁提供除錯與測試 PiBot CNC Pendant 韌體的實務指引。內容涵蓋集中式日誌系統、訊息佇列檢視、數值訂閱驗證、畫面切換除錯，以及通訊通訊協定的疑難排解。這些工具對於維持以 LVGL 為基礎的 UI 穩定性，以及與 FluidNC/grblHAL 控制器的即時通訊至關重要。

---

## 日誌系統

韌體使用一個專門的日誌元件 `esp3d_log`，支援多行輸出、時間戳記，以及可插拔的後端。

### 日誌等級設定

日誌等級定義於 `esp3d_log.h`，並透過 `cmake/dev_tools.cmake` 進行全域設定。

| 等級 | 巨集 | 說明 |
| --- | --- | --- |
| 0 | N/A | 停用日誌 |
| 1 | `esp3d_log_e` | 僅錯誤訊息 |
| 2 | `esp3d_log_w` | 警告與錯誤 |
| 3 | `esp3d_log_d` | 除錯、警告與錯誤 |
| 4 | `esp3d_log` | 所有訊息（Verbose） |

來源：[components/esp3d_log/esp3d_log.h#28-32](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L28-L32)[cmake/dev_tools.cmake#37-44](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L37-L44)

### 日誌實作

核心輸出函式 `esp3d_log_output` 負責多行拆解，並組裝成最終的緩衝區。它會在前面加上包含檔案名稱、行號與函式名稱的標頭 [components/esp3d_log/esp3d_log.c#200-201](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L200-L201) 對內部靜態格式化緩衝區的存取會受到 `s_log_mutex` 保護，以確保 UI 與通訊任務之間的執行緒安全 [components/esp3d_log/esp3d_log.c#49-50](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L50)

```
// Example usage in code
esp3d_log_d("Initializing %s at baud %d", client_name, baud);
esp3d_log_e("Failed to allocate message buffer");
```

系統還包含一個工具 `esp3d_log_u64_to_str`（別名為 `U64_STR(x)`），這是因為 ESP32 上某些標準函式庫的 `printf` 實作缺少 `%llu` 支援 [components/esp3d_log/esp3d_log.h#108-111](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L108-L111) 它使用 4 個輪替緩衝區，以便在同一行日誌中進行多次呼叫 [components/esp3d_log/esp3d_log.c#100-102](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L100-L102)

來源：[components/esp3d_log/esp3d_log.c#49-129](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L129)[components/esp3d_log/esp3d_log.h#108-118](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L108-L118)

### 進階設定與後端

開發者可以在 `cmake/dev_tools.cmake` 中調整日誌行為：

- `ESP3D_LOG_TIMESTAMP`：在每一行前面加上 `[+SSSSs.MMM]`（開機以來的秒／毫秒）[cmake/dev_tools.cmake#56-57](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L56-L57)
- `DISABLE_COLOR_LOG`：切換序列端點的 ANSI 色彩碼 [cmake/dev_tools.cmake#50-51](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L50-L51)
- `ESP3D_LOG_BUFFER_SIZE`：設定格式化後單行日誌的最大大小（預設為 512 位元組）[cmake/dev_tools.cmake#68-69](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L68-L69)
- `ESP3D_LOG_PREFIX`：預設為 `;`，如此透過共用 CNC 序列線輸出的日誌會被目標韌體視為註解 [components/esp3d_log/esp3d_log.h#50-52](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L50-L52)

韌體支援五種後端，於編譯時期透過 `ESP3D_LOG_BACKEND` 選擇[components/esp3d_log/esp3d_log.h#37-41](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h#L37-L41)：

1. Serial（0）：透過 `esp_log_write` 的標準 UART 輸出[components/esp3d_log/CMakeLists.txt#25-26](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/CMakeLists.txt#L25-L26)
2. SD Card（1）：將日誌寫入 SD 卡 [main/modules/log/sd/esp3d_log_sd_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/sd/esp3d_log_sd_backend.cpp#L1-L10)
3. UART2（2）：輸出到次要 UART 埠 [main/modules/log/uart2/esp3d_log_uart2_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/uart2/esp3d_log_uart2_backend.cpp#L1-L10)
4. Telnet（3）：透過 Telnet 連線串流日誌 [main/modules/log/telnet/esp3d_log_telnet_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/telnet/esp3d_log_telnet_backend.cpp#L1-L10)
5. WebSocket（4）：將日誌廣播給已連線的 WebSocket 用戶端 [main/modules/log/websocket/esp3d_log_websocket_backend.cpp#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/log/websocket/esp3d_log_websocket_backend.cpp#L1-L10)

來源：[cmake/dev_tools.cmake#59-69](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L59-L69)[components/esp3d_log/CMakeLists.txt#3-10](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/CMakeLists.txt#L3-L10)[docs/guides/esp3d_log_guide.md#101-110](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md?plain=1#L101-L110)

---

## 除錯訊息佇列

### 佇列架構總覽

通訊系統依賴實作於 `ESP3DClient` 基底類別中的雙佇列架構（RX 與 TX）。

標題：訊息佇列程式碼實體

```mermaid
flowchart TD
    subgraph Consumer
        GCODE["GcodeHandler"]
    end
    subgraph subGraph1 ["ESP3DClient 基底類別"]
        RXQ["_rx_queue (std::deque)"]
        TXQ["_tx_queue (std::deque)"]
        RXM["_rx_mutex"]
        TXM["_tx_mutex"]
        ADDRX["addRxData()"]
        POPRX["popRx()"]
    end
    subgraph subGraph0 ["傳輸實作"]
        SERIAL["ESP3DSerialClient"]
        USB["ESP3DUsbSerialClient"]
        BT["ESP3DBTSerialClient"]
        BLE["ESP3DBTBleClient"]
    end
    SERIAL --> ADDRX
    USB --> ADDRX
    ADDRX --> RXQ
    RXQ --> POPRX
    POPRX --> GCODE
    RXM -.-> RXQ
    TXM -.-> TXQ
```

Sources:[main/core/esp3d_client.cpp#34-247](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_client.cpp#L34-L247)[docs/architecture/connection_management.md#52-58](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md?plain=1#L52-L58)

### 檢查佇列狀態

To debug communication lag or "stuck" commands, developers can inspect the queue sizes and memory usage using `getRxMsgsCount()` and `getTxMsgsCount()`[main/core/esp3d_client.cpp#114-147](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_client.cpp#L114-L147)

---

## 除錯數值訂閱

The `esp3dTftValues` service is a pub/sub system for real-time CNC data (positions, overrides, status).

Title: Value Subscription Data Flow

```mermaid
flowchart LR
    subgraph subGraph2 ["UI 訂閱者"]
        JOG["JogScreen::on_value_changed"]
        STAT["StatusScreen::on_value_changed"]
    end
    subgraph subGraph1 ["註冊表：ESP3DValues"]
        VAL_SET["set_value(ESP3DValuesIndex, value)"]
        MAP["_values_map"]
    end
    subgraph subGraph0 ["資料來源"]
        PARSER["GcodeHandler::processStatus()"]
    end
    PARSER --> VAL_SET
    VAL_SET --> MAP
    MAP --> JOG
    MAP --> STAT
```

### 常見的除錯模式

1. 追蹤訂閱：每次回呼被觸發時都記錄日誌，以確認剖析器有正確地取出資料。
2. 驗證取消訂閱：確認在 `prepareForDestruction()` 中有呼叫 `unsubscribe()`。若未如此做，當 pub/sub 系統嘗試對已刪除的畫面物件呼叫方法時就會導致當機 [main/display/cnc/screens/jog_screen.cpp#1123-1161](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/jog_screen.cpp#L1123-L1161)

來源：[main/display/cnc/screens/jog_screen.cpp#1123-1161](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/jog_screen.cpp#L1123-L1161)[docs/architecture/connection_management.md#52-58](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md?plain=1#L52-L58)

---

## UI 元件除錯：PanelComponent

`PanelComponent` 管理搭配旋轉編碼器導覽的互動式元素。一個常見的問題是「幽靈導覽」，也就是上一個畫面的編碼器脈波影響到新的畫面。建構子會明確呼叫 `VirtualButtonsComponent::resetEncoderSteps()` 來防止這種情況 [main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45)

### 編碼器模式除錯

`PanelComponent` 有兩種運作模式：`PANEL_NAVIGATION_MODE` 與 `PANEL_EDITING_MODE`[main/display/components/panel_component.h#34-35](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L34-L35) 如果某個項目對編碼器沒有反應，請檢查呼叫 `enableEncoderFor()` 時是否使用了正確的模式 [main/display/components/panel_component.cpp#333-356](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L333-L356)

來源：[main/display/components/panel_component.cpp#29-62](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L29-L62)[main/display/components/panel_component.h#34-53](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L34-L53)

---

## 測試工具

### 韌體模擬器

`tools/fw_simulator/` 目錄內含用於模擬 CNC 控制器（Marlin、Grbl、FluidNC）的 Python 腳本。這讓你能在沒有實體 CNC 硬體的情況下測試手持盒 [tools/fw_simulator/fw_simulator.py#1-11](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py#L1-L11)

- `fw_simulator.py`：主要進入點。它會偵測序列埠，並將 G-code 導向對應的韌體邏輯 [tools/fw_simulator/fw_simulator.py#12-32](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py#L12-L32)
- `fluidnc.py`：模擬 FluidNC 的狀態回報與 Jog 命令。

來源：[tools/fw_simulator/fw_simulator.py#1-75](https://github.com/luc-github/ESP3D-X/blob/main/tools/fw_simulator/fw_simulator.py#L1-L75)

### 建置系統與開發工具

`cmake/dev_tools.cmake` 檔案提供了數個有助於開發的旗標：

- `NO_CONNECTION_LOCK`：在開發版建置中設為 `1`，即使未連接 CNC 也能讓 UI 保持可操作 [cmake/dev_tools.cmake#83-88](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L83-L88)
- `ESP3D_SNAPSHOT_FEATURE`：啟用 LVGL snapshot API，可將畫面傾印至 SD 卡 [cmake/dev_tools.cmake#74-75](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L74-L75)
- `-Werror=unused-variable`：於編譯時強制啟用，以確保程式碼的整潔 [cmake/dev_tools.cmake#11](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L11-L11)

來源：[cmake/dev_tools.cmake#1-90](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L1-L90)

---

## 疑難排解檢查清單

| 症狀 | 可能原因 | 除錯步驟 |
| --- | --- | --- |
| UI 凍結 | Mutex 死結 | 檢查 `esp3d_log` 輸出中 `s_log_mutex` 的使用方式 [components/esp3d_log/esp3d_log.c#49-50](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L50) |
| 切換畫面時當機 | 未取消訂閱 | 確認 `esp3dTftValues.unsubscribe` 已在 `prepareForDestruction` 中被呼叫。 |
| 位置資料過期 | 解析器失敗 | 使用 `fw_simulator.py` 傳送已知的狀態字串，並檢查記錄輸出。 |
| 無序列通訊 | 鮑率不符 | 檢查 `ESP3D_LOG` 是否有 "Serial initialized"，並確認 NVS 設定。 |
| 編碼器幽靈點擊 | 緩衝區未清空 | 確認 `PanelComponent` 建構子會清空編碼器緩衝區 [main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45) |

來源：[main/core/esp3d_client.cpp#42-80](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_client.cpp#L42-L80)[main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45)[cmake/dev_tools.cmake#83-88](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L83-L88)[components/esp3d_log/esp3d_log.c#49-50](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c#L49-L50)
