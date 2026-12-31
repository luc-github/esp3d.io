---
title: "Driver del bus"
---

# Driver del bus

## Introduzione

Il modulo **bus_drivers** fornisce astrazioni condivise e riutilizzabili del bus di comunicazione per l'Hardware Abstraction Layer (HAL). Implementa due tipi di bus complementari che costituiscono la spina dorsale della comunicazione fisica per tutti i driver delle periferiche sulla scheda:

- **`bus_i2c`** — driver master I2C hardware di ESP-IDF con inizializzazione multi-client sicura (impedisce una doppia installazione quando più periferiche condividono la stessa porta I2C).
- **`bus_sw_spi`** — bus SPI bit-bang (software) per i controller touch che non possono condividere la periferica SPI hardware del display.

Questo modulo si trova al livello più basso dello stack HAL. I driver periferici di livello superiore — controller touch, espansori di I/O — chiamano questo modulo invece di chiamare direttamente le API del bus di ESP-IDF. In questo modo si garantisce un unico percorso di inizializzazione sicuro anche quando più driver sono collegati allo stesso bus fisico.

---

## Architettura

```mermaid
graph TD
    subgraph HAL["Livello di astrazione hardware"]
        subgraph bus_drivers["bus_drivers (questo modulo)"]
            I2C["bus_i2c\nhardware/common/drivers/bus_i2c/"]
            SWSPI["bus_sw_spi\nhardware/common/drivers/bus_sw_spi/"]
        end

        subgraph touch["Controller touch"]
            FT5["touch_ft5x06 (I2C)"]
            FT6["touch_ft6336u (I2C)"]
            GT9["touch_gt911 (I2C)"]
            XPT["touch_xpt2046 (SW SPI)"]
        end

        subgraph ioexp["Espansori I/O"]
            TCA["io_tca9554 (I2C)"]
            CH4["io_ch422g (I2C)"]
        end
    end

    subgraph ESP_IDF["Driver ESP-IDF"]
        HW_I2C["i2c_driver_install()\ni2c_param_config()\ni2c_driver_delete()"]
        HW_GPIO["GPIO bit-bang\n(cs/clk/mosi/miso)"]
    end

    subgraph BSP["Pacchetto di supporto della scheda"]
        BOARD["board_init.c\n(BSP per scheda)"]
    end

    FT5 --> I2C
    FT6 --> I2C
    GT9 --> I2C
    TCA --> I2C
    CH4 --> I2C
    XPT --> SWSPI

    I2C --> HW_I2C
    SWSPI --> HW_GPIO

    BOARD --> touch
    BOARD --> ioexp

    style bus_drivers fill:#2a4a6b,color:#fff,stroke:#4a8abf
    style touch fill:#1a3a2a,color:#fff,stroke:#3a7a5a
    style ioexp fill:#3a2a1a,color:#fff,stroke:#7a5a3a
    style ESP_IDF fill:#1a1a3a,color:#fff,stroke:#4a4abf
    style BSP fill:#2a1a3a,color:#fff,stroke:#7a4abf
```

## Componenti

### `bus_i2c` — Driver del bus I2C hardware

**Sorgente:** `hardware/common/drivers/bus_i2c/bus_i2c.c`  
**Intestazione:** `hardware/common/drivers/bus_i2c/bus_i2c.h`

Avvolge il driver master I2C di ESP-IDF con una **protezione per l'inizializzazione multi-client sicura**. Questa protezione è fondamentale sulle schede in cui due driver di periferiche non correlati (ad esempio un espansore di I/O TCA9554 e un controller touch GT911) puntano entrambi alla stessa porta I2C. Senza la protezione, la seconda chiamata a `i2c_driver_install()` può restituire `ESP_FAIL` invece del previsto `ESP_ERR_INVALID_STATE`, facendo fallire la sequenza di inizializzazione della scheda.

#### Progettazione — Deduplicazione della porta condivisa

```c
// Module-level tracking array — one entry per I2C port
static bool s_installed[I2C_NUM_MAX] = {false};
```

L'array statico `s_installed[]` tiene traccia di quali porte I2C sono già state inizializzate. In qualsiasi chiamata successiva a `bus_i2c_init()` per una porta già installata, la funzione restituisce `ESP_OK` immediatamente senza toccare il driver. La prima scheda che ne aveva bisogno è stata `esp32s3_hmi43v3`, dove l'expander TCA9554 e il controller touch GT911 condividono entrambi la porta I2C 0.

