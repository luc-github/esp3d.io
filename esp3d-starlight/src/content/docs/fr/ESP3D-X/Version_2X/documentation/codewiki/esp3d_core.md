---
title: "esp3d_core"
---

# esp3d_core

Le module `esp3d_core` constitue la couche fondamentale du firmware ESP3D-X. Il gère le cycle de vie du bootstrap du firmware, tous les paramètres persistants, le bus de messages inter-modules, le dispatcher de commandes `[ESP...]`, la couche d'abstraction matérielle, les utilitaires d'affichage LVGL (y compris l'instantané d'écran), un historique de messages de diagnostic à l'échelle du système et un ensemble d'aides pour chaînes sûres en mémoire. Tous les autres modules dépendent des services définis ici.

---

## Table des matières

1. [Aperçu de l'architecture](#aperçu-de-larchitecture)
2. [Composants](#components)
   - [ESP3DX — Bootstrap](#esp3dx--bootstrap)
   - [ESP3DSettings — paramètres persistants NVS](#esp3dsettings--paramètres-persistants-nvs)
   - [ESP3DJsonSettings — analyseur de configuration INI / JSON](#esp3djsonsettings--analyseur-de-configuration-ini--json)
   - [ESP3DClient et ESP3DMessage — bus de messages](#esp3dclient-et-esp3dmessage--bus-de-messages)
   - [ESP3DCommands — dispatcher de commandes](#esp3dcommands--distributeur-de-commandes)
   - [esp3d_hal / Esp3dTimout — abstraction matérielle](#esp3d_hal--esp3dtimout--abstraction-matérielle)
   - [Utilitaires LVGL — instantané et contrôle du minuteur](#utilitaires-lvgl--capture-et-contrôle-des-minuteries)
   - [Historique des messages système](#historique-des-messages-système)
   - [esp3d_string — utilitaires de chaînes](#esp3d_string--utilitaires-de-chaînes)
3. [Graphe de dépendance entre les composants](#graphe-de-dépendance-des-composants)
4. [Séquence d'initialisation](#séquence-dinitialisation)
5. [Flux de données du bus de messages](#flux-de-données-du-bus-de-messages)
6. [Flux du système de paramètres](#flux-du-système-de-paramètres)
7. [Flux de capture d'instantané](#flux-de-capture-dinstantané)
8. [Contraintes de mémoire et de sûreté vis-à-vis des threads](#contraintes-de-mémoire-et-de-sécurité-des-threads)
9. [Référence des types clés](#référence-des-types-clés)
10. [Documentation associée](#documentation-associée)

---

## Aperçu de l'architecture

```mermaid
graph TB
    subgraph esp3d_core["esp3d_core - Plateforme et infrastructure de base"]
        direction TB
        ESP3DX["ESP3DX\ncycle de vie du bootstrap"]
        Settings["ESP3DSettings\nparamètres sur NVS"]
        JsonSettings["ESP3DJsonSettings\nanalyseur de configuration INI / JSON"]
        Client["ESP3DClient\nfiles de messages (RX/TX)"]
        Message["ESP3DMessage\nstructure porteuse de message"]
        Commands["ESP3DCommands\ndispatcher de commandes [ESP...]"]
        HAL["esp3d_hal\nHAL · gestion du temps · Esp3dTimout"]
        LvglUtils["esp3d_lvgl\ninstantané · pause/reprise du minuteur"]
        SysMsg["Historique des messages système\nbuffer circulaire + hook de log"]
        StringUtils["esp3d_string\naides pour chaînes (thread-local)"]
    end

    entry_point["entry_point\nmain/main.cpp"] -->|"ESP3DX::begin()"| ESP3DX
    ESP3DX --> Settings
    ESP3DX --> Client
    ESP3DX --> Commands

    Commands --> Settings
    Commands --> Client
    Client --> Message

    LvglUtils -->|"instantané → sd"| Storage["Stockage et configuration\n(esp3d_sd)"]
    SysMsg -->|"set_value()"| Values["values\nESP3DValues"]
    SysMsg -->|"hook de log"| Log["esp3d_log"]

    Commands -->|"ESP900/ESP901/..."| CNCModules["Modules CNC / transport"]
    Settings -->|"lecture/écriture NVS"| NVS[("NVS Flash")]
    JsonSettings -->|"fichier INI"| FlashFS[("Flash FS / SD")]
```

---

## Components

### ESP3DX — Bootstrap

**File:** `main/core/includes/esp3d_x.h`

`ESP3DX` est le propriétaire unique de premier niveau du cycle de vie de l'ensemble du firmware. Il est instancié une seule fois (`main/main.cpp → app_main`) et n'expose que deux méthodes :

| Méthode | Description |
|--------|-------------|
| `begin()` | Initialise tous les sous-systèmes dans l'ordre des dépendances (voir ci-dessous) |
| `end()` | Stub, renvoie `true` (rien n'est arrêté) |

La classe est marquée `final` — elle n'est pas destinée à être sous-classée. Elle agit comme racine de composition : rien de l'ordre interne de démarrage ne fuit vers les autres modules.

```mermaid
sequenceDiagram
    participant main as app_main
    participant X as ESP3DX
    participant S as ESP3DSettings
    participant V as ESP3DValues
    participant UI as UI (esp3dXui / esp3dSmallUi)
    participant ST as esp3dXstream
    participant N as esp3dXnetwork

    main->>X: begin()
    X->>X: log reset reason, nvs_flash_init(), board_init()
    X->>S: validate NVS schema (reset to defaults if invalid)
    X->>X: optional services: sound, Lua, sensor, USB serial, camera
    X->>X: flash FS + SD, detect pending update (no execution yet)
    X->>V: initialize()
    X->>UI: translations + UI task (or Small UI dashboard)
    X->>X: headless or UI-driven update execution, then reboot
    X->>ST: begin() - CNC output client and gcode host
    X->>X: USB CDC device client (PC commands, when enabled)
    X->>N: begin() - WiFi / BT
    X-->>main: success
```

Notes sur l'ordre actuel :

- La **raison du redémarrage** est volontairement journalisée au niveau error (visible quel que soit le niveau de log).
- Avec un écran, une raison de redémarrage **inattendue** est également ajoutée à l'historique des messages système de l'écran en tant qu'erreur, `Unexpected reboot: <reason>` (`UIManager::initialize()`), afin de pouvoir la lire dans les builds de production où `esp3d_log` est supprimé à la compilation. Les démarrages normaux ne sont pas signalés : mise sous tension, broche de reset, `esp_restart()`, réveil après deep sleep, reset USB / JTAG (programmation ou outils de débogage). Cas typique : `BROWNOUT` = chute de la tension d'alimentation (hub/câble USB faible, batterie faible), et non un bug du firmware.
- Une mise à jour en attente (firmware, configuration, ressources, correctifs de ressources) n'est **détectée** qu'avant le démarrage de l'interface ; avec un écran, l'écran de mise à jour l'exécute après le rendu de la première frame (`waitFirstFrameRendered()`) ; sans écran, elle est uniquement journalisée. Le niveau Small UI n'a pas d'écran de mise à jour : il affiche la progression au moyen des valeurs `update_progress` / `update_status`.
- **Périphérique USB CDC** (`ESP3D_USB_CDC_DEVICE_FEATURE`) : lorsqu'il ne s'agit pas de la sortie CNC, le client de commandes PC sur le CDC #0 démarre après le flux ; un échec ne fait pas échouer le démarrage. `[ESP935]DISABLE` maintient le client à l'arrêt, mais le pilote reste installé (le port de log sur le CDC #1 continue de fonctionner). Lorsqu'il s'agit de la sortie CNC (`[ESP950]USB-CDC`), c'est déjà le flux qui l'a démarré.
- `esp3d_heap_milestone()` enregistre l'état du tas après chaque étape (`after_nvs_board`, `after_fs`, `after_lvgl_ui`, `after_gcode_stream`, `before_network_task`, `boot_complete`).

> Voir [entry_point.md](entry_point.md) pour le contexte de `app_main`.

---

### ESP3DSettings — paramètres persistants NVS

**Fichiers :** `main/core/includes/esp3d_settings.h`

`ESP3DSettings` stocke toute la configuration du firmware dans le Non-Volatile Storage (NVS) d'ESP-IDF. Il constitue la **source unique de vérité** pour tout l'état persistant — aucun autre module n'écrit directement dans le NVS.

#### Principes de conception

- **Accès typé** — méthodes de lecture/écriture distinctes par type (`byte`, `uint32`, `string`, `IP`).
- **Écritures sûres entre threads** — un `pthread_mutex_t` sérialise les séquences d'écriture+commit NVS ainsi que `reset()`. Les lectures sont sans verrou, car le NVS est en interne sûr entre threads et renvoie soit l'ancienne valeur commitée, soit la nouvelle, jamais une lecture partielle.
- **Versionnage du schéma** — `checkSchemaVersion()` détecte les mises en page NVS obsolètes après une mise à niveau du firmware et déclenche une réinitialisation aux valeurs par défaut. `reset()` écrit lui-même la version du schéma une fois les valeurs par défaut enregistrées : sans cela, le démarrage suivant voyait la version 0 (divergence majeure) et réinitialisait à nouveau, perdant chaque paramètre modifié depuis la première réinitialisation (par ex. le client de sortie choisi au premier démarrage après un effacement de la flash).
- **Validation** — chaque écriture publique est soumise à une méthode de validation avant d'atteindre le NVS. Exemples de règles tenant compte du build :
  - `esp3d_radio_mode` n'accepte que les modes radio compilés dans le build (off, WiFi STA / AP / setup AP, série BT, BLE) ; `esp3d_fallback_mode` (builds WiFi) n'accepte que off, STA, setup AP, AP limité et série BT ;
  - les listes de pas de jog / de vitesse d'avance (`esp3d_<axis>_jog_steps` / `_jog_feedrates`) acceptent, en plus des nombres, les balises de section `mm` / `in` (insensibles à la casse), voir [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md) ;
  - `esp3d_jog_wheel_sensitivity` (builds avec encodeur, cibles CNC) accepte 0–100 (0 = jog par pas classique).
- **Paramètres IP** — `readUint32()` lit aussi les paramètres `ip_t` dans les builds WiFi (et renvoie l'IP par défaut en cas d'échec) ; l'API de paramètres renvoyait autrefois une valeur erronée pour ceux-ci.

#### Index des paramètres

Les paramètres sont énumérés dans `ESP3DSettingIndex` (généré à partir de fichiers X-macro `.inc`). Cela garde l'en-tête court tout en permettant à des paramètres propres à certaines cartes d'étendre l'énumération sans modifier le code partagé.

```mermaid
classDiagram
    class ESP3DSettingDescription {
        +ESP3DSettingIndex index
        +const char* nvs_key
        +ESP3DSettingType type
        +uint16_t size
        +const char* default_val
        +const char* ini_section
        +const char* ini_key
    }

    class ESP3DSettings {
        +bool begin()
        +uint8_t readByte(index)
        +uint32_t readUint32(index)
        +const char* readString(index, buf, len)
        +bool writeByte(index, value)
        +bool writeUint32(index, value)
        +bool writeString(index, value)
        +bool isValidStringSetting(value, index)
        +bool reset()
        -pthread_mutex_t _mutex
        -bool writeByte_nolock(index, value)
        -bool writeUint32_nolock(index, value)
    }

    ESP3DSettings --> ESP3DSettingDescription : utilise la table
    ESP3DSettings --> NVS : lecture/écriture
```

#### Types de paramètres

| `ESP3DSettingType` | Stockage | Notes |
|--------------------|---------|-------|
| `byte_t`           | 1 octet  | Énumérations, drapeaux |
| `integer_t`        | 4 octets | Numéros de port, vitesses de transmission |
| `string_t`         | variable| SSID, noms d'hôtes, mots de passe |
| `ip_t`             | 4 octets | IP stockée comme `uint32_t` |
| `float_t`          | ≤15 caractères | Stockée comme chaîne ASCII |
| `mask` / `bitsfield` | variable | Drapeaux de fonctionnalités |

#### Instance globale

```cpp
extern ESP3DSettings esp3dXsettings;
```

---

### ESP3DJsonSettings — analyseur de configuration INI / JSON

**Fichier :** `main/core/includes/esp3d_json_settings.h`

`ESP3DJsonSettings` lit et écrit des valeurs section/clé dans des fichiers de configuration de type INI (stockés sur la flash ou la SD). Il est utilisé par le **service de mise à jour** pour appliquer des paramètres provenant d'un fichier de configuration fourni par l'utilisateur, sans réécrire toute la flash.

| Méthode | Description |
|--------|-------------|
| `readString(section, key)` | Renvoie la valeur de chaîne pour `[section] key =` |
| `writeString(section, key, value)` | Enregistre une valeur dans le fichier |

Un `pthread_mutex_t` protège l'état interne d'analyse (`_value`, `_valueIndex`) pendant toute la durée de `readString` et de `writeString` — le mutex doit être détenu pendant l'itération du fichier, car deux tâches pourraient sinon corrompre l'état partagé de l'analyseur.

`ESP3DParseError` communique aux appelants des raisons d'échec structurées au lieu d'un simple booléen.

```cpp
extern ESP3DJsonSettings esp3dXJsonSettings;
```

> Associé : [module de stockage et de configuration](Storage_and_Configuration.md) (le service de mise à jour l'utilise pour appliquer des correctifs INI depuis la SD).

---

### ESP3DClient et ESP3DMessage — bus de messages

**Fichier :** `main/core/includes/esp3d_client.h`

Ces deux types sont la colonne vertébrale de toute la communication inter-modules du firmware. Chaque transport (série, BT, USB, Socket, WebSocket) et chaque service qui produit ou consomme des données hérite de `ESP3DClient`.

#### ESP3DMessage

Un paquet unique transportant des données, transmis entre les composants :

```cpp
struct ESP3DMessage {
    uint8_t*                 data;
    size_t                   size;
    ESP3DClientType          origin;       // Sender identity
    ESP3DClientType          target;       // Intended receiver
    ESP3DAuthenticationLevel authentication_level;
    ESP3DRequest             request_id;   // HTTP request handle or numeric ID
    ESP3DMessageType         type;         // head | core | tail | unique
    ESP3DMessagePriority     priority;     // normal → back of queue; high → front
};
```

- `origin` / `target` utilisent `ESP3DClientType` (une énumération de tous les types de transport/service).
- `type` prend en charge le streaming en plusieurs parties : `head` ouvre une réponse, `core` transporte des blocs de charge utile, `tail` la referme, `unique` est un message autonome.
- **Priorité** : les messages `high` sont poussés au **début** de la file TX via `addFrontTxData()`, ce qui leur donne une distribution immédiate, avant les messages normaux en file.

#### ESP3DClient

Un gestionnaire de files bidirectionnel. Chaque transport concret en hérite :

```mermaid
classDiagram
    class ESP3DClient {
        +bool addRxData(msg)
        +bool addTxData(msg)
        +bool addFrontTxData(msg)
        +bool enqueueTxByPriority(msg)
        +ESP3DMessage* popRx()
        +ESP3DMessage* popTx()
        +bool clearRxQueue()
        +bool clearTxQueue()
        +size_t getRxMsgsCount()
        +size_t getTxMsgsCount()
        +static ESP3DMessage* newMsg(...)
        +static void deleteMsg(msg)
        +static ESP3DMessage* copyMsg(msg)
        -deque~ESP3DMessage*~ _rx_queue
        -deque~ESP3DMessage*~ _tx_queue
        -pthread_mutex_t* _rx_mutex
        -pthread_mutex_t* _tx_mutex
        -size_t _rx_max_size
        -size_t _tx_max_size
    }

    class ESP3DSerialClient { }
    class ESP3DBTSerialClient { }
    class ESP3DSocketClient { }
    class ESP3DWebsocketClient { }

    ESP3DClient <|-- ESP3DSerialClient
    ESP3DClient <|-- ESP3DBTSerialClient
    ESP3DClient <|-- ESP3DSocketClient
    ESP3DClient <|-- ESP3DWebsocketClient
```

> Voir [Communication_Transports.md](Communication_Transports.md) pour les implémentations de transport.

#### Discipline de file d'attente

```mermaid
flowchart LR
    Producer -->|"normal priority"| BackOfQueue["TX Queue\n(back)"]
    Producer -->|"high priority"| FrontOfQueue["TX Queue\n(front)"]
    FrontOfQueue --> Dispatcher
    BackOfQueue --> Dispatcher
    Dispatcher -->|"popTx()"| Transport
```

- Les tailles maximales des files sont définies par client via `setRxMaxSize()` / `setTxMaxSize()` (1024 octets par défaut).
- `purgeRxByOrigin()` / `purgeTxByOrigin()` permettent une suppression sélective lorsqu'un transport se déconnecte.
- `addRxData()` / `addTxData()` capturent `std::bad_alloc` provenant de la deque et journalisent la mémoire libre totale + le plus grand bloc.

#### Garde d'admission en cas de faible mémoire

Chaque transport appelle `ESP3DClient::rxAdmit(origin, data, size)` dans son `pushMsgToRxQueue()`, **avant toute allocation**. Seuils (`main/core/esp3d_client.cpp`) : réserve de 6144 o libres / 2048 o de plus grand bloc ; seuil critique pour la liaison CNC 3072 / 1024 o.

| Origine | Tas au-dessus de la réserve | Sous la réserve | Sous le seuil critique CNC |
|---|---|---|---|
| Liaison CNC (client de sortie) | admise | seules les lignes vitales (`ok`, `error`, `ALARM:`, bannière `Grbl…`, rapports d'état `<…>`) sont admises ; les échos, `[MSG:…]`, `[GC:…]` sont ignorés | les lignes vitales sont également refusées : saturation de la mémoire (débordement) |
| Toute autre entrée | admise | refusée ; à l'intérieur d'une rafale (une autre ligne < 500 ms plus tôt) ou au 3e refus en 1 s → débordement, sinon seule cette ligne est abandonnée (abandon isolé) | — |

Un débordement (`esp3d_rx_overflow_raise()`) **ferme l'entrée** : toute entrée à l'exception de la liaison CNC est refusée jusqu'à Restart / Recover (`esp3d_rx_input_reopen()`), à l'exception des commandes temps réel de sécurité unitaires (`! ~ ? 0x18 0x85`, `esp3d_rx_is_safety_realtime()`). Le même fichier contient les autres indicateurs de ligne perdue sans allocation, lus par la tâche hôte gcode : `esp3d_rx_line_lost()` / `esp3d_rx_buffer_lost()` (ligne perdue après admission, par origine), `esp3d_tx_line_lost()` (ligne destinée au contrôleur non envoyée). Réactions de l'hôte : [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) « Lost Lines, Input Overflow and Resets » ; conception : [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) §3.

---

### ESP3DCommands — Distributeur de commandes

**Fichier :** `main/core/includes/esp3d_commands.h`

`ESP3DCommands` analyse et achemine les commandes `[ESPNNN]` reçues de n'importe quel transport. C'est le point d'entrée unifié pour toute la configuration et le contrôle du firmware via l'ensemble de commandes ESP3D.

#### Flux de distribution

```mermaid
flowchart TD
    RX["ESP3DMessage entrante\nprovenant de n'importe quel transport"] --> Check{"is_esp_command()"}
    Check -->|"Non"| GCode["Transférer à l'hôte GCode"]
    Check -->|"Oui"| Auth{"Vérification du\nniveau d'authentification"}
    Auth -->|"Échec"| AuthErr["dispatchAuthenticationError()"]
    Auth -->|"Succès"| Exec["execute_internal_command(cmd, pos, msg)"]
    Exec --> Handler["Gestionnaire spécifique\nESP0 … ESP950"]
    Handler --> Dispatch["dispatch() → file TX du client cible"]
```

- `is_esp_command()` parcourt le tampon de message à la recherche du préfixe `[ESP`.
- `get_param()` / `hasTag()` extraient les paramètres nommés de la chaîne de commande.
- `dispatch()` est surchargé pour accepter des tampons bruts, des chaînes C ou un `ESP3DMessage*` complet.
- `dispatchAnswer()` met en forme les messages de réponse JSON ou en texte brut.
- `_lastESP3DCmdOrigin` avale le `\n`/`\r` final **uniquement sur le même transport** que celui qui a envoyé la commande — cela empêche une nouvelle ligne parasite sur la série d'être silencieusement ignorée à cause d'une commande BT.
- `checkCommandChannelLine(level, msg, size)` (versions avec authentification) contrôle les canaux de commande qui n'ont aucun enregistrement de session — la console UART0 et le client périphérique USB CDC conservent leur propre `level`. Un `pwd=` sur une commande ESP définit le niveau (un mot de passe incorrect donne l'accès invité) ; sur une autre ligne, il ne peut que connecter un invité. La ligne est refusée lorsque le niveau est invité et qu'il ne s'agit pas d'une commande ESP. Voir [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md) §2.2.
- **Écho de débogage série** des lignes CNC (lorsque la série n'est pas le client de sortie) : les rapports d'état `<…>` du client socket / WebSocket ne sont pas renvoyés (ils arrivent toutes les ~200 ms), sauf la réponse à un `?` tapé sur la console série dans la seconde précédente ; une fin de ligne seule n'est ignorée que si elle suit une ligne ignorée (FluidNC envoie `\r\n`, scindée en deux par le transport).
- `ESP3DClientType::usb_cdc_device` (18) est le client périphérique USB CDC natif (`ESP3D_USB_CDC_DEVICE_FEATURE`) : `dispatch()` achemine vers `usbCdcDeviceClient.process()` et refuse le message lorsque le client n'est pas démarré.

#### Aperçu des plages de commandes

| Plage | Domaine |
|-------|------|
| ESP0 | Aide / liste de commandes |
| ESP100–ESP115 | Configuration radio et réseau (STA / AP, IP, nom d'hôte, mode radio, `[ESP109]` reconnexion STA depuis le repli de configuration) |
| ESP120–ESP135 | HTTP, serveur de socket, client CNC-over-IP (socket TCP / WebSocket) |
| ESP140 | Time / NTP |
| ESP160–ESP190 | Serveur WebSocket, caméra, WebDAV |
| ESP200–ESP216 | Carte SD, capteur, sortie d'état de l'écran, capture de l'affichage |
| ESP250–ESP290 | Son, luminosité, orientation, thème, délai |
| ESP300–ESP301 | Scripts Lua (exécution, état / contrôle) |
| ESP400–ESP460 | Paramètres, scan AP, état (`[ESP420]`, incl. variante de compilation), pool mémoire LVGL, `[ESP444]` RESET / RESTART / FACTORY (démarrage sur l'application d'usine), découverte ESP3D et CNC-over-IP (mDNS), langue de l'interface |
| ESP500–ESP555 | Authentification / mots de passe |
| ESP600–ESP610 | Notifications push |
| ESP700–ESP800 | Systèmes de fichiers Flash / SD / globaux, streaming de fichiers et ses scripts, version du firmware |
| ESP900–ESP950 | Série et série USB, buzzer, client d'appareil USB CDC natif (`[ESP935]`), client de sortie par défaut (`[ESP950]`, incl. `USB-OTG` / `USB-CDC`) |

> Les implémentations individuelles des commandes se trouvent dans [esp3d_commands.md](esp3d_commands.md).

#### Instance globale

```cpp
extern ESP3DCommands esp3dCommands;
```

---

### esp3d_hal / Esp3dTimout — Abstraction matérielle

**Fichier :** `main/core/includes/esp3d_hal.h`

L'espace de noms `esp3d_hal` encapsule les primitives de minuterie FreeRTOS afin que le reste du firmware n'appelle pas directement les API de tick ESP-IDF.

| Fonction / Classe | Description |
|-----------------|-------------|
| `esp3d_hal::millis()` | Millisecondes depuis le démarrage (`int64_t`) |
| `esp3d_hal::micros()` | Microsecondes depuis le démarrage (`int64_t`) |
| `esp3d_hal::seconds()` | Secondes depuis le démarrage (`int64_t`) |
| `esp3d_hal::getEfuseMac()` | Adresse MAC unique de la puce sur 64 bits |
| `esp3d_hal::wait(ms)` | Délai bloquant — minimum `ESP3D_MINIMAL_WAIT` (10 ms = 1 tick FreeRTOS à 100 Hz). `wait(0)` = `taskYIELD()` pur. Une valeur inférieure à un tick ne constitue qu'un yield et journalise une erreur (tripwire) |
| `esp3d_hal::resetReason()` | Raison lisible de la dernière réinitialisation (mise sous tension, broche externe, redémarrage logiciel, PANIC, watchdog d'interruption / de tâche / autre, veille profonde, BROWNOUT, SDIO). Journalisée au démarrage et signalée par le débogage `[ESP420]`, pour distinguer un problème de câble / d'alimentation d'un crash ou d'un watchdog |
| `Esp3dTimout` | Objet de minuterie RAII |

#### `Esp3dTimout`

```cpp
class Esp3dTimout final {
public:
    Esp3dTimout(int64_t timeout);   // timeout in milliseconds
    bool isTimeout();               // true if elapsed > timeout
    void reset();                   // restart the timer
};
```

**Utilisation typique :**

```cpp
Esp3dTimout t(5000); // 5-second timeout
while (!t.isTimeout()) {
    if (done()) { break; }
    esp3d_hal::wait(ESP3D_MINIMAL_WAIT);
}
```

#### Constantes d'attente

| Constante | Valeur | Signification |
|----------|-------|---------|
| `ESP3D_MINIMAL_WAIT` | 10 ms | Sommeil réel le plus court (1 tick FreeRTOS) |
| `ESP3D_ONLY_YIELD` | 0 ms | Yield pur — aucun délai, aucune alimentation de l'IDLE |

---

### Utilitaires LVGL — Capture et contrôle des minuteries

**Fichiers :** `main/core/esp3d_lvgl.cpp`, `main/core/includes/esp3d_lvgl.h`

Ces utilitaires font le lien entre le moteur d'affichage LVGL et le reste du firmware pour deux besoins spécifiques : **mettre en pause toutes les minuteries LVGL** avant une capture d'écran, et **capturer une image plein écran** dans un fichier sur la carte SD.

> ⚠️ Toutes les opérations LVGL s'exécutent sur le **cœur 1** dans la tâche LVGL. Ces utilitaires ne doivent jamais être appelés depuis une ISR à haute fréquence ou une tâche non-LVGL sans synchronisation appropriée.

#### Gestion des minuteries

| Fonction | Description |
|----------|-------------|
| `lv_timer_pause_all()` | Parcourt toutes les minuteries LVGL actives et met chacune en pause ; enregistre leurs handles (jusqu'à `MAX_TRACKED_TIMERS = 32`). Idempotent — sans risque si elles sont déjà en pause. |
| `lv_timer_resume_all()` | Reprend uniquement les minuteries mises en pause par l'appel précédent ; valide chaque handle avec `lv_timer_is_valid()` avant de reprendre. |
| `lv_timer_is_valid(timer)` | Parcourt la liste des minuteries LVGL pour vérifier qu'un handle est toujours valide. |

#### Fonctionnalité de capture (`ESP3D_SNAPSHOT_FEATURE`)

Une machine à états protégée par un mutex capture chaque pixel du callback de flush LVGL dans un fichier binaire sur la carte SD :

```mermaid
stateDiagram-v2
    [*] --> Uninitialised
    Uninitialised --> Ready: esp3d_snapshot_init()
    Ready --> Capturing: esp3d_snapshot(filename)
    Capturing --> Ready: capture terminée / erreur / abandon
    Ready --> [*]: esp3d_snapshot_deinit()

    state Capturing {
        [*] --> Phase1_Prepare: ouvrir le fichier SD, écrire l'en-tête
        Phase1_Prepare --> Phase2_Config: définir expected_pixels, ongoing=true
        Phase2_Config --> Phase3_Capture: lv_obj_invalidate + lv_refr_now
        Phase3_Capture --> Phase4_Finalise: tous les pixels capturés ou timeout (5 s)
        Phase4_Finalise --> [*]: fermer le fichier, effacer l'état
    }
```

**File format (`raw_header_t`):**

```c
typedef struct {
    char     signature[4];  // "E3D\0"
    uint32_t width;         // horizontal resolution
    uint32_t height;        // vertical resolution
    uint32_t format;        // 0 = RGB565, 1 = RGB888
    uint32_t reserved;
} __attribute__((packed)) raw_header_t;
```

Les données de pixels suivent l'en-tête sous forme de pixels bruts compressés (2 octets/pixel pour RGB565, 4 octets/pixel pour RGB888). Les outils de conversion dans `tools/images_converter/` peuvent les transformer en PNG.

> **Bizarrerie LVGL connue :** avec le pilote ILI9341 lorsque `LV_COLOR_DEPTH == 16`, `sizeof(lv_color_t)` renvoie 3 octets (incorrect). Le code de capture force `bytes_per_pixel = 2` pour RGB565. À revérifier à chaque mise à niveau de LVGL.

| API | Description |
|-----|-------------|
| `esp3d_snapshot_init()` | Création unique du mutex |
| `esp3d_snapshot(filename)` | Déclenche la capture ; bloque jusqu'à la fin ou au timeout |
| `esp3d_snapshot_is_active()` | Interrogation depuis d'autres tâches |
| `esp3d_snapshot_abort()` | Annule une capture en cours |
| `esp3d_snapshot_deinit()` | Libère le mutex |
| `esp3d_snapshot_estimate_size()` | Calcule la taille de fichier attendue avant la capture |

---

### Historique des messages système

**Fichiers :** `main/core/esp3d_system_message_history.cpp`, `main/core/includes/esp3d_system_message_history.h`

Un buffer circulaire thread-safe (20 entrées max) de messages de diagnostic propres au boîtier de commande — distinct des messages du firmware CNC. Utilisé par l'interface pour afficher les avertissements de démarrage, les échecs de chargement de ressources et les erreurs de personnalisation de thème.

#### Types de messages

```cpp
enum class ESP3DSystemMessageType : uint8_t {
    info    = 0,
    warning = 1,
    error   = 2
};

struct ESP3DSystemMessage {
    ESP3DSystemMessageType type;
    std::string content;
};
```

#### API

| Fonction | Description |
|----------|-------------|
| `esp3d_system_message_add(type, content)` | Ajoute au ring buffer ; notifie l'interface web via `ESP3DValues` |
| `esp3d_system_message_clear()` | Vide le buffer ; efface la valeur de l'interface web |
| `esp3d_system_message_get_history()` | Renvoie une **copie d'instantané** sous verrou — ne jamais parcourir directement la deque vivante |
| `esp3d_system_message_hook_log_errors()` | Enregistre un hook `esp3d_log` : chaque appel à `esp3d_log_e()` où que ce soit dans le firmware est automatiquement transféré ici sous forme de message `error` |

Les échecs d'allocation sont absorbés : un `std::bad_alloc` sur `push_back` ou sur la copie d'instantané est capturé et simplement compté (`s_drop_count`). Le chemin d'ajout ne journalise rien lui-même — il s'exécute depuis le hook d'erreur de log pendant que le mutex de log est détenu, donc appeler `esp3d_log` à cet endroit provoquerait un auto-deadlock.

#### Intégration avec ESP3DValues

Chaque opération `add` / `clear` appelle :

```cpp
esp3dXValues.set_value(ESP3DValuesIndex::local_message_history, content);
```

Cela déclenche tout abonné de l'interface web (par ex. l'écran d'état du firmware) sans polling. Le mutex qui protège le ring buffer n'est **jamais détenu** pendant l'appel à `set_value()` — le système Values possède son propre verrou, et un verrouillage imbriqué provoquerait un deadlock.

```mermaid
flowchart LR
    AnyModule -->|"esp3d_log_e(...)"| LogEngine["esp3d_log"]
    LogEngine -->|"onLogHook(ERROR, msg)"| SysHistory["Historique des messages système\n(ring buffer, max 20)"]
    SysHistory -->|"set_value(local_message_history)"| Values["ESP3DValues\n(observable)"]
    Values -->|"callback d'abonné"| UIScreen["Écran d'état du firmware\n/ tout abonné"]
```

> Voir [esp3d_log.md](esp3d_log.md) pour l'API d'enregistrement des hooks. Voir [values.md](values.md) pour le système observable.

---

### esp3d_string — Utilitaires de chaînes

**File:** `main/core/esp3d_string.cpp`

Une collection de fonctions utilitaires utilisées dans tout le firmware pour la mise en forme et la manipulation de chaînes. Toutes les fonctions qui renvoient des pointeurs utilisent des **tampons statiques `thread_local`** — les pointeurs renvoyés restent valides jusqu'à ce que la même fonction soit appelée de nouveau **depuis le même thread**. Ne stockez jamais ces pointeurs d'une tâche à l'autre ni au-delà d'un second appel.

#### Functions

| Fonction | Description |
|----------|-------------|
| `set_precision(str, precision)` | Formate une chaîne flottante avec `N` décimales |
| `str_replace(str, old, new)` | Remplace toutes les occurrences d'une sous-chaîne |
| `str_trim(str)` | Supprime les espaces en début et en fin |
| `str_toUpperCase(str*)` | Passage en majuscules sur place (`std::string`) |
| `str_toLowerCase(str*)` | Minuscules sur place (`std::string`) |
| `formatBytes(bytes)` | Chaîne de taille lisible par un humain (`B`, `KB`, `MB`, `GB`) |
| `urlDecode(text)` | Décode les séquences percent d'une chaîne d'URL |
| `urlEncode(text)` | Encode les séquences percent d'une chaîne d'URL |
| `endsWith(str, endpart)` | Vérification du suffixe |
| `startsWith(str, startPart)` | Vérification du préfixe |
| `getContentType(filename)` | Associe l'extension de fichier au type MIME |
| `find(str, sub, start)` | Recherche de sous-chaîne vers l'avant |
| `rfind(str, sub, start)` | Recherche de sous-chaîne vers l'arrière |
| `getPathFromString(str)` | Extrait le chemin du répertoire (supprime le nom de fichier) |
| `getFilenameFromString(str)` | Extrait le nom de fichier (gère le `/` final) |
| `getTimeString(time, isGMT)` | Formate `time_t` au format RFC 1123 (GMT) ou ISO 8601 (local) |
| `generateUUID(seed)` | Génère un UUID pseudo-aléatoire de 36 caractères |
| `expandString(s, formatspace)` | Développe les macros `%ESP_IP%`, `%ESP_NAME%`, `%ESP_DATETIME%` |
| `char_toUpperCase(char*)` | Passage en majuscules sur place (chaîne C) |

#### Modèle de sécurité des threads

```mermaid
flowchart TD
    TaskA["Task A\nCalls str_trim()"] --> TLSA["thread_local buffer A"]
    TaskB["Task B\nCalls str_trim()"] --> TLSB["thread_local buffer B"]
    TLSA -.->|"Independent"| TLSB
```

Chaque tâche FreeRTOS possède sa propre copie de chaque buffer `thread_local`. Deux tâches peuvent appeler le même utilitaire simultanément sans condition de course. Au sein d'une même tâche, un second appel **écrase** le résultat précédent.

> ⚠️ Les opérations `std::string` de ces utilitaires peuvent lever `std::bad_alloc` en cas d'épuisement du tas. Toutes les fonctions capturent cette exception et renvoient une valeur de repli sûre (généralement l'entrée d'origine), conformément à la [Contraintes de mémoire](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) du projet.

---

## Graphe de dépendance des composants

```mermaid
graph TD
    ESP3DX --> ESP3DSettings
    ESP3DX --> ESP3DClient
    ESP3DX --> ESP3DCommands
    ESP3DX --> LvglUtils["utilitaires esp3d_lvgl"]
    ESP3DX --> SysMsg["Historique des messages système"]

    ESP3DCommands --> ESP3DSettings
    ESP3DCommands --> ESP3DClient
    ESP3DCommands --> StringUtils["esp3d_string"]

    ESP3DClient --> ESP3DMessage

    SysMsg --> Values["ESP3DValues\n(module de valeurs)"]
    SysMsg --> LogEngine["esp3d_log"]

    LvglUtils --> HAL["esp3d_hal"]
    LvglUtils --> SDCard["esp3d_sd\n(écriture d'instantané)"]

    ESP3DJsonSettings --> FlashFS["Flash FS"]
    ESP3DSettings --> NVS[("NVS Flash")]

    StringUtils --> HAL
    StringUtils -.->|"optionnel"| WiFi["ESP3DWifiClient\n(expansion IP/nom d'hôte)"]
    StringUtils -.->|"optionnel"| Time["TimeService\n(expansion date/heure)"]

    subgraph External
        NVS
        FlashFS
        SDCard
        Values
        LogEngine
        WiFi
        Time
    end
```

---

## Séquence d'initialisation

```mermaid
sequenceDiagram
    participant main as app_main
    participant X as ESP3DX::begin()
    participant S as ESP3DSettings
    participant J as ESP3DJsonSettings
    participant V as ESP3DValues
    participant C as ESP3DCommands
    participant T as Transports
    participant UI as LVGL / UIManager
    participant H as System Msg History

    main->>X: begin()
    X->>S: isValidSettingsNvs() / checkSchemaVersion()
    alt Schema invalid or first boot
        S->>S: reset() → write all defaults + schema version
    end
    X->>J: (ready - lazy init on first use)
    X->>V: initialise value slots
    X->>UI: start LVGL task (Core 1)
    UI->>H: esp3d_system_message_hook_log_errors() (in UIManager::initialize)
    X->>T: esp3dXstream.begin() - output client + gcode host
    X->>T: esp3dXnetwork.begin() - WiFi / BT transports
    X-->>main: success
```

`ESP3DCommands` est une instance globale sans étape de démarrage explicite. L'ordre complet, avec les services optionnels, est décrit dans [ESP3DX — Bootstrap](#esp3dx--bootstrap).

---

## Flux de données du bus de messages

```mermaid
flowchart TD
    Serial["Tâche RX série\n(Core 0)"] -->|"ESP3DMessage*"| SerialClient["ESP3DSerialClient\nfile RX"]
    BT["Tâche RX série BT\n(Core 0)"] -->|"ESP3DMessage*"| BTClient["ESP3DBTSerialClient\nfile RX"]
    HTTP["Gestionnaire HTTP\n(tâche httpd)"] -->|"ESP3DMessage*"| Commands

    SerialClient -->|"popRx()"| Commands["ESP3DCommands::process()"]
    BTClient -->|"popRx()"| Commands

    Commands -->|"is_esp_command → exécution"| Handler["Gestionnaire ESPxxx"]
    Commands -->|"pas commande esp → transfert"| GCodeHost["Service GCode Host"]

    Handler -->|"dispatch() → priorité normale"| TargetTX["Client cible\nfile TX (arrière)"]
    Handler -->|"dispatch() → priorité haute"| TargetTXFront["Client cible\nfile TX (avant)"]

    TargetTX --> TX["Tâche TX transport\n→ sortie physique"]
    TargetTXFront --> TX
```

---

## Flux du système de paramètres

```mermaid
flowchart TD
    Boot["Boot / ESP3DX::begin()"] -->|"isValidSettingsNvs()"| NVS[("NVS Flash")]
    NVS -->|"schema OK"| Ready["Settings ready"]
    NVS -->|"schema mismatch\nor missing"| Reset["reset()\nwrite all defaults"]
    Reset --> NVS

    UIScreen["LVGL Settings Screen"] -->|"[ESP401] key=... val=..."| Commands["ESP3DCommands\nESP401 handler"]
    Commands -->|"isValidXxxSetting()"| Validate{"Valid?"}
    Validate -->|"No"| ErrResp["Error response"]
    Validate -->|"Yes"| Write["writeXxx(index, value)"]
    Write -->|"mutex lock → nvs_set + nvs_commit → mutex unlock"| NVS

    SD["SD update file\n(esp3d.ini)"] -->|"parse INI"| JsonSettings["ESP3DJsonSettings"]
    JsonSettings -->|"findSettingByIni(section, key)"| Settings["ESP3DSettings"]
    Settings -->|"writeXxx()"| NVS
```

---

## Flux de capture d'instantané

```mermaid
sequenceDiagram
    participant CMD as Gestionnaire ESP216
    participant Snap as esp3d_snapshot()
    participant LVGL as Callback de vidage LVGL
    participant SD as Carte SD

    CMD->>Snap: esp3d_snapshot("/sd/snap.raw")
    Snap->>Snap: prendre le mutex
    Snap->>SD: ouvrir le fichier, écrire raw_header_t
    Snap->>Snap: mettre ongoing=true, libérer le mutex
    Snap->>LVGL: lv_obj_invalidate + lv_refr_now
    loop Chaque appel de vidage (lignes de pixels)
        LVGL->>SD: fwrite données de pixels
        LVGL->>Snap: incrémenter captured_pixels
    end
    Snap->>Snap: interroger jusqu'à captured_pixels == attendu (timeout 5 s)
    Snap->>Snap: prendre le mutex, ongoing=false
    Snap->>SD: fclose
    Snap->>Snap: libérer le mutex
    Snap-->>CMD: true (succès) / false (erreur/timeout)
```

---

## Contraintes de mémoire et de sécurité des threads

| Point | Implémentation |
|---------|----------------|
| Atomicité de l'écriture NVS | `pthread_mutex_t` dans `ESP3DSettings` — non récursif, détenu uniquement pendant `set + commit` ou `reset()` |
| Accès à la file de messages | `pthread_mutex_t*` par client pour les files RX et TX |
| Historique des messages système | `pthread_mutex_t` — jamais détenu pendant l'appel à `esp3dXValues.set_value()` |
| État de l'analyse des paramètres JSON | `pthread_mutex_t` pendant toute la durée de `readString` / `writeString` |
| État de l'instantané | mutex FreeRTOS `SemaphoreHandle_t` — timeout de 1 seconde à l'acquisition |
| Utilitaires de chaînes | buffers statiques `thread_local` — une copie par tâche FreeRTOS, aucun partage |
| `std::string` dans les chemins critiques | Évités ou encapsulés dans `try/catch(std::bad_alloc)` avec repli sûr |
| Opérations LVGL | Doivent s'exécuter uniquement sur la tâche LVGL du **Core 1** ; ne jamais appeler depuis le Core 0 ou une ISR |
| Allocation dynamique | Vérifications du tas requises — pire cas ~10 KB disponibles en mode BT |

> Voir [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) pour la procédure complète relative à la fragmentation du tas.

---

## Référence des types clés

| Type | En-tête | Rôle |
|------|--------|---------|
| `ESP3DX` | `esp3d_x.h` | Racine du cycle de vie du firmware |
| `ESP3DSettings` | `esp3d_settings.h` | Accès aux paramètres NVS |
| `ESP3DSettingIndex` | `esp3d_settings.h` | Identifiants de paramètres typés |
| `ESP3DSettingDescription` | `esp3d_settings.h` | Métadonnées par paramètre |
| `ESP3DJsonSettings` | `esp3d_json_settings.h` | Analyseur de configuration INI/JSON |
| `ESP3DClient` | `esp3d_client.h` | Classe de base des files de messages |
| `ESP3DMessage` | `esp3d_client.h` | Transporteur de messages |
| `ESP3DMessageType` | `esp3d_client.h` | `head/core/tail/unique` |
| `ESP3DMessagePriority` | (types client) | `normal/high` |
| `ESP3DCommands` | `esp3d_commands.h` | Routeur de commandes `[ESP...]` |
| `Esp3dTimout` | `esp3d_hal.h` | Utilitaire de timeout RAII |
| `raw_header_t` | `esp3d_lvgl.h` | En-tête de fichier d'instantané |
| `ESP3DSystemMessage` | `esp3d_system_message_history.h` | Enregistrement de message de diagnostic |
| `ESP3DSystemMessageType` | `esp3d_system_message_history.h` | `info/warning/error` |
| `ESP3DParseError` | `esp3d_json_settings.h` | Codes d'erreur d'analyse JSON |

---

## Documentation associée

| Document | Relation |
|----------|-------------|
| [entry_point.md](entry_point.md) | Appelle `ESP3DX::begin()` — démarrage du firmware |
| [esp3d_commands.md](esp3d_commands.md) | Implémente les gestionnaires de commandes `ESP0`–`ESP950` |
| [esp3d_log.md](esp3d_log.md) | Infrastructure de journalisation ; `esp3d_core` enregistre un hook d'erreur |
| [values.md](values.md) | Système observable `ESP3DValues` — reçoit les notifications de messages système |
| [esp3d_activity_manager.md](esp3d_activity_manager.md) | Suivi d'activité, utilise le flux de messages `ESP3DClient` |
| [translations.md](translations.md) | Service de traduction, appelé par l'interface web via les utilitaires `esp3d_string` |
| [Communication_Transports.md](Communication_Transports.md) | Tous les transports dérivent de `ESP3DClient` |
| [ui_core.md](ui_core.md) | L'interface web LVGL utilise les utilitaires d'instantané et de minuterie de ce module |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Contraintes de tas / fragmentation qui régissent les règles d'allocation ici |
| [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | Niveaux de macro `esp3d_log`, backends, enregistrement de hook |
