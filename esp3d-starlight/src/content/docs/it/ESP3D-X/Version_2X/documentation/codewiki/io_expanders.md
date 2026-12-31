---
title: "Modulo IO Expanders"
---

# Modulo IO Expanders

## Introduzione

Il modulo `io_expanders` fornisce driver C leggeri e indipendenti dalla scheda per due IC di espansione GPIO I²C utilizzati in tutta la famiglia di schede supportate: **CH422G** e **TCA9554**. Entrambi i chip affrontano un vincolo fondamentale dell'ESP32 — il numero di pin GPIO direttamente accessibili è spesso troppo ridotto per collegare contemporaneamente un controller del display, un controller touch, una scheda SD, un buzzer e qualsiasi altro circuito della scheda. Invece di utilizzare GPIO a uso generale, queste schede instradano alcuni segnali selezionati (abilitazione della retroilluminazione, reset del touch, selezione della scheda SD, reset LCD) attraverso un espanditore I²C che richiede solo due fili di bus condivisi, indipendentemente dal numero di segnali che controlla.

Questo modulo risiede interamente in `hardware/common/drivers/` ed è condiviso da tutte le schede che lo istanziano. Non ha alcuna conoscenza della scheda su cui viene eseguito: tutta la politica specifica della scheda (quali pin sono ingressi, quale deve essere lo stato iniziale delle uscite, quale porta I²C utilizzare) viene iniettata tramite una struttura di configurazione fornita dal livello BSP della scheda.

---

## Architettura e posizione nel sistema

Gli espanditori IO si trovano immediatamente sopra il driver del bus I²C e vengono utilizzati esclusivamente dal codice di inizializzazione BSP della scheda. Non sono raggiungibili dal livello applicativo né da LVGL.

```mermaid
graph TD
    subgraph Application["Livello applicativo (Core 1)"]
        LVGL["LVGL / UIManager"]
    end

    subgraph BSP["Pacchetto di supporto della scheda (BSP)"]
        board_init["board_init.c\n(specifico della scheda)"]
        bsp_accessFs["bsp_accessFs / bsp_releaseFs"]
    end

    subgraph IO_Expanders["Modulo espanditori IO\nhardware/common/drivers/"]
        CH422G["io_ch422g\n(solo uscita, doppio indirizzo)"]
        TCA9554["io_tca9554\n(bidirezionale, offset di registro)"]
    end

    subgraph Bus["Driver del bus"]
        I2C["bus_i2c\n(bus I²C condiviso)"]
    end

    subgraph HW["Hardware fisico"]
        CH422G_HW["IC CH422G\nuscita push-pull EXIO0-7"]
        TCA9554_HW["TCA9554 IC\nPorta bidirezionale a 8 bit"]
        SD["CS scheda SD"]
        BL["Abilitazione retroilluminazione"]
        TR["Reset touch"]
        LR["Reset LCD"]
    end

    LVGL -->|"lv_display_flush_ready()"| board_init
    board_init -->|"configurazione una volta all'avvio"| CH422G
    board_init -->|"configurazione una volta all'avvio"| TCA9554
    bsp_accessFs -->|"commutazione opzionale del CS SD"| CH422G
    CH422G -->|"i2c_master_write_to_device()"| I2C
    TCA9554 -->|"i2c_master_write_read_device()"| I2C
    I2C --> CH422G_HW
    I2C --> TCA9554_HW
    CH422G_HW --> SD
    CH422G_HW --> BL
    CH422G_HW --> TR
    TCA9554_HW --> BL
    TCA9554_HW --> TR
    TCA9554_HW --> LR
```

### Vincoli di progettazione principali

| Vincolo | Impatto |
|---|---|
| Timeout I²C fisso a **50 ms** | Abbastanza breve da evitare di bloccare il polling LVGL sul Core 1 durante un ciclo di flush |
| **Nessuna allocazione dinamica** | Entrambi i driver usano esclusivamente variabili statiche di file: sicuro su un heap frammentato |
| **Singleton per tipo di chip** | Ogni driver gestisce esattamente un'istanza di dispositivo; le schede che necessitano di due espanditori dello stesso tipo devono usare un driver diverso o estendere lo stato |
| **Tutte le funzioni sono C** | Gli header sono racchiusi in `extern "C"` in modo che il codice BSP scritto in C++ possa includerli senza problemi di mangling |

