---
title: "Module de journalisation Factory"
---

# Module de journalisation Factory

Le module `factory_logging` fournit une porte de journalisation de débogage minimale et autonome pour l'application Factory. Il définit une macro de journalisation conditionnée à la compilation (`FACTORY_LOGD`) et une fonction d'aide à l'exécution (`factory_log_silence_sd_stack`) qui supprime la sortie verbeuse des pilotes SD/FAT. Ensemble, ces deux primitives maintiennent une sortie UART propre en production tout en permettant une sortie de débogage ciblée pendant le développement — sans aucune dépendance vis-à-vis de l'infrastructure `esp3d_log` du firmware principal.

---

## Aperçu de l'architecture

```mermaid
graph TD
    A["Factory/CMakeLists.txt<br/>ENABLE_FACTORY_DEBUG_LOG"] -->|définit| B["FACTORY_LOG_LEVEL<br/>0 ou 1"]

    B -->|"0 - valeur par défaut en production"| C["FACTORY_LOGD<br/>→ no-op do{}while(0)"]
    B -->|"1 - build de débogage"| D["FACTORY_LOGD<br/>→ ESP_LOGI"]

    E["sdkconfig.prod_log<br/>overlay appliqué à la compilation"] -->|"plafond de journalisation strict<br/>avant app_main"| F["Journaux de démarrage ESP-IDF<br/>rendus muets statiquement"]

    D -->|"élève le plafond sdkconfig à INFO"| G["La pile SD devient<br/>verbeuse à l'exécution"]
    G -->|correctif à l'exécution| H["factory_log_silence_sd_stack()"]
    H -->|"esp_log_level_set(NONE)"| I["sdmmc / vfs_fat_sdmmc<br/>sdmmc_periph / sdmmc_req<br/>sdmmc_common / fatfs<br/>sdspi / sd_diskio"]

    J["app_main()"] -->|"appelée une fois au démarrage"| H
    J -->|"utilisée partout"| MACRO["FACTORY_LOGD"]
    J -->|"toujours active"| K["ESP_LOGW / ESP_LOGE<br/>avertissements et erreurs"]
```

Le module est volontairement conçu sur le mode **en-tête unique** : chaque carte copie `factory_log.h` dans son propre répertoire `Factory/main/`. Il n'y a aucune dépendance vis-à-vis d'un composant partagé — l'application d'usine est un projet ESP-IDF autonome entièrement isolé de l'arborescence des composants du firmware principal.

---

## Contexte du module

Le module `factory_logging` est un sous-module de l'[Application d'usine & Bootloader](factory_app.md). Il est utilisé exclusivement à l'intérieur de l'application d'usine et **n'a aucune dépendance vis-à-vis du système `esp3d_log` du firmware principal** (documenté dans `docs/guides/esp3d_log_guide.md`).

```mermaid
graph LR
    subgraph Factory_Application["Factory Application"]
        FL["factory_logging<br/>factory_log.h"]
        CORE["factory_core<br/>main.c"]
        GFX["factory_graphics<br/>gfx.c"]
        SD["factory_sdcard<br/>sdcard.c"]
        BTN["factory_buttons<br/>buttons.c"]
        BUZ["factory_buzzer<br/>buzzer.c"]
        ENC["factory_encoder<br/>encoder.c"]
        FL --> CORE
        FL --> GFX
        FL --> SD
        FL --> BTN
        FL --> BUZ
        FL --> ENC
    end

    subgraph Build_System["Build System"]
        CMAKE["Factory/CMakeLists.txt"]
        SDKCFG["sdkconfig.prod_log"]
        CMAKE -->|"ENABLE_FACTORY_DEBUG_LOG"| FL
        SDKCFG -->|"static log ceiling override"| FL
    end

    subgraph ESP_IDF["ESP-IDF Runtime"]
        ESPLOG["esp_log.h<br/>ESP_LOGI / esp_log_level_set"]
        FL -->|wraps| ESPLOG
    end
```

---

## Organisation des fichiers

L'en-tête est répliqué pour chaque carte dans le répertoire `Factory/main/` de celle-ci. Toutes les copies sont **identiques** — le fichier n'est pas partagé via un composant CMake afin que chaque projet factory reste autonome et compilable indépendamment.

