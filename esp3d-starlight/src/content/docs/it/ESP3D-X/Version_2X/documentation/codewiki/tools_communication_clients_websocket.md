---
title: "Tools — Client di comunicazione: WebSocket (`tools_communication_clients_websocket`)"
---

# Tools — Client di comunicazione: WebSocket (`tools_communication_clients_websocket`)

## Introduzione

Il modulo `tools_communication_clients_websocket` fornisce uno strumento Python autonomo per lo sviluppo e il test — `tools/websocket/ws_transfer_test.py` — che implementa il protocollo di trasferimento di file binari del **protocollo ESP3D WebSocket V1**. È destinato all'endpoint WebSocket `/wsdata` esposto dal servizio WebSocket dati del firmware ed è l'implementazione di riferimento principale lato host per il caricamento e lo scaricamento binario e per l'individuazione delle capacità del protocollo.

Questo strumento viene utilizzato durante lo sviluppo per convalidare il canale binario WebSocket del firmware, valutare l'integrità dei trasferimenti ed eseguire il debug dell'I/O dei file sia sul filesystem flash interno sia sulla scheda SD, il tutto tramite una connessione TCP Wi-Fi standard verso una pulsantiera in funzione.

> **Confine di ambito:** questo strumento è destinato esclusivamente a `/wsdata` con sottoprocollo `esp3d-v1` (protocollo V1 binario). Il socket WebUI su `/ws` con sottoprocollo `webui-v3` utilizza un formato di stream binario diverso per gli aggiornamenti di stato in tempo reale e non è trattato qui. Consulta [`tools_communication_clients_serial_bridge`](tools_communication_clients_serial_bridge.md) e [`tools_communication_clients_bt_clients`](tools_communication_clients_bt_clients.md) per gli altri strumenti client di comunicazione di questa famiglia.

---

## Panoramica dell'architettura

```mermaid
graph TD
    CLI["Punto di ingresso CLI<br/>(main)"]
    CONN["Connessione WebSocket<br/>ws://host:port/wsdata<br/>subprotocollo: esp3d-v1"]
    PROBE["Rilevamento delle capacità binarie<br/>exchange_sr_rs<br/>SR → RS"]
    TEXT["Canale di testo<br/>ESP720 / ESP740<br/>list_files"]
    BINARY["Canale binario<br/>Protocollo frame V1<br/>upload_file / download_file"]
    ABORT["Gestore di annullamento<br/>abort_transfer<br/>CM(A)"]

    CLI --> CONN
    CONN -->|"Frame TEXT di benvenuto"| PROBE
    PROBE -->|"binary_capable=True"| BINARY
    PROBE -->|"qualunque percorso"| TEXT
    BINARY --> ABORT

    subgraph Commands
        CMD_STATUS["status<br/>run_status"]
        CMD_LIST["list<br/>run_list"]
        CMD_UPLOAD["upload<br/>run_upload"]
        CMD_DOWNLOAD["download<br/>run_download"]
        CMD_ROUNDTRIP["andata e ritorno<br/>run_roundtrip"]
    end

    CLI --> CMD_STATUS
    CLI --> CMD_LIST
    CLI --> CMD_UPLOAD
    CLI --> CMD_DOWNLOAD
    CLI --> CMD_ROUNDTRIP

    CMD_STATUS --> PROBE
    CMD_LIST --> TEXT
    CMD_UPLOAD --> PROBE
    CMD_UPLOAD --> BINARY
    CMD_DOWNLOAD --> PROBE
    CMD_DOWNLOAD --> BINARY
    CMD_ROUNDTRIP --> PROBE
    CMD_ROUNDTRIP --> BINARY
```

---

## Componenti del modulo

### Struttura dei file

```
tools/websocket/
└── ws_transfer_test.py     # Single-file tool — all logic self-contained
```

### Funzioni principali

