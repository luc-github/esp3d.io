---
title: "Strumento Serial Bridge"
---

# Strumento Serial Bridge

**Serial Bridge** è uno strumento di sviluppo e debug lato PC che crea un canale dati trasparente e bidirezionale tra due porte seriali/USB. Il suo caso d'uso principale è collegare simultaneamente due dispositivi FluidNC (o firmware CNC compatibili), permettendo agli ingegneri di osservare, relayare e iniettare traffico G-code durante i test di integrazione senza dover distribuire modifiche al firmware.

È uno dei diversi strumenti client di comunicazione presenti nel progetto; consulta [tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md) per gli equivalenti Bluetooth e [tools_communication_clients_websocket.md](tools_communication_clients_websocket.md) per i test basati su WebSocket.

---

## Indice

1. [Scopo del modulo](#1-scopo-del-modulo)
2. [Panoramica dell'architettura](#2-panoramica-dellarchitettura)
3. [Riferimento dei componenti](#3-riferimento-dei-componenti)
4. [Modello di threading](#4-modello-di-threading)
5. [Flusso dei dati](#5-flusso-dei-dati)
6. [Input da tastiera ed elaborazione dei comandi](#6-input-da-tastiera-ed-elaborazione-dei-comandi)
7. [Configurazione e CLI](#7-configurazione-e-cli)
8. [Considerazioni sulla piattaforma](#8-considerazioni-sulla-piattaforma)
9. [Impostazioni della linea seriale](#9-impostazioni-della-linea-seriale)
10. [Esempi di utilizzo](#10-esempi-di-utilizzo)
11. [Relazione con il firmware](#11-relazione-con-il-firmware)

---

## 1. Scopo del modulo

| Aspetto | Dettaglio |
|---|---|
| **File** | `tools/bridge/serial_bridge.py` |
| **Linguaggio** | Python 3 |
| **Dipendenza esterna** | `pyserial` |
| **Uso principale** | Relay bidirezionale tra due porte seriali collegate a CNC su un PC di sviluppo |
| **Uso secondario** | Iniezione manuale di G-code in un dispositivo attivo senza un emulatore di terminale separato |

Lo strumento è intenzionalmente uno script autonomo, senza dipendenze dal sistema di build del firmware. Viene invocato direttamente da uno sviluppatore durante il bring-up dell'hardware, i test di integrazione o il debug del protocollo.

---

## 2. Panoramica dell'architettura

```mermaid
graph TB
    subgraph PC["PC sviluppatore"]
        subgraph Bridge["Processo SerialBridge"]
            KB["Thread di input tastiera"]
            T1["Thread Bridge\nPort1 → Port2"]
            T2["Thread Bridge\nPort2 → Port1"]

            Q1["queue1to2"]
            Q2["queue2to1"]
            QK1["keyboard_queue_port1"]
            QK2["keyboard_queue_port2"]

            KB -->|"target=1"| QK1
            KB -->|"target=2"| QK2
            T1 --- Q1
            T1 --- QK1
            T2 --- Q2
            T2 --- QK2
        end

        S1["ser1\n(pyserial)"]
        S2["ser\n(pyserial)"]

        T1 -->|"lettura / scrittura"| S1
        T1 -->|"scrittura"| S2
        T2 -->|"lettura / scrittura"| S2
        T2 -->|"scrittura"| S1
    end

    subgraph HW1["Dispositivo A (ad es. FluidNC)"]
        UART1["USB-Serial\n(CH340 / CP210x...)"]
    end
    subgraph HW2["Dispositivo B (ad es. pulsantiera)"]
        UART2["USB-Serial\n(CH340 / CP210x...)"]
    end

    S1 <-->|"Cavo USB"| UART1
    S2 <-->|"Cavo USB"| UART2
```

Il bridge esegue tre thread concorrenti all'interno di un singolo processo Python. Tutta la coordinazione tra i thread usa oggetti `queue.Queue` — nessuno stato mutabile condiviso viene accessibile senza la sincronizzazione implicita della coda.

---

## 3. Riferimento dei componenti

### Classe `SerialBridge`

Orchestratore centrale. Istanziato una volta da `main()` e guidato da `start()`.

| Membro | Tipo | Scopo |
|---|---|---|
| `port1_name` / `port2_name` | `str` | Identificatori di porta del sistema operativo (`COM3`, `/dev/ttyUSB0`, ...) |
| `baudrate` | `int` | Baud rate applicato a entrambe le porte (predefinito `115200`) |
| `timeout` | `float` | Timeout per ogni lettura, in secondi (predefinito `0.1`) |
| `keyboard_input` | `bool` | Se avviare il thread della tastiera |
| `running` | `bool` | Flag di arresto condiviso; impostarlo su `False` per terminare correttamente tutti i thread |
| `ser1` / `ser2` | `serial.Serial` | Handle pyserial per le due porte |
| `queue1to2` / `queue2to1` | `Queue` | Trasportano i dati tra i thread del bridge |
| `keyboard_queue_port1` / `keyboard_queue_port2` | `Queue` | Comandi digitati dall'utente, instradati alla porta appropriata |
| `target_port` | `int` (1 o 2) | Quale porta riceve i comandi iniettati dalla tastiera |
| `command_history` | `list[str]` | Accumula i comandi inviati per consultazione durante la sessione |

#### Metodi principali

| Metodo | Responsabilità |
|---|---|
| `connect()` | Apre entrambe le porte seriali in 8N1, senza controllo di flusso. Restituisce `False` in caso di errore. |
| `disconnect()` | Chiude entrambe le porte; è sicuro chiamarla anche in uno stato di connessione parziale. |
| `bridge_data(source, dest, ..., keyboard_queue)` | Ciclo principale di un thread del bridge; legge da `source`, scrive su `dest` e svuota la coda tastiera corrispondente. |
| `keyboard_input_thread()` | Legge l'input dell'utente e lo inoltra a `process_command()`. Implementazione cross-platform. |
| `process_command(command)` | Instrada le parole chiave speciali (`help`, `exit`, `switch`, `status`, `home`, `unlock`, `reset`) o passa il testo grezzo a `send_command()`. |
| `send_command(command, target_port)` | Aggiunge `\n`, codifica in byte UTF-8 e inserisce il risultato nella coda tastiera appropriata. |
| `start()` | Avvia i thread e resta in blocco finché `running` non diventa `False`. |

---

### Funzione `main()`

Punto di ingresso. Analizza gli argomenti da riga di comando usando `argparse`, mostra un banner di configurazione e chiama `bridge.start()`.

```mermaid
flowchart LR
    A([python serial_bridge.py]) --> B{"--list or\nno ports given?"}
    B -->|"--list"| C[list_serial_ports\nand exit 0]
    B -->|"nessuna porta"| D[list_serial_ports\nand exit 1]
    B -->|"porte specificate"| E[Print banner\nInstantiate SerialBridge]
    E --> F[bridge.start]
    F --> G([Il processo termina])
```

---

### Helper `list_serial_ports()`

Usa `serial.tools.list_ports.comports()` per enumerare le porte disponibili e stampare nome del dispositivo, descrizione, produttore e numero seriale. Restituisce una `list[str]` di percorsi dei dispositivi.

---

## 4. Modello di threading

```mermaid
sequenceDiagram
    participant M as thread principale
    participant T1 as Thread: Porta1→Porta2
    participant T2 as Thread: Porta2→Porta1
    participant KB as Thread: tastiera

    M->>T1: start() [daemon=True]
    M->>T2: start() [daemon=True]
    M->>KB: start() [daemon=True]
    M->>M: loop di sleep durante l'esecuzione

    loop In esecuzione
        T1->>T1: legge ser1 (in_waiting)
        T1->>T1: analizza riga per riga
        T1->>T1: scrive su ser2
        T1->>T1: svuotare keyboard_queue_port1 → ser1

        T2->>T2: leggere ser2 (in_waiting)
        T2->>T2: analizzare riga per riga
        T2->>T2: scrivere su ser1
        T2->>T2: svuotare keyboard_queue_port2 → ser2

        KB->>KB: leggere stdin
        KB->>KB: process_command()
        KB-->>T1: keyboard_queue_port1.put(cmd)
        KB-->>T2: keyboard_queue_port2.put(cmd)
    end

    M->>M: KeyboardInterrupt / running=False
    M->>M: disconnect()
```

Tutti e tre i thread sono thread daemon. Se il thread principale termina per qualsiasi motivo (ad es. un'eccezione non gestita), il sistema operativo chiude automaticamente i thread daemon — non è necessario chiamare esplicitamente `join()`.

---

## 5. Flusso dei dati

### Relay porta-porta

```mermaid
flowchart TD
    A["ser1.read(in_waiting)"] --> B["Estendi il buffer bytearray"]
    B --> C{"'\\n' in buffer?"}
    C -->|sì| D["Estrai la riga completa"]
    D --> E["ser2.write(line)"]
    E --> F["ser2.flush()"]
    F --> G["Decodifica e stampa\n[Port1→Port2]"]
    G --> C
    C -->|no| H{"buffer > 100 byte?"}
    H -->|sì| I["ser2.write(buffer)\nsvuota il buffer"]
    H -->|no| J["sleep 1 ms\niterazione successiva"]
    I --> J
```

> **Nota sul design — buffering riga per riga.** FluidNC risponde e invia G-code riga per riga (terminato con LF). Il bridge accumula i byte finché non trova un newline prima di inoltrare, il che mantiene coerente l'output del log. Il controllo di overflow da 100 byte impedisce al buffer di crescere senza limite se un dispositivo invia una riga molto lunga priva di newline finale.

### Iniezione da tastiera

```mermaid
flowchart LR
    KB["thread tastiera"] -->|"put(bytes)"| KQ["keyboard_queue_portN"]
    BT["bridge_data loop\n(source=portN)"] -->|"get_nowait()"| KQ
    BT --> W["source.write(cmd)\nsource.flush()"]
    W --> LOG["print [Tastiera→PortN]"]
```

I comandi da tastiera vengono sempre scritti sulla porta **sorgente** del thread che possiede quella coda della tastiera, mantenendo la direzionalità non ambigua.

---

## 6. Input da tastiera ed elaborazione dei comandi

### Modello di selezione della porta

```mermaid
stateDiagram-v2
    [*] --> Port1 : destinazione predefinita
    Port1 --> Port2 : digita '2' / porta2 / Ctrl+B / Ctrl+S / commuta
    Port2 --> Port1 : digita '1' / porta1 / Ctrl+A / Ctrl+S / commuta
```

### Smistamento dei comandi integrati

| Input | Invia al dispositivo | Nota |
|---|---|---|
| `status` | `?` + `\n` | Richiesta di stato in tempo reale FluidNC/grbl |
| `home` | `$H` + `\n` | Ciclo di homing |
| `unlock` | `$X` + `\n` | Sblocco dell'allarme |
| `reset` | `0x18` (Ctrl+X) | Soft reset — nessun newline aggiunto |
| `switch` / `1` / `2` | — | Modifica solo `target_port` |
| `help` | — | Stampa il riferimento dei comandi su stdout |
| `exit` | — | Imposta `running = False` |
| *(qualsiasi altro)* | testo grezzo + `\n` | Inoltrato come comando G-code |

### Gestione della tastiera multipiattaforma

```mermaid
flowchart TD
    A{Piattaforma?}
    A -->|win32| B["msvcrt.kbhit()\nmsvcrt.getch()"]
    A -->|Unix/Mac| C["select.select(stdin)\nstdin.readline()"]
    B --> D["Carattere per carattere\nAccumulazione della riga\nScorciatoie Ctrl+A / Ctrl+B / Ctrl+S"]
    C --> E["Riga per riga\nreadline completo (timeout select di 100 ms)"]
    D --> F[process_command]
    E --> F
```

Il percorso Windows accumula i caratteri manualmente per supportare il rilevamento dei tasti Ctrl e la gestione del backspace. Il percorso Unix usa `select` con un timeout di 100 ms per un approccio readline più semplice. Di conseguenza, su Unix tutto il passaggio tra porte deve essere eseguito con comandi di testo (`1`, `2`, `switch`) invece che con scorciatoie Ctrl.

---

## 7. Configurazione e CLI

### Argomenti

| Argomento | Predefinito | Descrizione |
|---|---|---|
| `port1` | *(obbligatorio)* | Percorso della prima porta seriale |
| `port2` | *(obbligatorio)* | Percorso della seconda porta seriale |
| `-b` / `--baudrate` | `115200` | Baud rate (deve corrispondere all'impostazione del firmware del dispositivo) |
| `-t` / `--timeout` | `0.1` | Timeout di lettura in secondi |
| `--no-keyboard` | `False` | Disabilita il thread di input della tastiera; modalità relay pura |
| `--list` | `False` | Elenca le porte disponibili ed esce |

### Dipendenza

```bash
pip install pyserial
```

Nessun'altra dipendenza di runtime oltre alla libreria standard di Python.

---

## 8. Considerazioni sulla piattaforma

| Funzionalità | Windows | Linux / macOS |
|---|---|---|
| Cattura dei caratteri dalla tastiera | `msvcrt.kbhit()` + `msvcrt.getch()` | `select.select([sys.stdin], ...)` + `readline()` |
| Scorciatoie Ctrl+tasto | `Ctrl+A` (Port1), `Ctrl+B` (Port2), `Ctrl+S` (switch) | Non supportato; usa i comandi di testo `1`, `2`, `switch` |
| Formato del percorso della porta | `COM3`, `COM10`, ... | `/dev/ttyUSB0`, `/dev/ttyACM0`, ... |
| Modalità raw del terminale | Non richiesta | Non richiesta |

---

## 9. Impostazioni della linea seriale

Entrambe le porte vengono aperte con impostazioni fisse identiche, corrispondenti al valore predefinito della UART di FluidNC / ESP32:

| Parametro | Valore |
|---|---|
| Dimensione del byte | 8 bit |
| Parità | Nessuna |
| Bit di stop | 1 |
| Controllo di flusso XON/XOFF | Disabilitato |
| Controllo di flusso RTS/CTS | Disabilitato |
| Controllo di flusso DTR/DSR | Disabilitato |

Queste impostazioni corrispondono al trasporto seriale lato firmware configurato in `main/modules/serial/esp3d_serial_config.h`. Il baud rate è l'unico campo che potrebbe richiedere una modifica tramite `-b` per corrispondere a una configurazione del firmware non predefinita.

---

## 10. Esempi di utilizzo

### Elenco delle porte disponibili

```bash
python tools/bridge/serial_bridge.py --list
```

### Bridge di base (Linux)

```bash
python tools/bridge/serial_bridge.py /dev/ttyUSB0 /dev/ttyUSB1
```

### Bridge di base (Windows)

```bash
python tools/bridge/serial_bridge.py COM3 COM4
```

### Baud rate personalizzato

```bash
python tools/bridge/serial_bridge.py /dev/ttyUSB0 /dev/ttyUSB1 -b 250000
```

### Bridge silenzioso — senza tastiera, adatto al piping in script

```bash
python tools/bridge/serial_bridge.py COM3 COM4 --no-keyboard
```

### Sessione interattiva — flusso di lavoro tipico

```
╔════════════════════════════════════════════╗
║   FluidNC Serial Bridge - Bidirectional    ║
╚════════════════════════════════════════════╝

✓ Connected to /dev/ttyUSB0
✓ Connected to /dev/ttyUSB1
Bridge active!

G-code [Port1]> status          <- sends '?' to Port1
[Port1→Port2] <Idle|MPos:0.000,0.000,0.000|FS:0,0>

G-code [Port1]> 2               <- switch target to Port2
   -> Switched to Port2 (/dev/ttyUSB1)

G-code [Port2]> $I              <- send info request to Port2
[Port2→Port1] [VER:3.7.8 FluidNC]

G-code [Port2]> exit
✓ Serial bridge closed.
```

---

## 11. Relazione con il firmware

Il bridge seriale opera interamente sul lato PC — non ha alcuna dipendenza di build dal firmware ESP-IDF. Il suo ruolo nel flusso di sviluppo è:

```mermaid
graph LR
    subgraph Firmware["Firmware ESP32 (dispositivo)"]
        SC["ESP3DSerialClient\nmain/modules/serial/\nesp3d_serial_client.cpp"]
    end

    subgraph PC["PC sviluppatore"]
        SB["serial_bridge.py\n(this module)"]
        SIM["fw_simulator.py\n(tools_firmware_simulator)"]
        BT["fluidnc_bt.py / fluidnc_ble.py\n(tools_communication_clients_bt_clients)"]
    end

    SC <-->|"USB / UART"| SB
    SB <-->|"loopback / seconda porta"| SIM
    SC <-->|"Bluetooth SPP/BLE"| BT
```

- **`ESP3DSerialClient`** (`main/modules/serial/esp3d_serial_client.cpp`) — l'omologo embedded che possiede la UART sull'ESP32 ed esegue `esp3d_serial_rx_task` nel proprio task FreeRTOS. Il bridge si connette a questo dispositivo tramite USB.
- **`fw_simulator.py`** ([tools_firmware_simulator.md](tools_firmware_simulator.md)) — può essere usato come secondo endpoint del bridge al posto di un dispositivo fisico, consentendo test di integrazione completamente virtuali con risposte simulate di FluidNC, grbl o altri firmware.
- **Client BT** ([tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md)) — client di trasporto alternativi quando si testa tramite Bluetooth SPP (`fluidnc_bt.py`, `grblhal_bt.py`) o BLE (`fluidnc_ble.py`) invece della UART.
- **Test WebSocket** ([tools_communication_clients_websocket.md](tools_communication_clients_websocket.md)) — usato quando il trasporto CNC avviene tramite WiFi TCP/WebSocket invece che seriale.

> **Promemoria sull'esclusività del trasporto:** nella build predefinita del firmware, la seriale (UART) è il trasporto CNC e WiFi serve l'interfaccia WebUI/remota. `SOCKET_CLIENT_SERVICE` e la seriale sono mutuamente esclusivi a livello di build, come imposto da `cmake/sanity_check.cmake`. Consulta `docs/architecture/connection_management.md` per il modello completo di connessione.
