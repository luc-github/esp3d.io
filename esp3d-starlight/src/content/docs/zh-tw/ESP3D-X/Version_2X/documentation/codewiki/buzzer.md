---
title: "蜂鳴器模組（聲音系統）"
---

# 蜂鳴器模組（聲音系統）

**Buzzer** 模組為 ESP3D-X pendant 韌體提供聲音回饋。自 a14 起它就是**聲音模組**（`main/modules/buzzer/`、全域變數 `esp3d_sound`）：韌體其餘部分只描述*發生了什麼*（`ESP3DSoundEvent`），完全不管它聽起來如何。模組會將每個事件解析成一串音符（編譯期預設值、`ui_resources` blob，或使用者提供的 `/esp3dsound.ini`），用單一 `esp_timer` 依序播放，並透過後端介面驅動硬體。目前唯一的後端是在 LEDC 蜂鳴器驅動上輸出 PWM 音調；日後可以新增音訊解碼後端，而不必更動任何呼叫端。

權威設計參考：[sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md)（API 規則、引擎、優先順序、限制、ini 格式、blob 版面配置）。設計理念與待辦事項：[sound_customization_design.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/sound_customization_design.md)。

只有在 `BUZZER_SERVICE` 為 ON（`ESP3D_BUZZER_FEATURE`）時才會建置；目前只有 `pibot_pendant_v1_0` 啟用它的。

---

## 目錄

