---
title: "ESP32S3 ZX3D50CE02S USRC 4832 — Package de support de carte"
---

# ESP32S3 ZX3D50CE02S USRC 4832 — Package de support de carte

Le module `esp32s3_zx3d50ce02s_usrc_4832_bsp` est le package de support de carte (BSP) de la carte d'affichage **ZX3D50CE02S USRC 4832**, un panneau compact ESP32-S3 doté d'un TFT 480×320 piloté via l'interface parallèle Intel 8080 (i80) avec un contrôleur tactile capacitif FT5x06. Il fait partie de l'ensemble plus large des [packages de support de carte](Board_Support_Packages.md) et suit la même conception en couches que tous les autres BSP de ce projet.

---

## Table des matières

1. [Aperçu du matériel](#1-aperçu-du-matériel)
2. [Architecture du module](#2-architecture-du-module)
3. [Référence des composants](#3-référence-des-composants)
   - 3.1 [board_init.c — Noyau BSP](#31-board_initc--bsp-core)
   - 3.2 [control_event.h — Type d'événement de contrôle](#32-control_eventh--type-dévénement-de-contrôle)
   - 3.3 [control_types.c — Enregistrement des événements LVGL](#33-control_typesc--enregistrement-des-événements-lvgl)
4. [Séquence d'initialisation](#4-séquence-dinitialisation)
5. [Sous-système d'affichage](#5-sous-système-daffichage)
6. [Sous-système tactile](#6-sous-système-tactile)
7. [Intégration de LVGL](#7-intégration-de-lvgl)
8. [Système d'événements de contrôle](#8-système-dévénements-de-contrôle)
9. [Application d'usine](#9-application-dusine)
10. [Système de build et variantes](#10-système-de-build-et-variantes)
11. [Dépendances](#11-dépendances)
12. [Modules associés](#12-modules-liés)

---

## 1. Aperçu du matériel

| Propriété | Valeur |
|---|---|
| SoC | ESP32-S3 |
| Contrôleur d'affichage | ST7796 |
| Bus d'affichage | Intel 8080 (i80) parallèle 16 bits |
| Résolution d'affichage | 480 × 320 px (RGB565) |
| Contrôleur tactile | FT5x06 (multitouch capacitif) |
| Bus tactile | I²C |
| Boutons physiques | Jusqu'à 3 (GPIO, actif bas) |
| Encodeur rotatif | Facultatif (décodeur quadrature PCNT) |
| Buzzer | Facultatif (GPIO) |
| Stockage | microSD (SPI) |

> **Remarque :** Les broches de l'encodeur et du buzzer sont protégées — si `ENCODER_A_PIN`, `ENCODER_B_PIN` ou `BUZZER_PIN` sont définis à `GPIO_NUM_NC`, l'initialisation est silencieusement ignorée. Cela rend le BSP portable entre les sous-variantes de cette famille de panneaux, sans modification du code.

---

## 2. Architecture du module

```mermaid
graph TD
    subgraph BSP["esp32s3_zx3d50ce02s_usrc_4832_bsp"]
        BI[board_init.c]
        CE[control_event.h]
        CT[control_types.c]
    end

    subgraph HW_Drivers["Pilotes des périphériques matériels"]
        ST7796I80["disp_st7796_i80\n(pilote de panneau I80)"]
        FT5X06["touch_ft5x06\n(tactile capacitif)"]
        I2C["bus_i2c\n(bus I²C)"]
        BL["disp_backlight\n(rétroéclairage PWM)"]
    end

    subgraph LVGL_Layer["LVGL (cœur 1)"]
        LV_DISP["lv_display_t"]
        LV_INDEV["lv_indev_t (pointeur)"]
        LV_TIMER["minuteur lv_tick"]
    end

    subgraph App["Firmware principal"]
        UI["ESP3DXUi / UIManager"]
        ACT["activity_manager"]
    end

    BI -->|"configure"| ST7796I80
    BI -->|"configure"| FT5X06
    BI -->|"via"| I2C
    BI -->|"facultatif"| BL
    BI -->|"crée"| LV_DISP
    BI -->|"crée"| LV_INDEV
    BI -->|"démarre"| LV_TIMER
    CT -->|"enregistre les ID après lv_init()"| LV_DISP
    BI -->|"init"| ACT
    UI -->|"get_lvgl_display()\nget_lvgl_lock()\nget_touch_indev()"| BI
```

Le BSP est le seul propriétaire de toutes les poignées matérielles (panneau, tactile, affichage LVGL, minuterie de tick). L'application principale les récupère au moyen de trois fonctions d'accès exposées par `board_init.h` :

| Accesseur | Retourne |
|---|---|
| `get_lvgl_display()` | `lv_display_t *` |
| `get_lvgl_lock()` | `_lock_t *` — garde d'exclusion mutuelle pour tous les appels à l'API LVGL |
| `get_touch_indev()` | `lv_indev_t *` (protégé par `ESP3D_TOUCH_FEATURE`) |

---

## 3. Référence des composants

### 3.1 `board_init.c` — BSP Core

**Path:** `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/board_init.c`

La source unique de vérité pour l'initialisation du matériel. Toutes les fonctions internes sont `static` ; seules `board_init()`, `board_get_name()`, `board_get_version()` et les trois accesseurs sont exportées.

#### Public API

| Symbole | Signature | Description |
|---|---|---|
| `board_init` | `esp_err_t board_init(void)` | Point d'entrée principal. Appelle chaque sous-initialiseur dans l'ordre. Retourne `ESP_OK` en cas de succès ; le premier échec interrompt l'exécution et propage le code d'erreur. |
| `board_get_name` | `const char *board_get_name(void)` | Retourne `BOARD_NAME_STR` depuis `board_config.h`. |
| `board_get_version` | `const char *board_get_version(void)` | Retourne `BOARD_VERSION_STR` depuis `board_config.h`. |
| `get_lvgl_display` | `lv_display_t *get_lvgl_display(void)` | Retourne la poignée d'affichage LVGL (NULL lorsque `ESP3D_DISPLAY_FEATURE` est désactivé). |
| `get_lvgl_lock` | `_lock_t *get_lvgl_lock(void)` | Retourne le pointeur de mutex de l'API LVGL. |
| `get_touch_indev` | `lv_indev_t *get_touch_indev(void)` | Renvoie le handle du périphérique d'entrée tactile. |

#### Fonctions internes statiques

| Symbole | Rôle |
|---|---|
| `i80_flush_ready_cb` | Callback en contexte d'ISR enregistré avec `disp_st7796_i80_configure()`. Appelé lorsque le transfert DMA I80 est terminé ; signale à LVGL via `lv_display_flush_ready()`. |
| `lvgl_flush_cb` | Callback de flush LVGL. Capture éventuellement les données de pixels dans le fichier d'instantané (`ESP3D_SNAPSHOT_FEATURE`), inverse l'ordre des octets des données RGB565 si `DISPLAY_SWAP_COLOR_FLAG` est défini, puis appelle `esp_lcd_panel_draw_bitmap()`. |
| `touch_read_cb` | Callback d'interrogation du périphérique d'entrée LVGL (période de 10 ms). Lit `touch_ft5x06_data_t`, achemine les événements de réveil via `activity_manager`, et supprime le premier toucher d'un nouveau cycle de réveil pour éviter une activation accidentelle de l'interface. |
| `increase_lvgl_tick` | Callback `esp_timer` périodique ; appelle `lv_tick_inc(LVGL_TICK_PERIOD_MS)` pour faire avancer la base de temps LVGL. |
| `init_touch_controller` | Initialise le bus I²C via `bus_i2c_init()`, puis configure le FT5x06 via `touch_ft5x06_configure()`. |
| `init_lvgl` | Configuration complète de LVGL : `lv_init()`, création de l'affichage, allocation du tampon DMA (simple ou double, selon `DISPLAY_USE_DOUBLE_BUFFER_FLAG`), callback de flush, minuterie de tick et enregistrement du périphérique d'entrée tactile. |

---

### 3.2 `control_event.h` — Type d'événement de contrôle

**Path:** `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/control_event.h`

Définit la charge utile transportée par tous les événements de contrôle LVGL personnalisés émis depuis les périphériques d'entrée physiques vers les écrans de l'interface.

```c
typedef struct {
    lv_indev_t       *indev;          // Source input device handle
    uint32_t          btn_id;         // Button / switch identifier
    lv_indev_type_t   type;           // LV_INDEV_TYPE_BUTTON / ENCODER / …
    control_family_t  family_id;      // Device family (switch, encoder, potentiometer…)
    int32_t           steps;          // Encoder delta (positive = CW)
    uint32_t          press_duration; // Duration button was held (milliseconds)
} control_event_t;
```

Cette structure est utilisée dans tout le système partout où l'état des entrées physiques doit être transmis aux écrans LVGL. Voir [UI_Framework_&_Screens](UI_Framework_and_Screens.md) pour savoir comment les écrans consomment ces événements.

---

### 3.3 `control_types.c` — Enregistrement des événements LVGL

**Chemin :** `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/control_types.c`

Enregistre auprès de LVGL des événements personnalisés propres à la carte et les expose sous forme de constantes globales `lv_event_code_t`.

| Variable globale | Description |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Déclenché lorsqu'un interrupteur/bouton physique passe à l'état enfoncé. |
| `LV_EVENT_SWITCH_RELEASED` | Déclenché lorsqu'un interrupteur/bouton physique est relâché. |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Déclenché lorsqu'une valeur de potentiomètre analogique change. |

**`control_events_init(void)`** doit être appelé **après** `lv_init()` (il est invoqué à la fin de `board_init()`). Il appelle `lv_event_register_id()` une fois par événement et stocke l'ID dynamique renvoyé.

> **Important :** Les trois ID sont initialisés à `LV_EVENT_ALL` au démarrage. Les lire avant l'exécution de `control_events_init()` produit des résultats incorrects.

---

## 4. Séquence d'initialisation

```mermaid
sequenceDiagram
    participant App as app_main / ESP3DX::begin()
    participant BI as board_init()
    participant AM as activity_manager
    participant BL as disp_backlight
    participant ST as disp_st7796_i80
    participant TC as bus_i2c + touch_ft5x06
    participant LV as LVGL
    participant CE as control_events_init()

    App->>BI: board_init()
    BI->>AM: activity_manager_init()
    AM-->>BI: ESP_OK

    BI->>BL: backlight_configure() → backlight_set(0)
    BL-->>BI: ESP_OK

    BI->>ST: disp_st7796_i80_configure(config, i80_flush_ready_cb)
    ST-->>BI: poignée de panneau prête

    BI->>TC: bus_i2c_init()
    TC-->>BI: OK
    BI->>TC: touch_ft5x06_configure()
    TC-->>BI: ESP_OK

    BI->>LV: lv_init()
    BI->>LV: lv_display_create(480, 320)
    BI->>LV: heap_caps_malloc(DMA) → buf1 [, buf2]
    BI->>LV: lv_display_set_buffers() + set_flush_cb()
    BI->>LV: esp_timer_start_periodic(lvgl_tick)
    BI->>LV: lv_indev_create(LV_INDEV_TYPE_POINTER)

    BI->>CE: control_events_init()
    CE-->>BI: ID d'événements personnalisés attribués

    BI-->>App: ESP_OK
```

Un échec à n'importe quelle étape renvoie immédiatement l'erreur — les étapes suivantes ne sont pas tentées, ce qui évite un état matériel partiel.

---

## 5. Sous-système d'affichage

```mermaid
graph LR
    LVGL_CB["lvgl_flush_cb()"] -->|"optional snapshot\nchunked write"| SNAP["g_snapshot\n(file I/O)"]
    LVGL_CB -->|"RGB565 byte-swap\n(DISPLAY_SWAP_COLOR_FLAG)"| SWAP["lv_draw_sw_rgb565_swap()"]
    LVGL_CB -->|"esp_lcd_panel_draw_bitmap()"| PANEL["ST7796 i80 Panel"]
    PANEL -->|"DMA complete ISR"| ISR["i80_flush_ready_cb()"]
    ISR -->|"lv_display_flush_ready()"| LVGL_CB
```

### Constantes de configuration clés (depuis `board_config.h`)

| Constante | Rôle |
|---|---|
| `DISPLAY_WIDTH_PX` / `DISPLAY_HEIGHT_PX` | Résolution logique transmise à `lv_display_create` |
| `DISP_BUF_SIZE_BYTES` | Taille d'allocation du tampon DMA par tampon |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | `1` → allouer `buf2` pour la double mise en mémoire tampon |
| `DISPLAY_SWAP_COLOR_FLAG` | `1` → appliquer un échange d'octets RGB565 en place avant l'envoi au panneau |
| `LVGL_TICK_PERIOD_MS` | Période du minuteur de tick (millisecondes) |

### Support des captures d'écran

Lorsque `ESP3D_SNAPSHOT_FEATURE` est compilé, `lvgl_flush_cb` intercepte chaque vidage et transmet les données de pixels à un fichier ouvert (`g_snapshot.file`) par blocs de 120 octets. La capture est marquée comme terminée lorsque `captured_pixels >= expected_pixels`. Les erreurs d'écriture définissent `g_snapshot.error = true` et interrompent la capture.

> La limite de 120 octets par bloc est volontairement petite afin de rester dans les budgets sûrs de pile et de tas sur l'ESP32-S3. Voir [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) pour des conseils sur la fragmentation.

---

## 6. Sous-système tactile

```mermaid
graph TD
    TCB["touch_read_cb()\n[minuteur LVGL, 10 ms]"]
    FT["touch_ft5x06_read()"]
    ACT["activity_process_event()"]
    LV_DATA["lv_indev_data_t\n→ LVGL"]

    TCB --> FT
    FT -->|"touch_ft5x06_data_t"| TCB
    TCB --> ACT
    ACT --> WAKE{Premier toucher\ndu cycle de réveil ?}
    WAKE -->|"Oui → supprimer"| LV_DATA
    WAKE -->|"Non → transmettre les coordonnées"| LV_DATA
```

### Logique de suppression du réveil

Le callback tactile maintient deux drapeaux `static bool` :

| Drapeau | Rôle |
|---|---|
| `last_pressed_state` | Indique si un doigt était appuyé lors du sondage précédent |
| `touch_consumed_for_wakeup` | Défini lorsque la première pression d'un nouveau cycle de réveil est consommée par `activity_process_event()` |

Un événement tactile qui réveille l'affichage n'est **pas** transmis à LVGL — seul un maintien continu ultérieur ou une nouvelle pression après relâchement est transmis. Cela évite une activation accidentelle de l'interface lorsque l'utilisateur se contente de réveiller l'écran.

### Tactile de l'application d'usine

L'application d'usine utilise sa propre paire légère `touch_init()` / `touch_read()` (`Factory/main/touch.c`) qui convertit linéairement les coordonnées brutes FT5x06 en dimensions d'écran, sans la logique de réveil :

```c
pt.x = raw_x * SCREEN_WIDTH  / touch_ft5x06_get_x_max();
pt.y = raw_y * SCREEN_HEIGHT / touch_ft5x06_get_y_max();
```

---

## 7. Intégration de LVGL

```mermaid
graph TB
    subgraph Core1["FreeRTOS cœur 1 - Tâche LVGL"]
        TICK["ISR esp_timer\nincrease_lvgl_tick()"]
        FLUSH["vidage lv_display\nlvgl_flush_cb()"]
        INPUT["interrogation lv_indev 10 ms\ntouch_read_cb()"]
        LOCK["_lock_t lvgl_api_lock"]
    end

    TICK -->|"lv_tick_inc()"| LV["moteur LVGL"]
    FLUSH --> LV
    INPUT --> LV
    LOCK -.->|"protège tous les appels lv_*\nde l'application principale"| LV
```

### Stratégie de tampons

| Mode | Condition | Description |
|---|---|---|
| **Tampon unique** | `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0` | Un seul tampon DMA ; LVGL attend la fin du vidage avant de rendre la trame suivante |
| **Double tampon** | `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 1` | Deux tampons DMA ; LVGL peut rendre dans `buf2` pendant que `buf1` est en cours de transfert |

Les deux tampons sont alloués depuis le tas `MALLOC_CAP_DMA`. Un échec d'allocation renvoie immédiatement `ESP_ERR_NO_MEM` et interrompt `board_init`.

### Sécurité du thread LVGL

Tout code externe à la tâche LVGL qui appelle des API `lv_*` doit d'abord acquérir `lvgl_api_lock`. La tâche principale de l'interface (`tft_ui_task`) détient ce verrou autour de chaque appel à `lv_timer_handler()`. Voir [UI_Framework_&_Screens](UI_Framework_and_Screens.md) pour l'architecture des tâches.

> ⚠️ **LVGL s'exécute exclusivement sur le Core 1.** N'appelez jamais les fonctions `lv_*` depuis des tâches du Core 0 sans d'abord acquérir le verrou.

---

## 8. Système d'événements de contrôle

Le BSP enregistre trois événements LVGL personnalisés pour les périphériques physiques qui n'ont pas de type d'entrée LVGL natif :

```mermaid
graph LR
    subgraph Physical["Entrées physiques"]
        SW["Interrupteur à bascule"]
        POT["Potentiomètre (ADC)"]
    end
    subgraph Events["Événements LVGL personnalisés"]
        EVT_SP["LV_EVENT_SWITCH_PRESSED"]
        EVT_SR["LV_EVENT_SWITCH_RELEASED"]
        EVT_POT["LV_EVENT_POTENTIOMETER_CHANGED"]
    end
    subgraph Payload["charge utile de control_event_t"]
        CE["family_id · btn_id\nsteps · press_duration"]
    end

    SW -->|"callback du pilote BSP"| EVT_SP
    SW -->|"callback du pilote BSP"| EVT_SR
    POT -->|"callback du pilote BSP"| EVT_POT
    EVT_SP --> CE
    EVT_SR --> CE
    EVT_POT --> CE
```

`control_event_t.family_id` (type `control_family_t`) permet aux écrans de l'interface de router les événements vers le gestionnaire approprié sans inspecter le pointeur `indev` brut. Les écrans CNC — jog, statut, sonde — s'abonnent à ces événements pour réagir aux commandes physiques sans sondage. Voir [UI_Framework_&_Screens](UI_Framework_and_Screens.md).

> **Note sur le potentiomètre :** `LV_EVENT_POTENTIOMETER_CHANGED` est enregistré par ce BSP, que le matériel soit présent ou non. La lecture ADC réelle et la transmission des événements dépendent de crochets de pilote facultatifs, spécifiques à la carte.

---

## 9. Application d'usine

L'application d'usine associée se trouve dans `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/` et constitue un **projet ESP-IDF autonome** — elle n'est pas liée au firmware principal. Elle fournit des moyens de validation matérielle au premier démarrage et de mise à jour du firmware.

```mermaid
graph TD
    FM["app_main() - Factory"]

    subgraph Display["Display (ST7796 i80 - direct, no LVGL)"]
        GFX["gfx.c\ngfx_init · gfx_flush\ngfx_draw_char · gfx_draw_string\ngfx_snapshot_begin/end"]
        ST_I80["st7796_i80.c\nst7796_i80_flush_ready_cb\n(ISR semaphore)"]
        GFX --> ST_I80
    end

    subgraph Input["Input Peripherals"]
        TCH["touch.c - FT5x06 (I²C, linear coords)"]
        BTN["buttons.c - 3× GPIO active-LOW"]
        ENC["encoder.c - PCNT quadrature"]
        BUZ["buzzer.c - GPIO beep"]
    end

    subgraph Storage["Storage"]
        SD["sdcard.c - SPI mount / unmount"]
    end

    subgraph Actions["Menu Actions"]
        BOOT["action_boot_partition\n→ select OTA slot"]
        UPD["action_sd_update\n→ flash firmware from SD"]
        RES["action_sd_update_res\n→ flash ui_resources from SD"]
        SNAP["snapshot_take\n→ capture screen to SD"]
    end

    subgraph Tools["Host-side Python Tools"]
        FA["flash_all.py"]
        FF["flash_factory.py"]
        GF["generate_font/generate_font.py"]
        RP["raw2png/snap2png.py"]
    end

    FM --> Display
    FM --> Input
    FM --> Storage
    FM --> Actions
```

### Conception de l'ISR d'affichage usine

Le chemin de vidage de l'affichage usine utilise un sémaphore binaire au lieu de la chaîne de callbacks LVGL. `st7796_i80_flush_ready_cb` est `IRAM_ATTR` et cède la main à une tâche de priorité supérieure si celle-ci a été débloquée :

```c
static void IRAM_ATTR st7796_i80_flush_ready_cb(void)
{
    BaseType_t xHigherPriorityTaskWoken = pdFALSE;
    xSemaphoreGiveFromISR(s_flush_done_sem, &xHigherPriorityTaskWoken);
    portYIELD_FROM_ISR(xHigherPriorityTaskWoken);
}
```

C'est plus simple que le chemin LVGL, car l'application d'usine n'a pas de planificateur de tâches LVGL avec lequel se coordonner.

### Notes matérielles sur les entrées

| Périphérique | Garde d'initialisation |
|---|---|
| Boutons | `pin_mask == 0` → ignorer la configuration GPIO (aucune broche définie en `GPIO_NUM_NC`) |
| Encodeur | `!GPIO_IS_VALID_GPIO(ENCODER_A_PIN \|\| ENCODER_B_PIN)` → ignorer la configuration PCNT |
| Buzzer | `!GPIO_IS_VALID_GPIO(BUZZER_PIN)` → ignorer la configuration GPIO |

L'encodeur utilise le pilote PCNT (Pulse Counter) de l'ESP-IDF en mode quadrature avec un filtre anti-rebond de 1000 ns, conformément à la configuration du firmware principal.

---

## 10. Système de build et variantes

```mermaid
graph TD
    BM["build_scripts/build_one.py\nmain()"] --> CV["common.py\ncheck_variant()"]
    BM --> BV["common.py\nbuild_variant()"]
    BV -->|"arguments cmake depuis"| VA["variants.py\nmake_variant_args(*on_flags)"]
    BV -->|"génère"| RES["partition ui_resources"]
    BV -->|"exécute"| CMAKE["idf.py cmake build"]
    BV -->|"paquetise"| KIT["ui_resources_kit/"]
    BV -->|"produit"| FMAP["carte flash JSON + artefacts"]
```

### Scripts de compilation

| Fichier | Fonction clé | Description |
|---|---|---|
| `build_scripts/build_one.py` | `main()` | Point d'entrée CLI ; analyse l'option `--clean` et transmet l'exécution à `build_variant()` |
| `build_scripts/common.py` | `build_variant()` | Orchestre l'ensemble du pipeline : nettoyage → génération des ressources → cmake → rapport de taille → packaging des artefacts |
| `build_scripts/common.py` | `check_variant()` | Valide le nom de variante demandé par rapport aux variantes connues |
| `build_scripts/variants.py` | `make_variant_args()` | Part de `DEFAULT_OFF_CMAKE_ARGS` (toutes les fonctionnalités désactivées) et n'active que les drapeaux passés en arguments |

### Modèle de variante

```python
# variants.py — shared pattern across all boards
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()   # baseline: all features disabled
    for flag in on_flags:
        args.extend(["-D", flag])           # selectively enable per-variant
    return args
```

Chaque variante nommée correspond à une combinaison spécifique d'options `CMAKE_OPTION` (type de transport, fonctionnalités de l'interface, cible firmware CNC). Les sorties de compilation se trouvent dans un sous-répertoire `build/<variant_name>/` propre à chaque variante. Voir [esp32s3_zx3d50ce02s_usrc_4832_build_scripts](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md) pour la liste complète des variantes.

---

## 11. Dépendances

```mermaid
graph TD
    BSP["esp32s3_zx3d50ce02s_usrc_4832_bsp"]

    BSP --> ST7796_I80["hardware/drivers_video_i80/disp_st7796_i80\ninitialisation du panneau · draw_bitmap · notify_flush_ready"]
    BSP --> FT5X06["hardware/common/drivers/touch_ft5x06\ntouch_ft5x06_configure · touch_ft5x06_read"]
    BSP --> I2C["hardware/common/drivers/bus_i2c\nbus_i2c_init"]
    BSP --> BL["hardware/common/drivers/disp_backlight\nbacklight_configure · backlight_set"]
    BSP --> ACT_MGR["components/esp3d_activity_manager\nactivity_manager_init · activity_process_event"]
    BSP --> SNAP_H["main/display/esp3d_snapshot.h\ng_snapshot (extern, facultatif)"]
    BSP --> LOG["components/esp3d_log\nesp3d_log · esp3d_log_e"]
    BSP --> LVGL["bibliothèque LVGL\nlv_init · lv_display_create · lv_indev_*"]
    BSP --> ESP_IDF["ESP-IDF\nesp_timer · esp_lcd · driver/gpio · heap_caps"]
```

### Détail des dépendances aux pilotes de périphériques

| Pilote | Utilisé par | Rôle |
|---|---|---|
| `disp_st7796_i80` | `board_init`, `init_lvgl` | Configuration du panneau I80 et récupération de `esp_lcd_panel_handle_t` |
| `touch_ft5x06` | `init_touch_controller`, `touch_read_cb` | Lecture tactile capacitive sur I²C |
| `bus_i2c` | `init_touch_controller` | Initialisation du bus I²C partagé |
| `disp_backlight` | `board_init` | Rétroéclairage contrôlé par PWM (activé par `ESP3D_BRIGHTNESS_CONTROL_FEATURE`) |
| `activity_manager` | `board_init`, `touch_read_cb` | Gestion de la mise en veille de l'écran et des événements de réveil |

Voir [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) pour la documentation complète de l'API des pilotes.

---

## 12. Modules liés

| Module | Relation |
|---|---|
| [Board_Support_Packages](Board_Support_Packages.md) | Collection parente ; définit le motif BSP commun partagé par toutes les cartes |
| [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) | Fournit tous les pilotes matériels de bas niveau utilisés par ce BSP |
| [UI_Framework_&_Screens](UI_Framework_and_Screens.md) | Utilise `get_lvgl_display()`, `get_lvgl_lock()`, `get_touch_indev()` et les événements LVGL personnalisés |
| [Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md) | `esp3d_log`, `ESP3DX::begin()` qui appelle `board_init()`, composant activity manager |
| [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) | Cousin architectural le plus proche — utilise aussi un ST7796 en i80 avec le même schéma d'ISR `i80_flush_ready_cb` |
| [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) | Application d'usine autonome compagnon pour cette carte |
| [esp32s3_zx3d50ce02s_usrc_4832_build_scripts](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md) | Automatisation de la compilation pour toutes les variantes de firmware de cette carte |

---

## a14 : `lv_conf.h` pour LVGL 9.6

`components/bsp/lv_conf.h` a été regénéré à partir du modèle LVGL 9.6.0 (`Configuration file for v9.6.0`), et les fichiers sdkconfig définissent `CONFIG_LV_CONF_SKIP=n` afin que ce fichier soit réellement utilisé (voir [Board_Support_Packages.md](Board_Support_Packages.md)). Les valeurs du projet sont conservées (`LV_MEM_SIZE` 48 KB, positions des moniteurs), `LV_USE_COLOR_FILTER` vaut 0 (les filtres de couleur ne sont pas utilisés : le retour visuel enfoncé est un style local plus sombre, voir [ui_components.md](ui_components.md)). `LV_COLOR_DEPTH` n'est plus défini dans le fichier : LVGL prend `CONFIG_LV_COLOR_DEPTH`, ou 16 par défaut.
