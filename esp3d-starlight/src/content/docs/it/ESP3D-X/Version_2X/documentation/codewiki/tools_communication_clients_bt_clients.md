---
title: "Strumenti client di debug Bluetooth (`tools/bt_client/`)"
---

# Strumenti client di debug Bluetooth (`tools/bt_client/`)

## Introduzione

Il modulo `tools_communication_clients_bt_clients` fornisce tre **strumenti GUI desktop lato sviluppatore** leggeri per testare e eseguire il debug dei trasporti Bluetooth della pulsantiera direttamente da un PC host. Ogni strumento replica una specifica combinazione firmware CNC × tecnologia di trasporto, consentendo agli sviluppatori di simulare la connessione della pulsantiera, ispezionare il traffico grezzo e riprodurre sequenze di inizializzazione specifiche del firmware, senza flashare né ricompilare il firmware della pulsantiera.

| File dello strumento | Trasporto | Firmware di destinazione | Dipendenza |
|---|---|---|---|
| `fluidnc_ble.py` | BLE (GATT) | FluidNC | `bleak` |
| `fluidnc_bt.py` | BT Classic SPP | FluidNC | `pyserial` |
| `grblhal_bt.py` | BT Classic SPP | grblHAL | `pyserial` |

Tutti e tre gli strumenti condividono uno stesso pattern di progetto: una **GUI Tkinter** sul thread principale, un **thread di ricezione in background** (oppure un thread dedicato del loop asyncio per BLE) e logging del terminale con codice colore.

> **Ambito** — si tratta esclusivamente di strumenti di sviluppo lato host. Non vengono eseguiti sull'ESP32. Per le implementazioni del trasporto sul dispositivo consulta [`tools_communication_clients.md`](tools_communication_clients.md) e i moduli firmware documentati in [`Communication_Transports.md`](Communication_Transports.md).

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph "Host PC - tools/bt_client/"
        BLE["fluidnc_ble.py\nFluidNcBle"]
        BTF["fluidnc_bt.py\nFluidNcBt"]
        BTG["grblhal_bt.py\nGrblHalBt"]
    end

    subgraph "Libreria di trasporto"
        BLEAK["bleak\nClient GATT BLE"]
        PYSERIAL_F["pyserial\nPorta seriale"]
        PYSERIAL_G["pyserial\nPorta seriale"]
    end

    subgraph "Radio / Sistema operativo"
        BT_RADIO["Radio Bluetooth\n(annuncio BLE + GATT)"]
        COM_PORT["Porta COM del sistema operativo\n(accoppiamento BT Classic SPP)"]
    end

    subgraph "Firmware pulsantiera - ESP32"
        BLE_FW["esp3d_bt_ble_client\nBLE GATT server\nservizio 0xFFF0"]
        SPP_FW["esp3d_bt_serial_client\nSPP server"]
    end

    BLE   --> BLEAK      --> BT_RADIO --> BLE_FW
    BTF   --> PYSERIAL_F --> COM_PORT  --> SPP_FW
    BTG   --> PYSERIAL_G --> COM_PORT  --> SPP_FW
