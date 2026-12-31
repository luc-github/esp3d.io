---
title: "factory_buzzer"
---

# factory_buzzer

Il modulo `factory_buzzer` è un driver di buzzer minimale e sincrono usato esclusivamente all'interno dell'**Applicazione di fabbrica**. Fornisce un semplice feedback acustico — un singolo beep breve — durante il test di fabbrica, il flash del firmware e le operazioni OTA, usando una tecnica bit-banged a onda quadra che non richiede periferiche LEDC/PWM né infrastruttura FreeRTOS.

> **Ambito:** questo modulo riguarda solo il buzzer a livello dell'app di fabbrica. Per il buzzer completo del firmware della pulsantiera (LEDC PWM + task FreeRTOS + sequenze di toni), vedi [bsp_buzzer](bsp_buzzer.md).

---

## Panoramica dell'architettura

`factory_buzzer` è uno dei diversi driver hardware per scheda che formano il sottile livello di astrazione hardware dell'applicazione di fabbrica. Si trova accanto a `factory_buttons`, `factory_encoder`, `factory_touch` e `factory_lcd_drivers` come figlio diretto di `factory_app`.

```mermaid
graph TD
    FA[Applicazione Factory]
    FA --> FC[factory_core<br/><i>app_main · menu · azioni di aggiornamento</i>]
    FA --> FG[factory_graphics<br/><i>gfx_* · snap_*</i>]
    FA --> FB[factory_buttons<br/><i>buttons_init · button_is_pressed</i>]
    FA --> FBZ[factory_buzzer<br/><i>buzzer_init · buzzer_beep_short</i>]
    FA --> FE[factory_encoder<br/><i>encoder_init · encoder_read</i>]
    FA --> FT[factory_touch<br/><i>touch_init · touch_read</i>]
    FA --> FL[factory_lcd_drivers<br/><i>st7796_* · st7262_* · ili9341_*</i>]
    FA --> FS[factory_sdcard<br/><i>sdcard_mount · sdcard_unmount</i>]
    FA --> FBT[custom_bootloader<br/><i>solo pibot · beep pre-app</i>]

    style FBZ fill:#f0a040,stroke:#c07010,color:#000
```

---

## Filosofia del design

Il buzzer di fabbrica è volutamente minimale. L'applicazione di fabbrica viene eseguita prima che il firmware principale sia attivo e deve funzionare in un ambiente ridotto al minimo — nessuna dipendenza dallo scheduler RTOS, nessuna pressione sull'heap, nessuna configurazione del timer LEDC. L'approccio bit-bang soddisfa tutti questi vincoli senza alcun overhead di configurazione delle periferiche.

La tabella seguente lo confronta con il `bsp_buzzer` completo usato dal firmware principale della pulsantiera:

| Aspetto | `factory_buzzer` | [`bsp_buzzer`](bsp_buzzer.md) (app principale) |
|---|---|---|
| Generazione del segnale | Toggle GPIO bit-bang | PWM hardware LEDC |
| Modello di esecuzione | Sincrono / bloccante | Task FreeRTOS + coda |
| Interfaccia | Funzioni C semplici | Classe C++ `Buzzer` |
| Controllo del tono | Fisso — 2700 Hz / 40 ms | Sequenze `buzzer_tone_t[]` |
| Intervallo di frequenza | Valore fisso singolo | `freq_hz` arbitrario per ogni tono |
| Dipendenze ESP-IDF | `driver/gpio.h`, `esp_rom_sys.h` | LEDC, FreeRTOS, semaphore |
| Allocazione dinamica | Nessuna | `malloc` per l'array dei toni |
| Contesto | Task `app_main` di fabbrica | Qualsiasi task FreeRTOS |

---

## Supporto delle schede

Il modulo viene istanziato una volta per ogni scheda supportata. In ogni scheda, `hw_config.h` definisce `BUZZER_PIN` come il numero GPIO assegnato al trasduttore del buzzer.

Le schede prive di un buzzer fisico impostano `BUZZER_PIN = GPIO_NUM_NC`. Tutte le schede della serie ESP32-S3 e le varianti più recenti di ESP32 includono una guardia `GPIO_IS_VALID_GPIO()` che su queste schede non esegue alcuna operazione in modo silenzioso. `pibot_pendant_v1_0` è una variante più vecchia, precedente lo schema della guardia — il suo `BUZZER_PIN` è sempre un GPIO reale, quindi non serve alcuna guardia.

| Scheda | Buzzer fisico | Guardia `GPIO_IS_VALID_GPIO` |
|---|:---:|:---:|
| `esp32_3248s035c` | ✓ | ✓ |
| `esp32_3248s035r` | ✓ | ✓ |
| `esp32s3_4827s043c` | ✓ | ✓ |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ |
| `esp32s3_8048s043c` | ✓ | ✓ |
| `esp32s3_8048s050c` | ✓ | ✓ |
| `esp32s3_8048s070c` | ✓ | ✓ |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ |
| `esp32s3_hmi43v3` | ✓ | ✓ |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ |
| `pibot_pendant_v1_0` | ✓ | ✗ (pin sempre valido) |

