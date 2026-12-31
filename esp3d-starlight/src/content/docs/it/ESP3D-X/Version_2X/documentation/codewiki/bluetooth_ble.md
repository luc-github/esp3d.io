---
title: "Modulo Bluetooth BLE (`bluetooth_ble`)"
---

# Modulo Bluetooth BLE (`bluetooth_ble`)

Il modulo `bluetooth_ble` fornisce un trasporto **BLE GATT Client** per la pulsantiera CNC ESP32. Permette alla pulsantiera di comunicare con i controller CNC (ad es. BTT SKR Pico) tramite Bluetooth Low Energy, usando un protocollo UART-over-BLE. Questa è una delle quattro opzioni di trasporto indipendenti, insieme a Serial, BT Serial (SPP) e Socket Client — vedi [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) per il modello di connessione condiviso.

> ⚠️ **Vincolo hardware:** Bluetooth e WiFi sono mutuamente esclusi sulle schede supportate (nessuna PSRAM). Solo un trasporto radio può essere attivo alla volta. Vedi `cmake/sanity_check.cmake`.

---

## 1. Panoramica del modulo

| Proprietà | Valore |
|---|---|
| **Percorso sorgente** | `main/modules/bt_ble/` |
| **Feature guard** | `ESP3D_BT_BLE_FEATURE` |
| **Ruolo** | GATT Client (lato pulsantiera), si connette a un server BLE CNC remoto |
| **Protocollo** | UART-over-BLE tramite UUID di servizio `0xFFF0` |
| **Enum della modalità radio** | `ESP3DRadioMode::bluetooth_ble` (= 5) |
| **Singleton globale** | `btBleClient` (`ESP3DBTBleClient`) |
| **Limite di scansione** | `ESP3D_BT_MAX_SCAN_RESULTS` = 20 dispositivi |
| **MTU predefinito** | 247 byte (massimo del modulo BTT) |

### File sorgente

| File | Responsabilità |
|---|---|
| `esp3d_bt_ble_client.h` | Dichiarazione della classe `ESP3DBTBleClient`, API pubblica |
| `esp3d_bt_ble_client.cpp` | Callback GAP/GATTC, ciclo di vita, percorso dati TX/RX |
| `esp3d_bt_ble_config.h` | Struttura di configurazione `esp3d_bt_ble_config_t` |
| `boards/*/components/bsp/bt_ble_def.h` | Istanza di configurazione predefinita specifica della scheda |

---

## 2. Architettura

### 2.1 Gerarchia delle classi e contesto

```mermaid
classDiagram
    class ESP3DClient {
        +begin()
        +handle()
        +end()
        +flush()
        +process(msg)
        +addRxData(msg)
        +addTxData(msg)
        +popRx() ESP3DMessage
        +popTx() ESP3DMessage
        +clearRxQueue()
        +clearTxQueue()
        +enqueueTxByPriority(msg)
        -_rx_queue deque
        -_tx_queue deque
        -_rx_mutex pthread_mutex_t*
        -_tx_mutex pthread_mutex_t*
    }

    class ESP3DBTBleClient {
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +scan(devices) bool
        +connect() bool
        +disconnect() bool
        +isConnected() bool
        +canSendData() bool
        +clearTargetDevice() bool
        +clearBondedDevices() bool
        +pushMsgToRxQueue(msg, size) bool
        +esp_ble_gap_cb(event, param)
        +esp_ble_gattc_cb(event, gattc_if, param)
        -_config esp3d_bt_ble_config_t*
        -_gattc_if esp_gatt_if_t
        -_conn_id uint16_t
        -_mtu uint16_t
        -_uart_ready bool
        -_rxBuffer uint8_t*
        -_rxbuf_mutex pthread_mutex_t
        -_autoconnect bool
        -_reconnect_attempts uint8_t
        -_init_command_sent bool
    }

    class esp3d_bt_ble_config_t {
        +device_name char[32]
        +scan_duration uint16_t
        +rx_buffer_size size_t
        +tx_buffer_size size_t
        +mtu uint16_t
        +service_uuid esp_bt_uuid_t
        +char_uuid esp_bt_uuid_t
    }

    class BTDevice {
        +addr esp_bd_addr_t
        +name string
        +rssi int8_t
    }

    ESP3DClient <|-- ESP3DBTBleClient
    ESP3DBTBleClient --> esp3d_bt_ble_config_t : usa
    ESP3DBTBleClient --> BTDevice : scopre tramite scan()
```

