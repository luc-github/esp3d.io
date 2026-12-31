---
title: "Driver del bus BSP"
---

# Driver del bus BSP

## Panoramica

Il modulo `bsp_bus_drivers` fornisce **astrazioni di basso livello dei bus di comunicazione** per il livello di astrazione hardware (Hardware Abstraction Layer, HAL). Contiene esattamente due driver:

| Driver | Protocollo | Scopo |
|--------|----------|---------|
| `bus_i2c` | I²C (hardware) | Bus master I²C condiviso — serve più periferiche simultaneamente (controller touch, espansori IO) |
| `bus_sw_spi` | SPI (bit-banged) | Bus SPI software — per i controller touch che non possono condividere il bus SPI hardware del display |

Questi driver sono **componenti di infrastruttura**, non API per l'utente finale. Si collocano sotto i controller touch e gli espansori IO e sopra i driver delle periferiche di ESP-IDF. Nessun codice dell'applicazione li chiama direttamente: vengono sempre chiamati da [bsp_touch_controllers](bsp_touch_controllers.md) e [bsp_io_expanders](bsp_io_expanders.md) durante [bsp_board_initialization](bsp_board_initialization.md).

---

## Architettura

### Posizione nel livello di astrazione hardware

```mermaid
graph TD
    BSP["BSP - board_init.c\n(bsp_board_initialization)"]

    subgraph BUS["bsp_bus_drivers - Modulo corrente"]
        I2C["bus_i2c\nMaster hardware I²C"]
        SWSPI["bus_sw_spi\nSPI bit-bang"]
    end

    subgraph TOUCH["bsp_touch_controllers"]
        FT5["FT5x06 (I²C)"]
        FT6["FT6336U (I²C)"]
        GT9["GT911 (I²C)"]
        XPT["XPT2046 (SPI)"]
    end

    subgraph IOEXP["bsp_io_expanders"]
        TCA["TCA9554 (I²C)"]
        CH4["CH422G (I²C)"]
    end

    ESPIDF["ESP-IDF\ni2c_driver_install / GPIO"]

    BSP -->|"chiama bus_i2c_init()"| I2C
    BSP -->|"chiama bus_sw_spi_init()"| SWSPI

    I2C --> FT5
    I2C --> FT6
    I2C --> GT9
    I2C --> TCA
    I2C --> CH4

    SWSPI --> XPT

    I2C --> ESPIDF
    SWSPI --> ESPIDF

    style BUS fill:#e8f5e9,stroke:#388e3c
```

### Selezione del bus in base alla scheda

In ogni scheda, `board_init.c` seleziona il bus in base ai periferici montati:

```mermaid
flowchart LR
    subgraph I2C_Boards["Schede con bus I²C"]
        B1["esp32s3_4827s043c\nGT911"]
        B2["esp32s3_8048_touch_lcd_7\nCH422G + GT911"]
        B3["esp32s3_8048s043c/050c/070c\nGT911"]
        B4["esp32s3_bzm_tft35_gt911\nGT911"]
        B5["esp32s3_hmi43v3\nFT5x06 + TCA9554"]
        B6["esp32s3_zx3d50ce02s_usrc_4832\nFT5x06"]
        B7["pibot_pendant_v1_0\nFT6336U"]
    end

    subgraph SWSPI_Boards["Schede SPI software"]
        C1["esp32_2432s028r\nXPT2046"]
    end

    subgraph HWSPI_Boards["Schede SPI hardware\n(bus_sw_spi escluso)"]
        D1["esp32_3248s035r\nXPT2046 sullo SPI del display"]
    end

    I2C_Boards --> BUS_I2C["bus_i2c"]
    SWSPI_Boards --> BUS_SWSPI["bus_sw_spi"]
    HWSPI_Boards --> ESP_SPI["ESP-IDF spi_bus_add_device\n(diretto - nessun wrapper del bus)"]
```

> **Nota su `esp32_3248s035r`**: in questa scheda il controller touch XPT2046 è collegato direttamente al bus SPI hardware del display tramite `spi_bus_add_device()`. Non **usa** `bus_sw_spi`. Il driver `bus_sw_spi` è necessario solo quando il controller touch funziona su un bus SPI completamente separato e dedicato (come su `esp32_2432s028r`).

---

## Componenti

### 1. Driver del bus I²C (`bus_i2c`)

**File**: `hardware/common/drivers/bus_i2c/bus_i2c.c` / `bus_i2c.h`

#### Scopo