| Carte | Chemin |
|---|---|
| esp32\_3248s035c | `boards/esp32_3248s035c/Factory/main/factory_log.h` |
| esp32\_3248s035r | `boards/esp32_3248s035r/Factory/main/factory_log.h` |
| esp32s3\_4827s043c | `boards/esp32s3_4827s043c/Factory/main/factory_log.h` |
| esp32s3\_8048\_touch\_lcd\_7 | `boards/esp32s3_8048_touch_lcd_7/Factory/main/factory_log.h` |
| esp32s3\_8048s043c | `boards/esp32s3_8048s043c/Factory/main/factory_log.h` |
| esp32s3\_8048s050c | `boards/esp32s3_8048s050c/Factory/main/factory_log.h` |
| esp32s3\_8048s070c | `boards/esp32s3_8048s070c/Factory/main/factory_log.h` |
| esp32s3\_bzm\_tft35\_gt911 | `boards/esp32s3_bzm_tft35_gt911/Factory/main/factory_log.h` |
| esp32s3\_hmi43v3 | `boards/esp32s3_hmi43v3/Factory/main/factory_log.h` |
| esp32s3\_zx3d50ce02s\_usrc\_4832 | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/factory_log.h` |
| pibot\_pendant\_v1\_0 | `boards/pibot_pendant_v1_0/Factory/main/factory_log.h` |

---

## Référence de l'API

### Constante de compilation : `FACTORY_LOG_LEVEL`

```c
#ifndef FACTORY_LOG_LEVEL
#define FACTORY_LOG_LEVEL 0
#endif
```

| Attribut | Valeur |
|---|---|
| **Valeur par défaut** | `0` — mode production ; tous les appels `FACTORY_LOGD` deviennent des no-ops |
| **Définie par** | L'option `ENABLE_FACTORY_DEBUG_LOG` dans `Factory/CMakeLists.txt` |
| **Portée** | Indépendante du `CONFIG_LOG_DEFAULT_LEVEL` global dans sdkconfig |

> ⚠️ Cette constante ne conditionne **que** les appels `FACTORY_LOGD`. `ESP_LOGW` et `ESP_LOGE` sont toujours actifs, quelle que soit cette valeur.

---

### Macro : `FACTORY_LOGD`

```c
// When FACTORY_LOG_LEVEL = 1 (debug build):
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)

// When FACTORY_LOG_LEVEL = 0 (production build):
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
```

**Paramètres**

| Paramètre | Type | Description |
|---|---|---|
| `tag` | `const char *` | Chaîne de balise de journal ESP-IDF (p. ex. `"factory_sdcard"`) |
| `fmt` | `const char *` | Chaîne de format de type `printf` |
| `...` | variadique | Arguments de format |

**Comportement**

| Mode | Expansion | Coût à l'exécution |
|---|---|---|
| Production (`FACTORY_LOG_LEVEL=0`) | `do {} while (0)` — instruction nulle | Zéro — éliminé par le compilateur |
| Débogage (`FACTORY_LOG_LEVEL=1`) | `ESP_LOGI(tag, fmt, ...)` | Chemin de journalisation ESP-IDF normal |

**Exemple d'utilisation**

```c
#include "factory_log.h"

static const char *TAG = "factory_sdcard";

