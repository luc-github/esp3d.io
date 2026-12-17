---
title: "Initialisation de la carte BSP — Sous-système LVGL"
---

# Initialisation de la carte BSP — Sous-système LVGL

Ce document couvre la **couche d'initialisation LVGL** du Board Support Package (BSP). Il décrit comment chaque carte prise en charge démarre la bibliothèque graphique LVGL : allocation du frame-buffer, configuration du timer de tick, câblage du flush d'affichage et enregistrement des périphériques d'entrée. Il s'agit d'un sous-module de [`bsp_board_initialization.md`](bsp_board_initialization.md).

---

## Table des matières

1. [Objectif](#1-objectif)
2. [Position dans la hiérarchie du BSP](#2-position-dans-la-hiérarchie-du-bsp)
3. [Cartes prises en charge](#3-cartes-prises-en-charge)
4. [Fonctions principales](#4-fonctions-principales)
   - [`init_lvgl()`](#41-init_lvgl)
   - [`increase_lvgl_tick()`](#42-increase_lvgl_tick)
5. [Flux d'initialisation de LVGL](#5-flux-dinitialisation-de-lvgl)
6. [Variantes d'interface d'affichage](#6-variantes-dinterface-daffichage)
   - [Panneaux SPI](#61-panneaux-spi)
   - [Panneaux Intel 8080 (i80)](#62-panneaux-intel-8080-i80)
   - [Panneaux RGB parallèles](#63-panneaux-rgb-parallèles)
7. [Stratégie d'allocation du frame-buffer](#7-stratégie-dallocation-du-frame-buffer)
8. [Timer de tick](#8-timer-de-tick)
9. [Enregistrement des périphériques d'entrée](#9-enregistrement-des-périphériques-dentrée)
10. [Intégration avec l'Activity Manager](#10-intégration-avec-lactivity-manager)
11. [Intégration de la fonctionnalité Snapshot](#11-intégration-de-la-fonctionnalité-snapshot)
12. [Accesseurs exportés](#12-accesseurs-exportés)
13. [Intégration avec la boucle de tâche LVGL](#13-intégration-avec-la-boucle-de-la-tâche-lvgl)
14. [Matrice de comparaison des cartes](#14-matrice-de-comparaison-des-cartes)
15. [Concurrence et sécurité des threads](#15-concurrence-et-sécurité-des-threads)
16. [Modules associés](#16-modules-associés)

---

## 1. Objectif

Le module `bsp_board_initialization_lvgl` a une seule responsabilité : amener LVGL dans un **état prêt à rendre** après l'initialisation du matériel d'affichage physique. Concrètement, il :

- appelle `lv_init()` pour initialiser la bibliothèque LVGL ;
- crée l'objet logique LVGL `lv_display_t` et le relie à la poignée du panneau matériel ;
- alloue les buffers de dessin dans la région mémoire la plus appropriée (IRAM/PSRAM capable de DMA ou SPIRAM) et configure le pipeline de rendu partiel de LVGL ;
- installe un `esp_timer` périodique qui appelle `lv_tick_inc()` pour faire avancer l'horloge interne en millisecondes de LVGL ;
- câble le mécanisme de fin de flush approprié à la carte (callback SPI, callback ISR i80 ou sémaphore VSYNC RGB) afin que `lv_display_flush_ready()` de LVGL soit appelé au bon moment ;
- enregistre tous les périphériques d'entrée logiques (`lv_indev_t`) — tactile, boutons, encodeur, interrupteur et potentiomètre — selon les drapeaux de fonctionnalités de la carte.

Il ne possède **pas** le pilote du matériel d'affichage (traité par la section display de [`bsp_board_initialization.md`](bsp_board_initialization.md)) ni le pilote du contrôleur tactile. Ces couches s'exécutent d'abord; `init_lvgl()` consomme les poignées déjà initialisées.

---

## 2. Position dans la hiérarchie du BSP

```mermaid
graph TD
    HAL["Couche d'abstraction matérielle (BSP)"]
    BI["bsp_board_initialization"]
    LVGL["bsp_board_initialization_lvgl ← module actuel"]
    DISP["bsp_board_initialization_display"]
    TOUCH["bsp_board_initialization_touch"]
    INPUTS["bsp_board_initialization_inputs"]
    CTRL["bsp_control_events"]
    DRV_SPI["display_drivers_spi"]
    DRV_I80["display_drivers_i80"]
    DRV_RGB["display_drivers_rgb"]
    TC["bsp_touch_controllers"]

    HAL --> BI
    BI --> LVGL
    BI --> DISP
    BI --> TOUCH
    BI --> INPUTS
    BI --> CTRL
    DISP --> DRV_SPI
    DISP --> DRV_I80
    DISP --> DRV_RGB
    TOUCH --> TC

    style LVGL fill:#4a90d9,color:#fff,stroke:#2c5f8a
```

`board_init()` (dans [`bsp_board_initialization.md`](bsp_board_initialization.md)) orchestre l'ordre des appels :

```
activity_manager_init()
→ backlight_configure()          [optional, ESP3D_BRIGHTNESS_CONTROL_FEATURE]
→ <display driver configure>     (display driver layer)
→ init_touch_controller()        (touch layer)
→ init_lvgl()                    ← THIS MODULE
→ control_events_init()          (control events layer)
→ backlight_set(default level)   [optional]
```

`init_lvgl()` doit s'exécuter **après** l'initialisation du pilote d'affichage et du contrôleur tactile, car il interroge leurs poignées.

---

## 3. Cartes prises en charge

| ID de carte | Pilote d'affichage | Interface | CIR tactile | Entrées supplémentaires |
|---|---|---|---|---|
| `esp32s3_8048s070c` | EK9716 | RGB parallèle | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ST7796 | SPI | GT911 | — |
| `esp32s3_hmi43v3` | RM68120 | Intel 8080 | FT5x06 | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 i80 | Intel 8080 | FT5x06 | — |
| `pibot_pendant_v1_0` | ILI9341 | SPI | FT6336U | Boutons (3), Encodeur, Interrupteur (4 positions), Potentiomètre |

---

## 4. Fonctions principales

### 4.1 `init_lvgl()`

**Signature :** `static esp_err_t init_lvgl(void)`  
**Portée :** `static` — interne au `board_init.c` de chaque carte.

Cette fonction exécute la séquence complète de configuration de LVGL. Elle est appelée une seule fois lors de `board_init()` et renvoie `ESP_OK` en cas de succès ou un code `esp_err_t` précis en cas d'échec. Tout échec est fatal : `board_init()` propage l'erreur et le firmware ne démarre pas.

**Responsabilités :**

| Étape | API LVGL / ESP-IDF | Notes |
|---|---|---|
| 1. Init de la bibliothèque | `lv_init()` | Doit être le premier appel LVGL |
| 2. Obtenir la poignée du panneau | Getter spécifique à la carte | p. ex. `ili9341_spi_get_panel_handle()` |
| 3. Créer l'affichage | `lv_display_create(W, H)` | Objet d'affichage logique |
| 4. Allouer le(s) buffer(s) | `heap_caps_malloc()` | DMA ou SPIRAM selon la carte |
| 5. Configurer les buffers | `lv_display_set_buffers()` | Mode de rendu partiel |
| 6. Définir le format de couleur | `lv_display_set_color_format()` | Toujours `LV_COLOR_FORMAT_RGB565` |
| 7. Définir le callback de flush | `lv_display_set_flush_cb()` | Pointe vers `lvgl_flush_cb` |
| 8. Créer le timer de tick | `esp_timer_create()` + `esp_timer_start_periodic()` | Déclenché toutes les `LVGL_TICK_PERIOD_MS` ms |
| 9. Enregistrer le mécanisme de fin de flush | Spécifique à l'interface | Callback SPI / ISR i80 / sémaphore VSYNC RGB |
| 10. Enregistrer les périphériques d'entrée | `lv_indev_create()` par périphérique | Tactile toujours présent si `ESP3D_TOUCH_FEATURE` |

### 4.2 `increase_lvgl_tick()`

**Signature :** `static void increase_lvgl_tick(void *arg)`  
**Appelée par :** le callback périodique de `esp_timer` — s'exécute dans une tâche de timer de haute priorité, **et non** dans la tâche LVGL.

```c
static void increase_lvgl_tick(void *arg)
{
    lv_tick_inc(LVGL_TICK_PERIOD_MS);
}
```

C'est la fonction la plus simple du module. Elle fait avancer le compteur monotone en millisecondes de LVGL. LVGL l'utilise en interne pour les animations, le rebond et la planification des timers. La période du timer (`LVGL_TICK_PERIOD_MS`) est définie dans `tasks_def.h` et vaut généralement **5 ms**.

> ⚠️ **Contrainte critique :** `lv_tick_inc()` est la seule API LVGL dont l'appel est sûr depuis l'extérieur de la tâche LVGL. Tous les autres appels LVGL exigent de détenir `lvgl_api_lock`. Cette fonction ne prend volontairement pas le verrou.

---

## 5. Flux d'initialisation de LVGL

```mermaid
flowchart TD
    START([board_init est appelé]) --> ACT[activity_manager_init]
    ACT --> BL[backlight_configure\ndéfinir la luminosité à 0]
    BL --> DRVCFG[Configuration du pilote d'affichage\np. ex. ili9341_spi_configure]
    DRVCFG --> TCH[init_touch_controller]
    TCH --> INIT_LVGL

    subgraph INIT_LVGL["init_lvgl()"]
        direction TB
        LI[lv_init]
        LI --> PH[Obtenir le handle du panneau\nà partir du pilote d'affichage]
        PH --> CD[lv_display_create W x H pixels]
        CD --> ALLOC

        subgraph ALLOC["Allocation des tampons"]
            direction LR
            SB[Tampon unique\nheap_caps_malloc buf1]
            DB[Double tampon\nheap_caps_malloc buf1 et buf2]
            SB -.->|DISPLAY_USE_DOUBLE_BUFFER_FLAG| DB
        end

        ALLOC --> SBF[lv_display_set_buffers\nmode de rendu PARTIAL]
        SBF --> SCF[lv_display_set_color_format RGB565]
        SCF --> SFC[lv_display_set_flush_cb lvgl_flush_cb]
        SFC --> TIMER[esp_timer_create puis start\nincrease_lvgl_tick toutes les N ms]
        TIMER --> FLUSH_DONE

        subgraph FLUSH_DONE["Mécanisme Flush-Done"]
            direction TB
            SPI_CB["SPI : enregistrer on_color_trans_done\n→ notify_lvgl_flush_ready"]
            I80_CB["i80 : enregistrer i80_flush_ready_cb\n→ lv_display_flush_ready"]
            RGB_SEM["RGB : enregistrer on_vsync\n→ paire de sémaphores VSYNC"]
        end

        FLUSH_DONE --> INDEV[Enregistrer lv_indev_t\ntactile / boutons / encodeur / interrupteur / potentiomètre]
        INDEV --> DONE([retour ESP_OK])
    end

    INIT_LVGL --> CEI[control_events_init]
    CEI --> BL2[backlight_set au niveau par défaut]
    BL2 --> FINISH([board_init terminé])
```

---

## 6. Variantes d'interface d'affichage

Les trois types de bus d'affichage sont gérés à l'intérieur de `init_lvgl()`, mais la signalisation de fin de flush diffère sensiblement.

### 6.1 Panneaux SPI

**Cartes :** `esp32s3_bzm_tft35_gt911` (ST7796), `pibot_pendant_v1_0` (ILI9341)

Pour SPI, la couche `esp_lcd` d'ESP-IDF fournit un callback `on_color_trans_done` déclenché depuis l'ISR SPI lorsqu'un transfert DMA se termine.

```mermaid
sequenceDiagram
    participant LVGL as Tâche LVGL
    participant FCB as lvgl_flush_cb
    participant HW as Matériel SPI DMA
    participant ISR as on_color_trans_done ISR
    participant NLF as notify_lvgl_flush_ready

    LVGL->>FCB: lv_timer_handler déclenche le vidage
    FCB->>HW: esp_lcd_panel_draw_bitmap()
    Note over HW: Transfert DMA en cours
    HW-->>ISR: Interruption de fin de transfert
    ISR->>NLF: le callback est déclenché
    NLF->>LVGL: lv_display_flush_ready(disp)
    Note over LVGL: Le cycle de rendu suivant peut commencer
```

Le callback est enregistré dans `init_lvgl()` :

```c
const esp_lcd_panel_io_callbacks_t cbs = {
    .on_color_trans_done = notify_lvgl_flush_ready,
};
esp_lcd_panel_io_register_event_callbacks(io_handle, &cbs, lvgl_display);
```

Le callback lui-même est minimal — il se contente de transmettre la notification de flush prêt à LVGL en utilisant la poignée d'affichage passée comme `user_ctx` :

```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx)
{
    lv_display_t *disp = (lv_display_t *)user_ctx;
    lv_display_flush_ready(disp);
    return false;
}
```

### 6.2 Panneaux Intel 8080 (i80)

**Cartes :** `esp32s3_hmi43v3` (RM68120), `esp32s3_zx3d50ce02s_usrc_4832` (ST7796 i80)

Le pilote de bus i80 notifie le BSP par l'intermédiaire d'un pointeur de callback void direct (et non un `esp_lcd_panel_io_callbacks_t`), que le BSP enregistre lorsqu'il configure le pilote d'affichage. Le module du pilote d'affichage appelle `i80_flush_ready_cb()` depuis son contexte ISR.

```mermaid
sequenceDiagram
    participant LVGL as Tâche LVGL
    participant FCB as lvgl_flush_cb
    participant DRV as Pilote d’affichage i80
    participant ISR as ISR de fin de DMA
    participant CB as i80_flush_ready_cb

    LVGL->>FCB: lv_timer_handler déclenche le vidage
    FCB->>DRV: esp_lcd_panel_draw_bitmap()
    Note over DRV: Transfert DMA i80
    DRV-->>ISR: Transfert terminé
    ISR->>CB: i80_flush_ready_cb()
    CB->>LVGL: lv_display_flush_ready(lvgl_display)
```

Le callback utilise directement le pointeur statique `lvgl_display` de niveau module (il n'a pas de `user_ctx`) :

```c
static void i80_flush_ready_cb(void)
{
    lv_display_flush_ready(lvgl_display);
}
```

> C'est pourquoi `lvgl_display` doit être initialisé avant que le pilote d'affichage n'effectue des transferts. En pratique, `i80_flush_ready_cb` ne se déclenche qu'après que `init_lvgl()` a défini `lvgl_display`.

### 6.3 Panneaux RGB parallèles

**Carte :** `esp32s3_8048s070c` (EK9716)

Les panneaux RGB diffusent en continu les données de pixels depuis un unique frame-buffer partagé. LVGL écrit les tuiles rendues dans ce buffer pendant que le panneau scanne activement — sans synchronisation, cela provoque un déchirement visible. La solution est une **paire de sémaphores VSYNC** :

| Sémaphore | Direction | Signification |
|---|---|---|
| `sem_gui_ready` | LVGL → ISR | LVGL signale qu'il a terminé l'écriture de la tuile |
| `sem_vsync_end` | ISR → LVGL | L'ISR signale que la période de blanking VSYNC est arrivée |

```mermaid
sequenceDiagram
    participant LVGL as Tâche LVGL (cœur 1)
    participant FCB as lvgl_flush_cb
    participant PANEL as Panneau RGB DMA
    participant ISR as disp_on_vsync_event (ISR)

    Note over PANEL: Balayage continu du tampon d'image
    LVGL->>FCB: Dalle de rendu prête, vidange déclenchée
    FCB->>FCB: Facultatif : lv_draw_sw_rgb565_swap
    FCB->>sem_gui_ready: xSemaphoreGive (dalle prête)
    ISR-->>sem_gui_ready: xSemaphoreTakeFromISR (attend la dalle)
    Note over ISR: L'intervalle de blanking VSYNC commence
    ISR->>sem_vsync_end: xSemaphoreGiveFromISR
    FCB->>sem_vsync_end: xSemaphoreTake (bloque jusqu'au VSYNC)
    FCB->>PANEL: esp_lcd_panel_draw_bitmap (fenêtre sûre)
    FCB->>LVGL: lv_display_flush_ready
```

Les deux sémaphores sont créés comme sémaphores binaires dans `init_lvgl()` :

```c
sem_vsync_end = xSemaphoreCreateBinary();
sem_gui_ready = xSemaphoreCreateBinary();
```

Le callback VSYNC est enregistré sur le panneau RGB :

```c
esp_lcd_rgb_panel_event_callbacks_t cbs = {
    .on_vsync = disp_on_vsync_event,
};
esp_lcd_rgb_panel_register_event_callbacks(disp_panel, &cbs, NULL);
```

> ⚠️ **Note mémoire :** Sur `esp32s3_8048s070c`, les tampons de dessin sont alloués depuis la **SPIRAM** (`MALLOC_CAP_SPIRAM`) car le grand framebuffer RGB épuise l'IRAM capable de DMA. Toutes les autres cartes utilisent `MALLOC_CAP_DMA`.

---

## 7. Stratégie d'allocation du frame-buffer

LVGL fonctionne en **mode de rendu partiel** (`LV_DISPLAY_RENDER_MODE_PARTIAL`). Il rend un tuileau rectangulaire à la fois dans le tampon de dessin, puis le vide vers le matériel. Le dimensionnement des tampons fait donc un compromis entre l'occupation mémoire et la fréquence de vidange.

```mermaid
graph LR
    subgraph "Calcul de la taille du tampon"
        direction TB
        W["DISPLAY_WIDTH_PX"]
        L["DISPLAY_BUFFER_LINES_NB\nou DISP_BUF_SIZE_BYTES"]
        C["sizeof(lv_color16_t) = 2 octets"]
        W --> SIZE["draw_buf_size\n= W x Lignes x 2"]
        L --> SIZE
        C --> SIZE
    end

    subgraph "Sélection de la région mémoire"
        direction TB
        DMA["MALLOC_CAP_DMA\nCartes SPI et i80"]
        PSRAM["MALLOC_CAP_SPIRAM\nCarte RGB : 8048s070c uniquement"]
    end

    subgraph "Nombre de tampons"
        direction TB
        SINGLE["Tampon unique\nbuf2 = NULL"]
        DOUBLE["Double tampon\nDISPLAY_USE_DOUBLE_BUFFER_FLAG"]
    end

    SIZE --> DMA
    SIZE --> PSRAM
    DMA --> SINGLE
    DMA --> DOUBLE
    PSRAM --> SINGLE
    PSRAM --> DOUBLE
```

Le **double buffering** (`DISPLAY_USE_DOUBLE_BUFFER_FLAG`) permet à LVGL de rendre dans un tampon pendant que le DMA transfère l'autre, ce qui améliore le débit au prix d'un doublement de la consommation mémoire des tampons de dessin.

Tous les échecs d'allocation sont vérifiés et journalisés :

```c
lvgl_buf1 = heap_caps_malloc(draw_buf_size, MALLOC_CAP_DMA);
if (!lvgl_buf1) {
    esp3d_log_e("Failed to allocate draw buffer 1");
    return ESP_ERR_NO_MEM;
}
```

Si l'allocation du second tampon échoue lorsque le double buffering est activé, `lvgl_buf1` est libéré avant le retour afin d'éviter une fuite mémoire.

---

## 8. Timer de tick

LVGL a besoin d'un compteur de millisecondes croissant de manière monotone pour faire fonctionner les timers, les animations et le rebond des entrées.

```mermaid
sequenceDiagram
    participant ET as esp_timer (tâche de haute priorité)
    participant TK as increase_lvgl_tick
    participant LV as internes de LVGL
    participant UIT as tft_ui_task
    participant LH as lv_timer_handler

    loop Chaque LVGL_TICK_PERIOD_MS (typiquement 5 ms)
        ET->>TK: déclenche le callback
        TK->>LV: lv_tick_inc(LVGL_TICK_PERIOD_MS)
    end

    loop Boucle de la tâche UI (délai adaptatif ~5-100 ms)
        UIT->>LH: lv_timer_handler()
        LH->>LV: vérifie via lv_tick_get() les timers arrivés à échéance
        LH-->>UIT: retourne les ms avant le prochain timer à échéance
    end
```

Le timer est créé et démarré une seule fois dans `init_lvgl()` :

```c
const esp_timer_create_args_t lvgl_tick_timer_args = {
    .callback = &increase_lvgl_tick,
    .name     = "lvgl_tick"
};
esp_timer_create(&lvgl_tick_timer_args, &lvgl_tick_timer);
esp_timer_start_periodic(lvgl_tick_timer, LVGL_TICK_PERIOD_MS * 1000); // period in µs
```

`LVGL_TICK_PERIOD_MS` est défini dans `tasks_def.h`. L'`esp_timer` se déclenche depuis une tâche FreeRTOS dédiée à haute priorité, indépendamment de la tâche LVGL. Cela garantit que l'horloge de LVGL avance même lorsque `lv_timer_handler()` est retardé.

---

## 9. Enregistrement des périphériques d'entrée

Les périphériques d'entrée sont enregistrés à la fin de `init_lvgl()`. Chaque périphérique d'entrée LVGL (`lv_indev_t`) est créé, son type et son callback de lecture sont définis, puis il est lié à l'affichage logique.

```mermaid
graph TD
    INIT[init_lvgl end]

    subgraph "Toutes les cartes avec ESP3D_TOUCH_FEATURE"
        T["lv_indev_create\nlv_indev_set_type → LV_INDEV_TYPE_POINTER\nlv_indev_set_read_cb → touch_read_cb\npériode du timer de lecture = 10 ms"]
    end

    subgraph "pibot_pendant_v1_0 uniquement"
        B["LV_INDEV_TYPE_BUTTON\nbutton_read_cb\n3 points virtuels en -1,-1"]
        E["LV_INDEV_TYPE_ENCODER\nencoder_read_cb\nLimitation de vitesse adaptative"]
        SW["LV_INDEV_TYPE_BUTTON\nswitch_read_cb\n4 points virtuels en -1,-1"]
        P["LV_INDEV_TYPE_POINTER\npotentiometer_read_cb\nSeuil ADC adaptatif"]
    end

    INIT --> T
    INIT --> B
    INIT --> E
    INIT --> SW
    INIT --> P
```

**La fréquence d'interrogation du tactile** est explicitement fixée à 10 ms (en remplaçant la période de rafraîchissement par défaut de LVGL) afin de ne pas manquer des cycles appui/relâchement rapides :

```c
lv_timer_set_period(lv_indev_get_read_timer(touch_indev), 10);
```

**Les périphériques de boutons et d'interrupteurs** utilisent `LV_INDEV_TYPE_BUTTON` avec des coordonnées de point virtuel `{-1, -1}` — les événements sont transmis directement à l'écran actif via `lv_obj_send_event()`, en contournant le mécanisme de détection de collision de LVGL. Les implémentations des callbacks de lecture se trouvent dans [`bsp_board_initialization_inputs.md`](bsp_board_initialization_inputs.md).

**L'encodeur** utilise un modèle de vitesse adaptatif : l'intervalle entre deux événements est mesuré puis comparé à trois seuils de vitesse (`ENCODER_SPEED_THRESHOLD_SLOW/NORMAL/FAST_MS`), ce qui sélectionne des intervalles minimaux de 80 / 40 / 20 / 10 ms. Un maximum de 5 événements est transmis par appel du callback de lecture afin d'éviter de surcharger LVGL.

**Le potentiomètre** utilise un seuil ADC adaptatif : un seuil plus élevé (`POT_WAKE_THRESHOLD_MAPPED`) est appliqué après une période d'inactivité configurable (`POT_INACTIVITY_THRESHOLD_MS`) afin de supprimer les oscillations de bruit de l'ADC lorsque le bouton n'est pas tourné. La détection de changement de direction réduit le seuil pendant l'utilisation active, pour une réponse rapide.

---

## 10. Intégration avec l'activity manager

Chaque callback de lecture d'entrée s'intègre avec `activity_manager` pour mettre en œuvre un flux d'assombrissement / réveil de l'écran. Le schéma est identique pour tous les types d'entrée :

```mermaid
flowchart TD
    READ[État matériel brut lu]
    TRANSITION{Transition\nd'état détectée ?}
    PROCESS[activity_process_event]
    WAKEUP{Retourne false ?\nLe système était en veille}
    CONSUME[Consommer l'événement\ndata.state = RELEASED\nDéfinir consumed_for_wakeup = true]
    NORMAL[Rapporter l'événement normalement\ndata.state = PRESSED ou KEY]
    RELEASE_CHECK{Relâchement d'un appui\nconsommé ?}
    IGNORE[Ignorer le relâchement\nEffacer consumed_for_wakeup]
    REPORT_RELEASE[Rapporter le relâchement normalement\nappeler activity_process_event]
    NOOP[Rapporter uniquement l'état actuel\naucune notification d'activité]

    READ --> TRANSITION
    TRANSITION -->|Aucune transition| NOOP
    TRANSITION -->|Nouvel appui ou touche| PROCESS
    PROCESS --> WAKEUP
    WAKEUP -->|Oui - appui de réveil| CONSUME
    WAKEUP -->|Non - appui normal| NORMAL
    TRANSITION -->|Relâchement| RELEASE_CHECK
    RELEASE_CHECK -->|Oui - a été consommé| IGNORE
    RELEASE_CHECK -->|Non - relâchement normal| REPORT_RELEASE
```

L'invariant clé : **le premier toucher/appui après un réveil est consommé et n'est jamais transmis à LVGL**. Cela évite les interactions accidentelles avec l'interface lorsque l'utilisateur souhaite uniquement réveiller l'affichage. La variable statique `touch_consumed_for_wakeup` (et `button_consumed_for_wakeup[]` pour les cartes à plusieurs boutons) suit cet état d'un appel du callback de lecture à l'autre.

---

## 11. Intégration de la fonctionnalité snapshot

Lorsque `ESP3D_SNAPSHOT_FEATURE` est activé à la compilation, `lvgl_flush_cb` intercepte les données de pixels au moment de leur vidange et les écrit dans un fichier. Cela permet de capturer le contenu brut du framebuffer sans opération de lecture DMA distincte.

```mermaid
flowchart LR
    FCB[lvgl_flush_cb appelé] --> SNP{g_snapshot.ongoing ?}
    SNP -->|Non| SKIP[Poursuivre avec\nla vidange normale]
    SNP -->|Oui| MUTEX[xSemaphoreTake\ng_snapshot.mutex timeout=0]
    MUTEX -->|Non acquise| SKIP
    MUTEX -->|Acquise| WRITE[Écrire les données de pixels\npar blocs de 120 octets dans\ng_snapshot.file]
    WRITE --> CHECK{bytes_written\n== total_bytes ?}
    CHECK -->|Erreur ou ferror| ERR[Définir le drapeau d'erreur\nEffacer le drapeau ongoing]
    CHECK -->|OK| COUNT[Incrémenter captured_pixels]
    COUNT --> COMPLETE{captured_pixels\n>= expected_pixels ?}
    COMPLETE -->|Oui| DONE[Effacer le drapeau ongoing\ninstantané terminé]
    COMPLETE -->|Non| REL[xSemaphoreGive\npoursuivre la capture]
    DONE --> REL
    ERR --> REL
    REL --> SKIP
```

Le snapshot est écrit par **blocs de 120 octets** afin d'éviter de grandes allocations sur la pile dans le callback de vidange. Le mutex est pris en mode non bloquant (`timeout = 0`) pour qu'une vidange manquée ne bloque pas la tâche LVGL ; dans ce cas, le bloc est ignoré silencieusement.

Pour plus de détails sur la machine à états du snapshot (`g_snapshot`, `snapshot_state_t`), voir l'en-tête BSP du snapshot dans `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h`.

---

## 12. Accesseurs exportés

Le `board_init.c` de chaque carte expose un ensemble de fonctions C `extern` qui permettent à la couche d'interface supérieure (`ESP3DXUi`, `tft_ui_task`) d'interagir avec LVGL sans dépendre des variables statiques internes :

| Fonction | Retourne | Garde | Rôle |
|---|---|---|---|
| `get_lvgl_display()` | `lv_display_t *` | `ESP3D_DISPLAY_FEATURE` | L'objet d'affichage logique LVGL |
| `get_lvgl_lock()` | `_lock_t *` | `ESP3D_DISPLAY_FEATURE` | Verrou d'exclusion mutuelle pour tous les appels à l'API LVGL |
| `get_touch_indev()` | `lv_indev_t *` | `ESP3D_TOUCH_FEATURE` | Périphérique d'entrée tactile |
| `get_button_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_BUTTONS_FEATURE` | Périphérique d'entrée boutons (pibot uniquement) |
| `get_encoder_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_ENCODER_FEATURE` | Périphérique d'entrée encodeur (pibot uniquement) |
| `get_switch_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_SWITCH_FEATURE` | Périphérique d'entrée interrupteurs (pibot uniquement) |
| `get_potentiometer_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Périphérique d'entrée potentiomètre (pibot uniquement) |

Tous les accesseurs renvoient `NULL` lorsque `ESP3D_DISPLAY_FEATURE` est désactivé ou lorsque le drapeau de fonctionnalité correspondant n'est pas défini, ce qui permet aux appelants de vérifier la disponibilité du matériel à l'exécution.

---

## 13. Intégration avec la boucle de la tâche LVGL

Après le retour de `board_init()`, `ESP3DXUi` crée la tâche `tft_ui_task` (définie dans `main/display/esp3d_x_ui.cpp`). Cette tâche est le **seul contexte** qui appelle `lv_timer_handler()`.

```mermaid
sequenceDiagram
    participant BI as board_init()
    participant XUI as ESP3DXUi
    participant UIT as tft_ui_task (Core 1)
    participant LOCK as lvgl_api_lock
    participant LH as lv_timer_handler
    participant TICK as increase_lvgl_tick (ISR de timer)

    BI->>BI: init_lvgl() terminé
    Note over BI: LVGL prêt, timer de tick actif
    BI-->>XUI: board_init renvoie ESP_OK
    XUI->>UIT: xTaskCreatePinnedToCore (Core 1)

    loop Toutes les 5-100 ms (adaptatif)
        TICK->>TICK: lv_tick_inc(LVGL_TICK_PERIOD_MS)
        UIT->>LOCK: _lock_acquire(lvgl_lock)
        UIT->>UIT: esp3dXValues.handle()
        UIT->>LH: lv_timer_handler()
        LH-->>UIT: ms avant le prochain timer
        UIT->>LOCK: _lock_release(lvgl_lock)
        UIT->>UIT: vTaskDelay(5-100 ms borné)
    end
```

La tâche `tft_ui_task` notifie également la séquence de démarrage via `notifyFirstFrameRendered()` après le premier cycle de rendu complet, ce qui débloque toute logique de démarrage devant attendre que l'affichage soit visible.

---

## 14. Matrice de comparaison des cartes

| Propriété | `8048s070c` | `bzm_tft35_gt911` | `hmi43v3` | `zx3d50ce02s` | `pibot_pendant_v1_0` |
|---|---|---|---|---|---|
| Interface d'affichage | RGB | SPI | i80 | i80 | SPI |
| Pilote d'affichage | EK9716 | ST7796 | RM68120 | ST7796 i80 | ILI9341 |
| Mécanisme de fin de flush | Sémaphores VSYNC | Callback DMA SPI | Callback ISR i80 | Callback ISR i80 | Callback DMA SPI |
| Mémoire des buffers | SPIRAM | DMA IRAM | DMA IRAM | DMA IRAM | DMA IRAM |
| Double buffer | Configurable | Configurable | Configurable | Configurable | Configurable |
| Circuit tactile | GT911 | GT911 | FT5x06 | FT5x06 | FT6336U |
| Mise à l'échelle des coordonnées tactiles | Mise à l'échelle vers DISPLAY_W/H | Directe | Directe | Directe | Directe |
| Boutons enregistrés | — | — | — | — | 3 |
| Encodeur enregistré | — | — | — | — | ✓ |
| Interrupteur 4 positions enregistré | — | — | — | — | ✓ |
| Potentiomètre enregistré | — | — | — | — | ✓ |
| Expander IO requis | — | — | TCA9554 | — | — |
| `bsp_accessFs/releaseFs` | ✓ Limitation PCLK | — | — | — | — |

### `bsp_accessFs` / `bsp_releaseFs` (uniquement panneau RGB)

Lorsque `ESP3D_PATCH_FS_ACCESS_RELEASE` est activé sur `esp32s3_8048s070c`, les accès à la carte SD réduisent l'horloge de pixels du panneau RGB à `DISPLAY_PATCH_FS_FREQ_HZ` afin d'éviter les conflits de bus, puis la restaurent à `DISPLAY_PCLK_FREQ_HZ` lors de la libération. Un court `vTaskDelay` est appliqué après chaque transition. Ces fonctions sont appelées par la couche système de fichiers et ne font pas partie de `init_lvgl()` elle-même.

---

## 15. Concurrence et sécurité des threads

```mermaid
graph TD
    subgraph "Cœur 0"
        C0["Tâches réseau / BT / série\n(pas d'accès LVGL)"]
    end

    subgraph "Cœur 1"
        UIT["tft_ui_task\nlv_timer_handler - verrou requis\nesp3dXValues.handle - verrou requis"]
    end

    subgraph "Tâche minuterie (priorité élevée)"
        TK["increase_lvgl_tick\nlv_tick_inc - aucun verrou nécessaire\nSûr pour ISR (conception LVGL)"]
    end

    subgraph "Contexte ISR"
        ISR1["SPI on_color_trans_done\n→ lv_display_flush_ready\nAppel LVGL sûr pour ISR"]
        ISR2["i80_flush_ready_cb\n→ lv_display_flush_ready\nAppel LVGL sûr pour ISR"]
        ISR3["disp_on_vsync_event\n→ xSemaphoreGiveFromISR\nAPI ISR FreeRTOS uniquement"]
    end

    LOCK["lvgl_api_lock\n_lock_t (mutex C11)"]

    UIT -->|acquisition avant / libération après| LOCK
    TK -.->|aucun verrou requis| LOCK
    ISR1 -.->|appel LVGL sûr pour ISR| LOCK
    ISR2 -.->|appel LVGL sûr pour ISR| LOCK
    ISR3 -.->|aucun appel LVGL| LOCK
```

**Règles pour les développeurs :**

1. **`lv_tick_inc()`** — peut être appelé depuis n'importe quel contexte, y compris une ISR, sans verrou.
2. **`lv_display_flush_ready()`** — LVGL documente cet appel comme sûr depuis un contexte ISR.
3. **Toutes les autres API `lv_*`** — doivent être appelées avec `lvgl_api_lock` détenu (`_lock_acquire` / `_lock_release`).
4. **Ne jamais appeler LVGL depuis `board_init()`** lui-même — `init_lvgl()` met en place les structures mais ne démarre pas la boucle de rendu. `tft_ui_task` n'est pas encore démarré à ce moment-là, aucun verrou n'est donc nécessaire pendant l'init.
5. **Ne pas effectuer d'opérations lourdes dans les callbacks de lecture des entrées** — ils s'exécutent à l'intérieur de `lv_timer_handler()` tout en détenant le verrou LVGL, ce qui impacte directement la cadence. Voir les contraintes LVGL dans `CLAUDE.md`.

---

## 16. Modules associés

| Module | Relation |
|---|---|
| [`bsp_board_initialization.md`](bsp_board_initialization.md) | Parent — orchestre `init_lvgl()` au sein de `board_init()` |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | Dépendance — fournit les poignées de panneau ILI9341 / ST7796 et les gérés IO utilisés par `init_lvgl()` |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | Dépendance — fournit les poignées de panneau RM68120 / ST7796-i80 et la notification de fin de flush |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | Dépendance — fournit la poignée de panneau RGB EK9716 |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | Dépendance — pilotes GT911, FT5x06, FT6336U initialisés avant `init_lvgl()` |
| [`bsp_physical_inputs.md`](bsp_physical_inputs.md) | Dépendance — pilotes `phy_buttons`, `phy_encoder`, `phy_switch`, `phy_potentiometer` |
| [`bsp_control_events.md`](bsp_control_events.md) | Frère — définit `control_event_t`, les codes d'événement LVGL personnalisés utilisés dans les callbacks d'entrée |
| [`bsp_io_expanders.md`](bsp_io_expanders.md) | Dépendance — l'expander TCA9554 sur `hmi43v3` doit être actif avant le tactile et l'affichage |
| [`bsp_bus_drivers.md`](bsp_bus_drivers.md) | Dépendance — pilote de bus I2C (`bus_i2c_init`) utilisé par l'init du contrôleur tactile |
| [`bsp.md`](bsp.md) | Vue d'ensemble BSP de plus haut niveau — cartographie complète de la couche d'abstraction matérielle |
| [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Référence d'architecture — modèle de pilote SPI vs RGB, calcul d'orientation, conventions de pixels de `gfx.c` |
