---
title: "pibot_pendant_v1_0_factory_app_input"
---

# pibot\_pendant\_v1\_0\_factory\_app\_input

Sottosistema di input per l'applicazione di fabbrica/ripristino della PiBot Pendant v1.0. Fornisce
driver basati su polling per tutti i periferici di input fisici: tre pulsanti a pressione, un
encoder rotativo a quadratura, un touchscreen capacitivo e un buzzer per il feedback tattile,
costruito direttamente sulle primitive di ESP-IDF senza code RTOS, ISR o le astrazioni usate
dal BSP di produzione.

---

## Indice

1. [Scopo e ambito](#1-scopo-e-ambito)
2. [Contesto nell'app di fabbrica](#2-contesto-nellapp-di-fabbrica)
3. [Architettura del modulo](#3-architettura-dei-moduli)
4. [Riferimento dei componenti](#4-riferimento-dei-componenti)
   - 4.1 [Pulsanti](#41-pulsanti)
   - 4.2 [Encoder rotativo](#42-encoder-rotativo)
   - 4.3 [Controller touch](#43-controller-touch)
   - 4.4 [Buzzer](#44-buzzer)
5. [Tipi di dati](#5-tipi-di-dati)
6. [Flusso degli eventi di input](#6-flusso-degli-eventi-di-input)
7. [Mappatura hardware](#7-mappatura-hardware)
8. [Decisioni di progettazione](#8-decisioni-di-progettazione)
9. [Moduli correlati](#9-moduli-correlati)

---

## 1. Scopo e ambito

L'applicazione di fabbrica/ripristino funziona in modo indipendente dal firmware principale della
pulsantiera. Il suo scopo è la convalida hardware, la gestione delle partizioni OTA e gli
aggiornamenti del firmware tramite scheda SD. Poiché deve funzionare anche quando il firmware
principale è assente o corrotto, non può dipendere dal BSP di alto livello né dallo stack di
driver del firmware principale.

Questo modulo di input fornisce il minimo indispensabile per gestire i controlli fisici della
pulsantiera durante una sessione di fabbrica:

| Periferico | File | Scopo |
|---|---|---|
| Pulsanti a pressione (×3) | `buttons.c` | Navigazione nel menu, conferma delle azioni |
| Encoder rotativo | `encoder.c` | Scorrimento degli elenchi, regolazione dei valori |
| Pannello touch FT6336U | `touch.c / touch.h` | Interazione con il menu basata sul touch |
| Buzzer passivo | `buzzer.c` | Feedback acustico sulle azioni dell'utente |

Tutti e quattro i driver sono **solo basati su polling**. Non vengono usate routine di servizio
di interrupt, gruppi di eventi FreeRTOS né buffer circulari. Il loop principale dell'applicazione
in [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md)
chiama direttamente ogni driver.

---

## 2. Contesto nell'app di fabbrica

```mermaid
graph TD
    subgraph pibot_pendant_v1_0_factory_app["pibot_pendant_v1_0_factory_app"]
        MAIN["main.c\n(app_main / ciclo del menu)"]
        INPUT["**modulo di input** ← sei qui\npulsanti · encoder · touch · buzzer"]
        DISPLAY["modulo di display\ngfx · ili9341"]
        STORAGE["modulo di storage\nsdcard"]
        TOOLS["strumenti\nflash_all · flash_factory\ngenerate_font · snap2png"]
    end

    MAIN -->|chiamate| INPUT
    MAIN -->|chiamate| DISPLAY
    MAIN -->|chiamate| STORAGE

    subgraph Hardware
        BTN["Pulsanti\n(GPIO, attivo basso)"]
        ENC["Encoder\n(PCNT quadratura)"]
        TCH["Touch\n(FT6336U / I2C)"]
        BZR["Buzzer\n(GPIO bit-bang)"]
        LCD["LCD ILI9341\n(SPI)"]
        SD["Scheda SD\n(SPI)"]
    end

    INPUT -->|Polling GPIO| BTN
    INPUT -->|Lettura PCNT| ENC
    INPUT -->|Lettura I2C| TCH
    INPUT -->|Cambio GPIO| BZR
    DISPLAY --> LCD
    STORAGE --> SD

    subgraph BOOTLOADER["Bootloader personalizzato\n(pibot_pendant_v1_0_bootloader)"]
        BL_HOOKS["hooks.c\nbeep_short / beep_confirm\nbackup_and_erase_otadata"]
    end

    BL_HOOKS -.->|stessa tecnica bit-bang| BZR
```

L'applicazione di fabbrica si trova in `boards/pibot_pendant_v1_0/Factory/` ed è
costruita come progetto ESP-IDF completamente separato dal firmware principale
della pulsantiera. Condivide le **definizioni dei pin hardware** (`hw_config.h`)
con gli hook del bootloader, ma non ha alcuna dipendenza a tempo di compilazione
dal albero sorgente del firmware principale.

---

## 3. Architettura dei moduli

### 3.1 Struttura statica

```mermaid
classDiagram
    class buttons {
        -gpio_num_t btn_pins[3]
        +buttons_init() void
        +button_is_pressed(button_id_t) bool
        +button_wait_press(timeout_ms) button_id_t
    }

    class encoder {
        -pcnt_unit_handle_t s_pcnt_unit
        -bool s_initialized
        +encoder_init() esp_err_t
        +encoder_read() int
    }

    class touch {
        -bool s_initialized
        -touch_write_byte(reg, data) esp_err_t
        -touch_read_registers(reg, data, len) esp_err_t
        +touch_init() void
        +touch_read() touch_point_t
    }

    class touch_point_t {
        +bool pressed
        +int16_t x
        +int16_t y
    }

    class buzzer {
        +buzzer_init() void
        +buzzer_beep_short() void
    }

    touch --> touch_point_t : restituisce
    buttons --> button_id_t : usa enum
```

### 3.2 Mappa delle dipendenze periferiche

```mermaid
graph LR
    subgraph "Periferiche ESP-IDF"
        GPIO["driver/gpio"]
        PCNT["driver/pulse_cnt"]
        I2C["driver/i2c"]
        ROM["esp_rom_sys"]
    end

    subgraph "FreeRTOS"
        TASK["freertos/task\n(vTaskDelay)"]
    end

    subgraph "Configurazione della scheda"
        HW["hw_config.h\n(assegnazione dei pin)"]
        LOG["factory_log.h\n(macro FACTORY_LOGD)"]
    end

    buttons --> GPIO
    buttons --> TASK
    buttons --> HW

    encoder --> PCNT
    encoder --> GPIO
    encoder --> HW
    encoder --> LOG

    touch --> I2C
    touch --> TASK
    touch --> HW
    touch --> LOG

    buzzer --> GPIO
    buzzer --> ROM
    buzzer --> HW
```

---

## 4. Riferimento dei componenti

### 4.1 Pulsanti

**File:** `boards/pibot_pendant_v1_0/Factory/main/buttons.c`

#### Panoramica

Gestisce tre pulsanti tattili (BTN_1, BTN_2, BTN_3). I pulsanti sono cablati
**attivi a livello basso**: il GPIO legge `0` quando viene premuto e `1` quando
viene rilasciato. Le resistenze di pull-up interne sono abilitate; non sono
necessarie resistenze esterne.

#### Inizializzazione

```c
void buttons_init(void);
```

Configura `BUTTON_1_PIN`, `BUTTON_2_PIN` e `BUTTON_3_PIN` (da `hw_config.h`)
come ingressi con pull-up abilitati, senza interrupt.

**Configurazione GPIO applicata:**

| Campo | Valore |
|---|---|
| mode | `GPIO_MODE_INPUT` |
| pull_up_en | `GPIO_PULLUP_ENABLE` |
| pull_down_en | `GPIO_PULLDOWN_DISABLE` |
| intr_type | `GPIO_INTR_DISABLE` |

#### API

```c
bool button_is_pressed(button_id_t btn);
```

Restituisce `true` se il GPIO di `btn` legge `0` (attivo-basso). Restituisce `false`
immediatamente se `btn` è fuori dall'intervallo valido (`BTN_1`–`BTN_3`).

---

```c
button_id_t button_wait_press(uint32_t timeout_ms);
```

Chiamata bloccante. Effettua il polling di tutti e tre i pulsanti a intervalli di 20 ms,
applicando un debounce di 50 ms sul rilevamento. Attende che il pulsante venga **rilasciato**
prima di tornare, poi aggiunge un secondo debounce di 50 ms dopo il rilascio.

| `timeout_ms` | Comportamento |
|---|---|
| `0` | Attende all'infinito |
| `> 0` | Restituisce `BTN_NONE` dopo quel numero di millisecondi se non si verifica alcuna pressione |

#### Diagramma temporale dei pulsanti

```mermaid
sequenceDiagram
    participant Caller
    participant Poller as Task di polling
    participant GPIO as Pin GPIO

    Caller->>Poller: button_wait_press(timeout_ms)
    loop polling ogni 20 ms
        Poller->>GPIO: gpio_get_level()
        GPIO-->>Poller: HIGH (non premuto)
    end
    Poller->>GPIO: gpio_get_level()
    GPIO-->>Poller: LOW (pressione rilevata)
    Poller->>Poller: vTaskDelay 50 ms debounce
    Poller->>GPIO: gpio_get_level()
    GPIO-->>Poller: LOW (confermato)
    loop attendi il rilascio, polling ogni 20 ms
        Poller->>GPIO: gpio_get_level()
        GPIO-->>Poller: LOW (ancora premuto)
    end
    Poller->>GPIO: gpio_get_level()
    GPIO-->>Poller: HIGH (rilasciato)
    Poller->>Poller: vTaskDelay 50 ms debounce post-rilascio
    Poller-->>Caller: button_id_t BTN_1 / BTN_2 / BTN_3
```

### 4.2 Encoder rotativo

**File:** `boards/pibot_pendant_v1_0/Factory/main/encoder.c`

#### Panoramica

Implementa la decodifica in quadratura dell'encoder rotativo della pulsantiera
utilizzando la periferica **PCNT** (Pulse Counter) dell'ESP32.
Il processo è completamente in polling: l'hardware accumula i conteggi in modo
autonomo e l'applicazione legge i click accumulati su richiesta.

#### Costanti di configurazione

| Costante | Valore | Note |
|---|---|---|
| `PULSES_PER_DETENT` | `4` | Regola se la rotazione risulta troppo sensibile o troppo lenta |
| Limite superiore | `1000` | Limite di saturazione del PCNT |
| Limite inferiore | `-1000` | Limite di saturazione del PCNT |
| Filtro glitch | `1000 ns` | Corrisponde all'impostazione del firmware principale nel BSP di produzione |

#### Inizializzazione

```c
esp_err_t encoder_init(void);
```

Configura un'unità PCNT con due canali per la decodifica quadraturale completa:

- **Canale A** — rileva i fronti su `ENCODER_A_PIN`, usa `ENCODER_B_PIN` come livello
- **Canale B** — rileva i fronti su `ENCODER_B_PIN`, usa `ENCODER_A_PIN` come livello

Entrambi i canali sono configurati per le azioni quadraturali standard (incremento in una direzione di fronte, decremento nell'altra, invertito in base al livello del pin opposto). I pull-up interni GPIO sono abilitati; sulla scheda non sono presenti pull-up esterni.

Restituisce `ESP_OK` in caso di successo; chiama internamente `ESP_ERROR_CHECK` in caso di errore di qualsiasi API PCNT.

#### Lettura degli scatti

```c
int encoder_read(void);
```

Legge il conteggio PCNT, lo divide per `PULSES_PER_DETENT` per produrre **scatti di detente** interi, azzera il contatore e restituisce il numero di scatti. Restituisce `0` se non è inizializzato o se non c'è stato movimento dall'ultima chiamata.

> **Nota:** Gli impulsi residui (inferiori a una detente completa) vengono scartati a ogni lettura.
> Questo impedisce l'accumulo di deriva con i tipici intervalli di polling di 100 ms. Il compromesso
> è trascurabile data la risoluzione fisica in detenti dell'encoder.

#### Diagramma della decodifica quadraturale

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Idle

    Idle --> CW_Step : Fronte di salita, B è HIGH
    CW_Step --> Idle : Il conteggio PCNT aumenta

    Idle --> CCW_Step : Fronte di salita, B è LOW
    CCW_Step --> Idle : Il conteggio PCNT diminuisce

    note right of CW_Step
        Detent completo = 4 fronti PCNT
        encoder_read() restituisce
        conteggio accumulato diviso per 4
        poi azzera il contatore
    end note
```

---

### 4.3 Controller touch

**File:** `boards/pibot_pendant_v1_0/Factory/main/touch.c`,  
`boards/pibot_pendant_v1_0/Factory/main/touch.h`

#### Panoramica

Fornisce un'interfaccia di polling minima al controller touch capacitivo **FT6336U**
su I2C. La modalità a interrupt è disabilitata deliberatamente per mantenere
l'app di fabbrica autonoma e senza interrupt. Le coordinate vengono restituite
nello spazio dei pixel dello schermo senza alcuna trasformazione di swap o invert
necessaria per questa scheda.

#### Inizializzazione

```c
void touch_init(void);
```

Configura il bus master I2C su `TOUCH_I2C_PORT_IDX` usando `TOUCH_SDA_PIN` e
`TOUCH_SCL_PIN` a `TOUCH_I2C_FREQ_HZ` (tutti definiti in `hw_config.h`). I pull-up
interni sono abilitati su entrambe le linee SDA e SCL.

Dopo l'installazione del bus, vengono configurati quattro registri FT6336U:

| Registro | Indirizzo | Valore scritto | Effetto |
|---|---|---|---|
| `FT6336U_DEVICE_MODE` | `0x00` | `0x00` | Modalità di funzionamento normale |
| `FT6336U_THRESHHOLD` | `0x80` | `40` | Soglia di rilevamento del touch |
| `FT6336U_TOUCHRATE_ACTIVE` | `0x88` | `0x0E` | Frequenza di report attiva |
| `FT6336U_INTERRUPT_MODE` | `0xA4` | `0` | **Modalità di polling** (interrupt disabilitati) |

#### Lettura dello stato del touch

```c
touch_point_t touch_read(void);
```

Legge 5 byte a partire dal registro `0x02` (numero di touch + coordinate del primo
punto di touch). Restituisce un `touch_point_t` con `pressed = false` e `x = y = -1`
quando:

- Il driver non è inizializzato
- La transazione I2C fallisce (timeout di 50 ms)
- Non viene rilevato alcun touch (`touch_points == 0`)
- Il numero di touch è ≥ 6 (indica un errore di lettura o dati non validi)

In presenza di un touch valido, le coordinate vengono estratte come segue:

```
x = ((buf[1] & 0x0F) << 8) | buf[2]   // high nibble of byte 1 + full byte 2
y = ((buf[3] & 0x0F) << 8) | buf[4]   // high nibble of byte 3 + full byte 4
```

#### Sequenza di comunicazione I2C

```mermaid
sequenceDiagram
    participant APP as touch_read()
    participant I2C as I2C Master
    participant FT as FT6336U

    APP->>I2C: scrittura+lettura a partire dal registro 0x02
    I2C->>FT: START + indirizzo del dispositivo (W) + 0x02
    FT-->>I2C: ACK
    I2C->>FT: REPEATED START + indirizzo del dispositivo (R)
    FT-->>I2C: buf[0] touch_count
    FT-->>I2C: buf[1] xH + event_flag
    FT-->>I2C: buf[2] xL
    FT-->>I2C: buf[3] yH + touch_id
    FT-->>I2C: buf[4] yL
    I2C-->>APP: 5 byte (timeout 50ms)
    APP->>APP: decodifica x, y se touch_count è in [1..5]
    APP-->>APP: return touch_point_t
```

### 4.4 Buzzer

**File:** `boards/pibot_pendant_v1_0/Factory/main/buzzer.c`

#### Panoramica

Gestisce un buzzer piezo passivo tramite **GPIO bit-banging**. Non viene utilizzata alcuna periferica PWM (LEDC), così l'implementazione resta minima e compatibile con qualsiasi GPIO libero. La stessa tecnica è usata negli hook del bootloader personalizzato ([`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md): `beep_short` / `beep_confirm`).

#### Configurazione

| Costante | Valore | Note |
|---|---|---|
| `BEEP_FREQ_HZ` | `2700 Hz` | Frequenza media udibile per piccoli piezo |
| `BEEP_DURATION_MS` | `40 ms` | Abbastanza breve da non risultare invasiva |
| Semiperiodo | `~185 µs` | `1 000 000 / (2 × 2700)` |
| Cicli totali | `108` | `2700 Hz × 0.040 s` |

#### Inizializzazione

```c
void buzzer_init(void);
```

Configura `BUZZER_PIN` (da `hw_config.h`) come uscita GPIO push-pull e la porta
a livello basso (stato di silenzio).

#### Bip

```c
void buzzer_beep_short(void);
```

Genera un'onda quadra di 40 ms a 2700 Hz alternando il pin GPIO e chiamando
`esp_rom_delay_us()` tra un'alternanza e l'altra. Si tratta di una chiamata **in blocco, ad attesa attiva**.

È accettabile nell'app di fabbrica perché:
1. L'app è a thread singolo — nessuna task LVGL o task critica di FreeRTOS viene
   eseguita in parallelo durante il feedback.
2. Una latenza di 40 ms sul feedback di pulsanti/encoder è impercettibile per l'operatore.

#### Diagramma del segnale del buzzer

```mermaid
sequenceDiagram
    participant Caller
    participant GPIO as BUZZER_PIN

    Caller->>GPIO: buzzer_beep_short()
    loop 108 cicli (40ms totali)
        GPIO->>GPIO: gpio_set_level HIGH
        Note over GPIO: esp_rom_delay_us(185µs)
        GPIO->>GPIO: gpio_set_level LOW
        Note over GPIO: esp_rom_delay_us(185µs)
    end
    GPIO-->>Caller: restituisce (il pin resta LOW / silenzioso)
```

---

## 5. Tipi di dati

### `touch_point_t`

Definito in `touch.h`:

```c
typedef struct {
    bool    pressed;   // true if a touch is currently detected
    int16_t x;         // x-coordinate in screen pixels (-1 if not pressed)
    int16_t y;         // y-coordinate in screen pixels (-1 if not pressed)
} touch_point_t;
```

### `button_id_t` (enum, definito in `buttons.h`)

| Valore | Significato |
|---|---|
| `BTN_NONE` | Nessun pulsante premuto / timeout scaduto |
| `BTN_1` | Primo pulsante fisico |
| `BTN_2` | Secondo pulsante fisico |
| `BTN_3` | Terzo pulsante fisico |

---

## 6. Flusso degli eventi di input

Il loop principale in `main.c` (`app_main`) interroga il modulo di input a ogni iterazione.
Il diagramma seguente mostra come tutti e quattro i sottomoduli alimentano il menu e il dispatch
delle azioni dell'applicazione di fabbrica:

```mermaid
flowchart TD
    START([iterazione del ciclo app_main])

    START --> RD_ENC[encoder_read\nrestituisce il numero di click]
    START --> RD_TCH[touch_read\nrestituisce touch_point_t]
    START --> BTN_CHK[button_is_pressed / button_wait_press]

    RD_ENC -->|clicks != 0| MENU_MOVE[menu_move\nscorre la selezione verso l'alto o il basso]
    RD_TCH -->|pressed = true| HIT_TEST[touch_hint_hit_test\nmappa le coordinate dello schermo sulla zona del pulsante]
    BTN_CHK -->|BTN_1/2/3| DISPATCH[dispatch_button\nmappa l'ID del pulsante sull'azione]

    HIT_TEST -->|ID del pulsante virtuale| DISPATCH
    MENU_MOVE --> DRAW[draw_menu\naggiorna il display]
    DISPATCH --> EXECUTE[execute_selected_action\naggiornamento SD / avvio OTA / ecc.]

    EXECUTE --> BUZZ[buzzer_beep_short\nconferma acustica]
    EXECUTE --> DRAW

    DRAW --> START
```

---

## 7. Mappatura hardware

Tutte le assegnazioni dei pin sono centralizzate in `hw_config.h`. La tabella
seguente elenca i nomi logici a cui fa riferimento questo modulo:

| Driver | Simbolo in `hw_config.h` | Periferica |
|---|---|---|
| `buttons.c` | `BUTTON_1_PIN` | Ingresso GPIO, pull-up interno |
| `buttons.c` | `BUTTON_2_PIN` | Ingresso GPIO, pull-up interno |
| `buttons.c` | `BUTTON_3_PIN` | Ingresso GPIO, pull-up interno |
| `encoder.c` | `ENCODER_A_PIN` | Ingresso di bordo PCNT + pull-up GPIO |
| `encoder.c` | `ENCODER_B_PIN` | Ingresso di livello PCNT + pull-up GPIO |
| `touch.c` | `TOUCH_SDA_PIN` | I2C SDA, pull-up interno |
| `touch.c` | `TOUCH_SCL_PIN` | I2C SCL, pull-up interno |
| `touch.c` | `TOUCH_I2C_PORT_IDX` | Numero del bus I2C (0 o 1) |
| `touch.c` | `TOUCH_I2C_ADDR_HEX` | Indirizzo I2C a 7 bit FT6336U |
| `touch.c` | `TOUCH_I2C_FREQ_HZ` | Frequenza di clock I2C |
| `buzzer.c` | `BUZZER_PIN` | Uscita GPIO push-pull |

> Per i valori autorevoli dei pin e lo schema elettrico della scheda consulta
> [`docs/hardware/pibot-cnc-pendant-hardware-documentation.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md).

---

## 8. Decisioni di progettazione

### Polling vs. interrupt

Tutti gli ingressi vengono letti con polling in modo deliberato. L'app di
fabbrica esegue un semplice loop cooperativo: non serve l'architettura guidata
dagli interrupt con coda di eventi usata dal BSP di produzione
([`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md)). Il polling elimina la
complessità delle ISR e riduce il rischio di problemi di stack o di priorità che
potrebbero destabilizzare l'ambiente di recupero.

### Niente LVGL, nessun driver di alto livello

Il BSP di produzione collega i pulsanti, l'encoder e il touch al sistema `indev`
di LVGL tramite le callback `button_read_cb`, `encoder_read_cb`,
`potentiometer_read_cb`, `switch_read_cb` e `touch_read_cb`. L'app di fabbrica
omette tutto questo e gestisce direttamente le periferiche grezze, eliminando
completamente la dipendenza da LVGL.

### PCNT per l'encoder — non solo software

Sebbene il tema sia il polling, la **periferica PCNT** viene comunque usata per
l'encoder, perché un conteggio in quadratura basato su software con intervalli di
polling di 20–100 ms perderebbe le rotazioni rapide. PCNT conta in modo continuo
in hardware e il conteggio viene semplicemente letto quando l'applicazione ne ha
bisogno: il meglio dei due mondi per un'architettura a polling. Il filtro
anti-glitch (1 µs) è mantenuto intenzionalmente identico all'impostazione del BSP
di produzione.

### Buzzer bit-bang

Usare busy-loop con `esp_rom_delay_us` invece di LEDC/PWM evita di consumare un
canale timer PWM e mantiene il buzzer completamente indipendente dalla
disponibilità di qualsiasi risorsa timer al momento della fabbrica. La durata
bloccante di 40 ms è accettabile perché non esistono task UI concorrenti.  
Vedi anche l'approccio identico in
[`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) (`beep_short`
/ `beep_confirm` / `buzzer_tone` in `hooks.c`).

### Pass-through delle coordinate touch

Su questa scheda il FT6336U è orientato fisicamente in modo che le coordinate
I2C grezze corrispondano direttamente alle coordinate in pixel dello schermo,
senza swap né inversione. Questo è indicato esplicitamente in `touch.c` per
evitare che futuri manutentori aggiungano trasformazioni non necessarie. Il
`touch_ft6336u_def.h` di produzione per questa scheda usa gli stessi valori
predefiniti per lo stesso motivo.

### Debounce minimo

Il debounce a doppio campionamento da 50 ms in `button_wait_press` (conferma
della pressione + assestamento dopo il rilascio) è stato validato sui pulsanti
meccanici della pulsantiera. L'encoder non ha bisogno di un debounce software
perché il filtro anti-glitch PCNT da 1 µs gestisce il rumore elettrico a livello
hardware.

---

## 9. Moduli correlati

| Modulo | Relazione |
|---|---|
| [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) | **Consumatore** — chiama tutti e quattro i driver dal loop di eventi `app_main`; distribuisce gli eventi tramite `dispatch_button`, `touch_hint_hit_test` ed `encoder_read` |
| [`pibot_pendant_v1_0_factory_app_display`](pibot_pendant_v1_0_factory_app_display.md) | **Collega allo stesso livello** — la schermata viene aggiornata (`draw_menu`, `show_status`) dopo l'elaborazione degli eventi di ingresso |
| [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md) | **Collega allo stesso livello** — le azioni di mount/unmount della scheda SD sono attivate dagli eventi dei pulsanti e del touch |
| [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) | **Implementazione parallela** — il `hooks.c` del bootloader usa la stessa tecnica bit-bang per il buzzer e legge lo stesso GPIO dei pulsanti per decidere se cancellare i dati OTA all'avvio |
| [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) | **Controparta di produzione** — collega le stesse periferiche hardware all'`indev` di LVGL tramite `button_read_cb`, `encoder_read_cb`, `touch_read_cb`, `potentiometer_read_cb` e `switch_read_cb` |
| [`physical_inputs`](physical_inputs.md) | **Astrazione hardware sottostante** — le configurazioni `phy_encoder`, `phy_buttons`, `phy_switch` e `phy_potentiometer` usate dal BSP di produzione (non usate dall'app di fabbrica) |
| [`buzzer`](buzzer.md) | **Stack del buzzer di produzione** — `hardware/common/drivers/buzzer/` + `esp3d_sound.h` (modulo audio) usati dal firmware principale; l'app di fabbrica usa la propria implementazione più semplice e autonoma |