---

## Struttura dei file

Ogni scheda include la propria copia di `buzzer.c` in `boards/<board>/Factory/main/`. Le implementazioni sono funzionalmente identiche in tutte le schede con guardia; la variante pibot semplicemente omette le guardie.

```
boards/
├── esp32_3248s035c/Factory/main/buzzer.c
├── esp32_3248s035r/Factory/main/buzzer.c
├── esp32s3_4827s043c/Factory/main/buzzer.c
├── esp32s3_8048_touch_lcd_7/Factory/main/buzzer.c
├── esp32s3_8048s043c/Factory/main/buzzer.c
├── esp32s3_8048s050c/Factory/main/buzzer.c
├── esp32s3_8048s070c/Factory/main/buzzer.c
├── esp32s3_bzm_tft35_gt911/Factory/main/buzzer.c
├── esp32s3_hmi43v3/Factory/main/buzzer.c
├── esp32s3_zx3d50ce02s_usrc_4832/Factory/main/buzzer.c
└── pibot_pendant_v1_0/
    ├── Factory/main/buzzer.c                       ← factory app (no guard)
    └── Factory/custom_bootloader/hooks.c           ← bootloader-stage beeps
```

## Riferimento API

### `void buzzer_init(void)`

Configura `BUZZER_PIN` come uscita push-pull e la porta a livello basso (silenzioso).

- Se `BUZZER_PIN == GPIO_NUM_NC`, restituisce immediatamente senza toccare alcun registro.
- Deve essere chiamato una volta da `app_main` prima di qualsiasi chiamata a `buzzer_beep_short`.
- Usa `gpio_config()` tramite una struct `gpio_config_t`; l'helper interno `pin_bit()` costruisce la bitmask in modo sicuro.

### `void buzzer_beep_short(void)`

Emette un singolo beep breve usando un'onda quadra generata via bit-banging.

| Parametro | Valore | Derivazione |
|---|---|---|
| Frequenza | 2700 Hz | `BEEP_FREQ_HZ` |
| Durata | 40 ms | `BEEP_DURATION_MS` |
| Semiperiodo | ≈ 185 µs | `1 000 000 / (2 × 2700)` |
| Numero di cicli | 108 | `(2700 × 40) / 1000` |

- Se `BUZZER_PIN == GPIO_NUM_NC`, restituisce immediatamente.
- **Bloccante**: occupa il task che lo chiama per ≈ 40 ms. Nell'applicazione di fabbrica questo è accettabile — la chiamata avviene da `app_main` prima che venga avviato qualsiasi scheduler LVGL e in quel punto non si applica alcun vincolo in tempo reale.

### `static uint64_t pin_bit(gpio_num_t pin)` *(interno)*

Restituisce la bitmask GPIO a 64 bit richiesta da `gpio_config_t.pin_bit_mask`. Restituisce `0` per i pin non validi (negativi), impedendo un comportamento indefinito dovuto a un conteggio di shift negativo all'interno di `gpio_config()`.

```c
static uint64_t pin_bit(gpio_num_t pin)
{
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

> Questo helper non è presente nella variante `pibot_pendant_v1_0` perché quella scheda sposta in modo incondizionato un numero GPIO noto come valido.

---

## Tempistica dei segnali

### Forma d'onda quadra (un periodo)

```
          ← 185 µs →← 185 µs →
GPIO  ____|  HIGH   |   LOW   | HIGH ...
                                        × 108 cycles ≈ 40 ms total
```

### Sequenza di chiamata

```mermaid
sequenceDiagram
    participant App  as factory app_main
    participant BZ   as buzzer_beep_short()
    participant GPIO as driver GPIO ESP32

    App->>BZ: buzzer_beep_short()
    activate BZ
    loop 108 cicli (~40 ms totali)
        BZ->>GPIO: gpio_set_level(BUZZER_PIN, 1)
        Note over BZ: esp_rom_delay_us(185 µs)
        BZ->>GPIO: gpio_set_level(BUZZER_PIN, 0)
        Note over BZ: esp_rom_delay_us(185 µs)
    end
    BZ-->>App: return
    deactivate BZ
