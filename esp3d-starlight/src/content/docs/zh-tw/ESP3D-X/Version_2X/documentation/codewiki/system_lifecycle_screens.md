---
title: "系統生命週期畫面"
---

# 系統生命週期畫面

## 簡介

**系統生命週期畫面**模組包含兩個環繞韌體運作生命期的畫面：首次開機時立即顯示的**啟動畫面**，以及每當從 SD 卡套用韌體、資源或設定更新時所顯示的**更新畫面**。這兩個畫面位於一般 CNC 工作流程導覽樹之外——它們由開機序列無條件進入，且僅在其一次性任務完成後才離開（切換至主畫面，或重新啟動）。

**來源檔案：**
- `main/display/screens/splash_screen.cpp`
- `main/display/screens/update_screen.cpp`

---

## 在整體開機序列中的角色

這兩個畫面佔據裝置生命週期中各自獨立、不重疊的階段：

```mermaid
sequenceDiagram
    participant Boot as ESP3DX::begin()
    participant Update as ESP3DUpdateService
    participant UI as tft_ui_task (核心 1)
    participant Splash as splashScreen
    participant UpdateScr as updateScreen
    participant Main as main_screen / status_screen

    Boot->>Update: detect() - 掃描 SD 上的 fw/config/resources 檔案
    alt 找到待處理的更新
        Boot->>UI: createScreen(ESP3DScreenType::update)
        UI->>UpdateScr: updateScreen::create()
        Boot->>Update: executeXxxUpdate(updateCallbackWithDisplay)
        Update-->>UpdateScr: updateCallbackWithDisplay(percent, status)
        UpdateScr-->>UI: esp3dXValues.set_value(update_progress / update_status)
        UpdateScr-->>UI: onUpdateValueChange() - 重新整理進度條
        alt 成功
            UpdateScr->>UI: showSuccess() - notifyUpdateCompletionRendered()
            Boot->>Boot: waitUpdateCompletionRendered() - esp_restart()
        else 失敗
            UpdateScr->>UI: showError() - 顯示 OK 按鈕
            UI-->>Boot: 使用者點擊 OK - esp_restart()
        end
    else 無更新
        Boot->>UI: createScreen(ESP3DScreenType::splash)
        UI->>Splash: splashScreen::create()
        Splash->>Splash: 載入巨集，啟動 1500 ms 計時器
        Splash->>Main: createScreen(ESP3DScreenType::main)
    end
```

---

## 模組架構

```mermaid
graph TD
    subgraph system_lifecycle_screens["system_lifecycle_screens（本模組）"]
        SS[splashScreen\nsplash_screen.cpp]
        US[updateScreen\nupdate_screen.cpp]
    end

    subgraph ui_core["UI 核心（請見 ui_core.md）"]
        XUI[ESP3DXUi\nesp3dXui]
        UIM[UIManager\nui_manager]
        GS[GenericScreen]
    end

    subgraph common_screens["常見畫面（請見 common_screens.md）"]
        VB[VirtualButtonsComponent]
    end

    subgraph core_platform["核心平台（請見 core_platform.md）"]
        VAL[ESP3DValues\nesp3dXValues]
        SET[ESP3DSettings\nesp3dXsettings]
        TR[ESP3DTranslationService\nesp3dTranslationService]
    end

    subgraph storage["儲存與更新（請參見 storage_and_configuration.md）"]
        UPD[ESP3DUpdateService\nesp3dUpdateService]
        MM[macroManager]
    end

    SS -->|set_current_screen| XUI
    SS -->|loadFromFile| MM
    SS -->|readByte macros_enabled| SET
    SS -->|lv_timer_create createScreen| GS

    US -->|new GenericScreen| GS
    US -->|getVirtualButtons| VB
    US -->|subscribe / unsubscribe| VAL
    US -->|set_value update_progress| VAL
    US -->|getPendingUpdate / getStatus| UPD
    US -->|updateCallbackWithDisplay| UPD
    US -->|translate| TR
    US -->|registerScreen / unregisterScreen| UIM
    US -->|waitUpdateCompletionRendered| XUI
    US -->|applyLabelStyle| UIM
```

---

## 啟動畫面

### 目的

啟動畫面是使用者開機後看到的第一個畫面。其目標為：

1. 在背景初始化完成的同時，提供一個具有品牌形象的「載入」時刻。
2. 在 logo 顯示期間，從 SD/Flash 檔案載入巨集清單（`macroManager::loadFromFile`）。
3. 自動切換至主操作畫面。

### 設定