Fornisce un wrapper **idempotente per il bus master I²C**. Il problema critico che risolve: nelle schede in cui un controller touch e un espansore IO condividono lo stesso bus I²C fisico, entrambi i driver chiamano in modo indipendente `bus_i2c_init()`. Senza questo wrapper, la seconda chiamata a `i2c_driver_install()` fallirebbe: ESP-IDF non restituisce in modo affidabile `ESP_ERR_INVALID_STATE` al re-install (si è osservato il ritorno di `ESP_FAIL` su `esp32s3_hmi43v3`). Il wrapper tiene traccia delle porte installate in un array statico e rende l'init sicuro da chiamare più volte.

#### API

| Funzione | Firma | Descrizione |
|----------|-----------|-------------|
| `bus_i2c_init` | `esp_err_t bus_i2c_init(i2c_port_t port, gpio_num_t sda, gpio_num_t scl, int clk_speed)` | Installa il driver master I²C su `port`. Idempotente: restituisce immediatamente `ESP_OK` se è già installato. Abilita i pull-up su SDA e SCL. |
| `bus_i2c_deinit` | `esp_err_t bus_i2c_deinit(i2c_port_t port)` | Elimina il driver I²C per `port` e azzera il relativo flag di tracciamento. |

#### Tracciamento interno

```c
/* Per-port installation state */
static bool s_installed[I2C_NUM_MAX] = {false};
```

Questo array statico persiste per l'intera durata del firmware. Una porta viene segnata come installata dopo un `i2c_driver_install()` riuscito e viene azzerata solo da `bus_i2c_deinit()`.

#### Configurazione

Il driver configura sempre I²C come master con pull-up hardware abilitati:

```c
i2c_config_t conf = {
    .mode             = I2C_MODE_MASTER,
    .sda_io_num       = sda_pin,
    .scl_io_num       = scl_pin,
    .sda_pullup_en    = GPIO_PULLUP_ENABLE,   // always ON
    .scl_pullup_en    = GPIO_PULLUP_ENABLE,   // always ON
    .master.clk_speed = clk_speed,
};
```

---

### 2. Driver del bus SPI software (`bus_sw_spi`)

**File**: `hardware/common/drivers/bus_sw_spi/bus_sw_spi.c` / `bus_sw_spi.h`

#### Scopo

Implementa un **bus SPI bit-banged (software)** per il controller touch XPT2046 quando non può condividere il bus SPI hardware del display. Questo è necessario su schede come `esp32_2432s028r` in cui display e touch si trovano su bus SPI separati, con temporizzazioni o gestione del CS incompatibili.

#### Struttura di configurazione

```c
typedef struct {
    int8_t cs_pin;    // Chip Select GPIO
    int8_t clk_pin;   // Clock GPIO
    int8_t mosi_pin;  // MOSI GPIO
    int8_t miso_pin;  // MISO GPIO
} bus_sw_spi_config_t;
```

#### Funzione

| Funzione | Firma | Descrizione |
|----------|-----------|-------------|
| `bus_sw_spi_init` | `esp_err_t bus_sw_spi_init(const bus_sw_spi_config_t *config)` | Configura i quattro pin GPIO per il funzionamento SPI bit-banged. |
| `bus_sw_spi_read_reg16` | `uint16_t bus_sw_spi_read_reg16(uint8_t reg)` | Invia un byte di comando/registro e acquisisce una risposta a 16 bit. Usata da `touch_xpt2046_spi_read_reg12` per leggere il valore ADC grezzo a 12 bit. |

#### Integrazione di XPT2046

Il file `touch_xpt2046_def.h` a livello di scheda fornisce un adattatore leggero che mappa `bus_sw_spi_read_reg16()` sull'interfaccia callback del driver XPT2046:

```c
static inline uint16_t touch_xpt2046_spi_read_reg12(uint8_t reg) {
    return bus_sw_spi_read_reg16(reg) >> 3;  // 16-bit raw → 12-bit ADC value
}
```

Questa callback è collegata a `touch_xpt2046_config_t.read_reg12_fn` al momento dell'inizializzazione della scheda, mantenendo il driver XPT2046 stesso indipendente dal bus: vede solo la callback, non il tipo di bus.

---

## Flusso dei dati e sequenze di inizializzazione

### Inizializzazione del bus I²C (pattern di bus condiviso)

