---
title: "Module Bluetooth BLE (`bluetooth_ble`)"
---

# Module Bluetooth BLE (`bluetooth_ble`)

Le module `bluetooth_ble` fournit un transport **BLE GATT Client** pour le boîtier de commande CNC ESP32. Il permet au boîtier de commande de communiquer avec des contrôleurs CNC (par exemple BTT SKR Pico) via Bluetooth Low Energy, en utilisant un protocole UART-over-BLE. C'est l'une des quatre options de transport indépendantes, aux côtés de la série, BT Serial (SPP) et Socket Client — voir [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) pour le modèle de connexion partagé.

> ⚠️ **Contrainte matérielle :** Bluetooth et WiFi sont mutuellement exclusifs sur les cartes prises en charge (pas de PSRAM). Un seul transport radio peut être actif à la fois. Voir `cmake/sanity_check.cmake`.

---

## 1. Aperçu du module

| Propriété | Valeur |
|---|---|
| **Chemin source** | `main/modules/bt_ble/` |
| **Garde de fonctionnalité** | `ESP3D_BT_BLE_FEATURE` |
| **Rôle** | Client GATT (côté boîtier de commande), se connecte à un serveur BLE CNC distant |
| **Protocole** | UART-over-BLE via le service UUID `0xFFF0` |
| **Enum du mode radio** | `ESP3DRadioMode::bluetooth_ble` (= 5) |
| **Singleton global** | `btBleClient` (`ESP3DBTBleClient`) |
| **Limite de scan** | `ESP3D_BT_MAX_SCAN_RESULTS` = 20 appareils |
| **MTU par défaut** | 247 octets (maximum du module BTT) |

### Fichiers source

| Fichier | Responsabilité |
|---|---|
| `esp3d_bt_ble_client.h` | Déclaration de la classe `ESP3DBTBleClient`, API publique |
| `esp3d_bt_ble_client.cpp` | Callbacks GAP/GATTC, cycle de vie, chemin de données TX/RX |
| `esp3d_bt_ble_config.h` | Structure de configuration `esp3d_bt_ble_config_t` |
| `boards/*/components/bsp/bt_ble_def.h` | Instance de configuration par défaut propre à la carte |

---

## 2. Architecture

### 2.1 Hiérarchie des classes et contexte

```mermaid
classDiagram
    class ESP3DClient {
        +begin()
        +handle()
        +end()
        +flush()
        +process(msg)
        +addRxData(msg)
        +addTxData(msg)
        +popRx() ESP3DMessage
        +popTx() ESP3DMessage
        +clearRxQueue()
        +clearTxQueue()
        +enqueueTxByPriority(msg)
        -_rx_queue deque
        -_tx_queue deque
        -_rx_mutex pthread_mutex_t*
        -_tx_mutex pthread_mutex_t*
    }

    class ESP3DBTBleClient {
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +scan(devices) bool
        +connect() bool
        +disconnect() bool
        +isConnected() bool
        +canSendData() bool
        +clearTargetDevice() bool
        +clearBondedDevices() bool
        +pushMsgToRxQueue(msg, size) bool
        +esp_ble_gap_cb(event, param)
        +esp_ble_gattc_cb(event, gattc_if, param)
        -_config esp3d_bt_ble_config_t*
        -_gattc_if esp_gatt_if_t
        -_conn_id uint16_t
        -_mtu uint16_t
        -_uart_ready bool
        -_rxBuffer uint8_t*
        -_rxbuf_mutex pthread_mutex_t
        -_autoconnect bool
        -_reconnect_attempts uint8_t
        -_init_command_sent bool
    }

    class esp3d_bt_ble_config_t {
        +device_name char[32]
        +scan_duration uint16_t
        +rx_buffer_size size_t
        +tx_buffer_size size_t
        +mtu uint16_t
        +service_uuid esp_bt_uuid_t
        +char_uuid esp_bt_uuid_t
    }

    class BTDevice {
        +addr esp_bd_addr_t
        +name string
        +rssi int8_t
    }

    ESP3DClient <|-- ESP3DBTBleClient
    ESP3DBTBleClient --> esp3d_bt_ble_config_t : utilise
    ESP3DBTBleClient --> BTDevice : découvre via scan()
```

