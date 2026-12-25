---
title: "Outils clients de débogage Bluetooth (`tools/bt_client/`)"
---

# Outils clients de débogage Bluetooth (`tools/bt_client/`)

## Introduction

Le module `tools_communication_clients_bt_clients` fournit trois **outils GUI de bureau légers, côté développeur**, permettant de tester et de déboguer les transports de communication Bluetooth du boîtier de commande directement depuis un PC hôte. Chaque outil reproduit une combinaison précise firmware CNC × technologie de transport, ce qui permet aux développeurs de simuler la connexion du boîtier de commande, d'inspecter le trafic brut et de rejouer des séquences d'initialisation propres au firmware — sans programmer ni reconstruire le firmware du boîtier de commande.

| Fichier d'outil | Transport | Firmware cible | Dépendance |
|---|---|---|---|
| `fluidnc_ble.py` | BLE (GATT) | FluidNC | `bleak` |
| `fluidnc_bt.py` | BT Classic SPP | FluidNC | `pyserial` |
| `grblhal_bt.py` | BT Classic SPP | grblHAL | `pyserial` |

Les trois outils partagent un schéma de conception commun : une **interface GUI Tkinter** sur le thread principal, un **thread de réception en arrière-plan** (ou un thread dédié à la boucle asyncio pour BLE) et une journalisation dans le terminal avec code couleur.

> **Périmètre** — il s'agit uniquement d'utilitaires de développement côté hôte. Ils ne s'exécutent pas sur l'ESP32. Pour les implémentations de transport embarquées, voir [`tools_communication_clients.md`](tools_communication_clients.md) et les modules de firmware documentés dans [`Communication_Transports.md`](Communication_Transports.md).

---

## Vue d'ensemble de l'architecture

```mermaid
graph TD
    subgraph "PC hôte - tools/bt_client/"
        BLE["fluidnc_ble.py\nFluidNcBle"]
        BTF["fluidnc_bt.py\nFluidNcBt"]
        BTG["grblhal_bt.py\nGrblHalBt"]
    end

    subgraph "Bibliothèque de transport"
        BLEAK["bleak\nClient BLE GATT"]
        PYSERIAL_F["pyserial\nPort série"]
        PYSERIAL_G["pyserial\nPort série"]
    end

    subgraph "Radio / OS"
        BT_RADIO["Radio Bluetooth\n(annonce BLE + GATT)"]
        COM_PORT["Port COM de l'OS\n(appairage BT Classic SPP)"]
    end

    subgraph "Firmware du boîtier de commande - ESP32"
        BLE_FW["esp3d_bt_ble_client\nServeur BLE GATT\nservice 0xFFF0"]
        SPP_FW["esp3d_bt_serial_client\nServeur SPP"]
    end

    BLE   --> BLEAK      --> BT_RADIO --> BLE_FW
    BTF   --> PYSERIAL_F --> COM_PORT  --> SPP_FW
    BTG   --> PYSERIAL_G --> COM_PORT  --> SPP_FW
```

### Principes de conception communs aux trois outils

- **Interface Tkinter à fenêtre unique** — aucun framework d'interface externe requis ; fonctionne partout où Python 3 est installé.
- **E/S non bloquantes** — la réception s'exécute dans un thread daemon (outils SPP) ou dans un thread dédié à une boucle asyncio (outil BLE) ; le thread principal Tkinter n'est jamais bloqué.
- **Journal codé par couleurs** — cyan pour TX, vert pour RX, gris atténué pour les lignes internes du journal du boîtier de commande commençant par `[`, jaune pour les informations, rouge pour les erreurs.
- **Entrées horodatées** — chaque ligne du journal est précédée de `HH:MM:SS`.
- **Pré-remplissage en CLI** — tous les outils acceptent des arguments positionnels facultatifs pour pré-remplir les champs de connexion afin de pouvoir être lancés directement dans une configuration connue.
- **Vérification élégante des dépendances** — les paquets Python manquants sont détectés au moment de l'import et affichés dans une boîte de dialogue native avant la sortie ; pas de tracebacks cryptiques pour l'utilisateur.

---

## Composants du module

### 1. `FluidNcBle` — client GATT BLE pour FluidNC (`fluidnc_ble.py`)

#### Purpose
Se connecte au transport BLE du boîtier de commande (`ESP3DBTBleClient`) et teste l'ensemble du flux de démarrage de FluidNC via BLE. Utile pour vérifier la remise des notifications GATT, le découpage en écriture sans réponse et la découverte de services depuis un PC.

