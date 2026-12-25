---
title: "Module Serial Client"
---

# Module Serial Client

## Introduction

Le module **Serial Client** (`main/modules/serial/`) met en œuvre le transport série matériel basé sur UART pour la communication avec la machine CNC. Il constitue le lien CNC principal dans la configuration par défaut du boîtier de commande (CNC série/USB + télécommande WiFi), dans laquelle le boîtier de commande communique avec le contrôleur CNC (FluidNC, grbl, grblHAL) via une connexion UART directe.

Le module fournit un canal UART full duplex orienté ligne, une file de messages bidirectionnelle (utilisant l'infrastructure partagée `ESP3DClient`), une poignée de main automatique de connexion, un mécanisme périodique de ping/d'expiration de délai d'inactivité, ainsi que des commandes d'exécution pour le changement de débit et l'inversion des broches RX/TX.

> **Note sur le modèle de compilation :** un seul transport CNC est actif à la fois. Lorsque `SOCKET_CLIENT_SERVICE` est sur OFF (la valeur par défaut), la liaison série constitue le lien CNC. Voir [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) pour le modèle complet de sélection du transport et la [matrice des ressources des fonctionnalités](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) pour les contraintes de mémoire.

---

## Aperçu de l'architecture

```mermaid
graph TB
    subgraph "Module Serial Client"
        CFG["esp3d_serial_config_t<br/><small>esp3d_serial_config.h</small>"]
        CLIENT["ESP3DSerialClient<br/><small>esp3d_serial_client.h/.cpp</small>"]
        RXTASK["esp3d_serial_rx_task<br/><small>tâche FreeRTOS</small>"]
    end

    subgraph "Plateforme centrale"
        BASE["ESP3DClient (base)<br/><small>esp3d_client.h</small>"]
        CMD["ESP3DCommands<br/><small>esp3d_commands.h</small>"]
        SETTINGS["ESP3DSettings / NVS<br/><small>esp3d_settings.h</small>"]
        VALUES["ESP3DValues<br/><small>esp3d_values.h</small>"]
    end

    subgraph "Intégration CNC"
        GCODEHANDLER["ESP3DGCodeHandlerService<br/><small>esp3d_gcode_handler_service.h</small>"]
        GCODEHOST["ESP3DGCodeHostService<br/><small>esp3d_gcode_host_service.h</small>"]
    end

    subgraph "Pilote UART ESP-IDF"
        UART["uart_driver / GPIO"]
    end

    subgraph "Interface / Affichage"
        UI["ESP3DValues:<br/>connection_status<br/>server_status"]
    end

    CFG --> CLIENT
    CLIENT --> BASE
    CLIENT --> RXTASK
    RXTASK --> CLIENT
    CLIENT --> CMD
    CLIENT --> SETTINGS
    CLIENT --> VALUES
    CLIENT --> GCODEHANDLER
    GCODEHANDLER --> GCODEHOST
    CLIENT --> UART
    UART --> CLIENT
    VALUES --> UI

    style CLIENT fill:#4a90d9,color:#fff
    style RXTASK fill:#5ba85b,color:#fff
    style CFG fill:#d97a4a,color:#fff
```

---

## Référence du fichier

| Fichier | Rôle |
|---|---|
| `main/modules/serial/esp3d_serial_config.h` | Structure de configuration `esp3d_serial_config_t` |
| `main/modules/serial/esp3d_serial_client.h` | Déclaration de classe `ESP3DSerialClient` |
| `main/modules/serial/esp3d_serial_client.cpp` | Implémentation + tâche FreeRTOS |

---

## Composants principaux

### `esp3d_serial_config_t`

Défini dans `esp3d_serial_config.h`. Regroupe tous les paramètres du pilote UART dans une seule structure afin que le client puisse être (re-)configuré sans disperser les constantes dans le code.

```c
typedef struct {
    uart_port_t   port;             // UART_NUM_0 / UART_NUM_1 / UART_NUM_2
    gpio_num_t    rx_pin;           // Physical RX GPIO
    gpio_num_t    tx_pin;           // Physical TX GPIO
    gpio_num_t    rts_pin;          // RTS GPIO (GPIO_NUM_NC if unused)
    gpio_num_t    cts_pin;          // CTS GPIO (GPIO_NUM_NC if unused)
    bool          swap_rx_tx;       // Runtime pin-swap flag
    uart_config_t uart_config;      // ESP-IDF standard UART config (baud, bits, parity…)
    size_t        rx_buffer_size;   // Driver RX ring-buffer (bytes)
    size_t        tx_buffer_size;   // Driver TX ring-buffer (bytes)
    uint16_t      rx_flush_timeout; // ms — flush partial line if no new byte arrives
    uint32_t      task_priority;    // FreeRTOS priority for the RX task
    uint32_t      task_stack_size;  // RX task stack in bytes
    BaseType_t    task_core;        // Core affinity (0 or 1)
} esp3d_serial_config_t;
```

L'instance globale unique `esp3dSerialConfig` est initialisée à la compilation à partir de macros propres à la carte (`UART_PORT_IDX`, `UART_RX_PIN`, `UART_TX_PIN`, etc.) définies via `serial_def.h` → `board_config.h`. `loadSettings()` remplace ensuite `baud_rate` et `swap_rx_tx` à l'exécution depuis la NVS.

---

### `ESP3DSerialClient`

Déclaré dans `esp3d_serial_client.h`, il hérite de `ESP3DClient` (voir [`esp3d_core.md`](esp3d_core.md)).

#### Diagramme de classes

```mermaid
classDiagram
    class ESP3DClient {
        +addRxData(msg)
        +addTxData(msg)
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +clearRxQueue()
        +clearTxQueue()
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        +enqueueTxByPriority(msg) bool
        +setRxMaxSize(max)
        +setTxMaxSize(max)
        #purgeRxByOrigin()
        #purgeTxByOrigin()
    }

    class ESP3DSerialClient {
        +configure(config) bool
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +flush()
        +readSerial()
        +pushMsgToRxQueue(msg, size) bool
        +isEndChar(ch) bool
        +started() bool
        +canSendData() bool
        +isActive() bool
        +reconnect()
        +disconnect()
        +change_baud_rate(baud) esp_err_t
        +swap_rx_tx(swap) esp_err_t
        +resetInitCommand()
        +isInitCommandSent() bool
        +markInitCommandSent()
        +resetTaskHandle()
        #loadSettings()
        -sendInitCommand()
        -sendPingCommand()
        -_configure_uart_pins()
        -_config esp3d_serial_config_t*
        -_xHandle TaskHandle_t
        -_started bool
        -_active bool
        -_data uint8_t*
        -_buffer uint8_t*
        -_bufferPos size_t
        -_init_command_sent bool
        -_ping_command_sent bool
        -_tx_mutex pthread_mutex_t
        -_rx_mutex pthread_mutex_t
    }

    ESP3DClient <|-- ESP3DSerialClient
```

#### Rôle des membres clés

| Membre | Type | Objet |
|---|---|---|
| `_started` | `bool` | Pilote UART installé et tâche RX en cours d'exécution |
| `_active` | `bool` | Traitement activé. `false` après `disconnect()`, `true` après `reconnect()` |
| `_init_command_sent` | `bool` | Poignée de main d'initialisation envoyée au CNC ; réinitialisée en cas de timeout/reconnexion/déconnexion |
| `_ping_command_sent` | `bool` | Ping envoyé (informatif ; protège le suivi des pings) |
| `_data` | `uint8_t*` | Tampon de lecture brut — sortie directe de `uart_read_bytes()` |
| `_buffer` | `uint8_t*` | Tampon d'assemblage de ligne — accumule les octets jusqu'à `\n`/`\r` ou jusqu'à ce que le tampon soit plein |
| `_bufferPos` | `size_t` | Position d'écriture actuelle dans `_buffer` |
| `_config` | ptr | Pointeur vers la structure de configuration active (pointe vers `esp3dSerialConfig`) |
| `_xHandle` | `TaskHandle_t` | Handle de `esp3d_serial_rx_task` ; remis à zéro par la tâche avant sa suppression |

---

## Gestion du cycle de vie

```mermaid
sequenceDiagram
    participant System as ESP3DX::begin()
    participant Client as ESP3DSerialClient
    participant UART as ESP-IDF UART Driver
    participant Task as esp3d_serial_rx_task
    participant CNC as CNC Controller

    System->>Client: begin()
    Note over Client: Release BT memory if BT unused
    Client->>Client: loadSettings() → NVS baud/swap
    Client->>Client: malloc(_data, _buffer)
    Client->>Client: pthread_mutex_init(rx, tx)
    Client->>UART: uart_driver_install()
    Client->>UART: uart_param_config()
    Client->>Client: _configure_uart_pins()
    Client->>Client: _started=true, _active=true
    Client->>Task: esp3d_task_create_pinned()

    loop while started()
        Task->>Client: readSerial()
        alt isActive()
            Client->>UART: uart_read_bytes()
            UART-->>Client: raw bytes
            Client->>Client: assemble lines → pushMsgToRxQueue()
        else
            Client->>Client: wait(ESP3D_MINIMAL_WAIT)
        end
    end

    System->>Client: end()
    Client->>Client: _started=false
    Client->>Client: clearRxQueue(), clearTxQueue()
    Note over Client: Wait up to 500 ms for task to exit
    Client->>UART: uart_driver_delete()
    Client->>Client: free(_data, _buffer), destroy mutexes
```

### `begin()`

1. **Libération de la mémoire BT** — si ni `ESP3D_BT_SERIAL_FEATURE` ni `ESP3D_BT_BLE_FEATURE` n'est sélectionné, libère la mémoire du contrôleur BT (récupère environ 70 KB de DRAM).
2. **Dimensionnement des files** — RX max. 4 KB (2 KB pour les sorties non CNC), TX max. 4 KB (pour mettre en mémoire tampon une sortie d'aide `[ESP0]` complète en une seule passe à 115 200 bauds).
3. **`loadSettings()`** — lit `esp3d_baud_rate` et `esp3d_swap_rx_tx` depuis la NVS ; revient aux valeurs par défaut en cas de valeurs invalides.
4. **Allocation des tampons** — deux blocs `malloc()` de `rx_buffer_size` octets chacun ; abandonne en cas d'échec, en journalisant le tas libre et le plus grand bloc libre.
5. **Initialisation des mutex** — un `pthread_mutex_t` distinct pour la file RX et la file TX.
6. **Installation du pilote UART** — `uart_driver_install()` avec un ring buffer doublé pour marge de manœuvre.
7. **Configuration des broches** — `_configure_uart_pins()` gère l'inversion facultative.
8. **Création de la tâche** — `esp3d_task_create_pinned()` sur le cœur configuré.
9. **Statut initial** — définit `connection_status = "T"` (connexion en cours) via `ESP3DValues` si la liaison série est le client de sortie.

### `end()`

S'arrête proprement en inversant l'ordre : signale à la tâche son arrêt en remettant `_started` à zéro, attend jusqu'à 500 ms que la tâche se supprime elle-même (la tâche appelle `resetTaskHandle()` avant `vTaskDelete(NULL)`), la supprime de force si elle bloque, détruit les mutex (en remettant le pointeur de la classe de base à null pour éviter un comportement indéfini lié à un mutex périmé lors d'une nouvelle entrée), désinstalle le pilote UART, puis libère les tampons.

### `disconnect()` / `reconnect()`

| Action | `disconnect()` | `reconnect()` |
|---|---|---|
| `_active` | `false` | `true` |
| `_init_command_sent` | `true` (supprime la réinitialisation) | `false` (autorise la réinitialisation) |
| Ring buffer RX UART | vidé | vidé |
| File RX du client | vidée | vidée |
| File TX du client | **vidée** | non vidée |
| `connection_status` | `"?"` | `"T"` (connexion en cours) |
| Ping immédiat | — | oui (via `sendPingCommand()`) |

`disconnect()` vide la file TX pour empêcher un trafic stream/script périmé d'expirer vers une cible sans surveillance. `reconnect()` est appelée depuis le bouton de nouvelle tentative de l'interface : elle purge les données RX périmées puis envoie immédiatement un ping afin que le CNC réponde sans attendre jusqu'à 10 s le minuteur de ping périodique.

---

## Machine à états de la connexion

```mermaid
stateDiagram-v2
    [*] --> Stopped

    Stopped --> Connecting : begin()
    note right of Connecting : connection_status = 'T'

    Connecting --> Connected : données valides reçues\nsendInitCommand() est déclenché\nle gestionnaire GCode confirme l'identité
    note right of Connected : connection_status = 'C'

    Connected --> Connecting : délai d'inactivité de 30 s\nréinitialisation de _init_command_sent
    Connected --> Disconnected : disconnect() appelée
    note right of Disconnected : connection_status = '?'

    Connecting --> Disconnected : délai de 30 s sans envoi d'init\nbloqué sur T, forcé au point d'interrogation

    Disconnected --> Connecting : reconnect() appelée
    note right of Connecting : connection_status = 'T'\nping immédiat envoyé

    Connected --> Stopped : end()
    Connecting --> Stopped : end()
    Disconnected --> Stopped : end()
```

**Codes d'état** utilisés dans `ESP3DValuesIndex::connection_status` :

| Code | Signification |
|---|---|
| `"T"` | Connexion / tentative en cours |
| `"C"` | Connecté et identifié |
| `"?"` | Déconnecté / inconnu |
| `"U"` | Non initialisé (avant `begin()`) |

---

## Flux de données

### Chemin RX (CNC → boîtier de commande)

```mermaid
flowchart TD
    UART_HW["UART Hardware RX"] -->|ISR fills ring buffer| DRIVER["ESP-IDF UART Driver"]
    DRIVER -->|uart_read_bytes 10 ms timeout| RXTASK["esp3d_serial_rx_task"]
    RXTASK --> READSERIAL["readSerial()"]

    READSERIAL -->|byte loop| ASSEMBLE["Line assembly in _buffer\naccumulate until newline or buffer full"]
    ASSEMBLE -->|complete line| FILTER{"BT noise filter\nESP3D_DISPLAY_FEATURE only"}
    FILTER -->|starts with DISCONNECT| VALUPDATE["connection_status = question mark\nreset init flags"]
    FILTER -->|starts with SCANNING| DROP["Silently discarded"]
    FILTER -->|valid line| PUSH["pushMsgToRxQueue()"]
    PUSH -->|ESP3DMessage| RXQUEUE["RX Queue\nESP3DClient deque\nmax 4 KB"]
    RXQUEUE -->|handle on LVGL task| CMD["esp3dCommands.process(msg)"]
    CMD --> GCODEHANDLER["ESP3DGCodeHandlerService\nparse responses\nupdate display values"]
    CMD --> RENDER["ESP3DRenderingClient\nif target = all_clients"]
```

### Chemin TX (boîtier de commande → CNC)

```mermaid
flowchart TD
    GCODEHOST["Hôte GCode / commande UI"] -->|traitement msg| TXENQUEUE["enqueueTxByPriority\nhaute priorité en tête de file"]
    TXENQUEUE --> TXQUEUE["File TX\ndeque ESP3DClient\nmax 4 KB"]
    TXQUEUE -->|traitement dans la tâche LVGL| GATE{"canSendData\n_started AND _active"}
    GATE -->|faux après déconnexion| HOLD["TX en attente\nattente de reconnexion"]
    GATE -->|vrai| WRITE["uart_write_bytes()"]
    WRITE --> UART_HW["TX matériel UART"]
```

**Points clés de conception :**
- La tâche RX appelle `readSerial()` qui bloque jusqu'à 10 ms dans `uart_read_bytes()`. Aucun `vTaskDelay` supplémentaire n'est ajouté afin de minimiser la latence des ACK pendant le streaming GCode.
- Le vidage TX s'exécute dans `handle()` sur la tâche LVGL (cœur 1), conditionné par `canSendData()`. Cela empêche le vidage TX lorsque `_active == false`.
- Le vidage RX dans `handle()` n'est volontairement **pas** conditionné par `_active` afin que les réponses entrantes du firmware soient toujours traitées lors d'un événement de déconnexion.
- Lorsque la file RX est pleine, `pushMsgToRxQueue()` évince les anciens messages en les traitant immédiatement (`esp3dCommands.process()`) pour faire de la place, plutôt que de supprimer silencieusement le message entrant.

---

## Ping et délai d'inactivité

Ce mécanisme n'est compilé que si `ESP3D_DISPLAY_FEATURE` est activé et ne s'exécute que lorsque la série (ou `uart_ext`) est le client de sortie actif.

```mermaid
sequenceDiagram
    participant Task as readSerial() loop
    participant GCode as esp3dGcodeHandler
    participant Values as ESP3DValues

    Note over Task: lastActivity initialised to millis() on first call
    Note over Task: lastPing initialised to millis() on first call

    loop every readSerial() invocation
        Task->>Task: age = now - lastActivity
        Task->>Task: pingAge = now - lastPing

        alt age > 10 000 ms AND pingAge > 10 000 ms
            Task->>GCode: sendPingCommand()
            Task->>Task: lastPing = now
        end

        alt age > 30 000 ms inactivity timeout
            alt _init_command_sent == true was connected
                Task->>Values: connection_status = "?"
                Task->>Values: server_status = "?"
                Task->>Task: _init_command_sent = false
            else init was never sent stuck on T
                Task->>Values: connection_status = "?"
            end
            Task->>Task: lastActivity = now rearm for next cycle
        end
    end

    Note over Task: Valid data received updates lastActivity
    Note over Task: BT DISCONNECT noise resets init flags and status
```

**Constantes :**

| Constante | Valeur | Objectif |
|---|---|---|
| `ESP3D_PING_INTERVAL` | 10 000 ms | Période entre les pings automatiques en cas d'inactivité |
| `ESP3D_INACTIVITY_TIMEOUT` | 30 000 ms | Déclare une déconnexion après ce nombre de ms sans données valides. Via `gcodeHostService.linkSilenceTimeoutMs()` : cycle de homing grblHAL (`firmware_status` `HOME`) → réglage du homing timeout s'il est plus long (grblHAL est silencieux pendant le homing) |

Les lignes `SCANNING` du module BT ne mettent pas à jour `lastActivity`, de sorte que le cycle ping/timeout fonctionne correctement même lorsqu'un module pont Bluetooth est connecté et produit une sortie périodique.

---

## Poignée de main d'initialisation

```mermaid
sequenceDiagram
    participant Client as ESP3DSerialClient
    participant Handler as ESP3DGCodeHandlerService
    participant CNC as Contrôleur CNC

    Note over Client: Premières données valides reçues du CNC

    Client->>Client: sendInitCommand()
    alt _init_command_sent == false
        Client->>Handler: getInitCommand()
        Handler-->>Client: p. ex. dollar-I et saut de ligne pour FluidNC ou vide pour aucune cible
        alt la commande est non vide
            Client->>Client: construit ESP3DMessage\norigin=serial type=unique
            Client->>Client: addTxData(msg)
            Client->>Client: _init_command_sent = true
            Client->>Handler: resetStartupCommandsSent()
            Client->>CNC: commande via UART TX
            CNC-->>Client: réponse d'identité
            Note over Client: Le gestionnaire GCode analyse la réponse\ndéfinit connection_status = 'C'
        else la commande est vide
            Client->>Client: _init_command_sent = true
            Note over Client: Poignée de main ignorée pour les builds TARGET_IS_NONE
        end
    else déjà envoyée
        Client->>Client: aucune action
    end
```

---

## Configuration à l'exécution

### Changement de débit (`change_baud_rate`)

```mermaid
sequenceDiagram
    participant UI as Settings Screen
    participant Client as ESP3DSerialClient
    participant UART as UART Driver

    UI->>Client: change_baud_rate(new_baud)
    Client->>Client: reset _init_command_sent and _ping_command_sent
    Client->>Client: pthread_mutex_lock rx_mutex and tx_mutex
    Client->>Client: flush()
    Client->>UART: uart_set_baudrate(port, new_baud)
    Client->>Client: _config.uart_config.baud_rate = new_baud
    Client->>Client: pthread_mutex_unlock tx_mutex and rx_mutex
    Client->>UART: uart_get_baudrate() verify actual rate
```

Réinitialiser `_init_command_sent` garantit que la poignée de main est rejouée au nouveau débit une fois que le CNC répond.

### Inversion des broches RX/TX (`swap_rx_tx`)

Certaines configurations de câbles ont les broches RX et TX croisées physiquement. `swap_rx_tx(bool)` réaffecte les assignations de signaux GPIO via `esp_rom_gpio_connect_out/in_signal()` sans réinstaller le pilote UART. Le réglage est persisté dans la NVS par l'écran des paramètres.

```mermaid
flowchart LR
    A["swap_rx_tx == false"] -->|normal| B["signal TX vers tx_pin\nsignal RX vers rx_pin"]
    C["swap_rx_tx == true"] -->|inversé| D["signal TX vers rx_pin\nsignal RX vers tx_pin"]
    B --> E["gpio_reset_pin sur les deux broches physiques\nesp_rom_gpio_connect sur les signaux\ngpio_set_pull_mode PULLUP sur le RX logique\n_bufferPos remis à 0"]
    D --> E
```

`_configure_uart_pins()` est appelée à la fois par `begin()` et `swap_rx_tx()` afin que la configuration des broches soit toujours cohérente.

---

## Disposition de la mémoire

```mermaid
graph LR
    subgraph "Heap DRAM"
        D1["_data\nrx_buffer_size bytes\nraw uart_read_bytes output"]
        D2["_buffer\nrx_buffer_size bytes\nline assembly workspace"]
        MRX["_rx_mutex\npthread_mutex_t"]
        MTX["_tx_mutex\npthread_mutex_t"]
        RXQ["RX Queue deque\nmax 4 KB total payload"]
        TXQ["TX Queue deque\nmax 4 KB total payload"]
    end

    subgraph "UART Driver Buffers"
        URX["UART RX ring buffer\nrx_buffer_size x 2"]
        UTX["UART TX ring buffer\ntx_buffer_size"]
    end
```

**Règles d'allocation (selon les contraintes mémoire de l'ESP32) :**
- `_data` et `_buffer` sont tous les deux alloués avec `malloc()` dans `begin()`. Si l'un des deux échoue, `begin()` journalise le tas libre total et le plus grand bloc libre, puis renvoie `false`.
- Les tampons sont libérés avec `free()` dans `end()` avant le retour de la fonction.
- `rx_buffer_size` provient de `UART_RX_BUFFER_SIZE * 2` (configuration de la carte) ; le ring buffer du pilote UART est doublé à nouveau (`rx_buffer_size * 2`) pour laisser de la marge au pilote.
- Le maximum de la file TX est de 4 KB afin que la sortie d'aide complète de `[ESP0]` (~2700 octets) tienne en une seule passe. À 115 200 bauds, l'UART vide ~115 octets par tick de 10 ms ; une limite de 1 KB provoque un livelock où chaque cycle de vidage libère moins que ce qu'ajoute l'entrée suivante.
- Voir [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) pour le tas, la fragmentation et les compromis RAM entre WiFi et BT qui influencent les décisions de dimensionnement.