### 2.2 Intégration au système

```mermaid
graph TD
    MAIN["main.cpp\nESP3DX::begin()"]
    NET["ESP3DNetwork\n(startBtBleMode / stopBtBleMode)"]
    BLE["ESP3DBTBleClient\n(btBleClient)"]
    STACK["Pile Bluedroid ESP-IDF\n(Contrôleur BT + GAP + GATTC)"]
    CNC["Contrôleur CNC distant\n(BTT SKR Pico / serveur UART BLE\nUUID 0xFFF0)"]
    CMD["esp3dCommands.process()"]
    VALUES["ESP3DValues\n(connection_status, server_status)"]
    SETTINGS["ESP3DSettings / NVS\n(btble_address, btble_name, btble_passkey)"]
    GCODE["ESP3DGCodeHandlerService\n(getInitCommand)"]
    UI_SCAN["scan_bt_screen\n(interface de découverte des appareils BLE)"]
    UI_SET["settings_list_screen\n(Oublier l'hôte BT)"]

    MAIN --> NET
    NET --> BLE
    BLE --> STACK
    STACK <-->|"Événements GAP / GATTC"| BLE
    STACK <-->|"RF BLE"| CNC
    BLE -->|"popRx → process"| CMD
    BLE -->|"set_value"| VALUES
    BLE <-->|"readString / writeString"| SETTINGS
    BLE -->|"getInitCommand"| GCODE
    UI_SCAN -->|"btBleClient.scan()"| BLE
    UI_SET -->|"disconnect / clearTargetDevice\nclearBondedDevices"| BLE
```

---

## 3. Cycle de vie

### 3.1 Séquence de démarrage

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant BLE as ESP3DBTBleClient
    participant STACK as Pile Bluedroid
    participant CNC as Serveur BLE CNC

    NET->>BLE: begin()
    BLE->>BLE: configure(&esp3dBTBleConfig)
    BLE->>BLE: malloc(_rxBuffer, 1024 octets)
    BLE->>BLE: pthread_mutex_init (tx, rx, rxbuf)
    BLE->>STACK: esp_bt_controller_mem_release(CLASSIC_BT)
    BLE->>STACK: esp_bt_controller_init(mode BLE)
    BLE->>STACK: esp_bt_controller_enable(BLE)
    BLE->>STACK: esp_bluedroid_init()
    BLE->>STACK: esp_bluedroid_enable()
    BLE->>STACK: esp_ble_gap_set_security_param(...) x6
    BLE->>STACK: esp_ble_gatt_set_local_mtu(247)
    BLE->>STACK: esp_ble_gap_register_callback()
    BLE->>STACK: esp_ble_gattc_register_callback()
    BLE->>STACK: esp_ble_gattc_app_register(0)
    STACK-->>BLE: ESP_GATTC_REG_EVT → _gattc_if enregistré
    BLE->>BLE: clearBondedDevices()
    BLE->>BLE: connect()
    BLE->>STACK: esp_ble_gattc_open(_gattc_if, addr, PUBLIC, true)
    BLE->>VALUES: set_value(connection_status, "T")
    STACK->>CNC: Requête de connexion BLE
    CNC-->>STACK: Réponse de connexion BLE
    STACK-->>BLE: ESP_GATTC_OPEN_EVT (statut OK)
    BLE->>STACK: esp_ble_gattc_send_mtu_req()
    STACK-->>BLE: ESP_GATTC_CFG_MTU_EVT → _mtu enregistré
    BLE->>STACK: esp_ble_gattc_search_service(NULL)
    STACK-->>BLE: ESP_GATTC_SEARCH_RES_EVT (UUID 0xFFF0 trouvé)
    BLE->>BLE: _service_start/end_handle enregistrés
    STACK-->>BLE: ESP_GATTC_SEARCH_CMPL_EVT
    BLE->>BLE: _tx_char_handle = start+2, _rx_char_handle = start+4
    BLE->>STACK: esp_ble_gattc_register_for_notify(_rx_char_handle)
    STACK-->>BLE: ESP_GATTC_REG_FOR_NOTIFY_EVT
    BLE->>STACK: esp_ble_gattc_write_char_descr(CCCD, notify_en=1)
    STACK-->>BLE: ESP_GATTC_WRITE_DESCR_EVT (OK)
    BLE->>BLE: _uart_ready = true
    BLE->>VALUES: set_value(connection_status, "C")
    BLE->>BLE: sendInitCommand()
