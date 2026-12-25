---
title: "logging_backends — Implémentations des backends de sortie de log"
---

# logging_backends — Implémentations des backends de sortie de log

Ce module contient les cinq backends de sortie de log dépendant de l'application pour le sous-système `esp3d_log` : carte SD, UART secondaire, Telnet, WebSocket et USB CDC (nouveau dans a14). Pour la vue d'ensemble complète du système (macros, filtrage par niveau, format, hooks, configuration de build), voir [esp3d_log.md](esp3d_log.md).

---

## Contexte

Le composant `esp3d_log` (`components/esp3d_log/`) est maintenu sans dépendance afin de pouvoir être inclus dans n'importe quel build. Les backends qui dépendent de services au niveau de l'application (système de fichiers, réseau, pilote UART) ne peuvent pas se trouver à l'intérieur de ce composant. Ils se trouvent ici — un sous-répertoire par backend sous `main/modules/log/` — et sont compilés conditionnellement par `main/CMakeLists.txt` lorsque la valeur `ESP3D_LOG_BACKEND` correspondante est sélectionnée.

```
main/modules/log/
├── sd/
│   └── esp3d_log_sd_backend.cpp        # Backend 1: SD card
├── uart2/
│   └── esp3d_log_uart2_backend.cpp     # Backend 2: secondary UART
├── telnet/
│   └── esp3d_log_telnet_backend.cpp    # Backend 3: reuses esp3dSocketServer
├── websocket/
│   └── esp3d_log_websocket_backend.cpp # Backend 4: reuses esp3dWsServerDataService
└── usb_cdc/
    └── esp3d_log_usb_cdc_backend.cpp   # Backend 5: native USB CDC #1
```

Le backend série sans dépendance (valeur 0) se trouve à l'intérieur du composant, dans `components/esp3d_log/backends/esp3d_log_serial.c`, et est toujours disponible.

---

## Interface partagée

Chaque backend implémente la même structure à quatre fonctions définie dans `components/esp3d_log/esp3d_log_backend.h` :

```c
typedef struct {
    void (*init)(void);                       // called once from esp3d_log_init()
    void (*write)(const char *data, int len); // called per formatted line
    void (*flush)(void);                      // called after each write()
    void (*deinit)(void);                     // release resources
} esp3d_log_backend_t;

// Each backend source file provides exactly one of these:
const esp3d_log_backend_t *esp3d_log_get_backend(void);
```

Le répartiteur central (`esp3d_log_output()` dans `esp3d_log.c`) appelle `backend->write()` pour chaque ligne formatée, puis `backend->flush()` immédiatement après. Le pointeur `data` passé à `write()` est un tampon statique valide uniquement pendant la durée de cet appel — les backends doivent le consommer de manière synchrone ou le copier.

### Garde de compilation

Les cinq backends sont soumis à la même condition que le cœur :

```cpp
#if ESP3D_LOG || ESP3D_X_BENCHMARK
// ... implementation ...
#endif
```

Les backends participent donc aux builds de benchmark (`ESP3D_X_BENCHMARK`) même lorsque la journalisation générale est désactivée.

---

## Principes de conception partagés

Les cinq backends suivent les mêmes contraintes :

