---
title: "Outils — Communication Clients : WebSocket (`tools_communication_clients_websocket`)"
---

# Outils — Communication Clients : WebSocket (`tools_communication_clients_websocket`)

## Introduction

Le module `tools_communication_clients_websocket` fournit un outil de développement et de test Python autonome — `tools/websocket/ws_transfer_test.py` — qui implémente le protocole de transfert de fichiers binaires **ESP3D WebSocket Protocol V1**. Il cible le point de terminaison WebSocket `/wsdata` exposé par le service WebSocket de données du firmware et constitue l'implémentation de référence principale côté hôte pour le téléversement binaire, le téléchargement binaire et la détection des capacités du protocole.

Cet outil est utilisé pendant le développement pour valider le canal binaire WebSocket du firmware, évaluer l'intégrité des transferts et déboguer les E/S de fichiers, à la fois sur le système de fichiers flash interne et sur la carte SD — le tout via une connexion TCP Wi-Fi standard vers un boîtier de commande en fonctionnement.

> **Limite de périmètre :** cet outil cible exclusivement `/wsdata` avec le sous-protocole `esp3d-v1` (protocole binaire V1). La socket WebUI sur `/ws` avec le sous-protocole `webui-v3` utilise un format de flux binaire différent pour les mises à jour d'état en temps réel et n'est pas couverte ici. Voir [`tools_communication_clients_serial_bridge`](tools_communication_clients_serial_bridge.md) et [`tools_communication_clients_bt_clients`](tools_communication_clients_bt_clients.md) pour les autres outils clients de communication de cette famille.

---

## Aperçu de l'architecture

```mermaid
graph TD
    CLI["Point d'entrée CLI<br/>(main)"]
    CONN["Connexion WebSocket<br/>ws://host:port/wsdata<br/>sous-protocole : esp3d-v1"]
    PROBE["Sonde de capacités binaires<br/>exchange_sr_rs<br/>SR → RS"]
    TEXT["Canal texte<br/>ESP720 / ESP740<br/>list_files"]
    BINARY["Canal binaire<br/>Protocole de trames V1<br/>upload_file / download_file"]
    ABORT["Gestionnaire d'abandon<br/>abort_transfer<br/>CM(A)"]

    CLI --> CONN
    CONN -->|"Trame TEXT de bienvenue"| PROBE
    PROBE -->|"binary_capable=True"| BINARY
    PROBE -->|"toute autre voie"| TEXT
    BINARY --> ABORT

    subgraph Commands
        CMD_STATUS["status<br/>run_status"]
        CMD_LIST["list<br/>run_list"]
        CMD_UPLOAD["upload<br/>run_upload"]
        CMD_DOWNLOAD["download<br/>run_download"]
        CMD_ROUNDTRIP["roundtrip<br/>run_roundtrip"]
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

## Composants du module

### Structure des fichiers

```
tools/websocket/
└── ws_transfer_test.py     # Single-file tool — all logic self-contained
```

### Fonctions principales

| Fonction | Rôle |
|---|---|
| `main` | Analyseur d'arguments CLI et répartiteur de commandes |
| `run_status` | Ouvre WebSocket, exécute la sonde SR/RS, indique les capacités |
| `run_list` | Ouvre WebSocket, envoie les commandes texte ESP720/ESP740, analyse la réponse |
| `run_upload` | Ouvre WebSocket, effectue éventuellement une sonde, puis téléverse un fichier local |
| `run_download` | Ouvre WebSocket, effectue éventuellement une sonde, puis télécharge un fichier distant |
| `run_roundtrip` | Téléversement + téléchargement en une seule session, puis comparaison MD5 |
| `upload_file` | Machine à états principale du téléversement (SU→US→UP/PU en boucle→EU→UE) |
| `download_file` | Machine à états principale du téléchargement (SD→DS→DP/PD en boucle→ED/DE) |
| `abort_transfer` | Envoie la commande d'abandon CM(A) pour interrompre un transfert en cours |
| `exchange_sr_rs` | Envoie la trame binaire SR, attend la réponse RS, renvoie le dictionnaire d'informations analysé |
| `ensure_binary_file_transfer` | Enveloppe `exchange_sr_rs` ; lève `WsTransferError` en cas d'échec |
| `interpret_rs` | Analyse les champs de la charge utile RS (état, version, progression) |
| `make_frame` | Construit une trame binaire de 4 octets : en-tête + charge utile |
| `parse_frame` | Décode une trame binaire entrante en (opcode, charge utile) |
| `recv_binary` | Attend le prochain message binaire WebSocket ; ignore les trames de texte intercalées |
| `recv_text_responses` | Collecte les trames de texte jusqu'au marqueur de fin, au délai d'attente ou à l'arrêt sur erreur |
| `recv_json_document` | Accumule les trames de texte jusqu'à obtenir un JSON valide |
| `list_files` | Envoie la commande ESP720/ESP740 ; gère une réponse JSON ou texte de l'ancien format |

---

## Référence du protocole

### Couche de transport

L'outil se connecte à l'aide de la bibliothèque Python [`websockets`](https://pypi.org/project/websockets/) :

| Paramètre | Valeur |
|---|---|
| URL | `ws://<host>:<port>/wsdata` |
| Subprotocol | `esp3d-v1` |
| Première trame | Message de bienvenue TEXT du serveur |
| Trames suivantes | Binaire (protocole V1) ou TEXT (réponses aux commandes ESP) |

