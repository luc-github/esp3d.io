---
title: "網路掃描畫面"
---

# 網路掃描畫面

## 簡介

**網路掃描畫面**模組提供三個非同步的掃描與選取畫面，可讓使用者直接從 pendant 的觸控螢幕探索並設定網路端點。每個畫面會掃描不同類型的網路目標，以可捲動的清單呈現結果，並在開始建立連線之前，先將使用者的選擇保存到 NVS。

| 畫面 | 檔案 | 建置條件 | 目標 |
|---|---|---|---|
| `wifiScanScreen` | `wifi_scan_screen.cpp` | `ESP3D_WIFI_FEATURE` | WiFi 存取點（802.11） |
| `scanBTScreen` | `scan_bt_screen.cpp` | `ESP3D_BT_SERIAL_FEATURE \|\| ESP3D_BT_BLE_FEATURE` | Bluetooth Classic / BLE 裝置 |
| `serverScanScreen` | `server_scan_screen.cpp` | `ESP3D_IP_CNC_CLIENT_FEATURE` | 透過 mDNS 探索到的 CNC 伺服器 |

三個畫面共用完全相同的結構模式：以 `ListMenuScreen` 為基底、在 LVGL 執行緒之外執行的 FreeRTOS 掃描任務、以輪詢方式檢查完成狀態的計時器、載入動畫，以及三個虛擬按鈕（**Select / Refresh / Back**）。以下各節將先說明共用的架構，再分別記錄每個畫面的特殊設計。

---

## 架構總覽

```mermaid
graph TB
    subgraph UI_Framework["UI 框架（LVGL - Core 1）"]
        UM["UIManager"]
        GS["GenericScreen"]
        LMS["ListMenuScreen"]
        LMC["ListMenuComponent"]
        VBC["VirtualButtonsComponent"]
    end

    subgraph network_scan_screens["network_scan_screens（目前模組）"]
        WSS["wifiScanScreen\nwifi_scan_screen.cpp"]
        BTS["scanBTScreen\nscan_bt_screen.cpp"]
        SSS["serverScanScreen\nserver_scan_screen.cpp"]
    end

    subgraph Dependencies["外部相依性"]
        WIFI["ESP3DWifiClient\nesp3d_wifi_client.h"]
        BT_S["ESP3DBTSerialClient\nesp3d_bt_serial_client.h"]
        BT_B["ESP3DBTBleClient\nesp3d_bt_ble_client.h"]
        NET["ESP3DNetwork\nesp3d_network.h"]
        mDNS["ESP3DmDNS\nesp3d_mdns.h"]
        SOCK["ESP3DSocketClient\nesp3d_socket_client.h"]
        WS["ESP3DWebsocketClient\nesp3d_websocket_client.h"]
        SETT["ESP3DSettings\nesp3d_settings.h"]
        TRANS["ESP3DTranslationService"]
        INP["inputScreen"]
        MSG["messageBoxScreen"]
        CONN["connectionStatusScreen"]
    end

    LMS -->|繼承| GS
    LMS -->|擁有| LMC
    GS -->|擁有| VBC
    GS -->|註冊於| UM

    WSS -->|例項化| LMS
    BTS -->|例項化| LMS
    SSS -->|例項化| LMS

    WSS -->|透過…掃描| WIFI
    WSS -->|檢查模式| NET
    WSS -->|密碼透過| INP
    WSS -->|透過…連線| SOCK
    WSS -->|透過…連線| WS
    WSS -->|導覽至| CONN

    BTS -->|透過掃描| BT_S
    BTS -->|透過掃描| BT_B
    BTS -->|檢查模式| NET
    BTS -->|PIN 透過| INP

    SSS -->|透過探索| mDNS
    SSS -->|檢查模式| NET
    SSS -->|透過連線| SOCK
    SSS -->|透過連線| WS

    WSS -->|讀取／寫入| SETT
    BTS -->|讀取／寫入| SETT
    SSS -->|讀取／寫入| SETT

    WSS -->|錯誤透過| MSG
    BTS -->|錯誤透過| MSG
    SSS -->|錯誤透過| MSG

    WSS -->|i18n| TRANS
    BTS -->|i18n| TRANS
    SSS -->|i18n| TRANS
```

