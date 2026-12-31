---
title: "Modulo di trasporto Bluetooth Serial (BT SPP)"
---

# Modulo di trasporto Bluetooth Serial (BT SPP)

Il modulo `bluetooth_serial` implemente un trasporto **Bluetooth Classic Serial Port Profile (SPP)** per il firmware della pulsantiera ESP3D. Fornisce un collegamento seriale wireless a un controller di macchina CNC (FluidNC, grbl, grblHAL) senza alcun cavo, utilizzando la stessa pipeline dei messaggi dei trasporti [Serial](serial_client.md) e [Socket Client](socket_client.md).

> **Vincolo di compilazione:** l'intero modulo viene compilato solo quando `ESP3D_BT_SERIAL_FEATURE` è definito. Bluetooth e WiFi sono mutualmente esclusi sull'ESP32 (nessuna PSRAM); vedi [Vincoli di compilazione](#vincoli-di-build).

---

## Indice

1. [Panoramica dell'architettura](#panoramica-dellarchitettura)
2. [Struttura dei componenti](#struttura-dei-componenti)
3. [Macchina a stati della connessione](#macchina-a-stati-della-connessione)
4. [Flusso dei dati](#flusso-dei-dati)
5. [Sequenza di inizializzazione](#sequenza-di-inizializzazione)
6. [Logica di riconnessione](#logica-di-riconnessione)
7. [Individuazione dei dispositivi (scansione)](#rilevamento-dei-dispositivi-scansione)
8. [Autenticazione e gestione del PIN](#autenticazione-e-gestione-del-pin)
9. [Configurazione](#configurazione)
10. [Impostazioni NVS](#impostazioni-nvs)
11. [Valori dello stato della connessione](#valori-dello-stato-della-connessione)
12. [Riferimento dell'API](#riferimento-dellapi)
13. [Modello di sicurezza dei thread](#modello-di-sicurezza-dei-thread)
14. [Vincoli di memoria](#vincoli-di-memoria)
15. [Vincoli di compilazione](#vincoli-di-build)
16. [Moduli correlati](#moduli-correlati)

---

## Panoramica dell'architettura

Il modulo si trova nel livello dei **Trasporti di comunicazione**, insieme ai client seriali, BLE, USB-seriale, socket e WebSocket. Tutti i trasporti condividono la stessa classe base `ESP3DClient` e alimentano la stessa pipeline GCode.

```mermaid
graph TD
    subgraph "Piattaforma principale"
        CMD["esp3dCommands\n(dispatcher di comandi)"]
        VAL["esp3dXValues\n(valori osservabili)"]
        SET["esp3dXSettings\n(impostazioni NVS)"]
        GCH["esp3dGcodeHandler\n(protocollo CNC)"]
    end

    subgraph "Trasporti di comunicazione"
        SER["Serial Client\n(UART)"]
        BTS["ESP3DBTSerialClient\n(BT SPP) ← modulo corrente"]
        BLE["BT BLE Client\n(GATT)"]
        SOC["Socket Client\n(WiFi TCP)"]
    end

    subgraph "Bluetooth Stack (ESP-IDF)"
        GAP["Livello GAP\nesp_bt_gap_*"]
        SPP["Livello SPP\nesp_spp_*"]
        BTC["Controller BT\nesp_bt_controller_*"]
        BDR["Stack Bluedroid\nesp_bluedroid_*"]
    end

    subgraph "Livello UI"
        SCN["scan_bt_screen\n(selettore di dispositivi)"]
        SET_SCN["settings_list_screen\n(configurazione indirizzo / PIN)"]
        CON_SCN["connection_status_screen\n(stato in tempo reale)"]
    end

    BTS -->|"process() / handle()"| CMD
    BTS -->|"set_value(connection_status)"| VAL
    BTS -->|"readString / writeString"| SET
    BTS -->|"getInitCommand()"| GCH

    BTS -->|"esp_bt_gap_register_callback"| GAP
    BTS -->|"esp_spp_enhanced_init\nesp_spp_connect\nesp_spp_write"| SPP
    GAP -->|"Callback GAP"| BTS
    SPP -->|"Callback SPP"| BTS

    SPP --> BTC
    GAP --> BDR
    BTC --> BDR

    SCN -->|"btSerialClient.scan()"| BTS
    SET_SCN -->|"setCurrentAddress/Name"| BTS
    CON_SCN -->|"sottoscrive connection_status"| VAL

    style BTS fill:#4a90d9,color:#fff,stroke:#2c6fad
```

---

## Struttura dei componenti

```mermaid
classDiagram
    class ESP3DClient {
        <<classe base astratta>>
        +begin() bool
        +handle()
        +end()
        +flush()
        +process(msg) void
        +addRxData(msg) bool
        +addTxData(msg) bool
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +enqueueTxByPriority(msg) bool
        +clearRxQueue() bool
        +clearTxQueue() bool
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        -_rx_queue deque
        -_tx_queue deque
        -_rx_mutex pthread_mutex_t*
        -_tx_mutex pthread_mutex_t*
    }

    class ESP3DBTSerialClient {
        +begin() bool
        +handle()
        +end()
        +process(msg) void
        +flush()
        +connect() bool
        +disconnect() bool
        +scan(devices) bool
        +isConnected() bool
        +canSendData() bool
        +clearBondedDevices() bool
        +clearTargetDevice() bool
        +setCurrentName(name) bool
        +setCurrentAddress(addr) bool
        +getCurrentName() const char*
        +getCurrentAddress() const char*
        +sppWriteSafe(data, size) esp_err_t
        +resetInitCommand()
        +isReconnectActive() bool
        -_connection_state ConnectionState
        -_spp_handle int
        -_rxBuffer uint8_t*
        -_rxBufferPos size_t
        -_autoconnect bool
        -_reconnect_attempts uint8_t
        -_reconnect_delay_ms uint32_t
        -_init_command_sent bool
        -_auth_failed_ volatile bool
        -_connection_closing volatile bool
        -_connection_mutex pthread_mutex_t
        -_rxbuf_mutex pthread_mutex_t
        -_tx_mutex pthread_mutex_t
        -_rx_mutex pthread_mutex_t
        -sendInitCommand()
        -setConnectionState(state)
        -sppCallback(event, param)
        -esp_bt_gap_cb(event, param)
    }

    class ConnectionState {
        <<enumerazione>>
        DISCONNECTED
        CONNECTING
        STABILIZING
        CONNECTED
    }

    class BTDevice {
        +addr esp_bd_addr_t
        +name std::string
        +rssi int8_t
    }

    class esp3d_bt_serial_config_t {
        +spp_channel uint32_t
        +device_name char[32]
        +discoverable bool
        +connectable bool
        +scan_duration uint16_t
        +rx_buffer_size size_t
        +tx_buffer_size size_t
    }

    ESP3DBTSerialClient --|> ESP3DClient : eredita
    ESP3DBTSerialClient --> ConnectionState : usa
    ESP3DBTSerialClient --> BTDevice : scopre / memorizza
    ESP3DBTSerialClient --> esp3d_bt_serial_config_t : configurato da
```

### File principali

| File | Scopo |
|---|---|
| `esp3d_bt_serial_client.h` | Dichiarazione della classe `ESP3DBTSerialClient` |
| `esp3d_bt_serial_client.cpp` | Implementazione completa – ciclo di vita, callback GAP/SPP, gestione della coda |
| `esp3d_bt_serial_config.h` | Struct `esp3d_bt_serial_config_t` + extern `esp3dBTSerialConfig` |
| `esp3d_bt_device.h` | Struct `BTDevice` (risultato della scansione: indirizzo, nome, RSSI) |

---

## Macchina a stati della connessione

Il client segue il collegamento attraverso quattro stati. Le transizioni sono guidate dalle callback SPP e GAP che arrivano sul task BTC di Bluedroid.

```mermaid
stateDiagram-v2
    [*] --> DISCONNECTED : begin() / end()

    DISCONNECTED --> CONNECTING : connect() chiamato\nindirizzo valido in NVS

    CONNECTING --> STABILIZING : ESP_SPP_OPEN_EVT riuscita\nhandle = valido
    CONNECTING --> DISCONNECTED : ESP_SPP_OPEN_EVT non riuscita\no ESP_SPP_CLOSE_EVT durante CONNECTING\n(bond obsoleto rimosso)

    STABILIZING --> CONNECTED : CONNECTION_STABILIZATION_DELAY_MS trascorso (500 ms)\ncanSendData() attiva sendInitCommand()
    STABILIZING --> DISCONNECTED : ESP_SPP_CLOSE_EVT

    CONNECTED --> DISCONNECTED : ESP_SPP_CLOSE_EVT\no ESP_SPP_WRITE_EVT non riuscito (nessuna connessione)\no Autenticazione non riuscita (ESP_BT_GAP_AUTH_CMPL_EVT)

    DISCONNECTED --> CONNECTING : Riconnessione automatica\n(fino a 5 tentativi, back-off esponenziale)
```

**Effetti sugli stati:**

| Transizione | Effetto collaterale |
|---|---|
| `→ DISCONNECTED` | Coda TX svuotata immediatamente; `_spp_handle = -1` |
| `→ CONNECTING` | Timestamp azzerati; `connection_status = "T"` |
| `→ STABILIZING` | Timestamp della connessione salvato; `connection_status = "C"` |
| `→ CONNECTED` | `sendInitCommand()` chiamata (stringa di inizializzazione dell'handler GCode) |
| Autenticazione non riuscita `→ DISCONNECTED` | `autoconnect = false`; `connection_status = "A"` |

---

## Flusso dei dati

### Percorso di ricezione (CNC → pulsantiera)

```mermaid
sequenceDiagram
    participant CNC as Macchina CNC
    participant SPP as Stack SPP ESP-IDF<br/>(task BTC)
    participant CB as sppCallback()<br/>ESP_SPP_DATA_IND_EVT
    participant BUF as _rxBuffer<br/>(accumulo)
    participant RXQ as Coda RX<br/>(ESP3DClient)
    participant HDL as handle()<br/>(task del loop principale)
    participant CMD as esp3dCommands

    CNC->>SPP: Trama Bluetooth
    SPP->>CB: Callback DATA_IND_EVT
    CB->>BUF: lock di _rxbuf_mutex<br/>aggiunta byte per byte
    alt carattere di fine rilevato (\n o \r)
        BUF->>RXQ: pushMsgToRxQueue()
        Note over BUF: reset di _rxBufferPos
    else buffer pieno (overflow)
        BUF->>RXQ: flush del buffer parziale verso pushMsgToRxQueue()
    end
    CB-->>SPP: sblocca _rxbuf_mutex

    loop polling di handle()
        HDL->>HDL: controllo RX_FLUSH_TIMEOUT_MS (1500 ms)<br/>flush della riga parziale obsoleta
        HDL->>RXQ: getRxMsgsCount() > 0?
        RXQ-->>HDL: msg
        HDL->>CMD: esp3dCommands.process(msg)
    end
```

> **Criterio di eliminazione della coda RX:** quando la coda è piena, i messaggi più vecchi vengono scartati per fare spazio—non elaborati dall'interno della callback BTC, il che evita chiamate ri-entranti alle API BT e blocchi dello stack causati da comandi `[ESP]` pesanti.

### Percorso di trasmissione (pulsantiera → CNC)

```mermaid
sequenceDiagram
    participant CMD as esp3dCommands<br/>/ host GCode
    participant PROC as process()
    participant TXQ as Coda TX<br/>(ESP3DClient)
    participant HDL as handle()<br/>(attività del main loop)
    participant SPP as sppWriteSafe()<br/>esp_spp_write()
    participant CNC as Macchina CNC

    CMD->>PROC: ESP3DMessage (priorità normale o alta)
    PROC->>PROC: canSendData()?
    alt non pronto
        PROC->>PROC: deleteMsg() - scarta
    else pronto
        PROC->>TXQ: enqueueTxByPriority()<br/>priorità alta → inizio, normale → fine
    end

    loop handle() main loop
        HDL->>HDL: canSendData()?
        HDL->>TXQ: popTx()
        TXQ-->>HDL: msg
        HDL->>SPP: sppWriteSafe(data, size)
        Note over SPP: mantiene _connection_mutex<br/>verifica lo stato in modo atomico
        SPP->>CNC: frame SPP Bluetooth
    end
```

---

### Modifiche al trasporto a14 (condivise con gli altri client)

- **Risposte proprie inviate subito.** Un comando ricevuto su questo collegamento (`[ESP400]`, `[ESP0]`, `[ESP740]`…) viene eseguito nel task che svuota anche la coda TX di questo client, quindi la sua risposta lunga, accodata riga dopo riga, superava il limite di dimensione TX e veniva tagliata. I messaggi ricevuti ora passano da `processRxMsg()` (invece di `esp3dCommands.process()`) e `process()` chiama prima `sendOwnAnswer()`: una risposta prodotta in quel contesto viene scritta subito (dopo i messaggi in coda, con l'ordine mantenuto). I log e i messaggi degli altri task mantengono il percorso in coda. La scrittura sul trasporto è stata estratta in `writeTxMsg()`, condivisa dallo svuotamento TX di `handle()` e da questo percorso diretto.
- **Ammissione con memoria scarsa.** Ogni riga ricevuta passa prima da `rxAdmit()`; una riga rifiutata viene scartata volutamente (segnalata come gestita, senza log di errore). I fallimenti di allocazione nel percorso RX chiamano `esp3d_rx_line_lost()`.
- **Righe TX perse.** Un errore di scrittura (o una coda TX piena) chiama `esp3d_tx_line_lost()`: sul collegamento CNC l'`ok` di quella riga non arriverà mai (S21), quindi l'host gcode azzera il proprio flusso e interrompe gli stream.

Vedi [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets", e [esp3d_core.md](esp3d_core.md) (protezione per l'ammissione con memoria scarsa).

---

## Sequenza di inizializzazione

```mermaid
sequenceDiagram
    participant APP as ESP3DX::begin()
    participant CLI as btSerialClient.begin()
    participant ESP as API BT di ESP-IDF
    participant GAP as callback GAP
    participant SPP as callback SPP
    participant GCH as esp3dGcodeHandler

    APP->>CLI: begin()
    CLI->>CLI: configure(esp3dBTSerialConfig)
    CLI->>CLI: malloc(_rxBuffer)
    CLI->>CLI: pthread_mutex_init x4
    CLI->>ESP: esp_bt_controller_mem_release(BLE)<br/>libera la RAM BLE - non necessaria
    CLI->>ESP: esp_bt_controller_init(CLASSIC_BT)
    CLI->>ESP: esp_bt_controller_enable(CLASSIC_BT)
    CLI->>ESP: esp_bluedroid_init_with_cfg(ssp_en=false)
    CLI->>ESP: esp_bluedroid_enable()
    CLI->>ESP: esp_bt_gap_register_callback()
    CLI->>ESP: esp_bt_gap_set_device_name(hostname)
    CLI->>ESP: esp_spp_register_callback()
    CLI->>ESP: esp_spp_enhanced_init(MODE_CB)
    CLI->>CLI: connect() chiama esp_spp_connect()
    Note over CLI: connection_status = 'T'

    ESP-->>SPP: ESP_SPP_OPEN_EVT riuscita
    SPP->>CLI: setConnectionState(STABILIZING)
    Note over CLI: connection_status = 'C'

    Note over CLI: attendi 500 ms nello stato STABILIZING
    CLI->>CLI: canSendData() genera CONNECTED
    CLI->>GCH: getInitCommand()
    CLI->>ESP: esp_spp_write(initCmd)
    Note over CLI: _init_command_sent = true
    GCH->>GCH: resetStartupCommandsSent()
```

---

## Logica di riconnessione

Il modulo implementa una strategia di riconnessione con **back-off esponenziale**, guidata interamente dal polling di `handle()` — nessun task di riconnessione in background.

```mermaid
flowchart TD
    A([handle chiamato]) --> B{_started?}
    B -- No --> Z([return])
    B -- Sì --> C{canSendData?}
    C -- Sì --> D[Elabora le code RX e TX]
    D --> E{_autoconnect?}
    C -- No --> E

    E -- No --> Z
    E -- Sì --> F{state == DISCONNECTED?}
    F -- No --> Z
    F -- Sì --> G{_reconnect_active?}

    G -- No --> H[Inizializzazione: tentativi=0<br/>attesa=5000 ms<br/>registra timestamp]
    H --> I{tentativi inferiori a 5<br/>E attesa trascorsa?}
    G -- Sì --> I

    I -- No --> Z
    I -- Sì --> J["connect()<br/>tentativi++<br/>attesa moltiplicata per 2"]
    J --> K{tentativi >= 5?}
    K -- No --> Z
    K -- Sì --> L[Reimposta i contatori<br/>autoconnect = false<br/>connection_status = '?']
    L --> Z
```

**Pianificazione del back-off:**

| Tentativo | Ritardo prima del tentativo |
|---|---|
| 1 | 5 s |
| 2 | 10 s |
| 3 | 20 s |
| 4 | 40 s |
| 5 | 80 s |
| — | Riconnessione automatica disabilitata, `connection_status = "?"` |

> `_autoconnect` viene disabilitato permanentemente dopo un **fallimento di autenticazione** (`ESP_BT_GAP_AUTH_CMPL_EVT` non riuscito). L'utente deve riconfigurare il PIN e avviare manualmente una nuova connessione.

---

## Rilevamento dei dispositivi (scansione)

Il metodo `scan()` viene chiamato dalla schermata dell'interfaccia [`scan_bt_screen`](UI_Framework_and_Screens.md). È **bloccante** per tutta la durata dell'inquiry (durata della scansione + margine di sicurezza di 10 s).

```mermaid
sequenceDiagram
    participant UI as scan_bt_screen<br/>bt_scan_task
    participant CLI as btSerialClient.scan()
    participant GAP as esp_bt_gap_*
    participant CB as esp_bt_gap_callback

    UI->>CLI: scan(devices)
    CLI->>CLI: svuota discovered_devices
    CLI->>GAP: esp_bt_gap_register_callback()
    CLI->>GAP: esp_bt_gap_start_discovery(GENERAL_INQUIRY, duration)

    loop Fino a scan_completed o timeout
        CLI->>CLI: attendi 100 ms
        GAP-->>CB: DISC_RES_EVT (dispositivo trovato)
        CB->>CB: analizza l'EIR per nome e RSSI
        CB->>CB: aggiorna o aggiungi a discovered_devices[]
        alt nome non presente nell'EIR
            CB->>GAP: esp_bt_gap_read_remote_name()
            GAP-->>CB: READ_REMOTE_NAME_EVT
            CB->>CB: aggiorna il nome in discovered_devices[]
        end
        GAP-->>CB: DISC_STATE_CHANGED_EVT STOPPED
        CB->>CLI: _scan_completed = true
    end

    CLI-->>UI: dispositivi tramite semantica di spostamento
```

**Deduplicazione dei risultati di scansione:** i dispositivi vengono abbinati tramite `esp_bd_addr_t`. Le segnalazioni duplicate aggiornano il nome e il RSSI della voce esistente. L'elenco è limitato a `ESP3D_BT_MAX_SCAN_RESULTS` voci.

---

## Autenticazione e gestione del PIN

Il modulo utilizza **l'autenticazione precedente basata sul PIN** (SSP disabilitato: `ssp_en = false` nella configurazione Bluedroid):

```mermaid
sequenceDiagram
    participant BT as Controller BT
    participant GAP as esp_bt_gap_callback
    participant NVS as esp3dXSettings

    BT->>GAP: ESP_BT_GAP_PIN_REQ_EVT
    GAP->>NVS: readString(esp3d_btserial_pin)
    alt PIN vuoto o non impostato
        NVS-->>GAP: stringa vuota
        GAP->>GAP: valore predefinito "1234"
    else PIN configurato
        NVS-->>GAP: stringa PIN configurata
    end
    GAP->>BT: esp_bt_gap_pin_reply(bda, true, len, pin_code)

    BT->>GAP: ESP_BT_GAP_AUTH_CMPL_EVT
    alt successo
        GAP->>GAP: registra autenticazione riuscita
    else Errore
        GAP->>GAP: _auth_failed_ = true<br/>_autoconnect = false<br/>connection_status = "A"
        GAP->>GAP: setConnectionState(DISCONNECTED)
    end
```

> **Race auth-fail / CLOSE_EVT:** `_auth_failed_` è un `volatile bool` scritto dal task GAP prima che `ESP_SPP_CLOSE_EVT` venga generato sul task BTC. `sppCallback()` lo legge per sopprimere l'aggiornamento di stato `"?"` duplicato e per evitare la cancellazione dell'abbinamento quando il fallimento dell'autenticazione è già stato gestito.

---

## Configurazione

Il modulo viene configurato tramite la struct `esp3d_bt_serial_config_t`. L'istanza predefinita specifica della scheda `esp3dBTSerialConfig` è definita nel file `bt_services_def.h` della scheda.

```c
typedef struct {
    uint32_t spp_channel;      // SPP channel number (typically 1)
    char     device_name[32];  // Pendant's own BT name (overridden by NVS hostname at begin())
    bool     discoverable;     // Whether the pendant is visible to other devices
    bool     connectable;      // Whether the pendant accepts incoming connections
    uint16_t scan_duration;    // Inquiry scan length in seconds
    size_t   rx_buffer_size;   // Line accumulation buffer in bytes
    size_t   tx_buffer_size;   // TX buffer size in bytes (reference only)
} esp3d_bt_serial_config_t;
```

**Override applicati a runtime in `begin()`:**
- `device_name` viene sovrascritto dal valore NVS `esp3d_hostname` (ad es. `"PibotCNC"`).
- `rx_buffer_size` determina l'allocazione nell'heap per `_rxBuffer`; il massimo della coda RX è impostato a 4096 byte in modo statico tramite `setRxMaxSize(4096)`.

---

## Impostazioni NVS

Il modulo legge e scrive le seguenti impostazioni basate su NVS tramite [`ESP3DSettings`](Core_Platform_and_Infrastructure.md):

| Indice dell'impostazione | Scopo | Letto da | Scritto da |
|---|---|---|---|
| `esp3d_btserial_address` | MAC del dispositivo di destinazione (`"AA:BB:CC:DD:EE:FF"`) | `connect()` | `setCurrentAddress()` |
| `esp3d_btserial_name` | Nome amichevole del dispositivo di destinazione | `connect()` | `setCurrentName()`, `clearTargetDevice()` |
| `esp3d_btserial_pin` | Codice PIN per l'autenticazione | `esp_bt_gap_cb()` PIN_REQ_EVT | Schermata impostazioni dell'interfaccia |
| `esp3d_hostname` | Nome Bluetooth pubblicizzato dalla pulsantiera stessa | `begin()` | — |

Il parsing dell'indirizzo MAC tollera tre formati: `AA:BB:CC:DD:EE:FF`, `AA-BB-CC-DD-EE-FF` e `AABBCCDDEEFF`.

---

## Valori dello stato della connessione

Il modulo imposta `ESP3DValuesIndex::connection_status` tramite `esp3dXValues.set_value()`. Questi valori vengono consumati dalla schermata [`connection_status_screen`](UI_Framework_and_Screens.md) dell'interfaccia e dal componente `ConnectionStatusComponent`.

| Valore | Significato |
|---|---|
| `"T"` | **Tentativo in corso** – connessione SPP avviata (`connect()` chiamato o `SPP_CL_INIT_EVT`) |
| `"C"` | **Connesso** – collegamento SPP aperto (`ESP_SPP_OPEN_EVT` riuscito) |
| `"?"` | **Disconnesso** – collegamento perso (`ESP_SPP_CLOSE_EVT`) o tentativi di riconnessione massimi esauriti |
| `"A"` | **Autenticazione non riuscita** – PIN errato (`ESP_BT_GAP_AUTH_CMPL_EVT` non riuscito) |

`server_status` (impostato a `"?"` alla disconnessione, poi a `"C"` dall'handler GCode dopo che il comando di init viene riconosciuto) segue lo stesso modello dei transport seriale e socket: vedi [`CNC_Firmware_Integration`](CNC_Firmware_Integration.md).

---

## Riferimento dell'API

### Ciclo di vita

| Metodo | Descrizione |
|---|---|
| `begin()` | Inizializza lo stack BT (controller → Bluedroid → GAP → SPP), alloca i buffer e avvia la connessione. Restituisce `false` in caso di errore di inizializzazione dello stack. |
| `handle()` | Svuota le code RX/TX, invia le righe parziali allo scadere del timeout e gestisce la macchina a stati di riconnessione. Deve essere chiamato frequentemente dal task del loop principale. |
| `end()` | Arresto ordinato: disinizializza SPP → Bluedroid → controller BT, poi distrugge i mutex e libera `_rxBuffer`. Sicuro da chiamare anche se non avviato. |
| `flush()` | Nessuna operazione (deprecato). La TX è gestita interamente da `handle()`. |

### Controllo della connessione

| Metodo | Descrizione |
|---|---|
| `connect()` | Legge l'indirizzo MAC da NVS e chiama `esp_spp_connect()`. Disconnette prima se già connesso. |
| `disconnect()` | Disabilita la riconnessione automatica e chiama `esp_spp_disconnect()`. |
| `isConnected()` | Restituisce `true` se `_spp_handle != -1` (handle assegnato da `ESP_SPP_OPEN_EVT`). |
| `canSendData()` | Verifica thread-safe: restituisce `true` solo in CONNECTED, oppure quando è trascorso il ritardo di STABILIZING. Genera la transizione a CONNECTED quando il ritardo trascorre. |
| `clearTargetDevice()` | Cancella l'indirizzo e il nome da NVS e disabilita la riconnessione automatica. Usata dall'azione delle impostazioni "Forget BT host". |
| `clearBondedDevices()` | Rimuove tutti i dispositivi associati dalla lista di pairing del controller BT. Chiamato automaticamente su CLOSE senza OPEN mentre si è in CONNECTING (recupero di un pairing obsoleto). |

### Rilevamento dei dispositivi

| Metodo | Descrizione |
|---|---|
| `scan(devices)` | Scan di inquiry bloccante. Riempe il vettore `devices` con voci `BTDevice`. Restituisce `false` in caso di timeout o errore dello stack. |
| `getScanMaxDuration()` | Restituisce il timeout totale in ms per `scan()`: `(scan_duration + 10) * 1000`. |

### Gestione dei messaggi

| Metodo | Descrizione |
|---|---|
| `process(msg)` | Punto di ingresso da `esp3dCommands`. Verifica `canSendData()` e accoda alla TX con priorità. Scarta il messaggio se non è pronto. |
| `pushMsgToRxQueue(buf, size)` | Incapsula un buffer grezzo in un `ESP3DMessage` e lo accoda alla coda RX. Elimina le voci più vecchie in caso di overflow. |
| `isEndChar(ch)` | Restituisce `true` per `'\n'` o `'\r'`: rilevamento del terminatore di riga per la delimitazione dei messaggi. |

### Utilità

| Metodo | Descrizione |
|---|---|
| `bda2str(bda, str, size)` | Converte un indirizzo BT binario nella stringa `"XX:XX:XX:XX:XX:XX"`. |
| `str2bda(str, bda)` | Converte una stringa MAC (formati con due punti, trattino o esadecimale semplice) nell'indirizzo binario `esp_bd_addr_t`. |
| `rssi_to_percentage(rssi)` | Converte il RSSI in dBm (−100 a −30) in intensità del segnale 0–100 %. |
| `setCurrentName(name)` | Salva il nome amichevole su NVS e aggiorna `_current_name`. |
| `setCurrentAddress(addr)` | Salva l'indirizzo MAC su NVS e aggiorna `_current_address`. |

---

## Modello di sicurezza dei thread

Il modulo opera simultaneamente in due contesti di esecuzione:

| Contesto | Eseguito da | Accede a |
|---|---|---|
| **Task del loop principale** | `handle()`, `process()` | code TX/RX, stato di riconnessione, flush di `_rxBuffer` |
| **Task BTC di Bluedroid** | callback GAP e SPP | `_spp_handle`, `_rxBuffer`, `_connection_state`, code |

Quattro mutex pthread coordinano l'accesso concorrente:

```mermaid
graph LR
    subgraph Mutex
        TXM["_tx_mutex\ncoda TX della classe base"]
        RXM["_rx_mutex\ncoda RX della classe base"]
        CNX["_connection_mutex\n_spp_handle, _connection_state\n_connection_closing, timestamp"]
        RXB["_rxbuf_mutex\n_rxBuffer e _rxBufferPos\nsolo accumulo"]
    end

    subgraph "Task del loop principale"
        HDL["handle()"]
        SND["sppWriteSafe()"]
    end

    subgraph "Task BTC (callback)"
        SPP_CB["sppCallback()"]
        GAP_CB["esp_bt_gap_cb()"]
    end

    HDL --- TXM
    HDL --- RXM
    HDL --- RXB
    SND --- CNX
    SPP_CB --- CNX
    SPP_CB --- RXB
    GAP_CB --- CNX
```

> **Ordine di spegnimento (`end()`):** lo stack BT (`esp_spp_deinit()` → `esp_bluedroid_disable()` → `esp_bt_controller_deinit()`) viene smontato **prima** della distruzione dei mutex e della liberazione di `_rxBuffer`. Questo impedisce alle callback in corso di scrivere in memoria già liberata, sostituendo la precedente attesa cieca di 1000 ms che non fermava le callback né ne attendeva il completamento.

---

## Vincoli di memoria

> Questo modulo funziona su un **ESP32 con memoria limitata**, con circa **10 KB di heap utilizzabile** in modalità Bluetooth.

| Risorsa | Dimensioni / Note |
|---|---|
| `_rxBuffer` | `rx_buffer_size` byte — allocato nell'heap in `begin()`, liberato in `end()` |
| Coda RX max | 4096 byte, impostata tramite `setRxMaxSize(4096)` |
| `discovered_devices` | `std::vector<BTDevice>`, limitato a `ESP3D_BT_MAX_SCAN_RESULTS`; rilasciato dopo la scansione tramite semantica di spostamento e `shrink_to_fit()` |
| Buffer bond-list | `malloc(sizeof(esp_bd_addr_t) * N)` temporanea in `clearBondedDevices()`, liberata immediatamente dopo l'uso |
| Recupero memoria BLE | `esp_bt_controller_mem_release(ESP_BT_MODE_BLE)` in `begin()` recupera circa 60 KB |

**Pattern di guardia dell'allocazione (applicato ovunque):**
```c
uint8_t* buf = (uint8_t*)malloc(size);
if (!buf) {
    esp3d_log_e("alloc failed (free=%u largest=%u)",
                heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
                heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL));
    return false;
}
```

Vedi [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) per il playbook generale sulla frammentazione.

---

## Vincoli di build

```mermaid
graph TD
    F1["ESP3D_BT_SERIAL_FEATURE ON"]
    F2["ESP3D_BT_BLE_FEATURE ON"]
    F3["ESP3D_WIFI_FEATURE ON"]
    F4["SOCKET_CLIENT_SERVICE ON"]

    F1 -- "esclusivi a vicenda\nnessuna radio condivisa PSRAM" --> F3
    F2 -- "esclusivi a vicenda\nnessuna radio condivisa PSRAM" --> F3
    F1 -- "esclusivi a vicenda\nrichiedono entrambi la radio BT" --> F2
    F4 -- "esclusivi a vicenda\nWiFi richiesto per TCP" --> F1

    style F1 fill:#4a90d9,color:#fff
    style F3 fill:#e07040,color:#fff
    style F2 fill:#888,color:#fff
    style F4 fill:#888,color:#fff
```

- **BT Serial + WiFi:** non possono essere attivi simultaneamente sull'ESP32 standard (senza PSRAM). Imposto da `cmake/sanity_check.cmake`.
- **BT Serial + BT BLE:** solo una modalità BT può essere attiva alla volta. La memoria BLE viene esplicitamente rilasciata in `begin()` tramite `esp_bt_controller_mem_release(ESP_BT_MODE_BLE)`.
- **BT Serial + Socket Client:** Socket Client richiede WiFi, che è incompatibile con BT.
- **Memoria recuperata in `begin()`:** rilasciare la RAM della modalità BLE è il prerequisito che permette allo stack BT Classic di rientrare nella DRAM disponibile.

Consulta [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) per la matrice completa di compatibilità delle funzionalità e la contabilità dei ticket di risorse.

---

## Moduli correlati

| Modulo | Relazione |
|---|---|
| [`serial_client`](serial_client.md) | Trasporto UART fratello — stessa base `ESP3DClient`, stesso modello di coda e di comando di inizializzazione |
| [`bluetooth_ble`](bluetooth_ble.md) | Trasporto BLE/GATT fratello — mutuamente esclusivo con questo modulo in fase di build |
| [`socket_client`](socket_client.md) | Trasporto TCP WiFi fratello — mutuamente esclusivo con questo modulo in fase di build |
| [`Core_Platform_&_Infrastructure`](Core_Platform_and_Infrastructure.md) | Classe base `ESP3DClient`, `ESP3DMessage`, `ESP3DSettings`, `ESP3DValues` |
| [`CNC_Firmware_Integration`](CNC_Firmware_Integration.md) | `esp3dGcodeHandler.getInitCommand()` e `resetStartupCommandsSent()` usati da `sendInitCommand()` |
| [`UI_Framework_&_Screens`](UI_Framework_and_Screens.md) | `scan_bt_screen` (selettore di dispositivi), `settings_list_screen` (PIN/indirizzo), `connection_status_screen` (stato in tempo reale) |
| [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Compromessi sulle risorse BT vs. WiFi e combinazioni di feature flag |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Indicazioni sulla frammentazione dell'heap per la modalità BT (~10 KB di heap disponibile) |
| [`docs/architecture/connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Sequenza di inizializzazione condivisa e modello di stato `"U"/"T"/"C"/"?"` in tutti i trasporti |