---

## Descrizione dei componenti

### CH422G — Espanditore solo in uscita

**File:** `hardware/common/drivers/io_ch422g/io_ch422g.c` · `io_ch422g.h` · `io_ch422g_config.h`

Il CH422G è un espanditore GPIO I²C a 8 bit con un modello di indirizzamento insolito: invece di un singolo indirizzo di dispositivo I²C con un byte di selezione del registro, espone ciascun registro funzionale al proprio **indirizzo di bus fisso**:

| Registro | Indirizzo I²C | Scopo |
|---|---|---|
| Sistema / Modalità | `0x24` | Scrive `0x01` per abilitare la modalità di uscita push-pull su EXIO0–7 |
| Dati di uscita | `0x38` | Valore di uscita per singolo bit su EXIO0–7 |

Ciò significa che il chip supporta **solo l'uscita**: non esiste un registro di input leggibile e la direzione non è configurabile dall'applicazione. Il driver riflette questo vincolo offrendo solo `io_ch422g_write_output_pins()`.

**Uso sulla scheda:** `esp32s3_8048_touch_lcd_7`  
Su quella scheda il chip select della scheda SD (`SD_CS`) non è collegato a nessun GPIO dell'ESP32; è instradato invece attraverso EXIO3 del CH422G. Poiché il bus SPI2_HOST non ha altri dispositivi, `SD_CS` viene portato a livello basso una volta sola all'avvio e non ha bisogno di cambiare stato per ogni transazione.

### TCA9554 — Espanditore bidirezionale

**File:** `hardware/common/drivers/io_tca9554/io_tca9554.c` · `io_tca9554.h` · `io_tca9554_config.h`

Il TCA9554 è un espanditore GPIO I²C a 8 bit standard che segue il modello convenzionale degli offset di registro: tutti i registri sono accessibili attraverso un **singolo indirizzo di dispositivo** con un byte di selezione del registro anteposto a ogni transazione.

| Registro | Offset | Scopo |
|---|---|---|
| Porta di input | `0x00` | Legge lo stato logico corrente di tutti i pin (ignora il latch di uscita) |
| Porta di uscita | `0x01` | Valore del latch applicato ai pin configurati in uscita |
| Inversione di polarità | `0x02` | Per singolo bit: `1` = inverte lo stato di input segnalato |
| Configurazione | `0x03` | Direzione per singolo bit: `1` = input, `0` = output |

Il supporta il **probing degli indirizzi**: la scheda fornisce fino a tre indirizzi candidati (array terminato da zero in `io_tca9554_config_t`). Durante `io_tca9554_configure()` il driver scorre l'elenco e si ferma al primo indirizzo che risponde con ACK a una scrittura su un registro di configurazione. Questo consente di gestire le schede in cui i pin di indirizzo hardware (`A0`–`A2`) possono essere cablati in modo diverso nelle varie revisioni.

**Uso sulla scheda:** `esp32s3_hmi43v3`  
Su quella scheda sia l'abilitazione della retroilluminazione del display sia la linea di reset del touch sono instradate attraverso il TCA9554, quindi l'espanditore deve essere inizializzato *prima* sia del driver del display sia del controller touch.

---

## Strutture di configurazione

### `io_ch422g_config_t`

```c
typedef struct {
    i2c_port_t i2c_port;    // I²C port number (I2C_NUM_0 or I2C_NUM_1)
    int i2c_clk_speed;      // I²C clock speed in Hz (typically 400000)
    uint8_t initial_output; // Per-bit initial state of EXIO0–7
} io_ch422g_config_t;
```

`i2c_clk_speed` viene salvata nella config, ma il driver attuale non chiama direttamente `i2c_param_config()`: presuppone che il bus sia già stato inizializzato dal driver `bus_i2c`. Il campo è presente per documentazione e per coerenza con le altre config dei driver.

