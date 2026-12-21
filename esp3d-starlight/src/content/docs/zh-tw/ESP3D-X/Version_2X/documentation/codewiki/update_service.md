---
title: "更新服務"
---

# 更新服務

## 總覽

**更新服務**（`ESP3DUpdateService`）是手持控制器韌體中所有基於 SD 卡更新作業的核心協調者。它處理六種不同的更新類型——韌體（OTA）、設定檔（INI）、UI 資源（圖片＋字型分割區）、單一資源修補、主題色彩配置，以及語言包——全部取自 SD 卡。

此服務在開機期間以同步、阻塞的方式執行（在 LVGL UI 任務啟動之前），並提供進度回呼，讓更新螢幕能透過 `ESP3DValues` 可觀察系統即時呈現狀態。

全域單例 `esp3dUpdateService` 在標頭檔中宣告，並且是整個韌體中唯一使用的實體。

---

## 架構

```mermaid
graph TD
    subgraph Boot["開機順序（核心 0）"]
        MAIN["main.cpp\napp_main()"] --> DETECT["esp3dUpdateService.detect()"]
        DETECT --> SD["SD 卡\n(ESP3DSD)"]
        SD -->|"檔案掃描"| DETECT
        DETECT -->|"ESP3DUpdateType"| BEGIN["esp3dUpdateService.begin()"]
    end

    subgraph UpdateTypes["更新執行"]
        BEGIN --> FW["executeFirmwareUpdate()\n→ updateFW()"]
        BEGIN --> CFG["executeConfigUpdate()\n→ updateConfig()"]
        BEGIN --> RES["executeResourcesUpdate()\n→ updateResources()"]
        BEGIN --> PATCH["executeResourcePatches()\n→ esp3d_resources_patch_sd()"]
        BEGIN --> THEME["executeThemeColorsUpdate()\n→ esp3d_theme_colors_update_from_sd()"]
        BEGIN --> LANG["executeLangPacksUpdate()\n→ esp3d_lang_packs_update_from_sd()"]
    end

    subgraph Targets["燒錄目標"]
        FW --> OTA["ESP-IDF OTA\n(ota_1 分割區)"]
        CFG --> NVS["NVS 設定\n(ESP3DSettings)"]
        RES --> UIRES["ui_resources 分割區\n(原始燒錄寫入)"]
        PATCH --> UIRES
        THEME --> UIRES
        LANG --> UIRES
    end

    subgraph Feedback["進度回饋"]
        BEGIN -->|"callback(percent, msg)"| CB["ESP3DUpdateProgressCallback"]
        CB --> VALUES["ESP3DValues\nupdate_progress\nupdate_status"]
        VALUES --> UI["更新畫面\n(LVGL)"]
    end

    subgraph PostUpdate["更新後"]
        OTA --> RENAME1["重新命名 .bin → .ok / .bad"]
        CFG --> RENAME2["重新命名 .ini → .ok / .bad"]
        RES --> RENAME3["重新命名 .bin → .ok / .bad"]
        THEME --> RENAME4["重新命名 .ini → .ok / .bad"]
        RENAME1 --> REBOOT["esp_restart()"]
        RENAME2 --> REBOOT
        RENAME3 --> REBOOT
        PATCH --> REBOOT
        RENAME4 --> REBOOT
        LANG --> REBOOT
    end
```

---

## 模組位置

| 檔案 | 角色 |
|---|---|
| `main/modules/update/esp3d_update_service.h` | 類別宣告、列舉、檔案路徑巨集 |
| `main/modules/update/esp3d_update_service.cpp` | 所有更新邏輯的實作 |

---

## 更新類型

`ESP3DUpdateType` 列舉定義了服務可偵測並套用的更新類型，依優先順序排列：

