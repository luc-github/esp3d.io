---
title: "Module des composants UI"
---

# Module des composants UI

## Introduction

Le module `ui_components` (`main/display/components/`) fournit les blocs de construction de widgets LVGL réutilisables et autonomes qui font fonctionner chaque écran du firmware du Pibot CNC Pendant. Au lieu de dupliquer la logique de navigation et d'entrée écran par écran, ce module centralise six types de composants distincts derrière un cycle de vie cohérent et un contrat de gestion de l'encodeur.

**Consommateurs principaux :** [`common_screens`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md), les écrans `cnc_shared` (jog, statut, macros, paramètres) et les écrans spécifiques au firmware (FluidNC, grbl, grblHAL).  
**Dépendances principales :** [`ui_core`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) (`UIManager`, `ThemeStyles`, jetons de thème), la plateforme centrale (FreeRTOS, LVGL) et [`Input_system`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) (événements d'encodeur/bouton matériel).

> ⚠️ **Contrainte de threads LVGL :** toutes les méthodes des composants doivent être appelées depuis le Core 1 (la tâche LVGL). La seule exception est `RotaryBaseComponent::handleEncoderEvent()`, qui utilise un mutex FreeRTOS pour accumuler en toute sécurité les pas d'encodeur provenant de l'ISR avant de les diffuser sur la tâche LVGL.

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph ui_components["ui_components (main/display/components/)"]
        RBC["RotaryBaseComponent\n(classe de base abstraite)"]
        CMC["CircularMenuComponent"]
        LMC["ListMenuComponent"]
        PC["PanelComponent"]
        VBC["VirtualButtonsComponent"]
        CKC["customKeyboard\n(namespace)"]

        RBC -->|hérite de| CMC
        RBC -->|hérite de| LMC
        RBC -->|hérite de| PC
    end

    subgraph ui_core["ui_core"]
        UM["UIManager\n(ui_manager global)"]
        TS["ThemeStyles\napplyTextareaCursorStyle()"]
    end

    subgraph input["Système d'entrée (BSP)"]
        ENC["Encodeur matériel\nLV_EVENT_KEY / CONTROL_FAMILY_ENCODER"]
        BTN["Boutons matériels\nLV_EVENT_KEY"]
        SWT["Interrupteur matériel\nLV_EVENT_SWITCH_*"]
        POT["Potentiomètre\nvaleur ADC"]
    end

    subgraph screens["Couche d'écrans"]
        CS["Écrans communs"]
        CNC["Écrans spécifiques CNC"]
    end

    CMC --> UM
    LMC --> UM
    PC  --> UM
    VBC --> UM
    CKC --> TS

    ENC --> RBC
    BTN --> VBC
    SWT --> VBC
    POT --> VBC

    CS  --> CMC
    CS  --> LMC
    CS  --> PC
    CS  --> VBC
    CS  --> CKC
    CNC --> CMC
    CNC --> LMC
    CNC --> PC
    CNC --> VBC
```

---

## Hiérarchie des composants

```mermaid
classDiagram
    class RotaryBaseComponent {
        <<abstract>>
        -lv_obj_t* parent_
        -ESP3DScreenType screen_id_
        -SemaphoreHandle_t mutex_
        -int32_t accumulated_steps_
        -int64_t last_event_time_
        -int64_t debounce_threshold_
        +handleEncoderEvent(lv_event_t*) void
        +setDebounceThreshold(int64_t) void
        +setAccumulationLimits(int32_t, int32_t) void
        #processEncoderStep(int32_t, int32_t, int32_t)* void
        #onEncoderProcessingStart(int32_t, int32_t) void
        #onEncoderProcessingEnd(int32_t, int32_t) void
    }

    class CircularMenuComponent {
        -CircularMenuData data_
        -int32_t orientation_
        -uint8_t encoder_enabled_index_
        -MenuMemory[] menu_memories_$
        +CircularMenuComponent(lv_obj_t*, ESP3DScreenType, circular_menu_conf_t&, int32_t)
        +updateOrientation(int32_t) void
        +updateThemeColor() void
        +simulate_click(int32_t) void
        +releaseSection(int32_t) void
        +get_current_section() int32_t
        +enableEncoderFor(uint8_t) void
        +update_section_icon(int32_t, lv_image_dsc_t*) void
        +updateSectionTranslatableText(int32_t, ESP3DLabel) void
        +updateTranslations() void
        +countEnabledSections() uint32_t
        +getVisualIndex(int32_t) int32_t
        +showMenu() void
        +prepareForDestruction() void
        #processEncoderStep(int32_t, int32_t, int32_t) void
    }

    class ListMenuComponent {
        -lv_obj_t* list_container_
        -lv_obj_t* main_container_
        -const void* item_list_
        -uint32_t item_count_
        -int32_t selected_index_
        -list_node_t* head_
        -list_node_t* tail_
        -uint32_t visible_lines_
        +move_to_index(int32_t) void
        +move_up() void
        +move_down() void
        +get_selected_index() int32_t
        +updateItemList(const void*, uint32_t, uint32_t) bool
        +refresh_visible_items() void
        +refresh_single_item(int32_t) void
        +forceFooterDisplay(bool) void
        +setFooterActionZoneEnabled(bool, uint32_t) void
        +setEncoderInterceptCallback(cb, void*) void
        +prepareForDestruction() void
        #processEncoderStep(int32_t, int32_t, int32_t) void
    }

    class PanelComponent {
        -PanelItem[] items_
        -int32_t focused_item_id_
        -uint8_t encoder_mode_
        -panel_callback_t global_callback_
        +addItem(lv_obj_t*, vector~string~, bool) int32_t
        +removeItem(int32_t) bool
        +disableItem(int32_t, bool) bool
        +setFocusedItem(int32_t) bool
        +getFocusedItem() int32_t
        +getCurrentValue(int32_t) string
        +updateItemText(int32_t, string) bool
        +enableEncoderFor(uint8_t) void
        +activateItem(int32_t) bool
        +prepareForDestruction() void
        #processEncoderStep(int32_t, int32_t, int32_t) void
    }

    class VirtualButtonsComponent {
        -lv_obj_t* buttons_[BUTTONS_NB]
        -lv_obj_t* icons_[BUTTONS_NB]
        -virtual_button_conf_t configs_[BUTTONS_NB]
        -int32_t orientation_
        +update_button(int32_t, lv_image_dsc_t*, bool) void
        +show_button(int32_t, bool) void
        +simulate_click(int32_t) void
        +updateOrientation(int32_t) void
        +updateThemeColor() void
        +attachSwitchEmulation(lv_obj_t*, uint32_t, bool)$ void
        +emitEncoderStep(int32_t)$ void
        +resetEncoderSteps()$ bool
        +getSwitchPosition()$ uint32_t
        +getPotValue()$ uint32_t
        +prepareForDestruction() void
    }

    class customKeyboard {
        <<namespace>>
        +create(KeyboardConfig&) lv_obj_t*
        +set_type(lv_obj_t*, KeyboardType) void
        +set_textarea(lv_obj_t*, lv_obj_t*) void
        +get_type(lv_obj_t*) KeyboardType
        +destroy(lv_obj_t*) void
        +finalize_numeric_input(lv_obj_t*, bool) void
    }

    RotaryBaseComponent <|-- CircularMenuComponent
    RotaryBaseComponent <|-- ListMenuComponent
    RotaryBaseComponent <|-- PanelComponent
```

---

## Composants

### 1. RotaryBaseComponent

**Fichier :** `main/display/components/rotary_base_component.h`

La base abstraite sur laquelle s'appuient tous les composants pilotés par l'encodeur. Elle gère en toute sécurité la frontière entre l'ISR et la tâche LVGL à l'aide d'un mutex FreeRTOS, accumule les ticks d'encodeur rapides avec un debounce configurable et les diffuse par lots contrôlés via la méthode purement virtuelle `processEncoderStep()`.

**Responsabilités principales :**
- Accumulation des pas en toute sécurité vis-à-vis des threads à partir des événements ISR de l'encodeur (`handleEncoderEvent`)
- Filtrage du debounce (seuil configurable, valeur par défaut optimisée pour le matériel du boîtier de commande)
- Diffusion par lots : appelle `onEncoderProcessingStart` → `processEncoderStep` par pas → `onEncoderProcessingEnd`
- Conserve `screen_id_` afin que les classes dérivées puissent persister l'état par écran

**Contrat de conception pour les classes dérivées :**

| Méthode | Obligatoire | Objectif |
|---|---|---|
| `processEncoderStep(direction, step_number, total_steps)` | **Oui** | Traiter un tick d'encodeur |
| `onEncoderProcessingStart(direction, total_steps)` | Non | Préparation de l'UI avant le lot (p. ex. supprimer les animations) |
| `onEncoderProcessingEnd(direction, total_steps)` | Non | Finalisation après le lot (p. ex. persister l'état) |

**Flux de diffusion des événements d'encodeur :**

```mermaid
sequenceDiagram
    participant ISR as ISR de l'encodeur (Core 0)
    participant RBC as RotaryBaseComponent
    participant Derived as Composant dérivé
    participant LVGL as LVGL (Core 1)

    ISR->>RBC: handleEncoderEvent(e)
    RBC->>RBC: Acquérir le mutex
    RBC->>RBC: Accumuler les pas (avec debounce)
    RBC->>RBC: Libérer le mutex
    RBC->>RBC: processAccumulatedSteps()
    RBC->>Derived: onEncoderProcessingStart(direction, total)
    loop Pour chaque pas accumulé
        RBC->>Derived: processEncoderStep(direction, step_n, total)
        Derived->>LVGL: Mettre à jour les objets UI
    end
    RBC->>Derived: onEncoderProcessingEnd(direction, total)
```

---

### 2. CircularMenuComponent

**File:** `main/display/components/circular_menu_component.h`

Un menu radial basé sur des sections, rendu sur un canevas circulaire. Les sections sont réparties uniformément autour de l'anneau ; un arc en surbrillance et une étiquette centrale indiquent la sélection actuelle. Prend en charge à la fois la navigation par encodeur matériel et — lorsque `ESP3D_HARDWARE_ENCODER_FEATURE` n'est pas défini — une poignée de glissement angulaire pour les cartes tactiles uniquement.

**Configuration macros:**

| Macro | Description |
|---|---|
| `TRANSLATABLE_SECTION(icon, label, press_cb, release_cb, lockable)` | Section utilisant la traduction `ESP3DLabel` |
| `RAW_TEXT_SECTION(icon, text, press_cb, release_cb, lockable)` | Section utilisant une étiquette en chaîne brute |
| `TRANSLATABLE_CUSTOM_SECTION(...)` | Section traduisible avec couleur et mode de couleur personnalisés |
| `RAW_TEXT_CUSTOM_SECTION(...)` | Section en texte brut avec couleur et mode de couleur personnalisés |

**Key types:**

```c
// Single section descriptor
typedef struct {
    UIItemType       type;                // Image | Hidden
    const void      *img_path;            // lv_image_dsc_t pointer
    TextType         text_type;           // Translatable | Raw
    ESP3DLabel       translatable_label;
    std::string      raw_text;
    void (*on_press)(int32_t section_id);
    void (*on_release)(int32_t section_id, uint32_t duration_ms);
    bool             isLockable;
    uint32_t         color;               // RGB
    MenuColorType    color_mode;          // Theme | CustomDarker
    bool             enabled;             // v2.1: runtime enable/disable
} circular_menu_section_conf_t;
```

**Activation/désactivation d'une section (v2.1) :** le champ `enabled` masque une section de la disposition visuelle sans la retirer du tableau de configuration. Utilisez `countEnabledSections()` pour obtenir le nombre visuel et `getVisualIndex(section_id)` pour faire correspondre un index de configuration à sa position dans la disposition visuelle.

**Mémoire des sections :** la dernière section active pour chaque `ESP3DScreenType` est enregistrée dans le vecteur statique `menu_memories_`, afin que le retour sur un écran rétablisse automatiquement la sélection précédente.

**Modes de couleur :**

| `MenuColorType` | État normal | État enfoncé |
|---|---|---|
| `Theme` | `ESP3D_MENU_ICON_COLOR` (jeton de thème) | Teinte de thème plus claire |
| `CustomDarker` | champ `color` | Teinte plus foncée du champ `color` |

**Cycle de vie de la section :**

```mermaid
stateDiagram-v2
    [*] --> Idle: showMenu()
    Idle --> Pressed: callback on_press
    Pressed --> Released: callback on_release
    Released --> Idle
    Idle --> NextSection: Pas d'encodeur / glissement
    NextSection --> Idle
    Idle --> Disabled: update_section_type(Hidden)\nou enabled=false
    Disabled --> Idle: update_section_type(Image)\nou enabled=true
```

**Modes d'index de l'encodeur :**

| `encoder_enabled_index_` | Comportement |
|---|---|
| `ESP3D_MENU_SELECTION (0)` | L'encodeur fait défiler la sélection entre les sections |
| Autre index | L'encodeur envoie des événements d'édition de valeur via le callback `on_encoder_event` |

**Disque central = OK (a14) :** le disque central (`data_.center_disk`) est cliquable. Un appui enfonce puis relâche la section actuellement sélectionnée, exactement comme le bouton OK (`onCenterDiskEvent()` → `simulate_click()` / `releaseSection()`). Le relâchement va toujours vers la section qui a été enfoncée, même si la sélection a changé entre-temps. Un appui est ignoré, et l'état enfoncé du disque est retiré, lorsqu'aucune section n'est sélectionnée ou que l'action n'est pas autorisée. Seul le disque est cliquable, pas l'anneau central, ce qui laisse libre la bande de la poignée de glissement réservée au tactile.

**Retour visuel d'enfoncement (a14) :** tant qu'une section est enfoncée (toucher sur son icône, sur le disque central ou sur le bouton OK), `setPressedFeedback()` assombrit le secteur de sélection (`inner_arc`) et le disque central de 30 % vers le noir (`CIRCULAR_MENU_PRESSED_DARKEN`). La couleur plus foncée est calculée au moment de l'enfoncement à partir du remplissage actuel et définie comme style local `LV_STATE_PRESSED`, ce qui fonctionne avec tous les thèmes et avec des couleurs par section. Les filtres de couleur LVGL ne peuvent pas être utilisés : `LV_USE_COLOR_FILTER` vaut 0 dans le `lv_conf.h` de chaque carte (voir [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)).

**Géométrie de la sélection (a14) :** le remplissage de la section sélectionnée laisse le même espace des deux côtés (bordure extérieure, anneau central), égal à l'espace entre l'anneau et le disque central, de sorte que les trois espaces sont identiques par construction (cela remplace le réglage `ESP3D_CIRCULAR_MENU_ARC_WIDTH_TRIM` par résolution). Un second arc lumineux (`data_.inner_glow`) est dessiné par-dessus l'anneau central et reproduit la lueur extérieure (angles, opacité, couleur) via `syncInnerGlow()`, de sorte que la section sélectionnée est encadrée sur ses deux bords.

**Poignée de glissement tactile (sans encodeur matériel) :** lorsque `ESP3D_HARDWARE_ENCODER_FEATURE` n'est pas défini, une poignée de glissement est affichée près du centre de l'anneau. En mode sélection, la poignée suit l'angle absolu du doigt et sélectionne directement la section dont la part d'arc contient cet angle (`getSectionAtAngle()`). Dans le sous-mode d'édition de valeur, elle revient à un pas relatif par delta via `processEncoderStep()`.

---

### 3. ListMenuComponent

**Fichier:** `main/display/components/list_menu_component.h`

Une liste défilable verticalement, appuyée sur un rendu virtuel minimal basé sur une liste chaînée. Seules les lignes visibles sont matérialisées en objets LVGL (`list_node_t`) ; le défilement réutilise les nœuds via `add_node` / `remove_head` / `remove_tail` afin de rester économe en mémoire sur le tas mémoire limité de l'ESP32.

**Fenêtre de rendu virtuel :**

```mermaid
graph LR
    head["head_\n(list_node_t*)"] --> N0["Nœud 0\nconteneur\nitem_idx = top_index_"]
    N0 --> N1["Nœud 1\nconteneur\nitem_idx"]
    N1 --> Ndots["… nœuds visible_lines_ …"]
    Ndots --> tail["tail_\n(list_node_t*)"]
```

**Layout zones:**

```
┌──────────────────────────────────┐
│  ▲   Title Text                  │  ← title_container_  (optional UP button)
├──────────────────────────────────┤
│  Item 0   (selected highlight)   │
│  Item 1                          │  ← list_container_   (visible_lines_ nodes)
│  Item N                          │
├──────────────────────────────────┤
│  [action zone]        ▼          │  ← footer_container_ (optional)
└──────────────────────────────────┘
```

**Callbacks d'affichage et de clic :**

```c
// Renders one item into a list node container
void (*display_cb)(lv_obj_t *node_container,
                   const void *item, void *user_data, void *extra);

// Called when an item is clicked / confirmed
void (*click_cb)(const void *item, void *user_data, void *extra);
```

**Interception de l'encodeur :** un `encoder_intercept_cb_t` facultatif peut capturer les pas de l'encodeur avant l'exécution de la logique par défaut de déplacement vers le haut / vers le bas, ce qui permet le mode de réordonnancement (utilisé dans l'écran des macros).

**Modes du pied de page :**

| API | Effet |
|---|---|
| `forceFooterDisplay(true)` | Afficher le pied de page même lorsque la liste tient sur une seule page |
| `update_footer_text(text)` | Définir un symbole / une étiquette d'action dans le pied de page |
| `setFooterActionZoneEnabled(true, n)` | Diviser le pied de page : zone d'action tactile à gauche + flèche DOWN à droite ; raccorde l'émulation de switch lorsque n ≥ 2 |

---

### 4. PanelComponent

**Fichier:** `main/display/components/panel_component.h`

Un panneau d'objets LVGL quelconques (`PanelItem`) entre lesquels l'encodeur peut se déplacer et qu'il peut modifier. Contrairement à la liste, les éléments sont disposés manuellement par l'écran parent ; le composant ne gère que le focus, le défilement des valeurs et les deux modes de l'encodeur.

**Modes de l'encodeur :**

| Constante | Valeur | Comportement de l'encodeur |
|---|---|---|
| `PANEL_NAVIGATION_MODE` | 0 | Déplacer le focus entre les éléments |
| `PANEL_EDITING_MODE` | 1 | Parcourir la liste de valeurs de l'élément focalisé |

**Callback unifié :**

```c
typedef void (*panel_callback_t)(
    int32_t           item_id,
    PanelCallbackType type,    // ON_CHANGE | ON_FOCUS | ON_ACTIVE | ON_STANDBY
    const std::string &value,  // current raw value (populated for ON_CHANGE only)
    int32_t           direction
);
```

**Machine à états des éléments :**

```mermaid
stateDiagram-v2
    [*] --> Unfocused: addItem()
    Unfocused --> Focused: navigateToNextItem()\nou setFocusedItem()
    note right of Focused: callback ON_FOCUS déclenché
    Focused --> Active: enableEncoderFor(EDITING_MODE)\nou activateItem()
    note right of Active: callback ON_ACTIVE déclenché
    Active --> Active: processEncoderStep() fait défiler la valeur
    note right of Active: callback ON_CHANGE à chaque pas
    Active --> Focused: enableEncoderFor(NAVIGATION_MODE)
    note right of Focused: callback ON_STANDBY déclenché
    Focused --> Disabled: disableItem(true)
    Disabled --> Unfocused: disableItem(false)
```

**a14 changes:**

- `setFocusedItem(item_id, silent = false)` : `silent = true` saute le bip de changement de focus. Les écrans l'utilisent lorsqu'ils restaurent le focus à la création, après qu'`addItem()` a mis automatiquement le focus sur le premier élément (écran de jog, écrans de sonde).
- Le dernier focus et le dernier mode rendus (`last_rendered_focus_id_`, `last_rendered_mode_`) sont des membres propres à chaque instance. Ils étaient auparavant des valeurs `static` au niveau de la fonction, partagées par tous les panneaux ; comme les identifiants d'éléments recommencent à 0 dans chaque panneau, le premier rendu du focus d'un nouveau panneau pouvait être ignoré.
- Réactiver un élément réapplique son style actuel (par défaut, focalisé ou actif). La désactivation forçait l'étiquette vers la couleur désactivée, et rien ne la restaurant tant que le focus ne changeait pas.
- Si le focus est perdu (par exemple si tous les éléments ont été désactivés en même temps), la navigation revient au premier élément activé, de sorte que l'encodeur se rétablit au lieu de rester inactif.

---

### 5. VirtualButtonsComponent

**File:** `main/display/components/virtual_buttons_component.h`

Affiche `BUTTONS_NB` boutons à l'écran (définis par carte dans `board_config.h`) qui reproduisent leurs homologues matériels. Sert aussi de passerelle pour l'émulation tactile des fonctions matérielles absentes des cartes d'entrée de gamme.

**Configuration macros:**

| Macro | Position | ID du bouton HW |
|---|---|---|
| `BUTTON_1(icon, press_cb, release_cb, lockable)` | Left (`ESP3D_BOTTOM_BUTTON_POSITION_LEFT`) | 0 |
| `BUTTON_2(icon, press_cb, release_cb, lockable)` | Centre (`ESP3D_BOTTOM_BUTTON_POSITION_CENTER`) | 1 |
| `BUTTON_3(icon, press_cb, release_cb, lockable)` | Right (`ESP3D_BOTTOM_BUTTON_POSITION_RIGHT`) | 2 |
| `BUTTON_1_OK(press_cb, release_cb)` | Gauche | 0 — icône OK pré-câblée |
| `BUTTON_x_EMPTY()` | N'importe laquelle | -1 (aucun mappage HW) |

**Colour modes:**

| `ButtonColorType` | Description |
|---|---|
| `Theme` | Utilise le jeton de thème `ESP3D_MENU_ICON_COLOR` |
| `CustomDarker` | RGB personnalisé ; pressé = teinte plus foncée |
| `CustomFilled` | RGB personnalisé avec fond rempli |

**Aides statiques d'émulation tactile exclusive :**

| Méthode | Objectif |
|---|---|
| `attachSwitchEmulation(target, cycle_count, affordance)` | Fait basculer par appui n'importe quel objet LVGL pour parcourir l'interrupteur virtuel. Sans effet lorsque `ESP3D_HARDWARE_SWITCH_FEATURE` est défini. |
| `emitEncoderStep(steps)` | Injecte un événement de pas d'encodeur synthétique — utilisé par les écrans d'édition de valeur sur matériel tactile seul |
| `resetEncoderSteps()` | Réinitialise le compteur de pas accumulé |
| `getSwitchPosition()` | Retourne la position actuelle du commutateur (matériel ou émulé) |
| `getPotValue()` | Retourne la valeur ADC actuelle du potentiomètre (matériel ou émulé) |

**Flux des événements des boutons matériels :**

```mermaid
sequenceDiagram
    participant HW as Hardware Button (BSP)
    participant VBC as VirtualButtonsComponent
    participant Screen as Parent Screen

    HW->>VBC: LV_EVENT_KEY (hardware_button_safe_handler)
    VBC->>VBC: Check is_prepared_for_destruction_
    VBC->>VBC: Check isActionAllowed(btn_idx)
    VBC->>VBC: applyPressedState(btn_idx)
    VBC->>Screen: configs_[n].on_press(btn_idx, user_data)
    note over VBC: On release event ...
    VBC->>VBC: applyNormalState(btn_idx)
    VBC->>Screen: configs_[n].on_release(btn_idx, duration_ms, user_data)
```

---

### 6. customKeyboard (espace de noms)

**Fichiers:** `main/display/components/custom_keyboard_component.h/.cpp`

Un espace de noms d'usine sans état qui crée des claviers LVGL `lv_buttonmatrix` liés à une `lv_textarea` cible. Les données du clavier (type, callbacks, référence de la textarea) sont stockées dans le `user_data` du buttonmatrix sous forme de la structure interne `KeyboardData`.

**`KeyboardConfig` — paramètres de création :**

```cpp
struct KeyboardConfig {
    lv_obj_t*    parent;               // Parent container for keyboard
    lv_obj_t*    textarea;             // Target textarea to write to
    KeyboardType initial_type;         // Initial keyboard layout
    on_ok_cb_t   on_ok;               // Reserved (OK handled by physical button)
    on_cancel_cb_t on_cancel;         // Reserved (Cancel handled by physical button)
    void*        user_data;
    bool         allow_leading_zeros;  // true = PIN mode (preserve "0042" as-is)
};
```

**Types de clavier :**

| `KeyboardType` | Lignes | Description |
|---|---|---|
| `NumericIntPos` | 4 | 0–9, retour arrière, flèches du curseur |
| `NumericFloatNeg` | 4 | 0–9, `.`, `-`, retour arrière, flèches du curseur |
| `NumericListFloat` | 4 | 0–9, `.`, `;` séparateur de liste, retour arrière, flèches du curseur |
| `NumericListInt` | 4 | 0–9, `;` séparateur de liste, retour arrière, flèches du curseur |

**Touche de bascule mm/in (a14) :** `enable_unit_toggle(keyboard, inch, cb, user_data)` bascule un clavier de liste (`NumericListFloat` ou `NumericListInt` uniquement) vers une disposition comportant une touche `mm` / `in` à côté de la touche retour arrière. L'étiquette de la touche indique l'unité vers laquelle basculer (l'unité édifiée est dans le titre). Appuyer dessus permute l'étiquette, puis appelle `cb(inch, user_data)`, qui permute le contenu de la textarea ; la touche n'insère jamais de texte. La touche est un bouton système. Après `lv_buttonmatrix_set_ctrl_map()`, les boutons système sont à nouveau marqués, car cet appel réinitialise les drapeaux par bouton. Utilisé par `input_screen` pour les listes de pas de jog / de vitesse d'avance par unité ([jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)).
| `AlphanumericABC` | 5 | A–Z majuscules + bascules `[abc]` + `[1#]` |
| `Alphanumericabc` | 5 | a–z minuscules + bascules `[ABC]` + `[1#]` |
| `AlphanumericNum` | 5 | 0–9 + symboles + bascule de retour aux lettres (mémorise le dernier mode lettres) |

**Machine à états des types de clavier :**

```mermaid
stateDiagram-v2
    [*] --> ABC: initial_type=AlphanumericABC
    [*] --> abc: initial_type=Alphanumericabc
    [*] --> Num: initial_type=AlphanumericNum
    [*] --> IntPos: initial_type=NumericIntPos
    [*] --> FloatNeg: initial_type=NumericFloatNeg
    [*] --> ListFloat: initial_type=NumericListFloat
    [*] --> ListInt: initial_type=NumericListInt

    ABC --> abc: "[abc]" pressée
    abc --> ABC: "[ABC]" pressée
    ABC --> Num: "[1#]" pressée\nlast_letter_mode = ABC
    abc --> Num: "[1#]" pressée\nlast_letter_mode = abc
    Num --> ABC: "[ABC]" pressée
    Num --> abc: "[abc]" pressée
```

**Classes visuelles des boutons :**

| Classe | Arrière-plan | Couleur du texte | Quand elle est appliquée |
|---|---|---|---|
| Caractère normal | `ESP3D_SCREEN_BACKGROUND_COLOR` (sombre) | `ESP3D_SCREEN_BACKGROUND_TEXT_COLOR` (clair) | État par défaut |
| Bouton système | `ESP3D_SCREEN_BACKGROUND_TEXT_COLOR` (clair) | `ESP3D_SCREEN_BACKGROUND_COLOR` (sombre) | Retour arrière, flèches, `ABC`, `abc`, `1#`, espace, `;`, `mm`, `in` |
| Appuyé (tous) | `ESP3D_ACCENT_SELECT_COLOR` | Clair | `LV_STATE_PRESSED` |

**Validation de la saisie numérique (`validate_numeric_input`) — règles appliquées dans l'ordre après chaque frappe :**

1. Saisie vide → `"0"` (sauf mode PIN / `allow_leading_zeros`)
2. Supprimer les points décimaux en double (garder le premier)
3. `.` en tête → préfixer par `"0"` (p. ex. `"."` → `"0."`)
4. Préfixe `"-."` → changer en `"-0."`
5. Supprimer les zéros de tête sauf s'ils précèdent un `.` ou en mode PIN (p. ex. `"01"` → `"1"`, `"0.5"` reste inchangé)
6. `"-"` alone → `"-0"`

**`finalize_numeric_input(textarea, allow_leading_zeros)` — normalise les cas limites lors de l'appui sur OK :**

| Entrée | Sortie |
|---|---|
| `""`, `"."`, `"-."` | `"0"` |
| `"-0"`, `"-0."`, `"0."` | `"0"` |
| `"-0.000…"` (que des zéros, négatif) | `"0"` |
| `"123."` (point décimal en fin de chaîne) | `"123"` |
| Toute valeur en mode PIN (`allow_leading_zeros=true`) | Aucune modification |

---

## Flux de données : de l'événement de l'encodeur à la mise à jour de l'interface

```mermaid
flowchart TD
    A["BSP encoder ISR\n(Core 0)"] -->|"LV_EVENT_KEY\n(CONTROL_FAMILY_ENCODER)"| B

    subgraph Core1["LVGL Task - Core 1"]
        B["RotaryBaseComponent\n::handleEncoderEvent()"]
        B -->|"mutex acquire\naccumulate steps\nmutex release"| C
        C["processAccumulatedSteps()"]
        C --> D{Active component\nencoder mode}
        D -->|"CircularMenu\nselection mode"| E["navigateToNextSection()\nhighlight arc + centre text"]
        D -->|"Panel\nediting mode"| F["editCurrentItem()\ncycle value list"]
        D -->|"List\nnavigation"| G["move_up() / move_down()\nslide virtual window"]
        E --> H["LVGL render invalidation"]
        F --> H
        G --> H
    end

    H -->|"next flush cycle"| I["Display Driver\n(SPI / RGB / I80)"]
```

## Cycle de vie et sécurité de la destruction

Tous les composants partagent un schéma de destruction en deux phases afin d'éviter les use-after-free dans les callbacks d'événements LVGL :

```mermaid
sequenceDiagram
    participant Screen as Écran parent
    participant Comp as Composant
    participant LVGL as LVGL

    Screen->>Comp: prepareForDestruction()
    Comp->>Comp: is_prepared_for_destruction_ = true
    note over Comp: Tous les callbacks d'événement vérifient maintenant ce drapeau et sortent immédiatement
    Screen->>LVGL: cleanup_timer_cb se déclenche (sûr pour le timer)
    LVGL->>Comp: ~Destructor()
    Comp->>LVGL: lv_obj_del(container)
    Comp->>Comp: Libération de la mémoire allouée\n(sections, nœuds, éléments, etc.)
```

> ⚠️ **Ne détruisez jamais directement les objets de composants à l'intérieur des callbacks LVGL.** Utilisez toujours un `cleanup_timer_cb` — voir [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) pour le modèle de référence utilisé par tous les écrans.

L'indicateur `is_valid_` empêche d'agir sur des composants partiellement construits si le constructeur lève une exception (p. ex. échec d'allocation sur un tas fragmenté).

---

## Pattern d'intégration : plusieurs composants sur un seul écran

```mermaid
graph TD
    subgraph Screen["Example CNC Screen - Core 1"]
        create["create()"] --> CM["CircularMenuComponent\nmain navigation ring"]
        create --> VB["VirtualButtonsComponent\n3 physical buttons"]
        create --> KB["customKeyboard::create()\nshown as input overlay on demand"]

        CM  -->|"on_press / on_release callbacks"| SH["Screen handler\nsimulate_click / releaseSection"]
        VB  -->|"on_press / on_release callbacks"| SH2["Screen handler\naction dispatch"]
        KB  -->|"LV_EVENT_CLICKED (buttonmatrix)"| TA["lv_textarea (linked)"]

        SH  --> VAL["ESP3DValues update\n(observable system)"]
        SH2 --> VAL
        VAL --> SUB["Subscriber callbacks\n→ UI refresh on value change"]
    end
```

---

## Références croisées

| Sujet | Document |
|---|---|
| Création, enregistrement et navigation des écrans : aperçu | [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| Transitions d'écran sûres basées sur les timers | [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| BSP du codeur / bouton / interrupteur / potentiomètre matériel | [`Input_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) |
| Jetons de thème, `ThemeStyles`, fonctions de style `apply*` | [`ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| Jetons de couleur du thème (constantes `ESP3D_*`, 26 jetons sémantiques) | [`theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) |
| Ressources d'images et de polices chargées par les composants | [`development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) |
| `UIManager`, `ESP3DXUi`, intégration du pilote d'affichage | [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) |
