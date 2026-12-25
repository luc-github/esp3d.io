---
title: "tools_communication_clients"
---

# tools_communication_clients

## Introduction

Le module `tools_communication_clients` fournit des **outils de développement côté PC** pour tester, déboguer et valider les transports de communication du firmware du boîtier de commande Pibot CNC Pendant. Chaque outil reproduit l'un des canaux de transport du firmware, ce qui permet à un développeur de rejouer les séquences de protocole exactes utilisées par le boîtier — sans avoir besoin d'un second boîtier physique ni d'une machine CNC.

Les outils se trouvent dans l'arborescence `tools/` et sont des **scripts Python autonomes** qui s'exécutent sur n'importe quel ordinateur de bureau ou portable. Ils ne sont pas compilés dans le firmware ; ils interagissent avec le boîtier ou avec un contrôleur CNC via USB, Bluetooth, Telnet (TCP) ou WebSocket selon l'outil.

> **Module firmware associé :** [Communication_Transports](Communication_Transports.md) — les implémentations embarquées que ces outils sollicitent.

---

## Aperçu de l'architecture

```mermaid
graph TB
    subgraph PC ["Poste de développement (outils Python)"]
        direction TB
        SB["serial_bridge.py\nSerialBridge\n(relais bidirectionnel)"]
        BLE["fluidnc_ble.py\nFluidNcBle\n(client BLE GATT)"]
        BTS["fluidnc_bt.py\nFluidNcBt\n(client BT SPP)"]
        GBT["grblhal_bt.py\nGrblHalBt\n(client BT SPP)"]
        SER["fluidnc_serial.py\nFluidNcSerial\n(client UART)"]
        TEL["grblhal_telnet.py\nGrblHalTelnet\n(client TCP/Telnet)"]
        WST["ws_transfer_test.py\nWebSocket V1\n(test de transfert de fichiers)"]
    end

    subgraph FW ["Firmware du boîtier de commande (ESP32)"]
        direction TB
        ESER["ESP3DSerialClient\nserial/"]
        EBLE["ESP3DBTBleClient\nbt_ble/"]
        EBTS["ESP3DBTSerialClient\nbt_serial/"]
        ESCK["ESP3DSocketClient\nsocket_client/"]
        EWSC["ESP3DWebsocketClient\nwebsocket_client/"]
    end

    subgraph CNC ["Contrôleur CNC"]
        FNC["FluidNC / grblHAL"]
    end

    SB  <-->|"UART (deux ports)"| ESER
    SER <-->|"UART"| ESER
    BLE <-->|"BLE GATT FFF0"| EBLE
    BTS <-->|"Port COM BT SPP"| EBTS
    GBT <-->|"Port COM BT SPP"| EBTS
    TEL <-->|"TCP :23"| ESCK
    WST <-->|"WebSocket /wsdata\nesp3d-v1"| EWSC

    ESER <-->|"GCode"| FNC
    EBLE <-->|"GCode"| FNC
    EBTS <-->|"GCode"| FNC
    ESCK <-->|"GCode"| FNC
    EWSC <-->|"GCode / fichiers"| FNC
```

Chaque outil se connecte à **un seul transport** et utilise le même cadrage de protocole que le firmware, ce qui les rend adaptés pour :

- Valider un transport après une modification de code
- Rejouer manuellement la séquence de démarrage/init du boîtier de commande
- Capturer le trafic brut pour le débogage
- Tester le transfert de fichiers binaires (protocole WebSocket V1)

---

## Sub-modules

> **Fichiers de documentation des sous-modules générés :**
> - [tools_communication_clients_serial_bridge.md](tools_communication_clients_serial_bridge.md) — Serial Bridge
> - [tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md) — Bluetooth Clients (BLE + BT SPP)
> - [tools_communication_clients_websocket.md](tools_communication_clients_websocket.md) — WebSocket V1 Transfer Test

### 1. Serial Bridge — `tools/bridge/serial_bridge.py`