```mermaid
graph LR
    subgraph Priority["偵測優先順序（最高 → 最低）"]
        direction TB
        P1["① firmware\nesp3dfw.bin"]
        P2["② config\nesp3dcnf.ini"]
        P3["③ resources\nui_resources.bin"]
        P4["④ theme_colors\nesp3dtheme.ini"]
        P5["⑤ language_packs\n/ui_*.lng"]
        P6["⑥ sounds\nesp3dsound.ini"]
        P7["⑦ resource_patches\n/esp3dres/*.bin|*.fnt"]
        P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7
    end
```

每次開機週期只會執行**一種**更新類型。一旦找到較高優先順序的更新檔案，較低優先順序的檔案就會被忽略，直到下次開機為止。

| 列舉值 | 優先順序 | 來源檔案 | 燒錄目標 |
|---|---|---|---|
| `firmware` | 1（最高） | `/esp3dfw.bin` | OTA 分割區（`ota_1`） |
| `config` | 2 | `/esp3dcnf.ini` | NVS（所有設定） |
| `resources` | 3 | `/ui_resources.bin` | `ui_resources` 資料分割區 |
| `theme_colors` | 4 | `/esp3dtheme.ini` | `ui_resources` 分割區（調色盤插槽） |
| `language_packs` | 5 | `/ui_*.lng`（任何符合的檔案） | `ui_resources` 分割區（語言插槽） |
| `sounds`（a14） | 6 | `/esp3dsound.ini`（部分更新：未提及的事件保留其原有音效） | `ui_resources` 分割區（音效插槽），透過 `esp3d_sound_update_from_sd()` |
| `resource_patches` | 7（最低） | `/esp3dres/*.bin`、`/esp3dres/*.fnt` | `ui_resources` 分割區（個別項目） |
| `none` | — | — | — |

> **注意：** `firmware` 更新需要有效的第二個 OTA 插槽（`ota_1`）。採用單一應用程式插槽配置的開發板無法自行更新韌體——服務會透過 `canUpdate()` 偵測到這一點，並完全跳過韌體檢查，但仍會套用資源／設定／主題／語言更新。

---

## 檔案命名慣例

更新後，服務會重新命名來源檔案以標示結果。如果先前執行已留下 `.ok` 或 `.bad` 檔案，會先將舊檔案加上數字後綴重新命名（`*.ok1`、`*.ok2`、……），以保留歷史紀錄。

```mermaid
stateDiagram-v2
    [*] --> Detected: 在 SD 上找到來源檔案

    Detected --> InProgress: 已呼叫 begin()
    InProgress --> Success: Flash 寫入已驗證
    InProgress --> Failure: 任何階段發生錯誤

    Success --> OkFile: rename → .ok\n（config 的密鑰已打亂）
    Failure --> BadFile: rename → .bad

    OkFile --> Reboot: esp_restart()
    BadFile --> [*]: 傳回 false 給呼叫端
```

| 來源 | 成功時 | 失敗時 |
|---|---|---|
| `/esp3dfw.bin` | `/esp3dfw.ok` | `/esp3dfw.bad` |
| `/esp3dcnf.ini` | `/esp3dcnf.ok` *(秘密內容已打亂)* | `/esp3dcnf.bad` |
| `/ui_resources.bin` | `/ui_resources.ok` | `/ui_resources.bad` |
| `/esp3dtheme.ini` | `/esp3dtheme.ok` | `/esp3dtheme.bad` |
| `/ui_*.lng` | `/ui_*.ok` *(由翻譯服務重新命名)* | `/ui_*.bad` |
| `/esp3dsound.ini` | `/esp3dsound.ok` | `/esp3dsound.bad` |

---

## 相依性圖形

