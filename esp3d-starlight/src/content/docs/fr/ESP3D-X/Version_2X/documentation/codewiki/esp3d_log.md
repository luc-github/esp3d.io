---
title: "esp3d_log — Module de journalisation"
---

# esp3d_log — Module de journalisation

`esp3d_log` (`components/esp3d_log/`) est le sous-système de journalisation du firmware. Il fournit quatre macros avec filtrage par sévérité (`esp3d_log`, `esp3d_log_d`, `esp3d_log_w`, `esp3d_log_e`), un backend de sortie enfichable à la compilation (série, carte SD, UART secondaire, Telnet, WebSocket ou USB CDC) et un mécanisme facultatif de hook à l'exécution qui permet à d'autres modules d'observer les appels de journalisation sans qu'`esp3d_log` n'ait connaissance d'eux.

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph "Sites d'appel (tâche quelconque)"
        M1["esp3d_log(...)"]
        M2["esp3d_log_d(...)"]
        M3["esp3d_log_w(...)"]
        M4["esp3d_log_e(...)"]
    end

    subgraph "components/esp3d_log/"
        GATE["Filtrage de niveau\n(#if à la compilation)"]
        CORE["esp3d_log_output()\nesp3d_log.c"]
        MUTEX["Mutex FreeRTOS\n(sérialise les tampons statiques)"]
        FORMAT["Format :\npréfixe + horodatage\nen-tête [file:line] func()\ndécoupage multiligne"]
        HOOKS["Distribution des hooks\n(jusqu'à 2 hooks)"]
        BACKEND_IF["esp3d_log_backend_t\nesp3d_log_backend.h"]
    end

    subgraph "Backends (sélection à la compilation)"
        B0["Série (0)\ncomponents/esp3d_log/backends/\nesp3d_log_serial.c"]
        B1["Carte SD (1)\nmain/modules/log/sd/\nesp3d_log_sd_backend.cpp"]
        B2["UART secondaire (2)\nmain/modules/log/uart2/\nesp3d_log_uart2_backend.cpp"]
        B3["Telnet (3)\nmain/modules/log/telnet/\nesp3d_log_telnet_backend.cpp"]
        B4["WebSocket (4)\nmain/modules/log/websocket/\nesp3d_log_websocket_backend.cpp"]
    end

    subgraph "Consommateurs de hooks"
        H1["esp3d_system_message_history\n(erreurs → écran d'état de l'interface web)"]
    end

    M1 & M2 & M3 & M4 --> GATE
    GATE -->|"ESP3D_LOG >= niveau"| CORE
    GATE -->|"niveau trop bas"| NOOP["(exclu de la compilation - coût nul)"]
    CORE --> MUTEX
    MUTEX --> FORMAT
    FORMAT --> HOOKS
    FORMAT --> BACKEND_IF
    HOOKS --> H1
    BACKEND_IF --> B0 & B1 & B2 & B3 & B4
```

---

## Structure des fichiers du module

```
components/esp3d_log/
├── esp3d_log.h                         # Public API: macros, levels, hook interface
├── esp3d_log.c                         # Core: esp3d_log_output(), mutex, hook dispatch
├── esp3d_log_backend.h                 # Backend interface (esp3d_log_backend_t)
├── CMakeLists.txt                      # Backend selection; -u linker flag for backends 1–5
└── backends/
    └── esp3d_log_serial.c              # Serial backend (built inside this component)

main/modules/log/                       # App-dependent backends (added by main/CMakeLists.txt)
├── sd/
│   └── esp3d_log_sd_backend.cpp        # Backend 1: SD card (async, RAM buffer + writer task, 1 MB rotation)
├── uart2/
│   └── esp3d_log_uart2_backend.cpp     # Backend 2: secondary UART (board-config gated)
├── telnet/
│   └── esp3d_log_telnet_backend.cpp    # Backend 3: reuses esp3dSocketServer
├── websocket/
│   └── esp3d_log_websocket_backend.cpp # Backend 4: reuses esp3dWsServerDataService
└── usb_cdc/
    └── esp3d_log_usb_cdc_backend.cpp   # Backend 5: native USB CDC #1 (a14)