### 2.2 Integrazione del sistema

```mermaid
graph TD
    MAIN["main.cpp\nESP3DX::begin()"]
    NET["ESP3DNetwork\n(startBtBleMode / stopBtBleMode)"]
    BLE["ESP3DBTBleClient\n(btBleClient)"]
    STACK["ESP-IDF Bluedroid Stack\n(BT Controller + GAP + GATTC)"]
    CNC["Controller CNC remoto\n(BTT SKR Pico / server BLE UART\nUUID 0xFFF0)"]
    CMD["esp3dCommands.process()"]
    VALUES["ESP3DValues\n(connection_status, server_status)"]
    SETTINGS["ESP3DSettings / NVS\n(btble_address, btble_name, btble_passkey)"]
    GCODE["ESP3DGCodeHandlerService\n(getInitCommand)"]
    UI_SCAN["scan_bt_screen\n(interfaccia di individuazione dei dispositivi BLE)"]
    UI_SET["settings_list_screen\n(Dimentica host BT)"]

    MAIN --> NET
    NET --> BLE
    BLE --> STACK
    STACK <-->|"Eventi GAP / GATTC"| BLE
    STACK <-->|"BLE RF"| CNC
    BLE -->|"popRx → process"| CMD
    BLE -->|"set_value"| VALUES
    BLE <-->|"readString / writeString"| SETTINGS
    BLE -->|"getInitCommand"| GCODE
    UI_SCAN -->|"btBleClient.scan()"| BLE
    UI_SET -->|"disconnect / clearTargetDevice\nclearBondedDevices"| BLE
```

---

## 3. Ciclo di vita

### 3.1 Sequenza di avvio

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant BLE as ESP3DBTBleClient
    participant STACK as Stack Bluedroid
    participant CNC as Server BLE CNC

    NET->>BLE: begin()
    BLE->>BLE: configure(&esp3dBTBleConfig)
    BLE->>BLE: malloc(_rxBuffer, 1024 bytes)
    BLE->>BLE: pthread_mutex_init (tx, rx, rxbuf)
    BLE->>STACK: esp_bt_controller_mem_release(CLASSIC_BT)
    BLE->>STACK: esp_bt_controller_init(BLE mode)
    BLE->>STACK: esp_bt_controller_enable(BLE)
    BLE->>STACK: esp_bluedroid_init()
    BLE->>STACK: esp_bluedroid_enable()
    BLE->>STACK: esp_ble_gap_set_security_param(...) x6
    BLE->>STACK: esp_ble_gatt_set_local_mtu(247)
    BLE->>STACK: esp_ble_gap_register_callback()
    BLE->>STACK: esp_ble_gattc_register_callback()
    BLE->>STACK: esp_ble_gattc_app_register(0)
    STACK-->>BLE: ESP_GATTC_REG_EVT → _gattc_if salvato
    BLE->>BLE: clearBondedDevices()
    BLE->>BLE: connect()
    BLE->>STACK: esp_ble_gattc_open(_gattc_if, addr, PUBLIC, true)
    BLE->>VALUES: set_value(connection_status, "T")
    STACK->>CNC: Richiesta di connessione BLE
    CNC-->>STACK: Risposta di connessione BLE
    STACK-->>BLE: ESP_GATTC_OPEN_EVT (stato OK)
    BLE->>STACK: esp_ble_gattc_send_mtu_req()
    STACK-->>BLE: ESP_GATTC_CFG_MTU_EVT → _mtu salvato
    BLE->>STACK: esp_ble_gattc_search_service(NULL)
    STACK-->>BLE: ESP_GATTC_SEARCH_RES_EVT (UUID 0xFFF0 trovata)
    BLE->>BLE: _service_start/end_handle salvati
    STACK-->>BLE: ESP_GATTC_SEARCH_CMPL_EVT
    BLE->>BLE: _tx_char_handle = start+2, _rx_char_handle = start+4
    BLE->>STACK: esp_ble_gattc_register_for_notify(_rx_char_handle)
    STACK-->>BLE: ESP_GATTC_REG_FOR_NOTIFY_EVT
    BLE->>STACK: esp_ble_gattc_write_char_descr(CCCD, notify_en=1)
    STACK-->>BLE: ESP_GATTC_WRITE_DESCR_EVT (OK)
    BLE->>BLE: _uart_ready = true
    BLE->>VALUES: set_value(connection_status, "C")
    BLE->>BLE: sendInitCommand()
