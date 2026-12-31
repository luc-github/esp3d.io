---
title: "Modulo Factory Buttons"
---

# Modulo Factory Buttons

## Panoramica

Il modulo `factory_buttons` è un driver leggero e portabile per pulsanti GPIO, utilizzato esclusivamente all'interno della [Factory Application](factory_app.md). Fornisce un'API minima basata su polling per inizializzare, interrogare e attendere fino a tre pulsanti fisici sulle schede ESP32 supportate durante i test di fabbrica e le operazioni di flash del firmware.

L'implementazione è **identica su tutte le schede supportate**. Le assegnazioni dei pin specifiche della scheda sono isolate nel file `hw_config.h` di ciascuna scheda, mantenendo la logica del driver completamente generica. Le schede che non hanno pulsanti fisici (in cui i pin sono definiti come `GPIO_NUM_NC`) vengono gestite in modo sicuro: l'inizializzazione non esegue alcuna operazione in modo silenzioso e tutte le interrogazioni restituiscono `false`/`BTN_NONE`.

---

## Architettura e posizione nella Factory Application

Il modulo `factory_buttons` è uno dei diversi driver di input hardware che forniscono eventi di input alla logica principale della Factory Application. Insieme ai driver [Factory Encoder](factory_encoder.md) e [Factory Touch](factory_touch.md), fornisce il livello di input di navigazione fisica utilizzato dal sottosistema Factory Input Dispatch.

```mermaid
graph TD
    subgraph Factory_Application["Applicazione factory (factory_app)"]
        CORE["factory_core<br/>(app_main, sistema dei menu)"]
        DISPATCH["factory_input_dispatch<br/>(dispatch_button, touch_hint_hit_test)"]
        FEEDBACK["factory_visual_feedback<br/>(draw_progress, draw_result…)"]
        ACTIONS["factory_update_actions<br/>(action_sd_update, action_boot_partition…)"]

        subgraph Hardware_Drivers["Driver di input hardware"]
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

    subgraph Support_Drivers["Driver di supporto"]
        GFX["factory_graphics<br/>(gfx_*)"]
        BUZZER["factory_buzzer<br/>(buzzer_beep_short)"]
        SDCARD["factory_sdcard<br/>(sdcard_mount/unmount)"]
    end

    FEEDBACK --> GFX
    ACTIONS --> SDCARD
    DISPATCH --> BUZZER
```

---

## Componenti del modulo