```

### 3.2 Séquence d'arrêt

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant BLE as ESP3DBTBleClient
    participant STACK as Bluedroid Stack

    NET->>BLE: end()
    BLE->>BLE: flush(), clearRxQueue(), clearTxQueue()
    BLE->>STACK: esp_ble_gattc_app_unregister(_gattc_if)
    BLE->>STACK: esp_bluedroid_disable()
    BLE->>STACK: esp_bluedroid_deinit()
    BLE->>STACK: esp_bt_controller_disable()
    BLE->>STACK: esp_bt_controller_deinit()
    Note over BLE,STACK: Pile complètement arrêtée - plus aucun callback ne peut être déclenché
    BLE->>BLE: pthread_mutex_destroy (tx, rx)
    BLE->>BLE: setTxMutex(NULL), setRxMutex(NULL)
    BLE->>BLE: free(_rxBuffer)
```

> **Note de conception :** la pile Bluedroid est arrêtée *avant* la destruction des mutex. Cela évite une condition de course dans laquelle un `ESP_GATTC_NOTIFY_EVT` en cours (qui écrit `_rxBuffer` et verrouille `_rxbuf_mutex` sur la tâche BTC) entre en concurrence avec la destruction des mutex sur la tâche réseau.

---

## 4. Machine à états de la connexion

Tous les transports partagent le même modèle de connexion à cinq états. Voir [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) pour la description complète commune à tous les transports.

```mermaid
stateDiagram-v2
    [*] --> U : module non démarré
    U --> T : connect() appelé, adresse valide
    T --> C : configuration GATT terminée\n(OPEN + MTU + découverte + écriture CCCD)
    T --> QM : OPEN_EVT en échec
    C --> QM : DISCONNECT_EVT ou CLOSE_EVT\n(lien perdu)
    C --> A : AUTH_CMPL_EVT en échec\n(mauvaise clé de passage)
    A --> [*] : autoconnect désactivé\nré-appairage manuel requis
    QM --> T : tentative de reconnexion automatique\nattente exponentielle (jusqu'à 5 essais)
    QM --> [*] : nombre maximal de tentatives atteint\nautoconnect désactivé

    note right of C
        _uart_ready = true
        sendInitCommand() déclenchée
    end note

    note right of A
        _conn_id = 0xFFFF
        _autoconnect = false
        le statut reste A, NON écrasé par QM
    end note
```

### Valeurs de statut (`ESP3DValuesIndex::connection_status`)

| Valeur | Signification | Définie par |
|---|---|---|
| `"U"` | Inconnu / non démarré | — |
| `"T"` | Tentative — `connect()` lancée | `connect()` |
| `"C"` | Connecté — GATT entièrement prêt, notifications actives | `WRITE_DESCR_EVT` (succès) |
| `"?"` | Déconnecté ou échec de connexion | échec de `OPEN_EVT`, `CLOSE/DISCONNECT_EVT`, nombre maximal de tentatives |
| `"A"` | Échec de l'authentification (mauvaise clé de passage) | échec de `AUTH_CMPL_EVT` |

---

## 5. Structure du service GATT

Le module cible un service UART-over-BLE suivant la convention utilisée par les modules CNC BTT :