```

### 3.2 Sequenza di arresto

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant BLE as ESP3DBTBleClient
    participant STACK as Bluedroid Stack

    NET->>BLE: end()
    BLE->>BLE: flush(), clearRxQueue(), clearTxQueue()
    BLE->>STACK: esp_ble_gattc_app_unregister(_gattc_if)
    BLE->>STACK: esp_bluedroid_disable()
    BLE->>STACK: esp_bluedroid_deinit()
    BLE->>STACK: esp_bt_controller_disable()
    BLE->>STACK: esp_bt_controller_deinit()
    Note over BLE,STACK: Stack completamente fermato: non possono più essere eseguite callback
    BLE->>BLE: pthread_mutex_destroy (tx, rx)
    BLE->>BLE: setTxMutex(NULL), setRxMutex(NULL)
    BLE->>BLE: free(_rxBuffer)
```

> **Nota di progettazione:** Lo stack Bluedroid viene arrestato *prima* della distruzione dei mutex. Questo evita una condizione di race in cui un `ESP_GATTC_NOTIFY_EVT` in corso (che scrive `_rxBuffer` e blocca `_rxbuf_mutex` nel task BTC) entra in concorrenza con la distruzione dei mutex nel task di rete.

---

## 4. Macchina a stati della connessione

Tutti i trasporti condividono lo stesso modello di connessione a cinque stati. Vedi [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) per la descrizione completa trasversale a tutti i trasporti.

```mermaid
stateDiagram-v2
    [*] --> U : modulo non avviato
    U --> T : connect() chiamato, indirizzo valido
    T --> C : configurazione GATT completata\n(OPEN + MTU + discovery + scrittura CCCD)
    T --> QM : OPEN_EVT non riuscito
    C --> QM : DISCONNECT_EVT o CLOSE_EVT\n(collegamento perso)
    C --> A : AUTH_CMPL_EVT non riuscito\n(passkey errata)
    A --> [*] : autoconnessione disabilitata\nè richiesta una nuova associazione manuale
    QM --> T : tentativo di riconnessione automatica\nbackoff esponenziale (fino a 5 tentativi)
    QM --> [*] : numero massimo di tentativi esaurito\nautoconnessione disabilitata

    note right of C
        _uart_ready = true
        sendInitCommand() attivato
    end note

    note right of A
        _conn_id = 0xFFFF
        _autoconnect = false
        lo stato resta A, NON sovrascritto da QM
    end note
```

### Valori di stato (`ESP3DValuesIndex::connection_status`)

| Valore | Significato | Impostato da |
|---|---|---|
| `"U"` | Sconosciuto / non avviato | — |
| `"T"` | In tentativo — `connect()` avviata | `connect()` |
| `"C"` | Connesso — GATT completamente pronto, notifiche attive | `WRITE_DESCR_EVT` (successo) |
| `"?"` | Disconnesso o connessione fallita | `OPEN_EVT` fallito, `CLOSE/DISCONNECT_EVT`, tentativi massimi |
| `"A"` | Autenticazione fallita (passkey errata) | `AUTH_CMPL_EVT` fallito |

---

## 5. Struttura del servizio GATT

Il modulo prevede un servizio UART-over-BLE che segue la convenzione usata dai moduli CNC BTT:

```mermaid
graph LR
    subgraph "BLE GATT Server (Lato controller CNC)"
        SVC["Servizio: 0xFFF0\nServizio UART"]
        TX["Caratteristica 0xFFF2\nTX dalla pulsantiera\nhandle = start+2\nScrittura senza risposta"]
        RX["Caratteristica 0xFFF1\nRX verso la pulsantiera\nhandle = start+4\nNotifica"]
        CCCD["Descrittore CCCD\nhandle = start+5\nAbilita notifiche: 0x0001"]
    end

    SVC --> TX
    SVC --> RX
    RX --> CCCD
```

> **Nota sull'assegnazione degli handle:** gli handle TX e RX sono stimati come `_service_start_handle + 2` e `_service_start_handle + 4` a partire dal risultato del discovery del servizio (`SEARCH_RES_EVT`). Questo corrisponde alla struttura standard del servizio UART del modulo BTT ed evita un discovery completo per singola caratteristica.

---

## 6. Flusso dei dati

### 6.1 Percorso di trasmissione (pulsantiera → CNC)

```mermaid
flowchart LR
    CMD["esp3dCommands\nGCode o comando ESP3D"]
    PROC["btBleClient.process(msg)"]
    TXQUEUE["Coda TX\ndouble-ended queue con priorità"]
    HANDLE["btBleClient.handle()\nciclo del task di rete"]
    CHUNK["Frammentazione per MTU-3\npayload massimo = MTU - 3 byte"]
    GATTC["esp_ble_gattc_write_char()\nWRITE_NO_RSP"]
    CNC["Controllore CNC"]

    CMD --> PROC
    PROC -->|"enqueueTxByPriority"| TXQUEUE
    TXQUEUE --> HANDLE
    HANDLE --> CHUNK
    CHUNK --> GATTC
    GATTC -->|"BLE RF"| CNC
```

- I messaggi vengono frammentati in chunk di `_mtu - 3` byte (overhead del protocollo ATT = 3 byte).
- Tra chunk consecutivi viene inserito un ritardo `ESP3D_MINIMAL_WAIT` per evitare l'overflow del buffer del ricevitore.
- Se `canSendData()` restituisce false (setup GATT non completo), il messaggio viene scartato con un log di avviso.

### 6.2 Percorso di ricezione (CNC → pulsantiera)

```mermaid
flowchart LR
    CNC["Controller CNC"]
    NOTIFY["ESP_GATTC_NOTIFY_EVT\nTask BTC Bluedroid"]
    ACCUM["Buffer di accumulo\n_rxBuffer 1024 byte\nprotetto da _rxbuf_mutex"]
    LINEDET["Rilevamento del carattere di fine\nnewline o carriage return"]
    RXQUEUE["Coda RX\nESP3DMessage*"]
    HANDLE["btBleClient.handle()\ntask di rete"]
    FLUSH["Timer di flush RX\n1500 ms di inattività"]
    CMDS["processRxMsg(msg)"]

    CNC -->|"Pacchetto di notifica BLE"| NOTIFY
    NOTIFY -->|"blocca _rxbuf_mutex"| ACCUM
    ACCUM --> LINEDET
    LINEDET -->|"riga completa"| RXQUEUE
    HANDLE -->|"popRx"| RXQUEUE
    FLUSH -->|"riga incompleta dopo 1500 ms"| RXQUEUE
    RXQUEUE --> CMDS
```

**Politica di overflow del buffer:** se il buffer di accumulo di 1024 byte si riempie prima che arrivi un terminatore di riga, il buffer viene svuotato immediatamente (stessa politica del client seriale). Se la coda di messaggi RX è piena, il messaggio accodato più vecchio viene eliminato per fare spazio. L'eliminazione viene eseguita nel task BTC, quindi scarta solo il messaggio vecchio: chiamare `esp3dCommands.process()` dal task BTC potrebbe rientrare nell'API BT non rientrante o bloccare lo stack.

---

### a14 Modifiche al trasporto (condivise con gli altri client)

