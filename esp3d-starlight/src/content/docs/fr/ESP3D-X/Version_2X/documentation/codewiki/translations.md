---
title: "Module de service de traduction"
---

# Module de service de traduction

Le **service de traduction** fournit, à l'exécution, un support multilingue de l'interface utilisateur pour le firmware du boîtier de commande ESP3D-X. Il sert les chaînes traduites depuis des blocs LNG1 mappés en mémoire, stockés dans la partition flash `ui_resources`, avec, pour chaque étiquette, un repli vers les chaînes anglaises compilées directement dans la `.rodata` du firmware. Aucune copie de chaîne dans le tas n'est jamais effectuée pendant le fonctionnement normal.

---

## Table des matières

1. [Aperçu de l'architecture](#aperçu-de-larchitecture)
2. [Fichiers clés](#fichiers-clés)
3. [Format binaire des blocs LNG1](#format-binaire-du-blob-lng1)
4. [Système de table d'identifiants](#système-de-table-didentifiants)
5. [Cycle de vie du service](#cycle-de-vie-du-service)
6. [Flux de recherche de traduction](#flux-de-recherche-de-traduction)
7. [Gestion de la liste des langues](#gestion-de-la-liste-des-langues)
8. [Mise à jour des packs de langue depuis la carte SD](#mise-à-jour-des-packs-de-langue-depuis-la-carte-sd)
9. [Structures de données](#structures-de-données)
10. [Référence de l'API publique](#référence-de-lapi-publique)
11. [Constantes de configuration](#constantes-de-configuration)
12. [Considérations mémoire](#considérations-mémoire)
13. [Créer un pack de langue](#création-dun-pack-de-langue)
14. [Modules associés](#modules-liés)

---

## Aperçu de l'architecture

Le système de traduction fonctionne sur trois couches :

```mermaid
graph TD
    subgraph FW["Firmware (compilé)"]
        EN["esp3d_translations_english()\n.rodata - zéro DRAM"]
        DEFS["esp3d_translations_defs.inc\nesp3d_system_translations_defs.inc\nesp3d_target_translations_defs.inc\n(définitions X-macro)"]
        IDMAP["ESP3DTranslationIdMap[]\nfile_id ↔ ESP3DLabel\n(flash, pas DRAM)"]
    end

    subgraph PART["Partition ui_resources (flash mappée en mémoire)"]
        SLOT1["bloc lang1\n(format LNG1)"]
        SLOT2["bloc lang2\n(format LNG1)"]
        SLOT3["bloc lang3\n(format LNG1)"]
    end

    subgraph SVC["ESP3DTranslationService"]
        BEGIN["begin()\nlire le réglage → parcourir les slots → épingler le bloc"]
        LOOKUP["lookup()\nrecherche binaire dans le bloc\nrepli → english()"]
        TRANSLATE["translate(label, ...)\nformater la chaîne ou renvoyer un pointeur"]
        LIST["getLanguagesList()\nparcourir les en-têtes de slots"]
    end

    subgraph SETTINGS["ESP3DSettings (NVS)"]
        LANG_SETTING["esp3d_ui_language\n(chaîne de code de langue)"]
    end

    subgraph SD["Carte SD (facultatif)"]
        LNG_FILE["fichiers INI ui_*.lng"]
    end

    subgraph UPDATE["Chemin de mise à jour SD"]
        PARSE["lngPackIniCallback()"]
        BUILD["tampon LngPackBuild\n(~9 Ko de tas, allocation unique)"]
        WRITE["esp3d_resources_write_blob()"]
    end

    subgraph UI["Écrans de l'interface"]
        LANG_SCR["languages_screen.cpp\n(sélection + application)"]
        ALL_SCR["Tous les autres écrans\n(esp3dTranslationService.translate)"]
    end

    DEFS --> EN
    DEFS --> IDMAP
    LANG_SETTING --> BEGIN
    SLOT1 & SLOT2 & SLOT3 --> BEGIN
    BEGIN --> LOOKUP
    EN --> LOOKUP
    LOOKUP --> TRANSLATE
    SLOT1 & SLOT2 & SLOT3 --> LIST
    LIST --> LANG_SCR
    TRANSLATE --> ALL_SCR
    LANG_SCR --> LANG_SETTING

    LNG_FILE --> PARSE --> BUILD --> WRITE
    WRITE --> SLOT1
```

Au démarrage, `begin()` lit le code de langue persisté depuis NVS, parcourt les trois emplacements de partition et fixe le pointeur de blob correspondant. Tous les appels ultérieurs à `translate()` effectuent une recherche binaire dans ce blob ; les libellés absents du blob reviennent à la table anglaise compilée. Aucune donnée de chaîne n'est jamais copiée en DRAM.

---

## Fichiers clés

| Fichier | Rôle |
|---|---|
| `main/modules/translations/esp3d_translation_service.h` | Déclaration de la classe `ESP3DTranslationService` |
| `main/modules/translations/esp3d_translation_service.cpp` | Implémentation du service, validation du blob, chemin de mise à jour SD |
| `main/display/esp3d_translations_id_map.h` | `ESP3DTranslationIdEntry`, `ESP3DTranslationIdMap[]`, fonctions utilitaires de recherche |
| `main/display/esp3d_lang_packs.h` | Constantes générées du nombre d'emplacements et des ID djb2 (`ESP3D_LANG_SLOT_*`) |
| `main/display/esp3d_translations_list.h` | Énumération `ESP3DLabel` (une valeur par chaîne traduisible) |

Les fichiers `.inc` inclus par `esp3d_translations_id_map.h` sont des tables X-macro générées par le système de build :

| Fichier `.inc` | Portée |
|---|---|
| `esp3d_translations_defs.inc` | Libellés d'interface courants |
| `esp3d_system_translations_defs.inc` | Libellés système/communication |
| `esp3d_target_translations_defs.inc` | CNC-target-specific labels |

---

## Format binaire du blob LNG1

Chaque emplacement de langue dans la partition `ui_resources` stocke exactement un blob LNG1. Le format est little-endian et doit correspondre à `tools/build_scripts/lang_packs.py`.

### Disposition des octets

```
┌─────────────────────────────────────────────┐  offset 0
│  LangBlobHeader  (40 bytes, packed)          │
│    magic[4]   = "LNG1"                       │
│    code[8]    = language code, NUL-padded    │
│    name[24]   = display name UTF-8, NUL-pad  │
│    count      = uint16_t  number of entries  │
│    reserved   = uint16_t  (must be 0)        │
├─────────────────────────────────────────────┤  offset 40
│  LangBlobEntry × count  (4 bytes each)       │
│    file_id   = uint16_t  (sorted ascending)  │
│    offset    = uint16_t  → string in blob    │
│  …                                           │
├─────────────────────────────────────────────┤  offset 40 + count×4
│  String pool                                 │
│  NUL-terminated UTF-8 strings               │
│  Last byte of blob MUST be NUL              │
└─────────────────────────────────────────────┘  offset blobSize-1
```

### Définitions de structures

```cpp
#pragma pack(push, 1)
struct LangBlobHeader {
    char magic[4];      // 'LNG1'
    char code[8];       // language code, NUL-padded (e.g. "fr")
    char name[24];      // display name, NUL-padded UTF-8
    uint16_t count;     // number of entries
    uint16_t reserved;
};
struct LangBlobEntry {
    uint16_t file_id;   // l_X numeric id
    uint16_t offset;    // byte offset from blob start to NUL-terminated string
};
#pragma pack(pop)

static_assert(sizeof(LangBlobHeader) == 40, "LNG1 header must be 40 bytes");
static_assert(sizeof(LangBlobEntry)  ==  4, "LNG1 entry must be 4 bytes");
```

### Règles de validation (imposées par `validateLangBlob()`)

| Règle | Détail |
|---|---|
| Taille minimale | ≥ `sizeof(LangBlobHeader)` (40 octets) |
| Mot magique | `hdr->magic == "LNG1"` |
| Non vide | `hdr->count > 0` |
| Entrées contenues | `40 + count × 4 ≤ blobSize` |
| Terminée par NUL | `blob[blobSize - 1] == 0` |
| Triées | `entries[i].file_id > entries[i-1].file_id` (ordre strictement croissant) |
| Offsets valides | Chaque `entry.offset` ≥ entriesEnd et < blobSize |

---

## Système de table d'identifiants

Toute chaîne traduisible possède deux identifiants qui doivent rester synchronisés :

| Identifiant | Type | Utilisé dans |
|---|---|---|
| `ESP3DLabel` | valeur d'enum C++ | code source — passé à `translate()` |
| `file_id` (l_X) | `uint16_t` | fichiers `.lng` sur la carte SD, entrées du bloc LNG1 |

La correspondance est maintenue dans `ESP3DTranslationIdMap[]`, une table générée à la compilation à partir de X-macros :

```cpp
// X-macro definition format (in .inc files)
// ESP3D_TR_DEF(label_name, file_id, english_text)
ESP3D_TR_DEF(language, 0, "Language")
ESP3D_TR_DEF(yes,      1, "Yes")
...

// Expanded into:
static const ESP3DTranslationIdEntry ESP3DTranslationIdMap[] = {
    {0, ESP3DLabel::language},
    {1, ESP3DLabel::yes},
    ...
};
```

Le service utilise une voie rapide en O(1) : `fileIdForLabel()` vérifie si `ESP3DTranslationIdMap[idx].label == label` (vrai lorsque la table est générée dans l'ordre de l'enum), et ne recourt à un balayage linéaire que si cette hypothèse ne tient pas.

```cpp
static uint16_t fileIdForLabel(ESP3DLabel label) {
    uint16_t idx = static_cast<uint16_t>(label);
    if (idx < ESP3DTranslationIdMapSize &&
        ESP3DTranslationIdMap[idx].label == label) {
        return ESP3DTranslationIdMap[idx].file_id;   // O(1)
    }
    return getFileIdFromLabel(label);                // O(n) fallback
}
```

---

## Cycle de vie du service

```mermaid
sequenceDiagram
    participant MAIN as main.cpp / ESP3DX::begin()
    participant SVC  as ESP3DTranslationService
    participant NVS  as ESP3DSettings (NVS)
    participant RES  as esp3d_resources (flash mappée en mémoire)

    MAIN->>SVC: begin()
    SVC->>NVS: readString(esp3d_ui_language)
    NVS-->>SVC: "fr" (ou "default" / "")

    alt code == "default" ou vide
        SVC-->>MAIN: _started=true, _blob=nullptr (anglais)
    else langue demandée
        loop slot 0..2
            SVC->>RES: esp3d_resources_get_blob(kLangSlotIds[i], &size)
            RES-->>SVC: pointeur de bloc + taille
            SVC->>SVC: validateLangBlob()
            SVC->>SVC: comparer le code (strcasecmp)
            alt correspondance trouvée
                SVC->>SVC: _blob = blob, _blobSize, _blobCount
            end
        end
        SVC-->>MAIN: _started=true
    end

    MAIN->>SVC: translate(label, ...)
    SVC-->>MAIN: const char* (résidant en flash, sans copie)

    MAIN->>SVC: end()
    SVC->>SVC: _blob=nullptr, _blobSize=0
```

### `begin()` Steps

1. Effacer tout l'état (`_blob = nullptr`, `_blobSize = 0`, `_blobCount = 0`).
2. Read `ESP3DSettingIndex::esp3d_ui_language` from NVS.
3. Si le code stocké est vide ou `"default"` : marquer comme démarré et revenir — l'anglais est utilisé.
4. Parcourir les trois emplacements de partition (`lang1`, `lang2`, `lang3`) :
   - Récupérer le pointeur de blob via `esp3d_resources_get_blob()`.
   - Validate with `validateLangBlob()`.
   - Comparer le champ `code` du blob (sans distinction de casse) au code demandé.
   - En cas de correspondance : stocker `_blob`, `_blobSize`, `_blobCount` et sortir de la boucle.
5. Si aucun emplacement ne correspond : journaliser une erreur et revenir à l'anglais (`_blob` reste `nullptr`).
6. Set `_started = true`.

### `end()` Steps

Efface `_blob`, `_blobSize`, `_blobCount`. Ne touche pas à NVS ; la préférence de langue est conservée entre les redémarrages.

---

## Flux de recherche de traduction

```mermaid
flowchart TD
    A["translate(label, ...)"] --> B{_started?}
    B -- No --> Z["return '???'"]
    B -- Yes --> C{label valid?}
    C -- No --> Z
    C -- Yes --> D["fileIdForLabel(label)\n→ file_id"]
    D --> E{_blob != nullptr?}

    E -- Yes --> F["Binary search in LangBlobEntry[]\nby file_id"]
    F --> G{Found?}
    G -- Yes --> CHK{"Same printf conversions\nas English? (a14)"}
    CHK -- Yes --> H["Return blob + entry.offset\n(mmapped flash pointer)"]
    CHK -- No --> I
    G -- No --> I["esp3d_translations_english(label)\n(firmware .rodata pointer)"]
    E -- No --> I

    H --> J{Contains '%'?}
    I --> J
    J -- No --> K["Return pointer directly\n(zero copy)"]
    J -- Yes --> L["vsnprintf into localBuffer[64]\nor malloc if larger"]
    L --> M["Store in static std::string\n(under the formatting mutex)\nReturn c_str()"]
```

La recherche binaire s'effectue sur le tableau `LangBlobEntry` trié en O(log n). Les étiquettes présentes dans le bloc renvoient un pointeur direct vers la flash mappée en mémoire. Les étiquettes absentes du bloc (par ex. ajoutées au firmware après la création du pack) basculent de manière transparente vers l'anglais.

**règles de sécurité a14 :**

- **Vérification du format.** Une chaîne du pack n'est utilisée que si elle possède exactement les mêmes conversions `printf`, dans le même ordre, que la référence anglaise (`%%` ignoré ; un `%` orphelin en fin de chaîne compte comme une conversion). Sinon, `translate()` lirait des varargs manquantes ou erronées et pourrait planter : la chaîne anglaise est utilisée à la place, avec un journal d'erreur indiquant l'identifiant de la chaîne. Les chaînes sans `%` d'un côté ou de l'autre empruntent une voie rapide sans vérification. Ainsi, un pack de langue ne peut jamais altérer un format ; les messages nécessitant des nombres utilisent un format fixe autour d'une étiquette sans spécificateur.
- **Mutex de mise en forme.** `translate()` et `getEntry()` sont appelés depuis la tâche LVGL et depuis la tâche hôte gcode ; les tampons statiques partagés de mise en forme (`std::string`, `char[]`) sont désormais écrits sous un mutex, car des écritures concurrentes non synchronisées constituaient une condition de course (risque de corruption du tas). Le pointeur renvoyé reste un tampon partagé : les appelants qui le conservent (titres, étiquettes d'unités) le copient d'abord.
- **Mémoire insuffisante.** Le stockage d'une traduction mise en forme, ou l'énumération des packs de langue (`getLanguagesList()`), intercepte `std::bad_alloc` : un journal d'erreur indiquant le tas libre et le plus grand bloc disponible, et ce qui a été collecté jusqu'ici est renvoyé, au lieu de réinitialiser la carte.

## Gestion de la liste des langues

`getLanguagesList()` analyse les trois emplacements de partition afin de construire les listes retournées par `getLanguagesLabels()` et `getLanguagesValues()`. L'entrée « English (default) » est toujours insérée en premier, avec la valeur `"default"`.

```
_values = ["default", "fr", "de"]
_labels = ["English (default)", "Français", "Deutsch"]
```

Ces vecteurs sont utilisés par `languages_screen.cpp` pour remplir l'interface de sélection de la langue. Une fois le choix confirmé par l'utilisateur, l'écran écrit le code sélectionné dans la NVS (`esp3d_ui_language`) et déclenche un redémarrage. `begin()`, au démarrage suivant, verrouille le nouveau blob.

---

## Mise à jour des packs de langue depuis la carte SD

Lorsque le service de mise à jour détecte des fichiers `.lng` sur la carte SD, il appelle `esp3d_lang_packs_update_from_sd()` (compilé uniquement lorsque `ESP3D_SD_CARD_FEATURE` est activé). Il convertit les packs au format INI en blobs LNG1 et les écrit dans l'emplacement de partition approprié.

### Format des fichiers .lng

```ini
[info]
code        = fr
name        = Français
target_slot = 1          ; 1, 2, or 3 — must not be 0

[translations]
l_0  = Langue
l_1  = Oui
l_2  = Non
...
```

- Les noms de sections et de clés sont insensibles à la casse.
- Les valeurs de chaînes prennent en charge des séquences d'échappement : `\n`, `\t`, `\r`, `\\`.
- Les ID `l_X` inconnus (absents de cette compilation du firmware) sont ignorés silencieusement.
- Les ID en double conservent la première occurrence.
- Le code `"default"` est réservé et rejeté.

### Séquence de mise à jour

```mermaid
flowchart TD
    A["esp3d_lang_packs_update_from_sd()"] --> B["Analyser la racine SD pour /ui_*.lng"]
    B --> C{Fichiers trouvés ?}
    C -- Non --> Z["Retourner 0"]
    C -- Oui --> D["malloc LngPackBuild\n(~9 KB de tas, bloc unique)"]
    D --> E{Allocation OK ?}
    E -- Non --> Z
    E -- Oui --> F["Pour chaque fichier ui_*.lng"]

    F --> G["lngBuildAndWritePack(path)"]
    G --> G1["Analyser l'INI via ESP3DConfigFile\n+ lngPackIniCallback()"]
    G1 --> G2["Valider : slot, code, name, count"]
    G2 --> G3["Trier les entrées par file_id\n(tri par insertion)"]
    G3 --> G4["Compactage du pool :\ndéplacer les chaînes après les entrées réelles"]
    G4 --> G5["Assembler LangBlobHeader + les entrées en place"]
    G5 --> G6["esp3d_resources_write_blob()\n→ emplacement de partition"]
    G6 --> H{Succès ?}
    H -- Oui --> I["Renommer /ui_x.lng → /ui_x.ok"]
    H -- Non --> J["Renommer /ui_x.lng → /ui_x.bad"]
    I & J --> K["Fichier suivant"]
    K --> F
    F --> L["libérer LngPackBuild"]
    L --> M["Retourner le nombre écrit"]
```

### Compaction du pool

`LngPackBuild` pré-alloue le pool à partir de `kLngPoolStart` (zone des entrées au pire cas = `40 + ESP3DTranslationIdMapSize × 4`). Après l'analyse, le nombre réel d'entrées est connu et le pool est décalé vers la gauche avec `memmove` pour éliminer l'espace inutilisé. Cela évite toute allocation secondaire.

```
Avant compactation :
[en-tête 40B][entrées×MAX][zone inutilisée][chaînes du pool]
                          ↑ kLngPoolStart

Après compactation :
[en-tête 40B][entrées×réelles][chaînes du pool]
```

Les décalages de chaînes sont ajustés selon la valeur du décalage avant d'être écrits dans le blob final.

### Nommage des fichiers après mise à jour

| Résultat | Renommé en |
|---|---|
| Success | `/ui_x.ok` |
| Failure | `/ui_x.bad` |

Si le nom de destination existe déjà, il est décalé vers une variante numérotée (`/ui_x.ok1`, `/ui_x.ok2`, …) avant le renommage, en utilisant le même schéma que le service de mise à jour principal.

---

## Structures de données

### `LangBlobHeader` (internal, `esp3d_translation_service.cpp`)

| Champ | Type | Taille | Description |
|---|---|---|---|
| `magic` | `char[4]` | 4 o | Doit être `"LNG1"` |
| `code` | `char[8]` | 8 o | Code de langue, complété par des NUL (p. ex. `"fr"`) |
| `name` | `char[24]` | 24 o | Nom affiché, UTF-8 complété par des NUL |
| `count` | `uint16_t` | 2 B | Nombre d'enregistrements `LangBlobEntry` |
| `reserved` | `uint16_t` | 2 B | Réservé, doit valoir 0 |
| **Total** | | **40 B** | Vérifié par `static_assert` |

### `LangBlobEntry` (internal, `esp3d_translation_service.cpp`)

| Champ | Type | Taille | Description |
|---|---|---|---|
| `file_id` | `uint16_t` | 2 B | Identifiant numérique l_X ; tableau trié par ordre croissant |
| `offset` | `uint16_t` | 2 B | Décalage en octets du début du blob jusqu'à la chaîne NUL |
| **Total** | | **4 B** | Vérifié par `static_assert` |

### `ESP3DTranslationIdEntry` (`esp3d_translations_id_map.h`)

| Champ | Type | Description |
|---|---|---|
| `file_id` | `uint16_t` | Identifiant numérique l_X utilisé dans les fichiers `.lng` et les blobs LNG1 |
| `label` | `ESP3DLabel` | Valeur d'énumération interne utilisée dans le code source |

### `LngPackBuild` (espace de noms anonyme interne, mise à jour SD uniquement)

| Champ | Type | Description |
|---|---|---|
| `entries[]` | `LangBlobEntry[ESP3DTranslationIdMapSize]` | Accumule les entrées analysées |
| `blob[]` | `uint8_t[ESP3D_LANG_SLOT_SIZE]` | Tampon de travail (8 192 B) ; devient le blob final |
| `poolPos` | `uint32_t` | Curseur d'écriture dans `blob` (commence à `kLngPoolStart`) |
| `count` | `uint16_t` | Nombre d'entrées valides accumulées |
| `slot` | `int` | Emplacement cible (1–3) depuis `[info]` `target_slot` |
| `code[9]` | `char` | Code de langue depuis `[info]` |
| `name[25]` | `char` | Nom affiché depuis `[info]` |

Alloué en un seul `malloc(sizeof(LngPackBuild))` (~9 KB) pour toute la passe de mise à jour, puis libéré immédiatement après.

---

## Référence de l'API publique

### `ESP3DTranslationService`

#### Lifecycle

| Méthode | Retourne | Description |
|---|---|---|
| `begin()` | `bool` | Lit le paramètre de langue NVS, parcourt les emplacements de partition, épingle le blob actif. Retourne `true` en cas de succès (y compris le repli en anglais). |
| `handle()` | `void` | Aucune action ; existe pour rester cohérent avec les autres modules de service. |
| `end()` | `void` | Libère la référence du blob (`_blob = nullptr`). Le paramètre NVS est conservé. |

#### Accès aux traductions

| Méthode | Retourne | Description |
|---|---|---|
| `translate(ESP3DLabel label, ...)` | `const char*` | Traduit `label` avec un formatage optionnel de type `printf`. Pour les chaînes sans `%`, le pointeur mappé est retourné directement (zéro copie). |
| `getRawTranslation(ESP3DLabel label)` | `const char*` | Retourne la chaîne de traduction brute sans formatage. Les spécificateurs `%d`/`%s` sont conservés tels quels (utilisé par le déversement de commandes `[ESP460]`). |
| `getEntry(ESP3DLabel label)` | `const char*` | Retourne la chaîne de clé l_X correspondant à une étiquette (par ex. `"l_0"`). Utilisée par les gestionnaires de commandes WebUI/ESP3D. |

#### Gestion des langues

| Méthode | Retourne | Description |
|---|---|---|
| `getLanguagesList()` | `uint16_t` | Parcourt tous les emplacements de partition et remplit les vecteurs internes d'étiquettes/valeurs. Retourne le nombre total, y compris l'entrée anglaise intégrée. |
| `getLanguagesLabels()` | `std::vector<std::string>` | Noms affichés (par ex. `"Français"`). Appelez d'abord `getLanguagesList()`. |
| `getLanguagesValues()` | `std::vector<std::string>` | Valeurs de code stockées dans la NVS (par ex. `"fr"`). Appelez d'abord `getLanguagesList()`. |
| `getLanguageCode()` | `const char*` | Code de langue actuellement active (`"default"` lorsque l'anglais est actif). |

#### Status

| Méthode | Retourne | Description |
|---|---|---|
| `started()` | `bool` | `true` après un appel réussi à `begin()`. |

### Instance globale

```cpp
extern ESP3DTranslationService esp3dTranslationService;
```

Tous les écrans appellent directement `esp3dTranslationService.translate(ESP3DLabel::some_label)`.

### Aide C (mise à jour SD)

```cpp
// Defined in esp3d_translation_service.cpp, guarded by ESP3D_SD_CARD_FEATURE
uint8_t esp3d_lang_packs_update_from_sd();
```

Analyse la racine de la carte SD pour y trouver les fichiers `/ui_*.lng`, convertit chacun d'eux en blob LNG1, l'écrit dans le slot indiqué par `target_slot` dans la section `[info]` du fichier, puis renomme le fichier en `.ok` ou `.bad`. Retourne le nombre de packs écrits avec succès.

### Repli anglais (C)

```cpp
// Defined in esp3d_translations_init.cpp (generated from X-macros)
const char* esp3d_translations_english(ESP3DLabel label);
```

Retourne un pointeur vers la section `.rodata` du firmware pour n'importe quelle étiquette. Appelée par `lookup()` lorsque le blob actif ne contient aucune entrée pour cette étiquette, ou lorsqu'aucun blob n'est chargé (mode anglais).

---

## Constantes de configuration

Toutes les constantes de `main/display/esp3d_lang_packs.h` sont générées automatiquement par `tools/build_scripts/generate_resources.py` et ne doivent pas être modifiées manuellement.

| Constante | Valeur | Description |
|---|---|---|
| `ESP3D_LANG_SLOT_COUNT` | `3` | Nombre de slots de langue dans la partition `ui_resources` |
| `ESP3D_LANG_SLOT_SIZE` | `8192` | Taille maximale d'un blob par slot, en octets |
| `ESP3D_LANG_SLOT_ID_LANG1` | `0x68B8` | ID de ressource djb2 du slot 1 |
| `ESP3D_LANG_SLOT_ID_LANG2` | `0x68B9` | ID de ressource djb2 du slot 2 |
| `ESP3D_LANG_SLOT_ID_LANG3` | `0x68BA` | ID de ressource djb2 du slot 3 |
| `ESP3D_LANG_SLOT_IDS_INIT` | `{0x68B8, 0x68B9, 0x68BA}` | Initialiseur du tableau `kLangSlotIds[]` |

Le service fait correspondre l'index du slot à l'ID de ressource via :

```cpp
static const uint16_t kLangSlotIds[ESP3D_LANG_SLOT_COUNT] = ESP3D_LANG_SLOT_IDS_INIT;
```

La clé NVS de la langue active est `ESP3DSettingIndex::esp3d_ui_language` (une courte chaîne, par ex. `"fr"` ou `"default"`).

---

## Considérations mémoire

Le service de traduction est conçu pour fonctionner dans les contraintes très sévères du tas de l'ESP32 (aussi peu que ~10 KB libres en mode Bluetooth).

| Aspect | Stratégie |
|---|---|
| Stockage des chaînes | Pointeurs directement dans la flash mappée ou `.rodata` — aucune copie en DRAM |
| Table de correspondance des ID | Stockée en flash (et non en DRAM) sous forme de tableau `static const` |
| Listes de langues | `std::vector<std::string>` construit uniquement pendant les appels à `getLanguagesList()` |
| Formatage de `translate()` | Utilise un `char localBuffer[64]` sur la pile pour les chaînes courtes ; ne recourt à `malloc` que lorsque le résultat formaté dépasse 63 octets (libéré immédiatement après la copie dans un `static std::string`) |
| Tampon de mise à jour SD | Un seul `malloc(sizeof(LngPackBuild))` ≈ 9 KB ; alloué uniquement pendant la mise à jour, libéré immédiatement après |
| Validation du slot | `validateLangBlob()` valide entièrement dans la région mappée ; aucune donnée n'est copiée en DRAM |

**Critique** : `translate()` retourne un pointeur `static std::string::c_str()` lorsqu'un formatage est nécessaire. Ce pointeur est invalidé par l'appel suivant à `translate()` avec un spécificateur de format. Les appelants doivent utiliser le résultat immédiatement ou le copier avant d'effectuer un autre appel de traduction formatée.

---

## Création d'un pack de langue

1. **Obtenir la liste des chaînes** — exécutez `tools/language_packs/build_template.py` pour générer un modèle `.lng` contenant toutes les clés `l_X` avec leurs valeurs par défaut anglaises.

2. **Remplir les traductions** — modifiez la section `[translations]`. Séquences d'échappement prises en charge : `\n`, `\t`, `\r`, `\\`. Conservez tous les `%d` / `%s` / `%lu`… du texte anglais, dans le même ordre : une chaîne dont les conversions diffèrent est ignorée et affichée en anglais (a14).

3. **Définir les métadonnées** dans la section `[info]` :
   ```ini
   [info]
   code        = fr           ; short language code (≤7 chars, not "default")
   name        = Français     ; display name shown in the language picker (≤23 chars)
   target_slot = 1            ; 1, 2, or 3 — which slot to write
   ```

4. **Auditer** avec `tools/language_packs/audit_translations.py` afin de détecter les clés manquantes ou inconnues.

5. **Déployer via la carte SD** — copiez le fichier sous le nom `/ui_mypack.lng` à la racine de la carte SD (le nom doit commencer par `ui_` et se terminer par `.lng`). Au démarrage suivant, le service de mise à jour le convertira et le renommera en `/ui_mypack.ok`. Le code de langue écrit dans ce slot peut ensuite être sélectionné depuis **Settings → Language**.

6. **Déployer via le système de build** — placez le fichier `.lng` dans le manifeste de ressources afin que `generate_resources.py` l'inclue au moment de la compilation. Voir `docs/ui_resources/development.md` pour la chaîne complète.

---

## Modules liés

| Module | Relation |
|---|---|
| [`esp3d_core`](esp3d_core.md) | `ESP3DSettings` (NVS) stocke le code de langue actif ; `ESP3DX::begin()` appelle `esp3dTranslationService.begin()` |
| [`values`](values.md) | Le système observable `ESP3DValues` déclenche des rafraîchissements de l'interface après un changement de langue |
| [`Build,_Resource_&_Development_Toolchain`](Build_and_Development_Tools.md) | `generate_resources.py` génère `esp3d_lang_packs.h` ; `build_template.py` et `audit_translations.py` facilitent la création de packs |
| [`Storage_&_Configuration`](Storage_and_Configuration.md) (via le module `config_file`) | `ESP3DConfigFile` analyse les fichiers INI `.lng` depuis la carte SD ; `esp3d_sd` fournit l'itération des répertoires pour l'analyse de mise à jour |

## Documents de conception (dépôt)

- [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
- [language_packs](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/language_packs.md)
