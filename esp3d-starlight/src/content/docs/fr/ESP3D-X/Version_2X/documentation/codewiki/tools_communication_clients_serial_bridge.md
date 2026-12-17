---
title: "Outil Serial Bridge"
---

# Outil Serial Bridge

**Serial Bridge** est un utilitaire de développement et de débogage côté PC qui crée un canal de données transparent et bidirectionnel entre deux ports série/USB. Son cas d'usage principal est de connecter simultanément deux appareils FluidNC (ou firmware CNC compatible), ce qui permet aux ingénieurs d'observer, de relayer et d'injecter du trafic G-code lors des tests d'intégration, sans déployer de modifications de firmware.

Il fait partie des plusieurs outils clients de communication du projet ; voir [tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md) pour les équivalents Bluetooth et [tools_communication_clients_websocket.md](tools_communication_clients_websocket.md) pour les tests basés sur WebSocket.

---

## Table des matières

1. [Objectif du module](#1-objectif-du-module)
2. [Aperçu de l'architecture](#2-aperçu-de-larchitecture)
3. [Référence des composants](#3-component-reference)
4. [Modèle de threads](#4-modèle-de-threads)
5. [Flux de données](#5-data-flow)
6. [Saisie clavier et traitement des commandes](#6-keyboard-input--command-processing)
7. [Configuration et CLI](#7-configuration--cli)
8. [Considérations relatives à la plateforme](#8-considérations-relatives-à-la-plateforme)
9. [Paramètres de la ligne série](#9-paramètres-de-la-ligne-série)
10. [Exemples d'utilisation](#10-exemples-dutilisation)
11. [Relation avec le firmware](#11-relation-avec-le-firmware)

---

## 1. Objectif du module

| Aspect | Détail |
|---|---|
| **Fichier** | `tools/bridge/serial_bridge.py` |
| **Langage** | Python 3 |
| **Dépendance externe** | `pyserial` |
| **Usage principal** | Relais bidirectionnel entre deux ports série reliés à une CNC sur un PC de développement |
| **Usage secondaire** | Injection manuelle de G-code dans un appareil actif, sans émulateur de terminal distinct |

L'outil est volontairement un script autonome, sans dépendance vis-à-vis du système de compilation du firmware. Il est lancé directement par un développeur lors de la mise en route du matériel, des tests d'intégration ou du débogage de protocole.

---

## 2. Aperçu de l'architecture

```mermaid
graph TB
    subgraph PC["PC de développement"]
        subgraph Bridge["Processus SerialBridge"]
            KB["Thread de saisie clavier"]
            T1["Thread de relais\nPort1 → Port2"]
            T2["Thread de relais\nPort2 → Port1"]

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
        S2["ser2\n(pyserial)"]

        T1 -->|"lecture / écriture"| S1
        T1 -->|"écriture"| S2
        T2 -->|"lecture / écriture"| S2
        T2 -->|"écriture"| S1
    end

    subgraph HW1["Appareil A (p. ex. FluidNC)"]
        UART1["USB-Serial\n(CH340 / CP210x...)"]
    end
    subgraph HW2["Appareil B (p. ex. boîtier de commande)"]
        UART2["USB-Serial\n(CH340 / CP210x...)"]
    end

    S1 <-->|"Câble USB"| UART1
    S2 <-->|"Câble USB"| UART2
```

The bridge runs three concurrent threads inside a single Python process. All inter-thread coordination uses `queue.Queue` objects — no shared mutable state is accessed without the queue's implicit synchronisation.

---

## 3. Component Reference

### `SerialBridge` class

Central orchestrator. Instantiated once by `main()` and driven by `start()`.

| Member | Type | Purpose |
|---|---|---|
| `port1_name` / `port2_name` | `str` | OS port identifiers (`COM3`, `/dev/ttyUSB0`, ...) |
| `baudrate` | `int` | Baud rate applied to both ports (default `115200`) |
| `timeout` | `float` | Per-read timeout in seconds (default `0.1`) |
| `keyboard_input` | `bool` | Whether to spawn the keyboard thread |
| `running` | `bool` | Shared stop flag; set to `False` to gracefully terminate all threads |
| `ser1` / `ser2` | `serial.Serial` | pyserial handles for the two ports |
| `queue1to2` / `queue2to1` | `Queue` | Carry data between bridge threads |
| `keyboard_queue_port1` / `keyboard_queue_port2` | `Queue` | Commands typed by the user, routed to the appropriate port |
| `target_port` | `int` (1 or 2) | Which port receives keyboard-injected commands |
| `command_history` | `list[str]` | Accumulates sent commands for session reference |

#### Key methods

| Method | Responsibility |
|---|---|
| `connect()` | Opens both serial ports with 8N1, no flow control. Returns `False` on failure. |
| `disconnect()` | Closes both ports; safe to call on a partially-connected state. |
| `bridge_data(source, dest, ..., keyboard_queue)` | Main loop of one bridge thread; reads from `source`, writes to `dest`, drains the matching keyboard queue. |
| `keyboard_input_thread()` | Reads user input, dispatches to `process_command()`. Cross-platform implementation. |
| `process_command(command)` | Routes special keywords (`help`, `exit`, `switch`, `status`, `home`, `unlock`, `reset`) or passes raw text to `send_command()`. |
| `send_command(command, target_port)` | Appends `\n`, encodes to UTF-8 bytes, and puts into the appropriate keyboard queue. |
| `start()` | Spawns threads and blocks until `running` becomes `False`. |

---

### `main()` function

Entry point. Parses CLI arguments using `argparse`, displays a configuration banner, and calls `bridge.start()`.

```mermaid
flowchart LR
    A([python serial_bridge.py]) --> B{"--list or\nno ports given?"}
    B -->|"--list"| C[list_serial_ports\nand exit 0]
    B -->|"no ports"| D[list_serial_ports\nand exit 1]
    B -->|"ports given"| E[Print banner\nInstantiate SerialBridge]
    E --> F[bridge.start]
    F --> G([Process exits])
```

---

### Fonction auxiliaire `list_serial_ports()`

Utilise `serial.tools.list_ports.comports()` pour énumérer les ports disponibles et afficher le nom de l'appareil, la description, le fabricant et le numéro de série. Renvoie une `list[str]` de chemins d'appareils.

---

## 4. Modèle de threads

```mermaid
sequenceDiagram
    participant M as thread principal
    participant T1 as Thread : Port1→Port2
    participant T2 as Thread : Port2→Port1
    participant KB as Thread : clavier

    M->>T1: start() [daemon=True]
    M->>T2: start() [daemon=True]
    M->>KB: start() [daemon=True]
    M->>M: boucle sleep tant que running

    loop En cours d'exécution
        T1->>T1: lecture de ser1 (in_waiting)
        T1->>T1: analyse ligne par ligne
        T1->>T1: écriture vers ser2
        T1->>T1: vidage de keyboard_queue_port1 → ser1

        T2->>T2: lecture de ser2 (in_waiting)
        T2->>T2: analyse ligne par ligne
        T2->>T2: écriture vers ser1
        T2->>T2: vidage de keyboard_queue_port2 → ser2

        KB->>KB: lecture de stdin
        KB->>KB: process_command()
        KB-->>T1: keyboard_queue_port1.put(cmd)
        KB-->>T2: keyboard_queue_port2.put(cmd)
    end

    M->>M: KeyboardInterrupt / running=False
    M->>M: disconnect()
```

All three threads are daemon threads. If the main thread exits for any reason (e.g. unhandled exception), the OS tears down the daemon threads automatically — no explicit `join()` is needed.

---

## 5. Data Flow

### Port-to-port relay

```mermaid
flowchart TD
    A["ser1.read(in_waiting)"] --> B["Extend bytearray buffer"]
    B --> C{"'\\n' in buffer?"}
    C -->|yes| D["Slice complete line"]
    D --> E["ser2.write(line)"]
    E --> F["ser2.flush()"]
    F --> G["Decode & print\n[Port1→Port2]"]
    G --> C
    C -->|no| H{"buffer > 100 bytes?"}
    H -->|yes| I["ser2.write(buffer)\nclear buffer"]
    H -->|no| J["sleep 1 ms\nnext iteration"]
    I --> J
```

> **Note de conception — mise en mémoire tampon ligne par ligne.** FluidNC répond et envoie du G-code ligne par ligne (terminé par LF). Le relais accumule les octets jusqu'à la détection d'un saut de ligne avant de transmettre, ce qui garde la sortie des journaux cohérente. Le garde-fou de débordement à 100 octets empêche le tampon de croître sans limite si un appareil envoie une ligne très longue sans saut de ligne final.

### Injection clavier

```mermaid
flowchart LR
    KB["thread clavier"] -->|"put(bytes)"| KQ["keyboard_queue_portN"]
    BT["boucle bridge_data\n(source=portN)"] -->|"get_nowait()"| KQ
    BT --> W["source.write(cmd)\nsource.flush()"]
    W --> LOG["print [Keyboard→PortN]"]
```

Keyboard commands are always written to the **source** port of the thread that owns that keyboard queue, keeping the directionality unambiguous.

---

## 6. Keyboard Input & Command Processing

### Port selection model

```mermaid
stateDiagram-v2
    [*] --> Port1 : default target
    Port1 --> Port2 : type '2' / port2 / Ctrl+B / Ctrl+S / switch
    Port2 --> Port1 : type '1' / port1 / Ctrl+A / Ctrl+S / switch
```

### Répartition des commandes intégrées

| Entrée | Envoyé à l'appareil | Note |
|---|---|---|
| `status` | `?` + `\n` | Demande d'état en temps réel FluidNC/grbl |
| `home` | `$H` + `\n` | Cycle de retour à l'origine |
| `unlock` | `$X` + `\n` | Désverrouillage de l'alarme |
| `reset` | `0x18` (Ctrl+X) | Réinitialisation logicielle — aucun saut de ligne ajouté |
| `switch` / `1` / `2` | — | Modifie uniquement `target_port` |
| `help` | — | Affiche le référentiel des commandes sur stdout |
| `exit` | — | Définit `running = False` |
| *(tout le reste)* | texte brut + `\n` | Transmis comme une commande G-code |

### Gestion du clavier multiplateforme

```mermaid
flowchart TD
    A{Plateforme ?}
    A -->|win32| B["msvcrt.kbhit()\nmsvcrt.getch()"]
    A -->|Unix/Mac| C["select.select(stdin)\nstdin.readline()"]
    B --> D["Caractère par caractère\naccumulation des lignes\nRaccourcis Ctrl+A / Ctrl+B / Ctrl+S"]
    C --> E["Ligne entière\nreadline complet (délai de select de 100 ms)"]
    D --> F[process_command]
    E --> F
```

The Windows path accumulates characters manually to support Ctrl-key detection and backspace handling. The Unix path uses `select` with a 100 ms timeout for a simpler readline approach. As a result, on Unix all port switching must be done with text commands (`1`, `2`, `switch`) rather than Ctrl shortcuts.

---

## 7. Configuration & CLI

### Arguments

| Argument | Default | Description |
|---|---|---|
| `port1` | *(required)* | First serial port path |
| `port2` | *(required)* | Second serial port path |
| `-b` / `--baudrate` | `115200` | Baud rate (must match device firmware setting) |
| `-t` / `--timeout` | `0.1` | Read timeout in seconds |
| `--no-keyboard` | `False` | Disables the keyboard input thread; pure relay mode |
| `--list` | `False` | Enumerate available ports and exit |

### Dependency

```bash
pip install pyserial
```

Aucune autre dépendance d'exécution au-delà de la bibliothèque standard Python.

---

## 8. Considérations relatives à la plateforme

| Fonctionnalité | Windows | Linux / macOS |
|---|---|---|
| Capture des caractères clavier | `msvcrt.kbhit()` + `msvcrt.getch()` | `select.select([sys.stdin], ...)` + `readline()` |
| Raccourcis Ctrl+touche | `Ctrl+A` (Port1), `Ctrl+B` (Port2), `Ctrl+S` (switch) | Non pris en charge ; utilisez les commandes textuelles `1`, `2`, `switch` |
| Format du chemin du port | `COM3`, `COM10`, ... | `/dev/ttyUSB0`, `/dev/ttyACM0`, ... |
| Mode brut du terminal | Non requis | Non requis |

---

## 9. Paramètres de la ligne série

Les deux ports sont ouverts avec des paramètres fixes identiques, correspondant aux valeurs par défaut de l'UART FluidNC / ESP32 :

| Paramètre | Valeur |
|---|---|
| Taille des octets | 8 bits |
| Parité | Aucune |
| Bits de stop | 1 |
| Contrôle de flux XON/XOFF | Désactivé |
| Contrôle de flux RTS/CTS | Désactivé |
| Contrôle de flux DTR/DSR | Désactivé |

Ces paramètres correspondent au transport série côté firmware configuré dans `main/modules/serial/esp3d_serial_config.h`. La vitesse en bauds est le seul champ qui puisse devoir être ajusté via `-b` pour correspondre à une configuration firmware non par défaut.

---

## 10. Exemples d'utilisation

### Lister les ports disponibles

```bash
python tools/bridge/serial_bridge.py --list
```

### Relais de base (Linux)

```bash
python tools/bridge/serial_bridge.py /dev/ttyUSB0 /dev/ttyUSB1
```

### Relais de base (Windows)

```bash
python tools/bridge/serial_bridge.py COM3 COM4
```

### Vitesse en bauds personnalisée

```bash
python tools/bridge/serial_bridge.py /dev/ttyUSB0 /dev/ttyUSB1 -b 250000
```

### Relais silencieux — sans clavier, adapté au piping scripté

```bash
python tools/bridge/serial_bridge.py COM3 COM4 --no-keyboard
```

### Session interactive — flux de travail typique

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

## 11. Relation avec le firmware

Le pont série fonctionne entièrement côté PC — il n'a aucune dépendance de compilation vis-à-vis du firmware ESP-IDF. Son rôle dans le flux de développement est :

```mermaid
graph LR
    subgraph Firmware["Firmware ESP32 (périphérique)"]
        SC["ESP3DSerialClient\nmain/modules/serial/\nesp3d_serial_client.cpp"]
    end

    subgraph PC["PC du développeur"]
        SB["serial_bridge.py\n(ce module)"]
        SIM["fw_simulator.py\n(tools_firmware_simulator)"]
        BT["fluidnc_bt.py / fluidnc_ble.py\n(tools_communication_clients_bt_clients)"]
    end

    SC <-->|"USB / UART"| SB
    SB <-->|"boucle locale / second port"| SIM
    SC <-->|"Bluetooth SPP/BLE"| BT
```

- **`ESP3DSerialClient`** (`main/modules/serial/esp3d_serial_client.cpp`) — la contrepartie embarquée qui gère l'UART sur l'ESP32 et exécute `esp3d_serial_rx_task` dans sa propre tâche FreeRTOS. Le pont se connecte à ce périphérique via USB.
- **`fw_simulator.py`** ([tools_firmware_simulator.md](tools_firmware_simulator.md)) — peut servir de second point de terminaison du pont au lieu d'un périphérique physique, ce qui permet des tests d'intégration entièrement virtuels avec des réponses simulées de FluidNC, grbl ou d'autres firmware.
- **Clients BT** ([tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md)) — clients de transport alternatifs lorsque les tests s'effectuent sur Bluetooth SPP (`fluidnc_bt.py`, `grblhal_bt.py`) ou BLE (`fluidnc_ble.py`) au lieu de l'UART.
- **Test WebSocket** ([tools_communication_clients_websocket.md](tools_communication_clients_websocket.md)) — utilisé lorsque le transport CNC passe par WiFi TCP/WebSocket au lieu de la série.

> **Rappel sur l'exclusivité du transport :** dans la compilation firmware par défaut, la série (UART) est le transport CNC et le WiFi sert l'interface WebUI/distance. `SOCKET_CLIENT_SERVICE` et la série sont mutuellement exclusifs au niveau de la compilation, ce que vérifie `cmake/sanity_check.cmake`. Reportez-vous à `docs/architecture/connection_management.md` pour le modèle de connexion complet.
