---
title: "Module de transport Bluetooth Serial (BT SPP)"
---

# Module de transport Bluetooth Serial (BT SPP)

Le module `bluetooth_serial` implémente un transport **Bluetooth Classic Serial Port Profile (SPP)** pour le firmware du boîtier de commande ESP3D. Il fournit une liaison série sans fil vers un contrôleur de machine CNC (FluidNC, grbl, grblHAL) sans aucun câble, en utilisant le même pipeline de messages que les transports [Serial](serial_client.md) et [Socket Client](socket_client.md).

> **Porte de compilation :** l'ensemble du module n'est compilé que si `ESP3D_BT_SERIAL_FEATURE` est défini. Bluetooth et WiFi sont mutuellement exclusifs sur l'ESP32 (pas de PSRAM) ; voir [Contraintes de compilation](#contraintes-de-compilation).

---

## Table des matières

1. [Vue d'ensemble de l'architecture](#vue-densemble-de-larchitecture)
2. [Structure des composants](#structure-des-composants)
3. [Machine à états de connexion](#machine-à-états-de-connexion)
4. [Flux de données](#flux-de-données)
5. [Séquence d'initialisation](#séquence-dinitialisation)
6. [Logique de reconnexion](#logique-de-reconnexion)
7. [Découverte des appareils (scan)](#découverte-des-appareils-scan)
8. [Authentification et gestion du PIN](#authentification-et-gestion-du-pin)
9. [Configuration](#configuration)
10. [Paramètres NVS](#réglages-nvs)
11. [Valeurs de l'état de connexion](#valeurs-du-statut-de-connexion)
12. [Référence de l'API](#référence-de-lapi)
13. [Modèle de sûreté des threads](#modèle-de-sûreté-des-threads)
14. [Contraintes mémoire](#contraintes-mémoire)
15. [Contraintes de compilation](#contraintes-de-compilation)
16. [Modules associés](#modules-liés)

---

## Vue d'ensemble de l'architecture

Le module se situe dans la couche **Communication Transports**, aux côtés des clients série, BLE, USB-série, socket et WebSocket. Tous les transports partagent la même classe de base `ESP3DClient` et alimentent le même pipeline GCode.

```mermaid
graph TD
    subgraph "Plateforme centrale"
        CMD["esp3dCommands\n(dispatcheur de commandes)"]
        VAL["esp3dXValues\n(valeurs observables)"]
        SET["esp3dXSettings\n(paramètres NVS)"]
        GCH["esp3dGcodeHandler\n(protocole CNC)"]
    end

    subgraph "Transports de communication"
        SER["Client série\n(UART)"]
        BTS["ESP3DBTSerialClient\n(BT SPP) ← module actuel"]
        BLE["Client BT BLE\n(GATT)"]
        SOC["Client de socket\n(WiFi TCP)"]
    end

    subgraph "Pile Bluetooth (ESP-IDF)"
        GAP["Couche GAP\nesp_bt_gap_*"]
        SPP["Couche SPP\nesp_spp_*"]
        BTC["Contrôleur BT\nesp_bt_controller_*"]
        BDR["Pile Bluedroid\nesp_bluedroid_*"]
    end

    subgraph "Couche UI"
        SCN["scan_bt_screen\n(sélecteur d'appareil)"]
        SET_SCN["settings_list_screen\n(config. adresse / PIN)"]
        CON_SCN["connection_status_screen\n(état en direct)"]
    end

    BTS -->|"process() / handle()"| CMD
    BTS -->|"set_value(connection_status)"| VAL
    BTS -->|"readString / writeString"| SET
    BTS -->|"getInitCommand()"| GCH

    BTS -->|"esp_bt_gap_register_callback"| GAP
    BTS -->|"esp_spp_enhanced_init\nesp_spp_connect\nesp_spp_write"| SPP
    GAP -->|"Callbacks GAP"| BTS
    SPP -->|"Callbacks SPP"| BTS

    SPP --> BTC
    GAP --> BDR
    BTC --> BDR

    SCN -->|"btSerialClient.scan()"| BTS
    SET_SCN -->|"setCurrentAddress/Name"| BTS
    CON_SCN -->|"s'abonne à connection_status"| VAL

    style BTS fill:#4a90d9,color:#fff,stroke:#2c6fad
```

---

## Structure des composants

```mermaid
classDiagram
    class ESP3DClient {
        <<abstract base>>
        +begin() bool
        +handle()
        +end()
        +flush()
        +process(msg) void
        +addRxData(msg) bool
        +addTxData(msg) bool
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +enqueueTxByPriority(msg) bool
        +clearRxQueue() bool
        +clearTxQueue() bool
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        -_rx_queue deque
        -_tx_queue deque
        -_rx_mutex pthread_mutex_t*
        -_tx_mutex pthread_mutex_t*
    }

    class ESP3DBTSerialClient {
        +begin() bool
        +handle()
        +end()
        +process(msg) void
        +flush()
        +connect() bool
        +disconnect() bool
        +scan(devices) bool
        +isConnected() bool
        +canSendData() bool
        +clearBondedDevices() bool
        +clearTargetDevice() bool
        +setCurrentName(name) bool
        +setCurrentAddress(addr) bool
        +getCurrentName() const char*
        +getCurrentAddress() const char*
        +sppWriteSafe(data, size) esp_err_t
        +resetInitCommand()
        +isReconnectActive() bool
        -_connection_state ConnectionState
        -_spp_handle int
        -_rxBuffer uint8_t*
        -_rxBufferPos size_t
        -_autoconnect bool
        -_reconnect_attempts uint8_t
        -_reconnect_delay_ms uint32_t
        -_init_command_sent bool
        -_auth_failed_ volatile bool
        -_connection_closing volatile bool
        -_connection_mutex pthread_mutex_t
        -_rxbuf_mutex pthread_mutex_t
        -_tx_mutex pthread_mutex_t
        -_rx_mutex pthread_mutex_t
        -sendInitCommand()
        -setConnectionState(state)
        -sppCallback(event, param)
        -esp_bt_gap_cb(event, param)
    }

    class ConnectionState {
        <<enumeration>>
        DISCONNECTED
        CONNECTING
        STABILIZING
        CONNECTED
    }

    class BTDevice {
        +addr esp_bd_addr_t
        +name std::string
        +rssi int8_t
    }

    class esp3d_bt_serial_config_t {
        +spp_channel uint32_t
        +device_name char[32]
        +discoverable bool
        +connectable bool
        +scan_duration uint16_t
        +rx_buffer_size size_t
        +tx_buffer_size size_t
    }

    ESP3DBTSerialClient --|> ESP3DClient : hérite de
    ESP3DBTSerialClient --> ConnectionState : utilise
    ESP3DBTSerialClient --> BTDevice : détecte / stocke
    ESP3DBTSerialClient --> esp3d_bt_serial_config_t : configuré par
```

### Fichiers principaux

| Fichier | Rôle |
|---|---|
| `esp3d_bt_serial_client.h` | Déclaration de la classe `ESP3DBTSerialClient` |
| `esp3d_bt_serial_client.cpp` | Implémentation complète – cycle de vie, callbacks GAP/SPP, gestion des files |
| `esp3d_bt_serial_config.h` | Structure `esp3d_bt_serial_config_t` + extern `esp3dBTSerialConfig` |
| `esp3d_bt_device.h` | Structure `BTDevice` (résultat de scan : adresse, nom, RSSI) |

---

## Machine à états de connexion

Le client suit la liaison à travers quatre états. Les transitions sont déclenchées par les callbacks SPP et GAP arrivant sur la tâche BTC de Bluedroid.

```mermaid
stateDiagram-v2
    [*] --> DISCONNECTED : begin() / end()

    DISCONNECTED --> CONNECTING : connect() appelé\nadresse valide dans NVS

    CONNECTING --> STABILIZING : ESP_SPP_OPEN_EVT réussi\nhandle = valide
    CONNECTING --> DISCONNECTED : échec de ESP_SPP_OPEN_EVT\nou ESP_SPP_CLOSE_EVT pendant CONNECTING\n(appairage obsolète supprimé)

    STABILIZING --> CONNECTED : CONNECTION_STABILIZATION_DELAY_MS écoulé (500 ms)\ncanSendData() déclenche sendInitCommand()
    STABILIZING --> DISCONNECTED : ESP_SPP_CLOSE_EVT

    CONNECTED --> DISCONNECTED : ESP_SPP_CLOSE_EVT\nou échec de ESP_SPP_WRITE_EVT (pas de connexion)\nou échec d'authentification (ESP_BT_GAP_AUTH_CMPL_EVT)

    DISCONNECTED --> CONNECTING : Reconnexion automatique\n(jusqu'à 5 tentatives, back-off exponentiel)
```

**Effets des états :**

| Transition | Effet de bord |
|---|---|
| `→ DISCONNECTED` | File TX vidée immédiatement ; `_spp_handle = -1` |
| `→ CONNECTING` | Horodatages remis à zéro ; `connection_status = "T"` |
| `→ STABILIZING` | Horodatage de connexion enregistré ; `connection_status = "C"` |
| `→ CONNECTED` | `sendInitCommand()` appelé (chaîne d'init du gestionnaire GCode) |
| Échec d'authentification `→ DISCONNECTED` | `autoconnect = false` ; `connection_status = "A"` |

---

## Flux de données

### Chemin de réception (CNC → boîtier de commande)

```mermaid
sequenceDiagram
    participant CNC as Machine CNC
    participant SPP as Pile SPP ESP-IDF<br/>(tâche BTC)
    participant CB as sppCallback()<br/>ESP_SPP_DATA_IND_EVT
    participant BUF as _rxBuffer<br/>(accumulation)
    participant RXQ as File RX<br/>(ESP3DClient)
    participant HDL as handle()<br/>(tâche de boucle principale)
    participant CMD as esp3dCommands

    CNC->>SPP: Trame Bluetooth
    SPP->>CB: Rappel DATA_IND_EVT
    CB->>BUF: Verrouiller _rxbuf_mutex<br/>ajout octet par octet
    alt caractère de fin détecté (\n ou \r)
        BUF->>RXQ: pushMsgToRxQueue()
        Note over BUF: _rxBufferPos réinitialisé
    else tampon plein (débordement)
        BUF->>RXQ: vidage du tampon partiel vers pushMsgToRxQueue()
    end
    CB-->>SPP: Déverrouiller _rxbuf_mutex

    loop interrogation de handle()
        HDL->>HDL: Vérification de RX_FLUSH_TIMEOUT_MS (1500 ms)<br/>vidage de la ligne partielle obsolète
        HDL->>RXQ: getRxMsgsCount() > 0 ?
        RXQ-->>HDL: msg
        HDL->>CMD: esp3dCommands.process(msg)
    end
```

> **Politique d'éviction de la file RX :** lorsque la file est pleine, les messages les plus anciens sont supprimés pour faire de la place—ils ne sont jamais traités depuis l'intérieur du callback BTC, ce qui évite les appels réentrants à l'API BT et les blocages de la pile causés par des commandes `[ESP]` lourdes.

### Chemin de transmission (boîtier de commande → CNC)

```mermaid
sequenceDiagram
    participant CMD as esp3dCommands<br/>/ Hôte GCode
    participant PROC as process()
    participant TXQ as File TX<br/>(ESP3DClient)
    participant HDL as handle()<br/>(tâche de la boucle principale)
    participant SPP as sppWriteSafe()<br/>esp_spp_write()
    participant CNC as Machine CNC

    CMD->>PROC: ESP3DMessage (normal ou haute priorité)
    PROC->>PROC: canSendData()?
    alt pas prêt
        PROC->>PROC: deleteMsg() - jeté
    else prêt
        PROC->>TXQ: enqueueTxByPriority()<br/>haute priorité → devant, normal → derrière
    end

    loop handle() boucle principale
        HDL->>HDL: canSendData()?
        HDL->>TXQ: popTx()
        TXQ-->>HDL: msg
        HDL->>SPP: sppWriteSafe(data, size)
        Note over SPP: détient _connection_mutex<br/>vérifie l'état de manière atomique
        SPP->>CNC: trame Bluetooth SPP
    end
```

---

### Modifications du transport a14 (partagées avec les autres clients)

- **Réponses propres envoyées immédiatement.** Une commande reçue sur cette liaison (`[ESP400]`, `[ESP0]`, `[ESP740]`…) s'exécute dans la tâche qui vide également la file TX de ce client ; sa réponse longue, mise en file ligne après ligne, dépassait donc la limite de taille TX et était coupée. Les messages reçus passent désormais par `processRxMsg()` (au lieu de `esp3dCommands.process()`), et `process()` appelle d'abord `sendOwnAnswer()` : une réponse produite dans ce contexte est écrite immédiatement (après les messages déjà en file, ordre conservé). Les journaux et les messages provenant d'autres tâches conservent le chemin mis en file. L'écriture du transport est factorisée dans `writeTxMsg()`, partagée entre le vidage TX de `handle()` et ce chemin direct.
- **Admission en faible mémoire.** Chaque ligne reçue passe d'abord par `rxAdmit()` ; une ligne refusée est supprimée volontairement (signalée comme traitée, sans journal d'erreur). Les échecs d'allocation dans le chemin RX appellent `esp3d_rx_line_lost()`.
- **Lignes TX perdues.** Une erreur d'écriture (ou une file TX pleine) appelle `esp3d_tx_line_lost()` : sur la liaison CNC, le `ok` de cette ligne n'arrivera jamais (S21), donc l'hôte gcode réinitialise son flux et arrête les flux.

Voir [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), « Lost Lines, Input Overflow and Resets », et [esp3d_core.md](esp3d_core.md) (garde d'admission en faible mémoire).

---

## Séquence d'initialisation

```mermaid
sequenceDiagram
    participant APP as ESP3DX::begin()
    participant CLI as btSerialClient.begin()
    participant ESP as API BT ESP-IDF
    participant GAP as Callback GAP
    participant SPP as Callback SPP
    participant GCH as esp3dGcodeHandler

    APP->>CLI: begin()
    CLI->>CLI: configure(esp3dBTSerialConfig)
    CLI->>CLI: malloc(_rxBuffer)
    CLI->>CLI: pthread_mutex_init x4
    CLI->>ESP: esp_bt_controller_mem_release(BLE)<br/>libère la RAM BLE - non nécessaire
    CLI->>ESP: esp_bt_controller_init(CLASSIC_BT)
    CLI->>ESP: esp_bt_controller_enable(CLASSIC_BT)
    CLI->>ESP: esp_bluedroid_init_with_cfg(ssp_en=false)
    CLI->>ESP: esp_bluedroid_enable()
    CLI->>ESP: esp_bt_gap_register_callback()
    CLI->>ESP: esp_bt_gap_set_device_name(hostname)
    CLI->>ESP: esp_spp_register_callback()
    CLI->>ESP: esp_spp_enhanced_init(MODE_CB)
    CLI->>CLI: connect() appelle esp_spp_connect()
    Note over CLI: connection_status = 'T'

ESP-->>SPP: ESP_SPP_OPEN_EVT réussi
    SPP->>CLI: setConnectionState(STABILIZING)
    Note over CLI: connection_status = 'C'

    Note over CLI: attendre 500 ms dans l'état STABILIZING
    CLI->>CLI: canSendData() déclenche CONNECTED
    CLI->>GCH: getInitCommand()
    CLI->>ESP: esp_spp_write(initCmd)
    Note over CLI: _init_command_sent = true
    GCH->>GCH: resetStartupCommandsSent()
```

---

## Logique de reconnexion

Le module met en œuvre une stratégie de reconnexion avec **back-off exponentiel**, entièrement pilotée par l'interrogation de `handle()` — aucune tâche de reconnexion en arrière-plan.

```mermaid
flowchart TD
    A([gestionnaire appelé]) --> B{_started ?}
    B -- Non --> Z([retour])
    B -- Oui --> C{canSendData ?}
    C -- Oui --> D[Traiter les files RX et TX]
    D --> E{_autoconnect ?}
    C -- Non --> E

    E -- Non --> Z
    E -- Oui --> F{state == DISCONNECTED ?}
    F -- Non --> Z
    F -- Oui --> G{_reconnect_active ?}

    G -- Non --> H[Init : attempts=0<br/>delay=5000 ms<br/>enregistrer l'horodatage]
    H --> I{attempts inférieur à 5<br/>ET délai écoulé ?}
    G -- Oui --> I

    I -- Non --> Z
    I -- Oui --> J["connect()<br/>attempts++<br/>delay multiplié par 2"]
    J --> K{attempts >= 5 ?}
    K -- Non --> Z
    K -- Oui --> L[Réinitialiser les compteurs<br/>autoconnect = false<br/>connection_status = '?']
    L --> Z
```

**Plan de back-off :**

| Tentative | Délai avant la tentative |
|---|---|
| 1 | 5 s |
| 2 | 10 s |
| 3 | 20 s |
| 4 | 40 s |
| 5 | 80 s |
| — | Reconnexion automatique désactivée, `connection_status = "?"` |

> `_autoconnect` est définitivement désactivé après un **échec d'authentification** (`ESP_BT_GAP_AUTH_CMPL_EVT` non succès). L'utilisateur doit reconfigurer le PIN et lancer manuellement une nouvelle connexion.

---

## Découverte des appareils (scan)

La méthode `scan()` est appelée par l'écran d'interface [`scan_bt_screen`](UI_Framework_and_Screens.md). Elle est **bloquante** pendant toute la durée de l'interrogation (durée du scan + 10 s de marge de sécurité).

```mermaid
sequenceDiagram
    participant UI as scan_bt_screen<br/>bt_scan_task
    participant CLI as btSerialClient.scan()
    participant GAP as esp_bt_gap_*
    participant CB as esp_bt_gap_callback

    UI->>CLI: scan(devices)
    CLI->>CLI: effacer discovered_devices
    CLI->>GAP: esp_bt_gap_register_callback()
    CLI->>GAP: esp_bt_gap_start_discovery(GENERAL_INQUIRY, duration)

    loop Jusqu'à scan_completed ou expiration du délai
        CLI->>CLI: attendre 100 ms
        GAP-->>CB: DISC_RES_EVT (appareil trouvé)
        CB->>CB: analyser l'EIR pour le nom et le RSSI
        CB->>CB: mettre à jour ou ajouter à discovered_devices[]
        alt nom absent de l'EIR
            CB->>GAP: esp_bt_gap_read_remote_name()
            GAP-->>CB: READ_REMOTE_NAME_EVT
            CB->>CB: mettre à jour le nom dans discovered_devices[]
        end
        GAP-->>CB: DISC_STATE_CHANGED_EVT STOPPED
        CB->>CLI: _scan_completed = true
    end

    CLI-->>UI: appareils via sémantique de déplacement
```

**Déduplication des résultats de scan :** les appareils sont identifiés par `esp_bd_addr_t`. Les signalements en double mettent à jour le nom et le RSSI de l'entrée existante. La liste est limitée à `ESP3D_BT_MAX_SCAN_RESULTS` entrées.

---

## Authentification et gestion du PIN

Le module utilise une **authentification par PIN de type ancien** (SSP désactivé : `ssp_en = false` dans la configuration Bluedroid) :

```mermaid
sequenceDiagram
    participant BT as Contrôleur BT
    participant GAP as esp_bt_gap_callback
    participant NVS as esp3dXSettings

    BT->>GAP: ESP_BT_GAP_PIN_REQ_EVT
    GAP->>NVS: readString(esp3d_btserial_pin)
    alt PIN vide ou non défini
        NVS-->>GAP: chaîne vide
        GAP->>GAP: valeur par défaut "1234"
    else PIN configuré
        NVS-->>GAP: chaîne PIN configurée
    end
    GAP->>BT: esp_bt_gap_pin_reply(bda, true, len, pin_code)

    BT->>GAP: ESP_BT_GAP_AUTH_CMPL_EVT
    alt succès
        GAP->>GAP: journaliser le succès de l'authentification
    else échec
        GAP->>GAP: _auth_failed_ = true<br/>_autoconnect = false<br/>connection_status = "A"
        GAP->>GAP: setConnectionState(DISCONNECTED)
    end
```

> **Course critique échec d'authentification / CLOSE_EVT :** `_auth_failed_` est un `volatile bool` écrit par la tâche GAP avant que `ESP_SPP_CLOSE_EVT` ne se déclenche sur la tâche BTC. `sppCallback()` le lit pour supprimer la mise à jour dupliquée du statut `"?"` et pour éviter l'effacement de l'appairage lorsque l'échec d'authentification a déjà été traité.

---

## Configuration

Le module est configuré via la structure `esp3d_bt_serial_config_t`. L'instance par défaut propre à la carte, `esp3dBTSerialConfig`, est définie dans le fichier `bt_services_def.h` de la carte.

```c
typedef struct {
    uint32_t spp_channel;      // SPP channel number (typically 1)
    char     device_name[32];  // Pendant's own BT name (overridden by NVS hostname at begin())
    bool     discoverable;     // Whether the pendant is visible to other devices
    bool     connectable;      // Whether the pendant accepts incoming connections
    uint16_t scan_duration;    // Inquiry scan length in seconds
    size_t   rx_buffer_size;   // Line accumulation buffer in bytes
    size_t   tx_buffer_size;   // TX buffer size in bytes (reference only)
} esp3d_bt_serial_config_t;
```

**Surcharges appliquées à l'exécution dans `begin()` :**
- `device_name` est écrasé avec la valeur du réglage NVS `esp3d_hostname` (par ex. `"PibotCNC"`).
- `rx_buffer_size` détermine l'allocation dans le tas pour `_rxBuffer` ; la taille maximale de la file RX est fixée en dur à 4096 octets via `setRxMaxSize(4096)`.

---

## Réglages NVS

Le module lit et écrit les réglages suivants, stockés dans NVS, via [`ESP3DSettings`](Core_Platform_and_Infrastructure.md) :

| Index du réglage | Rôle | Lu par | Écrit par |
|---|---|---|---|
| `esp3d_btserial_address` | Adresse MAC de l'appareil cible (`"AA:BB:CC:DD:EE:FF"`) | `connect()` | `setCurrentAddress()` |
| `esp3d_btserial_name` | Nom lisible de l'appareil cible | `connect()` | `setCurrentName()`, `clearTargetDevice()` |
| `esp3d_btserial_pin` | Code PIN pour l'authentification | `esp_bt_gap_cb()` PIN_REQ_EVT | Écran de réglages de l'interface |
| `esp3d_hostname` | Nom Bluetooth diffusé par le boîtier de commande lui-même | `begin()` | — |

L'analyse de l'adresse MAC tolère trois formats : `AA:BB:CC:DD:EE:FF`, `AA-BB-CC-DD-EE-FF` et `AABBCCDDEEFF`.

---

## Valeurs du statut de connexion

Le module définit `ESP3DValuesIndex::connection_status` via `esp3dXValues.set_value()`. Ces valeurs sont utilisées par l'écran d'interface [`connection_status_screen`](UI_Framework_and_Screens.md) et par le `ConnectionStatusComponent`.

| Valeur | Signification |
|---|---|
| `"T"` | **Tentative** – connexion SPP initiée (`connect()` appelée ou `SPP_CL_INIT_EVT`) |
| `"C"` | **Connecté** – lien SPP ouvert (`ESP_SPP_OPEN_EVT` réussi) |
| `"?"` | **Déconnecté** – lien interrompu (`ESP_SPP_CLOSE_EVT`) ou nombre maximal de reconnexions atteint |
| `"A"` | **Échec d'authentification** – PIN incorrect (`ESP_BT_GAP_AUTH_CMPL_EVT` en échec) |

`server_status` (mis à `"?"` à la déconnexion, puis à `"C"` par le gestionnaire GCode après confirmation de la commande d'initialisation) suit le même modèle que les transports série et socket — voir [`CNC_Firmware_Integration`](CNC_Firmware_Integration.md).

---

## Référence de l'API

### Cycle de vie

| Méthode | Description |
|---|---|
| `begin()` | Initialise la pile BT (contrôleur → Bluedroid → GAP → SPP), alloue les tampons et démarre la connexion. Retourne `false` en cas d'échec d'initialisation de la pile. |
| `handle()` | Vide les files RX/TX, évacue les lignes partielles lorsque le délai est dépassé et pilote la machine à états de reconnexion. Doit être appelée fréquemment depuis la tâche de la boucle principale. |
| `end()` | Arrêt ordonné : désinitialise SPP → Bluedroid → contrôleur BT, puis détruit les mutex et libère `_rxBuffer`. Sans risque même si le module n'a pas été démarré. |
| `flush()` | Sans effet (obsolète). L'émission TX est entièrement pilotée par `handle()`. |

### Contrôle de la connexion

| Méthode | Description |
|---|---|
| `connect()` | Lit l'adresse MAC depuis NVS et appelle `esp_spp_connect()`. Déconnecte d'abord si une connexion existe déjà. |
| `disconnect()` | Désactive la reconnexion automatique et appelle `esp_spp_disconnect()`. |
| `isConnected()` | Retourne `true` si `_spp_handle != -1` (handle attribué par `ESP_SPP_OPEN_EVT`). |
| `canSendData()` | Vérification sûre pour les threads : retourne `true` uniquement en CONNECTED, ou lorsque le délai de STABILIZING est écoulé. Déclenche la transition vers CONNECTED une fois le délai passé. |
| `clearTargetDevice()` | Efface l'adresse et le nom dans NVS et désactive la reconnexion automatique. Utilisée par l'action de réglage "Forget BT host". |
| `clearBondedDevices()` | Supprime tous les appareils appairés de la liste d'appairage du contrôleur BT. Appelée automatiquement sur CLOSE sans OPEN pendant l'état CONNECTING (récupération d'un appairage obsolète). |

### Découverte des appareils

| Méthode | Description |
|---|---|
| `scan(devices)` | Scan d'interrogation bloquant. Remplit le vecteur `devices` avec des entrées `BTDevice`. Retourne `false` en cas de délai dépassé ou d'erreur de la pile. |
| `getScanMaxDuration()` | Retourne le délai total en ms pour `scan()` : `(scan_duration + 10) * 1000`. |

### Gestion des messages

| Méthode | Description |
|---|---|
| `process(msg)` | Point d'entrée depuis `esp3dCommands`. Vérifie `canSendData()` et met le message en file TX avec priorité. Jette le message si le module n'est pas prêt. |
| `pushMsgToRxQueue(buf, size)` | Emballe un tampon brut dans un `ESP3DMessage` et le met en file RX. Évince les entrées les plus anciennes en cas de dépassement. |
| `isEndChar(ch)` | Retourne `true` pour `'\n'` ou `'\r'` — détection du terminateur de ligne pour le cadrage des messages. |

### Utilitaires

| Méthode | Description |
|---|---|
| `bda2str(bda, str, size)` | Convertit une adresse BT binaire en chaîne `"XX:XX:XX:XX:XX:XX"`. |
| `str2bda(str, bda)` | Analyse une chaîne MAC (formats à deux-points, à tirets ou hexadécimal brut) et produit un `esp_bd_addr_t` binaire. |
| `rssi_to_percentage(rssi)` | Convertit un RSSI en dBm (−100 à −30) en puissance de signal de 0 à 100 %. |
| `setCurrentName(name)` | Enregistre le nom lisible dans NVS et met à jour `_current_name`. |
| `setCurrentAddress(addr)` | Enregistre l'adresse MAC dans NVS et met à jour `_current_address`. |

---

## Modèle de sûreté des threads

Le module s'exécute simultanément dans deux contextes d'exécution :

| Contexte | S'exécute sur | Accède à |
|---|---|---|
| **Tâche de la boucle principale** | `handle()`, `process()` | files TX/RX, état de reconnexion, évacuation de `_rxBuffer` |
| **Tâche BTC de Bluedroid** | callbacks GAP et SPP | `_spp_handle`, `_rxBuffer`, `_connection_state`, files |

Quatre mutex pthread coordonnent les accès concurrents :

```mermaid
graph LR
    subgraph Mutex
        TXM["_tx_mutex\nfile d'attente TX de la classe de base"]
        RXM["_rx_mutex\nfile d'attente RX de la classe de base"]
        CNX["_connection_mutex\n_spp_handle, _connection_state\n_connection_closing, horodatages"]
        RXB["_rxbuf_mutex\n_rxBuffer et _rxBufferPos\naccumulation uniquement"]
    end

    subgraph "Tâche de la boucle principale"
        HDL["handle()"]
        SND["sppWriteSafe()"]
    end

    subgraph "Tâche BTC (rappels)"
        SPP_CB["sppCallback()"]
        GAP_CB["esp_bt_gap_cb()"]
    end

    HDL --- TXM
    HDL --- RXM
    HDL --- RXB
    SND --- CNX
    SPP_CB --- CNX
    SPP_CB --- RXB
    GAP_CB --- CNX
```

> **Ordre d'arrêt (`end()`) :** la pile BT (`esp_spp_deinit()` → `esp_bluedroid_disable()` → `esp_bt_controller_deinit()`) est démantelée **avant** la destruction des mutex et la libération de `_rxBuffer`. Cela empêche les callbacks en cours d'écrire dans de la mémoire déjà libérée — cela remplace l'attente aveugle de 1000 ms de la version précédente, qui n'arrêtait pas les callbacks et n'attendait pas leur achèvement.

---

## Contraintes mémoire

> Ce module fonctionne sur un **ESP32 à mémoire limitée** avec environ **10 KB de tas utilisable** en mode Bluetooth.

| Ressource | Taille / remarques |
|---|---|
| `_rxBuffer` | `rx_buffer_size` octets — alloué dans le tas dans `begin()`, libéré dans `end()` |
| Taille maximale de la file RX | 4096 octets, définie via `setRxMaxSize(4096)` |
| `discovered_devices` | `std::vector<BTDevice>`, limitée à `ESP3D_BT_MAX_SCAN_RESULTS` ; libérée après le scan par sémantique de déplacement et `shrink_to_fit()` |
| Tampon de liste d'appairage | `malloc(sizeof(esp_bd_addr_t) * N)` temporaire dans `clearBondedDevices()`, libéré immédiatement après usage |
| Récupération de mémoire BLE | `esp_bt_controller_mem_release(ESP_BT_MODE_BLE)` dans `begin()` récupère environ 60 KB |

**Modèle de garde d'allocation (appliqué partout) :**
```c
uint8_t* buf = (uint8_t*)malloc(size);
if (!buf) {
    esp3d_log_e("alloc failed (free=%u largest=%u)",
                heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
                heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL));
    return false;
}
```

Consultez [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) pour la procédure générale relative à la fragmentation.

---

## Contraintes de compilation

```mermaid
graph TD
    F1["ESP3D_BT_SERIAL_FEATURE ON"]
    F2["ESP3D_BT_BLE_FEATURE ON"]
    F3["ESP3D_WIFI_FEATURE ON"]
    F4["SOCKET_CLIENT_SERVICE ON"]

    F1 -- "mutuellement exclusifs\npas de PSRAM, radio partagée" --> F3
    F2 -- "mutuellement exclusifs\npas de PSRAM, radio partagée" --> F3
    F1 -- "mutuellement exclusifs\nles deux nécessitent une radio BT" --> F2
    F4 -- "mutuellement exclusifs\nWiFi requis pour TCP" --> F1

    style F1 fill:#4a90d9,color:#fff
    style F3 fill:#e07040,color:#fff
    style F2 fill:#888,color:#fff
    style F4 fill:#888,color:#fff
```

- **BT Serial + WiFi :** ne peuvent pas être actifs simultanément sur l'ESP32 standard (sans PSRAM). Contrainte appliquée par `cmake/sanity_check.cmake`.
- **BT Serial + BT BLE :** un seul mode BT peut être actif à la fois. La mémoire BLE est explicitement libérée dans `begin()` via `esp_bt_controller_mem_release(ESP_BT_MODE_BLE)`.
- **BT Serial + Socket Client :** Socket Client nécessite WiFi, ce qui est incompatible avec BT.
- **Mémoire récupérée dans `begin()`:** la libération de la RAM du mode BLE est la condition préalable qui permet à la pile BT Classic de tenir dans la DRAM disponible.

Reportez-vous à [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) pour la matrice complète de compatibilité des fonctionnalités et la comptabilisation des tickets de ressources.

---

## Modules liés

| Module | Relation |
|---|---|
| [`serial_client`](serial_client.md) | Transport UART frère — même base `ESP3DClient`, même modèle de file d'attente et de commande d'initialisation |
| [`bluetooth_ble`](bluetooth_ble.md) | Transport BLE/GATT frère — exclusif de ce module à la compilation |
| [`socket_client`](socket_client.md) | Transport TCP WiFi frère — exclusif de ce module à la compilation |
| [`Core_Platform_&_Infrastructure`](Core_Platform_and_Infrastructure.md) | Classe de base `ESP3DClient`, `ESP3DMessage`, `ESP3DSettings`, `ESP3DValues` |
| [`CNC_Firmware_Integration`](CNC_Firmware_Integration.md) | `esp3dGcodeHandler.getInitCommand()` et `resetStartupCommandsSent()` utilisés par `sendInitCommand()` |
| [`UI_Framework_&_Screens`](UI_Framework_and_Screens.md) | `scan_bt_screen` (sélection de l'appareil), `settings_list_screen` (code PIN/adresse), `connection_status_screen` (état en direct) |
| [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Compromis de ressources BT vs. WiFi et combinaisons d'indicateurs de fonctionnalité |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Conduite à tenir concernant la fragmentation du tas pour le mode BT (~10 Ko de tas disponible) |
| [`docs/architecture/connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Séquence d'initialisation partagée et modèle d'état `"U"/"T"/"C"/"?"` communs à tous les transports |