```mermaid
sequenceDiagram
    participant BI as board_init.c
    participant BUS as bus_i2c
    participant IO as io_ch422g / io_tca9554
    participant TC as touch_gt911 / touch_ft5x06

    BI->>BUS: bus_i2c_init(port, sda, scl, freq)
    BUS->>BUS: verifica s_installed[port]
    alt Porta non ancora installata
        BUS->>BUS: i2c_param_config()
        BUS->>BUS: i2c_driver_install()
        BUS->>BUS: s_installed[port] = true
    else Porta già installata
        BUS-->>BI: ESP_OK (no-op)
    end
    BUS-->>BI: ESP_OK

    opt Espansore IO presente (ad es. esp32s3_8048_touch_lcd_7)
        BI->>IO: io_ch422g_configure(&cfg)
        IO->>BUS: bus_i2c_init(port, ...) ← idempotente, restituisce immediatamente
        IO->>BUS: i2c_master_write_read_device(...)
    end

    BI->>TC: touch_gt911_configure(&cfg)
    TC->>BUS: bus_i2c_init(port, ...) ← idempotente, restituisce immediatamente
    TC->>BUS: i2c_master_write_read_device(...)
```

### Inizializzazione SPI software (bus solo touch)

```mermaid
sequenceDiagram
    participant BI as board_init.c (esp32_2432s028r)
    participant BSS as bus_sw_spi
    participant XPT as touch_xpt2046

    BI->>BSS: bus_sw_spi_init(&sw_spi_cfg)
    BSS->>BSS: gpio_set_direction(cs, clk, mosi, miso)
    BSS-->>BI: ESP_OK

    BI->>XPT: touch_xpt2046_configure(&cfg)
    Note over XPT: cfg.read_reg12_fn = touch_xpt2046_spi_read_reg12

    loop Polling del touch LVGL (ogni 10 ms)
        XPT->>BSS: bus_sw_spi_read_reg16(reg)
        BSS->>BSS: bit-bang CS/CLK/MOSI/MISO
        BSS-->>XPT: uint16_t raw_value
        XPT->>XPT: raw_value >> 3 → ADC a 12 bit
    end
```

---

## Pattern di bus condiviso: I²C
Il pattern di progettazione più importante in questo modulo è il **bus I²C condiviso**. Su molte schede, un singolo bus I²C collega due periferiche indipendenti, tipicamente un controller touch e un espansore IO. Ogni driver chiama `bus_i2c_init()` in modo indipendente durante la propria inizializzazione.

```mermaid
graph LR
    subgraph SharedI2C["Bus I²C fisico (condiviso)"]
        GT["GT911 Touch\n(indirizzo 0x5D o 0x14)"]
        CH["CH422G IO Expander\n(indirizzo 0x24)"]
    end

    BUS["monitoraggio di bus_i2c\ns_installed"] --> GT
    BUS --> CH

    BI1["board_init:\ninit_touch_controller()"] -->|"1ª chiamata: installa il driver"| BUS
    BI1 -->|"io_ch422g_configure()"| CH
    BI1 -->|"touch_gt911_configure()"| GT
```

**Perché è necessario il wrapper**: su `esp32s3_hmi43v3`, l'inizializzazione dell'espansore TCA9554 e il driver touch FT5x06 tentano entrambi `i2c_driver_install()` sulla stessa porta. Senza idempotenza, la seconda chiamata restituisce `ESP_FAIL` (non `ESP_ERR_INVALID_STATE` come implica la documentazione di ESP-IDF), causando un errore di inizializzazione spurio. La guardia statica `s_installed[]` lo impedisce completamente.

---

## Matrice scheda × bus driver

| Scheda | Bus I²C | Bus SW SPI | Controller touch | Espansore IO |
|-------|:-------:|:----------:|-----------------|-------------|
| `esp32_2432s028r` | ✗ | ✓ | XPT2046 | — |
| `esp32_3248s035r` | ✗ | ✗ | XPT2046 (HW SPI, diretto) | — |
| `esp32s3_4827s043c` | ✓ | ✗ | GT911 | — |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✗ | GT911 | CH422G |
| `esp32s3_8048s043c` | ✓ | ✗ | GT911 | — |
| `esp32s3_8048s050c` | ✓ | ✗ | GT911 | — |
| `esp32s3_8048s070c` | ✓ | ✗ | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✗ | GT911 | — |
| `esp32s3_hmi43v3` | ✓ | ✗ | FT5x06 | TCA9554 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✗ | FT5x06 | — |
| `pibot_pendant_v1_0` | ✓ | ✗ | FT6336U | — |
| `dlc32_max_lcd` | — | — | (specifico della scheda) | — |
| `fysetc_wifi_pro` | — | — | nessuno | — |

---

## Dipendenze

### Upstream (da cui questo modulo dipende)