- [架構總覽](#架構總覽)
- [第 1 層 — 硬體驅動程式](#第-1-層--硬體驅動程式)
- [第 2 層 — 聲音模組](#第-2-層--聲音模組)
- [定義與自訂](#定義與自訂)
- [UI 整合](#ui-整合)
- [開發板層級設定](#開發板層級設定)
- [出廠測試 App 與 Bootloader 蜂鳴器](#出廠測試-app-與-bootloader-蜂鳴器)
- [建置設定](#建置設定)
- [相關模組](#相關模組)

---

## 架構總覽

```mermaid
graph TD
    subgraph Callers["呼叫端"]
        UI["UI 巨集 (esp3d_ui.h)\nESP3D_SELECTION_BEEP …"]
        CMD["[ESP250] playTone()\n[ESP910] / [ESP401] begin()"]
        SET["settings_screen\nenable()"]
    end
    subgraph Module["main/modules/buzzer/"]
        SND["ESP3DSound (esp3d_sound)\n事件 · 優先順序 · 限制\n靜音堆疊 · enabled 設定"]
        DEF["定義\n編譯期預設值 (esp3d_sound_defaults.h)\n或 ui_resources blob 'sounds'"]
        TIM["esp_timer 單次觸發\n音符序列器 (esp_timer task, Core 0)"]
        BK["ESP3DSoundBackend\ntone 後端 (esp3d_sound_backend_tone.cpp)"]
    end
    subgraph Driver["hardware/common/drivers/buzzer/"]
        DRV["buzzer.c\nbuzzer_tone_start() / buzzer_tone_stop()\nLEDC PWM"]
    end
    UI --> SND
    CMD --> SND
    SET --> SND
    SND --> DEF
    SND --> TIM --> BK --> DRV
    BSP["board_init()\nbuzzer_configure(&buzzer_cfg)"] --> DRV
```

---

## 第 1 層 — 硬體驅動程式

**Location:** `hardware/common/drivers/buzzer/` (`buzzer.c`, `buzzer.h`, `buzzer_config.h`)

此驅動程式僅負責啟動與停止 PWM 音調。順序控制與時序屬於聲音模組的職責。先前會阻塞的 `buzzer_bip()`、以 malloc 與任務為基礎的 `buzzer_play()` 以及 `buzzer_tone.h` 都已移除。

| 函式 | 說明 |
|---|---|
| `esp_err_t buzzer_configure(const buzzer_config_t *config)` | 為蜂鳴器 GPIO 設定 LEDC 計時器與通道 |
| `esp_err_t buzzer_tone_start(uint16_t freq_hz)` | 啟動連續音調；非阻塞，成功時不記錄日誌，可安全地在 `esp_timer` 回呼中呼叫。`0` 表示讓蜂鳴器靜音 |
| `esp_err_t buzzer_tone_stop(void)` | 讓蜂鳴器靜音；非阻塞，成功時不記錄日誌 |

`buzzer_config_t`:

| 欄位 | 意義 |
|---|---|
| `output_invert` | 反轉 GPIO（低電位致動的蜂鳴器） |
| `gpio_num` | Buzzer GPIO |
| `timer_idx` / `channel_idx` | LEDC 計時器 / 通道 |
| `freq_hz` | 預設 PWM 頻率 |
| `resolution_bits` | PWM resolution |
| `duty_percent` | 音調工作週期 1–50 % = **音量**（50 = 最大聲，數值越低則越安靜且供應電流越小）；0（省略此欄位）= 50 %，即先前的行為 |

---

## 第 2 層 — 聲音模組

**Location:** `main/modules/buzzer/`

| 檔案 | 角色 |
|---|---|
| `esp3d_sound.h` | Public API: `ESP3DSoundEvent`, `ESP3DSound`, `esp3d_sound` |
| `esp3d_sound.cpp` | 引擎：定義、限制、優先權、`esp_timer` 定序器、靜音堆疊、`/esp3dsound.ini` 更新 |
| `esp3d_sound_defaults.h` | 由 `resources/sounds/sounds_default.ini` **產生**（已納入 gitignore）：編譯內建的預設值 + blob ID |
| `esp3d_sound_backend.h` | 後端介面（內部） |
| `esp3d_sound_backend_tone.cpp` | 音調後端（LEDC 蜂鳴器驅動程式） |

### Events

`selection`、`forward`、`backward`、`active_item`、`back`、`response_no`、`error`、`lock`、`wakeup`、`success`、`startup`、`unlock`（`ESP3DSoundEvent`，依儲存順序排列——新事件一律附加在最後）。

### `ESP3DSound` API

| 方法 | 說明 |
|---|---|
| `begin()` / `end()` | 啟動（具冪等性，同時會從設定重新載入啟用狀態）／停止 |
| `reloadDefinitions()` | 將每個事件指向對應 `ui_resources` blob 中的位置，或保留編譯時的預設值 |
| `enabled(fromSettings)` / `enable(on, toSettings)` | 全域開／關（`esp3d_buzzer_on` 設定） |
| `play(event)` | 非阻塞，任何執行緒皆可呼叫，盡力而為：已停用或有更高優先權的聲音正在播放時會予以捨棄 |
| `playTone(freq_hz, duration_ms)` | 供 `[ESP250]` 使用的原始音調：100–5000 Hz、1–3000 ms；停用或忙碌時回傳 `ESP_ERR_INVALID_STATE`，超出範圍時回傳 `ESP_ERR_INVALID_ARG` |
| `stop()` | 停止目前播放的聲音 |
| `muteAndSave()` / `restoreMute()` / `resetMute()` | 以計數方式管理的靜音堆疊（換刀、探測…）；不會更動該設定 |

### Engine

單一靜態的一次性 `esp_timer` 依序播放音符：播放階段不涉及任務、佇列與堆積配置。`play()` 在自旋鎖下將事件儲存為待處理狀態並觸發計時器；計時器回呼（esp_timer 任務，Core 0）在自旋鎖之外透過後端啟動／停止音符，音符之間有 10 ms 的間隔。硬體只在回呼中被存取，因此不會出現並行的 LEDC 存取。此回呼與 LVGL tick 計時器共用 esp_timer 任務：正常路徑上不呼叫 LVGL、不進行阻塞呼叫、也不輸出日誌。

**優先順序** — 若新音效的優先順序 ≥ 目前的音效，就會中斷目前的音效，否則會被捨棄：0 = `forward` / `backward`；1 = `selection`、`back`、`active_item`、`response_no`；2 = `error`、`lock`、`unlock`、`wakeup`、`success`、`startup`、原始音調。錯誤音效絕不會被編碼器點擊聲中斷，且快速轉動編碼器會重新起頭播放點擊聲，而不是讓聲音累積。

**限制**（於播放時套用）— 每個事件類別的最大音符數／總時長，從 1 個音符／40 ms（`forward`、`backward`）到 16 個音符／3000 ms（`startup`）；超出 100–5000 Hz 的頻率會以休止符播放。完整表格：[sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md)「限制」。

---

## 定義與自訂

預設音效的單一來源：`resources/sounds/sounds_default.ini`。`generate_resources.py`（搭配 `tools/build_scripts/sound_defs.py`）由此衍生出 `ui_resources` 分割區的 `sounds` blob，以及編譯時內建的備援標頭檔。

- 開機早期：`esp3d_sound.begin()` 使用編譯時的預設值（分割區尚未對應）。
- `UIManager::initialize()` 會在 `esp3d_resources_init()` 之後立即呼叫 `reloadDefinitions()`：事件接著會讀取已對應的 blob（不做複製）；若 blob 不存在、無效或較舊（事件較少），則沿用編譯時的預設值。

自訂途徑（相同的 ini 格式，可只提供部分檔案）：

| 途徑 | 方式 |
|---|---|
| SD 卡 `/esp3dsound.ini` | 開機時由更新服務（`ESP3DUpdateType::sounds`）套用：合併至目前的定義、重寫 blob、檔案更名為 `.ok` / `.bad`、重新開機。語法錯誤會導致整個檔案被拒 |
| 開發板覆蓋檔 | `boards/<board>/resources/sounds/esp3dsound.ini`，於建置時合併 |
| 重新建置 | 編輯 `sounds_default.ini` 並重新建置 `ui_resources` |
| SD 套件（`ui_resources_kit`） | 放在覆寫資料夾中的 `esp3dsound.ini` 會被內嵌進重新建置的 `ui_resources.bin` |

格式（每個事件一個區段，`notes = freq:duration_ms, …`，音符名稱 `C3`..`B8` 可加 `#`，`0` = 休止，`off` 表示該事件靜音）：

```ini
[error]
notes = 100:200
[forward]
notes = off
```

使用指南：`docs/user documentation/ui_resources_customization.md`；範例：`docs/ui_resources/esp3dsound.ini.example`。

---

## UI 整合

`main/display/esp3d_ui.h` 將 UI 巨集對應到事件（功能關閉時為空）：`ESP3D_SELECTION_BEEP` → `selection`、`ESP3D_MOVEMENT_FORWARD_BEEP` / `_BACKWARD_BEEP` → `forward` / `backward`、`ESP3D_ACTIVE_ITEM_BEEP`、`ESP3D_BACK_BEEP`、`ESP3D_RESPONSE_NO_BEEP`、`ESP3D_ERROR_BEEP`、`ESP3D_LOCK_BEEP`、`ESP3D_UNLOCK_BEEP`、`ESP3D_WAKEUP_SOUND`、`ESP3D_SUCCESS_SOUND`、`ESP3D_STARTING_SOUND`；`ESP3D_SAVE_SOUND_STATE_AND_DISABLE` / `ESP3D_RESTORE_SOUND_STATE` → `muteAndSave()` / `restoreMute()`。請參見 [ui_core.md](ui_core.md) §3.7。

---

## 開發板層級設定

**檔案：** `boards/pibot_pendant_v1_0/components/bsp/buzzer_def.h`

```c
buzzer_config_t buzzer_cfg = {
    .output_invert   = !BUZZER_ACTIVE_HIGH_FLAG, // Invert if not active-high
    .gpio_num        = BUZZER_PIN,
    .timer_idx       = BUZZER_PWM_TIMER_IDX,
    .channel_idx     = BUZZER_PWM_CHANNEL_IDX,
    .freq_hz         = BUZZER_PWM_FREQ_HZ,
    .resolution_bits = BUZZER_PWM_RESOLUTION_BITS,
    .duty_percent    = BUZZER_PWM_DUTY_PERCENT,
};
```

當設定 `ESP3D_BUZZER_FEATURE` 時，`board_init()` 會將它傳給 `buzzer_configure()`。PiBot：`BUZZER_PWM_DUTY_PERCENT` = 15（調低的原因是懷疑 SC8002B 在快速重複按鍵提示音時出現的電流峰值會造成 BROWNOUT 重置，2026-11-01，尚未在硬體上確認）。音量在建置時就固定了：沒有使用者音量設定。

`output_invert` 欄位可以在不更動驅動程式邏輯的情況下，同時支援高電位致動與低電位致動的蜂鳴器：`!BUZZER_ACTIVE_HIGH_FLAG` 會針對低電位致動的硬體反轉 GPIO 訊號，使驅動波形在兩種極性下都維持正確。

沒有實體蜂鳴器的開發板，會在各自的 CMakeLists 中讓 `ESP3D_BUZZER_FEATURE` 保持 OFF，或將 `BUZZER_PIN` 定義為 `GPIO_NUM_NC`。後一種情況下，驅動程式的 `GPIO_IS_VALID_OUTPUT_GPIO` 檢查會在設定時回傳 `ESP_ERR_INVALID_ARG`。

---

## 出廠測試 App 與 Bootloader 蜂鳴器

出廠測試應用程式與自訂 bootloader 使用完全獨立、極簡的蜂鳴器實作。它們**不依賴**主韌體的蜂鳴器堆疊。

### 出廠測試 App（GPIO bit-bang）

**位置：** `boards/*/Factory/main/buzzer.c` 與 `buzzer.h`

以搭配 `esp_rom_delay_us` 的直接 GPIO 翻轉迴圈實作。不使用 LEDC，也不使用 FreeRTOS 任務。

```mermaid
flowchart LR
    A([buzzer_init]) --> B[gpio_config OUTPUT]
    B --> C[gpio_set_level 0]

    D([buzzer_beep_short]) --> E{GPIO_IS_VALID_GPIO?}
    E -- 否 --> SKIP([return])
    E -- 是 --> F["以 BEEP_FREQ_HZ 翻轉 GPIO\n共 BEEP_DURATION_MS 個循環"]
```

沒有蜂鳴器硬體的開發板會將 `BUZZER_PIN` 定義為 `GPIO_NUM_NC`；檢查條件 `GPIO_IS_VALID_GPIO(BUZZER_PIN)` 使這兩個函式在這些開發板上成為安全的空操作。

### 自訂 Bootloader（GPIO-LL）

**Location:** `boards/pibot_pendant_v1_0/Factory/custom_bootloader/hooks.c`

在 RTOS 排程器啟動之前，bootloader 鉤子直接使用 `gpio_ll_set_level()`，完全繞過驅動程式層：

| 函式 | 產生的音調 |
|---|---|
| `beep_short()` | 2700 Hz, 100 ms |
| `beep_confirm()` | 2700 Hz 150 ms → 靜音 100 ms → 3200 Hz 150 ms |

這些函式在 bootloader 階段為按鍵觸發的恢復出廠設定事件提供聽覺確認，而該階段沒有堆積記憶體、沒有 RTOS，也無法設定 LEDC 週邊。

### 總結：三種蜂鳴器情境

```mermaid
graph LR
    A["Bootloader\ngpio_ll_set_level\n無 RTOS、無堆積記憶體"] --> B["出廠應用程式\nGPIO 翻轉 + esp_rom_delay_us\n無 LEDC、無任務"]
    B --> C["主韌體\nLEDC PWM + esp_timer 序列器\n聲音模組"]
```

出廠測試 App 保留自己的 `buzzer.c` 副本，與主韌體驅動程式無關。

---

## 建置設定

```cmake
# CMakeLists.txt
OPTION(BUZZER_SERVICE "Buzzer service" OFF)
```

`cmake/features.cmake` 會將它轉成 `-DESP3D_BUZZER_FEATURE=1`。若沒有它，就不會建置聲音模組，UI 巨集為空，`board_init()` 會跳過 `buzzer_configure()`，也不會配置任何 LEDC 計時器或通道。

---

## 相關模組

| 模組 | 關係 |
|---|---|
| [bsp_board_initialization](bsp_board_initialization.md) | `board_init()` 使用各開發板專屬的 `buzzer_cfg` 呼叫 `buzzer_configure()` |
| [bsp_buzzer](bsp_buzzer.md) | 驅動程式的 BSP 視角 |
| [ui_core](ui_core.md) | UI 聲音巨集，`UIManager::initialize()` 中的 `reloadDefinitions()` 呼叫 |
| [esp3d_commands](esp3d_commands.md) | `[ESP250]` 原始音調、`[ESP910]` 啟用／停用 |
| [update_service](update_service.md) | `/esp3dsound.ini` 的 SD 更新（`ESP3DUpdateType::sounds`） |
| [tools_resource_generation](tools_resource_generation.md) | `sounds` 二進位資料區塊（blob）產生 |
| [factory_app](factory_app.md) | 出廠應用程式與自訂開機載入程式中獨立實作的蜂鳴器功能 |