### `io_tca9554_config_t`

```c
typedef struct {
    uint8_t i2c_addr[3];    // Candidate addresses, 0-terminated (e.g. {0x20, 0x21, 0})
    i2c_port_t i2c_port;    // I²C port number
    int i2c_clk_speed;      // I²C clock speed in Hz
    uint8_t direction_mask; // Per-bit: 1 = input, 0 = output
    uint8_t initial_output; // Initial value written to the output port
} io_tca9554_config_t;
```

`direction_mask` e `initial_output` sono pura policy della scheda: il driver non presuppone alcun valore predefinito. Un `direction_mask` pari a `0xFF` rende tutti i pin ingressi; `0x00` rende tutti i pin uscite.

---

## Riferimento API

### CH422G API

#### `io_ch422g_configure()`

```c
esp_err_t io_ch422g_configure(const io_ch422g_config_t *config);
```

Inizializza il CH422G. Esegue due scritture I²C:
1. `0x01` → registro di sistema (`0x24`) — seleziona la modalità di uscita push-pull.
2. `config->initial_output` → registro di uscita (`0x38`) — imposta lo stato iniziale dei pin.

È possibile chiamarlo più volte in sicurezza; le chiamate successive restituiscono immediatamente `ESP_OK` senza ri-inizializzare.

| Parametro | Descrizione |
|---|---|
| `config` | Puntatore a un `io_ch422g_config_t` compilato. Non deve essere `NULL`. |

**Restituisce:** `ESP_OK` in caso di successo; `ESP_ERR_INVALID_ARG` se `config` è `NULL`; un codice di errore I²C se la transazione sul bus non riesce.

---

#### `io_ch422g_write_output_pins()`

```c
esp_err_t io_ch422g_write_output_pins(uint8_t pin_val);
```

Scrive `pin_val` nel registro di uscita EXIO0–7 (indirizzo I²C `0x38`). Il bit 0 corrisponde a EXIO0, il bit 7 a EXIO7. Deve essere chiamata solo dopo `io_ch422g_configure()`.

**Restituisce:** `ESP_OK` in caso di successo; `ESP_ERR_INVALID_STATE` se non inizializzato; un errore I²C negli altri casi.

---

#### `io_ch422g_deinit()`

```c
void io_ch422g_deinit(void);
```

Azzera il flag interno di inizializzazione. Non scrive sull'hardware. Dopo questa chiamata, tutte le funzioni dell'API che verificano l'inizializzazione restituiranno `ESP_ERR_INVALID_STATE` finché non viene chiamata di nuovo `io_ch422g_configure()`.

---

### API TCA9554

#### `io_tca9554_configure()`

```c
esp_err_t io_tca9554_configure(const io_tca9554_config_t *config);
```

Inizializza il TCA9554. Verifica ogni indirizzo in `config->i2c_addr[]` in ordine; il primo che risponde ACK a una scrittura su un registro di configurazione viene usato per tutte le operazioni successive. Scrive quindi `config->initial_output` nel registro della porta di uscita.

Può essere chiamata più volte in sicurezza; le chiamate successive restituiscono immediatamente `ESP_OK` senza eseguire di nuovo la verifica degli indirizzi.

| Parametro | Descrizione |
|---|---|
| `config` | Puntatore a un `io_tca9554_config_t` compilato. Non deve essere `NULL`. |

**Restituisce:** `ESP_OK` in caso di successo; `ESP_ERR_INVALID_ARG` se `config` è `NULL`; l'ultimo codice di errore I²C se nessun indirizzo ha risposto ACK.

---

#### `io_tca9554_set_configuration()`

```c
esp_err_t io_tca9554_set_configuration(uint8_t val);
```

Scrive `val` nel registro di configurazione (`0x03`). Ogni bit imposta in modo indipendente la direzione: `1` = ingresso, `0` = uscita. La direzione iniziale è già applicata da `io_tca9554_configure()` tramite `config->direction_mask`; chiama questa funzione solo se la direzione deve cambiare a runtime.

