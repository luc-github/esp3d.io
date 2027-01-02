---
title: "Modul Factory Buttons"
---

# Modul Factory Buttons

## Übersicht

Das Modul `factory_buttons` ist ein leichtgewichtiger, portabler Treiber für GPIO-Tasten, der ausschließlich innerhalb der [Factory-Anwendung](factory_app.md) verwendet wird. Er stellt eine minimale API auf Polling-Basis bereit, mit der sich bis zu drei physische Taster auf unterstützten ESP32-Boards initialisieren, abfragen und auf ihre Betätigung warten lassen – während der Factory-Tests und bei der Firmware-Flash-Vorgängen.

Die Implementierung ist **auf allen unterstützten Boards identisch**. Board-spezifische Pin-Belegungen sind in der jeweiligen `hw_config.h` des Boards gekapselt, wodurch die Treiberlogik vollständig generisch bleibt. Boards ohne physische Taster (bei denen die Pins als `GPIO_NUM_NC` definiert sind) werden sicher behandelt: Die Initialisierung erfolgt lautlos ohne Aktion, und alle Abfragen geben `false`/`BTN_NONE` zurück.

---

## Architektur und Position in der Factory-Anwendung

Das Modul `factory_buttons` ist einer von mehreren Hardware-Eingangstreibern, die Eingabeevents in die Kernlogik der Factory-Anwendung einspeisen. Zusammen mit den Treibern [Factory-Encoder](factory_encoder.md) und [Factory-Touch](factory_touch.md) stellt es die physische Navigationseingabeschicht bereit, die vom Subsystem Factory Input Dispatch verwendet wird.

```mermaid
graph TD
    subgraph Factory_Application["Factory-Anwendung (factory_app)"]
        CORE["factory_core<br/>(app_main, Menüsystem)"]
        DISPATCH["factory_input_dispatch<br/>(dispatch_button, touch_hint_hit_test)"]
        FEEDBACK["factory_visual_feedback<br/>(draw_progress, draw_result…)"]
        ACTIONS["factory_update_actions<br/>(action_sd_update, action_boot_partition…)"]

        subgraph Hardware_Drivers["Treiber für Hardware-Eingaben"]
            BUTTONS["📦 factory_buttons<br/>(buttons_init, button_is_pressed,<br/>button_wait_press)"]
            ENCODER["factory_encoder<br/>(encoder_init, encoder_read)"]
            TOUCH["factory_touch<br/>(touch_init, touch_read)"]
        end
    end

    BUTTONS --> DISPATCH
    ENCODER --> DISPATCH
    TOUCH --> DISPATCH
    DISPATCH --> CORE
    CORE --> FEEDBACK
    CORE --> ACTIONS

    subgraph Support_Drivers["Unterstützende Treiber"]
        GFX["factory_graphics<br/>(gfx_*)"]
        BUZZER["factory_buzzer<br/>(buzzer_beep_short)"]
        SDCARD["factory_sdcard<br/>(sdcard_mount/unmount)"]
    end

    FEEDBACK --> GFX
    ACTIONS --> SDCARD
    DISPATCH --> BUZZER
```

---

## Modulkomponenten

Das Modul stellt eine API mit vier Funktionen bereit. Eine Funktion (`pin_bit`) ist ein `static` interner Helfer, der außerhalb der Übersetzungseinheit nicht sichtbar ist; die übrigen drei bilden die öffentliche Schnittstelle, die in `buttons.h` deklariert ist.

```mermaid
classDiagram
    class factory_buttons {
        -gpio_num_t btn_pins[3]
        -uint64_t pin_bit(gpio_num_t pin)
        +void buttons_init()
        +bool button_is_pressed(button_id_t btn)
        +button_id_t button_wait_press(uint32_t timeout_ms)
    }

    class buttons_h {
        <<Header>>
        +BTN_NONE
        +BTN_1
        +BTN_2
        +BTN_3
        +button_id_t
    }

    class hw_config_h {
        <<Boardkonfiguration>>
        +BUTTON_1_PIN
        +BUTTON_2_PIN
        +BUTTON_3_PIN
    }

    class esp_idf_gpio {
        <<ESP-IDF>>
        +gpio_config()
        +gpio_get_level()
        +GPIO_IS_VALID_GPIO()
    }

    class freertos {
        <<FreeRTOS>>
        +vTaskDelay()
        +pdMS_TO_TICKS()
    }

    factory_buttons --> buttons_h : deklariert Typen und API
    factory_buttons --> hw_config_h : liest Pin-Zuweisungen
    factory_buttons --> esp_idf_gpio : konfiguriert und liest GPIO
    factory_buttons --> freertos : Verzögerungen für Debouncing und Polling
```