Il modulo espone un'API a quattro funzioni. Una funzione (`pin_bit`) è un helper interno `static` non visibile al di fuori dell'unità di traduzione; le altre tre formano l'interfaccia pubblica dichiarata in `buttons.h`.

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
        <<intestazione>>
        +BTN_NONE
        +BTN_1
        +BTN_2
        +BTN_3
        +button_id_t
    }

    class hw_config_h {
        <<configurazione scheda>>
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

    factory_buttons --> buttons_h : dichiara tipi e API
    factory_buttons --> hw_config_h : legge le assegnazioni dei pin
    factory_buttons --> esp_idf_gpio : configura e legge i GPIO
    factory_buttons --> freertos : genera ritardi per debounce e polling
```

---

## Riferimento dell'API

### `static uint64_t pin_bit(gpio_num_t pin)` *(interno)*

Converte in modo sicuro un numero GPIO in una bitmask a 64 bit compatibile con `gpio_config_t.pin_bit_mask`. Restituisce `0ULL` per qualsiasi pin che non supera `GPIO_IS_VALID_GPIO()` (incluso `GPIO_NUM_NC = -1`). Questo evita che il compilatore segnali uno shift a sinistra negativo sulle schede che definiscono i pin dei pulsanti non utilizzati come `GPIO_NUM_NC`.

```c
static uint64_t pin_bit(gpio_num_t pin)
{
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

---

### `void buttons_init(void)`

Configura i pin GPIO di `BTN_1`, `BTN_2` e `BTN_3` come ingressi con pull-up interni. Usa `pin_bit()` per costruire la maschera combinata; **esce silenziosamente senza chiamare `gpio_config()`** se la maschera calcolata è zero (tutti i pin sono `GPIO_NUM_NC`), il che rende la funzione sicura su schede prive di pulsanti fisici.

| Parametro GPIO        | Valore                  | Motivazione                         |
|-----------------------|-------------------------|-------------------------------------|
| `mode`                | `GPIO_MODE_INPUT`       | Sola lettura                        |
| `pull_up_en`          | `GPIO_PULLUP_ENABLE`    | Collegamento attivo-LOW; a riposo HIGH |
| `pull_down_en`        | `GPIO_PULLDOWN_DISABLE` | Non necessaria con il pull-up       |
| `intr_type`           | `GPIO_INTR_DISABLE`     | Polling puro, nessuna ISR           |

**Chiamata da:** `app_main` in [factory_core](factory_app.md) durante l'inizializzazione dell'hardware.

---

### `bool button_is_pressed(button_id_t btn)`

Lettura istantanea e non bloccante del livello GPIO. Restituisce `true` se il pulsante indicato è attualmente premuto.

| Condizione                        | Valore restituito |
|-----------------------------------|-------------------|
| `btn` fuori da `[BTN_1, BTN_3]`   | `false`           |
| Il pin non è un GPIO valido       | `false`           |
| `gpio_get_level(pin) == 0`        | `true`            |
| `gpio_get_level(pin) == 1`        | `false`           |

Convenzione attivo-LOW: il pulsante porta la linea GPIO a GND quando viene premuto; la resistenza di pull-up la mantiene HIGH quando viene rilasciato.

**Chiamata da:** `button_wait_press()` (internamente) e direttamente dal livello di dispatch degli ingressi dove è necessario un polling immediato dello stato (ad es. `dispatch_button`).

---

### `button_id_t button_wait_press(uint32_t timeout_ms)`

Polling bloccante che scansiona tutti i pulsanti in ordine (`BTN_1` → `BTN_3`) a intervalli di 20 ms. Quando viene rilevato un pulsante premuto, viene applicato un ritardo di debounce di 50 ms e il livello viene ricontrollato. Restituisce l'identificatore del pulsante dopo il completo rilascio di quest'ultimo, più un ritardo di stabilizzazione di 50 ms successivo al rilascio. Restituisce `BTN_NONE` in caso di timeout.

| Parametro       | Valore | Note                                          |
|-----------------|--------|-----------------------------------------------|
| Intervallo di polling | 20 ms | Determina la latenza di risposta nel caso peggiore |
| Ritardo di debounce | 50 ms | Applicato sia al rilevamento della pressione sia alla stabilizzazione dopo il rilascio |
| Timeout = 0     | —      | Attesa infinita; il ciclo prosegue finché un pulsante non viene premuto |

**Chiamata da:** `app_main` (controllo del gate all'avvio iniziale) e `dispatch_button` (navigazione del menu) in [factory_core](factory_app.md).

---

## Flusso di rilevamento della pressione dei pulsanti

```mermaid
flowchart TD
    START([button_wait_press chiamato]) --> TIMEOUT_CHECK{timeout_ms == 0\noppure elapsed < timeout?}
    TIMEOUT_CHECK -- No --> RETURN_NONE([return BTN_NONE])
    TIMEOUT_CHECK -- Sì --> SCAN[Scansiona BTN_1 fino a BTN_3]
    SCAN --> PRESSED{button_is_pressed?}
    PRESSED -- No --> DELAY1[vTaskDelay 20 ms\nelapsed += 20]
    DELAY1 --> TIMEOUT_CHECK
    PRESSED -- Sì --> DEBOUNCE1[vTaskDelay 50 ms\ndebounce]
    DEBOUNCE1 --> RECHECK{button_is_pressed\nancora?}
    RECHECK -- No / rimbalzo --> DELAY1
    RECHECK -- Sì --> WAIT_RELEASE[Polling fino al rilascio\nogni 20 ms]
    WAIT_RELEASE --> DEBOUNCE2[vTaskDelay 50 ms\nstabilizzazione post-rilascio]
    DEBOUNCE2 --> RETURN_BTN([return button_id_t])
```

## Matrice di supporto delle schede

L'implementazione del driver è identica su tutte le schede. Differiscono solo le assegnazioni dei pin nel `hw_config.h` di ciascuna scheda. Nelle schede prive di pulsanti fisici le costanti dei pin non utilizzati sono impostate a `GPIO_NUM_NC`, il che fa sì che `buttons_init()` salti completamente la configurazione dei GPIO.

| Scheda | Percorso del file dei pulsanti | Note |
|---|---|---|
| `esp32_3248s035c` | `boards/esp32_3248s035c/Factory/main/buttons.c` | Fino a 3 pulsanti fisici |
| `esp32_3248s035r` | `boards/esp32_3248s035r/Factory/main/buttons.c` | Fino a 3 pulsanti fisici |
| `esp32s3_4827s043c` | `boards/esp32s3_4827s043c/Factory/main/buttons.c` | Fino a 3 pulsanti fisici |
| `esp32s3_8048_touch_lcd_7` | `boards/esp32s3_8048_touch_lcd_7/Factory/main/buttons.c` | Fino a 3 pulsanti fisici |
| `esp32s3_8048s043c` | `boards/esp32s3_8048s043c/Factory/main/buttons.c` | Fino a 3 pulsanti fisici |
| `esp32s3_8048s050c` | `boards/esp32s3_8048s050c/Factory/main/buttons.c` | Fino a 3 pulsanti fisici |

> **Nota:** le schede `esp32s3_8048s070c`, `esp32s3_bzm_tft35_gt911`, `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` e `pibot_pendant_v1_0` includono anch'esse un file `buttons.c`, ma sono classificate sotto `factory_hardware_drivers` / `factory_app_core` nell'albero dei moduli. Le loro implementazioni seguono lo stesso identico schema.

---

## Dipendenze

```mermaid
graph LR
    subgraph factory_buttons_mod["factory_buttons (buttons.c)"]
        IMPL[Implementazione]
    end

    subgraph Internal_Headers["Header locali della scheda"]
        BTN_H["buttons.h\n(button_id_t, dichiarazioni API)"]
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

| Dipendenza | Tipo | Scopo |
|---|---|---|
| `buttons.h` | Header locale | Dichiara l'enum `button_id_t` (`BTN_NONE`, `BTN_1`–`BTN_3`) e i prototipi delle funzioni |
| `hw_config.h` | Header specifico della scheda | Fornisce le costanti dei numeri GPIO `BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN` |
| `driver/gpio.h` (ESP-IDF) | Sistema | `gpio_config_t`, `gpio_config()`, `gpio_get_level()`, `GPIO_IS_VALID_GPIO()` |
| `freertos/FreeRTOS.h` + `freertos/task.h` | Sistema | `vTaskDelay()`, `pdMS_TO_TICKS()` per i ritardi di debounce e di polling |

---

## Note sul design

**Nessun interrupt.**
Il driver usa polling puro (`GPIO_INTR_DISABLE`). Questo è intenzionale nel contesto dell'applicazione factory, in cui semplicità e prevedibilità prevalgono sui vantaggi in termini di efficienza dell'input basato su interrupt. L'app factory non opera con vincoli di UI in tempo reale.

**Convenzione active-LOW.**
Tutti i pulsanti sono collegati in modo da portare il GPIO a livello basso quando vengono premuti. Le resistenze di pull-up interne sono abilitate, così lo stato di riposo è HIGH senza richiedere componenti esterni.

**Controllo `GPIO_NUM_NC`.**
La funzione di supporto `pin_bit()` centralizza il controllo del pin non valido. Questo design consente a `buttons_init()` di assemblare una bitmask combinata per tutti e tre i pin dei pulsanti e di saltare completamente `gpio_config()` se la scheda non ha pulsanti fisici, invece di richiedere condizioni per singolo pin distribuite nel codice di inizializzazione.

**Attesa bloccante con rilevamento del rilascio.**
`button_wait_press()` attende che il pulsante sia completamente rilasciato prima di tornare. Questo impedisce che la stessa pressione venga consumata due volte (una volta dentro `button_wait_press()` e una volta da una successiva interrogazione `button_is_pressed()` nel chiamante) ed elimina la necessità, per i chiamanti, di implementare il tracciamento del rilascio.

**Ambito limitato all'applicazione factory.**
Questo modulo è destinato esclusivamente all'applicazione factory. Il firmware di produzione usa un sistema di input separato. Per la gestione dei pulsanti a runtime nell'applicazione principale, consulta il [livello di input fisico](Hardware_Peripheral_Drivers.md) del BSP (`phy_buttons_config_t`) e la pipeline degli [eventi di controllo](Hardware_Peripheral_Drivers.md) del firmware principale.

---

## Moduli correlati

| Modulo | Relazione |
|---|---|
| [Applicazione factory (factory_app)](factory_app.md) | Modulo principale; gestisce l'ordine di inizializzazione e chiama `buttons_init()` e `button_wait_press()` |
| [Encoder factory](factory_encoder.md) | Driver di input fratello; fornisce la navigazione con encoder rotativo come alternativa ai pulsanti |
| [Touch factory](factory_touch.md) | Driver di input fratello; fornisce la navigazione touchscreen sulle schede con pannello capacitivo |
| [Buzzer factory](factory_buzzer.md) | Fratello; fornisce un feedback audio attivato dal livello di dispatch degli input sugli eventi dei pulsanti |
| [Grafica factory](factory_graphics.md) | Fratello; disegna le sovrapposizioni di suggerimento dei pulsanti (`draw_button_hint_at`, `draw_button_hints`) corrispondenti ai pulsanti fisici gestiti qui |
| [Livello di astrazione hardware](Hardware_Peripheral_Drivers.md) | Fornisce il driver equivalente dei pulsanti per il runtime (`phy_buttons_config_t`) usato nel firmware di produzione — non usato dall'app factory |