#### API

| Funzione | Firma | Descrizione |
|---|---|---|
| `bus_i2c_init` | `esp_err_t bus_i2c_init(i2c_port_t port, gpio_num_t sda_pin, gpio_num_t scl_pin, int clk_speed)` | Installa il driver master I2C su `port`. Idempotente: restituisce `ESP_OK` immediatamente se è già installato. Abilita le resistenze di pull-up interne SDA/SCL. |
| `bus_i2c_deinit` | `esp_err_t bus_i2c_deinit(i2c_port_t port)` | Disinstalla il driver I2C e azzera il flag di tracciamento, consentendo a `bus_i2c_init()` di reinstallarlo se necessario. |

#### Flusso di inizializzazione

```mermaid
flowchart TD
    A["Peripheral driver calls\nbus_i2c_init(port, sda, scl, speed)"] --> B{s_installed\nport already set?}
    B -- Sì --> C["Return ESP_OK immediately\n(no-op - driver already running)"]
    B -- No --> D["i2c_param_config()\nset mode, pins, pull-ups, speed"]
    D --> E["i2c_driver_install()\ninstall master driver"]
    E --> F{ret == ESP_OK or\nESP_ERR_INVALID_STATE?}
    F -- "No (errore reale)e)" --> G["Return error code\nto caller"]
    F -- Sì --> H["s_installed[port] = true"]
    H --> I["Restituisce ESP_OK"]

    style C fill:#1a3a1a,color:#fff
    style G fill:#3a1a1a,color:#fff
    style I fill:#1a3a1a,color:#fff
```

---

### `bus_sw_spi` — Driver del bus SPI software (bit-banged)

**Sorgente:** `hardware/common/drivers/bus_sw_spi/bus_sw_spi.h`

Fornisce un'implementazione SPI software su semplici pin GPIO. Utilizzato esclusivamente per i **controller touch resistivi** (XPT2046) sulle schede in cui l'IC touch non può condividere il bus SPI hardware del pannello del display (ad es., `esp32_2432s028r`, `esp32_3248s035r`).

#### Struttura di configurazione

```c
typedef struct {
    int8_t cs_pin;    // Chip-select (active-low)
    int8_t clk_pin;   // SPI clock (SCK)
    int8_t mosi_pin;  // Master-out, slave-in (MOSI)
    int8_t miso_pin;  // Master-in, slave-out (MISO)
} bus_sw_spi_config_t;
```

#### API

| Funzione | Firma | Descrizione |
|---|---|---|
| `bus_sw_spi_init` | `esp_err_t bus_sw_spi_init(const bus_sw_spi_config_t *config)` | Configura i pin GPIO per SPI bit-banged. Deve essere chiamata una volta prima di qualsiasi lettura. |
| `bus_sw_spi_read_reg16` | `uint16_t bus_sw_spi_read_reg16(uint8_t reg)` | Attiva CS, invia il byte di registro/comando, legge una risposta a 16 bit, quindi disattiva CS. Restituisce il valore a 16 bit letto. |

#### Timing delle transazioni SPI

```mermaid
sequenceDiagram
    participant Driver as Driver touch<br/>(xpt2046)
    participant SWSPI as bus_sw_spi
    participant GPIO as Pin GPIO ESP32

    Driver->>SWSPI: bus_sw_spi_read_reg16(0x90)
    SWSPI->>GPIO: CS → LOW
    loop 8 cicli di clock (byte di comando)
        SWSPI->>GPIO: Cambio di CLK + bit MOSI
    end
    loop 16 cicli di clock (parola di risposta)
        SWSPI->>GPIO: Cambio di CLK
        GPIO-->>SWSPI: Campionamento MISO
    end
    SWSPI->>GPIO: CS → HIGH
    SWSPI-->>Driver: uint16_t result
```

---

## Integrazione con il BSP

Il modulo bus_drivers è trasparente per il codice di inizializzazione della scheda. Il file `board_init.c` di ogni BSP inizializza direttamente i driver delle periferiche (controller touch, espansori I/O) e questi driver chiamano internamente `bus_i2c` o `bus_sw_spi`.