---

## 共同的生命週期模式

三個畫面都遵循相同的生命週期，由 LVGL 計時器與 FreeRTOS 任務所管理。

```mermaid
sequenceDiagram
    participant Caller as 呼叫端（例如 settings_list_screen）
    participant create_X as create()
    participant LVGL as LVGL / UIManager
    participant Task as FreeRTOS 掃描任務
    participant Timer as scan_check_timer（250 ms）
    participant User as 使用者

    Caller->>create_X: create()
    create_X->>create_X: 驗證無線模式
    create_X->>LVGL: new ListMenuScreen（初始 "loading" 項目）
    create_X->>LVGL: registerScreen(type, screen, prepareForDestruction) + onScreenDestroy 回呼
    create_X->>create_X: onScreenCreated()
    create_X->>LVGL: lv_timer 500 ms → start_xxx_scan()

    note over LVGL: 畫面可見、載入轉圈圖示顯示、按鈕隱藏

    LVGL->>Task: esp3d_task_create_unpinned(scan_task)
    LVGL->>Timer: lv_timer_create(scan_check_timer_cb, 250ms)

    Task-->>Task: 阻塞式掃描（WiFi / BT / mDNS）
    Task-->>LVGL: scan_completed = true、vTaskDelete()

    Timer->>LVGL: scan_check_timer_cb 觸發
    LVGL->>LVGL: destroy_loading_spinner()，重新啟用按鈕
    LVGL->>LVGL: updateItemList(results)，move_to_index(current)

    User->>LVGL: 觸控／編碼器 → 選取項目或按下按鈕

    alt 項目已確認（Select／觸控）
        LVGL->>LVGL: 儲存至 NVS
        LVGL->>LVGL: 啟動連線
        LVGL->>LVGL: ESP3D_TRANSITION_START → cleanup_timer_cb
    else 重新整理
        LVGL->>LVGL: start_xxx_scan()（先清除快取）
    else 返回
        LVGL->>LVGL: 清除快取，ESP3D_TRANSITION_START → settings
    end

    LVGL->>LVGL: prepareForDestruction()
    LVGL->>LVGL: UIManager::unregisterScreen()
    LVGL->>LVGL: 刪除 ListMenuScreen 執行個體
```

---

## 畫面切換與銷毀防護

這三個畫面都使用一致的一組巨集，以避免 LVGL 回呼與導覽切換之間發生 double-free 與競態條件。

```mermaid
stateDiagram-v2
    [*] --> Created : "create()"
    Created --> Scanning : "onScreenCreated() + start_xxx_scan()"
    Scanning --> Displaying : "scan_check_timer_cb (scan_completed)"
    Displaying --> Confirming : 使用者選取項目
    Confirming --> Destroying : "cleanup_timer_cb 觸發 - prepareForDestruction()"
    Displaying --> Destroying : "返回按鈕 - prepareForDestruction()"
    Scanning --> Error : "scan_result_valid=false - messageBoxScreen.show_error()"
    Error --> Destroying : 使用者確認

    Destroying --> [*] : "onScreenDestroy (LV_EVENT_DELETE) - 刪除 ListMenuScreen"
```

生命週期關鍵把關：

| 變數 | 用途 |
|---|---|
| `is_prepared_for_destruction_` | 由 `prepareForDestruction()` 設定；透過 `ESP3D_PREPARE_DESTRUCTION_GUARD` 防止重入 |
| `cleanup_executed_` | 防止清理主體執行超過一次 |
| `transition_timer` | 延遲的畫面切換；在建立下一個畫面之前由 `cleanup_timer_cb` 摧毀 |
| `cleanup_timer` | 補足按鈕放開與摧毀之間的空檔；由 `ESP3D_TRANSITION_START` 建立 |

---

## 元件相依性

