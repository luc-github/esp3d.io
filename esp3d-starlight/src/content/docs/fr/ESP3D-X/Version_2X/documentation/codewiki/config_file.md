---
title: "Module Config File"
---

# Module Config File

## Aperçu

Le module **Config File** (`ESP3DConfigFile`) est un analyseur INI léger qui permet de lire et, éventuellement, de révoquer des fichiers de configuration stockés sur n'importe quel système de fichiers exposé par [`ESP3DGlobalFileSystem`](filesystem.md). Il fonctionne entièrement avec des tampons de pile de taille fixe, ce qui le rend sûr malgré les contraintes de mémoire de ce firmware de boîtier de commande basé sur ESP32.

Le module répond à deux cas d'usage distincts :

| Cas d'usage | Constructeur | Appel `processFile()` |
|---|---|---|
| **Analyse complète avec callback** | Fournir un `processingFunction_t` | `processFile()` — visite chaque triplet `(section, clé, valeur)` |
| **Recherche d'une clé unique** | Aucun callback (`fn = nullptr`) | `processFile(section, key, buf, size)` — s'arrête à la première correspondance |

Après le traitement, `revokeFile()` peut remplacer de manière atomique le fichier d'origine par une copie assainie qui masque les clés protégées désignées, puis supprimer l'original. Cela empêche les identifiants d'être réappliqués aux démarrages suivants.

---

## Fichiers

| Fichier | Rôle |
|---|---|
| `main/modules/config_file/esp3d_config_file.h` | Déclaration de la classe, typedef `processingFunction_t` |
| `main/modules/config_file/esp3d_config_file.cpp` | Implémentation |

---

## Dépendances

| Dépendance | Objectif |
|---|---|
| [`ESP3DGlobalFileSystem`](filesystem.md) (`globalFs`) | Ouverture / fermeture / lecture / écriture / renommage / suppression / existence des fichiers |
| `esp3d_log` | Journalisation au niveau erreur en cas d'échec d'analyse ou d'entrées/sorties |

---

## Format INI

```ini
; This is a comment
# This is also a comment

[section_name]
KEY=value
Another Key = spaced value
```

**Règles appliquées par l'analyseur :**