```

### Principi di progettazione condivisi da tutti e tre gli strumenti

- **GUI Tkinter a finestra singola** — nessun framework UI esterno richiesto; funziona ovunque sia installato Python 3.
- **I/O non bloccante** — il lavoro di ricezione viene eseguito in un thread daemon (strumenti SPP) o in un thread dedicato con event loop asyncio (strumento BLE); il thread principale di Tkinter non viene mai bloccato.
- **Log con codice colore** — TX in ciano, RX in verde, grigio tenue per le righe di log interne della pulsantiera che iniziano con `[`, informazioni in giallo, errori in rosso.
- **Voci con timestamp** — ogni riga di log è preceduta da `HH:MM:SS`.
- **Precompilazione da CLI** — tutti gli strumenti accettano argomenti posizionali opzionali per precompilare i campi di connessione, così da poter essere avviati direttamente con una configurazione nota.
- **Controllo delle dipendenze graduale** — i pacchetti Python mancanti vengono rilevati al momento dell'importazione e mostrati in una finestra di dialogo nativa prima dell'uscita; nessun traceback poco chiaro per l'utente.

---

## Componenti del modulo

### 1. `FluidNcBle` — client GATT BLE per FluidNC (`fluidnc_ble.py`)

#### Scopo
Si connette al trasporto BLE della pulsantiera (`ESP3DBTBleClient`) ed esegue l'intero flusso di avvio di FluidNC tramite BLE. Utile per verificare la consegna delle notifiche GATT, la suddivisione in chunk con write senza risposta e la scoperta dei servizi da un PC.

#### Mappa dei servizi e delle caratteristiche BLE

```mermaid
graph LR
    subgraph "Servizio GATT 0xFFF0"
        RX["Caratteristica RX 0xFFF1\nNotify - da CNC a PC"]
        TX["Caratteristica TX 0xFFF2\nWrite - da PC a CNC"]
    end
    PC["Host PC\nFluidNcBle"] -- "write_gatt_char\nnessuna risposta, chunk da 20 byte" --> TX
    RX -- "Callback di notify BLE\n_on_notify" --> PC
```

| UUID | Direzione | Proprietà GATT | Descrizione |
|---|---|---|---|
| `0000fff0-0000-1000-8000-00805f9b34fb` | — | Primary Service | Servizio BLE di FluidNC |
| `0000fff1-0000-1000-8000-00805f9b34fb` | CNC → PC | Notify | RX — la pulsantiera invia le risposte CNC |
| `0000fff2-0000-1000-8000-00805f9b34fb` | PC → CNC | Write (no-resp) | TX — l'host invia G-code / comandi |
| `00002a00-0000-1000-8000-00805f9b34fb` | solo scansione | Read | Generic Access / Device Name (risoluzione del nome durante la scansione) |

#### Modello di thread

```mermaid
sequenceDiagram
    participant UI as Thread principale di Tkinter
    participant BLE as Thread del loop asyncio BLE
    participant Radio as Radio BLE / Pulsantiera

    UI->>BLE: _schedule(coro) tramite run_coroutine_threadsafe
    BLE->>Radio: BleakClient.connect()
    Radio-->>BLE: connesso
    BLE->>Radio: start_notify(RX_CHAR_UUID, _on_notify)
    BLE->>UI: root.after(0, _on_connected, addr)

    Radio-->>BLE: notifica (dati CNC)
    BLE->>UI: root.after(0, _log, "RX: ...", tag)

    UI->>BLE: _schedule(_do_write(data))
    BLE->>Radio: write_gatt_char(TX_CHAR_UUID, chunk 0-20 bytes)
    BLE->>Radio: write_gatt_char(TX_CHAR_UUID, chunk 20-40 bytes)
```

- Il loop asyncio BLE viene eseguito permanentemente in un thread daemon (`_ble_thread`), avviato una volta alla costruzione.
- Tutte le coroutine BLE vengono sottomesse dal thread dell'interfaccia tramite `_schedule()` → `asyncio.run_coroutine_threadsafe`.
- Tutti gli aggiornamenti dell'interfaccia dal thread BLE usano `root.after(0, …)` per tornare in modo sicuro al thread Tkinter.

#### Frammentazione delle scritture in base all'MTU
La scrittura BLE senza risposta è limitata dal valore MTU ATT negoziato. `FluidNcBle` usa un **valore predefinito conservativo di 20 byte** (il payload minimo garantito dalla specifica BLE) e suddivide ogni scrittura:

```python
mtu = 20  # safe BLE default
for i in range(0, len(data), mtu):
    chunk = data[i: i + mtu]
    await self._client.write_gatt_char(TX_CHAR_UUID, chunk, response=False)
```

#### Flusso di scansione BLE

```mermaid
flowchart TD
    A[L'utente fa clic su Scan] --> B["BleakScanner.discover\nreturn_adv=True - 8 s timeout"]
    B --> C{Dispositivi\nsenza nome?}
    C -- Sì --> D["_query_device_name\nbreve connessione GATT\nlettura 0x2A00 - 3 s di timeout per dispositivo"]
    D --> E[Unisci i nomi risolti]
    C -- No --> E
    E --> F["Ordinamento:\n1. servizio 0xFFF0 contrassegnato con una stella\n2. RSSI decrescente"]
    F --> G["Popola la Combobox\nPreseleziona il primo dispositivo con stella"]
```

#### Metodi principali

| Metodo | Descrizione |
|---|---|
| `_start_scan` / `_do_scan` | Scansione BLE passiva+attiva, risoluzione del nome, filtro dei servizi |
| `_query_device_name` | Si connette brevemente e legge il GATT Device Name (0x2A00) per i dispositivi senza nome |
| `_toggle_connect` / `_do_connect` | Connessione con `disconnected_callback`; avvia la notify sulla char RX |
| `_do_disconnect` | Disconnessione graduale; azzera il riferimento `_client` |
| `_on_notify` | Gestore delle notifiche BLE; accumula i byte in `_rx_buf` e li invia quando incontra `\n` |
| `_do_write` | Scrittura asincrona con frammentazione in chunk MTU da 20 byte |
| `_send_raw` | Invia `bytes` già costruiti (usato per i comandi a singolo byte in tempo reale) |
| `_send_text_direct` | Invia un comando di testo UTF-8 con nome, aggiungendo `\n` |
| `_send_text` | Legge il campo di inserimento del comando e lo invia come testo + `\n` |
| `_send_full_sequence` | Riesegue `INIT_COMMANDS` in un thread daemon con intervalli di 300 ms |
| `_send_hex` | Analizza i token esadecimali separati da spazi e chiama `_send_raw` |

---

### 2. `FluidNcBt` — client SPP BT Classic per FluidNC (`fluidnc_bt.py`)

#### Scopo
Si connette al trasporto seriale BT della pulsantiera (`ESP3DBTSerialClient`) tramite la porta COM del sistema operativo creata quando un dispositivo SPP Bluetooth Classic viene associato. Riproduce la sequenza di avvio della pulsantiera per validare l'handshake completo di FluidNC su SPP.

#### Modello di threading

```mermaid
sequenceDiagram
    participant UI as Thread principale Tkinter
    participant RX as daemon recv_thread
    participant Port as serial.Serial

    UI->>Port: serial.Serial(port, baud, timeout=1)
    UI->>RX: threading.Thread(_recv_loop).start()

    loop Ciclo di ricezione
        RX->>Port: ser.read(256) bloccante con timeout di 1 s
        Port-->>RX: byte dalla pulsantiera
        RX->>UI: root.after(0, _log, "RX: ...", tag)
    end

    UI->>Port: ser.write(data) - thread dell'interfaccia, piccola scrittura non bloccante
```

- `_recv_loop` viene eseguito in un thread daemon; legge fino a 256 byte alla volta, bufferizza per righe su `\n` e distribuisce alla UI tramite `root.after`.
- Tutte le scritture sono sincrone sul thread della UI. Le scritture seriali sono piccole (singole righe di comando) e non bloccano in modo percepibile la UI.

#### Sequenza di inizializzazione FluidNC
Il strumento replica la sequenza esatta di comandi inviata dalla pulsantiera all'avvio:

| Ordine | Comando | Scopo |
|---|---|---|
| 1 | `$I` | Identifica le informazioni sulla build del firmware |
| 2 | `$Report/Interval=100` | Imposta l'intervallo di report automatico a 100 ms |
| 3 | `$planner_blocks` | Interroga la dimensione del buffer del planner |
| 4 | `$10=3` | Abilita i report di stato completi |

Il pulsante **▶ Full sequence** le esegue con intervalli di 200 ms tra i comandi in un thread daemon, per evitare di bloccare la UI.

#### Metodi principali

| Metodo | Descrizione |
|---|---|
| `_refresh_ports` | Elenca le porte seriali disponibili tramite `serial.tools.list_ports` |
| `_connect` | Apre `serial.Serial`, avvia il thread `_recv_loop` |
| `_disconnect` | Ferma il loop di ricezione, chiude la porta, azzera lo stato della UI |
| `_recv_loop` | Thread daemon: legge, bufferizza per righe, distribuisce alla UI |
| `_send_raw` | Scrive byte grezzi (usato per i comandi in tempo reale a singolo byte) |
| `_send_text_direct` | Scrive un comando di testo UTF-8 denominato + `\n` |
| `_send_text` | Legge il campo di immissione del comando, lo invia come testo + `\n` |
| `_send_hex` | Analizza i token esadecimali separati da spazi, chiama `_send_raw` |
| `_send_full_sequence` | Riproduce `INIT_COMMANDS` in un thread daemon con intervalli di 200 ms |

---

### 3. `GrblHalBt` — client SPP BT Classic per grblHAL (`grblhal_bt.py`)

#### Scopo
Si connette al trasporto seriale BT della pulsantiera quando la pulsantiera ha come destinazione il firmware **grblHAL**. grblHAL usa comandi in tempo reale a singolo byte aggiuntivi rispetto all'insieme standard di grbl, in particolare i toggle delle modalità MPG e Auto-Report. Questo strumento espone direttamente quei comandi specifici di grblHAL tramite pulsanti dedicati.

#### Insieme di comandi in tempo reale di grblHAL

| Etichetta del pulsante | Valore del byte | Significato in grblHAL |
|---|---|---|
| `0x87 — Status report all` | `\x87` | Report di stato esteso (tutti i campi) |
| `0x8B — MPG toggle` | `\x8B` | Alterna la modalità MPG (Manual Pulse Generator) |
| `0x8C — AR toggle` | `\x8C` | Alterna la modalità Auto-Report |
| `0x18 — Soft reset` | `\x18` | Soft reset (uguale a grbl standard) |
| `! — Feed hold` | `!` | Feed hold |
| `~ — Cycle start` | `~` | Avvio del ciclo / ripresa |
| `0x85 — Jog cancel` | `\x85` | Annulla il jog |
| `? — Status query` | `?` | Query di stato inline |

> **Nota:** `0x8B` (toggle MPG) è particolarmente importante per i flussi di lavoro con la pulsantiera. grblHAL richiede che il token MPG venga rivendicato prima di accettare comandi jog da una pulsantiera esterna. Questo pulsante consente agli sviluppatori di confermare l'handshake del token senza una pulsantiera fisica presente.

#### Modello di threading
Identico a `FluidNcBt`: un thread daemon di ricezione legge dalla porta seriale e distribuisce le righe al thread della UI tramite `root.after`. Tutte le scritture sono sincrone sul thread della UI.

#### Metodi principali

| Metodo | Descrizione |
|---|---|
| `_refresh_ports` | Elenca le porte COM tramite `serial.tools.list_ports` |
| `_connect` / `_disconnect` | Apre/chiude `serial.Serial`, gestisce il thread di ricezione |
| `_recv_loop` | Thread daemon: legge, bufferizza per righe, distribuisce (tutto il RX visualizzato in lime — nessuna distinzione di log attenuato) |
| `_send_raw` | Scrive byte grezzi con riga di log in formato esadecimale |
| `_send_text` | Legge il campo di immissione, lo invia come testo UTF-8 + `\n` |
| `_send_hex` | Analizza i token esadecimali separati da spazi, chiama `_send_raw` |

---

## Confronto delle funzionalità tra gli strumenti

| Funzionalità | `fluidnc_ble.py` | `fluidnc_bt.py` | `grblhal_bt.py` |
|---|:---:|:---:|:---:|
| GUI Tkinter | ✓ | ✓ | ✓ |
| Log con timestamp colorato | ✓ | ✓ | ✓ |
| Inserimento manuale di comandi di testo | ✓ | ✓ | ✓ |
| Invio di byte esadecimali | ✓ | ✓ | ✓ |
| Comandi in tempo reale a singolo byte | ✓ | ✓ | ✓ |
| Pulsante per cancellare il log | ✓ | ✓ | ✓ |
| Precaricamento di argomenti CLI | ✓ | ✓ | ✓ |
| Finestra per dipendenze mancanti | ✓ | ✓ | ✓ |
| Scanner di dispositivi BLE (RSSI + filtro di servizio) | ✓ | — | — |
| Risoluzione del nome del dispositivo GATT (0x2A00) | ✓ | — | — |
| Thread dell'event loop asyncio | ✓ | — | — |
| Divisione della scrittura in chunk di 20 byte in base all'MTU | ✓ | — | — |
| Sottoscrizione notify sulla caratteristica RX | ✓ | — | — |
| Enumerazione delle porte COM | — | ✓ | ✓ |
| Selettore di baud rate (9600–921600) | — | ✓ | ✓ |
| Riproduzione della sequenza di inizializzazione FluidNC | ✓ | ✓ | — |
| Stile di log attenuato per le righe `[…]` della pulsantiera | ✓ | ✓ | — |
| Pulsanti di toggle MPG / AR di grblHAL | — | — | ✓ |

---

## Diagrammi del flusso di dati

### Client BLE (`fluidnc_ble.py`)

```mermaid
sequenceDiagram
    participant User
    participant UI as Interfaccia Tkinter
    participant BLE as Thread asyncio BLE
    participant Pendant as Server GATT BLE pulsantiera ESP32

    User->>UI: Clic su Scan
    UI->>BLE: _schedule(_do_scan)
    BLE->>Pendant: BleakScanner.discover 8 s
    Pendant-->>BLE: Annuncio - servizio 0xFFF0
    BLE->>UI: _on_scan_done - Dispositivo con asterisco preselezionato nella Combobox

    User->>UI: Clic su Connect
    UI->>BLE: _schedule(_do_connect(addr))
    BLE->>Pendant: BleakClient.connect()
    Pendant-->>BLE: Connesso
    BLE->>Pendant: start_notify(0xFFF1, _on_notify)
    BLE->>UI: _on_connected - stato "Connected" lime

    User->>UI: Clic su "? Status query"
    UI->>BLE: _schedule(_do_write(b"?"))
    BLE->>Pendant: write_gatt_char(0xFFF2, b"?")
    Pendant-->>BLE: notify(0xFFF1, b"<Idle|MPos:...>\n")
    BLE->>UI: root.after(0, _log, "RX: <Idle|...>", "rx")
    UI->>User: Riga verde lime nel log
```

### Client SPP (`fluidnc_bt.py` / `grblhal_bt.py`)

```mermaid
sequenceDiagram
    participant User
    participant UI as Interfaccia Tkinter
    participant RX as recv_thread
    participant Port as serial.Serial
    participant Pendant as ESP32 Pendant BT SPP Server

    User->>UI: Fai clic su Connect - COM5 a 115200
    UI->>Port: serial.Serial("COM5", 115200, timeout=1)
    UI->>RX: Avvia il daemon recv_thread

    loop Ciclo di ricezione
        RX->>Port: ser.read(256)
        Port-->>RX: byte dalla pulsantiera
        RX->>UI: root.after(0, _log, "RX: ...", tag)
    end

    User->>UI: Fai clic su "! Feed hold"
    UI->>Port: ser.write(b"!")
    UI->>UI: _log("TX: [! Feed hold]  bytes: 21", "tx")

    User->>UI: Fai clic su Full sequence
    UI->>UI: avvia thread daemon
    loop INIT_COMMANDS con intervallo di 200 ms
        UI->>Port: ser.write("$I\n")
        UI->>Port: ser.write("$Report/Interval=100\n")
        UI->>Port: ser.write("$planner_blocks\n")
        UI->>Port: ser.write("$10=3\n")
    end
```

---

## Controparti del trasporto firmware

Questi strumenti desktop esercitano i moduli firmware corrispondenti sul dispositivo:

| Strumento desktop | Modulo firmware | Percorso sorgente |
|---|---|---|
| `fluidnc_ble.py` | `ESP3DBTBleClient` | `main/modules/bt_ble/esp3d_bt_ble_client.cpp` |
| `fluidnc_bt.py` | `ESP3DBTSerialClient` | `main/modules/bt_serial/esp3d_bt_serial_client.cpp` |
| `grblhal_bt.py` | `ESP3DBTSerialClient` | `main/modules/bt_serial/esp3d_bt_serial_client.cpp` |

Il server GATT BLE lato firmware registra lo stesso servizio (`0xFFF0`) e le stesse caratteristiche (`0xFFF1` notify, `0xFFF2` write) a cui si connette `fluidnc_ble.py`. Il server SPP esposto da `ESP3DBTSerialClient` è quello con cui il sistema operativo si associa e che presenta come porta COM a `fluidnc_bt.py` e `grblhal_bt.py`.

Vedi [`bluetooth_ble.md`](bluetooth_ble.md) e [`bluetooth_serial.md`](bluetooth_serial.md) per il ciclo di vita sul dispositivo, i dettagli dei task FreeRTOS e la macchina a stati della connessione.

> **Promemoria sui vincoli di build** — Bluetooth e WiFi si escludono a vicenda su questa scheda (senza PSRAM). Una build della pulsantiera con un trasporto BT attivo avrà il WiFi disabilitato. Vedi `cmake/sanity_check.cmake` e la matrice risorse/funzionalità nella documentazione del progetto.

---

## Dipendenze e installazione

```mermaid
graph LR
    BLE_TOOL["fluidnc_ble.py"] --> BLEAK["bleak\npip install bleak"]
    BT_TOOL1["fluidnc_bt.py"] --> PYSERIAL["pyserial\npip install pyserial"]
    BT_TOOL2["grblhal_bt.py"] --> PYSERIAL
    BLEAK --> TKINTER["tkinter\nlibreria standard Python - nessuna installazione necessaria"]
    PYSERIAL --> TKINTER
```

| Strumento | Comando di installazione | Python minimo |
|---|---|---|
| `fluidnc_ble.py` | `pip install bleak` | 3.8 |
| `fluidnc_bt.py` | `pip install pyserial` | 3.6 |
| `grblhal_bt.py` | `pip install pyserial` | 3.6 |

`tkinter` fa parte della libreria standard di Python. Su Debian/Ubuntu Linux potrebbe essere necessario un pacchetto separato: `sudo apt install python3-tk`.

---

## Utilizzo

### `fluidnc_ble.py`

```bash
# Interactive — open GUI, scan for devices manually
python tools/bt_client/fluidnc_ble.py

# Pre-seed with a known MAC address (skips the scan step)
python tools/bt_client/fluidnc_ble.py AA:BB:CC:DD:EE:FF

# Pre-seed with a device label as shown in the scan combobox
python tools/bt_client/fluidnc_ble.py "FluidNC BLE  [AA:BB:CC:DD:EE:FF]"
```

**Flusso di lavoro tipico:**
1. Fai clic su **Scan**: raccoglie gli annunci BLE per 8 s e risolve i nomi tramite GATT per i dispositivi senza nome.
2. I dispositivi che pubblicano il servizio `0xFFF0` sono contrassegnati con **★** e ordinati in cima; seleziona uno.
3. Fai clic su **Connect**: si sottoscrive alle notifiche su `0xFFF1` (caratteristica RX).
4. Usa **Real-time commands** per il controllo istantaneo a singolo byte (`?`, `!`, `~`, reset soft, annullamento jog).
5. Usa i singoli pulsanti **Init sequence** oppure **▶ Full sequence** per rieseguire la sequenza di avvio della pulsantiera.
6. Digita G-code arbitrari o comandi `$` nel campo **Command** e premi Invio o **Send**.
7. Usa il campo **Hex** per l'iniezione di byte grezzi (ad es. `18` per il reset soft `\x18`).

### `fluidnc_bt.py`

```bash
# Interactive
python tools/bt_client/fluidnc_bt.py

# Pre-seed COM port only (baud defaults to 115200)
python tools/bt_client/fluidnc_bt.py COM5

# Pre-seed COM port and baud rate
python tools/bt_client/fluidnc_bt.py COM5 115200
```

**Nota sulla piattaforma:** su Windows, associa la pulsantiera tramite *Bluetooth & devices → Add device*. Dopo l'associazione, una nuova porta COM appare in Device Manager sotto *Ports (COM & LPT)*. Su Linux/macOS, usa lo stack BlueZ (`rfcomm bind`) o l'API D-Bus di BlueZ per creare un dispositivo `/dev/rfcomm*` e selezionarlo nel menu a discesa.

### `grblhal_bt.py`

```bash
# Interactive
python tools/bt_client/grblhal_bt.py

# Pre-seed COM port
python tools/bt_client/grblhal_bt.py COM5

# Pre-seed COM port and baud rate
python tools/bt_client/grblhal_bt.py COM5 115200
```

**Flusso di lavoro del token MPG di grblHAL:**
1. Connettiti alla porta COM SPP della pulsantiera.
2. Fai clic su **0x8B — MPG toggle** per richiedere il token della pulsantiera MPG.
3. Il firmware risponde con un report di stato che conferma che la modalità MPG è attiva.
4. Invia comandi di jog oppure usa `?` per interrogare lo stato.
5. Fai di nuovo clic su **0x8B** per rilasciare il token al termine.

---

## Schema dei colori del log

Tutti e tre gli strumenti usano la stessa convenzione di colori:

| Colore | Tag | Significato |
|---|---|---|
| Ciano | `tx` | Dati inviati dal PC alla pulsantiera |
| Verde lime | `rx` | Risposte del firmware CNC ricevute dalla pulsantiera |
| Grigio scuro `#606060` | `rx_log` | Righe di log interne della pulsantiera che iniziano con `[` — solo strumenti FluidNC |
| Giallo | `info` | Eventi di connessione, risultati della scansione, intestazioni di sequenza |
| Rosso | `err` | Errori, perdita di connessione, input non valido |

---

## Documentazione correlata

- [`tools_communication_clients.md`](tools_communication_clients.md) — modulo principale; panoramica di tutti gli strumenti client di comunicazione
- [`tools_communication_clients_serial_bridge.md`](tools_communication_clients_serial_bridge.md) — `tools/bridge/serial_bridge.py`
- [`bluetooth_ble.md`](bluetooth_ble.md) — modulo firmware `ESP3DBTBleClient` sul dispositivo (ciclo di vita del server GATT, task FreeRTOS)
- [`bluetooth_serial.md`](bluetooth_serial.md) — modulo firmware `ESP3DBTSerialClient` sul dispositivo (ciclo di vita del server SPP, callback GAP/SPP)
- [`Communication_Transports.md`](Communication_Transports.md) — panoramica di tutti i moduli di trasporto
- [`tools_firmware_simulator.md`](tools_firmware_simulator.md) — simulatore di firmware CNC lato PC (seriale, strumento complementare)