```mermaid
graph TD
    UPD["ESP3DUpdateService"]

    UPD -->|"accessFS / releaseFS\nopen / stat / rename\nreaddir / closedir"| SD["ESP3DSD\n(filesystem/esp3d_sd.h)"]
    UPD -->|"esp_ota_begin/write/end\nesp_ota_set_boot_partition\nesp_partition_find_first\nesp_partition_erase_range\nesp_partition_write"| IDF["ESP-IDF OTA 與\n分割區 API"]
    UPD -->|"processFile / revokeFile"| CFG["ESP3DConfigFile\n(config_file/esp3d_config_file.h)"]
    UPD -->|"findSettingByIni\nwriteByte / writeString\nwriteUint32 / writeIPString"| SET["ESP3DSettings\n(core/includes/esp3d_settings.h)"]
    UPD -->|"esp3d_resources_patch_sd()"| RLIB["esp3d_resources\n(display/esp3d_resources.cpp)"]
    UPD -->|"esp3d_theme_colors_update_from_sd()"| UIMGR["UIManager / ThemeConfig\n(display/esp3d_ui.cpp)"]
    UPD -->|"esp3d_lang_packs_update_from_sd()"| TRANS["ESP3DTranslationService\n(modules/translations/)"]
    UPD -->|"set_value(update_progress)\nset_value(update_status)"| VAL["ESP3DValues\n(modules/values/esp3d_values.h)"]
    VAL -->|"訂閱回呼"| SCR["更新畫面\n(display/screens/update_screen.cpp)"]
```