```mermaid
graph LR
    subgraph Board["board_init.c (per scheda)"]
        BI["board_init()"]
        IT["init_touch_controller()"]
    end

    subgraph Peripherals["Driver periferici"]
        GT["touch_gt911_init()"]
        TCA["io_tca9554_init()"]
        XPT["touch_xpt2046_init()"]
    end

    subgraph Buses["bus_drivers"]
        I2C["bus_i2c_init()"]
        SWS["bus_sw_spi_init()"]
    end

    BI --> IT
    BI --> TCA
    IT --> GT
    IT --> XPT

    GT  -->|"Porta I2C 0"| I2C
    TCA -->|"Porta I2C 0"| I2C
    XPT -->|"Pin GPIO"| SWS

    style Buses fill:#2a4a6b,color:#fff,stroke:#4a8abf
```

> **Nota:** La chiamata a `bus_i2c_init()` da parte di `touch_gt911_init()` e da parte di `io_tca9554_init()` ha come destinazione entrambe la porta 0 su schede come `esp32s3_hmi43v3`. La guardia di deduplicazione garantisce che solo la prima chiamata installi il driver; la seconda non ha alcun effetto.

---

## Selezione del bus in base alla periferica

| Periferica | Driver | Bus | Schede |
|---|---|---|---|
| FocalTech FT5x06 | `touch_ft5x06` | `bus_i2c` | `esp32s3_4827s043c`, `esp32s3_8048_touch_lcd_7` |
| FocalTech FT6336U | `touch_ft6336u` | `bus_i2c` | `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c` |
| Goodix GT911 | `touch_gt911` | `bus_i2c` | `esp32s3_bzm_tft35_gt911`, `esp32s3_hmi43v3` |
| XPT2046 | `touch_xpt2046` | `bus_sw_spi` | `esp32_2432s028r`, `esp32_3248s035r` |
| TI TCA9554 | `io_tca9554` | `bus_i2c` | `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| CH422G | `io_ch422g` | `bus_i2c` | `esp32s3_8048_touch_lcd_7` e serie 80xx correlate |

---

## Vincoli di memoria e di runtime di ESP32

- **Solo stato statico:** L'array `s_installed[]` è un array statico di dimensione definita a tempo di compilazione (`I2C_NUM_MAX` voci, tipicamente 2 su ESP32, 1 su ESP32-S3). In questo modulo non avviene alcuna allocazione sull'heap.
- **Nessun task FreeRTOS:** Entrambi i driver sono puramente sincroni. `bus_sw_spi_read_reg16()` è una routine bit-bang GPIO bloccante; non deve essere chiamata da una ISR né dal task LVGL durante il flush di un frame.
- **Separazione Core 0 / Core 1:** L'inizializzazione del bus avviene dal contesto di init del BSP (Core 0). Dopo l'inizializzazione, le callback di lettura touch (`touch_read_cb`) vengono invocate da LVGL sul Core 1. La funzione `bus_sw_spi_read_reg16()` è priva di stato tra le chiamate ed è sicura per questo pattern di accesso purché sia attivo un solo chiamante alla volta (garantito dal modello di polling di LVGL).
- **Evitazione dei conflitti SPI:** Su schede con touch resistivo (XPT2046), il pannello del display usa la periferica SPI hardware e `bus_sw_spi` funziona in modo indipendente su pin GPIO dedicati, eliminando qualsiasi necessità di arbitraggio o di lock del bus.

---

## Dipendenze e moduli correlati

| Modulo | Relazione | Documentazione |
|---|---|---|
| `touch_controllers` | Consumatore primario di `bus_i2c` (FT5x06, FT6336U, GT911) e `bus_sw_spi` (XPT2046) | [touch_controllers.md](touch_controllers.md) |
| `io_expanders` | Consumatore di `bus_i2c` (TCA9554, CH422G) | [io_expanders.md](io_expanders.md) |
| `bsp` / `board_init` | Coordina l'inizializzazione delle periferiche; bus_drivers viene invocato in modo transitivo | [bsp_board_initialization.md](bsp_board_initialization.md) |

---

## Struttura dei file

```
hardware/common/drivers/
├── bus_i2c/
│   ├── bus_i2c.h          # Public API: bus_i2c_init(), bus_i2c_deinit()
│   └── bus_i2c.c          # Implementation with s_installed[] dedup guard
└── bus_sw_spi/
    ├── bus_sw_spi.h        # Public API + bus_sw_spi_config_t struct
    └── bus_sw_spi.c        # Bit-bang GPIO implementation
```