> **Detailed reference:** [tools_communication_clients_serial_bridge.md](tools_communication_clients_serial_bridge.md)

Un relais série bidirectionnel qui connecte simultanément **deux** ports série (USB/UART) et relaie les données entre eux dans les deux sens. Cas d'usage principal : insérer un PC entre le boîtier de commande et le contrôleur CNC pour observer ou injecter du trafic sans modifier le firmware.

| Classe | Responsabilité |
|---|---|
| `SerialBridge` | Ouvre deux ports `pyserial`, lance trois threads (Port1→Port2, Port2→Port1, clavier), traite les commandes G-code ligne par ligne |

Key capabilities:
- Sortie console codée par couleurs (vert = Port1→Port2, bleu = Port2→Port1, jaune = injection au clavier)
- Saisie clavier interactive avec des raccourcis de changement de port (`Ctrl+A`/`B`/`S`, ou tapez `1`/`2`)
- Commandes de raccourci G-code intégrées (`status`, `home`, `unlock`, `reset`)
- Multiplateforme (Windows `msvcrt`, Unix `select`)

**Quick start:**
```bash
pip install pyserial
python tools/bridge/serial_bridge.py /dev/ttyUSB0 /dev/ttyUSB1
python tools/bridge/serial_bridge.py --list          # enumerate available ports
```

---

### 2. Clients Bluetooth — `tools/bt_client/`

> **Référence détaillée :** [tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md)

Trois terminaux GUI Tkinter couvrant tous les transports Bluetooth pris en charge par le firmware :

| Script | Classe | Protocole | Firmware cible |
|---|---|---|---|
| `fluidnc_ble.py` | `FluidNcBle` | BLE GATT (service `0xFFF0`) | `ESP3DBTBleClient` — FluidNC |
| `fluidnc_bt.py` | `FluidNcBt` | BT Classic SPP (port COM) | `ESP3DBTSerialClient` — FluidNC |
| `grblhal_bt.py` | `GrblHalBt` | BT Classic SPP (port COM) | `ESP3DBTSerialClient` — grblHAL |

Les trois partagent le même modèle d'interface : barre de connexion, journal défilant (RX/TX/INFO/ERR colorisés), boutons de commandes mono-octet en temps réel, une saisie manuelle de commande et un envoi hexadécimal brut.

Le client BLE (`FluidNcBle`) fournit en plus :
- Scan BLE asynchrone via `bleak` avec tri par RSSI et filtrage par UUID de service
- Requête GATT Device Name pour les appareils sans nom
- Écritures fragmentées tenant compte du MTU (20 octets par défaut pour BLE)
- Rejeu séquencé du flux d'initialisation, correspondant au comportement de démarrage du boîtier de commande

**Démarrage rapide :**
```bash
pip install pyserial bleak
python tools/bt_client/fluidnc_ble.py        # BLE
python tools/bt_client/fluidnc_bt.py COM5    # BT SPP — FluidNC
python tools/bt_client/grblhal_bt.py COM5    # BT SPP — grblHAL
```

---

### 3. Client série — `tools/serial_client/fluidnc_serial.py`

Un terminal GUI Tkinter pour observer et rejouer la connexion série FluidNC du boîtier de commande sur un port USB/UART. L'UART0 du boîtier (`GPIO1/GPIO3`) est le même port utilisé pour le flashage et apparaît comme un périphérique COM standard sur le PC hôte.

| Classe | Méthodes principales |
|---|---|
| `FluidNcSerial` | `_connect()`, `_recv_loop()`, `_send_raw()`, `_send_text_direct()`, `_send_full_sequence()` |

L'interface est identique en structure aux clients BT Serial. Elle cible `ESP3DSerialClient` dans le firmware.

**Séquence d'initialisation rejouée** (correspondant au démarrage du boîtier de commande) :

