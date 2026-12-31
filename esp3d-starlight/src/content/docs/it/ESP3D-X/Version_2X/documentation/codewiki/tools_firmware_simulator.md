---
title: "Firmware Simulator (`tools/fw_simulator`)"
---

# Firmware Simulator (`tools/fw_simulator`)

Il simulatore di firmware è uno **strumento di sviluppo lato PC** che imita il firmware di CNC e stampanti 3D tramite una porta seriale fisica o virtuale. Permette agli sviluppatori di collaudare il firmware della pulsantiera end-to-end—including la spedizione dei GCode, gli aggiornamenti di posizione, il feedback delle temperature e l'interrogazione dello stato—senza bisogno di hardware CNC reale collegato.

Fa parte della famiglia più ampia [Strumenti di build e di sviluppo](tools_build_scripts.md) e si abbina naturalmente ai [Client di comunicazione](tools_communication_clients.md) (BT, seriale, telnet, WebSocket) che possono essere usati sulla stessa workstation.

---

## Indice

1. [Scopo e ambito](#1-scopo-e-ambito)
2. [Architettura dei moduli](#2-architettura-dei-moduli)
3. [Panoramica dei file](#3-panoramica-dei-file)
4. [Punto di ingresso – `fw_simulator.py`](#4-punto-di-ingresso--fw_simulatorpy)
5. [Utilità comuni – `esp3d_common.py`](#5-utilità-comuni--esp3d_commonpy)
6. [Moduli firmware](#6-moduli-firmware)
   - 6.1 [FluidNC (`fluidnc.py`)](#61-fluidnc-fluidncpy)
   - 6.2 [Marlin (`marlin.py`)](#62-marlin-marlinpy)
   - 6.3 [Repetier (`repetier.py`)](#63-repetier-repetierpy)
   - 6.4 [Smoothieware (`smoothieware.py`)](#64-smoothieware-smoothiewarepy)
7. [Copertura dei comandi GCode](#7-copertura-dei-comandi-gcode)
8. [Flusso dei dati](#8-flusso-dei-dati)
9. [Gestione dello stato](#9-gestione-dello-stato)
10. [Modello di simulazione delle temperature](#10-modello-di-simulazione-della-temperatura)
11. [Rotazione dei report di stato FluidNC](#11-rotazione-del-report-di-stato-fluidnc)
12. [Aggiunta di un nuovo modulo firmware](#12-aggiunta-di-un-nuovo-modulo-firmware)
13. [Utilizzo](#13-utilizzo)
14. [Relazione con gli altri moduli](#14-relazione-con-gli-altri-moduli)

---

## 1. Scopo e ambito

Il firmware della pulsantiera in esecuzione sull'ESP32 comunica con il controller della CNC/stampante 3D tramite uno dei vari trasporti disponibili (seriale, seriale USB, Bluetooth, socket). Durante lo sviluppo non è pratico avere hardware CNC reale collegato su ogni workstation. Il simulatore di firmware colma questa carenza:

- Accetta lo stesso set di comandi GCode e proprietari che accetterebbe il firmware reale.
- Traccia lo stato della macchina (posizioni, modalità di movimento, temperature) e genera risposte realistiche e corrette rispetto al protocollo.
- Riproduce sulla console le righe di log della pulsantiera, così lo sviluppatore può monitorare entrambi i lati della conversazione.
- Supporta il protocollo seriale basato su righe della pulsantiera, oltre al modello di comandi a singolo byte in tempo reale usato dai firmware della famiglia Grbl.

**Ambito:** solo sviluppo/test. Il simulatore viene eseguito su una workstation (Python 3) e comunica con la pulsantiera ESP32 tramite una coppia di porte seriali reale o virtuale (ad es. `socat` su Linux).

---

## 2. Architettura dei moduli

```mermaid
graph TD
    subgraph "tools/fw_simulator/"
        FWS["fw_simulator.py\n(Punto di ingresso / dispatcher)"]
        CMN["esp3d_common.py\n(Utilità condivise)"]
        FLU["fluidnc.py\n(FluidNC CNC)"]
        MAR["marlin.py\n(Marlin 3D)"]
        REP["repetier.py\n(Repetier 3D)"]
        SMO["smoothieware.py\n(Smoothieware 3D)"]
    end

    FWS -->|importa| CMN
    FWS -->|seleziona e chiama processLine| FLU
    FWS -->|seleziona e chiama processLine| MAR
    FWS -->|seleziona e chiama processLine| REP
    FWS -->|seleziona e chiama processLine| SMO

    FLU -->|importa| CMN
    MAR -->|importa| CMN
    REP -->|importa| CMN
    SMO -->|importa| CMN

    SERIAL["Porta seriale\n(115200 baud)"] <-->|lettura/scrittura| FWS
    ESP32["ESP32 Pendant\n(serial_client / usb_serial_client)"] <-->|UART| SERIAL
```

Ogni **modulo firmware** è un plugin autonomo. Il dispatcher (`fw_simulator.py`) gestisce la porta seriale e il ciclo di lettura; i moduli firmware implementano solo l'elaborazione dei comandi e la logica di stato.

---

## 3. Panoramica dei file

| File | Ruolo |
|---|---|
| `fw_simulator.py` | Punto di ingresso CLI. Scansiona le porte seriali, apre la connessione, seleziona il plugin firmware ed esegue il ciclo di lettura principale. |
| `esp3d_common.py` | Helper condivisi per i colori ANSI, timer in millisecondi e utility `send_echo()` / `wait()` usate da tutti i moduli firmware. |
| `fluidnc.py` | Simula **FluidNC** (CNC, 6 assi). Implementa `processLine()` e il formato completo del report di stato compatibile con Grbl. |
| `marlin.py` | Simula **Marlin** (stampa 3D). Implementa `processLine()` più la fisica delle temperature per estrusore e piano riscaldato. |
| `repetier.py` | Simula **Repetier** (stampa 3D). Strutturalmente identico a `marlin.py`; stessa superficie GCode. |
| `smoothieware.py` | Simula **Smoothieware** (stampa 3D). Strutturalmente identico a `marlin.py`; stessa superficie GCode. |

---

## 4. Punto di ingresso – `fw_simulator.py`

### `main()`

```
python fw_simulator.py <firmware>
```

dove `<firmware>` è uno tra: `marlin`, `repetier`, `smoothieware`, `grbl`, `fluidnc`.

**Sequenza di avvio:**

```mermaid
flowchart TD
    A([Inizio]) --> B{argc >= 2?}
    B -- No --> USAGE[Stampa l'uso ed esci]
    B -- Sì --> C[Normalizza fw_name in minuscolo]
    C --> D{Firmware noto?}
    D -- No --> ERR[Stampa l'errore ed esci]
    D -- Sì --> E[Carica il modulo firmware]
    E --> F[Elenca le porte seriali]
    F --> G{Porta con SERIAL\nnella descrizione?}
    G -- No --> NOPORT[Stampa l'errore ed esce]
    G -- Sì --> H[Apri la porta a 115200 baud]
    H --> I{fw ha il metodo run?}
    I -- Sì --> J[Chiama fw.run - ciclo a livello di byte]
    I -- No --> K[loop principale basato su readline]
    K --> L{ser.in_waiting?}
    L -- No --> L
    L -- Sì --> M[readline + decodifica UTF-8]
    M --> N{Inizia con una parentesi?}
    N -- Sì --> L
    N -- No --> O[fw.processLine line ser]
    O --> P{La risposta non è vuota?}
    P -- Sì --> Q[common.send_echo ser response]
    Q --> L
    P -- No --> L
    J --> END([KeyboardInterrupt - uscita])
    K --> END
```

### Rilevamento della porta

Il dispatcher itera `serial.tools.list_ports.comports()` e seleziona la prima porta la cui **descrizione** contiene la stringa `"SERIAL"` (case-sensitive). Su Linux si tratta tipicamente di un adattatore USB-seriale; su Windows corrisponde alle porte COM esposte dal bridge USB della pulsantiera. La porta viene aperta a una velocità fissa di **115 200** baud.

### Filtro delle righe di log

Le righe che iniziano con `[` vengono ignorate silenziosamente. Questo copre:
- Righe di log di ESP3D: `[esp...]`
- Sequenze di escape ANSI: `[0;...`, `[1;...`

Questo impedisce che l'output di debug della pulsantiera stessa venga reinserito nel processore GCode.

### Protocollo `run()` opzionale

Se il modulo firmware selezionato esporta una funzione `run(ser)`, il dispatcher delega a essa l'intero event loop. Questo consente di supportare i firmware (ad es. i comandi real-time di Grbl) che richiedono una lettura a livello di byte anziché a livello di riga.

---

## 5. Utilità comuni – `esp3d_common.py`

### `bcolors`

Costanti di colore ANSI per il terminale usate in tutti i moduli per l'output sulla console:

| Costante | Colore | Usata per |
|---|---|---|
| `COL_BLUE` | Blu | Righe ricevute dalla pulsantiera |
| `COL_GREEN` | Verde | Messaggi di stato / informazioni dal simulatore |
| `COL_RED` | Rosso | Messaggi di errore |
| `COL_PURPLE` | Viola | Righe ricevute durante i ritardi di `wait()` |
| `COL_ORANGE` | Arancione | (disponibile, non attualmente assegnato) |
| `COL_CYAN` | Ciano | (disponibile, non attualmente assegnato) |
| `BOLD` / `UNDERLINE` | — | Decorazioni del testo |
| `END_COL` | Reset | Termina le sequenze di colore |

### `current_milli_time()`

Restituisce `round(time.time() * 1000)`: un timestamp con precisione al millisecondo usato dagli spin-loop di `wait()` e dalla simulazione della temperatura della famiglia Marlin.

### `wait(durationms, ser)`

Ruota per `durationms` millisecondi scaricando eventuali dati seriali in ingresso e stampando in viola ogni riga ricevuta. Usato dai moduli firmware per simulare il ritardo di esecuzione dei comandi senza bloccare il percorso RX seriale.

### `send_echo(ser, msg)`

Scrive `msg + "\n"` sulla porta seriale (codifica UTF-8), esegue il flush e stampa il messaggio su stdout senza marcatori di colore.

---

## 6. Moduli firmware

### 6.1 FluidNC (`fluidnc.py`)

Simula **FluidNC v3.x**, il firmware CNC basato su Grbl usato con la pulsantiera. A differenza dei moduli per stampanti 3D, FluidNC:
- Traccia **sei assi**: X, Y, Z, A, B, C.
- Riporta lo stato nel formato real-time di Grbl (`<Status|MPos:...|FS:...|Bf:...|WCO:...|...>`).
- Risponde ai comandi con prefisso `$` (`$H`, `$J=`, `$I`).
- Usa un **contatore di report** rotante per ciclare i campi di stato opzionali nelle query `?` successive.

#### Comandi supportati

| Prefisso del comando | Handler | Descrizione |
|---|---|---|
| `G0` | `G0_G1_response()` | Movimento rapido (6 assi) |
| `G1` | `G0_G1_response()` | Movimento lineare (6 assi) |
| `G90` | `G90_response()` | Modalità di posizionamento assoluto |
| `G91` | `G91_response()` | Modalità di posizionamento relativo |
| `$H` | `Home_response()` | Home di tutti gli assi o di assi selezionati |
| `$J=` | `Jog_response()` | Movimento jog (rimuove i prefissi G90/G91/G21) |
| `$I` | `info_response()` | Restituisce la stringa della versione del firmware |
| `?` | `status_response()` | Report di stato real-time |
| Qualsiasi `M`, `G`, `N`, `$` | — | Riconoscimento generico `ok (cmd)` |

#### Formato del report di stato

```
<Idle|MPos:X,Y,Z,A,B,C|FS:0,0|Bf:15,128|[WCO|Ov|A:S|Pn]>
```

I campi opzionali ruotano su un ciclo di 10 report (vedi [§11](#11-rotazione-del-report-di-stato-fluidnc)).

#### `ok()` helper

Rimuove il prefisso di numerazione di riga `N<num>` e il suffisso `*<checksum>` quando sono presenti, poi restituisce `ok <N>` oppure `ok (cmd)`.

---

### 6.2 Marlin (`marlin.py`)

Simula **Marlin** — il firmware per stampanti 3D più diffuso. Traccia la posizione a 3 assi (X, Y, Z) e due canali di temperatura (E0 estrusore, B piano riscaldato) con una simulazione di riscaldamento/raffreddamento basata sulla fisica.

#### Comandi supportati

| Prefisso comando | Handler | Descrizione |
|---|---|---|
| `G0` / `G1` | `G0_G1_response()` | Movimento (3 assi, assoluto o relativo) |
| `G28` | `G28_response()` | Home (con simulazione di occupazione di 3 secondi) |
| `G29 V4` | `G29_V4_response()` | Livellamento automatico del piano (griglia 4×4, ~48 s totali) |
| `G90` | `G90_response()` | Modalità assoluta |
| `G91` | `G91_response()` | Modalità relativa |
| `M104` | `M104_response()` | Imposta la temperatura dell'estrusore (non bloccante) |
| `M105` | `M105_response()` | Richiede le temperature |
| `M106` | `M106_response()` | Ventola accesa |
| `M107` | `M107_response()` | Ventola spenta |
| `M109` | `M109_response()` | Imposta la temperatura dell'estrusore e **attende** |
| `M114` | `M114_response()` | Richiede la posizione attuale |
| `M140` | `M140_response()` | Imposta la temperatura del piano (non bloccante) |
| `M190` | `M190_response()` | Imposta la temperatura del piano e **attende** |
| `M220` | `M220_response()` | Imposta la percentuale di avanzamento |
| `M108` | (rilevamento nel ciclo) | Annulla l'attesa del riscaldamento (durante M109/M190) |

#### Formato della risposta di temperatura

```
ok T:210.25 /215.00 B:59.80 /60.00 @:127 B@:0
```

### 6.3 Repetier (`repetier.py`)

Simula il firmware **Repetier**. L'implementazione è **strutturalmente identica** a `marlin.py`: stessa copertura GCode, stessa simulazione della temperatura, stessa tabella di dispatch dei comandi. La distinzione è importante perché il firmware della pulsantiera potrebbe applicare un'analisi delle risposte specifica di Repetier. Avere un modulo dedicato mantiene aperta la possibilità di divergenze specifiche di Repetier senza toccare il modulo Marlin.

---

### 6.4 Smoothieware (`smoothieware.py`)

Simula **Smoothieware**. Anche qui strutturalmente identico a `marlin.py`. Smoothieware era un popolare firmware ibrido per stampanti 3D / CNC; la simulazione fornisce la stessa superficie GCode compatibile con Marlin, così si possono testare gli stessi flussi dell'interfaccia della pulsantiera.

---

## 7. Copertura dei comandi GCode

| Comando | FluidNC | Marlin | Repetier | Smoothieware |
|---|:---:|:---:|:---:|:---:|
| G0 / G1 (movimento) | ✓ (6 assi) | ✓ (3 assi) | ✓ (3 assi) | ✓ (3 assi) |
| G28 (home) | variante `$H` | ✓ | ✓ | ✓ |
| G29 V4 (livellamento del piano) | — | ✓ | ✓ | ✓ |
| G90 (modalità assoluta) | ✓ | ✓ | ✓ | ✓ |
| G91 (modalità relativa) | ✓ | ✓ | ✓ | ✓ |
| M104 (imposta temperatura estrusore) | — | ✓ | ✓ | ✓ |
| M105 (richiesta temperature) | — | ✓ | ✓ | ✓ |
| M106 / M107 (ventola) | — | ✓ | ✓ | ✓ |
| M108 (annulla attesa) | — | ✓ | ✓ | ✓ |
| M109 (attendi temperatura estrusore) | — | ✓ | ✓ | ✓ |
| M114 (richiesta posizione) | — | ✓ | ✓ | ✓ |
| M140 (imposta temperatura piano) | — | ✓ | ✓ | ✓ |
| M190 (attendi temperatura piano) | — | ✓ | ✓ | ✓ |
| M220 (velocità di avanzamento %) | — | ✓ | ✓ | ✓ |
| ? (report di stato) | ✓ | — | — | — |
| $H (home) | ✓ | — | — | — |
| $J= (jog) | ✓ | — | — | — |
| $I (informazioni firmware) | ✓ | — | — | — |
| Qualsiasi altro M / G / N / $ | Ok generico | Ok generico | Ok generico | Ok generico |

---

## 8. Flusso dei dati

```mermaid
sequenceDiagram
    participant P as Pulsantiera ESP32
    participant S as Porta seriale
    participant FWS as fw_simulator.py
    participant FW as Modulo firmware
    participant CMN as esp3d_common

    P->>S: Linea GCode, ad es. G0 X10 Y20
    S->>FWS: ser.readline()
    FWS->>FWS: Decodifica UTF-8 e rimozione degli spazi
    alt La riga inizia con una parentesi
        FWS->>FWS: Ignora - riga di log della pulsantiera
    else GCode normale
        FWS->>FW: processLine(line, ser)
        FW->>FW: Rimuove il prefisso N e il suffisso del checksum
        FW->>FW: Confronta con l'elenco dei metodi
        alt comando corrispondente
            FW->>FW: aggiorna stato interno
            FW-->>FWS: restituisce stringa di risposta
        else comando sconosciuto
            FW-->>FWS: echo:Comando sconosciuto ... ok
        end
        FWS->>CMN: send_echo(ser, response)
        CMN->>S: scrive risposta + newline
        S->>P: risposta del firmware
    end
```

### Comandi busy / bloccanti

Alcuni comandi (homing, livellamento del piano, attesa della temperatura) bloccano fino al verificarsi di una condizione. Durante il ciclo di attesa il modulo:
1. Chiama `send_busy(ser, n)` che invia messaggi `echo:busy: processing` periodici.
2. Svuota i byte seriali in ingresso in modo che il battito della pulsantiera non venga perso.
3. Per M109/M190: verifica i comandi di annullamento `M108` ricevuti durante l'attesa.

```mermaid
sequenceDiagram
    participant P as ESP32 Pendant
    participant FW as Modulo firmware

    P->>FW: M109 S215
    loop Finché T è entro 2 gradi dal valore target
        FW->>P: echo:busy: processing
        FW->>FW: updateTemperatures()
        FW->>P: T:195.20 /215.00 B:59.10 /0.00 @:127 B@:0
        alt M108 ricevuto durante l'attesa
            P->>FW: M108
            FW->>FW: stop_heating = True - break loop
        end
    end
    FW->>P: ok (M109 S215)
```

---

## 9. Gestione dello stato

Ogni modulo del firmware mantiene uno stato globale a livello di modulo che persiste tra le chiamate ai comandi all'interno di una sessione:

```mermaid
classDiagram
    class FluidNCState {
        +dict positions: X Y Z A B C
        +dict modes: absolute
        +int report_counter
        +G0_G1_response() aggiorna le posizioni
        +Home_response() azzera gli assi selezionati
        +Jog_response() delega a G0_G1
        +status_response() legge le posizioni e report_counter
    }

    class Marlin3DState {
        +dict positions: X Y Z
        +dict modes: absolute
        +bool stop_heating
        +G0_G1_response() aggiorna le posizioni
        +G28_response() azzera gli assi selezionati
        +M104_response() aggiorna il target di E0
        +M109_response() blocca finché E0 è vicino al target
        +M140_response() aggiorna il target di B
        +M190_response() blocca finché B è vicino al target
    }

    class TemperatureChannel {
        +float value
        +float target
        +int lastTime
        +float heatspeed
        +float coolspeed
        +float variation
    }

    Marlin3DState "1" *-- "2" TemperatureChannel : E0 estrusore + B piano
```

> **Nota:** Lo stato è globale per processo Python. Il riavvio del simulatore reimposta tutte le posizioni a 0 e le temperature alla temperatura ambiente.

---

## 10. Modello di simulazione della temperatura

I tre moduli della stampante 3D (Marlin, Repetier, Smoothieware) condividono una fisica della temperatura identica, implementata in `updateTemperatures(entry, timestp)`:

```mermaid
flowchart LR
    subgraph Physics["updateTemperatures()"]
        direction TB
        T["valore attuale"] --> D1{value + 5 < target?}
        D1 -- Sì, riscaldamento veloce --> INC["value += heatspeed x delta_t / 1000"]
        D1 -- No --> D2{value - 5 > target?}
        D2 -- Sì, raffreddamento veloce --> DEC["value -= coolspeed x delta_t / 1000"]
        D2 -- No --> D3{value entro 2 dal target?}
        D3 -- Sì, al setpoint --> RAND["value = target + variation x random -0.5 to 0.5"]
        D3 -- No --> D4{value < target?}
        D4 -- Sì riscaldamento lento --> INC2["value += heatspeed/3 x delta_t / 1000"]
        D4 -- No raffreddamento lento --> DEC2["value -= coolspeed/3 x delta_t / 1000"]
    end
```

### Parametri predefiniti del canale

| Canale | heatspeed | coolspeed | variazione |
|---|---|---|---|
| E0 (estrusore) | 0.6 °C/s | 0.8 °C/s | ± 0.25 °C |
| B (piatto riscaldato) | 0.2 °C/s | 0.8 °C/s | ± 0.25 °C |

- Il piatto si riscalda più lentamente dell'estrusore (maggiore massa termica).
- Quando ci si trova entro ± 2 °C dal target viene applicato un termine di variazione casuale, per simulare in modo realistico il rumore del sensore.
- Quando target = 0, il canale si raffredda verso la temperatura ambiente (20 °C).

---

## 11. Rotazione del report di stato FluidNC

La risposta del comando `?` di FluidNC varia tra query consecutive, così da esercitare percorsi diversi dell'interfaccia della pulsantiera. La variabile `report_counter` cicla da 1 → 10 e seleziona quali campi di stato opzionali vengono aggiunti a ciascuna risposta:

```mermaid
stateDiagram-v2
    [*] --> Count1 : prima query con punto interrogativo
    Count1 --> Count2 : query successiva
    Count2 --> Count3 : query successiva
    Count3 --> Count4to10 : query successiva
    Count4to10 --> Count4to10 : si ripete fino a 10
    Count4to10 --> Count1 : il contatore arriva a 11 e riparte da 1

    Count1 : report_counter = 1\ncampo WCO aggiunto\nWCO 0.000 0.000 0.000 1.000 1.000 1.000
    Count2 : report_counter = 2\ncampi Ov e Pn aggiunti\nOv 100 100 100 e Pn XYZ
    Count3 : report_counter = 3\ncampi A e Pn aggiunti\nA S e Pn P
    Count4to10 : report_counter = da 4 a 10\ncampi A e Pn aggiunti\nA S e Pn P
```

**Anatomia della risposta di stato completa:**

```
<Idle|MPos:0.000,0.000,0.000,0.000,0.000,0.000|FS:0,0|Bf:15,128|WCO:...|Ov:...|A:S|Pn:P>
  ^    ^                                          ^      ^          ^       ^      ^    ^
  |    6-axis machine position (X Y Z A B C)      |      |          |       |      |    Pin state
  |                                          Feed+Speed  |          |       |      Accessory state
  Machine status                           Planner buffer     WCO offset  Overrides
```

---

## 12. Aggiunta di un nuovo modulo firmware

Per aggiungere il supporto per un nuovo firmware (ad es. `grblhal`):

**1.** Crea `tools/fw_simulator/grblhal.py` e importa il modulo comune:

```python
import esp3d_common as common
```

**2.** Definisci lo stato a livello di modulo:

```python
positions = {"X": 0.0, "Y": 0.0, "Z": 0.0}
modes = {"absolute": True}
```

**3.** Implementa le funzioni handler con la firma standard:

```python
def my_cmd_response(cmd, line, ser):
    # cmd  = stripped command string (no N-prefix, no checksum)
    # line = raw original line (used for N-number extraction in ok())
    # ser  = serial.Serial instance (for blocking commands that need to read/write)
    return "response string\n"
```

**4.** Definisci la lista di dispatch `methods`:

```python
methods = [
    {"str": "G0", "fn": G0_G1_response},
    {"str": "G1", "fn": G0_G1_response},
    # ...
]
```

**5.** Implementa `processLine(line, ser)` seguendo il pattern standard:

```python
def processLine(line, ser):
    time.sleep(0.01)
    cmd = line
    if line.startswith("N"):
        p = line.find(' ')
        cmd = line[p+1:]
        p = cmd.rfind('*')
        cmd = cmd[:p]
    for method in methods:
        if cmd.startswith(method["str"]):
            return method["fn"](cmd, line, ser)
    if line.startswith(("M", "G", "N", "$")):
        return ok(line)
    if "[esp" in line or "[0;" in line or "[1;" in line:
        return ""
    return 'echo:Unknown command: "' + line + '"\nok'
```

**6.** Registra il nome in `fw_simulator.py`:

```python
elif fw_name == "grblhal":
    fw = grblhal
```

> Se il firmware richiede una lettura a livello di byte (non di riga) (ad es. per comandi a singolo byte in tempo reale), implementa `run(ser)` invece di `processLine()`. Il dispatcher darà priorità a `run()` se esiste.

---

## 13. Utilizzo

### Prerequisiti

```bash
pip install pyserial
```

### Esecuzione

```bash
cd tools/fw_simulator
python fw_simulator.py <firmware>
```

| Argomento | Simula |
|---|---|
| `fluidnc` | FluidNC CNC (6 assi, compatibile con Grbl) |
| `marlin` | Stampante 3D Marlin |
| `repetier` | Stampante 3D Repetier |
| `smoothieware` | Smoothieware |
| `grbl` | Grbl (riferito nel dispatcher, modulo non incluso in questo albero) |

### Sessione di esempio (FluidNC)

```
Serial ports detected:
 - /dev/ttyUSB0: USB SERIAL converter
Found /dev/ttyUSB0 for TFT
Open port /dev/ttyUSB0
Now Simulating: fluidnc
```

### Legenda dei colori della console

| Colore | Significato |
|---|---|
| Blu | Righe ricevute dalla pulsantiera ESP32 |
| Viola | Righe ricevute durante i loop di attesa bloccanti |
| (predefinito) | Risposte inviate indietro alla pulsantiera |
| Verde | Messaggi di stato del simulatore |
| Rosso | Condizioni di errore |

### Coppia di porte seriali virtuali (senza hardware)

Su Linux è possibile creare una coppia null-modem con `socat` per eseguire il simulatore senza hardware fisico:

```bash
# Create the pair
socat -d -d pty,raw,echo=0,link=/tmp/ttyFW pty,raw,echo=0,link=/tmp/ttyPendant

# Terminal 1: start the simulator (auto-detects /tmp/ttyFW if description matches)
python fw_simulator.py fluidnc

# Terminal 2: connect the pendant or a test client to /tmp/ttyPendant
```

---

## 14. Relazione con gli altri moduli

```mermaid
graph LR
    SIM["tools_firmware_simulator\nquesto modulo"]

    subgraph Firmware pendant ESP32
        SC["serial_client\nmain/modules/serial/"]
        USC["usb_serial_client\nmain/modules/usb_serial/"]
        GCH["CNC_Firmware_Integration\nhost GCode + gestori"]
    end

    subgraph Altri strumenti di sviluppo
        CC["tools_communication_clients\nbt_client serial_client telnet"]
        BS["tools_build_scripts\nbuild_mgr size_report"]
    end

    SIM <-->|UART 115200 baud| SC
    SIM <-->|Bridge USB-seriale| USC
    SC --> GCH
    USC --> GCH
    CC -.->|percorso di test alternativo| SIM
    BS -.->|contesto di build| SIM
```

| Modulo correlato | Relazione |
|---|---|
| [serial_client](serial_client.md) | Il trasporto principale sul lato pulsantiera che si connette alla porta seriale del simulatore. Il simulatore sostituisce il controller CNC fisico dal punto di vista di questo modulo. |
| [CNC Firmware Integration](CNC_Firmware_Integration.md) | Il servizio host GCode e i parser di risposta per firmware (`cnc_fluidnc`, `cnc_grbl`, `cnc_grblhal`) in esecuzione sull'ESP32 che il simulatore verifica end-to-end. |
| [usb_serial](usb_serial.md) | Trasporto alternativo; il simulatore può essere raggiunto anche tramite un adattatore USB-seriale VCP collegato alla porta USB OTG della pulsantiera. |
| [tools_communication_clients](tools_build_scripts.md) | Client di test alternativi (BT, telnet, WebSocket) che possono iniettare GCode nella stessa pipeline della pulsantiera in modo indipendente dal simulatore seriale. |
| [tools_build_scripts](tools_build_scripts.md) | Contesto di gestione della build; il simulatore è uno strumento di supporto durante lo sviluppo, non un artefatto di build o un componente flashato. |

> **Confine di ambito:** Il simulatore verifica solo il percorso di **comunicazione e parsing del GCode**. Il rendering dell'interfaccia LVGL, l'inizializzazione BSP specifica dell'hardware e la pianificazione FreeRTOS non vengono verificati da questo strumento. Per i test a livello di interfaccia consulta la documentazione [Framework UI e schermate](UI_Framework_and_Screens.md) e le applicazioni di test di fabbrica nei [Pacchetti di supporto alla scheda](bsp.md).


## Documenti di progetto (repository)

- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)