---

## Modifications de a14

- **Réponses propres envoyées immédiatement.** Les messages reçus passent par `processRxMsg()`, et `process()` appelle d'abord `sendOwnAnswer()` : une réponse longue à une commande reçue sur ce lien (`[ESP400]`, `[ESP0]`, `[ESP740]`…) est écrite d'un seul coup au lieu de déborder la file TX. L'écriture transport est factorisée dans `writeTxMsg()`, partagée avec le vidage TX de `handle()`.
- **Admission en mémoire faible et lignes perdues.** Chaque ligne reçue passe d'abord par `rxAdmit()` (une ligne refusée est supprimée volontairement) ; les échecs d'allocation appellent `esp3d_rx_line_lost()`, et une ligne non envoyée au CNC appelle `esp3d_tx_line_lost()` (son `ok` n'arrivera jamais, S21). Voir [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), « Lost Lines, Input Overflow and Resets ».
- **Deux rôles.** `isCncLink()` est vrai lorsque le série / UART Ext est la sortie CNC : réponses du contrôleur, aucune authentification. Sinon, UART0 est une **console de commande** : avec authentification (et si l'authentification série n'est pas désactivée), son niveau est conservé par le client et vérifié sur **chaque** ligne via `checkCommandChannelLine()` ; un invité ne peut envoyer que des commandes ESP, ne reçoit que les réponses à ses propres commandes (pas de flux machine) et un texte de refus dans les autres cas ; `logout()` sert `[ESP500]LOGOUT`. Une console (re)démarrée commence en tant qu'invité. Voir [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md), section 2.2.
- **Détection de débordement UART (débordement d'entrée S7).** Sans contrôle de flux, le pilote perd des octets à l'intérieur des lignes lorsque son ring RX est plein, ce qui pourrait atteindre le CNC sous forme de G-code tronqué mais valide. Une file d'événements UART (`UART_EVENT_QUEUE_SIZE` = 20) est installée uniquement pour voir `UART_FIFO_OVF` / `UART_BUFFER_FULL` ; `readSerial()` la vide sans bloquer à chaque boucle, et `checkUartOverflow()` détecte aussi un ring trouvé plein lorsque les événements ont été perdus. Réaction : les données en mémoire sont vidées, la ligne courante et le reste de la ligne cassée jusqu'au prochain caractère de fin sont supprimés, et la perte est signalée comme un débordement de tampon local de cette source (sur le lien CNC, le flux est réinitialisé et les flux s'arrêtent avec une erreur). Les événements de débordement survenant pendant une pause concernent des données purgées et ne constituent pas une perte.
- **Écritures complètes.** `uart_write_bytes()` peut renvoyer un compte partiel lorsque le ring TX est plein ; le reste était auparavant supprimé, tronquant le G-code en plein mot (`S1000` → `S1`). Le client boucle désormais jusqu'à ce que le message entier soit écrit, en dormant un tick réel lorsqu'il n'y a aucune progression et en abandonnant après environ 500 ms de tampon TX bloqué.
- **Ping au démarrage.** Dès que la tâche hôte gcode s'exécute, un ping est envoyé (comme `reconnect()`), de sorte qu'un contrôleur déjà en fonctionnement répond immédiatement et que la séquence de démarrage, qui attend `server_status` `C`, n'attend pas le premier ping de 10 s. La commande d'initialisation (`$I`) est écrite directement dans la file TX, et non via l'hôte gcode, car elle est envoyée alors que des commandes de l'hôte peuvent être bloquées en attente d'un `ok` ; son `ok` est inattendu pour l'hôte, qui ne permet jamais à un tel ack de terminer une commande pas encore envoyée.
- **`begin()` robuste.** Pas de `ESP_ERROR_CHECK` (un échec ne doit pas appeler `abort()`) ; tout échec après l'installation du pilote est annulé via `end()` afin qu'un `begin()` ultérieur démarre proprement.
- **Rapport de suppression à débit limité.** Les messages RX supprimés par `pushMsgToRxQueue()` sont signalés une fois par seconde avec un compteur (une ligne de journal d'erreur par ligne sous une inondation maintenait occupée la tâche du cœur 0 jusqu'au déclenchement du watchdog de tâche, 2026-10-20).
- Le type de client signalé est `uart_ext` lorsqu'il s'agit du client de sortie, `serial` sinon.

---

## Options de fonctionnalité à la compilation

| Drapeau | Effet sur ce module |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Active le filtrage du bruit BT, la boucle ping/timeout et les mises à jour de `connection_status` / `server_status` via `ESP3DValues` |
| `ESP3D_BT_SERIAL_FEATURE` / `ESP3D_BT_BLE_FEATURE` | Lorsque les deux sont absents, `begin()` appelle `esp_bt_controller_mem_release(ESP_BT_MODE_BTDM)` pour récupérer la RAM BT |
| `ESP3D_UART_EXT_FEATURE` | `origin` / `target` du message RX mis à `uart_ext` lorsque ce client est le client de sortie actif |
| `ESP3D_DISABLE_SERIAL_AUTHENTICATION_FEATURE` | Force `authentication_level = admin` sur tous les messages RX entrants |
| `TARGET_IS_NONE` | Ignore la lecture NVS de `swap_rx_tx` ; `getInitCommand()` renvoie `""` (poignée de main ignorée) |
| `CONFIG_UART_ISR_IN_IRAM` | Définit `ESP_INTR_FLAG_IRAM` pour l'ISR du pilote UART afin d'éviter les blocages par cache-miss pendant les opérations de flash |

---

## Intégration avec les autres modules

```mermaid
graph TD
    SC["ESP3DSerialClient"] -->|"process(msg)"| CMD["esp3dCommands\ndispatch RX"]
    SC -->|uart_write_bytes| CNC["Contrôleur CNC\nFluidNC / grbl / grblHAL"]
    CNC -->|UART RX| SC

    SC -->|set_value| VAL["ESP3DValues\nconnection_status\nserver_status"]
    VAL --> UI["UIManager / callbacks d'écran\naffichage de l'état de connexion"]

    SC -->|getInitCommand\nresetStartupCommandsSent\nsendPingCommand| GCODEHANDLER["ESP3DGCodeHandlerService"]
    GCODEHANDLER -->|réponses analysées| GCODEHOST["ESP3DGCodeHostService\nstreaming / contrôle de flux"]

    SETTINGS["ESP3DSettings NVS"] -->|baud_rate\nswap_rx_tx| SC

    CMD -->|dispatch| RENDER["ESP3DRenderingClient"]
    CMD -->|dispatch| GCODEHANDLER

    style SC fill:#4a90d9,color:#fff
```

| Collaborateur | Interaction |
|---|---|
| [`esp3d_core.md`](esp3d_core.md) — `ESP3DClient` | Classe de base — files de messages à double deque, fabrique de messages (`newMsg`, `setDataContent`, `deleteMsg`), utilitaires de mutex, insertion prioritaire |
| [`esp3d_commands.md`](esp3d_commands.md) — `ESP3DCommands` | `process(msg)` appelé pour chaque message RX défilé de la file ; `getOutputClient()` vérifié pour décider du routage et du filtrage du bruit |
| [`gcode_host.md`](gcode_host.md) — `ESP3DGCodeHandlerService` | `getInitCommand()`, `sendPingCommand()`, `resetStartupCommandsSent()` — crochets spécifiques au firmware cible |
| [`values.md`](values.md) — `ESP3DValues` | `set_value(connection_status / server_status)` pour le retour visuel de l'interface web ; surcharge `get_value()` thread-safe utilisée depuis la tâche RX |
| `ESP3DSettings` | `readUint32(esp3d_baud_rate)`, `readByte(esp3d_swap_rx_tx)` depuis la NVS dans `loadSettings()` |
| `ESP3DRenderingClient` | Reçoit les réponses CNC lorsque le port série est le client de sortie (cible du message = `all_clients`) |
| [`bluetooth_serial`](bluetooth_serial.md) | Module de transport frère — même base `ESP3DClient` et même modèle d'état de connexion |
| [`socket_client.md`](socket_client.md) | Module de transport frère — même base `ESP3DClient` et même modèle d'état de connexion |
| [`usb_serial.md`](usb_serial.md) | Module de transport frère — même base `ESP3DClient` et même modèle d'état de connexion |
| [`gcode_host.md`](gcode_host.md) | Détails du contrôle de flux du streaming, mécanisme de limitation des messages en vol et séquence de commandes de démarrage |
| [`CNC_Firmware_Integration.md`](CNC_Firmware_Integration.md) | Vue d'ensemble de l'intégration du firmware CNC |
| [`Communication_Transports.md`](Communication_Transports.md) | Module parent — les quatre modules de transport en contexte |

---

## Instance globale

```cpp
// esp3d_serial_client.cpp — definition
ESP3DSerialClient serialClient;

// esp3d_serial_client.h — declaration for other translation units
extern ESP3DSerialClient serialClient;
```

`serialClient` est un singleton de portée fichier. Les autres modules (hôte GCode, dispatcher de commandes, écran de paramètres de l'interface web) le référencent via la déclaration `extern`. Le singleton de configuration de la carte `esp3dSerialConfig` est défini dans le même fichier `.cpp` et transmis au client via `configure(&esp3dSerialConfig)` dans `loadSettings()`.