**Restituisce:** `ESP_OK` in caso di successo; `ESP_ERR_INVALID_STATE` se non inizializzato; errore I²C negli altri casi.

---

#### `io_tca9554_write_output_pins()`

```c
esp_err_t io_tca9554_write_output_pins(uint8_t pin_val);
```

Scrive `pin_val` nel registro della porta di uscita (`0x01`). Riguarda solo i pin configurati come uscite; i pin configurati come ingressi ignorano questo valore.

**Restituisce:** `ESP_OK` in caso di successo; `ESP_ERR_INVALID_STATE` se non inizializzato; errore I²C negli altri casi.

---

#### `io_tca9554_read_output_pins()`

```c
esp_err_t io_tca9554_read_output_pins(uint8_t *pin_val);
```

Legge il **registro latch di uscita** (`0x01`): l'ultimo valore scritto, non lo stato effettivo del pin. Utile per le sequenze di lettura-modifica-scrittura senza richiedere un registro shadow esterno.

**Restituisce:** `ESP_OK` in caso di successo; `ESP_ERR_INVALID_STATE` se non inizializzato o se `pin_val` è `NULL`; errore I²C negli altri casi.

---

#### `io_tca9554_read_input_pins()`

```c
esp_err_t io_tca9554_read_input_pins(uint8_t *pin_val);
```

Legge il **registro della porta di ingresso** (`0x00`), che riflette il livello logico effettivo su ciascun pin indipendentemente dall'impostazione della direzione. Sui pin configurati come uscita legge il valore pilotato; sui pin configurati come ingresso legge il livello del segnale esterno.

**Restituisce:** `ESP_OK` in caso di successo; `ESP_ERR_INVALID_STATE` se non inizializzato o se `pin_val` è `NULL`; errore I²C negli altri casi.

---

#### `io_tca9554_set_polarity_inversion()`

```c
esp_err_t io_tca9554_set_polarity_inversion(uint8_t val);
```

Scrive `val` nel registro di inversione della polarità (`0x02`). Per bit: `1` = il relativo pin di ingresso viene riportato invertito tramite `io_tca9554_read_input_pins()`. Non influisce sui pin di uscita né sul registro di uscita.

**Restituisce:** `ESP_OK` in caso di successo; `ESP_ERR_INVALID_STATE` se non inizializzato; errore I²C negli altri casi.

---

#### `io_tca9554_deinit()`

```c
void io_tca9554_deinit(void);
```

Azzera l'indirizzo interno e il flag di inizializzazione. Non scrive sull'hardware. Dopo questa chiamata, tutte le funzioni dell'API restituiranno `ESP_ERR_INVALID_STATE` finché non viene chiamata di nuovo `io_tca9554_configure()`.

---

## Flusso di inizializzazione

### Inizializzazione di CH422G

```mermaid
sequenceDiagram
    participant BSP as board_init.c (BSP)
    participant Driver as io_ch422g.c
    participant I2C as driver I²C ESP-IDF

    BSP->>Driver: io_ch422g_configure(&cfg)
    Driver->>Driver: Verifica _is_initialized → false
    Driver->>Driver: Memorizza _i2c_port
    Driver->>I2C: i2c_master_write_to_device(0x24, [0x01], 50 ms)
    note over I2C: Registro di sistema: modalità di uscita push-pull
    I2C-->>Driver: ESP_OK
    Driver->>Driver: _is_initialized = true
    Driver->>Driver: io_ch422g_write_output_pins(cfg.initial_output)
    Driver->>I2C: i2c_master_write_to_device(0x38, [initial_output], 50 ms)
    note over I2C: Registro di uscita: stato iniziale del pin
    I2C-->>Driver: ESP_OK
    Driver-->>BSP: ESP_OK
```

### Inizializzazione di TCA9554 (con rilevamento degli indirizzi)