- **[儲存與設定 — 檔案系統](filesystem.md)** — SD 卡的存取由 `sd.accessFS()` / `sd.releaseFS()` 控管。所有檔案 I/O 都透過 `ESP3DSD` 抽象層進行。
- **[儲存與設定 — 設定檔](config_file.md)** — INI 解析與 `.ok` 檔案產生（含秘密內容打亂）完全委派給 `ESP3DConfigFile`。
- **[核心平台 — 設定](config_file.md)** — 設定驗證與 NVS 寫入都透過 `ESP3DSettings` 進行。
- **[UI 框架 — 螢幕](common_screens.md)** — 更新畫面會訂閱 `ESP3DValuesIndex::update_progress` 與 `update_status`，以即時算繪進度條與狀態文字。
- **[UI 框架 — 資源](ui_core.md)** — `esp3d_resources_patch_sd()` 會將個別的二進位／字型修補套用至 `ui_resources` 分割區。另請參見 [UI 資源 — 開發參考](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

---

## 偵測流程

```mermaid
flowchart TD
    A["detect() 被呼叫"] --> B{"SD 卡\n可存取？"}
    B -->|否| Z["傳回無值"]
    B -->|是| C{"check_update_on_sd\n設定已啟用？"}
    C -->|否| Z
    C -->|是| D{"canUpdate() &&\nesp3dfw.bin 存在\n且大小有效？"}
    D -->|是| E["_pendingUpdate = firmware"]
    D -->|否| F{"esp3dcnf.ini\n存在嗎？"}
    F -->|是| G["_pendingUpdate = config"]
    F -->|否| H{"ui_resources.bin\n存在且大小有效嗎？"}
    H -->|是| I["_pendingUpdate = resources"]
    H -->|否| J{"esp3dtheme.ini\n存在嗎？"}
    J -->|是| K["_pendingUpdate = theme_colors"]
    J -->|否| L{"any /ui_*.lng\nin SD root?"}
    L -->|是| M["_pendingUpdate = language_packs"]
    L -->|否| SN{"esp3dsound.ini\nexists?"}
    SN -->|是| SO["_pendingUpdate = sounds"]
    SN -->|否| N{"/esp3dres/*.bin\nor *.fnt found?"}
    N -->|是| O["_pendingUpdate = resource_patches"]
    N -->|否| Z

    E --> P["sd.releaseFS()\n傳回型別"]
    G --> P
    I --> P
    K --> P
    M --> P
    SO --> P
    O --> P
```

---

## 韌體更新流程

韌體更新使用 ESP-IDF 的 OTA API。此服務會驗證是否存在真正的第二個 OTA 插槽（單插槽開發板會被 `canUpdate()` 拒絕），以及在燒錄之前，二進位檔是否能放入分割區。

```mermaid
sequenceDiagram
    participant SVC as ESP3DUpdateService
    participant SD as ESP3DSD
    participant IDF as ESP-IDF OTA

    SVC->>SD: accessFS()
    SVC->>SD: stat("/esp3dfw.bin")
    SVC->>IDF: esp_ota_get_next_update_partition()
    Note over SVC: 驗證 fileSize > 0 && fileSize ≤ partition.size
    SVC->>IDF: esp_ota_begin(partition, OTA_WITH_SEQUENTIAL_WRITES)
    loop 以 1 KB 區塊讀取
        SVC->>SD: fread(chunk, 1024)
        SVC->>IDF: esp_ota_write(handle, chunk, size)
        SVC->>SVC: callback(progress%, "Writing...")
    end
    SVC->>IDF: esp_ota_end(handle)
    SVC->>IDF: esp_ota_set_boot_partition(partition)
    SVC->>SD: rename("esp3dfw.bin", "esp3dfw.ok")
    SVC->>SD: releaseFS()
    SVC->>IDF: esp_restart()
```

> **記憶體備註：** 1 KB 的區塊緩衝區是以堆積配置（`malloc(CHUNK_BUFFER_SIZE)`）而非堆疊配置，以避免堆疊溢位。它在寫入迴圈結束後立即被釋放。

---

## UI 資源更新流程

`ui_resources` 分割區存放 LVGL 使用的所有圖片、字型、主題資料與語言插槽。在抹除分割區之前，會先針對 `ESP3` 魔術標頭與開發板專屬的 `RESOURCES_VARIANT` 金鑰驗證二進位檔，以防止將錯誤開發板的圖片燒錄到正常的分割區上。

```mermaid
sequenceDiagram
    participant SVC as ESP3DUpdateService
    participant SD as ESP3DSD
    participant PART as ui_resources 分割區

    SVC->>SD: accessFS()
    SVC->>SD: stat("/ui_resources.bin")
    SVC->>PART: esp_partition_find_first(..., "ui_resources")
    Note over SVC: 驗證大小，讀取前 16 個位元組
    SVC->>SVC: 檢查 magic "ESP3"（位元組 0-3）
    SVC->>SVC: 檢查 RESOURCES_VARIANT（位元組 4-15）
    alt 標頭無效或變體不符
        SVC->>SD: 重新命名 → .bad
        SVC-->>SVC: return false（不抹除）
    end
    Note over SVC: a14：檔案大小必須等於分割區大小
    SVC->>SVC: 讀取最後 96 個位元組：'ESPB' + 建置名稱 + 韌體版本
    alt 沒有結尾資料，或名稱／版本與 RESOURCES_BUILD_NAME / ESP3D_X_VERSION 不同
        SVC->>SD: 重新命名 → .bad
        SVC-->>SVC: return false（不抹除）
    end
    SVC->>PART: esp_partition_erase_range(0, partition.size)
    loop 讀取 1 KB 區塊
        SVC->>SD: fread(chunk, 1024)
        SVC->>PART: esp_partition_write(offset, chunk, size)
        SVC->>SVC: callback(progress%, "Writing resources...")
    end
    SVC->>SD: rename("ui_resources.bin", "ui_resources.ok")
    SVC->>SD: releaseFS()
    SVC->>IDF: esp_restart()
```

**建置尾部（a14）：** 變體金鑰無法區分開發板、解析度或版本，因此檔案的最後 96 位元組會帶確切的建置資訊（安裝程式變體名稱與韌體版本）。沒有尾部（「來自舊版韌體的套件？」）的檔案會失敗並回報 `Resources file not built for this firmware`；不相符時則回報 `Resources file built for another firmware`。因此一個套件只適用於一種變體與一個韌體版本；請參見 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)。