| 符號 | 效果 |
|---|---|
| `ESP3D_SPLASH_DELAY` | 若為 `0`，則**完全跳過**啟動畫面——`create()` 會立即呼叫 `createScreen(NEXT_SCREEN)` 並返回。否則 logo 會顯示約 1 500 ms。 |
| `ESP3D_STARTING_SOUND` | 畫面建立成功時所發出的巨集；會觸發蜂鳴器的啟動旋律。 |
| `ESP3DSettingIndex::esp3d_macros_enabled` | NVS 位元組。若已設定，則在啟動畫面的延遲期間呼叫 `macroManager::loadFromFile()`。 |

### 畫面版面配置

```
┌─────────────────────────────────────┐
│                                     │
│                                     │
│           ┌───────────┐             │
│           │  [LOGO]   │  (centered) │
│           └───────────┘             │
│                                     │
│  Black background, no scrollbar     │
└─────────────────────────────────────┘
```

logo 影像（`logo`）在執行階段取自 `ui_resources` 分割區。它的旋轉會透過 `ui_manager.getOrientationAngle()` 對齊目前的顯示方向，做法是將 LVGL 的 `transform_angle` / `transform_pivot` 樣式直接套用至影像元件——如此即可避免旋轉整個螢幕物件。

### 建立流程

```mermaid
flowchart TD
    A([splashScreen::create]) --> B{ESP3D_SPLASH_DELAY == 0?}
    B -- 是 --> C[createScreen NEXT_SCREEN\n立即跳至主畫面]
    B -- 否 --> D[lv_obj_create screen\nlv_screen_load]
    D --> E{上一個畫面有效嗎？}
    E -- 是 --> F[lv_obj_del previous screen\nvTaskDelay 50 ms]
    E -- 否 --> G[設定黑色背景\n關閉捲軸]
    F --> G
    G --> H[lv_image_create img\nset_src logo\nalign CENTER]
    H --> I[Read orientation angle\nSet transform_pivot_x/y\nSet transform_angle]
    I --> J[set_current_screen splash\nESP3D_STARTING_SOUND]
    J --> K{macros_enabled?}
    K -- 是 --> L[macroManager::loadFromFile]
    K -- 否 --> M[lv_timer_create 1500 ms]
    L --> M
    M --> N([Splash 可見－等待計時器])
    N --> O[Timer fires: lv_timer_delete\ncreateScreen NEXT_SCREEN]
```

### 生命週期回呼

| 回呼 | 觸發時機 | 動作 |
|---|---|---|
| `onDestroy` | 畫面物件上的 `LV_EVENT_DELETE` | 記錄堆積區（heap）可用大小；在除組態中建組時會呼叫 `ui_manager.debugPrintAllInstances()`。**不會**執行任何資源清理——此畫面未建立任何訂閱或堆積配置。 |

### 計時器安全

此模組會防範可重入的計時器建立：

```cpp
if (transition_timer) {
    lv_timer_delete(transition_timer);
    transition_timer = nullptr;
}
```

計時器回呼是一個 lambda，它會在呼叫 `createScreen` 之前刪除自身（`lv_timer_delete(transition_timer)`），以避免 `create()` 未預期地被再次呼叫時發生存後使用（use-after-free）的問題。

---

## 更新畫面

### 目的

更新畫面負責處理所有由 SD 卡觸發之更新類型的視覺意見回饋：

| 更新類型 | `ESP3DUpdateType` | 標題翻譯鍵 |
|---|---|---|
| 韌體二進位檔 | `firmware` | `ESP3DLabel::firmware_update` |
| UI 資源分割區 | `resources` | `ESP3DLabel::resources_update` |
| 資源修補檔 | `resource_patches` | `ESP3DLabel::resources_update` |
| 主題顏色 | `theme_colors` | `ESP3DLabel::resources_update` |
| UI 音效（`/esp3dsound.ini`、a14） | `sounds` | `ESP3DLabel::resources_update` |
| 設定 INI | *（其他全部）* | `ESP3DLabel::settings_update` |

由編譯期功能旗標 `ESP3D_UPDATE_FEATURE` 保護。

### 畫面版面配置

```
┌──────────────────────────────────────┐
│  [Title: "Firmware Update" / ...]    │  ← title_label (montserrat_14)
│                                      │
│  ┌────────────────────────────────┐  │
│  │░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░│  │  ← progress_bar (animated)
│  └────────────────────────────────┘  │
│                  42%                 │  ← percent_label
│                                      │
│          Please wait…                │  ← status_label
│       (or error / success msg)       │
│                                      │
│  [     ]  [    OK    ]  [     ]      │  ← VirtualButtonsComponent
│   hidden   (error only)   hidden     │
└──────────────────────────────────────┘
```

