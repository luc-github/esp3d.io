---
title: "BSP 蜂鸣器模块"
---

# BSP 蜂鸣器模块

蜂鸣器的板级视图：BSP 如何接入共享的 LEDC 驱动。应用侧（声音事件、优先级、自定义）由声音模块负责，相关文档见 [buzzer.md](buzzer.md) 和 [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md)。

原先的应用层（`Buzzer` 类 / `esp3d_buzzer`、`esp3d_notes.h`、阻塞式的 `buzzer_bip()`、基于 malloc + task 的 `buzzer_play()`、`buzzer_tone.h`）已在 a14 中移除。

---

## 层次结构

```mermaid
graph TD
    SND["声音模块（main/modules/buzzer/）\nesp3d_sound · esp_timer 序列器\ntone 后端"]
    DRV["LEDC 驱动（hardware/common/drivers/buzzer/）\nbuzzer_configure() · buzzer_tone_start() · buzzer_tone_stop()"]
    BSP["BSP（boards/pibot_pendant_v1_0/components/bsp/）\nboard_config.h 常量 · buzzer_def.h · board_init()"]
    BSP -->|"buzzer_configure(&buzzer_cfg)"| DRV
    SND -->|"tone 启动 / 停止"| DRV
```

---

## 板级常量（`board_config.h`，PiBot）

| 常量 | 值 | 含义 |
|---|---|---|
| `BUZZER_PIN` | `GPIO_NUM_26` | Buzzer GPIO |
| `BUZZER_ACTIVE_HIGH_FLAG` | `1` | 使蜂鸣器响的 GPIO 电平 |
| `BUZZER_PWM_FREQ_HZ` | `1000` | 默认 PWM 频率（每个音符各自设置） |
| `BUZZER_PWM_RESOLUTION_BITS` | `10` | 占空比分辨率 |
| `BUZZER_PWM_TIMER_IDX` / `BUZZER_PWM_CHANNEL_IDX` | `1` / `1` | LEDC 定时器 / 通道 |
| `BUZZER_PWM_DUTY_PERCENT` | `15` | 音量（1–50 %，50 = 最大）；调低是因为怀疑 SC8002B 在快速重复按键提示音时的电流峰值会导致 BROWNOUT 复位（2026-11-01，尚未在硬件上确认） |

## `buzzer_def.h`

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

## `board_init()`

```c
#if (ESP3D_BUZZER_FEATURE)
    ret = buzzer_configure(&buzzer_cfg);
    if (ret != ESP_OK)
    {
        esp3d_log_e("Buzzer initialization failed");
        return ret;
    }
#endif  // ESP3D_BUZZER_FEATURE
```

---

## 驱动 API（`hardware/common/drivers/buzzer/buzzer.h`）

| 函数 | 描述 |
|---|---|
| `buzzer_configure(const buzzer_config_t *config)` | 为蜂鸣器 GPIO 配置 LEDC 定时器与通道 |
| `buzzer_tone_start(uint16_t freq_hz)` | 连续音调，非阻塞，可在 `esp_timer` 回调中安全调用；`0` 表示静音 |
| `buzzer_tone_stop(void)` | 静音，非阻塞 |

只有声音模块的 tone 后端会在其 `esp_timer` 回调中调用 `buzzer_tone_start()` / `buzzer_tone_stop()`，因此不存在并发的 LEDC 访问。

没有蜂鸣器的开发板会将 `BUZZER_SERVICE` 保持为 OFF（目前只有 `pibot_pendant_v1_0` 启用了它）。Factory 应用和 PiBot 自定义 bootloader 有各自独立的蜂鸣器代码，见 [buzzer.md](buzzer.md) 中的 "Factory App & Bootloader Buzzer"。

---

## 相关模块

- [buzzer](buzzer.md) — 声音模块、事件、自定义
- [bsp_board_initialization](bsp_board_initialization.md) — `board_init()`
- [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) — PiBot BSP