```

---

## Macros de journalisation

Quatre macros constituent l'API publique complète pour la journalisation :

```c
esp3d_log(format, ...)     // verbose  — level ALL     (4)
esp3d_log_d(format, ...)   // debug    — level DEBUG   (3)
esp3d_log_w(format, ...)   // warning  — level WARNING (2)
esp3d_log_e(format, ...)   // error    — level ERROR   (1)
```

Tous partagent la même signature `printf`, sont déclarés dans `esp3d_log.h` et passent par `esp3d_log_output()`. Les alias anciens `esp3d_log_error()` et `esp3d_log_warning()` existent sous forme de wrappers légers autour de `esp3d_log_e` et `esp3d_log_w` respectivement.

> **`%llu` / `%llx` ne sont pas pris en charge** par le printf nanolib qu'ESP-IDF lie par défaut. Utilisez la macro utilitaire `U64_STR(x)` pour formater un `uint64_t` sous forme de chaîne :
> ```c
> esp3d_log("Free heap: %s bytes", U64_STR(esp_get_free_heap_size()));
> ```

### Filtrage par niveau (à la compilation)

Chaque macro n'est compilée que lorsque la constante `ESP3D_LOG` du build atteint ou dépasse le niveau qu'elle requiert ; sinon, elle se développe en rien — la chaîne de format n'est pas conservée et le coût à l'exécution est nul.

| Valeur `ESP3D_LOG` | Macros actives |
|---|---|
| `0` (`NONE`) | aucune — les quatre se compilent en rien |
| `1` (`ERROR`) | `esp3d_log_e` uniquement |
| `2` (`WARNING`) | `esp3d_log_e`, `esp3d_log_w` |
| `3` (`DEBUG`) | `esp3d_log_e`, `esp3d_log_w`, `esp3d_log_d` |
| `4` (`ALL`) | les quatre, y compris `esp3d_log` (verbeux) |

```mermaid
graph LR
    L4["ESP3D_LOG=4 (ALL)"]    --> A["esp3d_log ✓"]    & B["esp3d_log_d ✓"]    & C["esp3d_log_w ✓"]    & D["esp3d_log_e ✓"]
    L3["ESP3D_LOG=3 (DEBUG)"]  --> A2["esp3d_log ✗"]   & B2["esp3d_log_d ✓"]   & C2["esp3d_log_w ✓"]   & D2["esp3d_log_e ✓"]
    L1["ESP3D_LOG=1 (ERROR)"]  --> A3["esp3d_log ✗"]   & B3["esp3d_log_d ✗"]   & C3["esp3d_log_w ✗"]   & D3["esp3d_log_e ✓"]
    L0["ESP3D_LOG=0 (NONE)"]   --> A4["esp3d_log ✗"]   & B4["esp3d_log_d ✗"]   & C4["esp3d_log_w ✗"]   & D4["esp3d_log_e ✗"]