```mermaid
sequenceDiagram
    participant BSP as board_init.c (BSP)
    participant Driver as io_tca9554.c
    participant I2C as driver I²C ESP-IDF

    BSP->>Driver: io_tca9554_configure(&cfg)
    Driver->>Driver: verifica _is_initialized → false
    Driver->>Driver: memcpy di config in _config statico

    loop Per ogni indirizzo candidato finché addr != 0
        Driver->>I2C: i2c_master_write_to_device(addr, [0x03, direction_mask], 50 ms)
        alt ACK ricevuto (dispositivo trovato)
            I2C-->>Driver: ESP_OK
            Driver->>Driver: salva _i2c_addr, interrompi il probing
        else NACK (nessun dispositivo a questo indirizzo)
            I2C-->>Driver: errore I²C
            Driver->>Driver: azzera _i2c_addr, prova il successivo
        end
    end

    alt Nessun indirizzo ha risposto
        Driver-->>BSP: ultimo errore I²C
    else Dispositivo trovato in _i2c_addr
        Driver->>I2C: i2c_master_write_to_device(_i2c_addr, [0x01, initial_output], 50 ms)
        note over I2C: Registro di uscita: stato iniziale del pin
        I2C-->>Driver: ESP_OK
        Driver->>Driver: _is_initialized = true
        Driver-->>BSP: ESP_OK
    end
```

---

## Modelli di comunicazione I²C

I due driver utilizzano schemi di transazione I²C fondamentalmente diversi, che riflettono le diverse architetture dei chip:

```mermaid
graph LR
    subgraph CH422G_model["CH422G - modello a doppio indirizzo fisso"]
        direction TB
        ch_sys["Write to addr 0x24\n→ mode_byte only"]
        ch_out["Write to addr 0x38\n→ output_byte only"]
    end

    subgraph TCA9554_model["TCA9554 - modello con offset di registro"]
        direction TB
        tca_wr["Write to addr A\n→ reg_byte + data_byte"]
        tca_rd["Read from addr A\n→ write reg_byte\n   read data_byte"]
    end
```

| Aspetto | CH422G | TCA9554 |
|---|---|---|
| Indirizzi I²C utilizzati | Due (`0x24`, `0x38`) | Uno (rilevato da un elenco di candidati) |
| Selezione del registro | Codificata nell'indirizzo di destinazione | Primo byte di ogni transazione |
| Capacità di lettura | Nessuna | Porta di input e latch di output |
| Controllo della direzione | Fisso, solo output | Per bit tramite registro di configurazione |
| Tipo di transazione I²C | solo `write_to_device` | `write_to_device` + `write_read_device` |

---

## Flusso dei dati: scrittura dei pin in fase di esecuzione

Una volta inizializzato, una scrittura su un pin proveniente dal layer BSP segue un percorso sincrono minimo, senza cambi di task o code:

```mermaid
flowchart LR
    BSP["BSP caller\ne.g. bsp_accessFs()"] -->|"io_ch422g_write_output_pins(val)"| CHK{"_is_initialized?"}
    CHK -->|No| ERR["return\nESP_ERR_INVALID_STATE"]
    CHK -->|Sì| I2C_TX["i2c_master_write_to_device()\n50 ms timeout"]
    I2C_TX --> PHY["Physical I²C bus\n(shared with touch, display)"]
    PHY --> IC["IC espansore"]
    IC --> PIN["Il pin GPIO cambia stato"]
```

Il timeout di 50 ms è volutamente breve. Se il bus I²C è bloccato o il dispositivo è assente, la chiamata restituisce un errore senza bloccare il task LVGL.

---

## Matrice scheda × espander

| Scheda | Espander | Segnali instradati tramite l'espander |
|---|---|---|
| `esp32s3_8048_touch_lcd_7` | CH422G | SD_CS (EXIO3 attivo basso), reset touch (EXIO2), reset LCD (EXIO1), EXIO5 mantenuto alto |
| `esp32s3_hmi43v3` | TCA9554 | Abilitazione retroilluminazione, reset touch |

Le schede non elencate gestiscono tutti i segnali richiesti tramite GPIO diretti dell'ESP32 e non collegano questi driver.

---

## Pattern di utilizzo (prospettiva BSP)

Quanto segue mostra la sequenza canonica per integrare un espansore IO nel `board_init.c` di una scheda:

```c
// 1. Initialize the shared I²C bus first (see bus_drivers module)
ret = bus_i2c_init(&i2c_bus_config);
if (ret != ESP_OK) { return ret; }

// 2. Configure the expander (CH422G example)
io_ch422g_config_t ch422g_cfg = {
    .i2c_port       = I2C_PORT_IDX,
    .i2c_clk_speed  = I2C_FREQ_HZ,
    .initial_output = CH422G_INITIAL_OUTPUT,  // board-specific constant
};
ret = io_ch422g_configure(&ch422g_cfg);
if (ret != ESP_OK) {
    esp3d_log_e("CH422G IO expander initialization failed: %d", ret);
    return ret;
}

// 3. Initialize display and touch drivers that depend on expander pins
ret = init_lvgl();
// ...
```

**Vincolo di ordinamento:** l'espansore IO deve essere configurato prima di qualsiasi driver che si appoggia a un pin controllato da esso. Su `esp32s3_hmi43v3`, il TCA9554 deve essere inizializzato prima sia del controller del display sia di quello touch, poiché entrambi dipendono da segnali controllati dall'espansore (retroilluminazione, reset del touch).

---

## Note sul design

### Perché singleton statici?

Entrambi i driver memorizzano tutto lo stato in variabili statiche di livello file (`_is_initialized`, `_i2c_port`, `_config`, `_i2c_addr`). Su un ESP32 con memoria limitata e heap frammentato, evitare `malloc()` nei percorsi di inizializzazione dei driver elimina una classe di fallimenti di allocazione al costo di una minore flessibilità. L'hardware stesso è un singleton — c'è al massimo un CH422G e un TCA9554 per scheda. Vedi [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) per i vincoli generali dell'heap che motivano questo pattern in tutta la base di codice.

### Perché non c'è supporto per gli interrupt?

Il TCA9554 ha un'uscita `INT` che passa a livello basso quando cambia un qualsiasi pin di ingresso; il CH422G non ha affatto un'uscita di interrupt. Le letture guidate dagli interrupt non sono attualmente cablate perché:
- Le schede che usano questi espansori non collegano la linea `INT` a un GPIO dell'ESP32.
- I segnali instradati attraverso gli espansori (retroilluminazione, reset, SD CS) sono in sola scrittura oppure interrogati con frequenza abbastanza bassa da rendere sufficiente un controllo periodico.

Se in futuro si aggiunge la lettura degli ingressi guidata dagli interrupt, `io_tca9554_read_input_pins()` è già presente e può essere chiamata da un task differito attivato da una ISR GPIO — la transazione I²C in sé non deve essere eseguita all'interno della ISR.

### Timeout I²C e sicurezza LVGL

Il timeout di 50 ms (`I2C_TIMEOUT_MS`) impedisce al contesto chiamante di bloccarsi indefinitamente se l'espansore non risponde. Poiché `board_init()` viene eseguito prima dell'avvio del task LVGL e le scritture a runtime (ad es. `bsp_accessFs`) possono essere avviate da qualsiasi contesto, un timeout limitato è fondamentale. 50 ms è ben superiore al tempo della transazione I²C nel caso peggiore a 100–400 kHz, ma abbastanza breve da non influire sulla reattività dell'interfaccia, che richiede che le callback di flush si completino ben entro un periodo di frame (~16 ms a 60 Hz).

---

## Moduli correlati

| Modulo | Relazione |
|---|---|
| [bsp.md](bsp.md) | Livello BSP che istanzia e configura gli espansori IO durante `board_init()` |
| [bus_drivers.md](bus_drivers.md) | Fornisce il bus I²C condiviso (`bus_i2c`) di cui dipendono entrambi i driver degli espansori — deve essere inizializzato prima di qualsiasi chiamata all'espansore |
| [bsp_touch_controllers.md](bsp_touch_controllers.md) | I driver touch (FT5x06, GT911) condividono lo stesso bus I²C e possono dipendere da linee di reset controllate dall'espansore |
| [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) | I driver del display I80 possono richiedere linee di reset/retroilluminazione controllate dall'espansore prima dell'inizializzazione del pannello |