```mermaid
graph LR
    subgraph network_scan_screens
        WSS["WiFi 掃描畫面"]
        BTS["藍牙掃描畫面"]
        SSS["伺服器掃描畫面"]
    end

    subgraph screen_base_infrastructure
        LMS["清單選單畫面"]
        GS["通用畫面"]
        LMC["清單選單元件"]
        VBC["虛擬按鈕元件"]
    end

    subgraph modal_dialog_screens
        INP["輸入畫面"]
        MSG["訊息方塊畫面"]
    end

    subgraph connection_status_screen
        CONN["連線狀態畫面"]
    end

    WSS --> LMS
    BTS --> LMS
    SSS --> LMS
    LMS --> GS
    LMS --> LMC
    GS --> VBC

    WSS --> INP
    BTS --> INP
    WSS --> MSG
    BTS --> MSG
    SSS --> MSG
    WSS --> CONN
```

> 關於 `ListMenuScreen`、`GenericScreen`、`ListMenuComponent` 與 `VirtualButtonsComponent`,請參閱 [screen_base_infrastructure](screen_base_infrastructure.md)。
>
> 關於 `inputScreen` 與 `messageBoxScreen`,請參閱 [modal_dialog_screens](modal_dialog_screens.md)。
>
> 關於在 WiFi 憑證確認後所使用的連線後狀態畫面,請參閱 [connection_status_screen](connection_status_screen.md)。

---

## 資料結構

每個畫面都定義了一個私有的 `struct`,用来存放各項目（per-item）的資料。此 struct 會透過 `ListMenuComponent` 中以 `void*` 為基礎的項目 API 以一般化的方式傳遞；顯示回呼函式再將其轉換回具體型別。

```mermaid
classDiagram
    class WifiApInfo {
        +string ssid
        +string signal_str
        +int32_t signal
        +bool is_protected
    }

    class BTDeviceInfo {
        +string address
        +string display
        +string signal_strength
    }

    class ServerInfo {
        +string hostname
        +string ip_addr
        +string port_str
        +uint32_t port_num
        +bool found
    }
```

`ServerInfo::found`（a14）對於已新增至清單的已儲存伺服器來說是 `false`，即使它並未回應 mDNS 掃描。

---

## 共用的非同步掃描基礎設施

下列資料流在三種畫面中完全相同。只有阻塞式的 API 呼叫與結果型別不同。

```mermaid
flowchart TD
    subgraph LVGL_Thread["LVGL 執行緒（核心 1）"]
        A["start_xxx_scan()"] --> B["清空清單\n將標題更新為掃描中"]
        B --> C["create_loading_spinner\n隱藏全部 3 個按鈕"]
        C --> D["esp3d_task_create_unpinned\n（xxx_scan_task，4096 B 堆疊）"]
        D --> E["lv_timer_create\n（scan_check_timer_cb，250 ms）"]
        E --> F{掃描完成？}
        F -->|否，進入下一個 tick| F
        F -->|是| G["stop_xxx_scan\ndestroy_loading_spinner\n顯示全部 3 個按鈕"]
        G --> H["updateItemList(results)\nmove_to_index(current_config)"]
    end

    subgraph FreeRTOS_Task["FreeRTOS 任務（未綁定核心）"]
        T["阻塞式掃描 API\nesp_wifi_scan_start\nbtClient.scan\nesp3dmDNS.servicesScan"] --> R["建立本地結果向量\n移至靜態儲存區"]
        R --> S["scan_completed = true\nvTaskDelete(nullptr)"]
    end

    D -.->|建立| T
    S -.->|由……輪詢的旗標| F
```

### 記憶體安全

所有掃描任務都會防範結果向量（result-vector）成長時拋出的 `std::bad_alloc`。一旦配置失敗，迴圈就會中斷，並顯示到目前為止已收集到的項目。`ListMenuScreen` 是以 `new (std::nothrow)` 建構，並在向 `UIManager` 註冊之前先行驗證；若結果為 null，則維持原本的畫面不變。