| Dipendenza | Ruolo |
|------------|------|
| **Driver I²C di ESP-IDF** | `i2c_param_config`, `i2c_driver_install`, `i2c_driver_delete`, `i2c_master_write_read_device` |
| **Driver GPIO di ESP-IDF** | Configurazione GPIO e impostazione della direzione per i pin SPI software |

### Downstream (moduli che dipendono da questo modulo)

| Modulo | Documentazione | Utilizzo |
|--------|--------------|-------|
| Controller touch | [bsp_touch_controllers.md](bsp_touch_controllers.md) | `bus_i2c_init` (FT5x06, FT6336U, GT911) · `bus_sw_spi_init` / `bus_sw_spi_read_reg16` (XPT2046) |
| Espansori IO | [bsp_io_expanders.md](bsp_io_expanders.md) | `bus_i2c_init` (TCA9554, CH422G) |
| Inizializzazione della scheda | [bsp_board_initialization.md](bsp_board_initialization.md) | Chiama `bus_i2c_init` / `bus_sw_spi_init` all'avvio |

```mermaid
graph TD
    BUS_DRV["bsp_bus_drivers\n(current module)"]

    TOUCH["bsp_touch_controllers\nFT5x06 · FT6336U · GT911 · XPT2046"]
    IO_EXP["bsp_io_expanders\nTCA9554 · CH422G"]
    BOARD["bsp_board_initialization\nboard_init.c"]

    BUS_DRV -->|"trasporto I²C"| TOUCH
    BUS_DRV -->|"trasporto I²C"| IO_EXP
    BOARD -->|"bus_i2c_init / bus_sw_spi_init"| BUS_DRV

    TOUCH -->|"touch_read_cb → LVGL indev"| LVGL["UI Framework\n(LVGL)"]
    IO_EXP -->|"espanditore GPIO"| PANEL["display panel init\nSD card mux"]
```

---

## Vincoli di progettazione

### Memoria

Entrambi i driver usano solo **memoria statica** (`s_installed[]` per I²C; stato GPIO per SW SPI). Non c'è **allocazione sull'heap** a runtime. Questo è intenzionale su un ESP32 con memoria limitata, dove l'allocazione dinamica durante il percorso di inizializzazione rischia di causare frammentazione. Consulta [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) per il budget generale dell'heap.

### Sicurezza in tempo reale

- `bus_i2c_init` / `bus_i2c_deinit` **non sono sicure per le ISR**. Devono essere chiamate solo dal contesto di un task, sempre da `board_init()` prima dell'avvio del task LVGL.
- `bus_sw_spi_read_reg16()` viene chiamata dalla callback di lettura del touch LVGL (`touch_read_cb`), che viene eseguita dal task LVGL (Core 1) ogni 10 ms. Il ciclo bit-bang deve completarsi entro un margine di sicurezza del periodo di tick di LVGL. **Non chiamare questa funzione da una ISR ad alta frequenza.**
- Le letture I²C effettuate dai controller touch e dai moltiplicatori I/O durante il polling di LVGL usano `i2c_master_write_read_device()`, che blocca per la durata della transazione I²C. Mantieni le frequenze del clock I²C entro intervalli collaudati (tipicamente 400 kHz) per evitare di bloccare il task LVGL. Consulta [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) per i vincoli di temporizzazione del task LVGL.

### Ordine del bus condiviso

Quando un controller touch e un espansore IO condividono una porta I²C, il BSP della scheda **deve inizializzare il bus una sola volta** prima di configurare una delle due periferiche. Lo schema consigliato (da `esp32s3_8048_touch_lcd_7`):

```c
// 1. Initialize shared bus once
bus_i2c_init(I2C_PORT_IDX, I2C_SDA_PIN, I2C_SCL_PIN, I2C_FREQ_HZ);

// 2. Configure IO expander (calls bus_i2c_init internally — no-op)
io_ch422g_configure(&ch422g_cfg);

// 3. Configure touch controller (calls bus_i2c_init internally — no-op)
touch_gt911_configure(&touch_gt911_default_config);
```

L'idempotenza di `bus_i2c_init()` rende l'ordine dei passaggi flessibile: qualsiasi driver di periferica può chiamarlo in sicurezza anche se il bus è già attivo.

### Limitazioni dello SPI software

L'implementazione SPI bit-banged è **a istanza singola**: memorizza lo stato dei pin in variabili statiche di livello di modulo. In una sola build del firmware può essere attivo un solo bus SPI software. Questo è sufficiente perché solo una variante della scheda viene compilata alla volta e in ogni scheda è presente al massimo un controller touch XPT2046.