| Funzione | Ruolo |
|---|---|
| `main` | Parser degli argomenti CLI e dispatcher di comandi |
| `run_status` | Apre WebSocket, esegue il sondaggio SR/RS, riporta le capacità |
| `run_list` | Apre WebSocket, invia comandi di testo ESP720/ESP740, analizza la risposta |
| `run_upload` | Apre WebSocket, facoltativamente esegue il sondaggio, poi carica un file locale |
| `run_download` | Apre WebSocket, facoltativamente esegue il sondaggio, poi scarica un file remoto |
| `run_roundtrip` | Caricamento + scaricamento in un'unica sessione, poi confronto MD5 |
| `upload_file` | Macchina a stati principale del caricamento (SU→US→UP/PU loop→EU→UE) |
| `download_file` | Macchina a stati principale dello scaricamento (SD→DS→DP/PD loop→ED/DE) |
| `abort_transfer` | Invia il comando di interruzione CM(A) per interrompere un trasferimento in corso |
| `exchange_sr_rs` | Invia il frame binario SR, attende la risposta RS, restituisce il dizionario di informazioni analizzato |
| `ensure_binary_file_transfer` | Avvolge `exchange_sr_rs`; genera `WsTransferError` in caso di errore |
| `interpret_rs` | Analizza i campi del payload RS (stato, versione, avanzamento) |
| `make_frame` | Costruisce il frame binario con header di 4 byte + payload |
| `parse_frame` | Decodifica il frame binario in ingresso in (opcode, payload) |
| `recv_binary` | Attende il prossimo messaggio WebSocket binario; salta i frame di testo interlacciati |
| `recv_text_responses` | Raccoglie i frame di testo fino al marcatore finale, al timeout o all'arresto per errore |
| `recv_json_document` | Accumula i frame di testo finché non è composto un JSON valido |
| `list_files` | Invia il comando ESP720/ESP740; gestisce la risposta JSON o di testo precedente |

---

## Riferimento del protocollo

### Livello di trasporto

