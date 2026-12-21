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

The driver only starts and stops a PWM tone. Sequencing and timing belong to the sound module. The former blocking `buzzer_bip()`, the malloc + task based `buzzer_play()` and `buzzer_tone.h` were removed.

| Function | Description |
|---|---|
| `esp_err_t buzzer_configure(const buzzer_config_t *config)` | Configures the LEDC timer and channel for the buzzer GPIO |
| `esp_err_t buzzer_tone_start(uint16_t freq_hz)` | Starts a continuous tone; non-blocking, no log on success, safe from an `esp_timer` callback. `0` silences the buzzer |
| `esp_err_t buzzer_tone_stop(void)` | Silences the buzzer; non-blocking, no log on success |

`buzzer_config_t`:

| Field | Meaning |
|---|---|
| `output_invert` | Invert the GPIO (active-low buzzer) |
| `gpio_num` | Buzzer GPIO |
| `timer_idx` / `channel_idx` | LEDC timer / channel |
| `freq_hz` | Default PWM frequency |
| `resolution_bits` | PWM resolution |
| `duty_percent` | Tone duty cycle 1–50 % = **volume** (50 = loudest, lower = quieter and less supply current); 0 (field omitted) = 50 %, the previous behavior |

---

## 第 2 層 — 聲音模組

**Location:** `main/modules/buzzer/`

| File | Role |
|---|---|
| `esp3d_sound.h` | Public API: `ESP3DSoundEvent`, `ESP3DSound`, `esp3d_sound` |
| `esp3d_sound.cpp` | Engine: definitions, limits, priorities, `esp_timer` sequencer, mute stack, `/esp3dsound.ini` update |
| `esp3d_sound_defaults.h` | **Generated** (gitignored) from `resources/sounds/sounds_default.ini`: compiled-in defaults + blob ID |
| `esp3d_sound_backend.h` | Backend interface (internal) |
| `esp3d_sound_backend_tone.cpp` | Tone backend (LEDC buzzer driver) |

### Events

`selection`, `forward`, `backward`, `active_item`, `back`, `response_no`, `error`, `lock`, `wakeup`, `success`, `startup`, `unlock` (`ESP3DSoundEvent`, in storage order — new events are always appended).

### `ESP3DSound` API

| Method | Description |
|---|---|
| `begin()` / `end()` | Start (idempotent, also reloads the enabled state from settings) / stop |
| `reloadDefinitions()` | Point each event to its slot in the mapped `ui_resources` blob, or keep the compiled default |
| `enabled(fromSettings)` / `enable(on, toSettings)` | Global on / off (`esp3d_buzzer_on` setting) |
| `play(event)` | Non-blocking, any task, best effort: dropped when disabled or when a higher-priority sound is playing |
| `playTone(freq_hz, duration_ms)` | Raw tone for `[ESP250]`: 100–5000 Hz, 1–3000 ms; `ESP_ERR_INVALID_STATE` when disabled or busy, `ESP_ERR_INVALID_ARG` when out of range |
| `stop()` | Stop the current sound |
| `muteAndSave()` / `restoreMute()` / `resetMute()` | Counted mute stack (tool change, probe…); does not touch the setting |

### Engine

One static one-shot `esp_timer` sequences the notes: no task, no queue, no heap allocation at play time. `play()` stores the event as pending under a spinlock and fires the timer; the timer callback (esp_timer task, Core 0) starts / stops notes through the backend outside the spinlock, with a 10 ms gap between notes. The hardware is only touched from the callback, so there is no concurrent LEDC access. The callback shares the esp_timer task with the LVGL tick timer: no LVGL call, no blocking call, no log on the normal path.

**Priority** — a new sound preempts the current one if its priority is ≥ the current one, otherwise it is dropped: 0 = `forward` / `backward`; 1 = `selection`, `back`, `active_item`, `response_no`; 2 = `error`, `lock`, `unlock`, `wakeup`, `success`, `startup`, raw tone. An error is never cut by an encoder click, and fast encoder turns restart the click instead of piling up.

**Limits** (applied at play time) — max notes / total duration per event class, from 1 note / 40 ms (`forward`, `backward`) to 16 notes / 3000 ms (`startup`); frequencies outside 100–5000 Hz play as rests. Full table: [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) "Limits".

---

## 定義與自訂

Single source of the default sounds: `resources/sounds/sounds_default.ini`. `generate_resources.py` (with `tools/build_scripts/sound_defs.py`) derives from it both the `sounds` blob of the `ui_resources` partition and the compiled-in fallback header.

- Early boot: `esp3d_sound.begin()` uses the compiled defaults (partition not mapped yet).
- `UIManager::initialize()` calls `reloadDefinitions()` right after `esp3d_resources_init()`: events then read the mapped blob (no copy); an absent, invalid or older blob (fewer events) keeps the compiled defaults.

Customization paths (same ini format, partial files allowed):

| Path | How |
|---|---|
| SD card `/esp3dsound.ini` | Applied at boot by the update service (`ESP3DUpdateType::sounds`): merged into the current definitions, blob rewritten, file renamed `.ok` / `.bad`, reboot. A syntax error rejects the whole file |
| Board overlay | `boards/<board>/resources/sounds/esp3dsound.ini`, merged at build time |
| Rebuild | Edit `sounds_default.ini` and rebuild `ui_resources` |
| SD kit (`ui_resources_kit`) | An `esp3dsound.ini` in the overrides folder is baked into the rebuilt `ui_resources.bin` |

Format (one section per event, `notes = freq:duration_ms, …`, note names `C3`..`B8` with optional `#`, `0` = rest, `off` mutes the event):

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

Boards with no buzzer hardware define `BUZZER_PIN` as `GPIO_NUM_NC`; the guard `GPIO_IS_VALID_GPIO(BUZZER_PIN)` makes both functions safe no-ops on those boards.

### 自訂 Bootloader（GPIO-LL）

**Location:** `boards/pibot_pendant_v1_0/Factory/custom_bootloader/hooks.c`

Before the RTOS scheduler starts, the bootloader hooks use `gpio_ll_set_level()` directly, bypassing the driver layer entirely:

| Function | Tone produced |
|---|---|
| `beep_short()` | 2700 Hz, 100 ms |
| `beep_confirm()` | 2700 Hz 150 ms → 100 ms silence → 3200 Hz 150 ms |

These functions provide auditory confirmation of button-triggered factory-reset events during the bootloader phase, where no heap, no RTOS, and no LEDC peripheral setup is available.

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