- **Risposte proprie inviate subito.** Un comando ricevuto su questo link (`[ESP400]`, `[ESP0]`, `[ESP740]`…) viene eseguito nel task che svuota anche la coda TX di questo client, quindi la sua risposta lunga, accodata riga dopo riga, superava il limite di dimensione TX e veniva tagliata. I messaggi ricevuti ora passano da `processRxMsg()` (invece di `esp3dCommands.process()`) e `process()` chiama prima `sendOwnAnswer()`: una risposta prodotta in quel contesto viene scritta subito (dopo i messaggi in coda, ordine mantenuto). I log e i messaggi degli altri task mantengono il percorso in coda. La scrittura sul trasporto è racchiusa in `writeTxMsg()`, condivisa dallo svuotamento TX di `handle()` e da questo percorso diretto.
- **Ammissione con memoria scarsa.** Ogni riga ricevuta passa prima da `rxAdmit()`; una riga rifiutata viene scartata di proposito (segnalata come gestita, nessun log di errore). I fallimenti di allocazione nel percorso RX chiamano `esp3d_rx_line_lost()`.
- **Righe TX perse.** Un errore di scrittura (o una coda TX piena) chiama `esp3d_tx_line_lost()`: sul link CNC l'`ok` di quella riga non arriverà mai (S21), quindi l'host gcode reimposta il proprio flusso e ferma gli stream.