```cpp
// Pattern used in all three scan tasks:
try {
    local_xxx.emplace_back(...);
} catch (const std::exception &e) {
    esp3d_log_e("OOM: %s — keeping %d entries", e.what(), local_xxx.size());
    break;
}
```

---

## 按鈕佈局

這三個畫面都使用相同的三按鈕配置。

```
┌──────────┬──────────┬──────────┐
│  Select  │ Refresh  │   Back   │
│ (ok_b)   │(refresh_b│ (back_b) │
│ Button 0 │ Button 1 │ Button 2 │
└──────────┴──────────┴──────────┘
```

| 按鈕 | 按下音效 | 放開時的動作 |
|---|---|---|
| 0 – 選擇 | `ESP3D_SELECTION_BEEP` | 針對聚焦中的項目呼叫 `onXxxItemClick` |
| 1 – 重新整理 | `ESP3D_SELECTION_BEEP` | 清除快取，重新執行掃描 |
| 2 – 返回 | `ESP3D_BACK_BEEP` | 清除快取，切換至 `settings` |

這三個按鈕在掃描進行時會透過 `show_button(N, false)` 隱藏，並在 `destroy_loading_spinner()` 中恢復顯示。

---

## WiFi 掃描畫面（`wifiScanScreen`）

### 用途

掃描可見的 802.11 存取點，依訊號強度（由強到弱）排序顯示，並讓使用者透過選擇 AP 來進行連線。受保護的網路會透過 `inputScreen` 觸發密碼輸入提示。

### 無線模式支援

此畫面在建立時會先進行無線模式檢查。它在掃描時會處理三種不同的 WiFi 驅動程式狀態：

| 無線模式 | 掃描時的驅動程式狀態 | 行為 |
|---|---|---|
| `wifi_sta` | STA 執行中 | 直接執行 `esp_wifi_scan_start()` |
| `wifi_ap_config` | 僅 AP（`WIFI_MODE_AP`） | 暫時切換為 `WIFI_MODE_APSTA`；掃描後還原為 `WIFI_MODE_AP` |
| 任意（SSID 為空／未初始化） | 已停止或未初始化 | 完整執行 `esp_wifi_init()` + `set_mode(STA)` + `start()`；掃描後予以拆除 |

### 清單項目版面配置

```
┌─────────────────────────────────────────────────────────┐
│ [✓]  MyNetwork                          75%  [lock]     │
│      OpenNetwork                        60%             │
│      AnotherAP                          30%  [lock]     │
└─────────────────────────────────────────────────────────┘
  ↑                                        ↑    ↑
  LV_SYMBOL_OK (active SSID)          signal  lock icon
```

- **目前的 SSID**（對應 `esp3d_sta_ssid` NVS 值）：以 `LV_SYMBOL_OK` 圖示搭配 `ESP3D_INDICATOR_SUCCESS_COLOR` 顯示
- **鎖定圖示**（`ESP3D_SYMBOL_LOCK`）：當 `authmode != WIFI_AUTH_OPEN` 時顯示
- 過長的 SSID 會以 `LV_LABEL_LONG_DOT` 截斷；當出現訊號百分比及／或鎖定圖示時，標籤寬度會動態縮小

### 選擇與憑證流程

```mermaid
flowchart TD
    A[使用者選取 AP] --> B{是否有密碼保護？}
    B -->|否| C[將 SSID 寫入 NVS\n清除 NVS 中的密碼]
    B -->|是| D[儲存清單選取索引\n從 NVS 讀取目前密碼]
    D --> E["inputScreen::show_text_input\n（取消會返回 wifi_scan）"]
    E -->|onPasswordOK| F[將 SSID 與密碼寫入 NVS]
    C --> G["寫入 esp3d_radio_mode = wifi_sta\nsetModeAsync(wifi_sta)"]
    F --> G
    G --> H["導覽至 connectionStatusScreen\n（return_screen = settings、\nopen_server_scan_when_connected = true）"]
```