```

### Convention du projet (voir aussi `CLAUDE.md`)

- **`esp3d_log(...)`** — toujours laissé dans la base de code pour la traçabilité à long terme, mais inactif sauf si `ESP3D_LOG=4`. Ne supprimez pas ces appels.
- **`esp3d_log_d(...)`** — réservé au débogage, temporaire. Lorsque vous investigatez un domaine précis, renommez les appels `esp3d_log(` concernés en `esp3d_log_d(` (ou ajoutez de nouveaux appels `_d`) afin qu'ils apparaissent au niveau 3. Remettez-les en `esp3d_log(` une fois terminé.
- **`esp3d_log_w` / `esp3d_log_e`** — avertissements/échecs réels, toujours compilés dans les deux profils livrés.

### Règle des accolades (critique)

Comme les macros peuvent compiler à rien, les utiliser sans accolades dans une conditionnelle crée un `if` suspendu lorsque la journalisation est retirée :

```c
// WRONG — becomes "if (cond) ;" in production
if (cond)
    esp3d_log("value=%d", x);

// CORRECT
if (cond) {
    esp3d_log("value=%d", x);
}
```

Consultez la section « Control Flow Syntax Rules » de `CLAUDE.md` pour plus de détails.

---

## Options de configuration

Toutes les options sont des defines du préprocesseur C. Elles sont définies via `add_compile_options()` dans `cmake/dev_tools.cmake` (voir [Configuration de la compilation](#configuration-de-la-compilation)) et ont des valeurs par défaut protégées par `#ifndef` dans `esp3d_log.h`.

| Define | Valeur par défaut | Description |
|---|---|---|
| `ESP3D_LOG` | *(à définir)* | Niveau de journalisation actif : 0–4. |
| `ESP3D_LOG_BACKEND` | `0` (série) | Destination de la sortie. Voir [Backends](#backends). |
| `ESP3D_LOG_PREFIX` | `";"` | Chaîne ajoutée au début de chaque ligne de sortie. Le `";"` par défaut fait que les lignes ressemblent à des commentaires G-code — si le même UART est partagé avec le contrôleur CNC, le firmware cible les ignore. Réglez sur `""` pour désactiver. |
| `ESP3D_LOG_TIMESTAMP` | `0` | Lorsque vaut `1`, ajoute `[+SSSSs.MMM]` (secondes.millisecondes depuis le démarrage) avant chaque ligne. |
| `ESP3D_LOG_BUFFER_SIZE` | `512` | Nombre maximal d'octets dans une ligne de journal formatée (tampon statique). Augmentez-le si les messages sont tronqués ; surveillez le budget DRAM — voir [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md). |
| `DISABLE_COLOR_LOG` | *(non défini = couleurs activées)* | Lorsque vaut `1`, remplace les séquences d'échappement de couleur ANSI par des balises simples `[LOG]`/`[ERR]`/`[WNG]`/`[DBG]` pour les terminaux qui ne gèrent pas les couleurs ANSI. |

---

## Configuration de la compilation

`cmake/dev_tools.cmake` contrôle le profil actif via l'option CMake `PROD_BUILD` :

```bash
python tools/build_scripts/build_mgr.py <variant>        # PROD_BUILD=ON (default)
python tools/build_scripts/build_mgr.py <variant> --dev  # PROD_BUILD=OFF
```

| Paramètre | `PROD_BUILD=ON` (par défaut) | `PROD_BUILD=OFF` (`--dev`) |
|---|---|---|
| `ESP3D_LOG` | **0** (désactivé) | **3** (debug + warning + error) |
| `DISABLE_COLOR_LOG` | 1 | 1 |
| `ESP3D_LOG_TIMESTAMP` | *(valeur par défaut de l'en-tête : 0)* | **1** |
| `ESP3D_LOG_BACKEND` | *(valeur par défaut de l'en-tête : 0/série)* | 0 (série) |
| `ESP3D_LOG_BUFFER_SIZE` | *(valeur par défaut de l'en-tête : 512)* | 512 |

> **Les builds de production** (`PROD_BUILD=ON`) définissent `ESP3D_LOG=0` — les quatre macros se compilent en rien, sans surcoût à l'exécution. Pour activer la sortie verbeuse de `esp3d_log()` pendant le développement, remplacez `set(ESP3D_LOG_LEVEL 3)` par `set(ESP3D_LOG_LEVEL 4)` dans la branche `else()` de `cmake/dev_tools.cmake` (affecte uniquement les builds `--dev`).

---

## Format de sortie

Chaque appel à `esp3d_log_output()` assemble la ligne dans l'ordre :

```
<PREFIX><TIMESTAMP><COLOR>[filename:line] function(): <message><COLOR_RESET>\n
```

**Exemple** (avec `ESP3D_LOG_PREFIX=";"`, `ESP3D_LOG_TIMESTAMP=1`, `DISABLE_COLOR_LOG=1`) :

```
;[+0042.318] [esp3d_serial_client.cpp:127] begin(): Serial transport initialized
```

### Balises de couleur

| Niveau | Couleur ANSI | Balise simple (`DISABLE_COLOR_LOG=1`) |
|---|---|---|
| ALL (verbeux) | Cyan `\e[0;36m` | `[LOG]` |
| ERROR | Rouge `\e[0;31m` | `[ERR]` |
| WARNING | Jaune gras `\e[1;33m` | `[WNG]` |
| DEBUG | Magenta gras `\e[1;95m` | `[DBG]` |

### Messages multilignes

Si la chaîne de format contient `\n` ou `\r`, `esp3d_log_output()` la découpe sur ces caractères. La première sous-ligne reçoit l'en-tête complet `[file:line] func():` ; les sous-lignes suivantes sont indentées à la même largeur pour un alignement visuel :

```
;[+0042.319] [esp3d_socket_client.cpp:88] connect(): Resolving host: 192.168.1.100
;                                                      port: 8080
;                                                      timeout: 5000 ms
```

### Sécurité des threads

`esp3d_log_output()` utilise un mutex FreeRTOS (`s_log_mutex`) créé par `esp3d_log_init()`. Tous les tampons de formatage statiques (`msg_buf`, `header_buf`, `indent_buf`, `line_buf`) sont protégés par ce mutex, de sorte que les appels de journalisation concurrents provenant de plusieurs tâches (par ex. la tâche LVGL sur le Core 1 et `esp3d_serial_rx_task` sur le Core 0) sont sérialisés en toute sécurité. Si le mutex ne peut pas être acquis en 200 ms, la ligne est **abandonnée silencieusement** plutôt que de bloquer.

Les appels émis avant `esp3d_log_init()` (démarrage précoce, avant l'ordonnanceur) s'exécutent sans contention — la vérification du mutex est ignorée lorsque `s_log_mutex` vaut encore `NULL`.

---

## Backends

Un seul backend est actif par build, sélectionné par `ESP3D_LOG_BACKEND` à la compilation. Chaque backend implémente la même interface à quatre fonctions définie dans `esp3d_log_backend.h` :

```c
typedef struct {
    void (*init)(void);                       // called once from esp3d_log_init()
    void (*write)(const char *data, int len); // called per formatted line
    void (*flush)(void);                      // called after each write()
    void (*deinit)(void);                     // release resources
} esp3d_log_backend_t;

// Provided by exactly one backend source file (linked at compile time):
const esp3d_log_backend_t *esp3d_log_get_backend(void);
```

### Aperçu de la sélection du backend

```mermaid
graph TD
    subgraph "components/esp3d_log/ (bibliothèque du composant)"
        CORE2["esp3d_log.c\nesp3d_log_init() appelle\nesp3d_log_get_backend()"]
    end

    subgraph "Sélection à la compilation (valeur de ESP3D_LOG_BACKEND)"
        S0{"0 - Série"}
        S1{"1 - Carte SD"}
        S2{"2 - UART2"}
        S3{"3 - Telnet"}
        S4{"4 - WebSocket"}
        S5{"5 - USB CDC"}
    end

    subgraph "Fichiers objet des backends"
        F0["backends/esp3d_log_serial.c\ndans ce composant\n(aucune dépendance applicative)"]
        F1["main/modules/log/sd/\nesp3d_log_sd_backend.cpp\n(dans libmain.a)"]
        F2["main/modules/log/uart2/\nesp3d_log_uart2_backend.cpp\n(dans libmain.a)"]
        F3["main/modules/log/telnet/\nesp3d_log_telnet_backend.cpp\n(dans libmain.a)"]
        F4["main/modules/log/websocket/\nesp3d_log_websocket_backend.cpp\n(dans libmain.a)"]
        F5["main/modules/log/usb_cdc/\nesp3d_log_usb_cdc_backend.cpp\n(dans libmain.a)"]
    end

    CORE2 --> S0 & S1 & S2 & S3 & S4 & S5
    S0 --> F0
    S1 --> F1
    S2 --> F2
    S3 --> F3
    S4 --> F4
    S5 --> F5
```

### Pourquoi les backends 1 à 5 résident dans `main/`

Le composant `esp3d_log` doit rester sans dépendance afin de pouvoir être inclus dans n'importe quel build. Les backends 1 à 5 dépendent de services de niveau applicatif (`ESP3DSd`, services réseau, etc.) dont le composant doit ignorer l'existence. Ils se trouvent donc dans `main/modules/log/` et sont ajoutés conditionnellement au build par `main/CMakeLists.txt` — jamais plus d'un à la fois, puisque chacun fournit son propre `esp3d_log_get_backend()` et que deux entreraient en collision au moment de l'édition de liens. Dans `components/esp3d_log/CMakeLists.txt`, une seule branche (`ESP3D_LOG_BACKEND` de 1 à 5) ne compile rien dans le composant ; toute autre valeur revient au backend série avec un avertissement. Ajouter un backend = étendre cette plage et `main/CMakeLists.txt`.

### L'option de linkage `-u esp3d_log_get_backend`

`components/esp3d_log/CMakeLists.txt` ajoute le suivant chaque fois que `ESP3D_LOG_BACKEND != 0` :

```cmake
target_link_libraries(${COMPONENT_LIB} INTERFACE "-u esp3d_log_get_backend")
```

**Cette option est obligatoire.** Sans elle, les backends 1–5 échouent au linkage avec une erreur "undefined reference to `esp3d_log_get_backend`" même si le `.cpp` du backend compile correctement. Cause racine : ESP-IDF link `libmain.a` une seule fois et *avant* la bibliothèque de ce composant. Au moment où la référence de `esp3d_log.c.obj` est rencontrée, le linker a déjà dépassé `libmain.a` et ne l'examinera pas à nouveau. L'option `-u` force le traitement du symbole comme "wanted" dès le tout début du linkage, ce qui extrait l'objet de `libmain.a` quel que soit l'ordre de parcours — la même astuce utilisée par les composants d'ESP-IDF (par ex. `components/esp_timer/CMakeLists.txt`).

> **Utilisez toujours un répertoire de build neuf lorsque vous changez `ESP3D_LOG_BACKEND`.** Un répertoire `build/` existant peut conserver silencieusement l'ancien backend, sans erreur ni avertissement.

---

### Détails des backends

#### Backend 0 — série (par défaut)

**Fichier :** `components/esp3d_log/backends/esp3d_log_serial.c`  
**Statut :** Implémenté. Toujours disponible, aucune dépendance au niveau de l'application.

- Écrit via `esp_log_write(ESP_LOG_ERROR, "[ESP3D-X]", ...)` afin que la sortie survive au filtrage par niveau de log d'ESP-IDF lui-même.
- `init()` supprime toutes les autres balises de log d'ESP-IDF (`wifi`, `sdmmc`, `vfs_fat_sdmmc`, etc.) via `esp_log_level_set("*", ESP_LOG_NONE)` pour garder la console propre — sauf si `SHOW_ESP_LOG` est défini.
- `flush()` appelle `fflush(stdout)`.

#### Backend 1 — carte SD

**Fichier :** `main/modules/log/sd/esp3d_log_sd_backend.cpp`
**Statut :** Implémenté. Nécessite `SD_CARD_SERVICE=ON` (imposé par `cmake/sanity_check.cmake`).
**Dépendance :** `ESP3DSd` (`main/modules/filesystem/esp3d_sd.h`)

Asynchrone depuis a14 (un client de log est un observateur, il ne doit jamais perturber le système observé) :

- `write()` ne bloque jamais et ne touche jamais la carte SD : il copie toute la ligne dans un tampon de flux statique de 4 KB, ou la rejette et la compte lorsque le tampon est plein.
- Une tâche d'écriture de faible priorité (cœur 0) vide le tampon toutes les 200 ms : une ouverture / un ajout / une fermeture par flush, bornés par flush pour que la réservation partagée de la carte SD reste courte ; il réessaie plus tard lorsque `accessFS()` signale que la carte SD est occupée.
- Les lignes enregistrées avant le montage de la carte SD sont conservées (jusqu'à la taille du tampon) ; chaque démarrage commence par un marqueur `===== boot (reset reason: …) =====` ; les lignes rejetées sont signalées dans le fichier.
- Rotation à 1 MB : `/esp3dlog.txt` est renommé `/esp3dlog.old.txt` (le précédent est remplacé).

Détails et diagramme de séquence : [logging_backends.md](logging_backends.md#backend-1--carte-sd).

#### Backend 2 — UART secondaire

**Fichier :** `main/modules/log/uart2/esp3d_log_uart2_backend.cpp`  
**Statut :** Implémenté. **Aucune carte de ce dépôt ne définit actuellement les broches requises.**

Ce backend nécessite que le `board_config.h` de la carte cible définisse une UART **réellement distincte** de la liaison série CNC principale (`UART_PORT_IDX`) :

```c
#define ESP3D_LOG_UART_PORT_IDX  UART_NUM_1   // not UART_PORT_IDX
#define ESP3D_LOG_UART_TX_PIN    GPIO_NUM_xx
#define ESP3D_LOG_UART_RX_PIN    GPIO_NUM_xx
// optional — defaults to 115200 if omitted:
#define ESP3D_LOG_UART_BAUD_RATE_BPS 115200
```

Si l'un des trois premiers defines est absent, un `#error` est déclenché à la compilation — il n'y a aucune solution de repli vers les broches d'un autre port.

- `init()` installe le pilote UART avec un tampon circulaire TX de 512 octets (vidé par l'ISR, donc `write()` y copie et retourne immédiatement) et un tampon RX de 256 octets (requis par le pilote, jamais lu — il s'agit d'un canal unidirectionnel réservé au log).
- `write()` appelle `uart_write_bytes()`. Sans danger depuis n'importe quelle tâche, y compris LVGL.
- `flush()` est une no-op — bloquer sur `uart_wait_tx_done()` ici suspendrait la tâche appelante.

#### Backend 3 — Telnet

**Fichier :** `main/modules/log/telnet/esp3d_log_telnet_backend.cpp`  
**Statut :** Implémenté. Nécessite `SOCKET_SERVER_SERVICE=ON` (imposé par `cmake/sanity_check.cmake`).  
**Dépendance :** `ESP3DSocketServer` (`main/modules/socket_server/esp3d_socket_server.h`)

Réutilise le serveur de console telnet/TCP brut déjà présent dans le projet au lieu d'en créer un second :

- `write()` crée un `ESP3DMessage` (`ESP3DClient::newMsg(..., ESP3DClientType::socket_server, ...)`) et le transmet à `esp3dSocketServer.process()` — le même chemin que n'importe quel autre texte destiné à une socket. `process()` se contente de mettre en file (protégé par mutex) et retourne immédiatement, sans danger depuis n'importe quelle tâche, y compris LVGL.
- Ne fait rien tant qu'un client telnet n'est pas réellement connecté (vérification `isConnected()`) — aucune dépendance réseau au démarrage.
- **Garde anti-réentrance** (`s_in_write`) : `process()` appelle lui-même `esp3d_log_e()` lorsque la file est pleine. Sans la garde, cela réentre dans `write()` via `esp3d_log_output()` et récursive indéfiniment tant que la file reste pleine.

> `SOCKET_SERVER_SERVICE` et `SOCKET_CLIENT_SERVICE` (CNC-over-WiFi) sont mutuellement exclusifs — le backend Telnet ne peut pas être utilisé avec les variantes CNC-over-WiFi-TCP.

#### Backend 4 — WebSocket

**Fichier :** `main/modules/log/websocket/esp3d_log_websocket_backend.cpp`  
**Statut :** Implémenté. Nécessite `WIFI_SERVICE=ON`, `WEB_SERVICES=ON` et `WS_SERVER_SERVICE=ON` ensemble (imposé par `cmake/sanity_check.cmake`).  
**Dépendance :** `ESP3DWsDataService` (`main/modules/websocket_server/esp3d_ws_data_service.h`)

Réutilise le serveur de données WS existant de la même façon que le backend Telnet réutilise `esp3dSocketServer` :

- `write()` crée un `ESP3DMessage` (`ESP3DClient::newMsg(..., ESP3DClientType::websocket_server, ...)`) et le transmet à `esp3dWsServerDataService.process()`, qui se termine par `httpd_ws_send_frame_async()` — l'API `httpd` d'ESP-IDF explicitement conçue pour être appelée sans danger depuis n'importe quelle tâche.
- Ne fait rien tant qu'un client WS n'est pas connecté (vérification `isConnected()`).
- **Garde anti-réentrance** (`s_in_write`) : besoin plus strict que pour Telnet — `process()` appelle `esp3d_log()` inconditionnellement à chaque invocation (pas seulement en cas d'erreur). Sans la garde, le tout premier appel réentrerait immédiatement dans `write()` et récursion sans fin.

- Identifiant de diffusion (correctif a14) : le message est envoyé avec `request_id.id = 0` ; l'horodatage défini par `newMsg()` faisait pousser par `process()` vers une socket inexistante. Le backend Telnet a reçu le même correctif.

> Aucune variante PiBot ne livre cette combinaison par défaut — toutes les variantes WiFi utilisent `SOCKET_CLIENT_SERVICE`, qui est mutuellement exclusif avec `WS_SERVER_SERVICE`. Tester ce backend nécessite une variante personnalisée temporaire avec `WS_SERVER_SERVICE=ON` (et `WEBUI_SERVER=ON` pour contourner un manque de compilation sans rapport dans `esp3d_http_service.cpp`).

#### Backend 5 — USB CDC (a14)

**Fichier :** `main/modules/log/usb_cdc/esp3d_log_usb_cdc_backend.cpp`
**Statut :** Implémenté. Nécessite `USB_CDC_DEVICE_SERVICE=ON` (imposé par `cmake/sanity_check.cmake`). Constante `ESP3D_LOG_BACKEND_USB_CDC` = 5.
**Dépendance :** pilote `usb_cdc_device` (CDC #1 = logs, CDC #0 = commandes)

Même conception que le backend SD : tampon de flux statique de 4 KB, tâche d'écriture de faible priorité qui écrit vers CDC #1 uniquement tant qu'un terminal maintient le port ouvert (DTR). Il n'installe jamais TinyUSB (c'est le client de commandes USB CDC qui le fait). Détails : [logging_backends.md](logging_backends.md#backend-5--usb-cdc-1-a14).

---

## Hooks d'exécution

Depuis 2026-07, `esp3d_log_output()` transmet chaque appel de log aux hooks enregistrés **en plus de** l'écriture normale dans le backend. `esp3d_log` reste totalement indifférent à ce qu'un hook fait du message.

```c
// esp3d_log.h
typedef void (*esp3d_log_hook_t)(int level, const char *message);

#define ESP3D_LOG_HOOKS_MAX 2   // fixed-size slots — no dynamic allocation

bool esp3d_log_register_hook(esp3d_log_hook_t hook);   // false if full or NULL
void esp3d_log_unregister_hook(esp3d_log_hook_t hook); // no-op if not found
```

- **`level`** — l'une des valeurs `ESP3D_LOG_LEVEL_ERROR / WARNING / DEBUG / ALL`.
- **`message`** — message formaté brut (sans décoration fichier/ligne/horodatage), valide uniquement pendant la durée de l'appel. Copiez-le si nécessaire.
- **Le filtrage par niveau relève du hook** — `esp3d_log` transmet chaque appel quel que soit le niveau.
- Lorsque `ESP3D_LOG == 0` (production), `register_hook` et `unregister_hook` compilent en stubs no-op — aucune garde `#if ESP3D_LOG` n'est nécessaire autour des appels d'enregistrement.
- Un troisième appel à `register_hook()` (au-delà de `ESP3D_LOG_HOOKS_MAX = 2`) retourne `false`.
- **Diffusé après la libération du mutex de log (a14).** Le message est copié dans un tampon local (`msg_buf` est un tampon statique partagé qu'une autre tâche peut écraser), le mutex est rendu, puis les hooks s'exécutent. Une diffusion sous le mutex (qui n'est pas récursif) provoquait une suspension de 200 ms et une ligne perdue à chaque log hooké lorsqu'un hook écrivait à son tour un log.
- **Garde anti-réentrance (`s_hook_dispatch_active`, a14).** Tant qu'une diffusion est en cours, les diffusions imbriquées sont ignorées, afin qu'un hook qui écrit un log à son tour ne puisse pas récurser ; la ligne imbriquée est tout de même écrite dans le backend.

```mermaid
sequenceDiagram
    participant Caller
    participant Core as esp3d_log_output()
    participant Backend as Backend actif
    participant Hook as onLogHook
    participant Hist as esp3d_system_message_history

    Caller->>Core: esp3d_log_e("message")
    Core->>Core: formatage + découpage multiligne
    Core->>Backend: write(formatted_line)
    Core->>Core: copie du message, libération du mutex de log
    Core->>Hook: hook(ESP3D_LOG_LEVEL_ERROR, "message") (ignoré si une diffusion est déjà en cours)
    Hook->>Hook: level == ERROR?
    Hook->>Hist: esp3d_system_message_add(error, "message")
    Hist->>Hist: push dans la deque (cap 20 entrées)
    Hist->>Values: esp3dXValues.set_value(local_message_history, ...)
```

### Consommateur de référence : `esp3d_system_message_history`

`main/core/esp3d_system_message_history.cpp` enregistre un hook qui capture les messages de niveau erreur dans un petit historique volatile (RAM uniquement, 20 entrées maximum, vidé au redémarrage) affiché dans la liste de messages **Local** de l'écran d'état du firmware :

```c
// main/core/esp3d_system_message_history.cpp
static void onLogHook(int level, const char *message) {
    if (level == ESP3D_LOG_LEVEL_ERROR) {
        esp3d_system_message_add(ESP3DSystemMessageType::error, message);
    }
}

void esp3d_system_message_hook_log_errors() {
    esp3d_log_register_hook(onLogHook);
}
```

Enregistré une seule fois depuis `UIManager::initialize()` dans `main/display/esp3d_ui.cpp` — seulement lorsqu'un écran existe pour afficher les erreurs. Chaque appel `esp3d_log_e(...)` existant dans le firmware remonte alors automatiquement sur cet écran, sans aucune modification par site d'appel.

### Quand utiliser un hook plutôt qu'un appel direct

| Situation | Approche recommandée |
|---|---|
| Vous voulez qu'un `esp3d_log_e(...)` existant alimente aussi un consommateur | **Enregistrer un hook** — aucune modification du site d'appel nécessaire |
| L'événement n'est pas naturellement une erreur (par ex. un avertissement d'interface) | **Appeler le consommateur directement** — `esp3d_system_message_add(warning, ...)` contourne entièrement le hook |

---

## Séquence d'initialisation

`esp3d_log_init()` est appelé une seule fois depuis `ESP3DX::begin()` dans `main/main.cpp` :

```mermaid
flowchart LR
    A["esp3d_log_init()"]
    B["Création du mutex FreeRTOS\ns_log_mutex"]
    C["Suppression des balises de log\nbruyantes d'ESP-IDF (wifi, sdmmc, …)\nsauf si SHOW_ESP_LOG"]
    D["esp3d_log_get_backend()\n→ descripteur du backend actif"]
    E["backend->init()"]

    A --> B --> C --> D --> E
```

---

## Flux de données

```mermaid
flowchart TD
    A["esp3d_log_e('Failed: %d', err)"]
    B{{"Level gate:\nESP3D_LOG >= 1?"}}
    C["esp3d_log_output(\n  ESP3D_LOG_LEVEL_ERROR, LOG_COLOR_ERROR,\n  __FILE__, __LINE__, __FUNCTION__,\n  'Failed: %d', err\n)"]
    D["Acquire mutex (200 ms or drop)"]
    E["vsnprintf → msg_buf\ne.g. 'Failed: 5'"]
    F{{"s_hooks[i] != NULL?\n(up to 2)"}}
    G["hook(ERROR, 'Failed: 5')"]
    H["Build header string:\n'[esp3d_serial_client.cpp:127] begin(): '"]
    I["Build continuation indent\n(same width as header)"]
    J["Split on \\n / \\r"]
    K["write_line(color, header|indent, segment)"]
    L["Assemble line:\nprefix + timestamp + color\n+ header + text + reset + \\n"]
    M["backend->write(line_buf, len)"]
    N["backend->flush()"]
    O["Release mutex"]

    A --> B
    B -->|"Yes"| C
    B -->|"No"| Z["(nothing - zero cost)"]
    P["Copy msg_buf to a local buffer"]
    C --> D --> E --> H --> I --> J --> K --> L --> M --> N --> P --> O --> F
    F -->|"Yes, no dispatch running"| G --> F
    F -->|"Done"| END["return"]
```

Les hooks s'exécutent en dernier, une fois le mutex libéré (a14).

---

## Points d'intégration

| Module | Relation |
|---|---|
| `main/main.cpp` → `ESP3DX::begin()` | Appelle `esp3d_log_init()` au démarrage |
| `main/display/esp3d_ui.cpp` → `UIManager::initialize()` | Appelle `esp3d_system_message_hook_log_errors()` pour enregistrer le hook d'erreur de l'interface |
| `main/core/esp3d_system_message_history.cpp` | Implémente `onLogHook` ; transmet les erreurs à `esp3dXValues` (`local_message_history`) et à l'écran d'état du firmware |
| `main/modules/socket_server/` | Le backend Telnet (3) dépend de `esp3dSocketServer` |
| `main/modules/websocket_server/` | Le backend WebSocket (4) dépend de `esp3dWsServerDataService` |
| `main/modules/filesystem/esp3d_sd.h` | Le backend SD (1) dépend de l'accesseur SD partagé — voir [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) |
| `cmake/dev_tools.cmake` | Définit `ESP3D_LOG`, `ESP3D_LOG_BACKEND`, `ESP3D_LOG_TIMESTAMP`, `DISABLE_COLOR_LOG`, `ESP3D_LOG_BUFFER_SIZE` |
| `cmake/sanity_check.cmake` | Erreurs fatales si les backends SD/Telnet/WebSocket sont sélectionnés sans les services requis |

---

## Exemples d'utilisation

**Trace de routine — conservée à long terme, inactive sauf si `ESP3D_LOG=4` :**
```c
esp3d_log("Connection state: %d -> %d", old_state, new_state);
```

**Session de débogage ciblée** — promotion temporaire vers `_d`, retour en arrière une fois terminé :
```c
esp3d_log_d("Parsed value=%d from '%s'", value, raw);
```

**Condition récupérable / dégradée :**
```c
esp3d_log_w("MTU negotiation failed (status %d), using default: %d", status, mtu);
```

**Défaillance dont l'utilisateur peut avoir besoin d'être informé** — également affichée sur l'écran d'état du firmware via le hook :
```c
esp3d_log_e("Failed to connect to %s:%d", host, port);
```

**Formatage de `uint64_t` (`%llu` non pris en charge par printf de nanolib) :**
```c
esp3d_log("Free heap: %s bytes", U64_STR(esp_get_free_heap_size()));
```

**Message multiligne — découpé automatiquement et indenté pour l'alignement :**
```c
esp3d_log("Connecting:\n  host=%s\n  port=%d\n  timeout=%dms", host, port, timeout_ms);
```
