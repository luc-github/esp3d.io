---
title: "factory_snapshot"
---

# factory_snapshot

## Introduction

Le module `factory_snapshot` fournit un **outil de débogage pour développeur** intégré à l'application de récupération d'usine. Lorsque l'indicateur de compilation `ENABLE_SNAPSHOT` est défini, appuyer sur le **bouton BOOT (GPIO0)** à n'importe quel moment de la session de récupération capture une capture d'écran pleine résolution de l'affichage actuel et l'enregistre sous forme de fichier RGB565 brut sur la carte SD.

Le mécanisme est transparent pour le reste de l'application d'usine : il s'accroche à la couche GFX existante au lieu de lire directement le frame-buffer. Lorsqu'une capture est déclenchée, le module effectue un **redessin complet de l'écran** — tous les appels de dessin `gfx_*` peignent simultanément l'affichage et écrivent les pixels dans le fichier d'instantané ouvert. Cela garantit une image parfaite au pixel près, sans interruption, sans nécessiter de second frame-buffer ni de capacité de lecture DMA.

Le module est exclusivement un outil d'usine / de développement. Il n'existe pas dans le firmware principal et est exclu des binaires d'usine de production en laissant `ENABLE_SNAPSHOT` non défini.

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph factory_app["Application d'usine (main.c - par carte)"]
        A[app_main] --> B[boucle principale]
        B -->|"#ifdef ENABLE_SNAPSHOT"| SC[snapshot_check]
        B --> ACT[execute_selected_action]
        ACT -->|pendant le flashage| SC2[snapshot_check\nappelé après chaque %]
    end

    subgraph snapshot_module["Module factory_snapshot"]
        SC --> SC_POLL{GPIO0 bas ?}
        SC_POLL -->|Non| SC_RET[retour immédiat]
        SC_POLL -->|Oui - anti-rebond 50 ms| ST[snapshot_take]
        ST --> SN[snap_find_next_number\n1er appel uniquement]
        SN -->|sonde snap000..999.raw| SD1[(carte SD)]
        ST --> GB[gfx_snapshot_begin\nouverture du fichier + écriture de l'en-tête]
        GB --> RD{s_snap_in_flash ?}
        RD -->|Non| DM[draw_menu]
        RD -->|Oui| DF[draw_flashing_screen\n+ draw_progress]
        DM & DF --> GE[gfx_snapshot_end\nfermeture du fichier]
        GE --> INC[s_snapshot_count++]
        ST -->|attente du relâchement| SC_RET
    end

    subgraph gfx_layer["factory_graphics - gfx.c"]
        GB --> GFX_FILE[(snap_file\nFILE*)]
        GE --> GFX_FILE
        DRAW_PRIM[gfx_hline / gfx_fill_rect\ngfx_draw_string ...] --> SNAP_WRITE[snap_write\nrecherche + écriture RGB565\npar segment]
        SNAP_WRITE --> GFX_FILE
    end

    DM & DF --> DRAW_PRIM
    GFX_FILE --> SD1
```

Le module se situe entièrement dans la tâche principale de l'application d'usine (aucune tâche FreeRTOS distincte). `snapshot_check` est un **sondage non bloquant** dans la boucle principale : si GPIO0 n'est pas activé, il revient en quelques instructions. Seule une pression réelle du bouton sérialise l'ensemble du chemin de capture.

---

## Placement du module dans l'arborescence de l'application d'usine

Le module `factory_snapshot` est un sous-module feuille de `factory_core` (cartes ESP32) et de `factory_app_core` (cartes ESP32-S3). Les deux groupes sont des enfants du module de premier niveau [Factory Application & Bootloader](factory_app_entry.md).

```mermaid
graph TD
    FAB["Factory_Application_&_Bootloader"]
    FAB --> FA[factory_app\nESP32 boards]
    FAB --> FAC[factory_app_core\nESP32-S3 boards]

    FA --> FC[factory_core]
    FC --> FS["factory_snapshot - this module"]
    FC --> FMS[factory_menu_system]
    FC --> FUA[factory_update_actions]
    FC --> FVF[factory_visual_feedback]
    FC --> FID[factory_input_dispatch]

    FAC --> FS2["factory_app_core_factory_snapshot - this module"]
    FAC --> FUA2[factory_app_core_factory_update_actions]
    FAC --> FVF2[factory_app_core_factory_visual_feedback]

    FA --> FSD[factory_sdcard]
    FA --> FL[factory_logging]
```

> Le module est logiquement identique dans les deux arbres ; la seule différence réside dans le `main.c` de quelle carte contient l'implémentation.

---

## Composants principaux

Les trois fonctions sont définies en `static` dans le `main.c` propre à chaque carte et ne sont **compilées que si `ENABLE_SNAPSHOT` est défini**.

### Variables d'état statiques

| Variable | Type | Valeur initiale | Rôle |
|---|---|---|---|
| `s_snapshot_count` | `int` | `0` | Compteur de fichiers courant ; `0` déclenche l'initialisation paresseuse via `snap_find_next_number` |
| `s_snap_in_flash` | `bool` | `false` | Mis à `true` par les actions de flashage pendant qu'une écriture firmware est en cours |
| `s_flash_last_percent` | `int` | `0` | Dernier pourcentage de progression passé à `draw_progress()` |

---

### `snap_find_next_number()`

```c
static int snap_find_next_number(void)
```

Parcourt `snap000.raw` jusqu'à `snap999.raw` sur la carte SD et renvoie le premier numéro dont le fichier n'existe **pas**. Appelée exactement **une fois**, lors du premier appel de `snapshot_take()` au cours d'une session (`s_snapshot_count == 0`), afin que les instantanés répétés dans une même session de récupération soient numérotés de façon consécutive, sans réanalyser la carte à chaque appui.

| Comportement | Détail |
|---|---|
| Fichiers max | 999 (`snap000.raw` … `snap998.raw` ; s'arrête à 999) |
| État de la SD | La carte SD doit déjà être montée par l'appelant |
| Coût | `fopen/fclose` séquentiels par emplacement jusqu'à trouver un trou |

---

### `snapshot_take()`

```c
static void snapshot_take(void)
```

Orchestre une capture unique de l'écran complet. La séquence est :

1. Monte la carte SD (`sdcard_mount`). Interrompt silencieusement en cas d'échec.
2. Au premier appel, détermine le numéro de fichier de départ via `snap_find_next_number()`.
3. Construit le chemin `"/sdcard/snap%03d.raw"` et appelle `gfx_snapshot_begin(path)`.
   - La couche GFX ouvre le fichier, écrit un en-tête de 8 octets (`width` + `height` en `uint32_t` little-endian) et pré-remplit le reste du fichier avec des zéros.
4. **Redessin contextuel** à l'aide de l'indicateur `s_snap_in_flash` :
   - `false` → appelle `draw_menu()` (et réapplique l'éventuel message d'état actif).
   - `true`  → appelle `draw_flashing_screen()` + `draw_progress(s_flash_last_percent)`.

   Pendant le redessin, chaque primitive `gfx_*` appelle aussi `snap_write()` dans la couche GFX, qui se positionne à l'octet près sur le décalage de pixel correct et écrit les données RGB565.
5. Appelle `gfx_snapshot_end()` pour fermer le fichier.
6. Incrémente `s_snapshot_count`.

---

### `snapshot_check()`

```c
static void snapshot_check(void)
```

Sonde GPIO légère et non bloquante. Appelée depuis :
- La **boucle principale** une fois par itération.
- À l'intérieur de `action_sd_update()` et `action_sd_update_res()` après chaque mise à jour de progression de 1 %.

```mermaid
flowchart TD
    A[snapshot_check] --> B{gpio_get_level\nGPIO_NUM_0 == 0 ?}
    B -- Non --> Z[retour]
    B -- Oui --> C[vTaskDelay 50 ms\nanti-rebond]
    C --> D{toujours bas ?}
    D -- Non --> Z
    D -- Oui --> E[snapshot_take]
    E --> F{attente : gpio_level != 0}
    F -- sonde toutes les 20 ms --> F
    F --> G[vTaskDelay 50 ms\nanti-rebond au relâchement]
    G --> Z
```

La double vérification après le premier délai de 50 ms empêche les captures parasites dues au bruit électrique. L'attente du relâchement garantit qu'une seule pression physique ne déclenche pas plusieurs captures.

---

## Intégration GFX — Rendu à double écriture

Le système de snapshot ne relit **pas** le frame-buffer. Il exploite plutôt le chemin d'écriture par segment (`snap_write`) de la couche GFX de l'application d'usine afin d'intercepter chaque pixel au moment où il est envoyé à l'affichage. Voir [factory_graphics](factory_graphics.md) pour la documentation complète de la couche GFX.

```mermaid
sequenceDiagram
    participant MT as snapshot_take()
    participant GFX as gfx.c
    participant LCD as LCD Driver
    participant SD as SD Card

    MT->>GFX: gfx_snapshot_begin("/sdcard/snap002.raw")
    GFX->>SD: fopen, write header 8B, zero-fill body
    Note over GFX: s_snap_file != NULL

    MT->>GFX: draw_menu() or draw_flashing_screen + draw_progress

    loop Every gfx_hline / gfx_fill_rect / gfx_draw_string call
        GFX->>LCD: SPI / RGB write pixels to display
        GFX->>GFX: snap_write(x0, y0, x1, y1, data)
        GFX->>SD: fseek to pixel offset, fwrite RGB565
    end

    MT->>GFX: gfx_snapshot_end()
    GFX->>SD: fclose
    Note over GFX: s_snap_file = NULL
```

### Détails de `snap_write()`

`snap_write` est appelée avec un segment rectangulaire `(x0, y0, x1, y1)` et un pointeur vers des données RGB565 inversées au niveau des octets (le même tampon envoyé au contrôleur SPI). Elle :

1. Parcourt chaque ligne du segment.
2. Se positionne à `SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2` — une écriture en accès aléatoire.
3. Ré-inverse chaque pixel (`native = (sw >> 8) | (sw << 8)`) avant l'écriture, ce qui produit du **RGB565 natif little-endian** dans le fichier.

L'approche par positionnement en accès aléatoire signifie qu'un dessin partiel ou dans un ordre non séquentiel (p. ex. un texte superposé dessiné après l'arrière-plan) produit dans le fichier une image composite correcte, correspondant exactement à ce qui est visible à l'écran au moment de la capture.

---

## Format du fichier brut

```
Offset   Size     Type          Description
-------  -------  ------------  -------------------------------------------
0x0000       4    uint32_t LE   Screen width  in pixels  (e.g. 320)
0x0004       4    uint32_t LE   Screen height in pixels  (e.g. 480)
0x0008   W*H*2    uint16_t[]    RGB565 pixels, row-major, left-to-right,
                                top-to-bottom, native little-endian
```

Taille totale du fichier = `8 + width × height × 2` octets.

Les fichiers sont nommés `snap000.raw`, `snap001.raw`, … `snap999.raw` dans le répertoire racine de la carte SD (`/sdcard/`).

### Exemple — écran 320 × 240

| Champ | Octets | Valeur (hex) |
|---|---|---|
| width  | 4 | `40 01 00 00` (320 LE) |
| height | 4 | `F0 00 00 00` (240 LE) |
| pixel[0,0] | 2 | RGB565, p. ex. `00 F8` = rouge pur |
| … | … | … |
| pixel[319,239] | 2 | dernier pixel |
| **Total** | **153 608 B** | `8 + 320×240×2` |

---

## Conversion des instantanés en PNG

Le script `Factory/tools/raw2png/snap2png.py` de chaque carte convertit un ou plusieurs fichiers `.raw` en PNG :

```bash
# Convert one file (output: snap000.png in same directory)
python snap2png.py snap000.raw

# Convert multiple files at once
python snap2png.py snap000.raw snap001.raw

# Specify a custom output path
python snap2png.py snap000.raw -o my_capture.png
```

Le script lit l'en-tête de 8 octets, décode RGB565 → RGB888 pixel par pixel, puis enregistre le résultat via Pillow :

```python
pixel = struct.unpack_from('<H', pixel_data, offset)[0]
r = ((pixel >> 11) & 0x1F) << 3
g = ((pixel >>  5) & 0x3F) << 2
b = ( pixel        & 0x1F) << 3
```

---

## Configuration à la compilation

L'ensemble du module — y compris la configuration des GPIO — est encapsulé dans `#ifdef ENABLE_SNAPSHOT`. Lorsque l'indicateur n'est **pas** défini, le binaire d'usine est inchangé : aucun GPIO n'est configuré, aucun accès à la carte SD n'a lieu, et la boucle principale s'exécute sans la sonde d'instantané.

```cmake
# Enable in the board's Factory/CMakeLists.txt:
target_compile_definitions(${COMPONENT_TARGET} PRIVATE ENABLE_SNAPSHOT)
```

**Configuration du GPIO0** (appliquée uniquement lorsque `ENABLE_SNAPSHOT` est actif, dans `app_main`) :

```c
gpio_config_t snap_btn_cfg = {
    .pin_bit_mask  = (1ULL << GPIO_NUM_0),
    .mode          = GPIO_MODE_INPUT,
    .pull_up_en    = GPIO_PULLUP_ENABLE,
    .pull_down_en  = GPIO_PULLDOWN_DISABLE,
    .intr_type     = GPIO_INTR_DISABLE,
};
gpio_config(&snap_btn_cfg);
```

GPIO0 correspond au bouton BOOT standard des ESP32 / ESP32-S3, présent sur toutes les cartes prises en charge. Le bouton est actif bas : appuyé = niveau 0.

---

## Flux de données — Session d'instantané complète

```mermaid
sequenceDiagram
    participant User as Développeur
    participant GPIO as GPIO0
    participant ML as boucle principale
    participant SC as snapshot_check
    participant ST as snapshot_take
    participant SN as snap_find_next_number
    participant GFX as couche GFX
    participant SD as carte SD

    loop à chaque itération de la boucle principale
        ML->>SC: snapshot_check()
        SC->>GPIO: gpio_get_level(GPIO_NUM_0)
        GPIO-->>SC: 1 non appuyé
        SC-->>ML: retour
    end

    User->>GPIO: appui sur le bouton BOOT

    ML->>SC: snapshot_check()
    SC->>GPIO: gpio_get_level renvoie 0
    SC->>SC: vTaskDelay 50 ms anti-rebond
    SC->>GPIO: gpio_get_level toujours à 0, confirmé
    SC->>ST: snapshot_take()

    alt Première capture de la session
        ST->>SD: sdcard_mount()
        ST->>SN: snap_find_next_number()
        SN->>SD: sonde snap000.raw jusqu'à snapN.raw
        SD-->>SN: premier trou à l'index N
        SN-->>ST: N, p. ex. 3
    end

    ST->>GFX: gfx_snapshot_begin /sdcard/snap003.raw
    GFX->>SD: ouvre le fichier, écrit l'en-tête de 8 octets, remplit le corps avec des zéros

    ST->>GFX: draw_menu() ou draw_flashing_screen + draw_progress
    Note over GFX,SD: chaque primitive appelle snap_write vers la carte SD

    ST->>GFX: gfx_snapshot_end()
    GFX->>SD: fclose
    ST->>ST: s_snapshot_count++ désormais à 4

    SC->>GPIO: sonde jusqu'au relâchement toutes les 20 ms
    SC->>SC: vTaskDelay 50 ms anti-rebond au relâchement
    SC-->>ML: retour
```

## Interaction avec les opérations de flash

Pendant `action_sd_update()` et `action_sd_update_res()`, `snapshot_check()` est appelé après chaque mise à jour de progression de 1 %. Pour garantir que la capture corresponde à l'état correct à l'écran (la barre de progression plutôt que le menu), deux indicateurs statiques coordonnent le contexte de rendu :

```mermaid
stateDiagram-v2
    [*] --> MenuContext : démarrage / menu affiché
    MenuContext --> FlashContext : action_sd_update débute\ns_snap_in_flash = true
    FlashContext --> MenuContext : flash terminé / échec\ns_snap_in_flash = false
    MenuContext --> Capturing : GPIO0 pressé
    FlashContext --> Capturing : GPIO0 pressé
    Capturing --> MenuContext : capture terminée (était menu)
    Capturing --> FlashContext : capture terminée (était en flash)

    state Capturing {
        [*] --> Redraw
        Redraw : draw_menu()\nor draw_flashing_screen()\n+ draw_progress(last_percent)
    }
```

`s_flash_last_percent` est mis à jour chaque fois que `draw_progress()` est appelé lors d'une opération de flash, de sorte qu'un snapshot capturé en cours de flash affiche le pourcentage de progression correct à cet instant.

---

## Matrice de support des cartes

| Carte | Snapshot pris en charge | Pilote d'affichage | Bouton BOOT physique |
|---|:---:|---|:---:|
| `esp32_3248s035c` | ✓ | ST7796 SPI | ✓ GPIO0 |
| `esp32_3248s035r` | ✓ | ST7796 SPI | ✓ GPIO0 |
| `esp32s3_4827s043c` | ✓ | ILI9485 RGB | ✓ GPIO0 |
| `esp32s3_8048_touch_lcd_7` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_8048s043c` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_8048s050c` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_8048s070c` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_bzm_tft35_gt911` | ✓ | ST7796 SPI | ✓ GPIO0 |
| `esp32s3_hmi43v3` | ✓ | RM68120 i80 | ✓ GPIO0 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ST7796 i80 | ✓ GPIO0 |
| `pibot_pendant_v1_0` | ✓ | ILI9341 SPI | ✓ GPIO0 |
| `esp32_2432s028r` | ✗ (no ENABLE_SNAPSHOT) | ILI9341 SPI | ✓ GPIO0 |
| `ESP32_S3_WROOM_CAM` | ✗ | — | — |
| `fysetc_wifi_pro` | ✗ | — | — |

> Toutes les cartes avec support du snapshot exposent GPIO0 comme le bouton BOOT standard ESP avec une résistance de pull-up intégrée à la carte.

---

## État du snapshot BSP (`esp3d_snapshot.h`)

Le BSP `pibot_pendant_v1_0` définit en plus `snapshot_state_t` dans `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h`. Cette structure appartient au **firmware principal** (et non à l'application d'usine) et est utilisée par le pipeline d'affichage LVGL sur cette carte :

```c
typedef struct {
    FILE*               file;
    volatile bool       error;
    uint32_t            expected_pixels;
    volatile uint32_t   captured_pixels;   // updated atomically
    SemaphoreHandle_t   mutex;
    volatile bool       initialized;
    volatile bool       ongoing;
} snapshot_state_t;
```

Cette structure n'est **pas utilisée** par le module de capture d'usine. Le module factory utilise l'approche plus simple, mono-thread, dans `gfx.c` (`s_snap_file`).

---

## Dépendances

| Dépendance | Rôle |
|---|---|
| [factory_graphics](factory_graphics.md) | `gfx_snapshot_begin`, `gfx_snapshot_end`, `snap_write` — la couche GFX à double écriture |
| [factory_sdcard](factory_sdcard.md) | `sdcard_mount` — accès SD pour la création de fichiers |
| [factory_visual_feedback](factory_visual_feedback.md) | `draw_flashing_screen`, `draw_progress` — redessinés pendant les captures de flash |
| [factory_menu_system](factory_menu_system.md) | `draw_menu` — redessiné pendant les captures de menu |
| [factory_logging](factory_logging.md) | `FACTORY_LOGD` — sortie de diagnostic |
| ESP-IDF `driver/gpio` | `gpio_config`, `gpio_get_level` — entrée du bouton BOOT |
| ESP-IDF `freertos/task` | `vTaskDelay` — gestion du rebond |

---

## Contraintes principales

- **Tâche unique uniquement.** `snapshot_check` est toujours appelé depuis la tâche principale de l'application factory. Il n'y a aucun ISR, aucun callback DMA et aucune synchronisation FreeRTOS nécessaire.
- **Partage de la carte SD.** La carte SD est utilisée à la fois par les actions de mise à jour par flash et par le module de capture. Tous deux appellent `sdcard_mount()` de manière indépendante ; l'application factory ne laisse jamais la SD ouverte entre les opérations.
- **Aucune dépendance à LVGL.** L'application factory n'utilise pas LVGL. La couche GFX est une bibliothèque de dessin dédiée, sans framebuffer, qui écrit directement dans l'écran LCD via le pilote SPI / i80 / RGB de la carte.
- **Utilisation de la pile.** `snapshot_take` utilise un tampon de chemin de 40 octets sur la pile et aucune allocation dynamique. `snap_find_next_number` utilise un tampon de nom de fichier de 40 octets. Les deux restent largement dans la pile de 4 KB de la tâche de l'application factory.
- **Maximum 1000 captures** par population de carte SD (`snap000.raw` … `snap999.raw`). Lorsque `snap_find_next_number` atteint 999, il arrête le balayage et renvoie 999, ce qui écrasera `snap999.raw` lors des captures suivantes.


## Documents de conception (dépôt)

- [Snapshot system](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md)
