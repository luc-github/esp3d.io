---
title: "Module de commandes ESP3D"
---

# Module de commandes ESP3D

## Introduction

Le module `esp3d_commands` est le moteur central de distribution des commandes du firmware ESP3D. Il implémente la classe `ESP3DCommands`, qui détecte, analyse, authentifie, achemine et traite toutes les commandes de contrôle `[ESPxxx]` reçues depuis n'importe quel canal de transport.

Chaque voie de communication — UART série, Bluetooth SPP/BLE, USB série, socket TCP, WebSocket — achemine le texte entrant par ce module. Lorsqu'un jeton de commande `[ESPxxx]` est détecté dans un message, le module en prend la responsabilité : il extrait les paramètres, applique le niveau d'authentification de l'appelant, exécute la méthode de gestionnaire correspondante, puis renvoie la réponse au client d'origine, en texte brut ou au format JSON.

Le module est également chargé de transmettre les messages qui ne sont pas des commandes au firmware CNC via le transport actif, et de gérer le streaming des réponses multi-parties (types de messages head / core / tail).

---

## Aperçu de l'architecture

```
                    ┌─────────────────────────────────┐
                    │     Communication Transports     │
                    │  Serial │ BT │ USB │ Socket │ WS │
                    └──────────────┬──────────────────┘
                                   │ ESP3DMessage
                                   ▼
                    ┌──────────────────────────────────┐
                    │         ESP3DCommands            │
                    │  process() → is_esp_command()    │
                    │  → execute_internal_command()    │
                    └───┬──────────────────────────────┘
                        │
            ┌───────────┼──────────────────────────────┐
            ▼           ▼                              ▼
  ESP3DAuthentication  ESP3DSettings            ESP3DValues
  (auth gate)          (NVS read/write)         (runtime events)
            │
            ▼
    ┌──────────────────────────────────────────────────┐
    │               Command Handlers                   │
    │  System │ Network │ Files │ Display │ Auth │ …   │
    └──────────────────────────────────────────────────┘
            │
            ▼  dispatch() / dispatchAnswer()
                    ┌───────────────────┐
                    │  Target Transport │
                    └───────────────────┘
```

---

## Emplacement du module

| Élément | Chemin |
|---|---|
| Déclaration de la classe | `main/core/includes/esp3d_commands.h` |
| Implémentations des commandes | `main/core/commands/esp*.cpp` |
| Groupe de l'arborescence des modules | `Core_Platform_&_Infrastructure` → `esp3d_commands` |

---

## Types de données clés

### `ESP3DMessage`

Le conteneur de messages universel qui circule dans tous les transports et dans ce module.

```cpp
struct ESP3DMessage {
    uint8_t              *data;                    // Raw payload bytes
    size_t                size;                    // Payload size
    ESP3DClientType       origin;                  // Sending client type
    ESP3DClientType       target;                  // Receiving client type
    ESP3DAuthenticationLevel authentication_level; // guest / user / admin
    ESP3DRequest          request_id;              // Response routing key
    ESP3DMessageType      type;                    // head | core | tail
    ESP3DMessagePriority  priority;                // normal (back) | high (front)
};
```