`open_server_scan_when_connected`（a14）：WiFi 一連線成功，若輸出為 WiFi IP CNC 用戶端且尚未儲存任何伺服器位址，連線狀態畫面便會跳至伺服器掃描畫面，讓 WiFi 設定續接伺服器選擇的步驟。

**手動輸入（a14）。** 清單的第一列永遠是「手動輸入」項目（`APInfo::is_manual`），供隱藏的 SSID 或掃描看不到的存取點使用。OK 會開啟一個已預填已儲存 SSID 的文字輸入框；`onManualSsidOK()` 會像清單選取一樣儲存該 SSID，接著 `scheduleManualPasswordInput()` 在畫面返回後，由一個短計時器開啟密碼輸入（允許空密碼：手動輸入的 SSID 其安全性未知）。整個流程的結尾與清單中的 AP 相同。在任一步驟取消都會返回掃描結果且不儲存。

> 此處使用 `setModeAsync()` 而非同步的 `setMode()`，以避免在 WiFi 重新連線期間（`xEventGroupWaitBits(portMAX_DELAY)`，最多重試 10 次）阻塞 LVGL 任務。

### 掃描結果快取

`scanned_aps_` 在切換到 `inputScreen` 時會**保留**，因此取消時可立即還原清單。`saved_selection_` 索引會將反白標示還原到先前聚焦的項目。快取只會在 **Refresh** 或 **Back** 時清除。

### 寫入的 NVS 鍵值

| 設定索引 | 寫入的值 |
|---|---|
| `esp3d_sta_ssid` | 所選 AP 的 SSID |
| `esp3d_sta_password` | 密碼（開放網路為空） |
| `esp3d_radio_mode` | `wifi_sta`（確保 `begin()` 在下次開機時自動連線） |

### 掃描任務

```mermaid
flowchart LR
    T["wifi_scan_task\n(FreeRTOS,未綁定核心)"] --> S["esp_wifi_scan_start\n(阻塞式,最多 15 個 AP)"]
    S --> G["esp_wifi_scan_get_ap_records\nesp_wifi_clear_ap_list"]
    G --> F["篩選:getSignal > 0\n排序:依 RSSI 數值降序"]
    F --> C["scanned_aps_ = std::move(local_aps)"]
    C --> R["若 scan_was_ap_config 則還原 WIFI_MODE_AP\n若 scan_started_driver 則停止/去初始化驅動程式"]
    R --> D["scan_completed = true\nvTaskDelete"]
```

---

## 藍牙掃描畫面（`scanBTScreen`）

### 用途

掃描附近的藍牙 Classic（SPP）或 BLE（GATT）裝置，並讓使用者選取其中一個作為 CNC 主機。BT Classic 需要確認 PIN 碼（留空即為 `SEC_NONE`）；BLE 則直接使用通訊協定堆疊本身的配對機制進行連線。

從 BT 掃描返回設定畫面的流程包裹在 `try` / `catch` 之中（a14）：`createScreen()` 中發生的例外會被記錄下來，而不會導致程式終止。每個項目都會記錄其 `signal_strength`。

### 倒數計時器

由於 BT 掃描有已知的最長掃描時間（由 `getScanMaxDuration()` 傳回），spinner 標籤會顯示即時倒數。每次 `scan_check_timer_cb` 觸發時，都會以 `(scan_max_duration - elapsed_ms) / 1000` 重新計算剩餘秒數並更新標籤。

### 清單項目版面配置

```
┌─────────────────────────────────────────────────────────┐
│ [✓]  None                                               │
│ [✓]  FluidNC CNC  (currently connected, inserted)       │
│      Printer001                                  88%    │
│      OtherDevice                                 45%    │
└─────────────────────────────────────────────────────────┘
```

- **None**（MAC `00:00:00:00:00:00`）：一律排在最前面；不會選取任何主機
- **目前已連線的裝置**：若未出現在掃描結果中，則插入至位置 1，且不顯示訊號百分比
- 名稱經過 `str_trim` 後為空的裝置，會從結果集中捨棄

### BT Classic PIN 流程