### Format des trames binaires

Chaque message binaire (dans les deux sens) est un en-tête fixe de 4 octets suivi d'une charge utile facultative :

```
┌──────────────┬──────────────────────┬─────────────────────┐
│  Opcode[2B]  │  Payload Length[2B]  │  Payload[N bytes]   │
│  ASCII chars │  Little-Endian u16   │  (protocol-specific)│
└──────────────┴──────────────────────┴─────────────────────┘
```

- **Opcode**: 2 ASCII characters (e.g., `SR`, `US`, `DP`)
- **Longueur de la charge utile** : uint16 little-endian — nombre d'octets de la charge utile
- **Charge utile** : de 0 à N octets, le format dépend de l'opcode

### Table des opcodes

| Opcode | Sens | Signification |
|---|---|---|
| `SR` | Client → Serveur | Demande d'état (sonde) |
| `RS` | Serveur → Client | Réponse d'état |
| `SU` | Client → Serveur | Début du téléversement |
| `US` | Serveur → Client | Accusé de réception du début de téléversement |
| `UP` | Client → Serveur | Paquet de téléversement |
| `PU` | Serveur → Client | Accusé de réception du paquet de téléversement |
| `EU` | Client → Serveur | Fin du téléversement |
| `UE` | Serveur → Client | Accusé de réception de la fin de téléversement |
| `SD` | Client → Serveur | Début du téléchargement |
| `DS` | Serveur → Client | Accusé de réception du début de téléchargement |
| `DP` | Serveur → Client | Paquet de téléchargement |
| `PD` | Client → Serveur | Accusé de réception du paquet de téléchargement |
| `ED` | Serveur → Client | Fin du téléchargement |
| `DE` | Client → Serveur | Accusé de réception de la fin de téléchargement |
| `NK` | Client → Serveur | ACK négatif (demande de retransmission) |
| `CM` | Client → Serveur | Commande (par ex., `A` = annuler) |

### Valeurs de l'octet de statut

Le premier octet de la plupart des charges utiles ACK est un indicateur de statut :

| Octet | ASCII | Signification |
|---|---|---|
| `O` (0x4F) | OK | Opération acceptée / réussie |
| `E` (0x45) | ERROR | Erreur générale d'E/S ou de chemin |
| `B` (0x42) | BUSY | Un autre transfert est déjà en cours |
| `A` (0x41) | ABORT | Le transfert a été annulé |
| `U` (0x55) | UPLOAD | Le serveur est actuellement dans un transfert d'envoi |
| `D` (0x44) | DLOAD | Le serveur est actuellement dans un transfert de téléchargement |
| `L` (0x4C) | LOGIN | Connexion requise : l'authentification est activée et la socket n'est pas authentifiée (a14, `S_LOGIN`) |

### Taille des paquets

Les paquets d'envoi transportent exactement `PACKET_SIZE = 1024` octets de données par trame `UP` (le dernier paquet peut être plus court). Cette constante doit correspondre à `ESP3D_WS_TRANSFER_PACKET_SIZE` côté firmware.

---

## Diagrammes de flux de données

### (1) Poignée de main de connexion

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32 Firmware<br/>/wsdata handler

    Tool->>ESP: WebSocket upgrade (HTTP GET /wsdata, Sec-WebSocket-Protocol: esp3d-v1)
    ESP-->>Tool: 101 Switching Protocols
    ESP-->>Tool: TEXT "Welcome to ESP3D..." (welcome frame)
    opt --pwd PASSWORD (a14)
        Tool->>ESP: TEXT "[ESP500] json=yes pwd=<password>"
        ESP-->>Tool: JSON {"status":"ok","data":"user" or "admin"}
    end
    Note over Tool: Handshake complete - connection ready