`ESP3DMessageType` pilote le streaming multi-parties : une réponse logique unique est découpée en un `head` (segment d'ouverture), zéro ou plusieurs segments `core` (entrées du corps) et un `tail` (segment de fermeture avec résumé). Cela évite de grandes allocations dans le tas pour les listages de répertoire ou les dumps de réglages.

### `ESP3DCommands` (résumé de l'API publique)

```cpp
class ESP3DCommands {
public:
    // Command detection and dispatch
    bool is_esp_command(uint8_t *sbuf, size_t len);
    void process(ESP3DMessage *msg);
    void execute_internal_command(int cmd, int cmd_params_pos, ESP3DMessage *msg);

    // Structured response helpers
    bool dispatchAnswer(ESP3DMessage *msg, uint cmdid, bool json,
                        bool hasError, const char *answerMsg);
    bool dispatchIdValue(bool json, const char *Id, const char *value,
                         ESP3DClientType target, ESP3DRequest requestId,
                         bool isFirst = false);
    bool dispatchKeyValue(bool json, const char *key, const char *value,
                          ESP3DClientType target, ESP3DRequest requestId,
                          bool nested = false, bool isFirst = false);
    bool dispatchSetting(bool json, const char *filter,
                         ESP3DSettingIndex index, const char *help,
                         const char **optionValues, const char **optionLabels,
                         uint32_t maxsize, uint32_t minsize, uint32_t minsize2,
                         uint8_t precision, const char *unit, bool needRestart,
                         ESP3DClientType target, ESP3DRequest requestId,
                         bool isFirst = false);
    bool dispatchAuthenticationError(ESP3DMessage *msg, uint cmdid, bool json);

    // Command channels without a session record (UART0 console, USB CDC
    // device): pwd= handling and guest refusal per line (AUTHENTICATION builds)
    bool checkCommandChannelLine(ESP3DAuthenticationLevel &level,
                                 const uint8_t *msg, size_t size);

    // FACTORY builds: point the next boot to the factory partition
    bool rebootToFactory();

    // Low-level dispatch overloads
    bool dispatch(ESP3DMessage *msg);
    bool dispatch(ESP3DMessage *msg, const char *sbuf);
    bool dispatch(ESP3DMessage *msg, uint8_t *sbuf, size_t len);
    bool dispatch(const char *sbuf, ESP3DClientType target,
                  ESP3DRequest requestId,
                  ESP3DMessageType type = ESP3DMessageType::head,
                  ESP3DClientType origin = ESP3DClientType::command,
                  ESP3DAuthenticationLevel authentication_level =
                      ESP3DAuthenticationLevel::guest);

    // Parameter extraction
    const char *get_param(ESP3DMessage *msg, uint start,
                          const char *label, bool *found = nullptr);
    const char *get_clean_param(ESP3DMessage *msg, uint start);
    bool        hasTag(ESP3DMessage *msg, uint start, const char *label);
    bool        has_param(ESP3DMessage *msg, uint start);

    // Output client management
    ESP3DClientType getOutputClient(bool fromSettings = false);
    void            setOutputClient(ESP3DClientType output_client);
    bool            canSendData();
    void            flush();
};
```

---

## Flux de traitement des commandes

```
Transport RX task
      │
      │  ESP3DMessage (raw bytes from wire)
      ▼
ESP3DCommands::process(msg)
      │
      ├── is_esp_command() ─── No ──► forward to CNC transport (GCode path)
      │
      └── Yes: extract cmd number + params_pos
                │
                ▼
      execute_internal_command(cmd, params_pos, msg)
                │
                ├── [ESP3D_AUTHENTICATION_FEATURE]
                │   check msg->authentication_level
                │   insufficient? ──► dispatchAuthenticationError()
                │
                └── route to ESPxxx(cmd_params_pos, msg)
                            │
                            ├── get_param() / hasTag() / get_clean_param()
                            ├── business logic (FS, settings, network…)
                            │
                            ├── dispatch(msg, head_payload)       [type=head]
                            ├── dispatch(newMsg, entry_payload)   [type=core] ×N
                            └── dispatch(newMsg, tail_payload)    [type=tail]
                                        │
                                        ▼
                               Target client TX queue
```

---

## Format de la réponse

Chaque gestionnaire respecte une balise `json` facultative dans les paramètres de la commande. Sans elle, la sortie est un texte lisible par un humain ; avec `json`, c'est du JSON structuré compatible avec la WebUI.

**Exemple en texte brut (listage de répertoire ESP720) :**
```
Directory on Flash : /
[config]
boot.txt            2024-01-15 10:23:01   512 B
Files: 1, Dirs: 1
Total: 1.00 MB, Used: 24.00 KB, Available: 1.00 MB
```

**Exemple JSON (listage de répertoire ESP720) :**
```json
{
  "cmd": "720",
  "status": "ok",
  "data": {
    "path": "/",
    "files": [
      {"name": "config", "size": "-1"},
      {"name": "boot.txt", "size": "512 B", "time": "2024-01-15 10:23:01"}
    ],
    "total": "1.00 MB",
    "used": "24.00 KB",
    "occupation": "2"
  }
}
```

---

## Modèle d'authentification

Toutes les commandes vérifient `msg->authentication_level` avant l'exécution. Le modèle comporte trois niveaux :

| Niveau | Symbole | Accès |
|---|---|---|
| Aucune authentification | `guest` | Uniquement les commandes publiques en lecture seule |
| Utilisateur normal | `user` | La plupart des commandes en lecture + des commandes en écriture limitées |
| Administrateur | `admin` | Toutes les commandes, y compris l'écriture des réglages |

Lorsque l'accès est refusé, `dispatchAuthenticationError()` envoie une erreur structurée sans révéler l'état du système. Le motif de garde standard utilisé dans chaque gestionnaire :

```cpp
#if ESP3D_AUTHENTICATION_FEATURE
if (msg->authentication_level == ESP3DAuthenticationLevel::guest) {
    dispatchAuthenticationError(msg, COMMAND_ID, json);
    return;
}
#endif
```

Comment le niveau est attribué par transport : [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md), [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md). Sur les canaux de commandes (telnet, `/wsdata`, périphérique USB CDC, console UART0), le niveau est vérifié sur **chaque ligne** : une ligne guest est refusée sauf s'il s'agit d'une commande ESP, un mot de passe incorrect rétrograde au niveau guest. Les sessions telnet et `/wsdata` expirent après le délai d'inactivité `STREAM=` de `[ESP510]` (0 = aucune, la valeur par défaut) ; le périphérique USB CDC et la console UART0 n'ont aucun enregistrement de session et conservent leur propre niveau via `checkCommandChannelLine()`. `DISABLE_SERIAL_AUTHENTICATION` (activé par défaut) attribue `admin` à toute ligne de classe série et désactive également l'authentification sur le canal du périphérique USB CDC (accès physique de confiance). `[ESP500]LOGOUT` ferme la session. Voir [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md).

---

## Référence des commandes

Les commandes sont regroupées par domaine fonctionnel. Chaque groupe est compilé ou non via des drapeaux de fonctionnalités CMake définis dans `CMakeLists.txt` et convertis en macros de préprocesseur C par `cmake/features.cmake`. Les exclusions mutuelles sont vérifiées dans `cmake/sanity_check.cmake`.

Les descriptions et les gardes ci-dessous proviennent du commentaire d'en-tête de chaque gestionnaire (`main/core/commands/espNNN.cpp`) et des blocs `#if` autour de son `case` dans `ESP3DCommands::execute_internal_command()`. Les noms de fonctionnalités omettent le préfixe `ESP3D_` et le suffixe `_FEATURE`.

### Commandes système

| Commande | Garde | Description |
|---|---|---|
| `[ESP0]` | — | Aide : liste les commandes, ou `[ESP0]<command>` pour une seule |
| `[ESP290]` | `DISPLAY` | Délai / pause (ms) |
| `[ESP400]` | — | Obtenir tous les réglages ESP3D (JSON, admin) |
| `[ESP401]` | — | Définir un réglage : `P=<position> T=<type> V=<value>` |
| `[ESP402]` | `SD_CARD` + `UPDATE` | Obtenir / définir « vérifier la mise à jour au démarrage » (ON / OFF) |
| `[ESP420]` | — | État actuel, dont l'« utilisation NVS » (`used / total entries (free, namespaces)`, partition NVS par défaut ; pleine lorsque la mémoire libre atteint environ une page, 126 entrées) ; `debug` ajoute des diagnostics (tas, `dbg:reset_reason`, variante de compilation…) |
| `[ESP421]` | `DISPLAY` | Statistiques du pool de mémoire interne LVGL (total / utilisé / pic / libre) |
| `[ESP444]` | — | `RESET` (réglages), `RESTART`, `FACTORY` (démarrage sur l'application d'usine, builds `FACTORY` ; sauvegarde otadata partagée avec le bootloader personnalisé PiBot) |
| `[ESP800]` | — | Informations sur le firmware / la cible ; reçoit aussi `time=`, `version=`, `setup=` depuis la WebUI |

### Radio et réseau

| Commande | Garde | Description |
|---|---|---|
| `[ESP100]` | `WIFI` ou BT | Obtenir / définir le SSID STA, ou le nom du périphérique BT (`WIFI=` / `BTSERIAL=` / `BTBLE=`) |
| `[ESP101]` | `WIFI` ou BT | Définir le mot de passe STA, ou le mot de passe BT (`WIFI=` / `BTSERIAL=` / `BTBLE=`) |
| `[ESP102]` | `WIFI` | Mode IP STA (DHCP / STATIC) |
| `[ESP103]` | `WIFI` | IP statique STA / masque / passerelle / DNS |
| `[ESP104]` | `WIFI` | Mode de secours STA au démarrage : `BT`, `WIFI-SETUP` (anciennement `CONFIG`), `OFF`, `STA` |
| `[ESP105]` / `[ESP106]` | `WIFI` | SSID AP / mot de passe AP |
| `[ESP107]` / `[ESP108]` | `WIFI` | IP AP / canal AP |
| `[ESP109]` | `WIFI` | Reconnexion STA depuis le mode de secours setup (ON / OFF) : la tâche réseau recherche le SSID STA toutes les 2 minutes tant qu'aucune station n'utilise l'AP de setup |
| `[ESP110]` | — | Mode radio au démarrage : `BT`, `WIFI-SETUP` (anciennement `CONFIG`), `STA`, `AP`, `OFF`. Enregistré dans la NVS et appliqué de façon asynchrone par la tâche réseau : `ok` signifie accepté, vérifiez avec `[ESP111]` ou l'écran d'état de la connexion |
| `[ESP111]` | `WIFI` | IP actuelle (`ALL` pour les détails) |
| `[ESP112]` | — | Nom d'hôte |
| `[ESP114]` | — | État radio au démarrage (ON / OFF) |
| `[ESP115]` | — | État réseau immédiat (ON / OFF), appliqué de façon asynchrone comme `[ESP110]` |
| `[ESP410]` | `WIFI` ou BT | Balayage : AP WiFi ou périphériques BT (`WIFI` / `BTSERIAL` / `BTBLE`) |

### Services web

| Commande | Garde | Description |
|---|---|---|
| `[ESP120]` / `[ESP121]` | `HTTP` | État HTTP / port (ports `HTTP=` / `HTTPS=`) |
| `[ESP160]` | `HTTP` + `WS_SERVER_SERVICE` | État du serveur WebSocket : ON / OFF / CLOSE |
| `[ESP190]` | `HTTP` + `WEBDAV_SERVICES` | État WebDAV |

### Transports CNC-over-IP

| Commande | Garde | Description |
|---|---|---|
| `[ESP130]` / `[ESP131]` | `SOCKET_SERVER` | État / port du serveur socket (telnet) |
| `[ESP132]` / `[ESP133]` | `SOCKET_CLIENT` ou `WS_CLIENT_SERVICE` | Adresse cible du client (IP ou nom d'hôte) / port |
| `[ESP134]` | `SOCKET_CLIENT` ou `WS_CLIENT_SERVICE` | État du client CNC-over-IP (ON / OFF), symétrique de `[ESP130]` |
| `[ESP135]` | `WS_CLIENT_SERVICE` | Sous-protocole du client WebSocket (0 aucun, 1 webui-v3, 2 esp3d-v1, 3 arduino) |
| `[ESP455]` | `IP_CNC_CLIENT` + `MDNS` | Découvrir les services CNC-over-IP via mDNS (`_telnet._tcp`, `_ws._tcp`) |

Voir [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) pour le modèle de cycle de vie des transports.

### Heure `[TIMESTAMP]`

| Commande | Description |
|---|---|
| `[ESP140]` | Synchroniser / définir / obtenir l'heure : serveurs NTP `srv1..3`, fuseau horaire, `sync` |

### Caméra `[HTTP + CAMERA]`

| Commande | Description |
|---|---|
| `[ESP170]` | Définir un paramètre de caméra / lister toutes les valeurs |
| `[ESP171]` | Enregistrer une image dans un chemin / un nom de fichier |

#### ESP171 — Capture de la caméra

```
[ESP171] path=<target_path> filename=<target_filename> pwd=<password>
```

- Les deux paramètres sont facultatifs. Valeurs par défaut : chemin = la date du jour (`YYYY-MM-DD`), nom de fichier = horodatage Unix + `.jpg`.
- Les dates sont calculées avec `localtime_r()` — nécessite `ESP3D_TIMESTAMP_FEATURE` ou une horloge système valide.
- Échoue avec `"No camera initialized"` si `esp3d_camera.started()` renvoie false.
- Délègue la capture réelle à `esp3d_camera.handle_snap()`.
- Authentification minimale : `user`.

### Carte SD `[SD_CARD]`

| Commande | Garde | Description |
|---|---|---|
| `[ESP200]` | — | État de la carte SD ; `RELEASE`, `REFRESH` |
| `[ESP202]` | `SD_INTERFACE_TYPE == 0` (SPI) | Facteur de vitesse SD (1 2 4 6 8 16 32) |

### Capteur `[SENSOR]`

| Commande | Description |
|---|---|
| `[ESP210]` | Type de capteur, intervalle et valeur actuelle |

### Affichage / interface `[DISPLAY]`

| Commande | Garde | Description |
|---|---|---|
| `[ESP214]` | `HAS_STATUS_BAR` | Écrire un texte dans la barre d'état de l'écran |
| `[ESP216]` | `SNAPSHOT` | Capture d'écran : `SNAP [name=<file>]` (`/screenshots/<file>.raw`, sinon `/snapshot<millis>.raw`) |
| `[ESP250]` | `BUZZER` | Jouer un son : `F=<frequency> D=<duration>` |
| `[ESP270]` | `BRIGHTNESS_CONTROL` | Luminosité (0–100) |
| `[ESP280]` | — | Orientation (0 / 90 / 180 / 270) |
| `[ESP281]` | — | Thème (1..THEME_COUNT) |
| `[ESP460]` | — | Langue de l'interface ; `DUMP` génère un modèle de pack de traduction (toutes les étiquettes) |

### Lua `[LUA_INTERPRETER]`

| Commande | Description |
|---|---|
| `[ESP300]` | Exécuter un script Lua de manière asynchrone (admin) |
| `[ESP301]` | État du script ; `action=PAUSE` / `RESUME` / `ABORT` |

### Découverte `[MDNS]`

| Commande | Description |
|---|---|
| `[ESP450]` | Lister les appareils ESP3D trouvés sur le réseau |

### Authentification `[AUTHENTICATION]`

| Commande | Description |
|---|---|
| `[ESP500]` | État de l'authentification / connexion (`pwd=`) ; `[ESP500]LOGOUT` ferme la session |
| `[ESP510]` | Délais d'inactivité de session en minutes (0–255, 0 = aucune expiration) : `HTTP=` (session web) et `STREAM=` (telnet, `/wsdata`) |
| `[ESP550]` | Changer le mot de passe administrateur |
| `[ESP555]` | Changer le mot de passe utilisateur |

### Notifications `[NOTIFICATIONS]`

| Commande | Description |
|---|---|
| `[ESP600]` | Envoyer une notification |
| `[ESP610]` | Réglages de notification : `type=` NONE / PUSHOVER / EMAIL / IFTTT / WHATSAPP / HOMEASSISTANT, jetons, réglages |

### Fichiers et streaming

| Commande | Garde | Description |
|---|---|---|
| `[ESP700]` | — | Lire / diffuser / traiter un fichier (flux gcode host) |
| `[ESP701]` | — | Interroger et contrôler le flux `[ESP700]` : `action=PAUSE` / `RESUME` / `ABORT` / `ABORT_ALL` |
| `[ESP702]` | — | Scripts exécutés lorsque le flux est mis en pause / arrêté / repris |
| `[ESP710]` | — | Formater le système de fichiers flash (`FORMATFS`) |
| `[ESP720]` | — | **Lister le système de fichiers flash** |
| `[ESP730]` | — | Action sur le système de fichiers flash (`<Action>=<path>`) |
| `[ESP740]` | `SD_CARD` | **Lister le système de fichiers SD** |
| `[ESP750]` | `SD_CARD` | Action sur le système de fichiers SD |
| `[ESP780]` | — | **Lister le système de fichiers global** |
| `[ESP790]` | — | Action sur le système de fichiers global |

#### ESP720 — Liste du système de fichiers flash

```
[ESP720] <path> json=<no> pwd=<password>
```

- Chemin par défaut : `/` (racine de la partition flash).
- Nécessite `flashFs.accessFS()` — bloque si une autre tâche détient le mutex.
- Boucle `readdir` en deux passes : les répertoires sont émis d'abord, les fichiers ensuite.
- Rapporte : nombre de fichiers, nombre de répertoires, espace total / utilisé / libre.
- Horodatages facultatifs par fichier lorsque `ESP3D_TIMESTAMP_FEATURE` est activé.
- La réponse est diffusée sous la forme `head` → N × `core` → `tail` pour éviter de grosses allocations unitaires.
- Valeurs d'espace formatées par `esp3d_string::formatBytes()`.

#### ESP740 — Liste du système de fichiers SD

```
[ESP740] <path> json=<no> pwd=<password>
```

- Même schéma de streaming en deux passes que ESP720, utilisant `sd.accessFS()` / `sd.readdir()`.
- Espace rapporté en `uint64_t` (les cartes SD peuvent dépasser 4 Go).
- Chaînes d'erreur distinctes : `"SD busy"` lorsque `sd.getState() == ESP3DSdState::busy`, `"No SD"` sinon.

#### ESP780 — Liste du système de fichiers global

```
[ESP780] <path> json=<no> pwd=<password>
```

- Opère sur `ESP3DGlobalFileSystem` — le VFS unifié qui achemine les chemins vers Flash ou SD selon le préfixe de montage.
- Utilise un verrouillage sensible au chemin : `globalFs.accessFS(path)` / `globalFs.releaseFS(path)`.
- Même format de sortie que ESP720/ESP740 ; la requête d'espace transmet le chemin pour une résolution par montage.
- Chaîne d'erreur en cas d'échec : `"Filesystem not available"`.

### Série, USB et client de sortie

| Commande | Garde | Description |
|---|---|---|
| `[ESP900]` | `SERIAL` | État de la communication série : ENABLE / DISABLE |
| `[ESP901]` | — | Vitesse de la liaison série (UART0; `UART0=` explicite) |
| `[ESP902]` | `USB_SERIAL` | Vitesse de la liaison série USB (hôte OTG) |
| `[ESP935]` | `USB_CDC_DEVICE` | Client natif USB CDC device : ENABLE / DISABLE (appliqué au prochain démarrage) / CLOSE (arrête jusqu'au démarrage ou à ENABLE) |
| `[ESP950]` | BT, série USB, socket… | Client de sortie par défaut : `SERIAL`, `USB-OTG` (était `USB`, toujours accepté), `USB-CDC`, `BTSERIAL`, `BTBLE`, `SOCKET`, `WSOCK`, `UARTEXT` |

### Son `[BUZZER]`

| Commande | Description |
|---|---|
| `[ESP910]` | État du son : ENABLE / DISABLE |

---

## Liste de répertoire — Flux de données en streaming

ESP720, ESP740 et ESP780 partagent un schéma interne identique. Voici le flux canonique, avec ESP720 en exemple :

```
ESP720 called
      │
      ▼
flashFs.accessFS() ─── fail ──► dispatchAnswer(error)
      │
      ▼
flashFs.opendir(path) ── fail ──► dispatchAnswer("Cannot open")
      │
      ▼
dispatch(msg, head)
    "Directory on Flash : /\n"  or  JSON header with path
      │
      ▼
flashFs.getSpaceInfo()
      │
      ▼
readdir pass 1 — directories only
  for each DT_DIR entry:
      dispatch(newMsg, core)
          "[dirname]\n"  or  JSON dir object  {"name":"…","size":"-1"}
      │
      ▼
flashFs.rewinddir()
      │
      ▼
readdir pass 2 — files only
  for each non-DT_DIR entry:
      flashFs.stat()   ← size + mtime
      dispatch(newMsg, core)
          "name  date  size\n"  or  JSON file object
      │
      ▼
dispatch(newMsg, tail)
    totals + space summary  or  JSON closing with total/used/occupation
      │
      ▼
flashFs.closedir()
flashFs.releaseFS()
```

---

## État des commandes indexé par transport

Le module conserve `_lastESP3DCmdOrigin` (un `ESP3DClientType`) pour suivre quel transport a envoyé la commande `[ESPxxx]` la plus récente. Cela évite qu'un saut de ligne final arrivant sur un transport (par exemple la série) soit avalé parce qu'un autre transport (par exemple BT) vient de terminer une commande.

Le gestionnaire RX de chaque transport s'exécute dans une tâche dédiée unique, de sorte que l'état indexé par transport élimine l'entrelacement entre transports. L'énumération tient sur un octet, donc les lectures et les écritures ne se corrompent pas sans verrou explicite.

---

## Priorité des messages

Les commandes injectées par l'interface du boîtier de commande (tâche LVGL) utilisent `ESP3DMessagePriority::high` et sont placées en tête de la file TX via `addFrontTxData()`. Les commandes provenant d'un terminal distant utilisent la priorité normale et sont ajoutées en queue avec `addTxData()`.

Voir [esp3d_message_priority_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) pour le modèle complet de priorités.

---

## Dépendances entre composants

| Dépendance | Utilisée pour |
|---|---|
| `ESP3DClient` / `ESP3DMessage` (`esp3d_core.md`) | Gestion de base de la file de messages, `copyMsgInfos()`, `newMsg()` |
| `ESP3DAuthentication` | Application des niveaux, jetons de session |
| `ESP3DSettings` (`esp3d_core.md`) | Lecture/écriture des réglages sur NVS pour ESP400/ESP401 et réglages par commande |
| `ESP3DValues` (`values.md`) | Publication des mises à jour de valeurs à l'exécution, observables par l'interface |
| `ESP3DFlash` | Opérations FS flash interne (ESP700–ESP730) |
| `ESP3DSD` | Opérations FS de la carte SD (ESP740, ESP750) |
| `ESP3DGlobalFileSystem` | VFS unifié (ESP780, ESP790) |
| `esp3d_camera` | Capture de la caméra (ESP171) |
| `ESP3DSound` (`esp3d_sound`, [buzzer.md](buzzer.md)) | Lecture de son et état d'activation (ESP250, ESP910) |
| `UIManager` / LVGL | Barre d'état, thème, langue (ESP214, ESP280, ESP281) |
| `ESP3DmDNS` | Découverte de services (ESP450, ESP455) |
| `ESP3DNotificationsService` | Notifications push (ESP600, ESP610) |
| `TimeService` | Synchronisation NTP, horodatages (ESP140, listes de fichiers) |
| `EspLuaEngine` (`lua_engine.md`) | Exécution de scripts Lua (ESP300, ESP301) |
| `esp3d_log` | `esp3d_log()` / `esp3d_log_e()` dans tous les gestionnaires |

---

## Référence des drapeaux de fonctionnalité

| Défini de préprocesseur C | Commandes activées |
|---|---|
| `ESP3D_WIFI_FEATURE` | ESP100–109, ESP111, ESP410 (ESP110, ESP112, ESP114, ESP115 sont toujours compilés) |
| `ESP3D_BT_SERIAL_FEATURE` ou `ESP3D_BT_BLE_FEATURE` | ESP100, ESP101, ESP410, ESP950 |
| `ESP3D_HTTP_FEATURE` | ESP120, ESP121, ESP160, ESP170, ESP171, ESP190 |
| `ESP3D_SOCKET_SERVER_FEATURE` | ESP130, ESP131 |
| `ESP3D_SOCKET_CLIENT_FEATURE` ou `ESP3D_WS_CLIENT_SERVICE_FEATURE` | ESP132–134 |
| `ESP3D_WS_CLIENT_SERVICE_FEATURE` | ESP135 |
| `ESP3D_TIMESTAMP_FEATURE` | ESP140 ; horodatages de fichiers dans ESP720/ESP740/ESP780 |
| `ESP3D_CAMERA_FEATURE` | ESP170, ESP171 |
| `ESP3D_WEBDAV_SERVICES_FEATURE` | ESP190 |
| `ESP3D_SD_CARD_FEATURE` | ESP200, ESP202, ESP402, ESP740, ESP750 |
| `ESP3D_SENSOR_FEATURE` | ESP210 |
| `ESP3D_DISPLAY_FEATURE` | ESP214, ESP216, ESP250, ESP270, ESP280, ESP281, ESP290, ESP421, ESP460 |
| `ESP3D_HAS_STATUS_BAR` | ESP214 |
| `ESP3D_SNAPSHOT_FEATURE` | ESP216 |
| `ESP3D_BUZZER_FEATURE` | ESP250, ESP910 |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | ESP270 |
| `ESP3D_AUTHENTICATION_FEATURE` | ESP500, ESP510, ESP550, ESP555 ; garde d'authentification dans tous les gestionnaires |
| `ESP3D_NOTIFICATIONS_FEATURE` | ESP600, ESP610 |
| `ESP3D_USB_SERIAL_FEATURE` | ESP902, ESP950 |
| `ESP3D_USB_CDC_DEVICE_FEATURE` | ESP935 ; valeur `USB-CDC` de ESP950 |
| `ESP3D_SERIAL_FEATURE` | ESP900 |
| `ESP3D_UPDATE_FEATURE` + `ESP3D_SD_CARD_FEATURE` | ESP402 |
| `ESP3D_MDNS_FEATURE` | ESP450 |
| `ESP3D_IP_CNC_CLIENT_FEATURE` + `ESP3D_MDNS_FEATURE` | ESP455 |
| `ESP3D_LUA_INTERPRETER_FEATURE` | ESP300, ESP301 |
| `ESP3D_FACTORY_FEATURE` | Valeur `FACTORY` de ESP444 (`rebootToFactory()`) |
| `SD_INTERFACE_TYPE == 0` | ESP202 |
| `ESP3D_UART_EXT_FEATURE` | ESP950 |

Les règles de contraintes de build sont appliquées dans `cmake/sanity_check.cmake` — par exemple, `SOCKET_CLIENT_SERVICE` et `WEBUI_SERVER` sont mutuellement exclusifs. Voir `docs/features/feature_resource_matrix.md` et `docs/features/features.md` pour la matrice complète SKU × fonctionnalité.

---

## Documentation associée

| Document | Contenu |
|---|---|
| [esp3d_core.md](esp3d_core.md) | `ESP3DClient`, `ESP3DMessage`, `ESP3DSettings`, `ESP3DX` — les types de base de la plateforme sur lesquels ce module s'appuie |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Cycle de vie des transports, codes d'état, attribution du niveau d'authentification par transport |
| [esp3d_message_priority_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | Détails de la mise en file des commandes à haute priorité et normales |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Comment les messages non-ESP (GCode) sont transmis par le processeur de commandes |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Machine à états du streaming GCode qui s'exécute en parallèle de la distribution des commandes |
| [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) | Verrouillage de l'accès SD utilisé par ESP740/ESP750 |
| [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) | Cadrage des commandes WebSocket et protocole JSON émis par ce module |
| [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) | Cycle de vie complet du service d'authentification |
