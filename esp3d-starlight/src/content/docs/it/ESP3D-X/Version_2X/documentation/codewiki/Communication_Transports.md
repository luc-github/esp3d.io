---
title: "Modulo dei trasporti di comunicazione"
---

# Modulo dei trasporti di comunicazione

## Scopo

Il modulo `Communication_Transports` (`main/modules/`) fornisce tutte le implementazioni del collegamento del controller CNC per il firmware della pulsantiera. Astrae il mezzo fisico e di rete attraverso una classe base comune `ESP3DClient`, presentando al GCode host e al dispatcher dei comandi un'interfaccia uniforme di coda dei messaggi con gestione delle priorità, indipendentemente dal trasporto attivo.

Ogni trasporto è **indipendente e mutuamente esclusivo** in fase di build: esattamente un trasporto per il collegamento CNC viene compilato in ogni immagine del firmware. Il modulo copre queste opzioni di trasporto:

| Trasporto | Sottopercorso | Mezzo fisico | Flag di build |
|---|---|---|---|
| UART seriale | `serial/` | Pin UART | sempre disponibile |
| Bluetooth SPP | `bt_serial/` | Bluetooth Classico | `ESP3D_BT_SERIAL_FEATURE` |
| Bluetooth BLE | `bt_ble/` | BLE GATT | `ESP3D_BT_BLE_FEATURE` |
| USB seriale (OTG) | `usb_serial/` | Host USB (VCP) | `ESP3D_USB_SERIAL_FEATURE` |
| Dispositivo USB CDC (a14) | `usb_cdc_device/` | Dispositivo USB nativo (TinyUSB, CDC #0) | `ESP3D_USB_CDC_DEVICE_FEATURE` |
| Client socket (TCP) | `socket_client/` | WiFi TCP | `SOCKET_CLIENT_SERVICE` |
| Server socket (TCP) | `socket_server/` | WiFi TCP | `SOCKET_SERVER_SERVICE` |
| Client WebSocket | `websocket_client/` | WiFi WS/WSS | `ESP3D_WS_CLIENT_SERVICE_FEATURE` |

Un client interno speciale `rendering` (`rendering/`) agisce da sink in-process, instradando i comandi direttamente al gestore GCode attivo senza alcun mezzo fisico.

---

## Architettura

### Posizione del modulo nel firmware

```mermaid
graph TD
    subgraph Core_Platform["Piattaforma principale"]
        CMD["esp3dCommands\n(dispatcher dei comandi)"]
        VALUES["ESP3DValues\n(stato osservabile)"]
        SETTINGS["ESP3DSettings\n(NVS)"]
        BASE["ESP3DClient\n(classe base - codice + mutex)"]
    end

    subgraph Communication_Transports["Trasporti di comunicazione (questo modulo)"]
        SER["ESP3DSerialClient\nserial/"]
        BTS["ESP3DBTSerialClient\nbt_serial/"]
        BLE["ESP3DBTBleClient\nbt_ble/"]
        USB["ESP3DUsbSerialClient\nusb_serial/"]
        SOC["ESP3DSocketClient\nsocket_client/"]
        SSRV["ESP3DSocketServer\nsocket_server/"]
        WSC["ESP3DWebsocketClient\nwebsocket_client/"]
        REND["ESP3DRenderingClient\nrendering/"]
    end

    subgraph CNC_Integration["Integrazione CNC"]
        HANDLER["ESP3DGCodeHandlerService\n(FluidNC / grbl / grblHAL)"]
        HOST["ESP3DGCodeHostService\n(streaming + controllo del flusso)"]
    end

    subgraph Network["Rete / Hardware"]
        UART["Driver UART"]
        BT_STACK["Bluedroid Stack\n(GAP + SPP / GATTC)"]
        USB_STACK["USB Host + CDC-ACM\ndriver VCP"]
        LWIP["lwIP BSD Sockets"]
        WS_LIB["esp_websocket_client\n(RFC 6455)"]
    end

    BASE --> SER & BTS & BLE & USB & SOC & SSRV & WSC & REND

    SER --> UART
    BTS --> BT_STACK
    BLE --> BT_STACK
    USB --> USB_STACK
    SOC --> LWIP
    SSRV --> LWIP
    WSC --> WS_LIB

    SER & BTS & BLE & USB & SOC & SSRV & WSC & REND -->|"popRx → process()"| CMD
    CMD -->|"instrada"| HANDLER
    HANDLER --> HOST
    HOST -->|"process(msg)"| SER & BTS & BLE & USB & SOC & SSRV & WSC

    CMD -->|"set_value"| VALUES
    SETTINGS -->|"Lettura NVS in begin()"| SER & BTS & BLE & USB & SOC & SSRV & WSC

    style SER fill:#4a90d9,color:#fff
    style BTS fill:#4a90d9,color:#fff
    style BLE fill:#4a90d9,color:#fff
    style USB fill:#4a90d9,color:#fff
    style SOC fill:#4a90d9,color:#fff
    style SSRV fill:#4a90d9,color:#fff
    style WSC fill:#4a90d9,color:#fff
    style REND fill:#888,color:#fff
```

### Contratto di trasporto condiviso

Tutti i trasporti implementano la stessa interfaccia del ciclo di vita ereditata da `ESP3DClient`:

```mermaid
classDiagram
    class ESP3DClient {
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +flush()
        +addRxData(msg) bool
        +addTxData(msg) bool
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +enqueueTxByPriority(msg) bool
        +clearRxQueue()
        +clearTxQueue()
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        +setRxMutex(m)
        +setTxMutex(m)
        -_rx_queue deque
        -_tx_queue deque
    }

    class ESP3DSerialClient { +change_baud_rate() +swap_rx_tx() }
    class ESP3DBTSerialClient { +scan(devices) +connect() +disconnect() }
    class ESP3DBTBleClient { +scan(devices) +connect() +disconnect() }
    class ESP3DUsbSerialClient { +connectDevice() }
    class ESP3DSocketClient { +connect() +disconnect() +stopAutoConnect() }
    class ESP3DSocketServer { +getClient() +readSockets() +clientsConnected() }
    class ESP3DWebsocketClient { +connect() +disconnect() +stopAutoConnect() }
    class ESP3DRenderingClient { }

    ESP3DClient <|-- ESP3DSerialClient
    ESP3DClient <|-- ESP3DBTSerialClient
    ESP3DClient <|-- ESP3DBTBleClient
    ESP3DClient <|-- ESP3DUsbSerialClient
    ESP3DClient <|-- ESP3DSocketClient
    ESP3DClient <|-- ESP3DSocketServer
    ESP3DClient <|-- ESP3DWebsocketClient
    ESP3DClient <|-- ESP3DRenderingClient
```

### Flusso dei dati (tutti i trasporti, stesso schema)

```mermaid
sequenceDiagram
    participant CNC as Controller CNC
    participant Transport as Trasporto attivo<br/>(task RX / callback)
    participant RXQueue as Coda RX<br/>(ESP3DClient)
    participant Handle as handle()<br/>(loop principale)
    participant CMD as esp3dCommands
    participant TXQueue as Coda TX<br/>(ESP3DClient)

    CNC->>Transport: byte grezzi / frame
    Transport->>Transport: Assemblaggio delle righe nel buffer
    Transport->>RXQueue: pushMsgToRxQueue(line)
    Handle->>RXQueue: popRx()
    RXQueue-->>Handle: ESP3DMessage*
    Handle->>CMD: process(msg)
    CMD->>TXQueue: enqueueTxByPriority(gcode_line)
    Handle->>TXQueue: popTx()
    TXQueue-->>Handle: ESP3DMessage*
    Handle->>CNC: invio byte / frame
```

### Macchina a stati dello stato di connessione (condivisa tra tutti i trasporti)

```mermaid
stateDiagram-v2
    [*] --> U : non avviato
    U --> T : begin() / connect() chiamato
    T --> C : firmware identificato\n(risposta al comando di init ricevuta)
    T --> QM : connessione fallita / timeout
    C --> QM : collegamento perso / timeout di inattività
    C --> A : autenticazione fallita (BT/BLE)
    QM --> T : tentativo di riconnessione automatica
    QM --> [*] : end() chiamato
    C --> [*] : end() chiamato

    note right of T : connection_status = 'T'
    note right of C : connection_status = 'C'
    note right of QM : connection_status = '?'
    note right of A : connection_status = 'A'
```

### Esclusioni reciproche in fase di build

```mermaid
graph LR
    SERIAL["UART seriale\n(collegamento CNC predefinito)"]
    BTS["BT seriale SPP"]
    BLE["BT BLE GATT"]
    USB["USB seriale"]
    CDC["Dispositivo USB CDC"]
    SOCLIENT["Socket Client\n(WiFi CNC)"]
    SOSERVER["Socket Server\n(WiFi listen)"]
    WSC["WebSocket Client\n(WiFi WS CNC)"]

    BTS -- "no PSRAM:\nmutuamente esclusivi" --> WIFI["Trasporti WiFi\n(SOC / SOSERVER / WSC)"]
    BLE -- "no PSRAM:\nmutuamente esclusivi" --> WIFI
    BTS -- "una sola radio BT" --- BLE
    SOCLIENT -- "stesso ruolo CNC-over-WiFi" --- SOSERVER
    SOCLIENT -- "stesso ruolo CNC-over-WiFi" --- WSC
    SOSERVER -- "stesso ruolo WiFi CNC" --- WSC
    USB -- "un solo controller OTG\n(host vs dispositivo)" --- CDC
```

> Le esclusioni sono applicate in fase di build da `cmake/sanity_check.cmake`. Vedi `docs/features/feature_resource_matrix.md` per la matrice completa di compatibilità.

---

## Componenti principali

### `ESP3DSerialClient` — `main/modules/serial/`

Trasporto UART (il collegamento CNC predefinito). Esegue un task RX FreeRTOS dedicato (`esp3d_serial_rx_task`). Supporta la modifica del baud rate a runtime (`change_baud_rate()`) e lo scambio dei pin RX/TX (`swap_rx_tx()`). Implementa un watchdog con ping ogni 10 s e timeout di inattività di 30 s. Rilascia la memoria del controller Bluetooth in `begin()` quando nessuna funzione BT è attiva (~70 KB di DRAM recuperati).

File principali:
- `main/modules/serial/esp3d_serial_client.h` — classe `ESP3DSerialClient`
- `main/modules/serial/esp3d_serial_client.cpp` — implementazione + task FreeRTOS
- `main/modules/serial/esp3d_serial_config.h` — `esp3d_serial_config_t`

### `ESP3DBTSerialClient` — `main/modules/bt_serial/`

Trasporto Bluetooth Classic SPP. Gestisce il ciclo di vita dello stack Bluedroid (controller → Bluedroid → GAP → SPP). Supporta la scansione dei dispositivi (`scan()`), l'autenticazione PIN precedente, la cancellazione dei bond e la riconnessione automatica con back-off esponenziale (5 tentativi, 5 s → 80 s). Rilascia la memoria BLE in `begin()`.

File principali:
- `main/modules/bt_serial/esp3d_bt_serial_client.h` — classe `ESP3DBTSerialClient`
- `main/modules/bt_serial/esp3d_bt_serial_client.cpp` — callback GAP/SPP + ciclo di vita
- `main/modules/bt_serial/esp3d_bt_device.h` — `BTDevice` (risultato della scansione)
- `main/modules/bt_serial/esp3d_bt_serial_config.h` — `esp3d_bt_serial_config_t`

### `ESP3DBTBleClient` — `main/modules/bt_ble/`

Trasporto BLE GATT Client destinato al service UUID UART-over-BLE `0xFFF0` (protocollo del modulo BTT). Negozia la MTU (247 byte predefiniti), individua gli handle di service/characteristic, abilita le notifiche tramite CCCD e frammenta i frame TX secondo MTU−3. Implementa l'abbinamento Secure Connections con protezione MITM e supporto per passkey.

File principali:
- `main/modules/bt_ble/esp3d_bt_ble_client.h` — classe `ESP3DBTBleClient`
- `main/modules/bt_ble/esp3d_bt_ble_client.cpp` — callback GAP/GATTC + ciclo di vita
- `main/modules/bt_ble/esp3d_bt_ble_config.h` — `esp3d_bt_ble_config_t`

### `ESP3DUsbSerialClient` — `main/modules/usb_serial/` + `hardware/drivers_usb_otg/usb_serial/`

Trasporto seriale USB a due livelli. Il livello driver hardware (`hardware/drivers_usb_otg/usb_serial/`) gestisce il PHY USB OTG dell'ESP32-S3 in modalità host, installa il driver host CDC-ACM e registra sei driver per chipset VCP (FT23x, CP210x, CH34x integrati; PL2303, CH9102, STM32 personalizzati). Il livello applicativo (`main/modules/usb_serial/`) gestisce il polling della connessione, il buffering RX e l'integrazione nella pipeline GCode.

File principali:
- `hardware/drivers_usb_otg/usb_serial/usb_serial.cpp` — inizializzazione del PHY, task, registrazione VCP
- `main/modules/usb_serial/esp3d_usb_serial_client.h` — classe `ESP3DUsbSerialClient`
- `main/modules/usb_serial/esp3d_usb_serial_client.cpp` — task di connessione + callback

### `ESP3DUsbCdcDeviceClient` — `main/modules/usb_cdc_device/` + `hardware/drivers_usb_device/usb_cdc_device/` (a14)

Client sul CDC #0 del driver dual CDC TinyUSB (il CDC #1 trasporta i log, vedi [logging_backends.md](logging_backends.md)). Qui la scheda è il **device** USB; con USB Serial è l'host. Due ruoli, a seconda del client di output selezionato:

| Ruolo | Quando | Comportamento |
|---|---|---|
| Canale comandi (predefinito) | Il client di output non è `usb_cdc_device` | Un terminale PC invia comandi ESP3D e G-code, riceve le risposte dirette e una copia di monitoraggio dei broadcast `all_clients` mentre mantiene la porta aperta (DTR). Stesso modello del client `socket_server` telnet. Abilitato con `[ESP935]` (ENABLE / DISABLE al prossimo boot, CLOSE fino al boot o a ENABLE) |
| Collegamento CNC | `[ESP950]USB-CDC` (client di output `usb_cdc_device`) | L'host USB è il lato macchina; stesso contratto del client `usb_serial`: comando di inizializzazione (`$I…`) una volta per connessione, ciclo ping / inattività, stato della connessione, ogni riga G-code accodata (nessuna riga persa dagli observer). Avviato da `ESP3DXStream` qualunque cosa dica `[ESP935]`. L'host deve attivare DTR |

- `isConnected()`: enumerato, non sospeso e con DTR attivato; `canSendData()` = avviato e connesso.
- Task FreeRTOS proprio (`readData()`: tracciamento della sessione, attende fino a 10 ms i dati); buffer statico di assemblaggio delle righe (`ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE`, 512 sulle schede da 1.47"), nessuna allocazione nel percorso RX; gli overrun del driver vengono segnalati.
- Autenticazione (quando l'autenticazione seriale non è disabilitata): gestione di `pwd=` per riga tramite `esp3dCommands.checkCommandChannelLine()`; `logout()` per `[ESP500]LOGOUT`.
- Regole di build (`cmake/sanity_check.cmake`): solo ESP32-S2 / S3; la scheda deve essere abilitata esplicitamente (`BOARD_USB_CDC_DEVICE_SUPPORTED`, connettore USB sui GPIO19/20 nativi con quei pin liberi); in esclusiva con `USB_SERIAL_SERVICE` (host e device condividono un controller OTG). Oggi solo le due schede da 1.47" lo attivano (`sdkconfig.usb_cdc_device`).

Descrizione completa: [usb_cdc_device.md](usb_cdc_device.md). Driver: vedi anche [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md), "Native USB Device".

### `ESP3DSocketClient` — `main/modules/socket_client/`

Trasporto client TCP WiFi (stile Telnet). Implementa un task RX auto-riparante che esegue loop `connect()` / `recv()` / `send()` non bloccanti senza orchestrazione esterna. Protegge dalla chiamata prematura di `getaddrinfo()` (percorso veloce `inet_aton()` per gli indirizzi IP semplici). Applica un budget di riprova EAGAIN di 5 s sul TX WiFi congestionato e un timeout di inattività di 30 s.

File principali:
- `main/modules/socket_client/esp3d_socket_client.h` — classe `ESP3DSocketClient`
- `main/modules/socket_client/esp3d_socket_client.cpp` — task RX + macchina a stati

### `ESP3DSocketServer` — `main/modules/socket_server/`

Trasporto server TCP WiFi. Accetta fino a due client in ingresso simultanei in stile telnet. Esegue un'autenticazione facoltativa per sessione (`ESP3D_AUTHENTICATION_FEATURE`). Instrada le risposte unicast (per fd del socket) e i messaggi broadcast tra i client connessi.

File principali:
- `main/modules/socket_server/esp3d_socket_server.h` — `ESP3DSocketServer` + `ESP3DSocketInfos`
- `main/modules/socket_server/esp3d_socket_server.cpp` — loop di accept + dispatch RX/TX

### `ESP3DWebsocketClient` — `main/modules/websocket_client/`

Trasporto client WebSocket (WS/WSS) WiFi. Realizzato sul componente vendored `components/esp_websocket_client/` (RFC 6455). Supporta un sottoprocollo binario `webui-v3` per la compatibilità con FluidNC. Disaccoppia il contesto della callback eventi IDF dal task RX mediante una coda di chunk FreeRTOS (`WsChunk`, 128 byte per slot, profondità 24).

File principali:
- `main/modules/websocket_client/esp3d_websocket_client.h` — classe `ESP3DWebsocketClient`
- `main/modules/websocket_client/esp3d_websocket_client.cpp` — gestore eventi + task RX
- `components/esp_websocket_client/esp_websocket_client.c` — trasporto WS vendored

### `ESP3DRenderingClient` — `main/modules/rendering/`

Sink interno al processo. Riceve i messaggi da `esp3dCommands` e li consegna direttamente a `esp3dGcodeHandler.processCommand()` tramite un task FreeRTOS che esegue il polling a intervalli di 10 ms. Nessun endpoint esterno — usato per instradare localmente i comandi GCode distribuiti sulla pulsantiera stessa.

File principali:
- `main/modules/rendering/esp3d_rendering_client.h` — classe `ESP3DRenderingClient`
- `main/modules/rendering/esp3d_rendering_client.cpp` — task FreeRTOS + dispatch

---

## Riferimenti

### Documentazione dell'architettura

- `docs/architecture/connection_management.md` — sequenza di inizializzazione condivisa, codici di stato `"U"/"T"/"C"/"?"/"A"` e modello di connessione trasversale ai trasporti
- `docs/architecture/gcode_host_architecture.md` — integrazione dell'host GCode e sequenza di comandi di inizializzazione consumata da tutti i trasporti
- `docs/architecture/gcode_host_streaming_flow.md` — meccanismo di flow-control e di limite dei comandi in volo, rilevante per il TX da parte dei trasporti

### Vincoli di funzionalità e risorse

- `docs/features/feature_resource_matrix.md` — matrice completa di compatibilità dei trasporti, modello SKU WiFi/CNC, rendicontazione dei ticket di risorse
- `docs/guides/esp32_memory_constraints.md` — frammentazione dell'heap, budget RAM WiFi vs BT, regole di allocazione

### File sorgente principali

| File | Ruolo |
|---|---|
| `main/core/includes/esp3d_client.h` | classe base `ESP3DClient` — code a doppio deque, ciclo di vita dei messaggi |
| `main/core/includes/esp3d_commands.h` | `ESP3DCommands` — instrada i messaggi ricevuti verso gli handler |
| `main/core/includes/esp3d_settings.h` | `ESP3DSettings` — letture NVS in `begin()` |
| `main/modules/values/esp3d_values.h` | `ESP3DValues` — osservabili `connection_status` / `server_status` |
| `cmake/sanity_check.cmake` | Applicazione dell'esclusione reciproca in fase di build |

## Moduli correlati

- [rendering](rendering.md)
- [usb_cdc_device](usb_cdc_device.md)


## Documenti di progettazione (repository)

- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