```

**Authentification (a14) :** lorsque l'authentification est activée sur l'ESP, chaque socket `/wsdata` démarre en tant qu'invité. `open_session()` lit le message de bienvenue et, lorsque `--pwd` est fourni (mot de passe utilisateur ou administrateur), envoie `[ESP500] json=yes pwd=<password>` (toute commande ESP avec un `pwd=` valide authentifie la socket ; `[ESP500]` est utilisé parce qu'il répond au niveau résultant). Un mot de passe incorrect arrête l'outil avec `ERROR: Login failed`. Sans `--pwd`, `SR` est répondu par `RS` `L` : `status` affiche **LOGIN REQUIRED** (un refus, et non une absence de support V1), et le téléversement / le téléchargement / le roundtrip s'arrêtent avec une erreur explicite. Exemples : `python ws_transfer_test.py --host 192.168.1.100 --port 80 --pwd admin status`.

### (2) Sonde de capacités binaires (SR → RS)

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as Firmware ESP32

    Tool->>ESP: BINARY [SR] (make_frame SR, charge utile vide)
    alt RS reçue dans binary_timeout (3 s par défaut)
        ESP-->>Tool: BINARY [RS] payload[0]=status_byte, payload[1]=protocol_version
        Note over Tool: interpret_rs → binary_capable=True
    else Délai dépassé
        Note over Tool: interpret_rs → binary_capable=False, timeout=True
    end
```

La charge utile `RS` lorsque l'état est `OK` :
```
Byte 0    : status byte (S_OK = 'O')
Byte 1    : protocol version (1 = V1)
```

Lorsque l'état est `UPLOAD` ou `DLOAD` (un transfert reprenable est en cours), la charge utile RS transporte des données de progression étendues :
```
Byte 0    : status byte (S_UPLOAD or S_DLOAD)
Bytes 1-4 : total bytes (uint32 LE)
Bytes 5-8 : done bytes (uint32 LE)
Bytes 9-12: last packet ID (uint32 LE)
```

### (3) Flux d'envoi de fichier

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32 Firmware

    Tool->>ESP: [SU] path_len + path + name_len + name + file_size(u32 LE)
    ESP-->>Tool: [US] status=OK
    Note over Tool: Begin reading local file in 1024-byte chunks

    loop For each 1024-byte chunk
        Tool->>ESP: [UP] packet_id(u32 LE) + data(≤1024 B)
        ESP-->>Tool: [PU] status=OK + ack_packet_id(u32 LE)
    end

    Tool->>ESP: [EU] (no payload)
    ESP-->>Tool: [UE] status=OK

    Note over Tool: Upload complete
```

**Disposition de la charge utile SU :**
```
Byte 0       : len(path)
Bytes 1..N   : path (UTF-8)
Byte N+1     : len(filename)
Bytes N+2..M : filename (UTF-8)
Bytes M+1..  : file_size (uint32 little-endian)
```

### (4) Flux de téléchargement de fichiers

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as Firmware ESP32

    Tool->>ESP: [SD] path_len + path + name_len + name
    ESP-->>Tool: [DS] status=OK + file_size(u32 LE)

    loop Jusqu'à réception de ED
        ESP-->>Tool: [DP] packet_id(u32 LE) + data(≤1024 B)
        alt Paquet dans l'ordre
            Tool->>ESP: [PD] status=OK + packet_id(u32 LE)
        else Hors séquence
            Tool->>ESP: [NK] expected_packet_id(u32 LE)
            Note over ESP: Retransmission à partir de l'ID attendu
        end
    end

    ESP-->>Tool: [ED] (fin de fichier)
    Tool->>ESP: [DE] status=OK

    Note over Tool: Téléchargement terminé, fichier écrit sur le disque
```

### (5) Flux du test aller-retour

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32 Firmware

    Note over Tool: Single WebSocket session for both transfers

    Tool->>ESP: SR probe
    ESP-->>Tool: RS (binary capable)

    Note over Tool: Phase 1 - Upload
    Tool->>ESP: SU + UP packets + EU
    ESP-->>Tool: US + PU ACKs + UE

    Note over Tool: Phase 2 - Download
    Tool->>ESP: SD + PD ACKs + DE
    ESP-->>Tool: DS + DP packets + ED

    Note over Tool: MD5(original) == MD5(received)?