#### Carte des services et caractéristiques BLE

```mermaid
graph LR
    subgraph "GATT Service 0xFFF0"
        RX["RX Characteristic 0xFFF1\nNotify - CNC to PC"]
        TX["TX Characteristic 0xFFF2\nWrite - PC to CNC"]
    end
    PC["Host PC\nFluidNcBle"] -- "write_gatt_char\nno response, 20-byte chunks" --> TX
    RX -- "BLE notify callback\n_on_notify" --> PC
```

| UUID | Sens | Propriété GATT | Description |
|---|---|---|---|
| `0000fff0-0000-1000-8000-00805f9b34fb` | — | Service principal | Service BLE de FluidNC |
| `0000fff1-0000-1000-8000-00805f9b34fb` | CNC → PC | Notify | RX — le boîtier de commande envoie les réponses CNC |
| `0000fff2-0000-1000-8000-00805f9b34fb` | PC → CNC | Write (no-resp) | TX — l'hôte envoie du G-code / des commandes |
| `00002a00-0000-1000-8000-00805f9b34fb` | scan uniquement | Read | Generic Access / Device Name (résolution du nom pendant le scan) |

#### Modèle de threads

```mermaid
sequenceDiagram
    participant UI as Thread principal Tkinter
    participant BLE as Thread de boucle asyncio BLE
    participant Radio as Radio BLE / Boîtier de commande

    UI->>BLE: _schedule(coro) via run_coroutine_threadsafe
    BLE->>Radio: BleakClient.connect()
    Radio-->>BLE: connecté
    BLE->>Radio: start_notify(RX_CHAR_UUID, _on_notify)
    BLE->>UI: root.after(0, _on_connected, addr)

    Radio-->>BLE: notification (données CNC)
    BLE->>UI: root.after(0, _log, "RX: ...", tag)

    UI->>BLE: _schedule(_do_write(data))
    BLE->>Radio: write_gatt_char(TX_CHAR_UUID, bloc 0-20 octets)
    BLE->>Radio: write_gatt_char(TX_CHAR_UUID, bloc 20-40 octets)
```

- La boucle asyncio BLE s'exécute en permanence dans un thread daemon (`_ble_thread`), démarré une seule fois à la construction.
- Toutes les coroutines BLE sont soumises depuis le thread de l'interface via `_schedule()` → `asyncio.run_coroutine_threadsafe`.
- Toutes les mises à jour de l'interface provenant du thread BLE utilisent `root.after(0, …)` pour revenir au thread Tkinter en toute sécurité.

#### Découpage des écritures tenant compte du MTU
L'écriture BLE sans réponse est limitée par le MTU ATT négocié. `FluidNcBle` utilise une **valeur par défaut conservatrice de 20 octets** (la charge utile minimale garantie par la spécification BLE) et découpe chaque écriture :

```python
mtu = 20  # safe BLE default
for i in range(0, len(data), mtu):
    chunk = data[i: i + mtu]
    await self._client.write_gatt_char(TX_CHAR_UUID, chunk, response=False)
```

#### Flux de scan BLE

```mermaid
flowchart TD
    A[L'utilisateur clique sur Scan] --> B["BleakScanner.discover\nreturn_adv=True - expiration de 8 s"]
    B --> C{Appareils sans\nnom ?}
    C -- Oui --> D["_query_device_name\nconnexion GATT brève\nlecture 0x2A00 - expiration de 3 s par appareil"]
    D --> E[Fusionner les noms résolus]
    C -- Non --> E
    E --> F["Tri :\n1. appareil possédant le service 0xFFF0 marqué d'une étoile\n2. RSSI décroissant"]
    F --> G["Remplir la Combobox\nPrésélectionner le premier appareil étoilé"]
```

#### Méthodes principales

| Méthode | Description |
|---|---|
| `_start_scan` / `_do_scan` | Scan BLE passif+actif, résolution des noms, filtrage des services |
| `_query_device_name` | Se connecte brièvement et lit le GATT Device Name (0x2A00) pour les appareils sans nom |
| `_toggle_connect` / `_do_connect` | Connexion avec `disconnected_callback` ; démarre la notification sur le caractère RX |
| `_do_disconnect` | Déconnexion propre ; efface la référence `_client` |
| `_on_notify` | Gestionnaire de notification BLE ; accumule les octets dans `_rx_buf`, vide le tampon sur `\n` |
| `_do_write` | Écriture asynchrone avec découpage en 20 octets selon le MTU |
| `_send_raw` | Envoie des `bytes` préconstruits (utilisé pour les commandes mono-octet en temps réel) |
| `_send_text_direct` | Envoie une commande texte UTF-8 nommée à laquelle est ajouté `\n` |
| `_send_text` | Lit le champ de saisie de la commande et l'envoie en texte + `\n` |
| `_send_full_sequence` | Rejoue `INIT_COMMANDS` dans un thread daemon avec des intervalles de 300 ms |
| `_send_hex` | Analyse des jetons hexadécimaux séparés par des espaces et appelle `_send_raw` |

