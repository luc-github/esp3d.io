---
title: "tools_communication_clients"
---

# tools_communication_clients

## Introduzione

Il modulo `tools_communication_clients` fornisce **strumenti di sviluppo lato PC** per testare, debbugare e convalidare i trasporti di comunicazione del firmware della pulsantiera CNC Pibot. Ogni strumento replica uno dei canali di trasporto del firmware, permettendo a uno sviluppatore di riprodurre le sequenze di protocollo esatte che la pulsantiera utilizza, senza necessità di una seconda pulsantiera o macchina CNC fisica.

Gli strumenti si trovano nell'albero delle directory `tools/` e sono **script Python standalone** che vengono eseguiti su qualsiasi desktop/portatile. Non sono compilati nel firmware; interagiscono con la pulsantiera o con un controller CNC via USB, Bluetooth, Telnet (TCP) o WebSocket a seconda dello strumento.

> **Modulo firmware correlato:** [Communication_Transports](Communication_Transports.md) — le implementazioni embedded che questi strumenti mettono alla prova.

---

## Panoramica dell'architettura

```mermaid
graph TB
    subgraph PC ["Workstation di sviluppo (strumenti Python)"]
        direction TB
        SB["serial_bridge.py\nSerialBridge\n(relè bidirezionale)"]
        BLE["fluidnc_ble.py\nFluidNcBle\n(client BLE GATT)"]
        BTS["fluidnc_bt.py\nFluidNcBt\n(client BT SPP)"]
        GBT["grblhal_bt.py\nGrblHalBt\n(client BT SPP)"]
        SER["fluidnc_serial.py\nFluidNcSerial\n(client UART)"]
        TEL["grblhal_telnet.py\nGrblHalTelnet\n(client TCP/Telnet)"]
        WST["ws_transfer_test.py\nWebSocket V1\n(tester di trasferimento file)"]
    end

    subgraph FW ["Firmware pulsantiera (ESP32)"]
        direction TB
        ESER["ESP3DSerialClient\nserial/"]
        EBLE["ESP3DBTBleClient\nbt_ble/"]
        EBTS["ESP3DBTSerialClient\nbt_serial/"]
        ESCK["ESP3DSocketClient\nsocket_client/"]
        EWSC["ESP3DWebsocketClient\nwebsocket_client/"]
    end

    subgraph CNC ["Controller CNC"]
        FNC["FluidNC / grblHAL"]
    end

    SB  <-->|"UART (due porte)"| ESER
    SER <-->|"UART"| ESER
    BLE <-->|"BLE GATT FFF0"| EBLE
    BTS <-->|"Porta COM BT SPP"| EBTS
    GBT <-->|"Porta COM BT SPP"| EBTS
    TEL <-->|"TCP :23"| ESCK
    WST <-->|"WebSocket /wsdata\nesp3d-v1"| EWSC

    ESER <-->|"GCode"| FNC
    EBLE <-->|"GCode"| FNC
    EBTS <-->|"GCode"| FNC
    ESCK <-->|"GCode"| FNC
    EWSC <-->|"GCode / file"| FNC
```

Ogni strumento si connette a **un trasporto** e utilizza lo stesso incapsulamento del protocollo usato dal firmware, il che li rende adatti a:

- Validare un trasporto dopo una modifica al codice
- Riprodurre manualmente la sequenza di avvio/inizializzazione della pulsantiera
- Catturare il traffico grezzo per il debug
- Testare il trasferimento di file binari (protocollo WebSocket V1)

---

## Sottomoduli

> **File di documentazione dei sottomoduli generati:**
> - [tools_communication_clients_serial_bridge.md](tools_communication_clients_serial_bridge.md) — Serial Bridge
> - [tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md) — Client Bluetooth (BLE + BT SPP)
> - [tools_communication_clients_websocket.md](tools_communication_clients_websocket.md) — Test di trasferimento WebSocket V1

### 1. Serial Bridge — `tools/bridge/serial_bridge.py`

> **Riferimento dettagliato:** [tools_communication_clients_serial_bridge.md](tools_communication_clients_serial_bridge.md)