| Bouton | Commande envoyée |
|---|---|
| `$I (identification)` | `$I\n` |
| `$Report/Interval=100` | `$Report/Interval=100\n` |
| `$planner_blocks` | `$planner_blocks\n` |
| `$10=3 (rapports complets)` | `$10=3\n` |

**Commandes mono-octet en temps réel :** `?`, `!`, `~`, `0x18` (réinitialisation), `0x85` (annulation du jog)

**Démarrage rapide :**
```bash
pip install pyserial
python tools/serial_client/fluidnc_serial.py /dev/ttyUSB0 115200
```

---

### 4. Client Telnet — `tools/telnet_client/grblhal_telnet.py`

Un terminal GUI Tkinter qui se connecte à un contrôleur grblHAL via une socket TCP brute (port 23 par défaut — telnet). Il sollicite le même chemin TCP que le firmware utilise lorsque `SOCKET_CLIENT_SERVICE` est activé (`ESP3DSocketClient`).

| Classe | Méthodes principales |
|---|---|
| `GrblHalTelnet` | `_connect()`, `_recv_loop()`, `_send_raw()`, `_send_text()`, `_send_hex()` |

**Octets temps réel spécifiques à grblHAL exposés :**

| Bouton | Octet |
|---|---|
| Rapport d'état complet | `0x87` |
| Bascule MPG | `0x8B` |
| Bascule AR | `0x8C` |
| Réinitialisation logicielle | `0x18` |
| Feed hold / début de cycle / annulation du jog | `!` / `~` / `0x85` |

**Démarrage rapide :**
```bash
python tools/telnet_client/grblhal_telnet.py 192.168.1.100 23
python tools/telnet_client/grblhal_telnet.py 192.168.1.100 23 admin   # ESP3D-X with authentication
```

**Serveur telnet ESP3D-X (a14) :** lorsque l'authentification est activée, chaque connexion démarre en tant qu'invité. Renseignez **Password** (utilisateur ou admin, ou fournissez-le en troisième argument) pour envoyer `[ESP500] pwd=<password>` juste après la connexion (affiché `pwd=***` dans le journal), ou utilisez le bouton **Login** ; **Logout** envoie `[ESP500]LOGOUT` (la connexion reste ouverte, retour en invité).

---

### 5. Test de transfert WebSocket — `tools/websocket/ws_transfer_test.py`

> **Référence détaillée :** [tools_communication_clients_websocket.md](tools_communication_clients_websocket.md)

Un outil en ligne de commande qui implémente toute la couche de transfert binaire de fichiers du **protocole WebSocket ESP3D V1** sur le point de terminaison `/wsdata` (sous-protocole `esp3d-v1`). Il sollicite `ESP3DWebsocketClient` et `ESP3DWsDataService`.

| Opération | Sous-commande CLI | Description |
|---|---|---|
| Sonder le support binaire | `status` | Envoie `SR`, attend `RS` — confirme la capacité V1 |
| Lister les fichiers | `list <path>` | Envoie la commande `[ESP720]`/`[ESP740]`, reçoit du JSON ou du texte |
| Envoi | `upload <local> <remote_dir>` | `SU → US → UP/PU × N → EU → UE` |
| Téléchargement | `download <remote_dir> <name>` | `SD → DS → DP/PD × N → ED → DE` |
| Aller-retour | `roundtrip <local> <remote_dir>` | Envoi + téléchargement + comparaison MD5 |

**Démarrage rapide :**
```bash
pip install websockets
python tools/websocket/ws_transfer_test.py --host 192.168.1.100 --port 8282 status
python tools/websocket/ws_transfer_test.py --host 192.168.1.100 --port 8282 list /
python tools/websocket/ws_transfer_test.py --host 192.168.1.100 --port 8282 upload myfile.nc /fs
```

---

## Matrice de comparaison des outils