---

## API-Referenz

### `static uint64_t pin_bit(gpio_num_t pin)` *(intern)*

Wandelt eine GPIO-Nummer auf sichere Weise in eine 64-Bit-Bitmaske um, die mit `gpio_config_t.pin_bit_mask` kompatibel ist. Gibt `0ULL` für jeden Pin zurück, für den `GPIO_IS_VALID_GPIO()` nicht zutrifft (einschließlich `GPIO_NUM_NC = -1`). Dies verhindert, dass der Compiler auf Boards, die unbenutzte Button-Pins als `GPIO_NUM_NC` definieren, eine negative Linksverschiebung beanstandet.

```c
static uint64_t pin_bit(gpio_num_t pin)
{
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

### `void buttons_init(void)`

Konfiguriert die GPIO-Pins für `BTN_1`, `BTN_2` und `BTN_3` als Eingänge mit internen Pull-ups. Verwendet `pin_bit()`, um die kombinierte Maske zu erstellen; **gibt stillschweigend zurück, ohne `gpio_config()` aufzurufen**, wenn die berechnete Maske null ist (alle Pins sind `GPIO_NUM_NC`), wodurch die Funktion auf Boards ohne physische Tasten sicher ist.

| GPIO-Parameter         | Wert                  | Begründung                          |
|------------------------|-----------------------|-------------------------------------|
| `mode`                 | `GPIO_MODE_INPUT`     | Nur-Lesezugriff                     |
| `pull_up_en`           | `GPIO_PULLUP_ENABLE`  | Verdrahtung active-LOW; Ruhezustand HIGH |
| `pull_down_en`         | `GPIO_PULLDOWN_DISABLE` | Bei Pull-up nicht erforderlich    |
| `intr_type`            | `GPIO_INTR_DISABLE`   | Reines Polling, kein ISR            |

**Aufgerufen von:** `app_main` in [factory_core](factory_app.md) während der Hardware-Initialisierung.

---

### `bool button_is_pressed(button_id_t btn)`

Unverzügliche, nicht blockierende Auslesung des GPIO-Pegels. Gibt `true` zurück, wenn die angegebene Taste derzeit gedrückt gehalten wird.

| Bedingung                            | Rückgabewert |
|--------------------------------------|--------------|
| `btn` außerhalb von `[BTN_1, BTN_3]` | `false`      |
| Der Pin ist kein gültiger GPIO       | `false`      |
| `gpio_get_level(pin) == 0`           | `true`       |
| `gpio_get_level(pin) == 1`           | `false`      |

Active-LOW-Konvention: Die Taste zieht die GPIO-Leitung beim Drücken auf GND; der Pull-up-Widerstand hält sie auf HIGH, solange sie nicht gedrückt wird.

**Aufgerufen von:** `button_wait_press()` (intern) und direkt von der Eingabe-Dispatch-Schicht dort, wo ein sofortiges Polling des Status erforderlich ist (z. B. `dispatch_button`).

---

### `button_id_t button_wait_press(uint32_t timeout_ms)`

Blockierendes Polling, das alle Tasten der Reihe nach (`BTN_1` → `BTN_3`) in 20-ms-Intervallen abtastet. Wird eine Taste als gedrückt erkannt, wird eine Entprellverzögerung von 50 ms angewendet und der Pegel erneut geprüft. Gibt den Tastenbezeichner zurück, nachdem die Taste vollständig losgelassen ist, zuzüglich einer Stabilisierungsverzögerung von 50 ms nach dem Loslassen. Gibt bei Timeout `BTN_NONE` zurück.

| Parameter        | Wert | Hinweise                                     |
|------------------|------|----------------------------------------------|
| Poll-Intervall   | 20 ms | Bestimmt die Latenz im ungünstigsten Fall   |
| Entprellverzögerung | 50 ms | Wird sowohl bei der Druckerkennung als auch bei der Stabilisierung nach dem Loslassen angewendet |
| Timeout = 0      | —    | Unendliches Warten; die Schleife läuft, bis eine Taste gedrückt wird |

**Aufgerufen von:** `app_main` (initiale Boot-Gate-Prüfung) und `dispatch_button` (Menünavigation) in [factory_core](factory_app.md).

---

## Ablauf der Tastendruckerfassung

```mermaid
flowchart TD
    START([button_wait_press aufgerufen]) --> TIMEOUT_CHECK{timeout_ms == 0\noder elapsed < timeout?}
    TIMEOUT_CHECK -- Nein --> RETURN_NONE([return BTN_NONE])
    TIMEOUT_CHECK -- Ja --> SCAN[BTN_1 bis BTN_3 scannen]
    SCAN --> PRESSED{button_is_pressed?}
    PRESSED -- Nein --> DELAY1[vTaskDelay 20 ms\nelapsed += 20]
    DELAY1 --> TIMEOUT_CHECK
    PRESSED -- Ja --> DEBOUNCE1[vTaskDelay 50 ms\nEntprellung]
    DEBOUNCE1 --> RECHECK{button_is_pressed\nerneut?}
    RECHECK -- Nein / Prellzeit --> DELAY1
    RECHECK -- Ja --> WAIT_RELEASE[Auf Loslassen warten\nalle 20 ms]
    WAIT_RELEASE --> DEBOUNCE2[vTaskDelay 50 ms\nAbwarten nach dem Loslassen]
    DEBOUNCE2 --> RETURN_BTN([return button_id_t])