本畫面中的所有字型參照皆強制使用 `lv_font_montserrat_14`——一個直接編譯進韌體二進位檔中的字型——而非從 `ui_resources` 分割區載入的自訂 XIP 字型。這是刻意的設计：當畫面正在運作時，**資源更新**會抹除並重寫該分割區，使得 XIP 字型指標變得不安全。同樣的理由，OK 按鈕圖片也使用靜態編譯的 `ok_b_static` 符號。

### 狀態機

```mermaid
stateDiagram-v2
    [*] --> Created : "updateScreen.create()"

    Created --> InProgress : "updateCallbackWithDisplay(pct, status)"

    InProgress --> InProgress : "進度回呼\nonUpdateValueChange()\n更新進度條與百分比標籤"

    InProgress --> Success : "ESP3DUpdateStatus.success\ncompletion_handled = true"
    InProgress --> Failed : "ESP3DUpdateStatus.failed\ncompletion_handled = true"

    Success --> Rebooting : "showSuccess()\nESP3D_SUCCESS_SOUND\n服務呼叫 esp_restart()"
    Rebooting --> [*]

    Failed --> WaitingUser : "showError()\n狀態標籤變紅\nESP3D_ERROR_BEEP\n顯示 OK 按鈕"
    WaitingUser --> Rebooting : "使用者點擊 OK\nonOkButtonRelease()\nesp_restart()"
```

### 進度回呼鏈

外部呼叫端(`ESP3DUpdateService`,執行於 Core 0 / 開機任務)會透過 `updateCallbackWithDisplay` 回報進度。更新畫面絕不從 Core 0 直接操作 LVGL 物件——所有變更都經由 `ESP3DValues` 佇列傳遞,再由 Core 1 上的 LVGL 任務執行。

```mermaid
sequenceDiagram
    participant Svc as ESP3DUpdateService（核心 0）
    participant CB as updateCallbackWithDisplay（核心 0）
    participant Val as ESP3DValues（執行緒安全佇列）
    participant LVGL as LVGL 任務（核心 1）
    participant Bar as progress_bar / percent_label / status_label

    Svc->>CB: updateCallbackWithDisplay(42, "writing...")
    CB->>Val: set_value(update_progress, "42")
    CB->>Val: set_value(update_status, "writing...")
    Note over Val: 更新已安全地排入佇列
    LVGL->>Val: esp3dXValues.handle() 於 UI 迴圈內
    Val-->>LVGL: onUpdateValueChange(update_progress, "42")
    LVGL->>Bar: lv_bar_set_value(42, LV_ANIM_ON)
    LVGL->>Bar: lv_label_set_text("42%")
    LVGL->>LVGL: checkCompletionState()
    Note over LVGL: completion_handled 防止\n重複呼叫
```

### 開機序列同步

`ESP3DXUi` 提供兩個以號誌（semaphore）為基礎的方法，用於協調開機任務與 LVGL 任務：

| 方法 | 發出訊號的時機 | 消費者 |
|---|---|---|
| `waitFirstFrameRendered(timeout_ms)` | 建立畫面後的第一次 LVGL 算繪 | 開機任務在呼叫 `executeXxxUpdate()` 之前等待，以確保畫面已可見 |
| `waitUpdateCompletionRendered(timeout_ms)` | 在 `isCompletionHandled()` 為 `true` 且最終狀態已繪製之後 | 開機任務在呼叫 `esp_restart()` 之前等待，以確保使用者能看到結果 |

`isCompletionHandled()` 是公開的判斷述詞，LVGL 任務在各算繪週期之間會輪詢它，以決定何時呼叫 `notifyUpdateCompletionRendered()`。

### 生命週期回呼

| 回呼 | 觸發條件 | 動作 |
|---|---|---|
| `onScreenDestroy` | 畫面物件上的 `LV_EVENT_DELETE` | 取消訂閱 `update_progress` 與 `update_status`；呼叫 `ui_manager.unregisterScreen`；刪除 `GenericScreen` 實體；將所有小工具指標設為空值。 |
| `onOkButtonPress` | 虛擬按鈕按下（索引 1，中央） | 播放 `ESP3D_SELECTION_BEEP`。 |
| `onOkButtonRelease` | 虛擬按鈕放開（索引 1，中央） | 先執行 `esp_hal::wait(100)`，再執行 `esp_restart()`。 |

### 資源管理注意事項