| Outil | Transport | GUI | Firmware cible | Drapeau de configuration du firmware |
|---|---|---|---|---|
| `serial_bridge.py` | UART (deux ports) | CLI | `ESP3DSerialClient` | Toujours disponible |
| `fluidnc_serial.py` | UART (un port) | Tkinter | `ESP3DSerialClient` | Toujours disponible |
| `fluidnc_ble.py` | BLE GATT `0xFFF0` | Tkinter | `ESP3DBTBleClient` | `BT_BLE_SERVICE` |
| `fluidnc_bt.py` | BT Classic SPP | Tkinter | `ESP3DBTSerialClient` | `BT_SERIAL_SERVICE` |
| `grblhal_bt.py` | BT Classic SPP | Tkinter | `ESP3DBTSerialClient` | `BT_SERIAL_SERVICE` |
| `grblhal_telnet.py` | TCP (Telnet) | Tkinter | `ESP3DSocketClient` | `SOCKET_CLIENT_SERVICE` |
| `ws_transfer_test.py` | WebSocket `/wsdata` | CLI | `ESP3DWebsocketClient` + `ESP3DWsDataService` | `WS_CLIENT_SERVICE` |

> ⚠️ **Exclusion mutuelle :** `cmake/sanity_check.cmake` du firmware interdit d'activer simultanément `SOCKET_CLIENT_SERVICE` et les services WebUI/SSDP. Bluetooth (BLE/SPP) et WiFi sont également exclusifs mutuellement sur les cartes sans PSRAM. Voir [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) avant de choisir un transport.

---

## Séquences de protocole

### Initialisation au démarrage du firmware (clients Serial / BT)

Tous les clients série et BT fournissent un bouton « Full sequence » qui rejoue la séquence d'établissement G-code au démarrage du boîtier de commande :

```mermaid
sequenceDiagram
    participant PC as Client de débogage (PC)
    participant FW as Firmware du boîtier de commande
    participant CNC as Contrôleur CNC

    FW->>CNC: $I
    CNC-->>FW: Chaîne d'informations du firmware
    FW->>CNC: $Report/Interval=100
    FW->>CNC: $planner_blocks
    FW->>CNC: $10=3

    Note over PC,FW: Le client de débogage rejoue cette même séquence
    PC->>FW: $I\n
    FW->>CNC: (transféré)
    CNC-->>FW: Informations
    FW-->>PC: RX : ligne d'informations
```

### Sonde binaire WebSocket V1 (SR/RS)

```mermaid
sequenceDiagram
    participant PC as ws_transfer_test.py
    participant ESP as ESP WebSocket Server

    PC->>ESP: WebSocket connect /wsdata (esp3d-v1)
    ESP-->>PC: TEXT welcome frame
    PC->>ESP: BINARY frame [SR][len=0]
    alt Binary supported
        ESP-->>PC: BINARY frame [RS][len>=1][status_byte ...]
        Note right of PC: binary_capable = True
    else No binary support / timeout
        Note right of PC: binary_capable = False
    end
```

---

## Dépendances

| Outil | Paquets Python |
|---|---|
| `serial_bridge.py` | `pyserial` |
| `fluidnc_serial.py` | `pyserial` |
| `fluidnc_bt.py` | `pyserial` |
| `grblhal_bt.py` | `pyserial` |
| `fluidnc_ble.py` | `bleak` |
| `grblhal_telnet.py` | stdlib uniquement (`socket`, `threading`, `tkinter`) |
| `ws_transfer_test.py` | `websockets` |

Tous les outils requièrent **Python 3.9+** et sont multiplateformes (Windows / Linux / macOS).

---

## Arborescence des répertoires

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

## Voir aussi

- [Communication_Transports](Communication_Transports.md) — implémentations firmware utilisées par ces outils
- [Network_&_Web_Services](Network_and_Web_Services.md) — serveurs WebSocket, HTTP et services mDNS
- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) — guide général du répertoire `tools/` (depuis `docs/guides/tools.md`)
- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) — référence du protocole binaire WebSocket V1
- [tools_build_scripts](tools_build_scripts.md) — scripts d'automatisation de la compilation (module voisin)