```

### (6) Flux de liste des fichiers (canal texte)

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as Firmware ESP32

    Note over Tool: Aucune sonde binaire SR/RS - chemin texte uniquement

    alt Chemin SD (commence par /sd)
        Tool->>ESP: TEXT "[ESP740]/sd/gcodes json=yes\n"
    else Chemin flash
        Tool->>ESP: TEXT "[ESP720]/ json=yes\n"
    end

    ESP-->>Tool: TEXT (une ou plusieurs trames contenant du JSON)
    Note over Tool: recv_json_document assemble les trames jusqu'à obtenir un JSON valide
    Note over Tool: print_listing_from_json affiche le résultat

    alt Option --text (mode ancien)
        Tool->>ESP: TEXT "[ESP720]/ \n"
        ESP-->>Tool: TEXT lignes (D:/dir  F:/file size)
        ESP-->>Tool: TEXT "Total:... Available:..."
        ESP-->>Tool: TEXT "ok"
    end
```

---

## Diagramme d'interaction des composants

```mermaid
graph LR
    subgraph Host ["Host (Developer Machine)"]
        CLI["ws_transfer_test.py<br/>CLI Tool"]
        PY["Python asyncio +<br/>websockets library"]
    end

    subgraph ESP32 ["ESP32 Pendant Firmware"]
        WS_SRV["WebSocket Data Service<br/>esp3d_ws_data_service.h<br/>/wsdata endpoint"]
        WS_CLIENT["WebSocket Client Module<br/>esp3d_websocket_client.h<br/>(outbound - not used here)"]
        HTTP["HTTP Service<br/>esp3d_http_service.h"]
        FLASH["Flash Filesystem<br/>esp3d_flash.h"]
        SD["SD Card<br/>esp3d_sd.h"]
        GCODE["GCode Host<br/>esp3d_gcode_host_service.h"]
    end

    CLI -->|"ws://host:port/wsdata"| PY
    PY <-->|"WebSocket frames<br/>Binary V1 Protocol"| WS_SRV
    WS_SRV <--> FLASH
    WS_SRV <--> SD
    HTTP <--> FLASH
    HTTP <--> SD
    WS_CLIENT -->|"outbound CNC connection"| GCODE
```

> **Note :** Cet outil se connecte au **serveur WebSocket** du firmware (`esp3d_ws_data_service`). Le **client WebSocket** distinct (`esp3d_websocket_client`) est un transport sortant utilisé par le boîtier de commande pour se connecter à un contrôleur CNC et n'a aucun rapport avec cet outil. Voir [`websocket_client`](websocket_client.md) pour le client sortant côté firmware et [`Network_&_Web_Services`](Network_and_Web_Services.md) pour l'architecture complète côté serveur.

---

## Gestion des erreurs

### `WsTransferError`

Une classe d'exception typée qui regroupe tous les échecs attendus au niveau du protocole. L'enveloppe `_run_async()` la capture et se termine avec le code `1` après avoir écrit dans `stderr`. Cela sépare les rejets propres du protocole (chemin incorrect, fichier manquant, serveur occupé) des erreurs Python ou réseau inattendues.

### Raisons d'échec ACK

| Statut | Signification | Détecté lors de |
|---|---|---|
| `E` ERROR | Fichier manquant, chemin invalide ou erreur d'entrée/sortie | Réponses SU, SD, UP, EU |
| `B` BUSY | Un autre transfert est déjà en cours | Réponses SU, SD |
| `A` ABORT | Le transfert a été interrompu | Réponses SU, SD |
| Opcode non concordant | Opcode de réponse inattendu reçu | Toute étape ACK |
| Charge utile vide | Trame ACK reçue sans octet de statut | Toute étape ACK |
| ID de paquet non concordant | L'ESP a accusé réception d'un ID de paquet différent de celui envoyé | Boucle UP/PU |
| Trame trop courte | En-tête de trame de moins de 4 octets | `parse_frame` |

### Arrêts sur erreur dans les réponses texte

L'utilitaire `recv_text_responses` reconnaît ces chaînes provenant de l'ESP comme des conditions d'erreur terminales (aucun `ok` final n'est attendu après elles) :

- `No SD` — Carte SD absente ou non montée
- `SD busy` — Carte SD utilisée par une autre opération
- `Flash not available` / `Flash partition not mounted`
- `Cannot open :` (correspondance de préfixe)
- `Path incorrect` / `Path inccorrect` (variante avec faute de frappe du firmware également gérée)

---

## Référence CLI

### Installation

```bash
pip install websockets
```