Un relay seriale bidirezionale che connette simultaneamente **due** porte seriali (USB/UART) e trasmette i dati tra loro in entrambe le direzioni. Caso d'uso principale: inserire un PC tra la pulsantiera e il controller CNC per osservare o iniettare traffico senza modificare il firmware.

| Classe | Responsabilità |
|---|---|
| `SerialBridge` | Apre due porte `pyserial`, avvia tre thread (Port1→Port2, Port2→Port1, tastiera), elabora i comandi G-code riga per riga |

Funzionalità principali:
- Output della console con codice colore (verde = Port1→Port2, blu = Port2→Port1, giallo = iniezione da tastiera)
- Input interattivo da tastiera con scorciatoie per il cambio di porta (`Ctrl+A`/`B`/`S`, oppure digita `1`/`2`)
- Comandi G-code integrati (`status`, `home`, `unlock`, `reset`)
- Multipiattaforma (Windows `msvcrt`, Unix `select`)

**Avvio rapido:**
```bash
pip install pyserial
python tools/bridge/serial_bridge.py /dev/ttyUSB0 /dev/ttyUSB1
python tools/bridge/serial_bridge.py --list          # enumerate available ports
```

### 2. Client Bluetooth — `tools/bt_client/`

> **Riferimento dettagliato:** [tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md)

Tre terminali GUI in Tkinter che coprono ogni trasporto Bluetooth supportato dal firmware:

| Script | Classe | Protocollo | Firmware di destinazione |
|---|---|---|---|
| `fluidnc_ble.py` | `FluidNcBle` | BLE GATT (servizio `0xFFF0`) | `ESP3DBTBleClient` — FluidNC |
| `fluidnc_bt.py` | `FluidNcBt` | BT Classic SPP (porta COM) | `ESP3DBTSerialClient` — FluidNC |
| `grblhal_bt.py` | `GrblHalBt` | BT Classic SPP (porta COM) | `ESP3DBTSerialClient` — grblHAL |

Tutti e tre condividono lo stesso schema di interfaccia: barra di connessione, log scorrevole (RX/TX/INFO/ERR con codice colore), pulsanti di comando a singolo byte in tempo reale, un campo per l'inserimento manuale di comandi e un invio di hex grezzo.

Il client BLE (`FluidNcBle`) fornisce inoltre:
- Scansione BLE asincrona tramite `bleak`, con ordinamento per RSSI e filtro per UUID di servizio
- Query GATT Device Name per i dispositivi senza nome
- Scritture a chunk sensibili all'MTU (20 byte, valore predefinito BLE)
- Riproduzione sequenziale del flusso di inizializzazione, in linea con il comportamento di avvio della pulsantiera

**Avvio rapido:**
```bash
pip install pyserial bleak
python tools/bt_client/fluidnc_ble.py        # BLE
python tools/bt_client/fluidnc_bt.py COM5    # BT SPP — FluidNC
python tools/bt_client/grblhal_bt.py COM5    # BT SPP — grblHAL
```

---

### 3. Client seriale — `tools/serial_client/fluidnc_serial.py`

Un terminale GUI Tkinter per osservare e replicare la connessione seriale FluidNC della pulsantiera tramite una porta USB/UART. La UART0 della pulsantiera (`GPIO1/GPIO3`) è la stessa porta usata per il flash e appare come un dispositivo COM standard sul PC host.

| Classe | Metodi principali |
|---|---|
| `FluidNcSerial` | `_connect()`, `_recv_loop()`, `_send_raw()`, `_send_text_direct()`, `_send_full_sequence()` |

L'interfaccia ha una struttura identica a quella dei client BT Serial. Fa riferimento a `ESP3DSerialClient` nel firmware.