| Principe | Justification |
|---|---|
| **Ne jamais bloquer la tâche appelante** | `write()` peut être appelée depuis la tâche LVGL sur le Core 1. Tout blocage à cet endroit retarde le rendu de l'interface. |
| **Meilleur effort / abandon si occupé** | Réessayer ou attendre dans `write()` transformerait un appel de log en un événement de contrôle de flux susceptible de bloquer des tâches temps réel. Les backends SD et USB CDC mettent les lignes en tampon dans un tampon de flux RAM statique, vidé par leur propre tâche de faible priorité, et abandonnent (et comptent) les lignes lorsqu'il est plein. |
| **Aucune allocation sur le tas** | Initiateurs statiques, tampons et tâches statiques, état local sur la pile uniquement ; pas de `malloc()` dans `write()`. |
| **Garde de réentrabilité si nécessaire** | Certains backends passent par des services qui appellent en interne `esp3d_log_*`, créant un chemin de réentrée via `esp3d_log_output()`. Un `volatile bool s_in_write` empêche la récursion infinie. |
| **`flush()` sans effet sauf pour le série** | SD et USB CDC sont asynchrones (leur tâche d'écriture effectue le flush). UART2 et WebSocket devraient bloquer sur le vidage matériel. Seul le backend série effectue le flush (`fflush(stdout)`). |

---

## Backend 1 — Carte SD

**Fichier :** `main/modules/log/sd/esp3d_log_sd_backend.cpp`
**Requiert :** `SD_CARD_SERVICE=ON` (imposé par `cmake/sanity_check.cmake`)
**Dépendance :** `ESP3DSd` via `filesystem/esp3d_sd.h`, tampon de flux statique et tâche FreeRTOS

Réécrit dans a14 autour d'une règle de [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) : un client de log est un observateur, il ne doit jamais perturber le système observé.

```mermaid
sequenceDiagram
    participant Task as Tâche de journalisation
    participant W as sd_log_write()
    participant BUF as Tampon de flux (4 KB, statique)
    participant WT as Tâche sd_log (core 0, idle+1)
    participant SD as ESP3DSd

    Task->>W: write(line, len) sous le mutex de esp3d_log_output()
    alt pas assez de place pour la ligne entière
        W->>W: s_dropped++ (ligne abandonnée)
    else
        W->>BUF: xStreamBufferSend(line, 0 timeout)
    end
    loop toutes les 200 ms (ou à l'arrivée de données)
        WT->>BUF: recevoir jusqu'à 512 B
        alt SD non monté ou accessFS() occupé
            WT->>WT: conserver le bloc, réessayer plus tard
        else SD disponible
            WT->>SD: open("/esp3dlog.txt", "a")
            WT->>SD: marqueur de démarrage (premier flush) ou "log continued" (après une rotation)
            WT->>SD: écrire le bloc + jusqu'à 8 blocs supplémentaires
            WT->>SD: "[log] N line(s) dropped" s'il y en a, à la fin d'une ligne
            WT->>SD: close, rotation si > 1 MB, releaseFS()
        end
    end
```

### Behaviour

- **`write()` ne bloque jamais et ne touche jamais à la SD.** Elle copie toute la ligne dans un tampon de flux RAM statique de 4 KB (`SD_LOG_BUF_SIZE`), ou la rejette et la compte lorsque le tampon est plein (ligne entière ou rien : une ligne partielle corromprait le fichier). C'est l'observateur qui perd, jamais le système.
- **Une tâche d'écriture dédiée vide le tampon** (`sd_log`, pile statique de 4 KB, priorité `tskIDLE_PRIORITY + 1`, épinglée au cœur 0, hors du cœur LVGL). Elle se réveille toutes les 200 ms (`SD_LOG_FLUSH_MS`) et écrit par blocs de 512 octets : une ouverture / ajout / fermeture par vidange, et non par ligne, limité à 8 blocs supplémentaires (`SD_LOG_MAX_CHUNKS_PER_FLUSH`) pour que la SD reste peu de temps occupée pour les autres utilisateurs de la SD. Les tâches qui journalisent (réception série, hôte gcode, LVGL) n'attendent jamais les E/S de la SD.
- **Les lignes de démarrage sont conservées.** Les lignes journalisées avant le montage de la SD restent dans le tampon (jusqu'à sa taille) et sont écrites dès que la SD est disponible.
- **Marqueur de démarrage.** Le fichier accumule les démarrages (mode ajout) : la première vidange écrit `===== boot (reset reason: <reason>) =====` (`esp3d_hal::resetReason()`). Après une rotation, le nouveau fichier commence par `===== log continued (boot reset reason: <reason>) =====`.
- **Les lignes rejetées sont signalées** par `[log] N line(s) dropped (log buffer full)`, uniquement lorsque les données écrites jusqu'ici terminent une ligne, afin que l'avertissement ne se retrouve jamais en plein milieu d'une ligne.
- **Rotation plutôt que troncature.** Au-delà de `SD_LOG_MAX_SIZE` (1 MB), `/esp3dlog.txt` est renommé `/esp3dlog.old.txt` (l'ancien fichier précédent est remplacé) et un nouveau fichier démarre.
- **SD partagée.** La tâche d'écriture ne prend la SD que pendant les quelques ms d'une vidange, et réessaie simplement plus tard lorsque `accessFS()` indique qu'elle est occupée (travail en cours, MCU à SD partagée).
- **`flush()` est une opération sans effet** (asynchrone par conception). `init()` crée le tampon de flux et la tâche, le tout alloué statiquement (backend de débogage uniquement). Si le tampon ne peut pas être créé, chaque `write()` est rejeté.
- **Écrivain unique / lecteur unique**, comme les tampons de flux FreeRTOS l'exigent : `write()` est toujours appelé sous le mutex `esp3d_log_output()`, et la tâche d'écriture est le seul lecteur.

### Consequence

Lors d'un travail actif ou tant que la SD est utilisée ailleurs, les lignes attendent dans le tampon au lieu d'être perdues, pourvu qu'elles tiennent dans 4 KB. Voir [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) pour le modèle d'arbitrage de la SD.

---

## Backend 2 — UART secondaire

**Fichier :** `main/modules/log/uart2/esp3d_log_uart2_backend.cpp` **Requiert :** Le `board_config.h` de la carte doit définir trois macros (voir ci-dessous). **Aucune carte de ce dépôt ne les définit actuellement.** **Dépendance :** ESP-IDF `driver/uart.h`, `driver/gpio.h`

### Defines de carte requis

```c
// Must be a UART port genuinely separate from UART_PORT_IDX (the CNC serial link).
#define ESP3D_LOG_UART_PORT_IDX   UART_NUM_1    // e.g. UART_NUM_1 or UART_NUM_2
#define ESP3D_LOG_UART_TX_PIN     GPIO_NUM_xx
#define ESP3D_LOG_UART_RX_PIN     GPIO_NUM_xx
// Optional — defaults to 115200 if omitted:
#define ESP3D_LOG_UART_BAUD_RATE_BPS  115200
```

Si l'un des trois premiers est absent, un `#error` se déclenche à la compilation avec un message explicatif. Il n'y a aucun repli silencieux. Réutiliser silencieusement les broches de l'UART principal corromprait la communication CNC.

### Comportement

- **`init()`** installe le pilote UART avec :
  - Tampon circulaire TX : 512 octets (vidé par l'ISR — `write()` copie les données et retourne immédiatement)
  - Tampon circulaire RX : 256 octets (requis par l'API du pilote ESP-IDF ; jamais lu — il s'agit d'un canal de log à sens unique)
  - Si un appel d'initialisation ESP-IDF échoue, `s_initialized` reste à `false` et tous les appels `write()` suivants sont sans effet.
- **`write()`** appelle `uart_write_bytes()`. Sûr depuis n'importe quelle tâche, y compris LVGL.
- **`flush()`** est sans effet — bloquer sur `uart_wait_tx_done()` interromprait la tâche appelante.
- **`deinit()`** appelle `uart_driver_delete()` pour libérer le port.

### Tests

Comme aucune carte ne définit les broches requises aujourd'hui, vérifier que le backend compile nécessite d'ajouter temporairement les trois defines au `board_config.h` d'une carte avec des valeurs `GPIO_NUM_*` arbitraires, de compiler, puis de revenir en arrière.

---

## Backend 3 — Telnet

**Fichier :** `main/modules/log/telnet/esp3d_log_telnet_backend.cpp`  
**Requiert :** `SOCKET_SERVER_SERVICE=ON` (imposé par `cmake/sanity_check.cmake`)  
**Dépendance :** `ESP3DSocketServer` via `socket_server/esp3d_socket_server.h`, `ESP3DClient` via `esp3d_client.h`

```mermaid
sequenceDiagram
    participant Task
    participant Backend as telnet_log_write()
    participant Server as esp3dSocketServer

    Task->>Backend: write(line, len)
    alt s_in_write == true
        Backend-->>Task: (garde de réentrabilité - abandon)
    else
        Backend->>Server: isConnected()?
        alt aucun client connecté
            Server-->>Backend: false
            Backend-->>Task: (abandon silencieux)
        else client connecté
            Server-->>Backend: true
            Backend->>Backend: s_in_write = true
            Backend->>Backend: ESP3DClient::newMsg(system, socket_server, data, len)
            Backend->>Server: process(msg)
            note over Server: mise en file uniquement (protégée par mutex),<br>envoi réel sur la tâche propre au socket server
            Backend->>Backend: s_in_write = false
        end
    end
```

### Comportement

- **Réutilise `esp3dSocketServer`** plutôt que d'ouvrir un second serveur TCP. Une ligne de log devient un seul `ESP3DMessage` acheminé via `ESP3DClientType::socket_server`, le même chemin que n'importe quel autre texte destiné à un socket.
- **`process()` se contente de mettre en file.** L'écriture réelle sur le socket a lieu plus tard, sur la tâche propre au socket server (son chemin d'envoi direct est réservé aux réponses de commandes, jamais à ces lignes d'origine système). `write()` peut donc être appelée en toute sécurité depuis n'importe quelle tâche, y compris LVGL.
- **Identifiant de diffusion (correctif a14).** `ESP3DClient::newMsg()` horodate `request_id`, et le socket server n'envoie qu'un message dont l'identifiant vaut 0 ou correspond à un socket client ; les lignes de log étaient donc abandonnées. Le backend définit désormais `msg->request_id.id = 0` (diffusion à tous les clients connectés).
- **Aucune dépendance au démarrage précoce.** La garde `isConnected()` renvoie false tant qu'un client telnet ne s'est pas réellement connecté. Le backend ne fait rien avant cela.
- **Garde de réentrabilité (`s_in_write`).** `ESP3DSocketServer::process()` appelle `esp3d_log_e()` lorsque sa file d'envoi est pleine. Sans la garde, ce log d'erreur réentrerait dans `telnet_log_write()` via `esp3d_log_output()`, avec une récursion indéfinie tant que la file reste pleine.

### Contrainte de build

`SOCKET_SERVER_SERVICE` et `SOCKET_CLIENT_SERVICE` (TCP CNC-over-WiFi) sont mutuellement exclusifs. Le backend Telnet ne peut pas être utilisé avec les variantes CNC-over-WiFi. Voir [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) pour le tableau de compatibilité.

## Backend 4 — WebSocket

**Fichier :** `main/modules/log/websocket/esp3d_log_websocket_backend.cpp`  
**Nécessite :** `WIFI_SERVICE=ON`, `WEB_SERVICES=ON` et `WS_SERVER_SERVICE=ON` ensemble (imposé par `cmake/sanity_check.cmake`)  
**Dépendance :** `ESP3DWsDataService` via `websocket_server/esp3d_ws_data_service.h`, `ESP3DClient` via `esp3d_client.h`

### Comportement

- **Réutilise `esp3dWsServerDataService`** de la même façon que le backend Telnet réutilise `esp3dSocketServer`. Une ligne de journal devient un `ESP3DMessage` acheminé via `ESP3DClientType::websocket_server`.
- **Chemin d'appel : `process()` → `BroadcastTxt()` → `pushMsgTxt()` → `httpd_ws_send_frame_async()`.** Le dernier appel est l'API `httpd` d'ESP-IDF conçue pour être invoquée en toute sécurité depuis n'importe quelle tâche : elle met la trame en file sur le worker du serveur httpd lui-même. `write()` est sûr depuis n'importe quelle tâche, y compris LVGL.
- **Aucune dépendance au démarrage précoce.** La garde `isConnected()` renvoie false tant qu'aucun client WS n'est connecté.
- **Identifiant de diffusion (correctif a14).** Comme pour Telnet, `msg->request_id.id = 0` : un identifiant non nul faisait pousser par `process()` vers cette socket (inexistante). Avec l'authentification, les données de diffusion n'atteignent que les sockets `/wsdata` autorisées (voir [websocket_server.md](websocket_server.md)) ; `process()` n'appelle jamais le service d'authentification, la tâche de journalisation ne peut donc pas y deadlocker.
- **Garde de réentrance (`s_in_write`), plus stricte que celle de Telnet.** `process()` appelle `esp3d_log()` inconditionnellement à *chaque* exécution (pas seulement en cas d'échec). Sans la garde, le tout premier appel au backend réentrerait immédiatement dans `ws_log_write()` via `esp3d_log_output()` et récurserait sans fin.

### Contrainte de compilation

Aucune variante PiBot ne livre `WS_SERVER_SERVICE=ON` par défaut — toutes les variantes WiFi utilisent `SOCKET_CLIENT_SERVICE`, qui est mutuellement exclusif avec `WS_SERVER_SERVICE`. Tester ce backend exige une variante personnalisée temporaire. En en construisant une, activez aussi `WEBUI_SERVER=ON` afin d'éviter un manque de compilation sans rapport dans `esp3d_http_service.cpp` qui survient avec `WS_SERVER_SERVICE=ON` + `WEBUI_SERVER=OFF`.

---

## Backend 5 — USB CDC #1 (a14)

**Fichier :** `main/modules/log/usb_cdc/esp3d_log_usb_cdc_backend.cpp`
**Nécessite :** `USB_CDC_DEVICE_SERVICE=ON` (imposé par `cmake/sanity_check.cmake` ; carte ESP32-S2 / S3 avec USB natif)
**Dépendance :** pilote `usb_cdc_device` (`usb_cdc_device_connected()`, `USB_CDC_DEVICE_PORT_LOG`), tampon de flux statique et tâche FreeRTOS

Le périphérique USB natif expose deux ports CDC : le CDC #0 porte les commandes (le client de commandes USB CDC), le CDC #1 porte les journaux. Leurs sessions sont indépendantes. Même conception que le backend SD :

- **`write()` ne bloque jamais et ne touche jamais à l'USB.** Elle copie la ligne dans un tampon de flux statique de 4 Ko, ou la rejette et la compte lorsque le tampon est plein.
- **Une tâche d'écriture de priorité basse** (`usb_log`, pile statique de 3 Ko, `tskIDLE_PRIORITY + 1`, cœur 0) vide le tampon vers le CDC #1 par blocs de 256 octets, se réveillant toutes les 50 ms, **uniquement lorsqu'un terminal maintient ce port ouvert (DTR)**. Un hôte qui ne lit pas est attendu au maximum 100 ms par écriture.
- **Les lignes de démarrage sont conservées.** Les lignes journalisées avant l'ouverture du port (démarrage, TinyUSB pas encore installé) restent dans le tampon jusqu'à sa taille ; les lignes plus récentes sont rejetées et comptées jusqu'à ce qu'un terminal les lise. Lorsqu'un terminal ouvre le port, il reçoit un marqueur `===== log (reset reason: <reason>) =====` ; les lignes rejetées sont signalées par `[log] N line(s) dropped (log buffer full)`.
- **Ce backend n'installe jamais TinyUSB.** Le pilote global est installé par le client de commandes USB CDC, ce qui explique pourquoi `USB_CDC_DEVICE_SERVICE` est requis. La sortie ROM / bootloader et les messages de panic sont hors de portée.
- **Aucune récursion :** ni `write()` ni le chemin d'écriture USB n'appellent `esp3d_log`, il n'y a donc pas de garde de réentrance.

Voir [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md), « Périphérique USB natif ».

---

## Comparaison des gardes de réentrance

| Backend | Garde présente | Déclencheur de la réentrée |
|---|---|---|
| Série (0) | Non | `esp_log_write()` ne rappelle pas `esp3d_log` |
| Carte SD (1) | Non | Les opérations du système de fichiers SD ne rappellent pas `esp3d_log` |
| UART secondaire (2) | Non | `uart_write_bytes()` ne rappelle pas `esp3d_log` |
| Telnet (3) | Oui (`s_in_write`) | `esp3dSocketServer::process()` appelle `esp3d_log_e()` lorsque la file est pleine |
| WebSocket (4) | Oui (`s_in_write`) | `esp3dWsServerDataService::process()` appelle `esp3d_log()` à chaque exécution |
| USB CDC (5) | Non | Ni `write()` ni le chemin d'écriture USB n'appellent `esp3d_log` |

---

## L'option de linkage `-u esp3d_log_get_backend`

`components/esp3d_log/CMakeLists.txt` ajoute :

```cmake
target_link_libraries(${COMPONENT_LIB} INTERFACE "-u esp3d_log_get_backend")
```

lorsque `ESP3D_LOG_BACKEND != 0`. **Ne retirez pas cette ligne.** Sans elle, les backends 1 à 5 échouent au linkage avec une erreur « undefined reference » même si le `.cpp` du backend se compile correctement. Cause racine : ESP-IDF analyse `libmain.a` (où résident ces backends) avant la bibliothèque de ce composant, si bien qu'au moment où la référence dans `esp3d_log.c.obj` est rencontrée, le linker a déjà dépassé `libmain.a` et ne le revisitera pas. L'option `-u` force le symbole à être traité comme « requis » dès le début du linkage, ce qui extrait l'objet du backend de `libmain.a` quel que soit l'ordre d'analyse — l'idiome employé par les composants d'ESP-IDF eux-mêmes.

> **Utilisez toujours un répertoire de build vierge lorsque vous changez `ESP3D_LOG_BACKEND`.** Un build incrémental peut conserver silencieusement le backend précédemment compilé et annoncer un succès sans aucune erreur.

---

## Ajouter un nouveau backend

1. **Créez un sous-répertoire** sous `main/modules/log/` (p. ex. `main/modules/log/mybackend/`).

2. **Implémentez les quatre fonctions** et l'usine, en suivant le schéma d'un backend existant :

```cpp
#include "esp3d_log_backend.h"

#if ESP3D_LOG || ESP3D_X_BENCHMARK

namespace {

void mybackend_init(void)   { /* open resources — or no-op */ }
void mybackend_flush(void)  { /* flush if buffered — or no-op */ }
void mybackend_deinit(void) { /* close/release — or no-op */ }

void mybackend_write(const char *data, int len) {
    if (!data || len <= 0) { return; }
    // Must never block. Drop on any busy condition.
    // Add a reentrancy guard (volatile bool s_in_write) if the
    // destination service internally calls any esp3d_log_* macro.
}

const esp3d_log_backend_t my_backend = {
    .init   = mybackend_init,
    .write  = mybackend_write,
    .flush  = mybackend_flush,
    .deinit = mybackend_deinit,
};

}  // namespace

extern "C" const esp3d_log_backend_t *esp3d_log_get_backend(void) {
    return &my_backend;
}

#endif
```

3. **Attribuez une valeur numérique** (p. ex. `6`) et ajoutez une vérification de prérequis à `cmake/sanity_check.cmake` pour tout drapeau de service CMake requis.

4. **Enregistrez-le dans `main/CMakeLists.txt`** sous le bloc conditionnel `ESP3D_LOG_BACKEND`, afin qu'un seul sous-répertoire de backend soit jamais ajouté au build.

5. **Documentez-le** dans `cmake/dev_tools.cmake` (le commentaire qui énumère les backends) et dans [esp3d_log.md](esp3d_log.md) (le tableau des backends au §4).

---

## Points d'intégration

| Module | Relation |
|---|---|
| [esp3d_log.md](esp3d_log.md) | Système parent : macros, pipeline de formatage, mutex, mécanisme de hook qui appellent ces backends |
| `components/esp3d_log/esp3d_log_backend.h` | Définit `esp3d_log_backend_t` — l'interface implémentée par tous les backends |
| `components/esp3d_log/esp3d_log.c` | Appelle `esp3d_log_get_backend()` à l'init ; appelle `write()` et `flush()` à chaque événement de journalisation |
| `main/modules/filesystem/esp3d_sd.h` | Le backend SD (1) utilise `ESP3DSd::accessFS()` / `releaseFS()` — voir [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) |
| [socket_server.md](socket_server.md) | Le backend Telnet (3) dépend de `esp3dSocketServer` |
| [websocket_server.md](websocket_server.md) | Le backend WebSocket (4) dépend de `esp3dWsServerDataService` |
| `cmake/dev_tools.cmake` | Définit `ESP3D_LOG_BACKEND` (par défaut : `0`) ; le commentaire énumère toutes les valeurs valides |
| `cmake/sanity_check.cmake` | Impose les prérequis de service pour les backends 1, 3, 4 et 5 |
| Pilote `usb_cdc_device` | Le backend USB CDC (5) écrit vers le CDC #1 ; voir [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) |
| `main/CMakeLists.txt` | Ajoute exactement un sous-répertoire de backend en fonction de `ESP3D_LOG_BACKEND` |