esp_err_t sdcard_mount(void) {
    FACTORY_LOGD(TAG, "Mounting SD card...");
    // ... mount logic ...
    FACTORY_LOGD(TAG, "SD card mounted at /sdcard");
    return ESP_OK;
}
```

---

### Fonction : `factory_log_silence_sd_stack`

```c
static inline void factory_log_silence_sd_stack(void);
```

Supprime la sortie verbeuse à l'exécution du sous-système de pilotes SD/FAT d'ESP-IDF en plaçant chaque balise de pilote pertinente à `ESP_LOG_NONE` via `esp_log_level_set()`.

**Balises rendues muettes**

| Balise | Composant de pilote |
|---|---|
| `sdmmc` | Pilote central SD/MMC |
| `vfs_fat_sdmmc` | Couche VFS au-dessus de FAT sur SD |
| `sdmmc_periph` | HAL du périphérique SD |
| `sdmmc_req` | File de requêtes SD |
| `sdmmc_common` | Utilitaires SD communs |
| `fatfs` | Système de fichiers FatFS |
| `sdspi` | Pilote SD sur SPI |
| `sd_diskio` | Couche E/S disque SD |

**Point d'appel** : appelée une fois au début de `app_main()`, avant le premier appel à `sdcard_mount()`.

```c
void app_main(void) {
    factory_log_silence_sd_stack();  // suppress SD stack chatter first
    // ...
    sdcard_mount();
}
```

> **Pourquoi cela est nécessaire dans les builds de débogage** : lorsque `FACTORY_LOG_LEVEL=1`, la compilation utilise le `sdkconfig` de base qui élève le plafond de journalisation global à `INFO`. La pile de pilotes SD/FAT émet alors ses propres messages de progression internes — sans rapport avec la logique de l'application factory — ce qui rend la sortie UART difficile à lire. `factory_log_silence_sd_stack()` rétablit le silence de ces balises précises à l'exécution, après l'initialisation.

---

## Stratégie de mise en silence à deux niveaux

Le module utilise deux mécanismes complémentaires pour contrôler la sortie des journaux, chacun ciblant une phase différente du démarrage :

```mermaid
sequenceDiagram
    participant BUILD as Système de compilation
    participant BOOT  as Démarrage ESP-IDF (avant app_main)
    participant APP   as app_main()
    participant UART  as Sortie UART

    BUILD->>BUILD: Appliquer l'overlay sdkconfig.prod_log<br/>(uniquement si ENABLE_FACTORY_DEBUG_LOG=OFF)
    Note over BUILD: Rend muets spi_flash, esp_partition,<br/>la bannière de démarrage fatfs/sdmmc, les journaux de démarrage
    BOOT->>UART: Journaux de démarrage internes d'ESP-IDF<br/>(filtrés par le plafond sdkconfig)
    APP->>APP: factory_log_silence_sd_stack()
    Note over APP: esp_log_level_set(NONE) dynamique<br/>pour les 8 balises des pilotes SD/FAT
    APP->>UART: FACTORY_LOGD → ESP_LOGI<br/>(uniquement si FACTORY_LOG_LEVEL=1)
    APP->>UART: ESP_LOGW / ESP_LOGE<br/>(toujours actifs, dans les deux modes)
```

| Couche | Mécanisme | Phase | Contrôles |
|---|---|---|---|
| **Statique** | Superposition de build `sdkconfig.prod_log` | Avant `app_main()` | Bannière de démarrage ESP-IDF, `spi_flash`, `esp_partition`, journaux de démarrage FAT/SD précoces |
| **Dynamique** | `factory_log_silence_sd_stack()` | À l'intérieur de `app_main()` | Bavardage à l'exécution des pilotes SD/FAT sur l'ensemble des 8 tags de pilotes |

---

## Configuration de la compilation

### Activation des journaux de débogage

Le `Factory/CMakeLists.txt` de chaque carte expose une option qui contrôle la journalisation. Lorsqu'elle est activée, elle :
1. Définit `FACTORY_LOG_LEVEL=1` afin que `FACTORY_LOGD` se développe en `ESP_LOGI`
2. Sélectionne le `sdkconfig` de base (plafond INFO) au lieu de la superposition `sdkconfig.prod_log`

```cmake
option(ENABLE_FACTORY_DEBUG_LOG "Enable factory debug logging" OFF)

if(ENABLE_FACTORY_DEBUG_LOG)
    add_compile_definitions(FACTORY_LOG_LEVEL=1)
    # Build uses base sdkconfig (INFO-level ceiling)
else()
    # Build applies sdkconfig.prod_log overlay (strict / silent)
endif()
```

Pour compiler avec la journalisation de débogage activée :

```bash
idf.py -DENABLE_FACTORY_DEBUG_LOG=ON build
```

### Matrice des niveaux de journalisation

| Mode de compilation | `FACTORY_LOG_LEVEL` | Sortie `FACTORY_LOGD` | sdkconfig utilisé | Pile SD à l'exécution |
|---|---|---|---|---|
| **Production** | `0` | Aucune (no-op) | `sdkconfig.prod_log` (plafond strict) | Rendue muette au niveau de la compilation |
| **Débogage** | `1` | `ESP_LOGI(...)` | `sdkconfig` de base (plafond INFO) | Rendue muette à l'exécution via `factory_log_silence_sd_stack()` |

---

## Flux de données

```mermaid
flowchart TD
    A["Le développeur appelle<br/>FACTORY_LOGD(TAG, msg)"] --> B{"FACTORY_LOG_LEVEL?"}
    B -->|"0 - production"| C["Macro → do{}while(0)<br/>Zéro surcoût, aucune sortie"]
    B -->|"1 - débogage"| D["Macro → ESP_LOGI(TAG, msg)"]
    D --> E{"Niveau de journalisation ESP-IDF<br/>pour cette balise ?"}
    E -->|"> ESP_LOG_NONE"| F["Message émis<br/>vers l'UART"]
    E -->|"== ESP_LOG_NONE<br/>(défini par factory_log_silence_sd_stack)"| G["Message supprimé"]

    H["Appels ESP_LOGW / ESP_LOGE"] --> I["Toujours émis<br/>quel que soit FACTORY_LOG_LEVEL"]