關於此標頭檢查所驗證之二進位格式的詳細資訊，請參閱 [UI Resources — 開發參考](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

---

## 設定更新流程

設定更新會解析 INI 格式的檔案（`/esp3dcnf.ini`），並透過 `ESP3DSettings` 將每個鍵/值配對寫入 NVS。解析成功後，`revokeFile()` 會將該 INI 檔案重新命名為 `.ok`，並攪亂受保護安全鍵的值，避免憑證以明文形式留在 SD 卡上。

```mermaid
flowchart TD
    A["executeConfigUpdate()"] --> B["sd.accessFS()"]
    B --> C["new ESP3DConfigFile\n(path、callback、okPath、protectedKeys)"]
    C --> D["processFile()\n→ 逐一處理每個區段／鍵／值"]
    D --> E{"processSpecialValue？\n（radio_mode、TargetFW、output…）"}
    E -->|是| F["字串 → 列舉 → writeByte()"]
    E -->|否| G["findSettingByIni(section, key)"]
    G --> H{"設定\n類型？"}
    H -->|string_t| I["writeString()"]
    H -->|byte_t| J["atoi / bool 解析 → writeByte()"]
    H -->|integer_t| K["atol → writeUint32()"]
    H -->|ip_t| L["writeIPString()"]
    H -->|未知| M["跳過（不是錯誤）"]
    F & I & J & K & L & M --> N["revokeFile()\n重新命名 .ini → .ok\n打亂受保護的金鑰"]
    N --> O["sd.releaseFS()"]
    O --> P["esp_restart()"]
```

### 受保護的鍵（在 `.ok` 檔案中會被攪亂）

當 `.ini` 被重新命名為 `.ok` 時，以下設定會自動被混淆，因此在設定更新成功後，機敏憑證絕不會以明文形式儲存在 SD 卡上：

| 鍵 | 設定 |
|---|---|
| `NOTIF_TOKEN1` | 通知服務權杖 1 |
| `NOTIF_TOKEN2` | 通知服務權杖 2 |
| `AP_Password` | Wi-Fi 存取點密碼 |
| `STA_Password` | Wi-Fi 站台密碼 |
| `ADMIN_PASSWORD` | HTTP 管理員密碼 |
| `USER_PASSWORD` | HTTP 使用者密碼 |
| `BT_Pin` | 藍牙 PIN |
| `BLE_Passkey` | BLE 通行密鑰 |

---

## INI 特殊值對應

某些設定在寫入 NVS 之前需要進行字串至列舉的轉換。`processSpecialValue()` 會在通用的 `findSettingByIni()` 查詢之前處理這些值。等於攪亂哨兵值（`HIDDEN_SETTING_VALUE`）的值會被靜默跳過。

| 區段 | 鍵 | 接受的字串值 |
|---|---|---|
| `network` | `radio_mode` | `BT`、`STA`、`AP`、`SETUP`、`OFF` |
| `network` | `sta_fallback` | `BT`、`WIFI-SETUP`、`OFF` |
| `network` | `STA_IP_mode` | `DHCP`、`STATIC` |
| `system` | `TargetFW` | `GRBL`、`GRBLHAL`、`MARLIN`、`SMOOTHIEWARE`、`REPETIER`、`HP_GL`、`FLUIDNC`、`None` |
| `system` | `output` | `USB-OTG`（`USB` 保留為 2026-10-30 之前書寫之 INI 檔案的別名）、`USB-CDC`（USB CDC 裝置版本，a14）、`SERIAL`、`UARTEXT` / `UART_EXT` / `EXTERNAL_MODULE` |
| `services` | `NOTIF_TYPE` | `None`、`PushOver`、`Email`、`Telegram`、`IFTTT` |

所有 `byte_t` 設定都接受布林字串（`yes`/`no`、`on`/`off`、`true`/`false`、`1`/`0`）。未知的區段/鍵配對會被記錄並靜默跳過——不會被視為錯誤。

---

## 進度回饋與使用者介面整合

此服務透過 `ESP3DValues` 可觀察層將更新進度回報給 LVGL 更新螢幕，使更新邏輯與顯示堆疊完全解耦。

```mermaid
sequenceDiagram
    participant SVC as ESP3DUpdateService
    participant CB as updateCallbackWithDisplay()
    participant VAL as ESP3DValues
    participant SCR as 更新畫面（LVGL / Core 1）

    SVC->>CB: callback(percent, statusMsg)
    CB->>VAL: set_value(update_progress, "42")
    CB->>VAL: set_value(update_status, statusMsg)
    VAL-->>SCR: onUpdateValueChange(update_progress, "42")
    SCR->>SCR: lv_bar_set_value(progress_bar, 42)
    SCR->>SCR: lv_label_set_text(percent_label, "42%")
    SCR->>SCR: checkCompletionState()
```

> **資源更新期間的字型安全：** 更新畫面的所有標籤只使用內建的 `lv_font_montserrat_14`（已內嵌在韌體二進位檔中）。它絕不會使用 `ui_resources` 分割區的 XIP 字型，因為該分割區在資源更新期間可能被部分抹除，使其對應至快閃記憶體的資料讀取起來不安全。

`ESP3DUpdateWaitBeforeRebootFn` 這個 hook 可讓更新畫面在其最後一個繪製週期完成後才放行重新開機，而不是由服務執行固定時長、不加檢查的 `esp3d_hal::wait()` 休眠。

---

## 狀態機

```mermaid
stateDiagram-v2
    [*] --> idle: ESP3DUpdateService 已建構

    idle --> detecting: 已呼叫 detect()
    detecting --> idle: 未找到更新／_pendingUpdate 中已設定類型

    idle --> in_progress: 已呼叫 begin()／executeXxxUpdate()
    in_progress --> success: 快閃寫入已驗證，\n檔案重新命名為 .ok
    in_progress --> failed: 任何錯誤，\n檔案重新命名為 .bad（如適用）

    success --> [*]: esp_restart()
    failed --> [*]: 回傳 false 給呼叫端\n（auto_reboot_on_fail 也會觸發重啟）

    idle --> idle: 已呼叫 end()（重設為閒置狀態）
```

---

## 公開 API 參考

### `ESP3DUpdateService`

```cpp
// Lifecycle
bool begin(ESP3DUpdateProgressCallback callback = nullptr,
           bool detectType = true,
           bool auto_reboot_on_fail = true,
           uint16_t delay = 1000,
           ESP3DUpdateWaitBeforeRebootFn waitBeforeReboot = nullptr);
void handle();   // reserved for periodic tasks, currently no-op
void end();      // resets status and pendingUpdate to idle/none

// Detection (does NOT execute the update)
ESP3DUpdateType detect();

// Individual executors (called internally by begin())
bool executeFirmwareUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeConfigUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeResourcesUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeResourcePatches(ESP3DUpdateProgressCallback callback = nullptr);
bool executeThemeColorsUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeLangPacksUpdate(ESP3DUpdateProgressCallback callback = nullptr);

// Status queries
ESP3DUpdateType   getPendingUpdate()    const;  // set after detect()
ESP3DUpdateStatus getStatus()           const;
size_t            getFirmwareSize()     const;  // valid after detect() if firmware pending
size_t            getResourcesSize()    const;  // valid after detect() if resources pending
const char*       getErrorMessage()     const;  // last error string

// Partition capability checks
bool   canUpdate();              // safe OTA slot available and distinct from running
bool   canUpdateResources();     // ui_resources partition present in partition table
size_t maxUpdateSize();          // OTA partition size in bytes (0 if none)
size_t maxResourcesUpdateSize(); // ui_resources partition size in bytes (0 if absent)

// INI file processing callback (static; passed to ESP3DConfigFile)
static bool processingFileFunction(const char* section,
                                   const char* key,
                                   const char* value);
```

### 回呼類型

```cpp
// Progress notification: percent 0–100, human-readable status string
using ESP3DUpdateProgressCallback = std::function<void(uint8_t percent, const char* status)>;

// Optional hook to delay/gate reboot after a successful update
// (e.g. wait for LVGL to render the final completion screen)
using ESP3DUpdateWaitBeforeRebootFn = std::function<void(uint16_t delay_ms)>;
```

### 檔案路徑巨集

| 巨集 | 值 |
|---|---|
| `ESP3D_FW_FILE` | `/esp3dfw.bin` |
| `ESP3D_FW_FILE_OK` | `/esp3dfw.ok` |
| `ESP3D_FW_FILE_BAD` | `/esp3dfw.bad` |
| `ESP3D_CONFIG_FILE` | `/esp3dcnf.ini` |
| `ESP3D_CONFIG_FILE_OK` | `/esp3dcnf.ok` |
| `ESP3D_CONFIG_FILE_BAD` | `/esp3dcnf.bad` |
| `ESP3D_RESOURCES_FILE` | `/ui_resources.bin` |
| `ESP3D_RESOURCES_FILE_OK` | `/ui_resources.ok` |
| `ESP3D_RESOURCES_FILE_BAD` | `/ui_resources.bad` |
| `ESP3D_THEME_FILE` | `/esp3dtheme.ini` |
| `ESP3D_THEME_FILE_OK` | `/esp3dtheme.ok` |
| `ESP3D_SOUND_FILE` / `_OK` / `_BAD` (a14) | `/esp3dsound.ini` / `.ok` / `.bad` |
| `ESP3D_THEME_FILE_BAD` | `/esp3dtheme.bad` |

---

## 建置時功能防護

更新服務會根據 `CMakeLists.txt` 的功能選項進行條件式編譯：

| 防護 | 控制的行為 |
|---|---|
| `ESP3D_SD_CARD_FEATURE` | 所有來自 SD 的更新路徑（韌體、設定、資源、主題、語言、修補程式） |
| `ESP3D_DISPLAY_FEATURE` | 資源修補程式、主題顏色、語言套件（需要 `esp3d_resources` 與 `UIManager`） |
| `ESP3D_WIFI_FEATURE` | Wi-Fi 專用的 INI 鍵（`STA_IP_mode`、`sta_fallback`、`STA`/`AP`/`SETUP` 無線模式） |
| `ESP3D_NOTIFICATIONS_FEATURE` | `NOTIF_TYPE` INI 鍵對應 |
| `ESP3D_USB_SERIAL_FEATURE` | `USB` 輸出用戶端 INI 值 |
| `ESP3D_UART_EXT_FEATURE` | `UARTEXT` / `UART_EXT` / `EXTERNAL_MODULE` 輸出用戶端 INI 值 |

---

## 記憶體限制

- 區塊緩衝區（`CHUNK_BUFFER_SIZE` = 1024 位元組）是在堆積上配置，並在寫入迴圈結束後立即釋放。  
- 任何更新路徑中都不存在大量的堆疊配置。  
- `std::string` 僅用於 `renameToOk()` / `renameToBad()` 中避免檔案字尾衝突，這些函式在主燒錄寫入之後才執行——不在熱路徑上。  
- 所有 `malloc()` 呼叫都有防護；若結果為 `nullptr`，會記錄錯誤並立即回傳 `false`。  

如需一般記憶體預算的指引，請參閱 [ESP32 記憶體限制](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 相關文件

- [儲存與設定 — 檔案系統](filesystem.md)
- [儲存與設定 — 設定檔](config_file.md)
- [核心平台 — 設定](config_file.md)
- [UI 框架 — 核心](ui_core.md)
- [UI 框架 — 常見螢幕](common_screens.md)
- [功能 — OTA 更新](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/update_ota.md)
- [UI 資源 — 開發參考](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
- [UI 資源指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)
- [開發板建置指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)
- [ESP32 記憶體限制](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