### Options globales

| Option | Valeur par défaut | Description |
|---|---|---|
| `--host` | `192.168.1.100` | Adresse IP du boîtier de commande ESP32 |
| `--port` | `8282` | Port WebSocket |
| `--binary-timeout` | `3.0` | Secondes d'attente de la réponse binaire SR→RS |
| `--skip-binary-check` | false | Ignore la sonde SR/RS avant l'envoi, le téléchargement ou le test aller-retour |

### Commandes

#### `status` — Sonde de capacités binaires

```bash
python ws_transfer_test.py --host 192.168.1.100 --port 8282 status
python ws_transfer_test.py --host 192.168.1.100 --port 8282 --binary-timeout 5 status
```

Effectue la vérification en deux étapes :
1. Mise à niveau WebSocket vers `/wsdata` avec le sous-protocole `esp3d-v1` — vérifie que le point de terminaison de données est présent et que le serveur accepte le sous-protocole
2. Sonde binaire SR → RS — confirme que le serveur répond au protocole binaire V1

#### `list` — Liste de répertoire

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

Utilise `[ESP720]` pour les chemins flash et `[ESP740]` pour les chemins SD. `/fs` est normalisé en `/` pour la compatibilité ESP720.

#### `upload` — Envoi de fichier

```bash
python ws_transfer_test.py --host 192.168.1.100 --port 8282 upload myfile.txt /fs
python ws_transfer_test.py --host 192.168.1.100 --port 8282 --skip-binary-check upload myfile.txt /fs
```

Exécute d'abord la sonde SR/RS (sauf avec `--skip-binary-check`), puis envoie le fichier en paquets de 1024 octets avec un accusé de réception par paquet.

#### `download` — Téléchargement de fichier

```bash
# Save as ./test.txt in the current directory (default)
python ws_transfer_test.py --host 192.168.1.100 --port 8282 download /fs test.txt

# Save to an explicit local path
python ws_transfer_test.py --host 192.168.1.100 --port 8282 download /fs test.txt ./received.txt
```

Exécute d'abord la sonde SR/RS (sauf avec `--skip-binary-check`), envoie les paquets avec un ACK par paquet et envoie un NAK pour tout paquet hors séquence.

#### `roundtrip` — Test d'intégrité

```bash
python ws_transfer_test.py --host 192.168.1.100 --port 8282 roundtrip myfile.txt /fs
```

Dans une seule session WebSocket : envoie le fichier, le retélécharge dans un fichier temporaire `.received`, calcule le MD5 des deux fichiers, affiche réussi/échoué, puis supprime le fichier temporaire en cas de succès. Se termine avec le code `1` en cas de non-concordance MD5.

---

## Flux du processus : machines à états internes

### Machine à états d'envoi

```mermaid
stateDiagram-v2
    [*] --> Connecting
    Connecting --> Probing : Ouverture WebSocket + message de bienvenue reçu
    Probing --> SendingSU : SR→RS OK (ou vérification ignorée)
    Probing --> Failed : RS non reçu / erreur
    SendingSU --> WaitingUS : Trame SU envoyée
    WaitingUS --> SendingPackets : US OK
    WaitingUS --> Failed : US ERROR / BUSY / ABORT
    SendingPackets --> WaitingPU : Paquet UP envoyé
    WaitingPU --> SendingPackets : PU OK (plus de données)
    WaitingPU --> SendingEU : PU OK (dernier paquet)
    WaitingPU --> Failed : PU ERROR / ID non concordant
    SendingEU --> WaitingUE : Trame EU envoyée
    WaitingUE --> Done : UE OK
    WaitingUE --> Failed : UE ERROR
    Done --> [*]
    Failed --> [*]
```

### Machine à états de téléchargement

```mermaid
stateDiagram-v2
    [*] --> Connecting
    Connecting --> Probing : WebSocket open + welcome received
    Probing --> SendingSD : SR→RS OK (or check skipped)
    Probing --> Failed : RS not received / error
    SendingSD --> WaitingDS : SD frame sent
    WaitingDS --> ReceivingPackets : DS OK (file_size known)
    WaitingDS --> Failed : DS ERROR / BUSY / ABORT
    ReceivingPackets --> CheckSequence : DP packet received
    CheckSequence --> SendingPD : In sequence → write chunk + send ACK
    CheckSequence --> SendingNAK : Out of sequence
    SendingNAK --> ReceivingPackets : NAK sent → await retransmit
    SendingPD --> ReceivingPackets : more packets expected
    ReceivingPackets --> SendingDE : ED end-of-file received
    SendingDE --> Done : DE sent
    Done --> [*]
    Failed --> [*]
```