```

## Unterstützungsmatrix der Boards

Die Treiberimplementierung ist auf allen Boards identisch. Nur die Pin-Belegungen in der `hw_config.h` des jeweiligen Boards unterscheiden sich. Boards ohne physische Tasten setzen unverwendete Pin-Konstanten auf `GPIO_NUM_NC`, wodurch `buttons_init()` die GPIO-Konfiguration vollständig überspringt.

| Board | Pfad zur Tastendatei | Hinweise |
|---|---|---|
| `esp32_3248s035c` | `boards/esp32_3248s035c/Factory/main/buttons.c` | Bis zu 3 physische Tasten |
| `esp32_3248s035r` | `boards/esp32_3248s035r/Factory/main/buttons.c` | Bis zu 3 physische Tasten |
| `esp32s3_4827s043c` | `boards/esp32s3_4827s043c/Factory/main/buttons.c` | Bis zu 3 physische Tasten |
| `esp32s3_8048_touch_lcd_7` | `boards/esp32s3_8048_touch_lcd_7/Factory/main/buttons.c` | Bis zu 3 physische Tasten |
| `esp32s3_8048s043c` | `boards/esp32s3_8048s043c/Factory/main/buttons.c` | Bis zu 3 physische Tasten |
| `esp32s3_8048s050c` | `boards/esp32s3_8048s050c/Factory/main/buttons.c` | Bis zu 3 physische Tasten |

> **Hinweis:** Die Boards `esp32s3_8048s070c`, `esp32s3_bzm_tft35_gt911`, `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` und `pibot_pendant_v1_0` liefern ebenfalls eine `buttons.c` mit, werden aber im Modulbaum unter `factory_hardware_drivers` / `factory_app_core` eingeordnet. Ihre Implementierungen folgen dem gleichen identischen Muster.

---

## Abhängigkeiten

```mermaid
graph LR
    subgraph factory_buttons_mod["factory_buttons (buttons.c)"]
        IMPL[Implementierung]
    end

    subgraph Internal_Headers["Boardlokale Header-Dateien"]
        BTN_H["buttons.h\n(button_id_t, API-Deklarationen)"]
        HW_H["hw_config.h\n(BUTTON_1/2/3_PIN)"]
    end

    subgraph ESP_IDF["ESP-IDF"]
        GPIO["driver/gpio.h\n(gpio_config, gpio_get_level,\nGPIO_IS_VALID_GPIO)"]
    end

    subgraph FreeRTOS_mod["FreeRTOS"]
        TASK["freertos/task.h\n(vTaskDelay, pdMS_TO_TICKS)"]
    end

    IMPL --> BTN_H
    IMPL --> HW_H
    IMPL --> GPIO
    IMPL --> TASK