```mermaid
flowchart TD
    A[使用者選取 BT Classic 裝置] --> B[儲存 selected_index_\n並記錄 pending_address_ 與 pending_name_]
    B --> C["從 NVS 讀取目前的 PIN\ninputScreen::show_pin_input\n（allow_empty=true 表示 SEC_NONE）"]
    C -->|onBtPinOK| D[將 PIN 寫入 NVS\n將 MAC 位址寫入 NVS]
    D --> E["btSerialClient.clearBondedDevices\nbtSerialClient.connect"]
    E --> F["前往設定畫面\n透過 lv_timer 100 ms"]
    C -->|取消| G[還原 saved_selection_\n返回 scan_bt 清單]
```

### BLE 流程

選取 BLE 會立即儲存位址並呼叫 `btBleClient.connect()`。不會顯示任何子畫面。`refresh_visible_items()` 會在現有清單上就地更新作用中裝置的標記。

### 手動輸入（a14）

在「None」之後，清單中會有一則「Enter manually」項目（位址哨兵值 `MANUAL_ENTRY_ADDRESS = "manual"`，永遠不是有效的 BT 位址），供掃描找不到的主機使用。`openManualAddressInput()` 會開啟一個文字輸入框，並預先填入已儲存的主機位址；`validateBTAddress` 接受 `AA:BB:CC:DD:EE:FF`、`AA-BB-CC-DD-EE-FF` 或 `AABBCCDDEEFF`（大小寫皆可），並拒絕其他任何格式（錯誤嗶聲）。`onManualAddressOK()` 在位址與已儲存位址相同時會保留已儲存的名稱（`manualHostName()`），接著：**BLE** 會儲存位址並連線，與清單中的裝置相同；**BT Serial** 會設定 `manual_pin_pending_` 並開啟 PIN 輸入，然後儲存位址 + PIN 並連線。在任一步驟取消都會返回掃描畫面且不儲存。已儲存的主機位址也可從設定清單（「BT Host Address」）中編輯。

### 寫入的 NVS 鍵值

| 模式 | 設定索引 | 值 |
|---|---|---|
| BT Serial | `esp3d_btserial_address` | MAC 位址字串 |
| BT Serial | `esp3d_btserial_pin` | PIN 字串（空值 = `SEC_NONE`） |
| BT BLE | `esp3d_btble_address` | MAC 位址字串 |

### 掃描任務

```mermaid
flowchart LR
    T["bt_scan_task\n(FreeRTOS，未綁定核心)"] --> S["btSerialClient.scan\n或 btBleClient.scan\n(阻塞)"]
    S --> F["篩選：去除空白後名稱不為空\n排序：RSSI 由大到小"]
    F --> A["在最前面插入 None\n若已連線裝置不在結果中，則插入位置 1"]
    A --> C["scanned_devices_ = std::move(local_devices)"]
    C --> D["scan_completed = true\nvTaskDelete"]
```

---

## 伺服器掃描畫面（`serverScanScreen`）

### 目的

使用 mDNS 服務探索在區域網路（LAN）上發現 CNC 伺服器。mDNS 服務類型是在建置時選定的：

- `ESP3D_SOCKET_CLIENT_FEATURE` → 查詢 `_telnet._tcp`
- `ESP3D_WS_CLIENT_SERVICE_FEATURE` → 查詢 `_ws._tcp`

使用者會選擇其中一台探索到的伺服器；該伺服器解析出的 IPv4 位址與連接埠會儲存到 NVS，並隨即發起連線。

### 清單項目版面配置

```
┌─────────────────────────────────────────────────────────┐
│ [✓]  fluidnc.local                                23    │
│      grblhal-machine.local                        80    │
└─────────────────────────────────────────────────────────┘
  ↑                                                  ↑
  hostname (mDNS service name)                    port
```