```mermaid
graph LR
    subgraph "Serveur BLE GATT (côté contrôleur CNC)"
        SVC["Service : 0xFFF0\nService UART"]
        TX["Caractéristique 0xFFF2\nTX depuis la poignée\npendante = start+2\nÉcriture sans réponse"]
        RX["Caractéristique 0xFFF1\nRX vers la poignée\npendante = start+4\nNotification"]
        CCCD["Descripteur CCCD\nhandle = start+5\nActiver les notifications : 0x0001"]
    end

    SVC --> TX
    SVC --> RX
    RX --> CCCD
```

> **Note sur l'attribution des handles :** les handles TX et RX sont estimés à `_service_start_handle + 2` et `_service_start_handle + 4` à partir du résultat de la découverte du service (`SEARCH_RES_EVT`). Cela correspond à la structure standard du service UART du module BTT et évite une découverte complète caractéristique par caractéristique.

---

## 6. Flux de données

### 6.1 Chemin d'émission (boîtier de commande → CNC)

```mermaid
flowchart LR
    CMD["esp3dCommands\nCommande GCode ou ESP3D"]
    PROC["btBleClient.process(msg)"]
    TXQUEUE["File TX\ndepileur tenant compte de la priorité"]
    HANDLE["btBleClient.handle()\nboucle de la tâche réseau"]
    CHUNK["Fragment par MTU-3\ncharge utile max = MTU - 3 octets"]
    GATTC["esp_ble_gattc_write_char()\nWRITE_NO_RSP"]
    CNC["Contrôleur CNC"]

    CMD --> PROC
    PROC -->|"enqueueTxByPriority"| TXQUEUE
    TXQUEUE --> HANDLE
    HANDLE --> CHUNK
    CHUNK --> GATTC
    GATTC -->|"BLE RF"| CNC
```

- Les messages sont fragmentés en blocs de `_mtu - 3` octets (surcoût du protocole ATT = 3 octets).
- Un délai `ESP3D_MINIMAL_WAIT` est inséré entre deux blocs consécutifs pour éviter le débordement du tampon du récepteur.
- Si `canSendData()` renvoie false (configuration GATT non terminée), le message est rejeté avec un journal d'avertissement.

### 6.2 Chemin de réception (CNC → boîtier de commande)

```mermaid
flowchart LR
    CNC["Contrôleur CNC"]
    NOTIFY["ESP_GATTC_NOTIFY_EVT\nTâche BTC Bluedroid"]
    ACCUM["Tampon d'accumulation\n_rxBuffer 1024 octets\nprotégé par _rxbuf_mutex"]
    LINEDET["Détection du caractère de fin\nretour à la ligne ou retour chariot"]
    RXQUEUE["File RX\nESP3DMessage*"]
    HANDLE["btBleClient.handle()\ntâche réseau"]
    FLUSH["Minuteur de purge RX\n1500 ms d'inactivité"]
    CMDS["processRxMsg(msg)"]

    CNC -->|"Paquet de notification BLE"| NOTIFY
    NOTIFY -->|"verrouillage de _rxbuf_mutex"| ACCUM
    ACCUM --> LINEDET
    LINEDET -->|"ligne complète"| RXQUEUE
    HANDLE -->|"popRx"| RXQUEUE
    FLUSH -->|"ligne incomplète après 1500 ms"| RXQUEUE
    RXQUEUE --> CMDS
```

**Politique de débordement de tampon :** si le tampon d'accumulation de 1024 octets se remplit avant l'arrivée d'un terminateur de ligne, le tampon est vidé immédiatement (même politique que le client série). Si la file de messages RX est pleine, le message le plus ancien en file est évincé pour faire de la place. L'éviction s'exécute sur la tâche BTC, elle ne supprime donc que l'ancien message — appeler `esp3dCommands.process()` depuis la tâche BTC pourrait réentrer l'API BT non réentrante ou bloquer la pile.

---

### a14 Modifications du transport (partagées avec les autres clients)