```

| Abhängigkeit | Typ | Zweck |
|---|---|---|
| `buttons.h` | Lokaler Header | Deklariert die `button_id_t`-Enum (`BTN_NONE`, `BTN_1`–`BTN_3`) und die Funktionsprototypen |
| `hw_config.h` | Board-spezifischer Header | Stellt die GPIO-Nummernkonstanten `BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN` bereit |
| `driver/gpio.h` (ESP-IDF) | System | `gpio_config_t`, `gpio_config()`, `gpio_get_level()`, `GPIO_IS_VALID_GPIO()` |
| `freertos/FreeRTOS.h` + `freertos/task.h` | System | `vTaskDelay()`, `pdMS_TO_TICKS()` für Entprell- und Abfrageverzögerungen |

---

## Designhinweise

**Keine Interrupts.**
Der Treiber arbeitet mit reiner Abfrage (`GPIO_INTR_DISABLE`). Dies ist im Kontext der Factory-Anwendung absichtlich so: Einfachheit und Vorhersagbarkeit wiegen schwerer als die Effizienzgewinne interruptgesteuerter Eingaben. Die Factory-App arbeitet nicht unter Echtzeit-UI-Beschränkungen.

**Aktiv-LOW-Konvention.**
Alle Tasten sind so verschaltet, dass sie den GPIO beim Drücken auf LOW ziehen. Interne Pull-up-Widerstände sind aktiviert, sodass der Ruhezustand HIGH ist, ohne dass externe Komponenten erforderlich sind.

**`GPIO_NUM_NC`-Absicherung.**
Die Hilfsfunktion `pin_bit()` bündelt die Prüfung auf ungültige Pins. Dieses Design ermöglicht es `buttons_init()`, eine kombinierte Bitmaske für alle drei Tasten-Pins zu erstellen und `gpio_config()` vollständig zu überspringen, wenn das Board keine physischen Tasten hat, anstatt bedingte Abfragen pro Pin zu verlangen, die im Init-Code verstreut sind.

**Blockierendes Warten mit Loslasserkennung.**
`button_wait_press()` wartet, bis die Taste vollständig losgelassen ist, bevor es zurückkehrt. Dies verhindert, dass derselbe Druck zweimal verbraucht wird (einmal innerhalb von `button_wait_press()`, einmal durch eine anschließende `button_is_pressed()`-Abfrage im Aufrufer), und erspart den Aufrufern die Implementierung einer Loslass-Verfolgung.

**Nur für die Factory.**
Dieses Modul ist nur für die Factory-Anwendung bestimmt. Die Produktions-Firmware verwendet ein separates Eingabesystem. Siehe die BSP-[Schicht für physische Eingaben](Hardware_Peripheral_Drivers.md) (`phy_buttons_config_t`) und die [Steuerereignis](Hardware_Peripheral_Drivers.md)-Pipeline der Haupt-Firmware für die Tastenbehandlung zur Laufzeit in der Hauptanwendung.

---

## Verwandte Module

| Modul | Beziehung |
|---|---|
| [Factory Application (factory_app)](factory_app.md) | Übermodul; bestimmt die Initialisierungsreihenfolge und ruft `buttons_init()` und `button_wait_press()` auf |
| [Factory Encoder](factory_encoder.md) | Geschwister-Treiber für Eingaben; bietet Drehgeber-Navigation als Alternative zu Drucktasten |
| [Factory Touch](factory_touch.md) | Geschwister-Treiber für Eingaben; bietet Touchscreen-Navigation auf Boards mit kapazitivem Panel |
| [Factory Buzzer](factory_buzzer.md) | Geschwistermodul; bietet Audio-Feedback, das von der Eingabe-Dispatch-Schicht bei Tastenereignissen ausgelöst wird |
| [Factory Graphics](factory_graphics.md) | Geschwistermodul; rendert Hinweis-Overlays für Tasten (`draw_button_hint_at`, `draw_button_hints`), die den hier behandelten physischen Tasten entsprechen |
| [Hardware Abstraction Layer](Hardware_Peripheral_Drivers.md) | Stellt den entsprechenden Laufzeit-Tastentreiber (`phy_buttons_config_t`) bereit, der in der Produktions-Firmware verwendet wird — wird von der Factory-App nicht verwendet |