- `GenericScreen` 實體是以 `new (std::nothrow)` 在堆積上配置，以避免配置失敗時中止程式；程式會檢查指標並平順返回，而非拋出例外。
- `completion_handled` 在每次 `create()` 呼叫的開頭都會重設為 `false`，確保即使畫面被重新建立，該旗標仍是正確的。
- 四個小工具指標（`progress_bar`、`status_label`、`title_label`、`percent_label`）都會在 `onScreenDestroy` 中、`GenericScreen` 解構子執行之前被明確設為空值，防止任何殘留的值回呼使用到失效指標。

---

## 相依性對照表

| 相依性 | 模組 | 用途 |
|---|---|---|
| `GenericScreen` | [common_screens](common_screens.md) | 畫面容器＋虛擬按鍵列 |
| `VirtualButtonsComponent` | [common_screens](common_screens.md) | 三按鍵底部列；中央按鍵動態顯示／隱藏 |
| `UIManager` / `ui_manager` | [ui_core](ui_core.md) | 畫面註冊、樣式套用、方向角度 |
| `ESP3DXUi` / `esp3dXui` | [ui_core](ui_core.md) | 追蹤目前畫面；開機序列的號誌（semaphore） |
| `ESP3DValues` / `esp3dXValues` | [core_platform](Core_Platform_and_Infrastructure.md) | 執行緒安全的數值匯流排，將 Core 0 的進度更新橋接到 Core 1 的 LVGL 物件變更 |
| `ESP3DSettings` / `esp3dXsettings` | [core_platform](Core_Platform_and_Infrastructure.md) | 讀取 `esp3d_macros_enabled` 的 NVS 位元組 |
| `ESP3DTranslationService` | [core_platform](Core_Platform_and_Infrastructure.md) | 所有使用者可見字串於執行期翻譯 |
| `ESP3DUpdateService` / `esp3dUpdateService` | [storage_and_configuration](Storage_and_Configuration.md) | 查詢更新類型／狀態；接收 `updateCallbackWithDisplay` 作為進度回呼 |
| `macroManager` | [cnc_shared](cnc_shared.md) | 在開機畫面的延遲期間從檔案載入巨集清單 |
| `esp3d_log` / `esp3d_log_e` | [core_platform](Core_Platform_and_Infrastructure.md) | 兩個畫面全程的堆積（heap）與狀態記錄 |

---

## 設計決策

### 為何開機畫面不使用 `GenericScreen`

開機畫面沒有按鍵列、沒有容器，也未訂閱任何數值系統。使用 `GenericScreen` 會在短暫的啟動期間增加不必要的記憶體負擔，而此時 heap 壓力正處於最高點。直接使用原始的 `lv_obj_create(NULL)` 畫面即已足夠，且不會產生任何額外的配置。

### 為何更新畫面使用燒錄於韌體中的字型與圖片

在**資源分割區更新**期間，`ui_resources` flash 分割區會在更新畫面仍顯示的同時被抹除並重寫。任何指向該分割區的指標（XIP 字型、來自 `esp3d_resources.cpp` 的圖片描述子）所參照的記憶體都正在被修改中，這會導致資料損毀或 flash 快取一致性錯誤。更新畫面是專案中唯一：

- 以硬式引用的 `lv_font_montserrat_14`（編譯進韌體 ELF）覆寫 `ui_manager.applyLabelStyle()` 的畫面。
- 使用靜態編譯的 `ok_b_static` 圖片符號（於建置時產生至 `res_320_240/ok_b_static.c` 或 `res_480_320/ok_b_static.c`）的畫面。

`ui_resources` 分割區的二進位格式與更新機制請見 `docs/ui_resources/development.md`。

### 為何進度更新要經過 `ESP3DValues`

更新程序在 Core 0（開機任務）上執行，而所有 LVGL 物件的變更都必須在 Core 1（LVGL 任務）上進行，以符合 LVGL 的單執行緒限制。透過 `ESP3DValues` 遞送數值可提供一個執行緒安全的 FIFO，由 LVGL 任務迴圈中的 `esp3dXValues.handle()` 取出處理，因而無需在畫面自身的程式碼中使用任何明确的 mutex 或 `xTaskNotify`。更完整的 LVGL 執行緒模型請見 `docs/architecture/screens_architecture.md`。

### 完成狀態防護（`completion_handled`）

`checkCompletionState()` 會在每一次 `onUpdateValueChange` 被呼叫時執行。若沒有 `completion_handled` 這個防護機制，在接近 100 % 時短時間連續出現的進度回呼（以及隨後的一次狀態更新）可能會多次呼叫 `showSuccess()` 或 `showError()`，進而破壞元件狀態或觸發雙次的 `esp_restart()`。


## 設計文件（儲存庫）

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