---

### 2. `FluidNcBt` — Client SPP BT Classic pour FluidNC (`fluidnc_bt.py`)

#### Purpose
Se connecte au transport série BT du boîtier de commande (`ESP3DBTSerialClient`) via le port COM créé par le système d'exploitation lorsqu'un appareil SPP Bluetooth Classic est appairé. Reproduit la séquence de démarrage du boîtier de commande afin de valider l'établissement complet de la connexion FluidNC sur SPP.

#### Modèle de gestion des threads

```mermaid
sequenceDiagram
    participant UI as Tkinter Main Thread
    participant RX as recv_thread daemon
    participant Port as serial.Serial

    UI->>Port: serial.Serial(port, baud, timeout=1)
    UI->>RX: threading.Thread(_recv_loop).start()

    loop Receive loop
        RX->>Port: ser.read(256) blocking 1 s timeout
        Port-->>RX: bytes from pendant
        RX->>UI: root.after(0, _log, "RX: ...", tag)
    end

    UI->>Port: ser.write(data) - UI thread, small non-blocking write
```

- `_recv_loop` s'exécute dans un thread daemon ; il lit jusqu'à 256 octets à la fois, met en tampon par ligne sur `\n` et transmet à l'interface via `root.after`.
- Toutes les écritures sont synchrones sur le thread de l'interface. Les écritures série sont petites (lignes de commande uniques) et ne bloquent pas l'interface de manière perceptible.

#### Séquence d'initialisation de FluidNC
L'outil reproduit la séquence de commandes exacte envoyée par le boîtier de commande au démarrage :

| Ordre | Commande | Objectif |
|---|---|---|
| 1 | `$I` | Identifie les informations de build du firmware |
| 2 | `$Report/Interval=100` | Règle l'intervalle de rapport automatique à 100 ms |
| 3 | `$planner_blocks` | Interroge la taille du tampon du planner |
| 4 | `$10=3` | Active les rapports d'état complets |

Le bouton **▶ Full sequence** les exécute dans un thread daemon avec 200 ms d'intervalle entre les commandes, afin d'éviter de bloquer l'interface.

#### Méthodes principales