**Sequenza di inizializzazione replicata** (corrispondente all'avvio della pulsantiera):

| Pulsante | Comando inviato |
|---|---|
| `$I (identify)` | `$I\n` |
| `$Report/Interval=100` | `$Report/Interval=100\n` |
| `$planner_blocks` | `$planner_blocks\n` |
| `$10=3 (full reports)` | `$10=3\n` |

**Comandi a singolo byte in tempo reale:** `?`, `!`, `~`, `0x18` (reset), `0x85` (annullamento jog)

**Avvio rapido:**
```bash
pip install pyserial
python tools/serial_client/fluidnc_serial.py /dev/ttyUSB0 115200
```

---

### 4. Client Telnet — `tools/telnet_client/grblhal_telnet.py`

Un terminale GUI Tkinter che si connette a un controller grblHAL tramite un socket TCP grezzo (porta predefinita 23 — telnet). Esegue lo stesso percorso TCP utilizzato dal firmware quando `SOCKET_CLIENT_SERVICE` è abilitato (`ESP3DSocketClient`).

| Classe | Metodi principali |
|---|---|
| `GrblHalTelnet` | `_connect()`, `_recv_loop()`, `_send_raw()`, `_send_text()`, `_send_hex()` |

**Byte in tempo reale specifici di grblHAL esposti:**

| Pulsante | Byte |
|---|---|
| Report di stato completo | `0x87` |
| Attivazione/disattivazione MPG | `0x8B` |
| Attivazione/disattivazione AR | `0x8C` |
| Ripristino software | `0x18` |
| Mantenimento avanzamento / avvio ciclo / annullamento jog | `!` / `~` / `0x85` |

**Avvio rapido:**
```bash
python tools/telnet_client/grblhal_telnet.py 192.168.1.100 23
python tools/telnet_client/grblhal_telnet.py 192.168.1.100 23 admin   # ESP3D-X with authentication
```

**Server telnet ESP3D-X (a14):** con l'autenticazione abilitata ogni connessione inizia come guest. Compila **Password** (utente o admin, oppure indicarla come terzo argomento) per inviare `[ESP500] pwd=<password>` subito dopo la connessione (mostrato come `pwd=***` nel log), oppure usa il pulsante **Login**; **Logout** invia `[ESP500]LOGOUT` (la connessione resta aperta, si torna a guest).

---

### 5. Test di trasferimento WebSocket — `tools/websocket/ws_transfer_test.py`

> **Riferimento dettagliato:** [tools_communication_clients_websocket.md](tools_communication_clients_websocket.md)

Uno strumento da riga di comando che implementa l'intero livello di trasferimento binario di file del **ESP3D WebSocket Protocol V1** sull'endpoint `/wsdata` (sottoprocollo `esp3d-v1`). Mette alla prova `ESP3DWebsocketClient` e `ESP3DWsDataService`.

| Operazione | Sottocomando CLI | Descrizione |
|---|---|---|
| Verifica del supporto binario | `status` | Invia `SR`, attende `RS` — conferma la capacità V1 |
| Elenca i file | `list <path>` | Invia il comando `[ESP720]`/`[ESP740]`, riceve JSON o testo |
| Caricamento | `upload <local> <remote_dir>` | `SU → US → UP/PU × N → EU → UE` |
| Download | `download <remote_dir> <name>` | `SD → DS → DP/PD × N → ED → DE` |
| Andata e ritorno | `roundtrip <local> <remote_dir>` | Caricamento + download + confronto MD5 |

**Avvio rapido:**
```bash
pip install websockets
python tools/websocket/ws_transfer_test.py --host 192.168.1.100 --port 8282 status
python tools/websocket/ws_transfer_test.py --host 192.168.1.100 --port 8282 list /
python tools/websocket/ws_transfer_test.py --host 192.168.1.100 --port 8282 upload myfile.nc /fs
```

---

## Matrice di confronto degli strumenti

| Strumento | Trasporto | GUI | Firmware di destinazione | Flag di configurazione del firmware |
|---|---|---|---|---|
| `serial_bridge.py` | UART (due porte) | CLI | `ESP3DSerialClient` | Sempre disponibile |
| `fluidnc_serial.py` | UART (porta singola) | Tkinter | `ESP3DSerialClient` | Sempre disponibile |
| `fluidnc_ble.py` | BLE GATT `0xFFF0` | Tkinter | `ESP3DBTBleClient` | `BT_BLE_SERVICE` |
| `fluidnc_bt.py` | BT Classic SPP | Tkinter | `ESP3DBTSerialClient` | `BT_SERIAL_SERVICE` |
| `grblhal_bt.py` | BT Classic SPP | Tkinter | `ESP3DBTSerialClient` | `BT_SERIAL_SERVICE` |
| `grblhal_telnet.py` | TCP (Telnet) | Tkinter | `ESP3DSocketClient` | `SOCKET_CLIENT_SERVICE` |
| `ws_transfer_test.py` | WebSocket `/wsdata` | CLI | `ESP3DWebsocketClient` + `ESP3DWsDataService` | `WS_CLIENT_SERVICE` |

> ⚠️ **Esclusione reciproca:** il file `cmake/sanity_check.cmake` del firmware vieta di abilitare contemporaneamente `SOCKET_CLIENT_SERVICE` e i servizi WebUI/SSDP. Bluetooth (BLE/SPP) e WiFi sono inoltre mutualmente esclusivi sulle schede prive di PSRAM. Consulta [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) prima di selezionare un trasporto.

---

## Sequenze del protocollo

### Inizializzazione all'avvio del firmware (client seriale / BT)

Tutti i client seriali e BT forniscono un pulsante "Full sequence" che riesegue l'handshake G-code di avvio della pulsantiera:

```mermaid
sequenceDiagram
    participant PC as Client di debug (PC)
    participant FW as Firmware della pulsantiera
    participant CNC as Controller CNC

    FW->>CNC: $I
    CNC-->>FW: Stringa di informazioni del firmware
    FW->>CNC: $Report/Interval=100
    FW->>CNC: $planner_blocks
    FW->>CNC: $10=3

    Note over PC,FW: Il client di debug ripete questa stessa sequenza
    PC->>FW: $I\n
    FW->>CNC: (inoltrato)
    CNC-->>FW: Info
    FW-->>PC: RX: riga di informazioni
```

### Sonda binaria WebSocket V1 (SR/RS)

```mermaid
sequenceDiagram
    participant PC as ws_transfer_test.py
    participant ESP as ESP WebSocket Server

    PC->>ESP: Connessione WebSocket /wsdata (esp3d-v1)
    ESP-->>PC: Frame di benvenuto TEXT
    PC->>ESP: Frame BINARY [SR][len=0]
    alt Binario supportato
        ESP-->>PC: Frame BINARY [RS][len>=1][status_byte ...]
        Note right of PC: binary_capable = True
    else Nessun supporto binario / timeout
        Note right of PC: binary_capable = False
    end
```

---

## Dipendenze

| Strumento | Pacchetti Python |
|---|---|
| `serial_bridge.py` | `pyserial` |
| `fluidnc_serial.py` | `pyserial` |
| `fluidnc_bt.py` | `pyserial` |
| `grblhal_bt.py` | `pyserial` |
| `fluidnc_ble.py` | `bleak` |
| `grblhal_telnet.py` | solo stdlib (`socket`, `threading`, `tkinter`) |
| `ws_transfer_test.py` | `websockets` |

Tutti gli strumenti richiedono **Python 3.9+** e sono cross-platform (Windows / Linux / macOS).

---

## Struttura delle directory

```
tools/
├── bridge/
│   └── serial_bridge.py          # Bidirectional serial relay
├── bt_client/
│   ├── fluidnc_ble.py            # BLE GATT debug terminal
│   ├── fluidnc_bt.py             # BT Serial debug terminal (FluidNC)
│   └── grblhal_bt.py             # BT Serial debug terminal (grblHAL)
├── serial_client/
│   └── fluidnc_serial.py         # UART debug terminal (FluidNC)
├── telnet_client/
│   └── grblhal_telnet.py         # TCP/Telnet debug terminal (grblHAL)
└── websocket/
    └── ws_transfer_test.py       # WebSocket V1 file transfer tester
```

## Vedi anche

- [Communication_Transports](Communication_Transports.md) — implementazioni del firmware sottoposte a test da questi strumenti
- [Network_&_Web_Services](Network_and_Web_Services.md) — server WebSocket e servizi HTTP e mDNS
- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) — guida generale della directory `tools/` (da `docs/guides/tools.md`)
- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) — riferimento al protocollo binario WebSocket V1
- [tools_build_scripts](tools_build_scripts.md) — script di automazione della build (modulo fratello)