- **作用中的伺服器**：當 IP 與連接埠都符合 `esp3d_socket_client_address` / `esp3d_socket_client_port` 時，顯示 `LV_SYMBOL_OK`
- **已儲存但未回應的伺服器（a14）**：當某個伺服器已儲存但未出現在掃描結果中時，它仍會先加入清單，並以其 IP 作為名稱，讓使用者看得到目前的設定，並可加以確認或取代。該列會顯示 `LV_SYMBOL_WARNING`（警告色）而非核對符號，其標籤則以 `LV_OPA_50` 呈現灰暗效果（使用不透明度而非顏色，因為清單的選取樣式會覆寫子項的文字顏色，但不會覆寫不透明度）
- 連接埠採右對齊；主機名稱在需要時會以 `LV_LABEL_LONG_DOT` 截斷

### 選取流程

```mermaid
flowchart TD
    A[使用者選取伺服器] --> B["將 ip_addr 寫入\nesp3d_socket_client_address"]
    B --> C["將 port_num 寫入\nesp3d_socket_client_port"]
    C --> D{已連線至\n相同的 IP:port 嗎？}
    D -->|是| E["跳過 connect()\n避免 TLSF/lwIP 競態條件"]
    D -->|否| F["esp3dSocketClient.connect()\n或 esp3dWebsocketClient.connect()"]
    E --> G["ESP3D_TRANSITION_START\n導覽至設定"]
    F --> G
```

**手動輸入（a14）。** 第一列永遠是「手動輸入」項目（`is_manual`），供沒有 mDNS 的伺服器使用（例如純 Telnet 伺服器）。它會開啟位址輸入（預先填入已儲存的位址），接著——`manual_port_pending_`，位址保留在 `manual_address_`——開啟埠輸入（1–65535，預先填入已儲存的埠）。兩者都會被儲存，pendant 便會以與清單中伺服器相同的方式連線，然後畫面返回設定。在任何步驟取消都會返回掃描結果且不儲存。

> 已連線的保護機制可避免一個已知的當機：在作用中的 socket 上呼叫 `connect()` 會觸發 `closeSocket()`，而此時 lwIP 可能正在遞送封包。這會破壞 TLSF 的空閒區塊指標，並在幾秒後造成 `StoreProhibited` 例外。

### 寫入的 NVS 鍵值

| 設定索引 | 值 |
|---|---|
| `esp3d_socket_client_address` | 解析後的 IPv4 字串 |
| `esp3d_socket_client_port` | 埠號（uint32） |

### 掃描任務

```mermaid
flowchart LR
    T["server_scan_task\n(FreeRTOS，未綁定核心)"] --> M["esp3dmDNS.servicesScan\n(_telnet 或 _ws、_tcp)\n阻塞約 3 秒"]
    M --> I["遍歷記錄\n從 mdns_ip_addr_t 取出第一個 IPv4\nip4addr_ntoa 後立即複製"]
    I --> C["scanned_servers_ = std::move(local_servers)"]
    C --> D["scan_completed = true\nvTaskDelete"]
```

> `ip4addr_ntoa` 會回傳一個指向靜態緩衝區的指標。必須立即將該字串複製到 `std::string` 中，以避免指標失效所導致的錯誤。

---

## 完整連線設定資料流程

```mermaid
flowchart TD
    Start([設定畫面\n使用者點擊網路項目]) --> Open["開啟掃描畫面\ncreate()"]
    Open --> Scan["非同步掃描任務開始\n（延遲 500 ms）"]
    Scan --> List["結果顯示於\n可捲動清單"]
    List --> Select[使用者選取項目]
    Select --> Sub{需要驗證資訊嗎？}
    Sub -->|WiFi 受密碼保護| PW["inputScreen：WiFi 密碼\n（文字輸入）"]
    Sub -->|BT Classic| PIN["inputScreen：PIN\n（數字、allow_empty）"]
    Sub -->|WiFi 開放／BLE／Server| NVS[直接寫入 NVS]
    PW -->|onPasswordOK| NVS
    PIN -->|onBtPinOK| NVS
    NVS --> Connect["發起連線\nsetModeAsync / btClient.connect\n或 socketClient.connect"]
    Connect --> Nav{前往}
    Nav -->|WiFi| ConnStatus["connectionStatusScreen\nreturn_screen = settings"]
    Nav -->|BT Serial| SettingsScreen[設定畫面]
    Nav -->|BT BLE| ScanRefresh["原地重新整理清單\n停留在 scan_bt"]
    Nav -->|伺服器| SettingsScreen
```