- Les lignes commençant par `;` ou `#` (après suppression des espaces) sont ignorées silencieusement.
- Un en-tête de section est une ligne dont le premier caractère non-espace est `[` et dont le dernier caractère non-espace est `]`.
- Une paire clé/valeur exige que `=` apparaisse quelque part entre la position 1 et `len-2` (c.-à-d. que la clé et la valeur doivent toutes deux être non vides — un simple `KEY=` n'est pas accepté).
- Les espaces en début et en fin sont supprimés des sections, des clés et des valeurs.
- Les lignes dépassant `LINE_MAX_SIZE` (255) sont tronquées de force ; les champs section/clé/valeur sont plafonnés individuellement (voir [Limits](#limites)).
- Une paire clé/valeur n'est valide que si au moins un en-tête de section a d'abord été rencontré ; les lignes `KEY=value` orphelines situées avant la première `[section]` sont ignorées.

---

## API

### Type : `processingFunction_t`

```cpp
typedef std::function<bool(const char*, const char*, const char*)> processingFunction_t;
```

Signature du callback : `(section, key, value) → bool`. Retournez `false` pour signaler une erreur de traitement ; l'analyseur enregistre cette information mais continue jusqu'à la fin du fichier. La valeur de retour finale de `processFile()` reflète tout retour `false` du callback.

---

### Constructeur

```cpp
ESP3DConfigFile(const char* path,
                processingFunction_t fn = nullptr,
                const char* scrambledpath = nullptr,
                const char** protectedkeys = nullptr);
```

| Paramètre | Description |
|---|---|
| `path` | Chemin du système de fichiers du fichier INI à lire. |
| `fn` | Callback invoqué pour chaque paire clé/valeur. Passez `nullptr` pour le mode de recherche d'une clé unique. |
| `scrambledpath` | Chemin de destination utilisé par `revokeFile()`. Requis uniquement si une révocation est nécessaire. |
| `protectedkeys` | Tableau de noms de clés terminé par `nullptr` dont les valeurs sont remplacées par `********` dans le fichier révoqué. Ignoré si `scrambledpath` vaut `nullptr`. |

---

### `processFile()`

```cpp
bool processFile(const char* section_request = nullptr,
                 const char* key_request    = nullptr,
                 char*       value_found    = nullptr,
                 size_t      max_size       = 0);
```

Ouvre le fichier, l'analyse ligne par ligne, et procède comme suit :

- **Mode callback** (`_pfunction` défini) : invoque le callback pour chaque triplet `(section, clé, valeur)` valide. Retourne `false` si le fichier ne peut pas être ouvert ou si un quelconque appel du callback a retourné `false`.
- **Mode recherche** (aucun callback) : parcourt le fichier jusqu'à ce que `section_request` et `key_request` correspondent toutes deux, copie la valeur dans `value_found` (terminée par NUL, plafonnée à `max_size`), puis s'arrête immédiatement. Retourne `false` uniquement si le fichier ne peut pas être ouvert.

En mode recherche, un résultat « non trouvé » retourne `true` avec `value_found` inchangée — les appelants doivent l'initialiser avec une valeur par défaut avant l'appel.

---

### `revokeFile()`

```cpp
bool revokeFile();
```

Nécessite que `scrambledpath` ait été fourni lors de la construction. Étapes :

1. Si `scrambledpath` existe déjà, la renommer en `scrambledpath1`, `scrambledpath2`, … jusqu'à trouver un nom libre.
2. Ouvrir `scrambledpath` en écriture et `path` en lecture.
3. Copier chaque ligne non vide. Si la clé de la ligne correspond à l'une des entrées de `protectedkeys` (sans distinction de casse), écrire `KEY=********` à la place de la valeur d'origine.
4. Fermer les deux fichiers, puis **supprimer le `path` d'origine**.

Retourne `false` et laisse `path` intact si une quelconque étape échoue.

**La correspondance des clés protégées** est effectuée par `isScrambleKey()` : la chaîne de clé candidate doit correspondre au début de la ligne brute (sans distinction de casse), suivie éventuellement d'espaces puis de `=`. Cela signifie que `AP_Password = secret` est correctement reconnu par l'entrée de clé protégée `"AP_Password"`.

---

### Aides d'inspection de ligne

Elles sont `public` mais destinées à un usage interne par `processFile()` et `revokeFile()`. Elles agissent en place sur le tampon fourni.

| Méthode | Signature | Description |
|---|---|---|
| `trimSpaces` | `char* trimSpaces(char* line, uint8_t maxsize=0)` | Supprime les espaces en début/fin ; si `maxsize > 0`, tronque à cette longueur. Retourne un pointeur vers `line` (pas une copie). |
| `isComment` | `bool isComment(char* line)` | Retourne `true` si le premier caractère est `;` ou `#`. |
| `isSection` | `bool isSection(char* line)` | Retourne `true` si la ligne commence par `[` et se termine par `]`. |
| `isValue` | `bool isValue(char* line)` | Retourne `true` si `=` apparaît à une position autre que la première ou la dernière (longueur ≥ 3 requise). |
| `getSectionName` | `char* getSectionName(char* line)` | Supprime `[` et `]` de `line` en place ; retourne un pointeur interne débarrassé des espaces. |
| `getKeyName` | `char* getKeyName(char* line)` | Remplace le premier `=` par `\0` ; retourne la clé débarrassée des espaces. Modifie `line`. |
| `getValue` | `char* getValue(char* line)` | Retourne la sous-chaîne débarrassée des espaces située après le `\0` inséré par `getKeyName()`. Doit être appelée sur le même tampon, après `getKeyName()`. |

> **Avertissement :** `getSectionName`, `getKeyName` et `getValue` modifient le tampon passé en argument. Elles ne doivent être appelées que sur la copie de travail à l'intérieur de `processFile()` / `revokeFile()`.

---

## Limites

| Constante | Valeur | S'applique à |
|---|---|---|
| `LINE_MAX_SIZE` | 255 | Longueur de la ligne brute (octets, hors `\0`) |
| `SECTION_MAX_SIZE` | 30 | Nom de section après suppression des espaces |
| `KEY_MAX_SIZE` | 30 | Nom de clé après suppression des espaces |
| `VALUE_MAX_SIZE` | 128 | Chaîne de valeur après suppression des espaces |

Tous les tampons internes sont alloués sur la pile. Aucune allocation dynamique n'est effectuée pendant l'analyse.

---

## Appelants connus

### Service de mise à jour (`ESP3DUpdateService`)

```cpp
// main/modules/update/esp3d_update_service.cpp
ESP3DConfigFile updateConfiguration(
    ESP3D_SD_FS_HEADER ESP3D_CONFIG_FILE,          // e.g. /sd/esp3dcnf.ini
    ESP3DUpdateService::processingFileFunction,
    ESP3D_SD_FS_HEADER ESP3D_CONFIG_FILE_OK,       // e.g. /sd/esp3dcnf.ok
    ESP3DProtectedKeys);                            // nullptr-terminated

updateConfiguration.processFile();   // applies all settings to NVS
updateConfiguration.revokeFile();    // deletes .ini, writes .ok with secrets masked
```

`ESP3DProtectedKeys` est défini dans `esp3d_update_service.cpp` :

```cpp
const char* ESP3DProtectedKeys[] = {
    "NOTIF_TOKEN1", "NOTIF_TOKEN2",
    "AP_Password",
    /* ... */
    nullptr
};
```

Voir [Update Service](update_service.md) pour la liste complète et les paramètres qu'il applique.

---

### Service de traduction (`ESP3DTranslationService`)

```cpp
// main/modules/translations/esp3d_translation_service.cpp
ESP3DConfigFile pack(fullPath.c_str(), lngPackIniCallback);
pack.processFile();   // callback mode — no revocation
```

Les fichiers de pack de langue `.lng` utilisent le même format INI. Voir [Translations](translations.md).

---

### Analyseur de thème de l'interface (`UIManager`)

```cpp
// main/display/esp3d_ui.cpp
ESP3DConfigFile themeFile(ESP3D_SD_FS_HEADER "/esp3dtheme.ini", s_parseThemeIniEntry);
themeFile.processFile();   // callback mode — no revocation
```

Fichiers de personnalisation du thème chargés depuis la SD au démarrage. Voir [UI Core](ui_core.md).

---

### Gestionnaire de macros

```cpp
// main/display/cnc/screens/macro_manager.cpp
ESP3DConfigFile configFile(MACRO_FILE_PATH, processMacroEntry);
configFile.processFile();   // callback mode — no revocation
```

Listes de macros stockées sur le système de fichiers de la flash interne.

---

## Modes d'utilisation

### Analyse complète avec callback

```cpp
bool myCallback(const char* section, const char* key, const char* value) {
    // process each entry
    return true;  // return false to signal an error (parsing continues)
}

ESP3DConfigFile cfg("/sdcard/settings.ini", myCallback);
if (!cfg.processFile()) {
    // file open failure, or at least one callback returned false
}
```

### Recherche d'une clé unique

```cpp
char value[32] = "default";
ESP3DConfigFile cfg("/sdcard/settings.ini");  // no callback
cfg.processFile("network", "ssid", value, sizeof(value));
// value holds the matched string, or "default" if not found
```

### Traiter puis révoquer

```cpp
static const char* protected_keys[] = { "password", nullptr };

ESP3DConfigFile cfg(
    "/sdcard/esp3dcnf.ini",
    myCallback,
    "/sdcard/esp3dcnf.ok",
    protected_keys);

cfg.processFile();  // apply settings
cfg.revokeFile();   // delete .ini, write .ok with password=********
```

---

## Notes de conception

- La classe est `final` — elle n'est pas destinée à servir de classe de base.
- Le bloc `extern "C"` de l'en-tête permet d'inclure celui-ci depuis des unités de traduction C, même si `ESP3DConfigFile` est une classe C++.
- `getValue()` dépend du `\0` écrit dans le tampon par `getKeyName()`. Les deux appels sont toujours associés à l'intérieur de `processFile()` / `revokeFile()` sur le même tableau local `line[]`. Appeler `getValue()` sur un tampon non modifié relève d'un comportement indéfini.
- Le callback ne transporte aucun pointeur de données utilisateur. Les appelants qui ont besoin d'un état (par exemple l'analyseur de thème de l'interface, le service de traduction) le stockent dans un pointeur de niveau module, défini avant `processFile()` et remis à zéro après.
