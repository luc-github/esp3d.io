---
title: "蜂鸣器模块（声音系统）"
---

# 蜂鸣器模块（声音系统）

**Buzzer** 模块为 ESP3D-X 手持控制器固件提供可听见的反馈。自 a14 起，它就是**声音模块**（`main/modules/buzzer/`，全局 `esp3d_sound`）：固件的其余部分只指明*发生了什么*（`ESP3DSoundEvent`），从不涉及它听起来如何。该模块把每个事件解析为一份音符列表（编译进固件的默认值、`ui_resources` blob，或用户的 `/esp3dsound.ini`），用单个 `esp_timer` 按时序播放，并通过后端接口驱动硬件。目前唯一的后端是 LEDC 蜂鸣器驱动上的 PWM 音调；之后可以加入音频解码器后端，而无需改动调用方。

权威设计参考：[sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md)（API 规则、引擎、优先级、限制、ini 格式、blob 布局）。设计理由与剩余工作：[sound_customization_design.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/sound_customization_design.md)。

仅在 `BUZZER_SERVICE` 为 ON 时构建（`ESP3D_BUZZER_FEATURE`）；目前只有 `pibot_pendant_v1_0` 启用它。

---

## 目录

- [架构概述](#架构概述)
- [第 1 层 — 硬件驱动](#第-1-层--硬件驱动)
- [第 2 层 — 声音模块](#第-2-层--声音模块)
- [定义与自定义](#定义与自定义)
- [UI 集成](#ui-集成)
- [开发板级配置](#开发板级配置)
- [出厂 App 与 Bootloader 蜂鸣器](#出厂应用与-bootloader-蜂鸣器)
- [构建配置](#构建配置)
- [相关模块](#相关模块)

---

## 架构概述

```mermaid
graph TD
    subgraph Callers["调用方"]
        UI["UI 宏（esp3d_ui.h）\nESP3D_SELECTION_BEEP …"]
        CMD["[ESP250] playTone()\n[ESP910] / [ESP401] begin()"]
        SET["settings_screen\nenable()"]
    end
    subgraph Module["main/modules/buzzer/"]
        SND["ESP3DSound（esp3d_sound）\n事件 · 优先级 · 限制\n静音栈 · 启用设置"]
        DEF["定义\n编译期默认值（esp3d_sound_defaults.h）\n或 ui_resources 数据块 'sounds'"]
        TIM["esp_timer 单次触发\n音符序列器（esp_timer 任务，核心 0）"]
        BK["ESP3DSoundBackend\n音调后端（esp3d_sound_backend_tone.cpp）"]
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

## 第 1 层 — 硬件驱动

**位置：** `hardware/common/drivers/buzzer/`（`buzzer.c`、`buzzer.h`、`buzzer_config.h`）

该驱动只负责启动和停止 PWM 音调。音符序列与时序由声音模块负责。原先阻塞式的 `buzzer_bip()`、基于 malloc + 任务的 `buzzer_play()` 以及 `buzzer_tone.h` 已被移除。

| 函数 | 说明 |
|---|---|
| `esp_err_t buzzer_configure(const buzzer_config_t *config)` | 为蜂鸣器 GPIO 配置 LEDC 定时器和通道 |
| `esp_err_t buzzer_tone_start(uint16_t freq_hz)` | 启动连续音调；非阻塞，成功时不记录日志，可在 `esp_timer` 回调中安全调用。`0` 使蜂鸣器静音 |
| `esp_err_t buzzer_tone_stop(void)` | 使蜂鸣器静音；非阻塞，成功时不记录日志 |

`buzzer_config_t`：

| 字段 | 含义 |
|---|---|
| `output_invert` | 反转 GPIO（低电平有效的蜂鸣器） |
| `gpio_num` | 蜂鸣器 GPIO |
| `timer_idx` / `channel_idx` | LEDC 定时器 / 通道 |
| `freq_hz` | 默认 PWM 频率 |
| `resolution_bits` | PWM 分辨率 |
| `duty_percent` | 音调占空比 1–50 % = **音量**（50 = 最响，越低则越安静且供电电流越小）；0（省略该字段）= 50 %，即先前的行为 |

---

## 第 2 层 — 声音模块

**位置：** `main/modules/buzzer/`

| 文件 | 作用 |
|---|---|
| `esp3d_sound.h` | 公共 API：`ESP3DSoundEvent`、`ESP3DSound`、`esp3d_sound` |
| `esp3d_sound.cpp` | 引擎：定义、限制、优先级、`esp_timer` 序列器、静音栈、`/esp3dsound.ini` 更新 |
| `esp3d_sound_defaults.h` | **自动生成**（已加入 gitignore），来源为 `resources/sounds/sounds_default.ini`：编译内置的默认值 + blob ID |
| `esp3d_sound_backend.h` | 后端接口（内部） |
| `esp3d_sound_backend_tone.cpp` | 音调后端（LEDC 蜂鸣器驱动） |

### 事件

`selection`、`forward`、`backward`、`active_item`、`back`、`response_no`、`error`、`lock`、`wakeup`、`success`、`startup`、`unlock`（`ESP3DSoundEvent`，按存储顺序排列 —— 新事件始终追加在末尾）。

### `ESP3DSound` API

| 方法 | 说明 |
|---|---|
| `begin()` / `end()` | 启动（幂等，同时从设置重新加载启用状态）/ 停止 |
| `reloadDefinitions()` | 将每个事件指向已映射的 `ui_resources` blob 中对应的槽位，否则保留编译内置的默认值 |
| `enabled(fromSettings)` / `enable(on, toSettings)` | 全局开 / 关（`esp3d_buzzer_on` 设置） |
| `play(event)` | 非阻塞，可在任意任务中调用，尽力而为：当已禁用或有更高优先级的声音正在播放时会被丢弃 |
| `playTone(freq_hz, duration_ms)` | 供 `[ESP250]` 使用的原始音调：100–5000 Hz，1–3000 ms；已禁用或忙时返回 `ESP_ERR_INVALID_STATE`，超出范围时返回 `ESP_ERR_INVALID_ARG` |
| `stop()` | 停止当前声音 |
| `muteAndSave()` / `restoreMute()` / `resetMute()` | 带计数的静音栈（换刀、探测等）；不修改该设置 |

### 引擎

一个静态的一次性 `esp_timer` 负责编排音符：播放时不创建任务、不使用队列、不进行堆内存分配。`play()` 在自旋锁下将事件存为待处理并触发定时器；定时器回调（esp_timer 任务，Core 0）在自旋锁之外通过后端启动 / 停止音符，音符之间留有 10 ms 间隔。硬件只在回调中被访问，因此不存在并发的 LEDC 访问。该回调与 LVGL tick 定时器共用 esp_timer 任务：正常路径上不调用 LVGL、不进行阻塞调用、不记录日志。

**优先级** —— 若新声音的优先级 ≥ 当前声音的优先级，则抢占当前声音，否则被丢弃：0 = `forward` / `backward`；1 = `selection`、`back`、`active_item`、`response_no`；2 = `error`、`lock`、`unlock`、`wakeup`、`success`、`startup`、原始音调。错误音永远不会被编码器点击声打断，快速转动编码器时会重新开始点击声，而不是叠加。

**限制**（在播放时应用）—— 每个事件类别的最大音符数 / 总时长，从 1 个音符 / 40 ms（`forward`、`backward`）到 16 个音符 / 3000 ms（`startup`）；超出 100–5000 Hz 的频率按休止符播放。完整表格：[sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) 中的 "Limits"。

---

## 定义与自定义

默认声音的唯一来源：`resources/sounds/sounds_default.ini`。`generate_resources.py`（配合 `tools/build_scripts/sound_defs.py`）从中派生出 `ui_resources` 分区的 `sounds` blob 以及编译内置的回退头文件。

- 启动早期：`esp3d_sound.begin()` 使用编译内置的默认值（分区尚未映射）。
- `UIManager::initialize()` 在 `esp3d_resources_init()` 之后立即调用 `reloadDefinitions()`：此后事件读取已映射的 blob（不复制）；若 blob 缺失、无效或较旧（事件更少），则保留编译内置的默认值。

自定义途径（相同的 ini 格式，允许部分文件）：

| 途径 | 方式 |
|---|---|
| SD 卡 `/esp3dsound.ini` | 由更新服务在启动时应用（`ESP3DUpdateType::sounds`）：合并到当前定义中，重写 blob，文件重命名为 `.ok` / `.bad`，然后重启。语法错误会导致整个文件被拒绝 |
| 开发板覆盖 | `boards/<board>/resources/sounds/esp3dsound.ini`，在构建时合并 |
| 重新构建 | 编辑 `sounds_default.ini` 并重新构建 `ui_resources` |
| SD 套件（`ui_resources_kit`） | 覆盖文件夹中的 `esp3dsound.ini` 会被打包进重新构建的 `ui_resources.bin` |

格式（每个事件一个 section，`notes = freq:duration_ms, …`，音名 `C3`..`B8` 可带 `#`，`0` = 休止符，`off` 使该事件静音）：

```ini
[error]
notes = 100:200
[forward]
notes = off
```

用户指南：`docs/user documentation/ui_resources_customization.md`；示例：`docs/ui_resources/esp3dsound.ini.example`。

---

## UI 集成

`main/display/esp3d_ui.h` 将 UI 宏映射到事件（该功能关闭时为空）：`ESP3D_SELECTION_BEEP` → `selection`、`ESP3D_MOVEMENT_FORWARD_BEEP` / `_BACKWARD_BEEP` → `forward` / `backward`、`ESP3D_ACTIVE_ITEM_BEEP`、`ESP3D_BACK_BEEP`、`ESP3D_RESPONSE_NO_BEEP`、`ESP3D_ERROR_BEEP`、`ESP3D_LOCK_BEEP`、`ESP3D_UNLOCK_BEEP`、`ESP3D_WAKEUP_SOUND`、`ESP3D_SUCCESS_SOUND`、`ESP3D_STARTING_SOUND`；`ESP3D_SAVE_SOUND_STATE_AND_DISABLE` / `ESP3D_RESTORE_SOUND_STATE` → `muteAndSave()` / `restoreMute()`。参见 [ui_core.md](ui_core.md) §3.7。

---

## 开发板级配置

**文件：** `boards/pibot_pendant_v1_0/components/bsp/buzzer_def.h`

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

`board_init()` 在设置了 `ESP3D_BUZZER_FEATURE` 时将其传递给 `buzzer_configure()`。PiBot：`BUZZER_PWM_DUTY_PERCENT` = 15（调低是因为怀疑 SC8002B 在快速重复按键提示音时的电流峰值会导致 BROWNOUT 复位，2026-11-01，尚未在硬件上确认）。音量在编译时固定：没有用户音量设置。

`output_invert` 字段无需更改驱动逻辑即可同时支持高电平有效和低电平有效的蜂鸣器：`!BUZZER_ACTIVE_HIGH_FLAG` 会为低电平有效的硬件反转 GPIO 信号，从而在两种极性下都保持正确的驱动波形。

没有物理蜂鸣器的开发板要么在其 CMakeLists 中将 `ESP3D_BUZZER_FEATURE` 保持为 OFF，要么将 `BUZZER_PIN` 定义为 `GPIO_NUM_NC`。后一种情况下，驱动的 `GPIO_IS_VALID_OUTPUT_GPIO` 检查会在配置时返回 `ESP_ERR_INVALID_ARG`。

---

## 出厂应用与 Bootloader 蜂鸣器

出厂测试应用和自定义 bootloader 使用完全独立、极简的蜂鸣器实现。它们**不依赖**主固件的蜂鸣器模块栈。

### 出厂应用（GPIO 位操作）

**位置：**`boards/*/Factory/main/buzzer.c` 和 `buzzer.h`

实现为使用 `esp_rom_delay_us` 的直接 GPIO 翻转循环。不使用 LEDC，也不使用 FreeRTOS 任务。

```mermaid
flowchart LR
    A([buzzer_init]) --> B[gpio_config OUTPUT]
    B --> C[gpio_set_level 0]

    D([buzzer_beep_short]) --> E{GPIO_IS_VALID_GPIO?}
    E -- 否 --> SKIP([return])
    E -- 是 --> F["以 BEEP_FREQ_HZ 翻转 GPIO\n持续 BEEP_DURATION_MS 个周期"]
```

没有蜂鸣器硬件的开发板将 `BUZZER_PIN` 定义为 `GPIO_NUM_NC`；守卫 `GPIO_IS_VALID_GPIO(BUZZER_PIN)` 使这两个函数在这些开发板上安全地成为空操作。

### 自定义引导程序（GPIO-LL）

**位置：** `boards/pibot_pendant_v1_0/Factory/custom_bootloader/hooks.c`

在 RTOS 调度器启动之前，引导程序钩子直接使用 `gpio_ll_set_level()`，完全绕过驱动层：

| 函数 | 产生的音调 |
|---|---|
| `beep_short()` | 2700 Hz，100 ms |
| `beep_confirm()` | 2700 Hz 150 ms → 静音 100 ms → 3200 Hz 150 ms |

这些函数在引导程序阶段为按键触发的恢复出厂设置事件提供听觉确认，而该阶段没有堆内存、没有 RTOS，也没有 LEDC 外设的初始化。

### 总结：三种蜂鸣器上下文

```mermaid
graph LR
    A["引导程序\ngpio_ll_set_level\n无 RTOS，无堆"] --> B["工厂应用\nGPIO 翻转 + esp_rom_delay_us\n无 LEDC，无任务"]
    B --> C["主固件\nLEDC PWM + esp_timer 序列器\n声音模块"]
```

Factory 应用保留各自的 `buzzer.c` 副本，独立于主固件驱动。

---

## 构建配置

```cmake
# CMakeLists.txt
OPTION(BUZZER_SERVICE "Buzzer service" OFF)
```

`cmake/features.cmake` 将其转换为 `-DESP3D_BUZZER_FEATURE=1`。若没有它，声音模块不会被构建，UI 宏为空，`board_init()` 会跳过 `buzzer_configure()`，也不会分配任何 LEDC 定时器或通道。

## 相关模块

| 模块 | 关系 |
|---|---|
| [bsp_board_initialization](bsp_board_initialization.md) | `board_init()` 使用开发板专用的 `buzzer_cfg` 调用 `buzzer_configure()` |
| [bsp_buzzer](bsp_buzzer.md) | 驱动的 BSP 视图 |
| [ui_core](ui_core.md) | UI 声音宏，`UIManager::initialize()` 中的 `reloadDefinitions()` 调用 |
| [esp3d_commands](esp3d_commands.md) | `[ESP250]` 原始音调，`[ESP910]` 启用 / 禁用 |
| [update_service](update_service.md) | `/esp3dsound.ini` SD 更新（`ESP3DUpdateType::sounds`） |
| [tools_resource_generation](tools_resource_generation.md) | `sounds` 数据块生成 |
| [factory_app](factory_app.md) | 工厂应用和自定义引导程序的独立蜂鸣器实现 |