- **Réponses propres envoyées immédiatement.** Une commande reçue sur cette liaison (`[ESP400]`, `[ESP0]`, `[ESP740]`…) s'exécute dans la tâche qui vide aussi la file TX de ce client ; sa réponse longue, mise en file ligne après ligne, dépassait donc la taille maximale de la TX et était coupée. Les messages reçus passent maintenant par `processRxMsg()` (au lieu de `esp3dCommands.process()`), et `process()` appelle d'abord `sendOwnAnswer()` : une réponse produite dans ce contexte est écrite immédiatement (après les messages déjà en file, ordre conservé). Les journaux et les messages provenant d'autres tâches conservent le chemin mis en file. L'écriture du transport est factorisée dans `writeTxMsg()`, partagée entre le vidage TX de `handle()` et ce chemin direct.
- **Admission en faible mémoire.** Chaque ligne reçue passe d'abord par `rxAdmit()` ; une ligne refusée est délibérément abandonnée (signalée comme traitée, sans journal d'erreur). Les échecs d'allocation dans le chemin RX appellent `esp3d_rx_line_lost()`.
- **Lignes TX perdues.** Une erreur d'écriture (ou une file TX pleine) appelle `esp3d_tx_line_lost()` : sur la liaison CNC, l'`ok` de cette ligne ne viendra jamais (S21), donc l'hôte gcode réinitialise son flux et arrête les transferts.

