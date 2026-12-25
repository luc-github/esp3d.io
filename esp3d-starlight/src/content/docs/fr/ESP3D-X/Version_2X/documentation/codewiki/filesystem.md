---
title: "Module système de fichiers"
---

# Module système de fichiers

Le module système de fichiers fournit une abstraction de stockage unifiée, basée sur les chemins, pour le firmware du boîtier de commande ESP3D. Il superpose trois niveaux — un routeur de chemins global, des pilotes backend par support et des implémentations propres à chaque plateforme — afin que chaque consommateur (handlers HTTP, commandes ESP, écrans de l'interface CNC, service de mise à jour) fonctionne via une seule API cohérente de type POSIX, que les données se trouvent dans la flash interne ou sur une carte SD.

---

## Table des matières

1. [Vue d'ensemble de l'architecture](#vue-densemble-de-larchitecture)
2. [Niveau 1 — Routeur global (`ESP3DGlobalFileSystem`)](#niveau-1--routeur-global-esp3dglobalfilesystem)
3. [Niveau 2 — Pilotes backend](#niveau-2--pilotes-backend)
   - [Pilote flash (`ESP3DFlash`)](#pilote-flash-esp3dflash)
   - [Pilote carte SD (`ESP3DSd`)](#pilote-de-carte-sd-esp3dsd)
4. [Niveau 3 — Implémentations plateforme](#niveau-3--implémentations-plateforme)
   - [Flash : FatFS](#flash--fatfs-esp_flash_fatfscpp)
   - [Flash : LittleFS](#flash--littlefs-esp_flash_littlefscpp)
   - [SD : SPI](#sd--spi-esp_sd_spicpp)
   - [SD : SDIO](#sd--sdio-esp_sd_sdiocpp)
5. [Conventions de chemins](#conventions-de-chemins)
6. [Drapeaux de fonctionnalités et sélection de compilation](#drapeaux-de-fonctionnalités-et-sélection-de-compilation)
7. [Configuration de la carte SD](#configuration-de-la-carte-sd)
8. [Contrôle d'accès et concurrence](#contrôle-daccès-et-concurrence)
9. [SD partagée (facultatif)](#sd-partagée-facultatif)
10. [Diagrammes de flux de données](#diagrammes-de-flux-de-données)
11. [Instances globales](#instances-globales)
12. [Référence de l'API](#référence-de-lapi)
13. [Consommateurs](#consommateurs)
14. [Documentation associée](#documentation-associée)

---

## Vue d'ensemble de l'architecture

```mermaid
graph TD
    subgraph Consumers
        HTTP[Service HTTP\nhandlers]
        CMD[Commandes ESP\n720 / 740 / 780]
        UI[Écrans de fichiers CNC\ngrbl / fluidnc / grblhal]
        UPD[Service de mise à jour]
        TRANS[Service de traduction]
    end

    GFS["globalFs\nESP3DGlobalFileSystem\n(routeur de chemins)"]

    subgraph Flash_Backend["Backend flash"]
        FLH["flashFs  •  ESP3DFlash\nmontage : /fs\npartition : flashfs"]
        subgraph Flash_Impl["(sélection à la compilation)"]
            FATFS[esp_flash_fatFs.cpp\nESP3D_FATFS_FEATURE]
            LFSF[esp_flash_littleFs.cpp\nESP3D_LITTLEFS_FEATURE]
        end
    end

    subgraph SD_Backend["Backend SD  (ESP3D_SD_CARD_FEATURE)"]
        SD["sd  •  ESP3DSd\nmontage : /sd"]
        subgraph SD_Impl["(sélection à la compilation)"]
            SPI[esp_sd_spi.cpp\nSD_INTERFACE_TYPE == 0]
            SDIO[esp_sd_sdio.cpp\nSD_INTERFACE_TYPE == 1]
        end
    end

    HTTP & CMD & UI & UPD & TRANS --> GFS
    GFS -->|"/fs/..."| FLH
    GFS -->|"/sd/..."| SD
    FLH --> FATFS
    FLH --> LFSF
    SD --> SPI
    SD --> SDIO
```

Le module suit une stricte séparation des responsabilités :

| Niveau | Classe | Fichier | Responsabilité |
|------|-------|------|----------------|
| 1 | `ESP3DGlobalFileSystem` | `esp3d_globalfs.h/.cpp` | Inspecte le préfixe du chemin, achemine vers le backend correct |
| 2a | `ESP3DFlash` | `esp3d_flash.h` | Cycle de vie de la flash, état, API POSIX |
| 2b | `ESP3DSd` | `esp3d_sd.h` | Cycle de vie de la SD, état, watchdog, API POSIX |
| 3a | *(impl. FatFS)* | `flash/esp_flash_fatFs.cpp` | Montage/démontage/opérations via `esp_vfs_fat` + wear leveling |
| 3a | *(impl. LittleFS)* | `flash/esp_flash_littleFs.cpp` | Montage/démontage/opérations via `esp_littlefs` |
| 3b | *(impl. SPI)* | `sd/esp_sd_spi.cpp` | SD via `sdspi` + `esp_vfs_fat` |
| 3b | *(impl. SDIO)* | `sd/esp_sd_sdio.cpp` | SD via `sdmmc` + `esp_vfs_fat` |

---

## Niveau 1 — Routeur global (`ESP3DGlobalFileSystem`)

**Fichier :** `main/modules/filesystem/esp3d_globalfs.h` / `esp3d_globalfs.cpp` **Instance globale :** `globalFs`

`ESP3DGlobalFileSystem` est une fine couche d'acheminement des chemins. Elle expose la même API de type POSIX que les pilotes backend, mais résout chaque appel vers le backend correct en inspectant le préfixe du chemin.

### Résolution de chemin

```mermaid
flowchart LR
    path([path argument]) --> pfx{Prefix?}
    pfx -->|"/fs/..."| FLASH["flashFs\n(strip /fs prefix)"]
    pfx -->|"/sd/..."| SDCARD["sd\n(strip /sd prefix)"]
    pfx -->|"/"| ROOT["virtual root\n(in-memory dirent)"]
    pfx -->|other| ERR["return NULL / false"]
```

`getFSType(const char *path)` implémente cette logique en comparant le chemin à `rootDirsHeaders[]` :

```c
const char *rootDirsHeaders[] = { "/fs/", "/sd/" };   // ESP3D_FLASH_FS_HEADER, ESP3D_SD_FS_HEADER
```

Lorsqu'il route vers un backend, le préfixe est supprimé — c'est-à-dire que `/fs/config.ini` devient `/config.ini` avant d'être transmis à `flashFs`.

### Racine virtuelle (`/`)

La racine virtuelle présente tous les sous-systèmes de fichiers montés sous forme d'entrées de répertoire, sans toucher au stockage réel. Le routeur détient une seule paire statique `DIR _rootDir` et `dirent _rootEntry` ; elle n'est pas sûre en cas d'appels concurrents multiples à `opendir` sur la racine, ce qui est acceptable car le firmware ne liste jamais la racine depuis plusieurs tâches à la fois.

```
/ (virtual root)
├── fs/    →  flashFs  (always present)
└── sd/    →  sd       (only when ESP3D_SD_CARD_FEATURE)
```

Les entrées DIR sont identifiées en interne à l'aide de constantes de marquage uniques, afin que `closedir` / `readdir` / `rewinddir` sachent à quel backend adresser la requête :

| Constante | Valeur | Backend |
|---|---|---|
| `GLOBAL_ROOT_DIR_ID` | 8888 | racine virtuelle |
| `GLOBAL_FLASH_DIR_ID` | 1111 | `flashFs` |
| `GLOBAL_SD_DIR_ID` | 2222 | `sd` |

---

## Niveau 2 — Pilotes backend

Les deux pilotes backend partagent une API publique identique ; la différence réside dans leur mécanique de cycle de vie.

### Pilote flash (`ESP3DFlash`)

**Fichier :** `main/modules/filesystem/esp3d_flash.h`  
**Instance globale :** `flashFs`  
**Point de montage :** `/fs`  
**Étiquette de partition :** `flashfs`

#### Machine à états

```mermaid
stateDiagram-v2
    [*] --> idle: begin() / mount() OK
    idle --> busy: accessFS()
    busy --> idle: releaseFS() (imbrication = 0)
    busy --> busy: accessFS() imbriqué
    idle --> unknown: erreur
    unknown --> idle: nouvelle tentative de mount()
```

| État | Signification |
|---|---|
| `idle` | Monté, aucun accesseur actif |
| `busy` | Un ou plusieurs appelants bloquent dans `accessFS()` / `releaseFS()` |
| `unknown` | Échec de l'initialisation |

`_access_nesting` est un compteur `uint16_t` qui permet des appels imbriqués à `accessFS()` depuis le même sous-système. `releaseFS()` le décrémente ; le système de fichiers revient à `idle` uniquement lorsque le compteur atteint zéro.

#### Méthodes principales

| Méthode | Description |
|---|---|
| `begin()` | Monte et met en cache les informations d'espace ; idempotent |
| `mount()` | Appelle le backend VFS sélectionné à la compilation |
| `unmount()` | Appelle `onBeforeUnmount()` puis désenregistre le VFS |
| `format()` | Démonte, formate la partition, remonte |
| `accessFS()` | Incrémente `_access_nesting` ; bloque le démontage concurrent |
| `releaseFS()` | Decrements `_access_nesting` |
| `getSpaceInfo()` | Retourne les octets total/utilisés/libres ; met le résultat en cache sauf si `refreshStats=true` |

---

### Pilote de carte SD (`ESP3DSd`)

**Fichier :** `main/modules/filesystem/esp3d_sd.h` **Instance globale :** `sd` **Point de montage :** `/sd` **Format :** FAT (via `esp_vfs_fat`)

#### Machine à états

```mermaid
stateDiagram-v2
    [*] --> not_present: begin() - card not found
    [*] --> idle: begin() + mount() OK
    not_present --> idle: accessFS() + mount() success
    idle --> busy: accessFS()
    busy --> idle: releaseFS()
    idle --> not_present: card removed / unmount()
    idle --> unknown: critical error
```

| État | Signification |
|---|---|
| `idle` | Monté, aucun accesseur actif |
| `not_present` | Carte absente ou non montée |
| `busy` | Un accesseur actif détient le bus |
| `unknown` | Erreur irrécupérable |

#### Watchdog

`ESP3DSd` maintient un horodatage d'acquisition (`_acquireTimestamp`). Toute opération qui maintient un fichier ouvert pendant une période prolongée — comme le streaming GCode lorsqu'un travail est en pause — appelle `refreshWatchdog()` pour réarmer le minuteur. Si le watchdog expire sans avoir été réarmé, le pilote peut libérer de force la carte SD afin de permettre l'accès aux autres sous-systèmes. Ce cas de figure est pris en compte spécifiquement dans le [flux de streaming GCode hôte](gcode_host.md).

#### Mutex

Toutes les transitions d'état — `accessFS()`, `releaseFS()`, les réinitialisations du watchdog et les transmissions de la SD partagée — sont sérialisées par `pthread_mutex_t _state_mutex`. Cela rend `ESP3DSd` sûr à appeler depuis différentes tâches FreeRTOS s'exécutant sur différents cœurs.

#### Méthodes principales (au-delà de l'API partagée)

| Méthode | Description |
|---|---|
| `configure(config)` | Injecte le `esp3d_sd_config_t` propre à la carte |
| `begin()` | Initialise le bus SPI ou l'hôte SDIO ; ne **monte** pas |
| `getSPISpeedDivider()` | Renvoie le diviseur de vitesse SPI actuel |
| `setSPISpeedDivider()` | Ajuste le diviseur d'horloge SPI à l'exécution |
| `refreshWatchdog()` | Réarme le watchdog d'accès |

---

## Niveau 3 — Implémentations plateforme

Les fichiers de niveau 3 implémentent les méthodes `ESP3DFlash` ou `ESP3DSd` pour une interface matérielle précise. Une seule implémentation par support est compilée dans le firmware, selon des gardes de préprocesseur.

### Flash : FatFS (`esp_flash_fatFs.cpp`)

**Garde :** `#if ESP3D_FATFS_FEATURE`

Utilise la pile FAT avec wear levelling d'ESP-IDF :

```
esp_vfs_fat_spiflash_mount_rw_wl()  →  wl_handle_t  →  standard VFS calls
```

- Étiquette de partition : `"flashfs"` sur la partition `flashfs`
- Longueur de chemin maximale : `CONFIG_FATFS_MAX_LFN`
- Informations d'espace : via `f_getfree("0:", ...)`
- Formatage : `esp_vfs_fat_spiflash_format_rw_wl()` suivi d'un remontage

### Flash : LittleFS (`esp_flash_littleFs.cpp`)

**Garde :** `#if ESP3D_LITTLEFS_FEATURE`

Utilise le portage LittleFS d'ESP-IDF :

```
esp_vfs_littlefs_register()  →  standard VFS calls
```

- Même étiquette de partition `"flashfs"`, même point de montage `/fs`
- `grow_on_mount = true` — s'étend à l'espace de partition disponible au premier démarrage
- Longueur de chemin maximale : `CONFIG_LITTLEFS_OBJ_NAME_LEN`
- Informations d'espace : via `esp_littlefs_info()`

Les deux implémentations flash partagent un utilitaire local `flash_vfs_path()` qui normalise les chemins entrants, ce qui évite les bugs de double préfixe lorsqu'un appelant passe un chemin VFS complet comme `/fs/config.ini` au lieu d'un chemin relatif.

### SD : SPI (`esp_sd_spi.cpp`)

**Garde :** `#if SD_INTERFACE_TYPE == 0`

```
spi_bus_initialize()  →  esp_vfs_fat_sdspi_mount()  →  standard VFS calls
```

- Hôte SPI sélectionné depuis `_config->spi.host` (SPI2 / SPI3)
- Vitesse : `_config->freq / 1000 / speed_divider` kHz — diviseur chargé à l'exécution depuis la NVS via `ESP3DSettings`
- `disk_status_check_enable = true` — aide à détecter les cartes retirées sans démontage
- `_resetWatchdog()` appelé à chaque `open()` et `readdir()`

### SD : SDIO (`esp_sd_sdio.cpp`)

**Garde :** `#if SD_INTERFACE_TYPE == 1`

```
sdmmc_host (SDMMC_HOST_DEFAULT)  →  esp_vfs_fat_sdmmc_mount()  →  standard VFS calls
```

- Sur les puces avec matrice GPIO (par ex. ESP32-S3) : CLK/CMD/D0–D3 sont librement assignables via `_config->sdio.*`
- Largeur de bus de 1 ou 4 bits via `_config->sdio.bit_width`
- `SDMMC_SLOT_FLAG_INTERNAL_PULLUP` activé par défaut

---

## Conventions de chemins

| Chemin | Résolu en | Notes |
|---|---|---|
| `/` | Racine virtuelle | Liste `fs/` et éventuellement `sd/` |
| `/fs` | `flashFs.mount_point()` | Répertoire racine de la flash |
| `/fs/config.ini` | Fichier flash | Préfixe supprimé avant l'appel au backend |
| `/sd` | `sd.mount_point()` | Répertoire racine de la carte SD |
| `/sd/job.nc` | Fichier SD | Préfixe supprimé avant l'appel au backend |

**Détail de la suppression du préfixe :** `&path[strlen(ESP3D_FLASH_FS_HEADER) - 1]` — le `- 1` conserve le `/` initial afin que le backend reçoive un chemin POSIX absolu comme `/config.ini` plutôt qu'un simple `config.ini`.

---

## Drapeaux de fonctionnalités et sélection de compilation

```mermaid
graph LR
    subgraph CMake["CMakeLists.txt / sdkconfig"]
        F1[ESP3D_FATFS_FEATURE]
        F2[ESP3D_LITTLEFS_FEATURE]
        F3[ESP3D_SD_CARD_FEATURE]
        F4[SD_INTERFACE_TYPE]
        F5[ESP3D_SD_SHARED_FEATURE]
    end

    F1 -->|ON| FATFS[implémentation flash FatFS]
    F2 -->|ON| LFS[implémentation flash LittleFS]
    F3 -->|ON| SDENA[backend SD compilé]
    F4 -->|0| SPI[implémentation SD SPI]
    F4 -->|1| SDIO[implémentation SD SDIO]
    F5 -->|ON| SHARED[Coordination du bus partagé]
```

> ⚠️ `ESP3D_FATFS_FEATURE` et `ESP3D_LITTLEFS_FEATURE` sont mutuellement exclusifs — une seule peut être active par compilation. Le système de compilation le vérifie via `cmake/sanity_check.cmake`.

## Configuration de la carte SD

`esp3d_sd_config_t` (défini dans `esp3d_sd_config.h`) est une structure basée sur une union qui couvre les deux interfaces dans une seule disposition mémoire, ce qui économise de la RAM sur l'ESP32 aux ressources mémoire limitées :

```c
typedef struct {
    uint8_t    interface_type;   // 0 = SPI, 1 = SDIO
    gpio_num_t detect_pin;       // GPIO_NUM_NC if unused
    uint8_t    detect_value;     // 0 = active-low, 1 = active-high
    uint32_t   freq;             // Hz  (e.g. 20 000 000 for SPI)
    union {
        struct {
            gpio_num_t mosi, miso, clk, cs;
            uint8_t    host;           // SPI2_HOST / SPI3_HOST
            uint8_t    speed_divider;  // runtime-adjustable via ESP3DSettings
            int        max_transfer_sz;
            uint32_t   allocation_size;
        } spi;
        struct {
            gpio_num_t cmd, clk, d0, d1, d2, d3;
            uint8_t    bit_width;      // 1 or 4
        } sdio;
    };
} esp3d_sd_config_t;
```

La couche BSP de chaque carte prise en charge (`boards/<board>/components/bsp/board_init.c`) remplit cette structure et appelle `sd.configure(&config)` pendant `board_init()`. Voir [bsp_board_initialization.md](bsp_board_initialization.md) pour les affectations de broches propres à chaque carte.

---

## Contrôle d'accès et concurrence

Les deux backends utilisent des stratégies de synchronisation différentes, adaptées aux caractéristiques matérielles de chacun.

### Accès à la flash (compteur d'imbrication)

```mermaid
sequenceDiagram
    participant A as Tâche A
    participant B as Tâche B (p. ex. téléversement HTTP)
    participant F as flashFs

    A->>F: accessFS()   → _access_nesting = 1
    B->>F: accessFS()   → _access_nesting = 2
    A->>F: releaseFS()  → _access_nesting = 1
    B->>F: releaseFS()  → _access_nesting = 0 (idle)
```

La flash utilise un compteur `uint16_t _access_nesting` plutôt qu'un mutex. L'hypothèse est que les opérations VFS de la flash sont atomiques individuellement au niveau POSIX et que les appelants se coordonnent à un niveau supérieur.

### Accès SD (mutex + watchdog)

```mermaid
sequenceDiagram
    participant GH as GCode Host Task
    participant UI as UI Task
    participant SD as sd (ESP3DSd)

    GH->>SD: accessFS()  [mutex lock → state = busy]
    GH->>SD: open("job.nc")
    loop while job paused
        GH->>SD: refreshWatchdog()
    end
    GH->>SD: close(fd)
    GH->>SD: releaseFS()  [state = idle, mutex unlock]
    UI->>SD: accessFS()  [now succeeds]
```

`pthread_mutex_t _state_mutex` garantit que toutes les transitions d'état, les réinitialisations du watchdog et les transmissions de la SD partagée sont atomiques, même entre des tâches FreeRTOS situées sur des cœurs différents.

---

## SD partagée (facultatif)

Certaines cartes partagent le bus SD entre l'ESP32 et un MCU externe (par exemple une carte de commande CNC). Lorsque `ESP3D_SD_SHARED_FEATURE` est activé, `ESP3DSd` ajoute une machine à états à trois états de propriété par-dessus le modèle d'accès standard :

```mermaid
stateDiagram-v2
    MCU_OWNS --> ACQUIRING: accessFS() demandé
    ACQUIRING --> ESP_OWNS: MCU a confirmé la libération du bus
    ESP_OWNS --> MCU_OWNS: releaseFS() - MCU a remonté
```

| État partagé | Description |
|---|---|
| `MCU_OWNS` | Le MCU externe possède le bus ; l'ESP32 doit attendre |
| `ACQUIRING` | Transfert en cours ; en attente de l'accusé de réception du MCU |
| `ESP_OWNS` | L'ESP32 a un accès exclusif à la carte SD |

Le BSP enregistre trois callbacks via `setMCUBusyCallback()`, `setMCUReleaseCallback()` et `setMCURemountCallback()` afin que le pilote puisse interroger le MCU et coordonner le transfert avant d'accéder au bus.

Pour la spécification complète du protocole, consultez le document `shared_sd_mechanism` référencé dans [esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md).

---

## Diagrammes de flux de données

### Lecture de fichier (par ex. streaming d'un travail GCode depuis la SD)

```mermaid
sequenceDiagram
    participant GH as GCode Host
    participant GFS as globalFs
    participant SD as sd (ESP3DSd)
    participant VFS as ESP-IDF VFS / FAT

    GH->>GFS: accessFS("/sd/job.nc")
    GFS->>SD: accessFS(sd, "/sd/job.nc")
    SD-->>GFS: OK (mutex held, state = busy)
    GH->>GFS: open("/sd/job.nc", "r")
    GFS->>SD: open("/job.nc", "r")
    SD->>VFS: fopen("/sd/job.nc", "r")
    VFS-->>SD: FILE*
    SD-->>GFS: FILE*
    GFS-->>GH: FILE*
    loop read lines
        GH->>SD: refreshWatchdog()
        GH->>VFS: fgets / fread
    end
    GH->>GFS: close(fd, "/sd/job.nc")
    GFS->>SD: close(fd)
    GH->>GFS: releaseFS("/sd/job.nc")
    GFS->>SD: releaseFS()  [state = idle]
```

### Séquence de montage de la flash

```mermaid
sequenceDiagram
    participant MAIN as app_main / ESP3DX::begin()
    participant FL as flashFs (ESP3DFlash)
    participant IDF as ESP-IDF VFS

    MAIN->>FL: begin()
    FL->>FL: mount()
    alt ESP3D_FATFS_FEATURE
        FL->>IDF: esp_vfs_fat_spiflash_mount_rw_wl()\n"flashfs" partition → /fs
        IDF-->>FL: OK + wl_handle
    else ESP3D_LITTLEFS_FEATURE
        FL->>IDF: esp_vfs_littlefs_register()\n"flashfs" partition → /fs
        IDF-->>FL: OK
    end
    FL->>FL: getSpaceInfo() - met en cache les statistiques initiales
    FL-->>MAIN: true (_mounted = true, _started = true)
```

---

## Instances globales

| Symbole | Type | En-tête | Description |
|---|---|---|---|
| `flashFs` | `ESP3DFlash` | `esp3d_flash.h` | Système de fichiers de la flash interne, toujours présent |
| `sd` | `ESP3DSd` | `esp3d_sd.h` | Système de fichiers de la carte SD, compilé lorsque `ESP3D_SD_CARD_FEATURE` |
| `globalFs` | `ESP3DGlobalFileSystem` | `esp3d_globalfs.h` | Façade de routage des chemins — point d'entrée préféré pour tous les appelants |

Les trois sont des objets statiques alloués à la portée du fichier — aucune allocation dans le tas à l'exécution.

---

## Référence de l'API

Les trois objets (`globalFs`, `flashFs`, `sd`) exposent la même interface de base de type POSIX. Les appelants doivent toujours préférer `globalFs` afin que le routage des chemins soit transparent.

### Cycle de vie

| Méthode | Flash | SD | Notes |
|---|---|---|---|
| `begin()` | ✅ | ✅ | Initialiser et monter |
| `mount()` | ✅ | ✅ | (Re)monter le système de fichiers |
| `unmount()` | ✅ | ✅ | Vider et détacher le VFS |
| `isMounted()` | ✅ | ✅ | Retourne l'indicateur `_mounted` |
| `format()` | ✅ | ❌ | Formatage bas niveau puis remontage (flash uniquement) |
| `configure(cfg)` | ❌ | ✅ | SD uniquement — injecte la configuration des broches de la carte avant `begin()` |

### Contrôle d'accès

| Méthode | Description |
|---|---|
| `accessFS(path)` | Réclame un accès exclusif ou imbriqué ; doit toujours être associé à `releaseFS` |
| `releaseFS(path)` | Libère la réclamation ; fait passer l'état à `idle` lorsque l'imbrication atteint zéro |
| `getState()` | Retourne `ESP3DFsState` ou `ESP3DSdState` |
| `refreshWatchdog()` | SD uniquement — prolonge la détention pendant les opérations sur fichier longues |

### Informations de stockage

| Méthode | Description |
|---|---|
| `getSpaceInfo(total, used, free, refresh)` | Octets disponibles/utilisés/libres ; mis en cache sauf si `refresh = true` |
| `getFileSystemName()` | Nom lisible par l'humain : `"LittleFS"`, `"FatFS"`, `"SDFat native"` |
| `maxPathLength()` | Longueur maximale du nom de fichier/chemin pour ce FS |
| `mount_point()` | Retourne `"/fs"` ou `"/sd"` |
| `getFSType(path)` | Retourne la valeur d'énumération `ESP3DFileSystemType` |

### Opérations sur les fichiers et les répertoires

| Méthode | Description |
|---|---|
| `open(path, mode)` | Équivalent de `fopen` → `FILE*` |
| `close(fd)` / `close(fd, path)` | Équivalent de `fclose` (globalFs nécessite `path` pour router l'appel) |
| `exists(path)` | `stat` + vérification → `bool` |
| `remove(path)` | `unlink` → `bool` |
| `rename(oldpath, newpath)` | Déplacer/renommer (même système de fichiers uniquement ; le renommage entre FS est refusé) |
| `mkdir(path)` | Créer un répertoire |
| `rmdir(path)` | Supprimer un répertoire vide |
| `stat(path, &st)` | `stat` POSIX → `int` |
| `opendir(path)` | `opendir` → `DIR*` |
| `closedir(dir)` | `closedir` → `int` |
| `readdir(dir)` | `readdir` → `dirent*` |
| `rewinddir(dir)` | Réinitialise le flux de répertoire au début |

---

## Consommateurs

| Module consommateur | Ce à quoi il accède | Préfixe de chemin |
|---|---|---|
| [Network_&_Web_Services.md](Network_and_Web_Services.md) — gestionnaire de fichiers flash | Servir/téléverser/supprimer des fichiers de la flash via HTTP | `/fs/` |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) — gestionnaire de fichiers SD | Servir/téléverser/supprimer les GCode et la configuration depuis la SD | `/sd/` |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) — gestionnaire WebDAV | Listes de répertoires PROPFIND | les deux |
| [esp3d_commands.md](esp3d_commands.md) — ESP720 | Liste et opérations sur les fichiers de la flash | `/fs/` |
| [esp3d_commands.md](esp3d_commands.md) — ESP740 | Liste et opérations sur les fichiers de la SD | `/sd/` |
| [esp3d_commands.md](esp3d_commands.md) — ESP780 | Liste du système de fichiers global | `/` |
| [Storage_&_Configuration.md](Storage_and_Configuration.md) — service de mise à jour | Lire les images de firmware et les ressources de l'interface web depuis la SD | `/sd/` |
| [translations.md](translations.md) — service de traduction | Charger les blocs de packs de langue `.lng` | `/fs/` ou `/sd/` |
| [gcode_host.md](gcode_host.md) — GCode Host | Diffuser les fichiers de travaux `.nc` | `/sd/` |
| [grbl_module.md](grbl_module.md), [fluidnc_module.md](fluidnc_module.md), [grblhal_module.md](grblhal_module.md) — écrans de fichiers | Parcourir, lancer, supprimer, renommer des travaux | `/sd/` |
| [cnc_shared.md](cnc_shared.md) — gestionnaire de macros | Persister les définitions de macros | `/fs/` |
| Backend de log SD | Écrire des entrées de log dans un fichier sur la SD | `/sd/` |

---

## Documentation associée

- [Storage_&_Configuration.md](Storage_and_Configuration.md) — Module parent : service de mise à jour, fichier de configuration, capteurs
- [gcode_host.md](gcode_host.md) — Hôte GCode : comment il acquiert l'accès à la SD et diffuse les fichiers de travaux
- [cnc_gcode_host_flow.md](cnc_gcode_host_flow.md) — Interaction avec le watchdog pendant les travaux de diffusion en pause
- [bsp_board_initialization.md](bsp_board_initialization.md) — Affectations des broches SD par carte définies dans `board_init.c`
- [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) — Pilotes bas niveau des bus SPI / SDIO utilisés par le backend SD
- [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) — NVS `ESP3DSettings` (stocke le diviseur de vitesse SPI) ; `ESP3DX::begin()` (appelle `flashFs.begin()`)
- [esp3d_log.md](esp3d_log.md) — Backend de log SD qui écrit via ce module


## Documents de conception (dépôt)

- [ESP32_Flash_Conflict_Management](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ESP32_Flash_Conflict_Management.md)