| Méthode | Description |
|---|---|
| `_refresh_ports` | Énumère les ports série disponibles via `serial.tools.list_ports` |
| `_connect` | Ouvre `serial.Serial`, démarre le thread `_recv_loop` |
| `_disconnect` | Arrête la boucle de réception, ferme le port, réinitialise l'état de l'interface |
| `_recv_loop` | Thread daemon : lit, met en tampon par ligne, transmet à l'interface |
| `_send_raw` | Écrit des octets bruts (utilisé pour les commandes temps réel d'un octet) |
| `_send_text_direct` | Écrit une commande texte UTF-8 nommée + `\n` |
| `_send_text` | Lit le champ de saisie de commande, envoie en texte + `\n` |
| `_send_hex` | Analyse des jetons hexadécimaux séparés par des espaces, appelle `_send_raw` |
| `_send_full_sequence` | Rejoue `INIT_COMMANDS` dans un thread daemon avec des intervalles de 200 ms |

---

### 3. `GrblHalBt` — client BT Classic SPP pour grblHAL (`grblhal_bt.py`)

#### Objectif
Se connecte au transport série BT du boîtier de commande lorsque celui-ci cible le firmware **grblHAL**. grblHAL utilise des commandes temps réel d'un octet supplémentaires, au-delà de l'ensemble standard de grbl — notamment les bascules de mode MPG et Auto-Report. Cet outil expose ces commandes propres à grblHAL directement via des boutons dédiés.

#### Ensemble de commandes temps réel de grblHAL

| Libellé du bouton | Valeur de l'octet | Signification pour grblHAL |
|---|---|---|
| `0x87 — Status report all` | `\x87` | Rapport d'état étendu (tous les champs) |
| `0x8B — MPG toggle` | `\x8B` | Bascule du mode MPG (Manual Pulse Generator) |
| `0x8C — AR toggle` | `\x8C` | Bascule du mode Auto-Report |
| `0x18 — Soft reset` | `\x18` | Réinitialisation logicielle (identique à grbl standard) |
| `! — Feed hold` | `!` | Maintien de l'avance |
| `~ — Cycle start` | `~` | Début / reprise du cycle |
| `0x85 — Jog cancel` | `\x85` | Annulation du jog |
| `? — Status query` | `?` | Interrogation d'état en ligne |

> **Remarque :** `0x8B` (bascule MPG) est particulièrement important pour les flux de travail avec un boîtier de commande. grblHAL exige que le jeton MPG soit revendiqué avant d'accepter des commandes jog provenant d'un boîtier de commande externe. Ce bouton permet aux développeurs de confirmer la poignée de main du jeton sans qu'un boîtier de commande physique soit présent.

#### Modèle de threads
Identique à `FluidNcBt` : un thread daemon de réception lit depuis le port série et transmet les lignes au thread de l'interface via `root.after`. Toutes les écritures sont synchrones sur le thread de l'interface.

#### Méthodes principales

| Méthode | Description |
|---|---|
| `_refresh_ports` | Énumère les ports COM via `serial.tools.list_ports` |
| `_connect` / `_disconnect` | Ouvrent/ferment `serial.Serial`, gèrent le thread de réception |
| `_recv_loop` | Thread daemon : lit, met en tampon par ligne, transmet (toutes les RX affichées en vert lime — aucune distinction de journalisation estompée) |
| `_send_raw` | Écrit des octets bruts avec une ligne de journal au format hexadécimal |
| `_send_text` | Lit le champ de saisie, envoie en texte UTF-8 + `\n` |
| `_send_hex` | Analyse des jetons hexadécimaux séparés par des espaces, appelle `_send_raw` |

---

## Comparaison des fonctionnalités entre les outils

| Fonctionnalité | `fluidnc_ble.py` | `fluidnc_bt.py` | `grblhal_bt.py` |
|---|:---:|:---:|:---:|
| Interface GUI Tkinter | ✓ | ✓ | ✓ |
| Journal horodaté avec code couleur | ✓ | ✓ | ✓ |
| Saisie manuelle de commandes texte | ✓ | ✓ | ✓ |
| Envoi d'octets hexadécimaux | ✓ | ✓ | ✓ |
| Commandes temps réel d'un octet | ✓ | ✓ | ✓ |
| Bouton de purge du journal | ✓ | ✓ | ✓ |
| Pré-remplissage par arguments CLI | ✓ | ✓ | ✓ |
| Dialogue de dépendance manquante | ✓ | ✓ | ✓ |
| Scanner d'appareils BLE (RSSI + filtre de service) | ✓ | — | — |
| Résolution du nom d'appareil GATT (0x2A00) | ✓ | — | — |
| Thread de boucle d'événements asyncio | ✓ | — | — |
| Découpage des écritures en blocs de 20 octets adapté au MTU | ✓ | — | — |
| Abonnement Notify sur la caractéristique RX | ✓ | — | — |
| Énumération des ports COM | — | ✓ | ✓ |
| Sélecteur de débit (9600–921600) | — | ✓ | ✓ |
| Rejeu de la séquence d'initialisation de FluidNC | ✓ | ✓ | — |
| Style de journal estompé pour les lignes `[…]` du boîtier de commande | ✓ | ✓ | — |
| Boutons de bascule MPG / AR de grblHAL | — | — | ✓ |

## Diagrammes de flux de données

### Client BLE (`fluidnc_ble.py`)

```mermaid
sequenceDiagram
    participant User
    participant UI as Interface Tkinter
    participant BLE as Thread asyncio BLE
    participant Pendant as Serveur GATT BLE du boîtier de commande ESP32

    User->>UI: Cliquer sur Scan
    UI->>BLE: _schedule(_do_scan)
    BLE->>Pendant: BleakScanner.discover 8 s
    Pendant-->>BLE: Annonce - service 0xFFF0
    BLE->>UI: _on_scan_done - appareil étoilé préselectionné dans la Combobox

    User->>UI: Cliquer sur Connect
    UI->>BLE: _schedule(_do_connect(addr))
    BLE->>Pendant: BleakClient.connect()
    Pendant-->>BLE: Connected
    BLE->>Pendant: start_notify(0xFFF1, _on_notify)
    BLE->>UI: _on_connected - statut "Connected" vert citron

    User->>UI: Cliquer sur "? Status query"
    UI->>BLE: _schedule(_do_write(b"?"))
    BLE->>Pendant: write_gatt_char(0xFFF2, b"?")
    Pendant-->>BLE: notify(0xFFF1, b"<Idle|MPos:...>\n")
    BLE->>UI: root.after(0, _log, "RX: <Idle|...>", "rx")
    UI->>User: Ligne verte citron dans le journal
```

### SPP Clients (`fluidnc_bt.py` / `grblhal_bt.py`)

```mermaid
sequenceDiagram
    participant User
    participant UI as Tkinter UI
    participant RX as recv_thread
    participant Port as serial.Serial
    participant Pendant as ESP32 Pendant BT SPP Server

    User->>UI: Click Connect - COM5 at 115200
    UI->>Port: serial.Serial("COM5", 115200, timeout=1)
    UI->>RX: start recv_thread daemon

    loop Receive loop
        RX->>Port: ser.read(256)
        Port-->>RX: bytes from pendant
        RX->>UI: root.after(0, _log, "RX: ...", tag)
    end

    User->>UI: Click "! Feed hold"
    UI->>Port: ser.write(b"!")
    UI->>UI: _log("TX: [! Feed hold]  bytes: 21", "tx")

    User->>UI: Click Full sequence
    UI->>UI: start daemon thread
    loop INIT_COMMANDS with 200 ms gap
        UI->>Port: ser.write("$I\n")
        UI->>Port: ser.write("$Report/Interval=100\n")
        UI->>Port: ser.write("$planner_blocks\n")
        UI->>Port: ser.write("$10=3\n")
    end
```

---

## Contreparties du transport firmware

Ces outils de bureau sollicitent les modules firmware correspondants présents sur l'appareil :

| Outil de bureau | Module firmware | Chemin source |
|---|---|---|
| `fluidnc_ble.py` | `ESP3DBTBleClient` | `main/modules/bt_ble/esp3d_bt_ble_client.cpp` |
| `fluidnc_bt.py` | `ESP3DBTSerialClient` | `main/modules/bt_serial/esp3d_bt_serial_client.cpp` |
| `grblhal_bt.py` | `ESP3DBTSerialClient` | `main/modules/bt_serial/esp3d_bt_serial_client.cpp` |

Le serveur GATT BLE côté firmware enregistre le même service (`0xFFF0`) et les mêmes caractéristiques (`0xFFF1` notify, `0xFFF2` write) auxquelles se connecte `fluidnc_ble.py`. Le serveur SPP exposé par `ESP3DBTSerialClient` est celui avec lequel le système d'exploitation s'apparie et qui lui est présenté comme un port COM pour `fluidnc_bt.py` et `grblhal_bt.py`.

Consultez [`bluetooth_ble.md`](bluetooth_ble.md) et [`bluetooth_serial.md`](bluetooth_serial.md) pour le cycle de vie côté appareil, les détails de la tâche FreeRTOS et la machine à états de connexion.

> **Rappel de contrainte de compilation** — Bluetooth et WiFi sont mutuellement exclusifs sur cette carte (pas de PSRAM). Une compilation du boîtier de commande avec un transport BT actif aura le WiFi désactivé. Voir `cmake/sanity_check.cmake` et la matrice des ressources par fonctionnalité dans la documentation du projet.

---

## Dépendances et installation

```mermaid
graph LR
    BLE_TOOL["fluidnc_ble.py"] --> BLEAK["bleak\npip install bleak"]
    BT_TOOL1["fluidnc_bt.py"] --> PYSERIAL["pyserial\npip install pyserial"]
    BT_TOOL2["grblhal_bt.py"] --> PYSERIAL
    BLEAK --> TKINTER["tkinter\nstdlib Python - aucune installation nécessaire"]
    PYSERIAL --> TKINTER
```

| Outil | Commande d'installation | Python minimum |
|---|---|---|
| `fluidnc_ble.py` | `pip install bleak` | 3.8 |
| `fluidnc_bt.py` | `pip install pyserial` | 3.6 |
| `grblhal_bt.py` | `pip install pyserial` | 3.6 |

`tkinter` fait partie de la bibliothèque standard de Python. Sous Linux Debian/Ubuntu, un paquet distinct peut être nécessaire : `sudo apt install python3-tk`.

---

## Usage

### `fluidnc_ble.py`

```bash
# Interactive — open GUI, scan for devices manually
python tools/bt_client/fluidnc_ble.py

# Pre-seed with a known MAC address (skips the scan step)
python tools/bt_client/fluidnc_ble.py AA:BB:CC:DD:EE:FF

# Pre-seed with a device label as shown in the scan combobox
python tools/bt_client/fluidnc_ble.py "FluidNC BLE  [AA:BB:CC:DD:EE:FF]"
```

**Flux de travail typique :**
1. Cliquez sur **Scan** — collecte les annonces BLE pendant 8 s et résout les noms via GATT pour les appareils sans nom.
2. Les appareils qui diffusent le service `0xFFF0` sont marqués **★** et placés en tête de liste ; sélectionnez-en un.
3. Cliquez sur **Connect** — s'abonne aux notifications sur `0xFFF1` (caractéristique RX).
4. Utilisez **Real-time commands** pour un contrôle instantané par octet unique (`?`, `!`, `~`, réinitialisation logicielle, annulation du jog).
5. Utilisez les boutons individuels **Init sequence** ou **▶ Full sequence** pour rejouer le flux de démarrage du boîtier de commande.
6. Saisissez du G-code ou des commandes `$` quelconques dans le champ **Command**, puis appuyez sur Entrée ou sur **Send**.
7. Utilisez le champ **Hex** pour l'injection d'octets bruts (par ex. `18` pour la réinitialisation logicielle `\x18`).

### `fluidnc_bt.py`

```bash
# Interactive
python tools/bt_client/fluidnc_bt.py

# Pre-seed COM port only (baud defaults to 115200)
python tools/bt_client/fluidnc_bt.py COM5

# Pre-seed COM port and baud rate
python tools/bt_client/fluidnc_bt.py COM5 115200
```

**Note relative à la plateforme :** Sous Windows, appariez le boîtier de commande via *Bluetooth & devices → Add device*. Après l'appariement, un nouveau port COM apparaît dans le Gestionnaire de périphériques, sous *Ports (COM & LPT)*. Sous Linux/macOS, utilisez la pile BlueZ (`rfcomm bind`) ou l'API D-Bus de BlueZ pour créer un périphérique `/dev/rfcomm*`, puis sélectionnez-le dans la liste déroulante.

### `grblhal_bt.py`

```bash
# Interactive
python tools/bt_client/grblhal_bt.py

# Pre-seed COM port
python tools/bt_client/grblhal_bt.py COM5

# Pre-seed COM port and baud rate
python tools/bt_client/grblhal_bt.py COM5 115200
```

**Flux de travail du jeton MPG grblHAL :**
1. Connectez-vous au port COM SPP du boîtier de commande.
2. Cliquez sur **0x8B — MPG toggle** pour réclamer le jeton du boîtier de commande MPG.
3. Le firmware répond par un rapport d'état confirmant que le mode MPG est actif.
4. Envoyez des commandes de jog ou utilisez `?` pour interroger l'état.
5. Cliquez à nouveau sur **0x8B** pour libérer le jeton une fois terminé.

---

## Code couleur du journal

Les trois outils utilisent la même convention de couleurs :

| Couleur | Tag | Signification |
|---|---|---|
| Cyan | `tx` | Données envoyées par le PC au boîtier de commande |
| Vert citron | `rx` | Réponses du firmware CNC reçues du boîtier de commande |
| Gris atténué `#606060` | `rx_log` | Lignes de journal internes du boîtier de commande commençant par `[` — outils FluidNC uniquement |
| Jaune | `info` | Événements de connexion, résultats de scan, titres de séquence |
| Rouge | `err` | Erreurs, perte de connexion, saisie non valide |

---

## Documentation associée

- [`tools_communication_clients.md`](tools_communication_clients.md) — module parent ; vue d'ensemble de tous les outils clients de communication
- [`tools_communication_clients_serial_bridge.md`](tools_communication_clients_serial_bridge.md) — `tools/bridge/serial_bridge.py`
- [`bluetooth_ble.md`](bluetooth_ble.md) — module firmware `ESP3DBTBleClient` côté appareil (cycle de vie du serveur GATT, tâche FreeRTOS)
- [`bluetooth_serial.md`](bluetooth_serial.md) — module firmware `ESP3DBTSerialClient` côté appareil (cycle de vie du serveur SPP, callbacks GAP/SPP)
- [`Communication_Transports.md`](Communication_Transports.md) — vue d'ensemble de tous les modules de transport
- [`tools_firmware_simulator.md`](tools_firmware_simulator.md) — simulateur de firmware CNC côté PC (série, outil complémentaire)
