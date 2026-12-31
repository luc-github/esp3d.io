---
title: "BSP IO Expanders"
---

# BSP IO Expanders

## Introduzione

Il modulo `bsp_io_expanders` fornisce driver leggeri e indipendenti dalla scheda per espanditori IO I2C, utilizzati all'interno dell'Hardware Abstraction Layer (HAL). Attualmente copre due chip, **CH422G** e **TCA9554**, entrambi in grado di estendere il numero di linee GPIO disponibili sul bus I2C. Questi driver sono condivisi tra tutte le varianti di scheda supportate e si trovano in `hardware/common/drivers/`.

Gli espanditori IO vengono utilizzati ovunque l'ESP32 o l'ESP32-S3 non disponga di un numero sufficiente di pin GPIO nativi per pilotare i segnali di retroilluminazione del display, le linee di reset, i pin di abilitazione o altri segnali di controllo a livello di scheda. Il codice BSP specifico della scheda in [`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md) istanzia e configura questi driver all'avvio; essi si appoggiano al bus I2C fornito da [`bsp_bus_drivers`](bsp_bus_drivers.md).

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph HAL["Livello di astrazione hardware"]
        subgraph BSP["Pacchetto di supporto della scheda"]
            BOARD_INIT["bsp_board_initialization\n(board_init)"]
        end

        subgraph IO_EXP["bsp_io_expanders (questo modulo)"]
            CH422G["Driver CH422G\nio_ch422g.c\nio_ch422g_config.h"]
            TCA9554["Driver TCA9554\nio_tca9554.c\nio_tca9554_config.h"]
        end

        subgraph BUS["bsp_bus_drivers"]
            I2C["bus_i2c\n(driver i2c di ESP-IDF)"]
        end
    end

    BOARD_INIT -->|"io_ch422g_configure()"| CH422G
    BOARD_INIT -->|"io_tca9554_configure()"| TCA9554
    CH422G -->|"i2c_master_write_to_device()"| I2C
    TCA9554 -->|"i2c_master_write_to_device()\ni2c_master_write_read_device()"| I2C
    I2C -->|"Transazioni del bus I2C"| HW["Chip di espansione IO fisica"]
```

Entrambi i driver seguono lo stesso schema di ciclo di vita:

1. Il BSP chiama `*_configure()` una volta durante `board_init`.
2. Il BSP (o il codice di inizializzazione di display/touch) chiama le funzioni di scrittura/lettura secondo necessità a runtime.
3. `*_deinit()` contrassegna il driver come non inizializzato; il bus I2C in sé è gestito separatamente da [`bsp_bus_drivers`](bsp_bus_drivers.md).

---

## Descrizioni dei componenti

### Driver CH422G

**File:**
- `hardware/common/drivers/io_ch422g/io_ch422g.c`
- `hardware/common/drivers/io_ch422g/io_ch422g_config.h`

Il CH422G è un espansore IO **solo in output** (EXIO0–EXIO7, push-pull) con un modello di indirizzamento I2C non convenzionale: invece di un singolo indirizzo di dispositivo combinato con un byte di selezione del registro, il chip espone ogni registro come un **indirizzo del bus I2C distinto e fisso**. Questo significa:

| Registro | Indirizzo I2C fisso | Scopo |
|---|---|---|
| Sistema/Modalità | `0x24` | Imposta EXIO0-7 in modalità output push-pull (scrive `0x01`) |
| Dati di output | `0x38` | Porta EXIO0-7 alta/bassa (un byte, un bit per pin) |

Il driver mantiene uno stato singleton (`_is_initialized`, `_i2c_port`) in modo da poter essere chiamato da qualsiasi punto del BSP senza passare un handle.

#### Struttura di configurazione — `io_ch422g_config_t`

| Campo | Tipo | Descrizione |
|---|---|---|
| `i2c_port` | `i2c_port_t` | Porta I2C di ESP-IDF (`I2C_NUM_0` o `I2C_NUM_1`) |
| `i2c_clk_speed` | `int` | Frequenza del clock I2C in Hz |
| `initial_output` | `uint8_t` | Bit-mask scritto su EXIO0-7 al momento dell'inizializzazione |

#### API pubblica

| Funzione | Restituisce | Descrizione |
|---|---|---|
| `io_ch422g_configure(const io_ch422g_config_t *config)` | `esp_err_t` | Porta il chip in modalità output e scrive il valore di output iniziale. Deve essere chiamata una volta prima di qualsiasi scrittura. |
| `io_ch422g_write_output_pins(uint8_t pin_val)` | `esp_err_t` | Scrive tutti e 8 i bit di output simultaneamente. |
| `io_ch422g_deinit(void)` | `void` | Azzera il flag di inizializzazione; non tocca il bus I2C. |

> **Nota:** gli indirizzi I2C `0x24` e `0x38` sono costanti hardcode all'interno del driver: sono definite dal chip, non dalla policy della scheda. Solo `initial_output` e le impostazioni della porta provengono dal BSP della scheda.

---

### Driver TCA9554

**File:**
- `hardware/common/drivers/io_tca9554/io_tca9554.c`
- `hardware/common/drivers/io_tca9554/io_tca9554_config.h`

Il TCA9554 è un espansore IO **bidirezionale a 8 bit** con funzionalità complete che utilizza un modello I2C convenzionale: un singolo indirizzo di dispositivo con un byte di offset del registro. Supporta il controllo della direzione per pin, l'inversione di polarità e sia le operazioni di lettura sia quelle di scrittura.

#### Mappa dei registri

| Registro | Offset | Descrizione |
|---|---|---|
| Porta di input | `0x00` | Legge il livello logico effettivo di ciascun pin (indipendentemente dalla direzione) |
| Porta di output | `0x01` | Imposta il latch di output per i pin configurati come output |
| Inversione di polarità | `0x02` | Inverte la polarità osservata nelle letture di input (1 = invertito per bit) |
| Configurazione | `0x03` | Direzione del pin: 1 = input, 0 = output |

Poiché l'indirizzo I2C del chip è impostato da pin di indirizzo hardware (A0, A1, A2), il driver supporta il **rilevamento automatico dell'indirizzo**: il BSP della scheda fornisce fino a tre indirizzi candidati in `i2c_addr[]`; il driver esegue il probe di ciascuno di essi durante la configurazione e utilizza il primo che risponde correttamente.

#### Struttura di configurazione — `io_tca9554_config_t`

| Campo | Tipo | Descrizione |
|---|---|---|
| `i2c_addr[3]` | `uint8_t[]` | Indirizzi I2C candidati, terminati con zero |
| `i2c_port` | `i2c_port_t` | Porta I2C di ESP-IDF |
| `i2c_clk_speed` | `int` | Frequenza del clock I2C in Hz |
| `direction_mask` | `uint8_t` | Direzione per bit (1 = input, 0 = output) |
| `initial_output` | `uint8_t` | Valore iniziale del latch di output scritto durante la configurazione |

#### API pubblica

| Funzione | Restituisce | Descrizione |
|---|---|---|
| `io_tca9554_configure(const io_tca9554_config_t *config)` | `esp_err_t` | Esegue il probe degli indirizzi candidati, imposta la direzione e scrive l'output iniziale. |
| `io_tca9554_deinit(void)` | `void` | Azzera i flag di stato; non tocca il bus I2C. |
| `io_tca9554_set_configuration(uint8_t val)` | `esp_err_t` | Aggiorna il registro della direzione a runtime (1=input, 0=output per bit). |
| `io_tca9554_write_output_pins(uint8_t pin_val)` | `esp_err_t` | Scrive tutti e 8 i bit di output simultaneamente tramite il registro della porta di output. |
| `io_tca9554_read_output_pins(uint8_t *pin_val)` | `esp_err_t` | Rilegge il registro del latch di output (non il livello effettivo del pin). |
| `io_tca9554_read_input_pins(uint8_t *pin_val)` | `esp_err_t` | Legge il livello logico effettivo su tutti e 8 i pin tramite il registro della porta di input. |
| `io_tca9554_set_polarity_inversion(uint8_t val)` | `esp_err_t` | Imposta il registro di inversione di polarità (1 = inverti per bit). |

---

## Confronto tra i driver

| Funzionalità | CH422G | TCA9554 |
|---|---|---|
| Numero di pin | 8 (EXIO0-7) | 8 (P0-P7) |
| Direzione | Solo output | Configurabile per bit |
| Schema degli indirizzi I2C | Due indirizzi di bus fissi separati per registro | Singolo indirizzo di dispositivo + byte di offset del registro |
| Probe degli indirizzi | Non necessario (fisso nel chip) | Sì — fino a 3 indirizzi candidati scansionati |
| Lettura di input | No | Sì (`io_tca9554_read_input_pins`) |
| Rilettura del latch di output | No | Sì (`io_tca9554_read_output_pins`) |
| Inversione di polarità | No | Sì (`io_tca9554_set_polarity_inversion`) |
| Cambio della direzione a runtime | No | Sì (`io_tca9554_set_configuration`) |
| Protezione dal timeout I2C | 50 ms | 50 ms |

---

## Flusso dei dati

### Sequenza di inizializzazione

```mermaid
sequenceDiagram
    participant BSP as board_init (BSP)
    participant DRV as Driver espansore IO
    participant I2C as ESP-IDF I2C
    participant CHIP as Chip fisico

    BSP->>DRV: *_configure(&config)
    DRV->>I2C: Scrittura registro modalità/direzione
    I2C->>CHIP: Transazione I2C
    CHIP-->>I2C: ACK
    I2C-->>DRV: ESP_OK
    DRV->>I2C: Scrittura registro di uscita iniziale
    I2C->>CHIP: Transazione I2C
    CHIP-->>I2C: ACK
    I2C-->>DRV: ESP_OK
    DRV-->>BSP: ESP_OK (_is_initialized = true)
```

### Scrittura a runtime (entrambi i driver)

```mermaid
sequenceDiagram
    participant BSP as Chiamante (BSP / Inizializzazione display)
    participant DRV as Driver espanditore IO
    participant I2C as ESP-IDF I2C
    participant CHIP as Chip fisico

    BSP->>DRV: *_write_output_pins(val)
    DRV->>DRV: Guardia: controllo _is_initialized
    DRV->>I2C: i2c_master_write_to_device(port, addr, &val, 1, timeout)
    I2C->>CHIP: Transazione di scrittura I2C
    CHIP-->>I2C: ACK
    I2C-->>DRV: ESP_OK
    DRV-->>BSP: ESP_OK
```

### Lettura a runtime (solo TCA9554)

```mermaid
sequenceDiagram
    participant BSP as Chiamante (BSP)
    participant DRV as Driver TCA9554
    participant I2C as ESP-IDF I2C
    participant CHIP as Chip TCA9554

    BSP->>DRV: io_tca9554_read_input_pins(&pin_val)
    DRV->>DRV: Verifica: _is_initialized + pin_val != NULL
    DRV->>I2C: i2c_master_write_read_device(port, addr, &reg, 1, &data, 1, timeout)
    I2C->>CHIP: Scrittura del byte dell'indirizzo del registro (0x00)
    CHIP-->>I2C: Byte di dati (stati dei pin) + ACK
    I2C-->>DRV: 1 byte nei dati
    DRV-->>BSP: ESP_OK + *pin_val valorizzata
```

---

## Flusso di individuazione dell'indirizzo TCA9554

```mermaid
flowchart TD
    A["io_tca9554_configure() chiamata"] --> B["Copia la configurazione in _config statico"]
    B --> C["i = 0, probe_ret = ESP_FAIL"]
    C --> D{"i2c_addr[i] != 0\nE i < 3?"}
    D -->|No| E["Nessun dispositivo trovato"]
    E --> F["Restituisci probe_ret\n(ESP_ERR_*)"]
    D -->|Sì| G["Imposta _i2c_addr = i2c_addr[i]"]
    G --> H["Scrivi CONFIGURATION_REG\ncon direction_mask"]
    H --> I{"ESP_OK?"}
    I -->|No| J["_i2c_addr = 0, i++"]
    J --> D
    I -->|Sì| K["Dispositivo confermato all'indirizzo"]
    K --> L["Scrivi OUTPUT_PORT_REG\ncon initial_output"]
    L --> M["_is_initialized = true"]
    M --> N["Restituisci ESP_OK"]
```

---

## Note sull'implementazione

### Pattern singleton
Entrambi i driver utilizzano uno stato statico a livello di modulo (`_is_initialized`, `_i2c_port`/`_config`, `_i2c_addr`). Ciò significa che, per ogni build, può essere attiva una sola istanza di ciascun tipo di chip. È una scelta di progettazione deliberata per evitare l'allocazione nell'heap sulla memoria limitata dell'ESP32 — vedi i vincoli di memoria in `CLAUDE.md`.

### Timeout I2C
Entrambi i driver impostano in modo hardcoded un timeout I2C di 50 ms (`I2C_TIMEOUT_MS 50`). È volutamente breve per evitare di bloccare il task LVGL in esecuzione sul Core 1. Il commento nei file sorgente dichiara esplicitamente: *"keep short to avoid blocking LVGL polling"*. Vedi [`bsp_bus_drivers`](bsp_bus_drivers.md) per l'inizializzazione del bus I2C.

### Propagazione degli errori
Tutte le funzioni pubbliche restituiscono `esp_err_t`. In ogni funzione di scrittura/lettura sono presenti controlli contro l'uso prima dell'inizializzazione: restituiscono immediatamente `ESP_ERR_INVALID_STATE` se il driver non è stato configurato. Gli errori verificatisi durante la configurazione vengono registrati con `esp3d_log_e()` e propagati a `board_init`.

### Particolarità dell'indirizzamento del CH422G
Il CH422G non ha un byte di indirizzo del registro nel suo protocollo I2C. Ogni registro corrisponde a un indirizzo di dispositivo I2C separato sul bus. Quando si scrive sul chip, viene inviato **un singolo byte di dati** (senza un byte di indirizzo del registro precedente). Questo è l'opposto del pattern convenzionale usato dal TCA9554 e dalla maggior parte delle altre periferiche I2C.

---

## Dipendenze

```mermaid
graph TD
    IO_EXP["bsp_io_expanders"] --> BUS["bsp_bus_drivers\n(bus_i2c)"]
    IO_EXP --> LOG["esp3d_log\n(macro di log)"]
    IO_EXP --> ESPIDF["ESP-IDF\ndriver/i2c.h"]
    BOARD["bsp_bsp_board_initialization"] --> IO_EXP
```

| Dipendenza | Ruolo |
|---|---|
| [`bsp_bus_drivers`](bsp_bus_drivers.md) | Fornisce il `i2c_port_t` inizializzato usato in tutte le transazioni. Il bus I2C **deve** essere inizializzato prima di chiamare qualsiasi funzione `*_configure()`. |
| `esp3d_log` | Registrazione diagnostica tramite le macro `esp3d_log()` e `esp3d_log_e()` |
| ESP-IDF `driver/i2c.h` | `i2c_master_write_to_device`, `i2c_master_write_read_device` |

I driver **non** inizializzano direttamente il bus I2C. Il BSP è responsabile della chiamata dell'inizializzazione del bus I2C prima di chiamare `io_ch422g_configure()` o `io_tca9554_configure()`.

---

## Moduli correlati

| Modulo | Relazione |
|---|---|
| [`bsp_bus_drivers`](bsp_bus_drivers.md) | Fornisce il bus I2C sottostante condiviso da espansori IO, controller touch e altri periferici |
| [`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md) | Chiama `*_configure()` all'avvio; gestisce il ciclo di vita delle istanze degli espansori IO |
| [`bsp_touch_controllers`](bsp_touch_controllers.md) | I controller touch (FT5x06, GT911) condividono lo stesso bus I2C degli espansori IO |
| [`bsp`](bsp.md) | Modulo BSP principale che raggruppa tutti i driver hardware nell'HAL |
