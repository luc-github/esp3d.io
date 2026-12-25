---
title: "ui_core — Noyau du framework UI"
---

# ui_core — Noyau du framework UI

## Introduction

`ui_core` est la couche fondamentale du système d'affichage ESP3D TFT. Elle fournit une gestion centralisée de chaque élément d'état au niveau de l'interface : cycle de vie de la tâche LVGL, registres des écrans et des composants, système de thème (jetons de couleur + styles LVGL), orientation de l'affichage, sélection de la langue, verrouillage de l'interface et chargement des ressources de la partition flash.

Tous les écrans, les composants réutilisables et les modules d'interface du firmware CNC dans `ui_components`, `common_screens` et `cnc_shared` reposent sur `ui_core`. Elle s'exécute exclusivement sur le **Core 1** — le seul thread qui possède LVGL — et constitue la seule source valide d'objets `lv_style_t` utilisés dans le reste de l'interface.

**Fichiers source :**

| Fichier | Rôle |
|------|------|
| `main/display/esp3d_x_ui.h/.cpp` | Exécuteur de la tâche LVGL FreeRTOS (`ESP3DXUi`) |
| `main/display/esp3d_ui.h/.cpp` | Gestionnaire d'état centralisé + registre de styles (`UIManager`) |
| `main/display/esp3d_resources.cpp` | mmap de la partition, chargeur d'images/polices/blobs |
| `main/display/esp3d_snapshot.h` | État de capture d'écran (`snapshot_state_t`) |
| `main/display/esp3d_translations_id_map.h` | Recherche ID de fichier numérique ↔ énumération `ESP3DLabel` |
| `main/display/esp3d_screen_transition.h` | Macros du corps du timer `ESP3D_TRANSITION_START` (avec garde d'exception) |
| `main/display/esp3d_unit_sections.h` | Liste des pas de jog / de la vitesse d'avance divisée par unité de travail (sections `mm` / `in`) |

Le niveau Small UI (`main/display/small_ui/`) n'utilise **pas** `ui_core` : il possède sa propre tâche LVGL et n'utilise ni `UIManager`, ni thème, ni `ui_resources`. Les fondations de l'interface de l'imprimante 3D (`main/display/3dprinter/`) reposent sur `ui_core` comme l'interface CNC. Voir [UI_Framework_&_Screens](UI_Framework_and_Screens.md).

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph ui_core ["ui_core  (main/display/)"]
        XSYS["ESP3DXUi\nesp3d_x_ui.h/cpp\nExécuteur de la tâche LVGL"]
        UM["UIManager  ui_manager\nesp3d_ui.h/cpp\nÉtat + registre de styles"]
        RES["Système de ressources\nesp3d_resources.cpp\nmmap de partition + chargeur de polices"]
        SNAP["snapshot_state_t\nesp3d_snapshot.h"]
        TID["Carte des ID de traduction\nesp3d_translations_id_map.h"]
    end

    subgraph Platform ["Plateforme de base"]
        NVS["ESP3DSettings (NVS)"]
        VALS["ESP3DValues"]
        LOG["esp3d_log"]
    end

    subgraph Hardware ["BSP / Pilotes matériels"]
        BSP["board_init.c\nlvgl_flush_cb / tick"]
        RENDER["RenderingClient"]
        PART["partition ui_resources\n(subtype flash 0x42)"]
    end

    subgraph Consumers
        COMP["ui_components"]
        SCREENS["common_screens"]
        CNC["cnc_shared / modules firmware"]
    end

    XSYS -->|"épinglé au Core 1\ncreate_application()"| BSP
    XSYS -->|gère le cycle de vie| RENDER
    XSYS -->|pilote chaque tick| UM
    UM -->|lecture/écriture| NVS
    UM -->|notification d'orientation| VALS
    UM -->|redémarrage sur changement de langue| TID
    UM -->|API de styles apply*| COMP
    UM -->|registerScreen/Component| SCREENS
    UM -->|getTokens / getStyles| CNC
    RES -->|spi_flash_mmap| PART
    UM -->|esp3d_resources_init| RES
```

Consultez [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) pour les détails sur `ESP3DSettings`, `ESP3DValues` et `esp3d_log`. Consultez [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) pour les détails sur le BSP et `RenderingClient`.

---

## Détail du composant

### 1. `ESP3DXUi` — Exécuteur de tâches LVGL

**Fichiers :** `esp3d_x_ui.h`, `esp3d_x_ui.cpp` **Instance globale :** `esp3dXui`

`ESP3DXUi` possède la tâche FreeRTOS (`tft_ui_task`) qui pilote LVGL sur le **cœur 1**. Rien dans l'interface ne s'exécute en dehors de ce contexte de tâche.

#### Lifecycle

```mermaid
sequenceDiagram
    participant Boot as main.cpp (app_main)
    participant XUi  as ESP3DXUi
    participant Task as tft_ui_task (Core 1)
    participant LVGL as LVGL

    Boot->>XUi: esp3dXui.begin()
    XUi->>XUi: renderingClient.begin()
    XUi->>XUi: xSemaphoreCreateBinary() × 2
    XUi->>Task: esp3d_task_create_pinned(Core 1)
    Task->>LVGL: _lock_acquire → create_application() → _lock_release
    loop Every LVGL tick (min_delay..100 ms)
        Task->>LVGL: _lock_acquire
        Task->>LVGL: esp3dXValues.handle()
        Task->>LVGL: time_till_next = lv_timer_handler()
        Task->>LVGL: _lock_release
    end
    Task-->>XUi: notifyFirstFrameRendered()
    Boot->>XUi: waitFirstFrameRendered(timeout_ms)
```

**Constantes de configuration de la tâche :**

| Constante | Objectif |
|----------|---------|
| `LVGL_TASK_CORE` | Cœur CPU épinglé (toujours le Core 1) |
| `LVGL_TASK_PRIORITY` | Priorité FreeRTOS |
| `LVGL_TASK_STACK_SIZE` | Taille de la pile en octets |
| `LVGL_TICK_PERIOD_MS` | Délai minimal entre les appels du gestionnaire de timer |

#### Sémaphores de synchronisation au démarrage

| Méthode | Signalée quand | Utilisée par |
|--------|---------------|---------|
| `waitFirstFrameRendered(ms)` | Après le premier passage de `lv_timer_handler()` suivant `create_application()` | Séquence de démarrage — il est sûr d'effectuer des actions après l'écran de splash une fois l'affichage actif |
| `waitUpdateCompletionRendered(ms)` | Après que `updateScreen::isCompletionHandled()` retourne true | Séquence de démarrage — attend que l'écran de résultat de mise à jour soit visible avant de redémarrer |

> ⚠️ **Règle de verrouillage LVGL :** chaque appel `lv_obj_*` / `lv_style_*` doit avoir lieu à l'intérieur de `_lock_acquire(lvgl_lock)` / `_lock_release(lvgl_lock)`, ou depuis un callback d'événement/de timer LVGL (qui s'exécute déjà à l'intérieur de la tâche). Le violer provoque des conditions de concurrence sur le rendu LVGL monocœur.

---

### 2. `UIManager` — Gestionnaire d'état centralisé

**Fichiers :** `esp3d_ui.h`, `esp3d_ui.cpp`  
**Instance globale :** `ui_manager`

`UIManager` est le singleton avec lequel tous les écrans et composants interagissent pour l'état de l'interface. Il possède la configuration du thème (jetons + styles), les registres des écrans/composants actifs et tous les réglages persistants de l'interface.

```mermaid
classDiagram
    class UIManager {
        -user_lock_: bool
        -system_lock_: bool
        -hide_lock_: bool
        -current_orientation_: Orientation
        -current_theme_: Theme
        -current_language_: string
        -theme_: ThemeConfig
        -active_screens_: unordered_map
        -active_components_: unordered_map
        -screens_mutex_: mutex
        -components_mutex_: mutex
        +initialize() bool
        +cleanup()
        +getLockState() bool
        +userSetLockState(bool, save) bool
        +systemSetLockState(bool) bool
        +setHideLock(bool, save) bool
        +setOrientation(Orientation, save) bool
        +rotateCW() bool
        +rotateCCW() bool
        +setTheme(Theme, save) bool
        +nextTheme() bool
        +previousTheme() bool
        +setLanguage(string, save) bool
        +registerScreen(type, obj) bool
        +unregisterScreen(type) bool
        +getScreen(type) lv_obj_t
        +getActiveScreen() ESP3DScreenType
        +registerComponent(screen, component, ptr) bool
        +unregisterComponent(screen, component) bool
        +getComponent(screen, component) void
        +initializeStyles() bool
        +resetStyles()
        +applyButtonDefaultStyle(obj, radius)
        +applyListNodeStyle(obj, selected)
    }
    class ThemeConfig {
        +tokens: ThemeTokens
        +styles: ThemeStyles
    }
    class ThemeTokens {
        +bg_main: uint32_t
        +bg_panel: uint32_t
        +bg_overlay: uint32_t
        +bg_disabled: uint32_t
        +text_primary: uint32_t
        +text_secondary: uint32_t
        +text_disabled: uint32_t
        +icon_idle: uint32_t
        +border_idle: uint32_t
        +border_focus: uint32_t
        +accent_select: uint32_t
        +accent_active: uint32_t
        +accent_alert: uint32_t
        +accent_action: uint32_t
        +glow_select: uint32_t
        +glow_active: uint32_t
        +glow_alert: uint32_t
        +glow_action: uint32_t
        +text_on_select: uint32_t
        +text_on_active: uint32_t
        +text_on_alert: uint32_t
        +text_on_action: uint32_t
        +indicator_success: uint32_t
        +indicator_info: uint32_t
        +indicator_error: uint32_t
        +indicator_warning: uint32_t
    }
    class ThemeStyles {
        +screen_background: lv_style_t
        +screen_container: lv_style_t
        +button_default: lv_style_t
        +button_selected: lv_style_t
        +button_disabled: lv_style_t
        +label_small: lv_style_t
        +label_medium: lv_style_t
        +label_big: lv_style_t
        +container_transparent: lv_style_t
        +container_framed: lv_style_t
        +list_node: lv_style_t
        +list_node_selected: lv_style_t
        +circular_menu_styles: lv_style_t
        +panel_item_styles: lv_style_t
        +axis_button_styles: lv_style_t
        +progress_bar_styles: lv_style_t
        +textarea_input: lv_style_t
        +initialized: bool
    }
    UIManager --> ThemeConfig
    ThemeConfig --> ThemeTokens
    ThemeConfig --> ThemeStyles
```

#### 2.1 Séquence d'initialisation

```mermaid
flowchart TD
    A([initialize]) --> B[esp3d_system_message_hook_log_errors]
    B --> C[esp3d_resources_init]
    C --> C2["esp3d_sound.reloadDefinitions\n(buzzer builds)"]
    C2 --> D[loadThemeNames from partition blobs]
    D --> E{esp3dXValues\ninitialized?}
    E -- No --> F[esp3dXValues.initialize]
    E -- Yes --> G
    F --> G{Translation service\nstarted?}
    G -- No --> H[esp3dTranslationService.begin]
    H --> H2["criticalAlert::begin\n(CNC targets)"]
    G -- Yes --> H2
    H2 --> I[loadStateFromSettings]
    I --> J["Read hide_lock → user_lock\nRead orientation\nRead theme → applyTheme\nRead language"]
    J --> K[Sync orientation to ESP3DValues]
    K --> L[initializeStyles]
    L --> M([is_initialized_ = true])
```

#### 2.2 État de verrouillage (double source)

L'interface est considérée comme **verrouillée** lorsque `user_lock_` ou `system_lock_` est vrai. Chaque source est indépendante :

| Source | Setter | Persistée | Soumise à `hide_lock_` |
|--------|--------|-----------|------------------------|
| `user_lock_` | `userSetLockState()` | Oui (NVS) | Oui — forcé à false lorsque `hide_lock_` est défini |
| `system_lock_` | `systemSetLockState()` | Non (runtime uniquement) | Non |
| `hide_lock_` | `setHideLock()` | Oui (NVS) | — force `user_lock_ = false` lorsqu'il est activé |

> **Versions compilées avec `ESP3D_NO_CONNECTION_LOCK_FEATURE` :** `systemSetLockState()` est un no-op. Le verrou système ne s'active jamais — utile pour tester l'interface lorsque la CNC est déconnectée.

#### 2.3 Registre des écrans et des composants

Un seul **écran** peut être actif à la fois. Tous les types de composants sont **uniques globalement** (une instance par type sur l'ensemble des écrans).

```mermaid
flowchart LR
    S1[L'écran crée un lv_obj_t] -->|registerScreen| MAP_S[("active_screens_\nESP3DScreenType → lv_obj_t*")]
    C1[Le composant crée une struct] -->|registerComponent| MAP_C[("active_components_\nscreenType_componentType → void*")]
    MAP_S -->|getActiveScreen| S2["Retourne ESP3DScreenType::none\nsi vide"]
    MAP_C -->|getComponent| C2[Retourne un pointeur typé à l'appelant]
    MAP_S -->|unregisterScreen à la destruction| S3[Entrée supprimée]
    MAP_C -->|unregisterComponent à la destruction| C3[Entrée supprimée]
```

Les deux cartes utilisent `std::mutex` (`screens_mutex_` et `components_mutex_` séparés) pour un accès thread-safe depuis n'importe quelle tâche. Les clés des composants sont la chaîne `"screenType_componentType"`.

`registerScreen(type, screen, destructor)` stocke également la fonction de nettoyage propre à l'écran (le `prepareForDestruction()` statique qu'il passe lorsqu'il ouvre un autre écran ; facultatif, `nullptr` = inconnu). `getActiveScreenDestructor()` la renvoie, afin que le code situé en dehors du flux des écrans — l'alerte critique — puisse ouvrir un écran par-dessus ce qui est affiché, exactement comme le ferait l'écran actif (Pattern 3 de [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)).

**Signal de transition global** — `beginScreenTransition()` est appelé lorsqu'une transition est planifiée (`ESP3D_TRANSITION_START`, Pattern 3 `create()`, composant d'état du firmware) ; le `registerScreen()` de l'écran suivant l'efface. `isScreenTransitionPending()` est le seul moyen, pour un code situé en dehors d'un écran, de savoir que l'écran actif est en cours de remplacement (les drapeaux propres à chaque écran sont locaux au fichier). Le signal est considéré comme périmé après 2 s (`ESP3D_SCREEN_TRANSITION_STALE_MS`, transition échouée), il ne peut donc jamais bloquer indéfiniment. Thread LVGL uniquement.

**Garde d'exception** — le corps du minuteur de transition (`esp3d_screen_transition.h`) encapsule `create_screen_func()` dans un bloc `try` / `catch` : les constructeurs d'écrans et de composants peuvent lever une exception (`std::runtime_error`, `std::bad_alloc`), et une exception non interceptée dans un callback de minuteur LVGL appelle `std::terminate` (réinitialisation de la carte). En cas d'échec, elle est journalisée et un repli vers l'écran principal est effectué.

#### 2.4 Orientation

```
Deg0 (0°) → rotateCW → Deg90 (90°) → rotateCW → Deg180 (180°) → rotateCW → Deg270 (270°) → rotateCW → Deg0
```

Les angles sont persistés dans la NVS et synchronisés avec `ESP3DValues` (index `orientation`) afin que les écrans puissent réagir aux événements de rotation via le système observable. Voir [values.md](values.md) pour savoir comment `ESP3DValues` notifie les observateurs.

#### 2.5 Langue

`setLanguage(code)` stocke la chaîne de locale dans la NVS et appelle `esp3dTranslationService.end()` suivi de `esp3dTranslationService.begin()` pour recharger le pack binaire `.lng`. Voir [translations.md](translations.md) pour la chaîne complète de traduction et le format binaire.

---

### 3. Système de thèmes

#### 3.1 ThemeTokens — vocabulaire sémantique des couleurs

26 tokens RGBA stockés en DRAM (104 octets au total, format `0xRRGGBBAA`). L'octet de poids faible correspond à l'opacité LVGL :

| Groupe | Tokens | Usage typique |
|-------|--------|-------------|
| **Arrière-plans** | `bg_main`, `bg_panel`, `bg_overlay`, `bg_disabled` | Remplissages d'écran, panneaux, superpositions semi-transparentes, contrôles désactivés |
| **Texte** | `text_primary`, `text_secondary`, `text_disabled` | Valeurs, libellés, indications sur fonds sombres |
| **Icônes** | `icon_idle` | Recolorisation de l'icône du menu circulaire/virtuel à l'état de repos |
| **Bordures** | `border_idle`, `border_focus` | Bordures inactives ; anneau de focus encodeur/tactile |
| **Remplissages d'accent** | `accent_select`, `accent_active`, `accent_alert`, `accent_action` | États sélectionné, en cours, erreur, retour/annulation |
| **Halo (glow)** | `glow_select`, `glow_active`, `glow_alert`, `glow_action` | `outline` LVGL simulant des halos néon (teinte plus foncée de l'accent correspondant) |
| **Texte sur accent** | `text_on_select`, `text_on_active`, `text_on_alert`, `text_on_action` | Textes/icônes dessinés sur chaque fond d'accent |
| **Indicateurs d'état** | `indicator_success`, `indicator_info`, `indicator_error`, `indicator_warning` | Points de connexion, libellés d'état sur fond sombre |

**Aides d'accès aux tokens** (inline, sans surcoût) :

```cpp
lv_color_t color = esp3d_token_lv_color(tokens.accent_select); // RGBA → lv_color_t (RGB)
lv_opa_t   opa   = esp3d_token_opa(tokens.accent_select);       // RGBA → alpha byte
uint32_t   rgb   = esp3d_token_rgb(tokens.accent_select);       // RGBA → 0xRRGGBB
```

Pour les valeurs de tokens faisant foi par thème, les conventions de nommage des tokens et la justification du design, voir [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md).

#### 3.2 Stockage de la palette et repli

```mermaid
flowchart LR
    subgraph Flash
        PART_BLOB["partition ui_resources\nblobs : thème 0..3\n104 octets de tokens + nom de 24 octets"]
        FALLBACK["esp3d_theme_palettes.h\n(valeurs par défaut compilées)\n400 octets .rodata"]
    end
    subgraph DRAM ["DRAM - 104 octets"]
        TOK["ThemeTokens\ncurrent_theme_"]
    end
    PART_BLOB -- "esp3d_resources_get_blob(THEME_PALETTE_IDS[idx])" --> TOK
    FALLBACK -- "partition absente ou aucun blob pour ce thème" --> TOK
```

`applyTheme()` tente d'abord de charger les jetons depuis le bloc de la partition. S'il est indisponible (ancienne partition, partition absente, entrée corrompue), il revient silencieusement à la palette compilée — le système reste pleinement fonctionnel. Des vérifications de contraste utilisant la luminance BT.601 sont journalisées après le chargement afin de signaler une séparation insuffisante entre premier plan et arrière-plan.

#### 3.3 Nom du thème

Chaque bloc de palette de partition peut comporter, après le bloc de couleurs de 104 octets, un nom d'affichage optionnel de 24 octets. `loadThemeNames()` les lit une seule fois lors de `initialize()`. S'ils sont absents, `getThemeName()` renvoie `"Theme 1"` … `"Theme 4"`.

#### 3.4 Mise à jour du thème par carte SD

```mermaid
sequenceDiagram
    participant UPD  as Update Service
    participant UI   as esp3d_theme_colors_update_from_sd()
    participant SD   as /esp3dtheme.ini
    participant PART as ui_resources partition

    UPD->>UI: call on ESP3DUpdateType::theme_colors
    UI->>PART: read current palette blobs → base values
    UI->>SD: parse [theme1]..[theme4] sections via ESP3DConfigFile
    note right of SD: 'keys: bg_main=0xRRGGBB, accent_select=...\nname=My Theme (optional)'
    loop each section seen
        UI->>PART: esp3d_resources_write_blob(THEME_PALETTE_IDS[i], tokens+name)
    end
    UI-->>UPD: return count written (0 = failure)
    UPD->>UPD: reboot (mmap view is stale after write)
```

Les valeurs INI acceptent soit `0xRRGGBB` (6 chiffres hexadécimaux, alpha ajouté sous la forme `0xFF`), soit `0xRRGGBBAA` (8 chiffres, alpha explicite). Les sections partielles et les clés manquantes sont légales — les clés manquantes conservent les valeurs actuelles de la partition. Voir [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) et les fichiers de préréglages `esp3dtheme.ini.example` pour le schéma ini complet.

#### 3.5 ThemeStyles — registre des styles LVGL

`initializeStyles()` alloue environ 40 structures `lv_style_t` en DRAM à partir des `ThemeTokens` actifs. Tous les écrans et composants **doivent** utiliser les méthodes `apply*Style()` de `UIManager` plutôt que `lv_style_init()` directement. Cela garantit qu'un seul appel à `setTheme()` actualise de manière atomique tous les styles :

```mermaid
flowchart TD
    SET[setTheme] --> SAVE[persister l'index du thème dans la NVS]
    SAVE --> APPLY[applyTheme]
    APPLY --> LOAD[Charger les ThemeTokens depuis le blob de partition ou le repli]
    LOAD --> RST{styles.initialized?}
    RST -- Oui --> RESET["resetStyles - lv_style_reset() des ~40 styles"]
    RST -- Non --> INIT
    RESET --> INIT["initializeStyles - lv_style_init() tous depuis les nouveaux tokens"]
    INIT --> INV[lv_obj_invalidate active_screen]
```

**Catégories de style et leur API `apply*` :**

| Catégorie | Méthodes principales |
|----------|-------------|
| Screen | `applyScreenBackgroundStyle`, `applyScreenContainerStyle`, `applyRotaryContainerStyle`, `applyFramedContainerStyle` |
| Buttons | `applyButtonDefaultStyle(obj, radius)`, `applyButtonSelectedStyle(obj, state)`, `applyButtonDisabledStyle(obj)` |
| Labels | `applyLabelStyle(obj, LabelFontSize::small/medium/big)` |
| Containers | `applyTransparentContainerStyle`, `applyFramedContainerStyle` |
| Indicateurs d'état | `applyStatusIndicatorStyle`, `applyStatusClickableAreaStyle`, `applyStatusPressCircleStyle` |
| Menu circulaire | `applyCircularMenuContainerStyle`, `applyCircularMenuOuterCircleStyle`, `applyCircularMenuInnerCircleStyle`, `applyCircularMenuCenterRingStyle`, `applyCircularMenuCenterLabelStyle`, `applyCircularMenuOuterArcStyle`, `applyCircularMenuInnerArcStyle`, `applyCircularMenuClickZoneStyle`, `applyCircularMenuHandleStyle` |
| Éléments de panneau | `applyPanelItemStyle(obj, PanelItemStyleState::Default/Focused/Active)` |
| Menu en liste | `applyListContainerStyle`, `applyListHeaderStyle`, `applyListNodeStyle(obj, selected)`, `tagListNodeStatusColor`, `tagListNodeNonSelectable` |
| Déplacement / Sonde | `applyAxisButtonStyle(obj, active)`, `applyPinLabelStyle(obj, inverted)`, `applyProgressBarStyle`, `applyPotentiometerBarStyle` |
| Écran d'état | `applySpindleButtonStyle(obj, active)`, `applyPinIndicatorStyle(obj, active)`, `applyJobProgressBarStyle` |
| Écran de sonde | `applyParamButtonStyle(obj, focused)` |
| Éditeur de plage | `applyRangeArcStyle(obj)` (piste d'arc, indicateur de valeur, bouton rotatif) |
| Générique / modal | `applyTitleSectionStyle`, `applyMessageListStyle`, `applyContentBoxStyle`, `applyTextareaInputStyle`, `applyTextareaCursorStyle`, `applySpinnerStyle`, `applyMessageBoxStyle` |

> **Règle de partage des styles :** Les styles sont des objets partagés — n'appelez **pas** `lv_obj_remove_style_all()` sur un widget stylé. Utilisez `lv_obj_remove_style(obj, &style, part)` pour supprimer un style précis tout en laissant les autres intacts.

Pour l'inventaire complet des styles par écran, la liste de vérification visuelle et les décisions de conception, voir [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md).

#### 3.6 `applyListNodeStyle` — Logique de propagation spéciale

`applyListNodeStyle()` gère un cas limite d'héritage de LVGL : les styles de classe bloquent l'héritage des tokens à travers les labels enfants. La méthode définit directement `text_on_active` (nœud sélectionné) ou `text_primary` (non sélectionné) sur les objets label enfants. Deux indicateurs utilisateur de LVGL conditionnent le comportement par nœud :

| Indicateur | Signification |
|------|---------|
| `LV_OBJ_FLAG_USER_1` | Le nœud utilise une couleur d'état (p. ex. indicateur) — ignorer le recoloriage du texte |
| `LV_OBJ_FLAG_USER_2` | Le nœud n'est pas sélectionnable — ignorer le style de sélection |

#### 3.7 Sons de l'interface et état des sons pendant les opérations

`esp3d_ui.h` associe les macros de sons de l'interface aux événements sémantiques du module de son (`main/modules/buzzer/`, voir [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md)) ; les tons eux-mêmes sont définis par le module de son (valeurs par défaut compilées, remplaçables depuis `ui_resources` / `/esp3dsound.ini`), et non dans l'interface :

| Macro | Événement |
|---|---|
| `ESP3D_SELECTION_BEEP` | `ESP3DSoundEvent::selection` |
| `ESP3D_MOVEMENT_BACKWARD_BEEP` / `_FORWARD_BEEP` | `backward` / `forward` |
| `ESP3D_ACTIVE_ITEM_BEEP` | `active_item` |
| `ESP3D_RESPONSE_NO_BEEP` | `response_no` |
| `ESP3D_ERROR_BEEP` | `error` |
| `ESP3D_BACK_BEEP` | `back` |
| `ESP3D_LOCK_BEEP` / `ESP3D_UNLOCK_BEEP` | `lock` / `unlock` |
| `ESP3D_WAKEUP_SOUND` / `ESP3D_SUCCESS_SOUND` / `ESP3D_STARTING_SOUND` | `wakeup` / `success` / `startup` |

Sans `ESP3D_BUZZER_FEATURE`, les macros sont vides. `ESP3D_TICK_BEEP` n'existe plus.

`ESP3D_SAVE_SOUND_STATE_AND_DISABLE` / `ESP3D_RESTORE_SOUND_STATE` appellent `esp3d_sound.muteAndSave()` / `esp3d_sound.restoreMute()` pour supprimer les sons pendant les opérations silencieuses. Un compteur (`mute_count`) permet les appels imbriqués ; l'état activé enregistré est restauré lorsqu'il revient à 0 :

```cpp
ESP3D_SAVE_SOUND_STATE_AND_DISABLE   // → esp3d_sound.muteAndSave()
// ... silent operation ...
ESP3D_RESTORE_SOUND_STATE            // → esp3d_sound.restoreMute()
```

---

### 4. Système de ressources — `esp3d_resources.cpp`

Le système de ressources mappe en mémoire toute la partition flash `ui_resources` et résout les images, les polices et les blobs en descripteurs prêts pour LVGL au démarrage. Voir [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) pour la spécification complète du format binaire, la configuration de la table de partitions et l'intégration à la chaîne de build.

#### 4.1 Disposition binaire de la partition

```
Offset 0
┌───────────────────────────────────────────┐
│  PartitionHeader  (24 bytes)              │
│  magic="ESP3", variant_key[12],           │
│  num_images, num_fonts, data_section_off  │
├───────────────────────────────────────────┤
│  ImageDirEntry[num_images]  (20 B each)   │
│  id, cf, w, h, stride,                    │
│  data_offset, data_size                   │
├───────────────────────────────────────────┤
│  FontDirEntry[num_fonts]  (16 B each)     │
│  id, data_offset, data_size, slot_size    │
│  (theme palette blobs share this space)   │
├───────────────────────────────────────────┤  ← data_section_offset
│  DATA SECTION                             │
│  ├─ Image pixel data  (XIP read)         │
│  ├─ Font blobs (header+bitmaps, XIP)     │
│  └─ Theme palette blobs (104 B + name)   │
└───────────────────────────────────────────┘
```

`variant_key` (12 octets, ASCII complété par des octets nuls) doit correspondre à la constante de compilation `RESOURCES_VARIANT`. Une divergence est journalisée et toutes les ressources restent à leurs valeurs de repli compilées — le système demeure fonctionnel.

#### 4.2 Résolution des images

```mermaid
flowchart LR
    DIR["ImageDirEntry\nid, cf, w, h, stride\ndata_offset, data_size"]
    MAP["Carte statique ID→lv_image_dsc_t*\ncréée depuis la macro ESP3D_IMAGES_LIST"]
    DSC["lv_image_dsc_t\nheader.cf/w/h/stride\ndata → pointeur XIP flash"]
    FALL["g_fallback_img_dsc\nniveaux de gris L8 compilés\n24×24 ou 32×32"]
    DIR -->|recherche par id| MAP
    MAP -->|correspondance| DSC
    MAP -->|aucune correspondance| FALL
```

Tous les descripteurs d'images utilisent par défaut `g_fallback_img_dsc` (un espace réservé L8 en niveaux de gris adapté à la résolution, sélectionné par `RESOURCES_ICON_SIZE` à la compilation). Les images trouvées dans le répertoire de la partition écrasent sur place le descripteur par défaut.

#### 4.3 Chargement des polices — XIP + motif d'ombre

Les bitmaps des glyphes de police restent en flash (lus via le cache XIP — aucune copie en DRAM). Seules les petites structures de résolution de pointeurs résident en DRAM :

```mermaid
flowchart LR
    subgraph Flash["Flash (XIP)"]
        BLOB["Font blob\nFontBlobHeader (48 B)\nglyph_bitmap[]\nglyph_dsc[]"]
    end
    subgraph DRAM["DRAM (~150-250 bytes/font)"]
        SHADOW["Esp3dFontShadow\ncmaps[ESP3D_FONT_MAX_CMAPS]\nkern union (pairs or classes)\ndsc: lv_font_fmt_txt_dsc_t"]
    end
    BLOB -->|"load_font()\noffset fixup, no pixel memcpy"| SHADOW
    SHADOW -->|dsc pointer| LV["lv_font_t\nget_glyph_dsc → flash\nget_glyph_bitmap → flash"]
```

`ESP3D_FONT_MAX_CMAPS = 5` est calé sur les 5 plages cmap de la police moyenne. `load_font()` valide chaque décalage de table par rapport à `font_size` avant de construire le moindre pointeur — un bloc corrompu doté d'une magic valide est rejeté plutôt que de provoquer une lecture hors limites de la flash au moment du rendu.

Deux gardes `static_assert` valident les hypothèses de disposition :
- `LV_FONT_FMT_TXT_LARGE == 0` — requis pour la disposition binaire cmap/kern
- `sizeof(lv_font_fmt_txt_glyph_dsc_t) == 8` — requis pour le pas du tableau descripteur de glyphes

#### 4.4 Accès aux blobs (palettes de thème)

Les blobs de palette de thème sont stockés dans des emplacements `FontDirEntry`, partageant le même répertoire et le même espace de noms d'ID que les polices. `esp3d_resources_get_blob(id, &size)` renvoie un pointeur const directement dans la partition mappée en mémoire — valide tant que la partition est mappée et qu'aucun appel à `esp3d_resources_write_blob()` ne l'a invalidée.

#### 4.5 Stratégie de repli

| Ressource | Repli lorsque la partition est indisponible |
|----------|----------------------------------------|
| Image absente du répertoire | `g_fallback_img_dsc` — image de substitution en niveaux de gris L8 à la résolution de compilation |
| Police absente du répertoire | `lv_font_montserrat_14` (incluse dans LVGL) |
| Blob de palette de thème absent | valeurs par défaut `THEME_PALETTES[]` compilées en FLASH (400 octets `.rodata`) |
| Partition absente ou variante incorrecte | Toutes les images/polices restent sur le repli ; le système reste fonctionnel |

#### 4.6 Mécanisme de patch SD

Des remplacements individuels de ressources peuvent être appliqués sans reflash complet du firmware, au moyen de fichiers placés dans `/esp3dres/` sur la carte SD :

```mermaid
sequenceDiagram
    participant UPD  as Update Service
    participant PATCH as esp3d_resources_patch_sd()
    participant SD   as /esp3dres/
    participant PART as ui_resources partition

    UPD->>PATCH: call on ESP3DUpdateType::resource_patches
    PATCH->>SD: opendir /esp3dres
    loop each *.bin (image) or *.fnt (font)
        PATCH->>SD: fread PatchImageHeader / PatchFontHeader
        PATCH->>PART: re-read partition directory
        PATCH->>PART: validate id / dimensions / slot size
        PATCH->>PART: sector R-M-E-W via patch_write_to_partition()
        PATCH->>SD: rename to *.ok (success) or *.bad (failure)
    end
    PATCH-->>UPD: return count applied
```

- Patch d'image `*.bin` : doit correspondre à `cf`, `w`, `h`, `stride` et `data_size` de l'entrée de répertoire existante.
- Patch de police `*.fnt` : le blob doit tenir dans `slot_size` (les slots rembourrés permettent des remplacements plus petits). Le champ `data_size` dans le répertoire est mis à jour de manière atomique via une écriture de secteur distincte après l'écriture des données.
- Une coupure d'alimentation entre l'écriture des données et le renommage laisse le fichier non renommé; le patch est réappliqué en toute sécurité au démarrage suivant.

Voir [`docs/guides/ui_resources_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) pour le flux de mise à jour complet par carte SD.

---

### 5. Système de snapshot — `esp3d_snapshot.h`

Lorsque `ESP3D_SNAPSHOT_FEATURE` est activé, `snapshot_state_t` suit une capture d'écran en direct à travers plusieurs callbacks de flush du BSP :

| Champ | Type | Rôle |
|-------|------|---------|
| `file` | `FILE*` | Fichier de sortie ouvert recevant les lignes de pixels brutes |
| `error` | `volatile bool` | Drapeau d'erreur défini par le callback de flush en cas d'échec d'écriture |
| `expected_pixels` | `uint32_t` | Nombre total de pixels de la trame pour détecter la fin de la capture |
| `captured_pixels` | `volatile uint32_t` | Compteur incrémenté à chaque appel de flush |
| `mutex` | `SemaphoreHandle_t` | Sérialise les accès concurrents à la structure d'état |
| `initialized` | `volatile bool` | Protège le hook de flush contre un accès à un état non initialisé |
| `ongoing` | `volatile bool` | Drapeau de capture active ; protège le chemin du hook de flush du BSP |

L'instance globale `g_snapshot` est déclarée dans `esp3d_snapshot.h` et utilisée à la fois par le callback de flush du BSP et par `esp3d_snapshot_deinit()` dans `main/core/esp3d_lvgl.cpp`.

---

### 6. Table des ID de traduction — `esp3d_translations_id_map.h`

Fournit une recherche bidirectionnelle entre les ID numériques de fichier utilisés dans les paquets binaires `.lng` et l'énumération fortement typée `ESP3DLabel` utilisée dans tout le code source de l'interface.

```cpp
// Flash-stored lookup table (X-macro generated from .inc definition files)
static const ESP3DTranslationIdEntry ESP3DTranslationIdMap[];

// Bidirectional API (inline, linear scan):
ESP3DLabel label = getLabelFromFileId(file_id);            // .lng numeric ID → enum
uint16_t   id    = getFileIdFromLabel(ESP3DLabel::btn_ok); // enum → .lng numeric ID
```

La table est stockée en `.rodata` (flash) pour éviter la pression sur la DRAM. Un ID de fichier inconnu renvoie `ESP3DLabel::unknown_index` ; une étiquette inconnue renvoie `UINT16_MAX`.

Voir [translations.md](translations.md) pour le format binaire `.lng` complet et le pipeline `ESP3DTranslationService`.

---

## Diagrammes de flux de données

### Flux d'initialisation complet

```mermaid
flowchart TD
    MAIN["main.cpp\napp_main"]
    XUI["esp3dXui.begin()"]
    TASK["tft_ui_task\n(Core 1 pinned)"]
    CA["create_application()"]
    UM_INIT["ui_manager.initialize()"]
    RES_INIT["esp3d_resources_init()"]
    MMAP["spi_flash_mmap\nui_resources partition"]
    IMG["Resolve images\n→ lv_image_dsc_t[]"]
    FONT["Load fonts\n→ Esp3dFontShadow + lv_font_t"]
    BLOB["Retain font dir\nfor get_blob()"]
    THEME_N["loadThemeNames()"]
    VALS["esp3dXValues.initialize()"]
    TRANS["esp3dTranslationService.begin()"]
    SETT["loadStateFromSettings()\nNVS → orientation/theme/language/locks"]
    APPLY["applyTheme()\npartition blob or fallback → ThemeTokens"]
    STYLES["initializeStyles()\nThemeTokens → ~40 lv_style_t"]
    SPLASH["Splash screen\nlv_timer_handler() first frame"]
    SEM["notifyFirstFrameRendered()"]

    MAIN --> XUI --> TASK
    TASK --> CA --> UM_INIT
    UM_INIT --> RES_INIT --> MMAP --> IMG & FONT & BLOB
    UM_INIT --> THEME_N
    UM_INIT --> VALS
    UM_INIT --> TRANS
    UM_INIT --> SETT --> APPLY --> STYLES
    CA --> SPLASH --> SEM
```

### Flux de changement de thème

```mermaid
sequenceDiagram
    participant SCR as Settings Screen
    participant UM  as UIManager
    participant NVS as NVS
    participant PAR_X as ui_resources partition
    participant LV  as LVGL

    SCR->>UM: setTheme(Theme::Theme_2)
    UM->>NVS: writeByte(esp3d_theme_color, 2)
    UM->>UM: applyTheme()
    UM->>PAR_X: esp3d_resources_get_blob(THEME_PALETTE_IDS[2])
    alt Blob present
        PAR_X-->>UM: ThemeTokens (104 B) + optional name
    else Partition absent or no blob
        UM->>UM: use THEME_PALETTES[2] compiled-in fallback
    end
    UM->>UM: log contrast sanity checks (BT.601 luminance)
    UM->>UM: resetStyles() - lv_style_reset ~40 styles
    UM->>UM: initializeStyles() - lv_style_init from new tokens
    UM->>LV: lv_obj_invalidate(active_screen)
```

### Flux de patch SD des ressources

```mermaid
flowchart LR
    SD["/esp3dres/icon_home.bin\nPatchImageHeader + pixels"] --> PATCH
    PATCH["esp3d_resources_patch_sd()"] --> VALID{"Valider\nid / dims / slot_size"}
    VALID -- OK --> RMEW["R-M-E-W sectoriel\ndans la partition"]
    RMEW --> REN_OK["renommage → icon_home.ok"]
    VALID -- Échec --> REN_BAD["renommage → icon_home.bad"]
```

---

## Intégration avec les autres modules

| Module | Relation |
|--------|-------------|
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | `UIManager` lit/écrit la NVS via `esp3dXsettings` ; notifie `ESP3DValues` lors d'un changement d'orientation ; utilise les macros `esp3d_log` partout |
| [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) | `ESP3DXUi` démarre le `RenderingClient` ; `lvgl_flush_cb` / `increase_lvgl_tick` du BSP sont fournis par le `board_init.c` de chaque carte |
| [values.md](values.md) | `esp3dXValues.handle()` est appelé dans la boucle de tick LVGL pour propager les changements de valeurs observables aux widgets de l'interface sans polling |
| [translations.md](translations.md) | `UIManager::setLanguage()` redémarre `ESP3DTranslationService` ; `ESP3DTranslationIdMap` fait correspondre les ID numériques des paquets `.lng` aux valeurs de l'énumération `ESP3DLabel` utilisées dans tout le code source de l'interface |

---

## Contraintes critiques

| Règle | Justification |
|------|-----------|
| Tous les appels `lv_obj_*` / `lv_style_*` doivent se trouver à l'intérieur de `_lock_acquire` / `_lock_release` ou dans les callbacks d'événements/de timers LVGL | LVGL est strictement mono-thread sur le Core 1 |
| Ne jamais détruire d'objets LVGL à l'intérieur d'un callback d'événement | Utilisez les timers de nettoyage `lv_timer_create()` — voir [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| `initializeStyles()` / `resetStyles()` uniquement depuis la tâche LVGL ou avant son démarrage | Les API `lv_style_*` ne sont pas thread-safe |
| Ne jamais appeler `lv_obj_remove_style_all()` sur des widgets stylisés via `apply*Style()` | Les styles sont des objets partagés ; les retirer tous les enlève du pool partagé, ce qui affecte tous les autres widgets utilisant le même style |
| `esp3d_resources_init()` est idempotent — il est sûr de l'appeler plusieurs fois | Protégé par la vérification `g_img_base != nullptr` |
| Après `esp3d_resources_write_blob()`, la vue mmap est obsolète | Le service de mise à jour doit redémarrer immédiatement après une écriture réussie |
| Tous les `calloc`/`malloc` dans les chemins de mise à jour des ressources et des thèmes doivent être vérifiés | Le système fonctionne sur un tas contraint (aussi peu que 10 KB libres en mode BT) ; tout échec d'allocation doit être journalisé avec la quantité totale libre et le plus grand bloc |
| `LV_FONT_FMT_TXT_LARGE == 0` doit être vrai | Requis pour la disposition binaire du blob de police supposée par `load_font()` ; validé à la compilation via `static_assert` |

---

## Documentation associée

| Document | Contenu |
|----------|---------|
| [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Types de base des écrans, héritage et motifs d'enregistrement de `GenericScreen` / `CircularMenuScreen` / `ListMenuScreen` |
| [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Motifs de transition d'écran sûre basée sur les timers ; idiom de timer de nettoyage pour une destruction sûre des objets |
| [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Format binaire de la partition `ui_resources` (byte-map), API complète de `esp3d_resources.h`, `generate_resources.py`, mécanismes de mise à jour par carte SD |
| [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) | Référence faisant foi des 26 tokens ; valeurs RGBA par thème ; conventions de conception |
| [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) | Architecture de `ThemeStyles` ; catalogue complet des `apply*` ; inventaire des styles par écran et checklist de revue visuelle |
| [`docs/guides/ui_resources_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) | Comment ajouter/modifier des icônes et des polices ; régénérer `ui_resources.bin` ; mise à jour par carte SD et flux de travail sans PC |
| [`docs/guides/esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | Macros `esp3d_log` / `esp3d_log_d` et enregistrement des hooks utilisés par `esp3d_system_message_hook_log_errors()` |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Conseils sur la fragmentation du tas ; pourquoi `largest_free_block` compte plus que le tas total libre |

## Documents de conception (dépôt)

- [Guide d'optimisation du rafraîchissement Lvgl](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/Lvgl%20refresh%20optimization%20guide.md)
- [ui_resources_customization](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/ui_resources_customization.md)