Lo strumento si connette usando la libreria Python [`websockets`](https://pypi.org/project/websockets/):

| Parametro | Valore |
|---|---|
| URL | `ws://<host>:<port>/wsdata` |
| Sottoprotocollo | `esp3d-v1` |
| Primo frame | Messaggio di benvenuto TEXT dal server |
| Frame successivi | Binario (protocollo V1) o TEXT (risposte ai comandi ESP) |

### Formato del frame binario

Ogni messaggio binario (in entrambe le direzioni) è un header fisso di 4 byte seguito da un payload facoltativo:

```
┌──────────────┬──────────────────────┬─────────────────────┐
│  Opcode[2B]  │  Payload Length[2B]  │  Payload[N bytes]   │
│  ASCII chars │  Little-Endian u16   │  (protocol-specific)│
└──────────────┴──────────────────────┴─────────────────────┘
```

- **Opcode**: 2 caratteri ASCII (ad es., `SR`, `US`, `DP`)
- **Payload Length**: uint16 little-endian — numero di byte nel payload
- **Payload**: 0 a N byte, il formato dipende dall'opcode

### Tabella degli opcode

| Opcode | Direzione | Significato |
|---|---|---|
| `SR` | Client → Server | Richiesta di stato (probe) |
| `RS` | Server → Client | Risposta di stato |
| `SU` | Client → Server | Avvio upload |
| `US` | Server → Client | ACK di avvio upload |
| `UP` | Client → Server | Pacchetto di upload |
| `PU` | Server → Client | ACK del pacchetto di upload |
| `EU` | Client → Server | Fine upload |
| `UE` | Server → Client | ACK di fine upload |
| `SD` | Client → Server | Avvio download |
| `DS` | Server → Client | ACK di avvio download |
| `DP` | Server → Client | Pacchetto di download |
| `PD` | Client → Server | ACK del pacchetto di download |
| `ED` | Server → Client | Fine download |
| `DE` | Client → Server | ACK di fine download |
| `NK` | Client → Server | ACK negativo (richiesta di ritrasmissione) |
| `CM` | Client → Server | Comando (ad es., `A` = abort) |

### Valori dei byte di stato

Il primo byte della maggior parte dei payload ACK è un indicatore di stato:

| Byte | ASCII | Significato |
|---|---|---|
| `O` (0x4F) | OK | Operazione accettata / riuscita |
| `E` (0x45) | ERROR | Errore generale di I/O o di percorso |
| `B` (0x42) | BUSY | Un altro trasferimento è già in corso |
| `A` (0x41) | ABORT | Il trasferimento è stato interrotto |
| `U` (0x55) | UPLOAD | Il server è attualmente in un trasferimento di upload |
| `D` (0x44) | DLOAD | Il server è attualmente in un trasferimento di download |
| `L` (0x4C) | LOGIN | Login richiesto: autenticazione abilitata e il socket non è autenticato (a14, `S_LOGIN`) |

### Dimensione dei pacchetti

I pacchetti di upload contengono esattamente `PACKET_SIZE = 1024` byte di dati per frame `UP` (l'ultimo pacchetto può essere più corto). Questa costante deve corrispondere a `ESP3D_WS_TRANSFER_PACKET_SIZE` sul lato firmware.

---

## Diagrammi del flusso di dati

### (1) Handshake di connessione

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as Firmware ESP32<br/>/wsdata handler

    Tool->>ESP: Aggiornamento WebSocket (HTTP GET /wsdata, Sec-WebSocket-Protocol: esp3d-v1)
    ESP-->>Tool: 101 Switching Protocols
    ESP-->>Tool: TEXT "Welcome to ESP3D..." (frame di benvenuto)
    opt --pwd PASSWORD (a14)
        Tool->>ESP: TEXT "[ESP500] json=yes pwd=<password>"
        ESP-->>Tool: JSON {"status":"ok","data":"user" o "admin"}
    end
    Note over Tool: Handshake completato - connessione pronta
```

**Autenticazione (a14):** con l'autenticazione abilitata sull'ESP ogni socket `/wsdata` inizia come guest. `open_session()` legge il messaggio di benvenuto e, quando viene indicato `--pwd` (password utente o admin), invia `[ESP500] json=yes pwd=<password>` (qualsiasi comando ESP con un `pwd=` valido autentica il socket; `[ESP500]` viene usato perché risponde al livello risultante). Una password errata interrompe lo strumento con `ERROR: Login failed`. Senza `--pwd`, a `SR` risponde `RS` `L`: `status` riporta **LOGIN REQUIRED** (un rifiuto, non l'assenza del supporto V1), e upload / download / roundtrip si interrompono con un errore esplicito. Esempi: `python ws_transfer_test.py --host 192.168.1.100 --port 80 --pwd admin status`.

### (2) Sonda delle capacità binarie (SR → RS)

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as Firmware ESP32

    Tool->>ESP: BINARY [SR] (make_frame SR, payload vuoto)
    alt RS arriva entro binary_timeout (predefinito 3s)
        ESP-->>Tool: BINARY [RS] payload[0]=status_byte, payload[1]=protocol_version
        Note over Tool: interpret_rs → binary_capable=True
    else Timeout
        Note over Tool: interpret_rs → binary_capable=False, timeout=True
    end
```

Il payload `RS` quando lo stato è `OK`:
```
Byte 0    : status byte (S_OK = 'O')
Byte 1    : protocol version (1 = V1)
```

Quando lo stato è `UPLOAD` o `DLOAD` (è in corso un trasferimento riprendibile), il payload RS contiene dati di avanzamento estesi:
```
Byte 0    : status byte (S_UPLOAD or S_DLOAD)
Bytes 1-4 : total bytes (uint32 LE)
Bytes 5-8 : done bytes (uint32 LE)
Bytes 9-12: last packet ID (uint32 LE)
```

### (3) Flusso di upload dei file

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as Firmware ESP32

    Tool->>ESP: [SU] path_len + path + name_len + name + file_size(u32 LE)
    ESP-->>Tool: [US] status=OK
    Note over Tool: Inizio lettura del file locale in blocchi di 1024 byte

    loop Per ogni blocco di 1024 byte
        Tool->>ESP: [UP] packet_id(u32 LE) + data(≤1024 B)
        ESP-->>Tool: [PU] status=OK + ack_packet_id(u32 LE)
    end

    Tool->>ESP: [EU] (nessun payload)
    ESP-->>Tool: [UE] status=OK

    Note over Tool: Caricamento completato
```

**Struttura del payload SU:**
```
Byte 0       : len(path)
Bytes 1..N   : path (UTF-8)
Byte N+1     : len(filename)
Bytes N+2..M : filename (UTF-8)
Bytes M+1..  : file_size (uint32 little-endian)
```

### (4) Flusso di download dei file

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as Firmware ESP32

    Tool->>ESP: [SD] path_len + path + name_len + name
    ESP-->>Tool: [DS] status=OK + file_size(u32 LE)

    loop Fino alla ricezione di ED
        ESP-->>Tool: [DP] packet_id(u32 LE) + data(≤1024 B)
        alt Pacchetto in sequenza
            Tool->>ESP: [PD] status=OK + packet_id(u32 LE)
        else Fuori sequenza
            Tool->>ESP: [NK] expected_packet_id(u32 LE)
            Note over ESP: Ritrasmissione dall'ID atteso
        end
    end

    ESP-->>Tool: [ED] (fine del file)
    Tool->>ESP: [DE] status=OK

    Note over Tool: Download completato, file scritto su disco
```

### (5) Flusso del test roundtrip

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as Firmware ESP32

    Note over Tool: Unica sessione WebSocket per entrambe le trasmissioni

    Tool->>ESP: Sonda SR
    ESP-->>Tool: RS (con supporto binario)

    Note over Tool: Fase 1 - Caricamento
    Tool->>ESP: Pacchetti SU + UP + EU
    ESP-->>Tool: ACK US + PU + UE

    Note over Tool: Fase 2 - Scaricamento
    Tool->>ESP: ACK SD + PD + DE
    ESP-->>Tool: Pacchetti DS + DP + ED

    Note over Tool: MD5(originale) == MD5(ricevuto)?
```

### (6) Flusso dell'elenco dei file (canale di testo)

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as Firmware ESP32

    Note over Tool: Nessuna sonda binaria SR/RS - percorso solo testo

    alt Percorso SD (inizia con /sd)
        Tool->>ESP: TEXT "[ESP740]/sd/gcodes json=yes\n"
    else Percorso flash
        Tool->>ESP: TEXT "[ESP720]/ json=yes\n"
    end

    ESP-->>Tool: TEXT (uno o più frame contenenti JSON)
    Note over Tool: recv_json_document assembla i frame fino a ottenere JSON valido
    Note over Tool: print_listing_from_json genera l'output

    alt --text flag (modalità precedente)
        Tool->>ESP: TEXT "[ESP720]/ \n"
        ESP-->>Tool: Righe TEXT (D:/dir  F:/file size)
        ESP-->>Tool: TEXT "Totale:... Disponibile:..."
        ESP-->>Tool: TEXT "ok"
    end
```

---

## Diagramma d'interazione dei componenti

```mermaid
graph LR
    subgraph Host ["Host (macchina sviluppatore)"]
        CLI["ws_transfer_test.py<br/>Tool CLI"]
        PY["Python asyncio +<br/>libreria websockets"]
    end

    subgraph ESP32 ["Firmware pulsantiera ESP32"]
        WS_SRV["Servizio dati WebSocket<br/>esp3d_ws_data_service.h<br/>endpoint /wsdata"]
        WS_CLIENT["Modulo client WebSocket<br/>esp3d_websocket_client.h<br/>(in uscita - non usato qui)"]
        HTTP["Servizio HTTP<br/>esp3d_http_service.h"]
        FLASH["Filesystem flash<br/>esp3d_flash.h"]
        SD["Scheda SD<br/>esp3d_sd.h"]
        GCODE["Host GCode<br/>esp3d_gcode_host_service.h"]
    end

    CLI -->|"ws://host:port/wsdata"| PY
    PY <-->|"Frame WebSocket<br/>Protocollo binario V1"| WS_SRV
    WS_SRV <--> FLASH
    WS_SRV <--> SD
    HTTP <--> FLASH
    HTTP <--> SD
    WS_CLIENT -->|"connessione CNC in uscita"| GCODE
```

> **Nota:** questo strumento si connette al **server WebSocket** del firmware (`esp3d_ws_data_service`). Il **client WebSocket** separato (`esp3d_websocket_client`) è un trasporto in uscita usato dalla pulsantiera per connettersi a un controller CNC e non è correlato a questo strumento. Vedi [`websocket_client`](websocket_client.md) per il client in uscita lato firmware e [`Network_&_Web_Services`](Network_and_Web_Services.md) per l'architettura completa lato server.

---

## Gestione degli errori

### `WsTransferError`

Una classe di eccezione tipizzata che racchiude tutti i fallimenti a livello di protocollo previsti. Il wrapper `_run_async()` la intercetta ed esce con codice `1` dopo aver stampato su `stderr`. Questo separa i rifiuti puliti del protocollo (percorso errato, file mancante, server occupato) dagli errori inattesi di Python o della rete.

### Motivi di fallimento ACK

| Stato | Significato | Rilevato in |
|---|---|---|
| `E` ERROR | File mancante, percorso non valido o errore I/O | risposte SU, SD, UP, EU |
| `B` BUSY | Un altro trasferimento è già in corso | risposte SU, SD |
| `A` ABORT | Il trasferimento è stato interrotto | risposte SU, SD |
| Opcode non corrispondente | Ricevuto un opcode di risposta inatteso | Qualsiasi passaggio ACK |
| Payload vuoto | Il frame ACK è arrivato senza byte di stato | Qualsiasi passaggio ACK |
| Packet ID non corrispondente | L'ESP ha confermato un packet ID diverso da quello inviato | loop UP/PU |
| Frame troppo corto | Header del frame inferiore a 4 byte | `parse_frame` |

### Interruzioni per errori nelle risposte di testo

L'helper `recv_text_responses` riconosce queste stringhe provenienti dall'ESP come condizioni di errore terminali (dopo di esse non è previsto un `ok` finale):

- `No SD` — scheda SD mancante o non montata
- `SD busy` — scheda SD in uso da parte di un'altra operazione
- `Flash not available` / `Flash partition not mounted`
- `Cannot open :` (corrispondenza del prefisso)
- `Path incorrect` / `Path inccorrect` (variante con errore di battitura del firmware gestita anch'essa)

---

## Riferimento CLI

### Installazione

```bash
pip install websockets
```

### Opzioni globali

| Opzione | Predefinito | Descrizione |
|---|---|---|
| `--host` | `192.168.1.100` | Indirizzo IP della pulsantiera ESP32 |
| `--port` | `8282` | Porta WebSocket |
| `--binary-timeout` | `3.0` | Secondi di attesa per la risposta binaria SR→RS |
| `--skip-binary-check` | false | Salta la sonda SR/RS prima di upload/download/roundtrip |

### Comandi

#### `status` — Sonda delle capacità binarie

```bash
python ws_transfer_test.py --host 192.168.1.100 --port 8282 status
python ws_transfer_test.py --host 192.168.1.100 --port 8282 --binary-timeout 5 status
```

Esegue la verifica in due passaggi:
1. Upgrade WebSocket a `/wsdata` con sottoprocollo `esp3d-v1` — verifica che l'endpoint dati sia presente e che il server accetti il sottoprocollo
2. Sonda binaria SR → RS — conferma che il server risponda al protocollo binario V1

#### `list` — Elenco della directory

```bash
# Flash root — json=yes by default (structured, fast)
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list /
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list /fs   # alias for /

# SD card subdirectory
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list /sd/gcodes

# Print the raw JSON document instead of formatted output
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list / --raw-json

# Legacy line-by-line text mode (no json=yes)
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list / --text
```

Usa `[ESP720]` per i percorsi di flash e `[ESP740]` per i percorsi SD. `/fs` viene normalizzato in `/` per la compatibilità con ESP720.

#### `upload` — Caricamento file

```bash
python ws_transfer_test.py --host 192.168.1.100 --port 8282 upload myfile.txt /fs
python ws_transfer_test.py --host 192.168.1.100 --port 8282 --skip-binary-check upload myfile.txt /fs
```

Esegue prima la sonda SR/RS (a meno di `--skip-binary-check`), poi trasmette il file in pacchetti di 1024 byte con conferma per singolo pacchetto.

#### `download` — Scaricamento file

```bash
# Save as ./test.txt in the current directory (default)
python ws_transfer_test.py --host 192.168.1.100 --port 8282 download /fs test.txt

# Save to an explicit local path
python ws_transfer_test.py --host 192.168.1.100 --port 8282 download /fs test.txt ./received.txt
```

Esegue prima la sonda SR/RS (a meno di `--skip-binary-check`), trasmette i pacchetti con ACK per singolo pacchetto e invia NAK per qualsiasi pacchetto fuori sequenza.

#### `roundtrip` — Test di integrità

```bash
python ws_transfer_test.py --host 192.168.1.100 --port 8282 roundtrip myfile.txt /fs
```

In un'unica sessione WebSocket: carica il file, lo riscarica in un file temporaneo `.received`, calcola l'MD5 di entrambi i file, stampa l'esito positivo o negativo e rimuove il file temporaneo in caso di successo. Esce con codice `1` in caso di mancata corrispondenza dell'MD5.

---

## Flusso del processo: macchine a stati interne

### Macchina a stati di caricamento

```mermaid
stateDiagram-v2
    [*] --> Connecting
    Connecting --> Probing : WebSocket aperto + benvenuto ricevuto
    Probing --> SendingSU : SR→RS OK (o controllo saltato)
    Probing --> Failed : RS non ricevuto / errore
    SendingSU --> WaitingUS : Trama SU inviata
    WaitingUS --> SendingPackets : US OK
    WaitingUS --> Failed : US ERROR / BUSY / ABORT
    SendingPackets --> WaitingPU : Pacchetto UP inviato
    WaitingPU --> SendingPackets : PU OK (altri dati)
    WaitingPU --> SendingEU : PU OK (ultimo pacchetto)
    WaitingPU --> Failed : PU ERROR / ID non corrispondente
    SendingEU --> WaitingUE : Trama EU inviata
    WaitingUE --> Done : UE OK
    WaitingUE --> Failed : ERRORE UE
    Done --> [*]
    Failed --> [*]
```

### Macchina a stati di download

```mermaid
stateDiagram-v2
    [*] --> Connecting
    Connecting --> Probing : WebSocket aperto + messaggio di benvenuto ricevuto
    Probing --> SendingSD : SR→RS OK (o controllo saltato)
    Probing --> Failed : RS non ricevuto / errore
    SendingSD --> WaitingDS : Frame SD inviato
    WaitingDS --> ReceivingPackets : DS OK (file_size noto)
    WaitingDS --> Failed : DS ERROR / BUSY / ABORT
    ReceivingPackets --> CheckSequence : Pacchetto DP ricevuto
    CheckSequence --> SendingPD : In sequenza → scrittura del chunk + invio ACK
    CheckSequence --> SendingNAK : Fuori sequenza
    SendingNAK --> ReceivingPackets : NAK inviato → in attesa di ritrasmissione
    SendingPD --> ReceivingPackets : altri pacchetti attesi
    ReceivingPackets --> SendingDE : ED fine file ricevuto
    SendingDE --> Done : DE inviato
    Done --> [*]
    Failed --> [*]
```

---

## Dipendenze

### Esterne (Python)

| Pacchetto | Scopo |
|---|---|
| `websockets` | Client WebSocket asincrono (`pip install websockets`) |
| `asyncio` | Runtime di coroutine per tutte le operazioni di I/O asincrone |
| `argparse` | Analisi degli argomenti della CLI |
| `hashlib` | Calcolo del checksum MD5 per il confronto di andata e ritorno |
| `struct` | Pacchettizzazione/depacchettizzazione binaria delle intestazioni dei frame e dei campi del payload |
| `json` | Analisi degli elenchi di directory JSON di ESP720/ESP740 |
| `os`, `sys` | I/O su file, utilità per i percorsi e codici di uscita dei processi |

### Controparti lato firmware

| Componente del firmware | Documentazione | Relazione |
|---|---|---|
| `esp3d_ws_data_service.h` | [`websocket_server`](websocket_server.md) | L'endpoint server `/wsdata` a cui questo strumento si connette |
| `esp3d_websocket_client.h` | [`websocket_client`](websocket_client.md) | Trasporto WS in uscita per CNC — separato, non testato qui |
| `esp3d_flash.h` | [`Storage_&_Configuration`](Storage_and_Configuration.md) | Filesystem flash accessibile lato server durante upload/download |
| `esp3d_sd.h` | [`Storage_&_Configuration`](Storage_and_Configuration.md) | Scheda SD accessibile lato server durante upload/download |
| `esp3d_ws_service.h` | [`Network_&_Web_Services`](Network_and_Web_Services.md) | Infrastruttura sottostante del server WebSocket |

---

## Moduli correlati

| Modulo | Documentazione | Note |
|---|---|---|
| Bridge seriale | [`tools_communication_clients_serial_bridge`](tools_communication_clients_serial_bridge.md) | Bridge host ↔ seriale per il debug UART |
| Client BT | [`tools_communication_clients_bt_clients`](tools_communication_clients_bt_clients.md) | Client di test Bluetooth BLE/SPP |
| Simulatore di firmware | [`tools_firmware_simulator`](tools_firmware_simulator.md) | Firmware CNC simulato per test offline |
| Server WebSocket | [`Network_&_Web_Services`](Network_and_Web_Services.md) | Server WS del firmware (`/wsdata`, `/ws`) |
| Client WebSocket | [`websocket_client`](websocket_client.md) | Trasporto WS in uscita lato firmware verso CNC |
| Trasporti di comunicazione | [`Communication_Transports`](Communication_Transports.md) | Panoramica di tutti i moduli di trasporto del firmware |

---

## Note sull'utilizzo

### Convenzioni sui percorsi

| Percorso | Argomento del percorso dello strumento | Comando ESP utilizzato |
|---|---|---|
| Radice del flash | `/` o `/fs` | `ESP720` con percorso `/` |
| Sottodirectory del flash | `/subdir` | `ESP720` con percorso `/subdir` |
| Radice SD | `/sd` | `ESP740` con percorso `/sd` |
| Sottodirectory SD | `/sd/gcodes` | `ESP740` con percorso `/sd/gcodes` |

> `/fs` viene normalizzato automaticamente in `/` negli elenchi flash di `ESP720`, in linea con la convenzione della radice VFS del firmware.

### Frame di testo interlacciati

Il firmware può inviare frame TEXT non richiesti (aggiornamenti di stato, righe di log) in qualsiasi momento durante un trasferimento binario. L'helper `recv_binary` salta e stampa questi frame in modo trasparente, così non corrompono mai la macchina a stati del protocollo binario.

### Timeout della probe binaria

Il valore predefinito `--binary-timeout` di 3 secondi è volutamente breve. Se il server esegue una build senza data handler abilitato, il frame RS non arriverà mai e un timeout lungo bloccherebbe lo strumento. Aumentalo a 5–10 secondi solo quando esegui il debug di condizioni di rete lente o congestionate.

### Dipendenza dal flag di build

La capacità di trasferimento binario `/wsdata` è presente solo nelle build del firmware in cui il servizio dati WebSocket è compilato. Consulta `docs/features/feature_resource_matrix.md` e le opzioni `CMakeLists.txt` del progetto per confermare che la build di destinazione includa questo servizio prima di eseguire i comandi di upload o download.