---

## Dépendances

### Externes (Python)

| Paquet | Rôle |
|---|---|
| `websockets` | Client WebSocket asynchrone (`pip install websockets`) |
| `asyncio` | Runtime de coroutines pour toutes les opérations d'E/S asynchrones |
| `argparse` | Analyse des arguments de la CLI |
| `hashlib` | Calcul de somme de contrôle MD5 pour la comparaison aller-retour |
| `struct` | Empaquetage/désempaquetage binaire des en-têtes de trames et des champs de charge utile |
| `json` | Analyse des listes de répertoire JSON ESP720/ESP740 |
| `os`, `sys` | E/S fichiers, utilitaires de chemins et codes de sortie du processus |

### Équivalents côté firmware

| Composant firmware | Documentation | Relation |
|---|---|---|
| `esp3d_ws_data_service.h` | [`websocket_server`](websocket_server.md) | Le point de terminaison serveur `/wsdata` auquel cet outil se connecte |
| `esp3d_websocket_client.h` | [`websocket_client`](websocket_client.md) | Transport WS sortant pour CNC — distinct, non testé ici |
| `esp3d_flash.h` | [`Storage_&_Configuration`](Storage_and_Configuration.md) | Système de fichiers flash accédé côté serveur pendant l'envoi/le téléchargement |
| `esp3d_sd.h` | [`Storage_&_Configuration`](Storage_and_Configuration.md) | Carte SD accédée côté serveur pendant l'envoi/le téléchargement |
| `esp3d_ws_service.h` | [`Network_&_Web_Services`](Network_and_Web_Services.md) | Infrastructure sous-jacente du serveur WebSocket |

---

## Modules associés

| Module | Documentation | Remarques |
|---|---|---|
| Serial Bridge | [`tools_communication_clients_serial_bridge`](tools_communication_clients_serial_bridge.md) | Pont hôte ↔ série pour le débogage UART |
| BT Clients | [`tools_communication_clients_bt_clients`](tools_communication_clients_bt_clients.md) | Clients de test Bluetooth BLE/SPP |
| Firmware Simulator | [`tools_firmware_simulator`](tools_firmware_simulator.md) | Firmware CNC simulé pour les tests hors ligne |
| Serveur WebSocket | [`Network_&_Web_Services`](Network_and_Web_Services.md) | Serveur WS du firmware (`/wsdata`, `/ws`) |
| Client WebSocket | [`websocket_client`](websocket_client.md) | Transport WS sortant côté firmware vers le CNC |
| Transports de communication | [`Communication_Transports`](Communication_Transports.md) | Vue d'ensemble de tous les modules de transport du firmware |

---

## Notes d'utilisation

### Conventions de chemins

| Emplacement | Argument de chemin de l'outil | Commande ESP utilisée |
|---|---|---|
| Racine flash | `/` ou `/fs` | `ESP720` avec le chemin `/` |
| Sous-répertoire flash | `/subdir` | `ESP720` avec le chemin `/subdir` |
| Racine SD | `/sd` | `ESP740` avec le chemin `/sd` |
| Sous-répertoire SD | `/sd/gcodes` | `ESP740` avec le chemin `/sd/gcodes` |

> `/fs` est automatiquement normalisé en `/` pour les listes flash `ESP720`, conformément à la convention de racine VFS du firmware.

### Trames texte entrelacées

Le firmware peut envoyer des trames TEXT non sollicitées (mises à jour d'état, lignes de journal) à tout moment pendant un transfert binaire. L'utilitaire `recv_binary` ignore et affiche ces trames de manière transparente afin qu'elles ne corrompent jamais la machine à états du protocole binaire.

### Délai d'attente de la sonde binaire

Le `--binary-timeout` par défaut de 3 secondes est volontairement court. Si le serveur exécute une version sans gestionnaire de données activé, la trame RS n'arrivera jamais et un délai long bloquerait l'outil. Ne l'augmentez à 5–10 secondes que pour déboguer des conditions réseau lentes ou encombrées.

### Dépendance d'option de compilation

La capacité de transfert binaire `/wsdata` n'est présente que dans les versions du firmware où le service de données WebSocket est compilé. Consultez `docs/features/feature_resource_matrix.md` et les options du `CMakeLists.txt` du projet pour confirmer que la version cible inclut ce service avant d'exécuter les commandes d'envoi ou de téléchargement.