```

---

## Flusso di inizializzazione e utilizzo

```mermaid
flowchart TD
    AM[app_main] --> BI[buzzer_init]
    AM --> OI[other hardware init\nbuttons · touch · display · encoder]

    BI --> GC{GPIO_IS_VALID_GPIO\nBUZZER_PIN ?}
    GC -- No  --> NOP1[return - nessuna azione]
    GC -- Sì --> GP[gpio_config push-pull output\nset level LOW]
    GP --> RDY[Buzzer pronto]

    RDY --> EV[Azione dell'utente / evento di aggiornamento]
    EV --> BS[buzzer_beep_short]
    BS --> GC2{GPIO_IS_VALID_GPIO\nBUZZER_PIN ?}
    GC2 -- No  --> NOP2[return - nessuna operazione]
    GC2 -- Sì --> WV[Genera 108 cicli d'onda quadra\n≈ 40 ms a 2700 Hz]
    WV --> DONE[return al chiamante]
```

---

## Variante di bootloader personalizzata (solo `pibot_pendant_v1_0`)

La scheda `pibot_pendant_v1_0` include un componente bootloader personalizzato di ESP-IDF (`Factory/custom_bootloader/hooks.c`) che contiene le proprie primitive indipendenti del buzzer. Queste vengono eseguite nella fase del bootloader, prima che il framework applicativo IDF venga inizializzato, e quindi non possono condividere codice o periferiche con il livello dell'app factory.

L'implementazione usa `gpio_ll_set_level()` (accesso diretto ai registri) invece di `gpio_set_level()` per evitare qualsiasi dipendenza dal framework dei driver.

### Funzioni del buzzer nella fase del bootloader

| Funzione | Frequenza | Durata | Scopo |
|---|---|---|---|
| `buzzer_tone(freq_hz, duration_ms)` | Configurabile | Configurabile | Primitive bit-bang generica |
| `beep_short()` | 2700 Hz | 100 ms | Conferma la pressione di BTN3 in recovery |
| `beep_confirm()` | 2700 Hz + 3200 Hz | 150 ms + 150 ms | Conferma il successo del reset OTA |

### Flusso di avvio in recovery con feedback del buzzer

```mermaid
flowchart TD
    BAI[bootloader_after_init] --> GI[Init GPIO:\nbuzzer → output\nBTN3 → input + pull-up]
    GI --> W[Attendi 100 ms - il pull-up si stabilizza]
    W --> BP{BTN3 premuto?}
    BP -- No  --> NB[Avvio normale - nessun beep]
    BP -- Sì --> BS[beep_short\n2700 Hz / 100 ms\nacknowledge]
    BS --> WR{Wait for BTN3 release\nmax 5 s}
    WR -- Timeout --> NB
    WR -- Rilasciato --> BOE[backup_and_erase_otadata]
    BOE --> BC[beep_confirm\n2700 Hz + 3200 Hz\nsuccesso]
    BC --> RST[Ripristino software\nla partizione di fabbrica si avvia]
```

> La variante del bootloader è volutamente autonoma. Condivide la stessa definizione di `BUZZER_PIN` tramite `hw_config.h` ma viene compilata come componente bootloader ESP-IDF separato e collegata nell'immagine del bootloader, non nel binario dell'applicazione factory.

---

## Dipendenze del componente

```mermaid
graph LR
    FBZ[factory_buzzer]
    HW[hw_config.h<br/><i>BUZZER_PIN</i>]
    GPIO[driver/gpio.h<br/><i>gpio_config · gpio_set_level</i>]
    ROM[esp_rom_sys.h<br/><i>esp_rom_delay_us</i>]

    FBZ --> HW
    FBZ --> GPIO
    FBZ --> ROM

    BSP[bsp_buzzer<br/><i>app principale - non usata dal test di fabbrica</i>]
    style BSP fill:#cccccc,stroke:#999,color:#333,stroke-dasharray: 5 5
```

`factory_buzzer` è un driver foglia senza dipendenze di runtime tra moduli. L'unica relazione di runtime è che `factory_core` chiama `buzzer_beep_short()` nei punti di conferma delle azioni all'interno di `app_main`.

---

## Relazione con gli altri moduli

| Modulo | Relazione |
|---|---|
| [bsp_buzzer](bsp_buzzer.md) | Buzzer dell'applicazione principale — LEDC + FreeRTOS; sottosistema completamente separato, non utilizzato nel contesto factory |
| [factory_app](factory_app.md) | Genitore; `app_main` chiama `buzzer_init()` all'avvio e `buzzer_beep_short()` per confermare le azioni |
| [factory_buttons](factory_buttons.md) | Driver di input di pari livello; entrambi vengono inizializzati insieme in `app_main` |
| [factory_hardware_drivers](factory_app.md) | Gruppo di pari livello che contiene il buzzer, i pulsanti, l'encoder e il touch equivalenti per la famiglia di schede ESP32-S3 |
| [custom_bootloader](factory_app.md) | Solo `pibot_pendant_v1_0` — fornisce un buzzer indipendente a livello di registro per i segnali di recupero pre-applicazione |