Vedi [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets", e [esp3d_core.md](esp3d_core.md) (protezione di ammissione a bassa memoria).

---

## 7. Modello di sicurezza

Il modulo implementa l'accoppiamento Secure Connections con protezione MITM e bonding automatico:

```mermaid
sequenceDiagram
    participant PENDANT as ESP32 Pendant\nCapacità IO: NESSUNA
    participant CNC as CNC BLE Server

    PENDANT->>CNC: Richiesta di connessione tramite esp_ble_gattc_open
    CNC->>PENDANT: Richiesta di abbinamento
    PENDANT-->>CNC: Risposta di abbinamento

    alt Passkey richiesta (ESP_GAP_BLE_PASSKEY_REQ_EVT)
        CNC->>PENDANT: Passkey obbligatoria
        PENDANT->>PENDANT: Lettura da NVS (esp3d_btble_passkey)\nPredefinito: 123456
        PENDANT-->>CNC: esp_ble_passkey_reply(passkey, true)
    end

    alt Autenticazione riuscita (ESP_GAP_BLE_AUTH_CMPL_EVT)
        CNC-->>PENDANT: Autenticazione completata OK
        Note over PENDANT: La sequenza GATT prosegue normalmente
    else Autenticazione non riuscita
        CNC-->>PENDANT: Autenticazione completata FALLITA
        PENDANT->>PENDANT: connection_status = "A"
        PENDANT->>PENDANT: _autoconnect = false
        PENDANT->>PENDANT: _conn_id = 0xFFFF
        PENDANT->>PENDANT: esp_ble_gattc_close()
        Note over PENDANT: La CLOSE_EVT successiva viene soppressa\nlo stato A non viene sovrascritto da?
    end
```

**Riepilogo dei parametri di sicurezza:**

| Parametro | Valore | Note |
|---|---|---|
| Requisito di autenticazione | `ESP_LE_AUTH_REQ_SC_MITM_BOND` | Secure Connections + MITM + Bonding |
| Capacità IO | `ESP_IO_CAP_NONE` | La pulsantiera non ha display né tastiera |
| Dimensione della chiave | 16 byte | Cifratura AES a 128 bit |
| Maschere chiave Init / Rsp | `ENC_KEY_MASK \| ID_KEY_MASK` | Entrambi i lati scambiano le chiavi di cifratura e di identità |
| Persistenza del bonding | Cancellata a ogni `begin()` | Garantisce uno stato di pairing pulito a ogni avvio |
| Archiviazione della passkey | NVS `esp3d_btble_passkey` | 6 cifre (000000–999999), predefinita `123456` |

> **`ESP_IO_CAP_NONE` spiegato:** La pulsantiera non ha un display in grado di mostrare una passkey e nessun input numerico. Con `NONE` viene tentata per impostazione predefinita la modalità "Just Works". Se il modulo CNC richiede una passkey (genera `PASSKEY_REQ_EVT`), il firmware legge automaticamente il valore memorizzato in NVS e risponde con esso — non è necessaria alcuna interazione da parte dell'utente durante le riconnessioni successive alla configurazione iniziale.

---

## 8. Strategia di riconnessione automatica

```mermaid
flowchart TD
    DISC["Connessione persa o OPEN_EVT non riuscita"]
    CHK{_autoconnect abilitato?}
    INIT["Inizializza stato di riconnessione:\nattempts = 0, delay = 5000 ms"]
    WAIT["Attendi _reconnect_delay_ms"]
    ATTEMPT["connect()"]
    SUCCESS["Connesso\nstatus C"]
    INC["attempts++\ndelay x= 2"]
    MAX{attempts >= 5?}
    STOP["Interrompi la riconnessione:\nautoconnect = false\nstatus = ?"]

    DISC --> CHK
    CHK -->|Sì| INIT
    CHK -->|No| STOP
    INIT --> WAIT
    WAIT --> ATTEMPT
    ATTEMPT -->|Successo| SUCCESS
    ATTEMPT -->|Fallimento| INC
    INC --> MAX
    MAX -->|No| WAIT
    MAX -->|Sì| STOP
```

| Tentativo # | Ritardo prima del tentativo |
|---|---|
| 1 | 5 000 ms |
| 2 | 10 000 ms |
| 3 | 20 000 ms |
| 4 | 40 000 ms |
| 5 | 80 000 ms |
| — | Riconnessione automatica disabilitata, stato → `"?"` |

Il ciclo di riconnessione viene eseguito interamente all'interno di `handle()` nel task di rete — nessun task dedicato alla riconnessione. Controlla il tempo trascorso rispetto a `_last_reconnect_attempt_ms` a ogni chiamata di `handle()`.

---

## 9. Impostazioni NVS

Tutte le impostazioni specifiche BLE vengono salvate in NVS tramite `ESP3DSettings`. Le dimensioni includono il terminatore nullo.

| Indice dell'impostazione | Dimensione massima | Predefinito | Descrizione |
|---|---|---|---|
| `esp3d_btble_address` | 18 byte | `""` | Indirizzo MAC di destinazione (`AA:BB:CC:DD:EE:FF`) |
| `esp3d_btble_name` | 32 byte | `""` | Nome del dispositivo leggibile dall'utente (sola visualizzazione) |
| `esp3d_btble_passkey` | 16 byte | `"123456"` | Passkey BLE a 6 cifre (000000–999999) |

**Analisi dell'indirizzo:** `str2bda()` accetta tre formati: `AA:BB:CC:DD:EE:FF`, `AA-BB-CC-DD-EE-FF` e `AABBCCDDEEFF` (indipendente dalle maiuscole). Se `esp3d_btble_address` è vuoto o non può essere analizzato, `connect()` imposta immediatamente `_autoconnect = false` e termina senza tentare una connessione.

---

## 10. Configurazione della build

L'intero modulo è controllato da un flag di funzionalità a tempo di compilazione:

```cmake
# CMakeLists.txt
option(BT_BLE_SERVICE "Enable Bluetooth BLE service" OFF)
```

Questo viene convertito in `ESP3D_BT_BLE_FEATURE` da `cmake/features.cmake` e convalidato da `cmake/sanity_check.cmake`, che applica l'esclusione reciproca con i transport WiFi (le schede senza PSRAM non possono eseguire contemporaneamente entrambi gli stack radio).

### Configurazione predefinita della scheda (`bt_ble_def.h`)

```c
esp3d_bt_ble_config_t esp3dBTBleConfig = {
    .device_name    = "PibotCNC",   // Pendant's own BLE device name
    .discoverable   = true,
    .connectable    = true,
    .scan_duration  = 10,           // Active scan duration in seconds
    .service_uuid   = { .len = ESP_UUID_LEN_16, .uuid = { .uuid16 = 0x1800 } },
    .char_uuid      = { .len = ESP_UUID_LEN_16, .uuid = { .uuid16 = 0x2A00 } },
    .advertise      = true,
    .rx_buffer_size = 1024,         // Accumulation buffer (bytes)
    .tx_buffer_size = 1024,         // TX buffer (bytes)
    .mtu            = 247           // Requested MTU (BTT module maximum)
};
```

---

## 11. Scansione dei dispositivi

`scan()` esegue una scansione BLE attiva e blocca il task che la chiama fino al completamento o allo scadere del timeout. Viene sempre invocato dal task FreeRTOS dedicato `bt_scan_task` creato da `scan_bt_screen`, mantenendo il thread LVGL sbloccato.

```mermaid
sequenceDiagram
    participant UI as scan_bt_screen\nbt_scan_task
    participant BLE as ESP3DBTBleClient
    participant STACK as Bluedroid GAP

    UI->>BLE: btBleClient.scan(devices)
    BLE->>STACK: esp_ble_gap_set_scan_params\nACTIVE, PUBLIC, interval=0x50, window=0x30
    BLE->>STACK: esp_ble_gap_start_scanning(10 s)
    STACK-->>BLE: SCAN_START_COMPLETE_EVT\n_discovery_started = true
    loop Per ogni pacchetto di advertising ricevuto
        STACK-->>BLE: SCAN_RESULT_EVT\nindirizzo + nome dai dati AD + RSSI
        BLE->>BLE: Aggiunge o aggiorna discovered_ble_devices[]\nmax 20 voci
    end
    STACK-->>BLE: SEARCH_INQ_CMPL_EVT\n_scan_completed = true
    BLE->>UI: devices = move(discovered_ble_devices)
```

**Post-elaborazione in `scan_bt_screen`:**

- Vengono inclusi solo i dispositivi con nome (le voci con nome vuoto vengono filtrate).
- Risultati ordinati per RSSI in ordine decrescente (segnale più forte prima).
- Il dispositivo attualmente connesso (da `btBleClient.getCurrentAddress()`) viene sempre anteposto, anche se assente dalla scansione.
- RSSI → percentuale del segnale: `(rssi + 100) × 1.43`, limitata all'intervallo [0, 100].

---

## 12. Integrazione dell'interfaccia

### `scan_bt_screen` — Individuazione dei dispositivi BLE

- Crea `bt_scan_task` per chiamare `btBleClient.scan()` senza bloccare LVGL.
- Instrada la chiamata verso `btBleClient` o `btSerialClient` in base a `esp3dNetwork.getMode()`.
- Alla selezione del dispositivo: salva l'indirizzo e il nome in NVS tramite `setCurrentAddress()` / `setCurrentName()`, poi torna alla schermata delle impostazioni.

### `settings_list_screen` — Dimentica host BT

L'azione delle impostazioni **Dimentica host BT** (mostrata solo quando la modalità BLE è attiva):

```cpp
btBleClient.disconnect();
btBleClient.clearTargetDevice();    // clears NVS address + name, disables autoconnect
btBleClient.clearBondedDevices();   // removes all Bluedroid bonding records from NVS
esp3dXsettings.writeString(ESP3DSettingIndex::esp3d_btble_passkey, "");
```

Questo riporta la pulsantiera a uno stato pulito e non associato — la volta successiva l'utente dovrà eseguire la scansione e selezionare di nuovo un dispositivo.

---

## 13. Progettazione della concorrenza

Tre mutex proteggono tre strutture dati distinte in due contesti di esecuzione (task di rete e task BTC):

| Mutex | Protegge | Scrittori | Lettori |
|---|---|---|---|
| `_tx_mutex` | deque dei messaggi TX (classe base) | `process()` di qualsiasi task | `handle()` del task di rete |
| `_rx_mutex` | deque dei messaggi RX (classe base) | `pushMsgToRxQueue()` del task BTC | `handle()` del task di rete |
| `_rxbuf_mutex` | buffer di accumulo `_rxBuffer[]` | callback `NOTIFY_EVT` del task BTC | `handle()` del task di rete, percorso di flush RX |

**Percorso di esecuzione critico (BTC task → task di rete):**

```
NOTIFY_EVT (BTC task)
  → lock _rxbuf_mutex
  → append bytes to _rxBuffer
  → if end-char: lock _rx_mutex → pushMsgToRxQueue → unlock _rx_mutex
  → unlock _rxbuf_mutex

handle() (network task)
  → lock _rxbuf_mutex → check 1500 ms flush → unlock _rxbuf_mutex
  → lock _rx_mutex → popRx → unlock _rx_mutex
  → esp3dCommands.process(msg)
```

**Prevenzione UAF:** `end()` chiama `esp_bluedroid_disable()` e `esp_bt_controller_deinit()` in modo sincrono prima di toccare qualsiasi mutex o buffer. Quando queste chiamate restituiscono, il task BTC non può più generare callback, quindi è sicuro distruggere i mutex e liberare `_rxBuffer`.

**Guardia anti-reintrazione in `handle()`:** dopo `esp3dCommands.process(msg)`, `handle()` verifica `_started` prima di procedere. Un comando (ad esempio `[ESP110]` per cambiare la modalità di trasporto) può chiamare `end()` durante l'elaborazione, lasciando lo stack BLE smontato. La guardia impedisce che il successivo svuotamento TX o la logica di riconnessione vengano eseguiti su uno stack distrutto.

---

## 14. Strumento di test per sviluppatori

Un client di riferimento in Python è disponibile in `tools/bt_client/fluidnc_ble.py`:

```bash
# Connect to a CNC controller by MAC address and send commands interactively
python tools/bt_client/fluidnc_ble.py --address AA:BB:CC:DD:EE:FF
```

```python
class FluidNcBle:
    # BLE GATT client targeting UUID 0xFFF0 — same service as the firmware.
    # Useful for verifying the CNC controller's BLE advertising and
    # GCode command/response behaviour independently of the pendant.
```

Vedi [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) per l'elenco completo dei client di test della comunicazione.

---

## 15. Riepilogo dell'interazione tra i componenti

```mermaid
graph LR
    subgraph "modulo bluetooth_ble"
        CFG["esp3d_bt_ble_config_t\nbt_ble_def.h"]
        CLIENT["ESP3DBTBleClient\nbtBleClient"]
    end

    subgraph "Piattaforma Core"
        BASE["ESP3DClient\nclasse base"]
        SETTINGS["ESP3DSettings\nNVS"]
        VALUES["ESP3DValues\nosservabile"]
        CMDS["ESP3DCommands"]
    end

    subgraph "Integrazione CNC"
        GCODE["ESP3DGCodeHandlerService\ngetInitCommand"]
    end

    subgraph "Rete"
        NET["ESP3DNetwork\norchestratore"]
    end

    subgraph "UI"
        SCAN_SCR["scan_bt_screen"]
        SET_SCR["settings_list_screen"]
    end

    subgraph "ESP-IDF"
        BLUEDROID["Bluedroid Stack\nGAP + GATTC"]
    end

    CFG --> CLIENT
    CLIENT --> BASE
    CLIENT --> SETTINGS
    CLIENT --> VALUES
    CLIENT --> GCODE
    CLIENT --> BLUEDROID
    NET --> CLIENT
    SCAN_SCR --> CLIENT
    SET_SCR --> CLIENT
    CLIENT --> CMDS
```

---

## 16. Documentazione correlata

| Argomento | File |
|---|---|
| Modello di connessione condiviso (codici di stato, sequenza di inizializzazione, tutti i transport) | [architecture/connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) |
| BT Serial (transport alternativo SPP) | [bluetooth_serial.md](bluetooth_serial.md) |
| Transport seriale | [serial_client.md](serial_client.md) |
| Transport socket client (WiFi TCP) | [socket_client.md](socket_client.md) |
| Orchestratore di rete (`ESP3DNetwork`) | [network.md](network.md) |
| Host GCode e comando di inizializzazione | [architecture/gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) |
| Vincoli di memoria (modalità BLE: ~10 KB di heap libero) | [guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) |
| Matrice di compatibilità delle funzionalità (esclusioni BT vs WiFi) | [features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) |
| Sistema di build e flag delle funzionalità | [guides/board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) |
| Strumenti di test della comunicazione | [guides/tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) |