Consultez [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), « Lost Lines, Input Overflow and Resets », et [esp3d_core.md](esp3d_core.md) (garde d'admission en faible mémoire).

---

## 7. Modèle de sécurité

Le module implémente l'appairage Secure Connections avec protection MITM et bonding automatique :

```mermaid
sequenceDiagram
    participant PENDANT as ESP32 Pendent\nCap. IO : NONE
    participant CNC as Serveur BLE CNC

    PENDANT->>CNC: Demande de connexion via esp_ble_gattc_open
    CNC->>PENDANT: Demande d'appairage
    PENDANT-->>CNC: Réponse d'appairage

    alt Passkey demandée (ESP_GAP_BLE_PASSKEY_REQ_EVT)
        CNC->>PENDANT: Passkey requise
        PENDANT->>PENDANT: Lecture depuis NVS (esp3d_btble_passkey)\nPar défaut : 123456
        PENDANT-->>CNC: esp_ble_passkey_reply(passkey, true)
    end

    alt Authentification réussie (ESP_GAP_BLE_AUTH_CMPL_EVT)
        CNC-->>PENDANT: Authentification terminée OK
        Note over PENDANT: La séquence GATT se poursuit normalement
    else Échec de l'authentification
        CNC-->>PENDANT: Authentification terminée ÉCHEC
        PENDANT->>PENDANT: connection_status = "A"
        PENDANT->>PENDANT: _autoconnect = false
        PENDANT->>PENDANT: _conn_id = 0xFFFF
        PENDANT->>PENDANT: esp_ble_gattc_close()
        Note over PENDANT: Le CLOSE_EVT suivant est supprimé\nle statut A n'est pas écrasé par ?
    end
```

**Résumé des paramètres de sécurité :**

| Paramètre | Valeur | Notes |
|---|---|---|
| Exigence d'authentification | `ESP_LE_AUTH_REQ_SC_MITM_BOND` | Secure Connections + MITM + Bonding |
| Capacité E/S | `ESP_IO_CAP_NONE` | Le boîtier de commande n'a ni écran ni clavier |
| Taille de clé | 16 octets | Chiffrement AES 128 bits |
| Masques de clé Init / Rsp | `ENC_KEY_MASK \| ID_KEY_MASK` | Les deux côtés échangent les clés de chiffrement et d'identité |
| Persistance du bonding | Effacée à chaque `begin()` | Garantit un état d'appairage propre à chaque démarrage |
| Stockage du passkey | NVS `esp3d_btble_passkey` | 6 chiffres (000000–999999), par défaut `123456` |

> **`ESP_IO_CAP_NONE` expliqué :** Le boîtier de commande n'a pas d'écran capable d'afficher un passkey et aucune saisie numérique. Avec `NONE`, le mode « Just Works » est tenté par défaut. Si le module CNC exige un passkey (déclenche `PASSKEY_REQ_EVT`), le firmware lit automatiquement la valeur stockée dans la NVS et y répond — aucune interaction utilisateur n'est nécessaire lors des reconnexions après la configuration initiale.

---

## 8. Stratégie de reconnexion automatique

```mermaid
flowchart TD
    DISC["Connexion perdue ou OPEN_EVT en échec"]
    CHK{_autoconnect activé ?}
    INIT["Init. de l'état de reconnexion :\ntentatives = 0, délai = 5000 ms"]
    WAIT["Attente de _reconnect_delay_ms"]
    ATTEMPT["connect()"]
    SUCCESS["Connecté\nstatut C"]
    INC["tentatives++\ndélai x= 2"]
    MAX{tentatives >= 5 ?}
    STOP["Arrêt de la reconnexion :\nautoconnect = false\nstatut = ?"]

    DISC --> CHK
    CHK -->|Oui| INIT
    CHK -->|Non| STOP
    INIT --> WAIT
    WAIT --> ATTEMPT
    ATTEMPT -->|Succès| SUCCESS
    ATTEMPT -->|Échec| INC
    INC --> MAX
    MAX -->|Non| WAIT
    MAX -->|Oui| STOP
```

| Tentative n° | Délai avant la tentative |
|---|---|
| 1 | 5 000 ms |
| 2 | 10 000 ms |
| 3 | 20 000 ms |
| 4 | 40 000 ms |
| 5 | 80 000 ms |
| — | Reconnexion automatique désactivée, statut → `"?"` |

La boucle de reconnexion s'exécute entièrement dans `handle()` sur la tâche réseau — aucune tâche dédiée à la reconnexion. Elle compare le temps écoulé à `_last_reconnect_attempt_ms` à chaque appel de `handle()`.

---

## 9. Paramètres NVS

Tous les paramètres spécifiques au BLE sont persistés dans la NVS via `ESP3DSettings`. Les tailles incluent le caractère nul terminal.

| Index de paramètre | Taille max | Par défaut | Description |
|---|---|---|---|
| `esp3d_btble_address` | 18 octets | `""` | Adresse MAC cible (`AA:BB:CC:DD:EE:FF`) |
| `esp3d_btble_name` | 32 octets | `""` | Nom de périphérique lisible par un humain (affichage uniquement) |
| `esp3d_btble_passkey` | 16 octets | `"123456"` | Passkey BLE à 6 chiffres (000000–999999) |

**Analyse de l'adresse :** `str2bda()` accepte trois formats — `AA:BB:CC:DD:EE:FF`, `AA-BB-CC-DD-EE-FF` et `AABBCCDDEEFF` (insensible à la casse). Si `esp3d_btble_address` est vide ou ne peut pas être analysée, `connect()` définit immédiatement `_autoconnect = false` et revient sans tenter de connexion.

---

## 10. Configuration de compilation

L'ensemble du module est conditionné par un drapeau de fonctionnalité évalué à la compilation :

```cmake
# CMakeLists.txt
option(BT_BLE_SERVICE "Enable Bluetooth BLE service" OFF)
```

Il est converti en `ESP3D_BT_BLE_FEATURE` par `cmake/features.cmake` et validé par `cmake/sanity_check.cmake`, qui impose l'exclusion mutuelle avec les transports WiFi (les cartes sans PSRAM ne peuvent pas exécuter les deux piles radio simultanément).

### Configuration par défaut de la carte (`bt_ble_def.h`)

```c
esp3d_bt_ble_config_t esp3dBTBleConfig = {
    .device_name    = "PibotCNC",   // Pendant's own BLE device name
    .discoverable   = true,
    .connectable    = true,
    .scan_duration  = 10,           // Active scan duration in seconds
    .service_uuid   = { .len = ESP_UUID_LEN_16, .uuid = { .uuid16 = 0x1800 } },
    .char_uuid      = { .len = ESP_UUID_LEN_16, .uuid = { .uuid16 = 0x2A00 } },
    .advertise      = true,
    .rx_buffer_size = 1024,         // Accumulation buffer (bytes)
    .tx_buffer_size = 1024,         // TX buffer (bytes)
    .mtu            = 247           // Requested MTU (BTT module maximum)
};
```

---

## 11. Analyse des périphériques

`scan()` effectue une analyse BLE active et bloque la tâche appelante jusqu'à la fin ou à l'expiration du délai. Elle est toujours appelée depuis la tâche FreeRTOS dédiée `bt_scan_task` créée par `scan_bt_screen`, ce qui laisse le thread LVGL libre.

```mermaid
sequenceDiagram
    participant UI as scan_bt_screen\nbt_scan_task
    participant BLE as ESP3DBTBleClient
    participant STACK as Bluedroid GAP

    UI->>BLE: btBleClient.scan(devices)
    BLE->>STACK: esp_ble_gap_set_scan_params\nACTIVE, PUBLIC, interval=0x50, window=0x30
    BLE->>STACK: esp_ble_gap_start_scanning(10 s)
    STACK-->>BLE: SCAN_START_COMPLETE_EVT\n_discovery_started = true
    loop Pour chaque paquet publicitaire reçu
        STACK-->>BLE: SCAN_RESULT_EVT\nadresse + nom depuis les données AD + RSSI
        BLE->>BLE: Ajouter ou mettre à jour discovered_ble_devices[]\nmax 20 entrées
    end
    STACK-->>BLE: SEARCH_INQ_CMPL_EVT\n_scan_completed = true
    BLE->>UI: devices = move(discovered_ble_devices)
```

**Post-traitement dans `scan_bt_screen` :**

- Seuls les périphériques nommés sont inclus (les entrées sans nom sont filtrées).
- Résultats triés par RSSI décroissant (signal le plus fort en premier).
- Le périphérique actuellement connecté (d'après `btBleClient.getCurrentAddress()`) est toujours placé en premier, même s'il est absent de l'analyse.
- RSSI → pourcentage de signal : `(rssi + 100) × 1.43`, borné à [0, 100].

---

## 12. Intégration à l'interface utilisateur

### `scan_bt_screen` — Détection des périphériques BLE

- Crée `bt_scan_task` pour appeler `btBleClient.scan()` sans bloquer LVGL.
- Aiguille vers `btBleClient` ou `btSerialClient` selon `esp3dNetwork.getMode()`.
- Lors de la sélection d'un périphérique : enregistre l'adresse et le nom dans la NVS via `setCurrentAddress()` / `setCurrentName()`, puis revient aux paramètres.

### `settings_list_screen` — Oublier l'hôte BT

L'action de paramètres **Oublier l'hôte BT** (affichée uniquement lorsque le mode BLE est actif) :

```cpp
btBleClient.disconnect();
btBleClient.clearTargetDevice();    // clears NVS address + name, disables autoconnect
btBleClient.clearBondedDevices();   // removes all Bluedroid bonding records from NVS
esp3dXsettings.writeString(ESP3DSettingIndex::esp3d_btble_passkey, "");
```

Cela ramène le boîtier de commande à un état propre et non appairé — l'utilisateur doit relancer une analyse et re-sélectionner un périphérique la fois suivante.

---

## 13. Conception concurrente

Trois mutex protègent trois structures de données distinctes réparties sur deux contextes d'exécution (tâche réseau et tâche BTC) :

| Mutex | Protège | Écriveurs | Lecteurs |
|---|---|---|---|
| `_tx_mutex` | file de messages TX (classe de base) | `process()` quelle que soit la tâche | `handle()` tâche réseau |
| `_rx_mutex` | file de messages RX (classe de base) | `pushMsgToRxQueue()` tâche BTC | `handle()` tâche réseau |
| `_rxbuf_mutex` | tampon d'accumulation `_rxBuffer[]` | rappel `NOTIFY_EVT` tâche BTC | `handle()` chemin de vidage RX tâche réseau |

**Chemin d'exécution critique (tâche BTC → tâche réseau) :**

```
NOTIFY_EVT (BTC task)
  → lock _rxbuf_mutex
  → append bytes to _rxBuffer
  → if end-char: lock _rx_mutex → pushMsgToRxQueue → unlock _rx_mutex
  → unlock _rxbuf_mutex

handle() (network task)
  → lock _rxbuf_mutex → check 1500 ms flush → unlock _rxbuf_mutex
  → lock _rx_mutex → popRx → unlock _rx_mutex
  → esp3dCommands.process(msg)
```

**Prévention des UAF :** `end()` appelle `esp_bluedroid_disable()` et `esp_bt_controller_deinit()` de manière synchrone avant de toucher à un mutex ou à un tampon. Une fois ces appels terminés, la tâche BTC ne peut plus déclencher de rappels, ce qui rend sûres la destruction des mutex et la libération de `_rxBuffer`.

**Garde anti-réentrance dans `handle()` :** Après `esp3dCommands.process(msg)`, `handle()` vérifie `_started` avant de continuer. Une commande (par exemple `[ESP110]` pour changer le mode de transport) peut appeler `end()` pendant le traitement, laissant la pile BLE détruite. La garde empêche le vidage TX ultérieur ou la logique de reconnexion de s'exécuter sur une pile détruite.

---

## 14. Outil de test pour les développeurs

Un client de référence en Python est fourni dans `tools/bt_client/fluidnc_ble.py` :

```bash
# Connect to a CNC controller by MAC address and send commands interactively
python tools/bt_client/fluidnc_ble.py --address AA:BB:CC:DD:EE:FF
```

```python
class FluidNcBle:
    # BLE GATT client targeting UUID 0xFFF0 — same service as the firmware.
    # Useful for verifying the CNC controller's BLE advertising and
    # GCode command/response behaviour independently of the pendant.
```

Consultez [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) pour la liste complète des clients de test de communication.

---

## 15. Résumé des interactions entre composants

```mermaid
graph LR
    subgraph "module bluetooth_ble"
        CFG["esp3d_bt_ble_config_t\nbt_ble_def.h"]
        CLIENT["ESP3DBTBleClient\nbtBleClient"]
    end

    subgraph "Plateforme centrale"
        BASE["ESP3DClient\nclasse de base"]
        SETTINGS["ESP3DSettings\nNVS"]
        VALUES["ESP3DValues\nobservable"]
        CMDS["ESP3DCommands"]
    end

    subgraph "Intégration CNC"
        GCODE["ESP3DGCodeHandlerService\ngetInitCommand"]
    end

    subgraph "Réseau"
        NET["ESP3DNetwork\norchestrateur"]
    end

    subgraph "IU"
        SCAN_SCR["scan_bt_screen"]
        SET_SCR["settings_list_screen"]
    end

    subgraph "ESP-IDF"
        BLUEDROID["Pile Bluedroid\nGAP + GATTC"]
    end

    CFG --> CLIENT
    CLIENT --> BASE
    CLIENT --> SETTINGS
    CLIENT --> VALUES
    CLIENT --> GCODE
    CLIENT --> BLUEDROID
    NET --> CLIENT
    SCAN_SCR --> CLIENT
    SET_SCR --> CLIENT
    CLIENT --> CMDS
```

---

## 16. Documentation associée

| Sujet | Fichier |
|---|---|
| Modèle de connexion partagé (codes d'état, séquence d'initialisation, tous les transports) | [architecture/connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) |
| BT série (transport alternatif SPP) | [bluetooth_serial.md](bluetooth_serial.md) |
| Transport série | [serial_client.md](serial_client.md) |
| Transport client socket (WiFi TCP) | [socket_client.md](socket_client.md) |
| Orchestrateur réseau (`ESP3DNetwork`) | [network.md](network.md) |
| Hôte GCode et commande d'initialisation | [architecture/gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) |
| Contraintes de mémoire (mode BLE : ~10 KB de heap libre) | [guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) |
| Matrice de compatibilité des fonctionnalités (exclusions BT vs WiFi) | [features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) |
| Système de build et drapeaux de fonctionnalités | [guides/board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) |
| Outils de test de communication | [guides/tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) |