---

## 與螢幕系統的整合

```mermaid
graph TB
    subgraph common_screens
        SBI["screen_base_infrastructure\nListMenuScreen, GenericScreen"]
        MDS["modal_dialog_screens\ninputScreen, messageBoxScreen"]
        CSS["連線狀態畫面"]
        SLS["設定選擇畫面"]
        NSS["network_scan_screens\n目前模組"]
        SYS["系統生命週期畫面"]
    end

    CNC["cnc_shared\nsettings_list_screen"] -->|開啟| NSS
    NSS -->|返回| CNC
    NSS -->|使用| SBI
    NSS -->|使用| MDS
    NSS -->|使用| CSS
```

`settings_list_screen.cpp` 中的**進入點**：

| 處理常式 | 開啟的畫面 |
|---|---|
| `onWifiSSIDClick` / `onForgetWifiClick` | `wifiScanScreen::create()` |
| BT 主機選取 / `onForgetBTHostClick` | `scanBTScreen::create()` |
| `onServerAddressClick` | `serverScanScreen::create()` |

---

## ESP32 限制

| 顧慮 | 緩解方式 |
|---|---|
| **LVGL 單執行緒規則** | 所有阻塞式的掃描呼叫都在專用的 FreeRTOS 任務中執行；LVGL 物件僅在 Core 1 上執行的 250 ms 檢查計時器回呼中被存取 |
| **RAM 碎片** | 結果向量使用 `emplace_back` 搭配 `try/catch`；清空後呼叫 `shrink_to_fit()`；`ListMenuScreen` 使用 `new (std::nothrow)` |
| **堆積記憶體診斷** | 每個 `create()`、`prepareForDestruction()` 與 `onScreenDestroy()` 都會記錄 `esp_get_free_heap_size()` |
| **堆疊大小** | 三個掃描任務都透過 `esp3d_task_create_unpinned` 使用 4096 位元組的堆疊 |
| **WiFi 驅動程式狀態** | `wifiScanScreen` 處理三種驅動程式狀態：STA 執行中、僅 AP（掃描期間採用 APSTA 替代方案），以及未初始化（完整初始化 + 啟動，掃描後拆除） |
| **重複連線當機** | `serverScanScreen` 在呼叫 `connect()` 之前會檢查 `isConnected() && same IP:port`，以避免 TLSF/lwIP 配置器中已知的競態問題 |
| **WiFi / BT 互斥** | 在此開發板上兩者無法同時啟用；`create()` 中的無線模式防護可避免開啟錯誤的掃描畫面 |

---

## 相關文件

- [screen_base_infrastructure](screen_base_infrastructure.md) — `ListMenuScreen`、`GenericScreen`、`ListMenuComponent`、`VirtualButtonsComponent`
- [modal_dialog_screens](modal_dialog_screens.md) — `inputScreen`（密碼／PIN 碼輸入）與 `messageBoxScreen`（錯誤對話框）
- [connection_status_screen](connection_status_screen.md) — WiFi 連線後的狀態畫面，含連線中的轉圈動畫與驗證失敗後的重試
- [screens_architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — 整體畫面系統設計與 `UIManager`
- [screen_transitions_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — 安全的計時器式畫面切換模式（`ESP3D_TRANSITION_START`、`ESP3D_CLEANUP_TIMER_BODY`）
- [connection_management](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — 傳輸層生命週期、無線模式與連線狀態
- [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — WiFi 與 BT 的版本排除項目與 RAM 預算
- [`docs/features/mdns.md`](mdns.md) — mDNS 註冊的服務（與 `serverScanScreen` 相關）
- [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — 堆積記憶體碎片化、WiFi 與 BT 的 RAM 配置
