---
title: "BSP 蜂鳴器模組"
---

# BSP 蜂鳴器模組

蜂鳴器的板級視角：BSP 如何接上共用的 LEDC 驅動程式。應用層的部分（音效事件、優先順序、自訂）屬於 sound module，其文件見 [buzzer.md](buzzer.md) 與 [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md)。

舊的應用層（`Buzzer` 類別 / `esp3d_buzzer`、`esp3d_notes.h`、阻塞式的 `buzzer_bip()`、以 malloc + task 為基礎的 `buzzer_play()`、`buzzer_tone.h`）已於 a14 移除。

---

## 堆疊

```mermaid
graph TD
    SND["音效模組（main/modules/buzzer/）\nesp3d_sound · esp_timer 序列器\ntone 後端"]
    DRV["LEDC 驅動程式（hardware/common/drivers/buzzer/）\nbuzzer_configure() · buzzer_tone_start() · buzzer_tone_stop()"]
    BSP["BSP（boards/pibot_pendant_v1_0/components/bsp/）\nboard_config.h 常數 · buzzer_def.h · board_init()"]
    BSP -->|"buzzer_configure(&buzzer_cfg)"| DRV
    SND -->|"tone 啟動 / 停止"| DRV
```

---

## 開發板常數（`board_config.h`、PiBot）

| Constant | Value | Meaning |
|---|---|---|
| `BUZZER_PIN` | `GPIO_NUM_26` | Buzzer GPIO |
| `BUZZER_ACTIVE_HIGH_FLAG` | `1` | GPIO level for buzzer on |
| `BUZZER_PWM_FREQ_HZ` | `1000` | Default PWM frequency (each note sets its own) |
| `BUZZER_PWM_RESOLUTION_BITS` | `10` | Duty resolution |
| `BUZZER_PWM_TIMER_IDX` / `BUZZER_PWM_CHANNEL_IDX` | `1` / `1` | LEDC timer / channel |
| `BUZZER_PWM_DUTY_PERCENT` | `15` | Volume (1–50 %, 50 = loudest); lowered because SC8002B current peaks on fast repeated key beeps are suspected of causing BROWNOUT resets (2026-11-01, not confirmed on hardware) |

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

## 驅動程式 API（`hardware/common/drivers/buzzer/buzzer.h`）

| 函式 | 說明 |
|---|---|
| `buzzer_configure(const buzzer_config_t *config)` | 為蜂鳴器 GPIO 設定 LEDC 計時器與通道 |
| `buzzer_tone_start(uint16_t freq_hz)` | 連續音調，非阻塞，可安全地在 `esp_timer` 回呼中呼叫；`0` = 靜音 |
| `buzzer_tone_stop(void)` | 靜音，非阻塞 |

只有 sound module 的 tone 後端會在其 `esp_timer` 回呼中呼叫 `buzzer_tone_start()` / `buzzer_tone_stop()`，因此不會出現並行的 LEDC 存取。

沒有蜂鳴器的開發板會將 `BUZZER_SERVICE` 保持為 OFF（目前只有 `pibot_pendant_v1_0` 啟用它）。Factory 應用程式與 PiBot 自訂 bootloader 有各自獨立的蜂鳴器程式碼，請參見 [buzzer.md](buzzer.md) 的「Factory App & Bootloader Buzzer」。

---

## 相關模組

- [buzzer](buzzer.md) — 音效模組、事件、自訂
- [bsp_board_initialization](bsp_board_initialization.md) — `board_init()`
- [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) — PiBot BSP