```

---

## Relation avec la journalisation du firmware principal

Le système de journalisation de l'application d'usine est **entièrement séparé** de l'infrastructure `esp3d_log` du firmware principal. Ils ne partagent que la couche sous-jacente `esp_log.h` de l'ESP-IDF.

| Aspect | Application d'usine (`factory_log.h`) | Firmware principal (`esp3d_log`) |
|---|---|---|
| Macro principale | `FACTORY_LOGD` | `esp3d_log` / `esp3d_log_d` |
| Backend | `ESP_LOGI` — appel direct à l'ESP-IDF | Extensible : série, SD, telnet, WebSocket, UART2 |
| Hooks d'exécution | Aucun | `esp3d_log_register_hook` |
| Contrôle de la verbosité | À la compilation (`FACTORY_LOG_LEVEL`) | Deux niveaux : `esp3d_log` (toujours) / `esp3d_log_d` (débogage uniquement) |
| Portée | Application d'usine autonome uniquement | Toute la pile du firmware principal |
| Partage du code avec le firmware principal | Non | Oui — `components/esp3d_log/` |

Pour plus de détails sur la journalisation du firmware principal, voir `docs/guides/esp3d_log_guide.md`.

---

## Dependencies

```mermaid
graph LR
    FL["factory_log.h<br/>factory_logging"] -->|includes| ESPLOG["esp_log.h<br/>ESP-IDF built-in"]
    FL -.->|consumed by| CORE["factory_core<br/>main.c"]
    FL -.->|consumed by| GFX["factory_graphics<br/>gfx.c"]
    FL -.->|consumed by| SD["factory_sdcard<br/>sdcard.c"]
    FL -.->|consumed by| BTN["factory_buttons<br/>buttons.c"]
    FL -.->|consumed by| BUZ["factory_buzzer<br/>buzzer.c"]
    FL -.->|consumed by| ENC["factory_encoder<br/>encoder.c"]
```

**Dépendances externes** : uniquement `esp_log.h` d'ESP-IDF.  
**Dépendances internes** : aucune — aucune dépendance au moment de l'édition de liens vis-à-vis d'un composant du firmware principal.

---

## Notes de conception

- **En-tête seul** : l'ensemble du module est un unique en-tête avec `#pragma once`, sans fichier `.c` et sans enregistrement de composant CMake. Le coût d'inclusion est nul.
- **Coût nul en production** : `FACTORY_LOGD` se développe en `do {} while (0)`. Tous les compilateurs optimisant éliminent cela complètement — aucune instruction, aucune chaîne littérale émise dans le binaire de production.
- **Aucune table de chaînes en production** : comme `FACTORY_LOGD` est un no-op lorsque `FACTORY_LOG_LEVEL=0`, les littéraux de chaînes `tag` et `fmt` ne sont jamais émis dans l'image flash de production.
- **Avertissements et erreurs toujours actifs** : `ESP_LOGW` et `ESP_LOGE` sont utilisés directement — ils contournent `FACTORY_LOGD` et ne sont jamais conditionnés. Les problèmes critiques restent visibles aussi bien dans les builds de production que dans ceux de débogage.
- **La copie par carte est intentionnelle** : l'en-tête est dupliqué plutôt que placé dans un composant partagé. Le répertoire `Factory/` de chaque carte est un projet ESP-IDF indépendant ; un composant partagé exigerait un registre commun ou un câblage `EXTRA_COMPONENT_DIRS` qui contredit le modèle d'isolation de l'application factory.
- **Fonction `static inline`** : `factory_log_silence_sd_stack()` est déclarée `static inline` pour éviter les erreurs d'édition de liens dues à des symboles en double lorsque l'en-tête est inclus dans plusieurs unités de traduction d'une même compilation factory.

## Documentation associée

- [Application Factory & Bootloader](factory_app.md) — Module parent; contient le point d'entrée de l'application factory (`app_main`) et tous les sous-modules factory
- [Carte SD Factory](factory_sdcard.md) — Le module de carte SD dont la sortie verbeuse du pilote est supprimée par `factory_log_silence_sd_stack()`
- `docs/guides/esp3d_log_guide.md` — Système de journalisation principal du firmware (macros `esp3d_log`, backends, API de hook); distinct de ce module
- `docs/Factory/` — Documentation de présentation de l'application factory et du bootloader personnalisé
