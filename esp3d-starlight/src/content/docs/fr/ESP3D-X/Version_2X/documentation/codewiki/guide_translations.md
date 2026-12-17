---
title: "Travailler avec les traductions"
---

# Travailler avec les traductions
Fichiers sources pertinents

- [docs/architecture/gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md?plain=1)
- [docs/roadmap/grbl_no_sd_preparation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/grbl_no_sd_preparation.md?plain=1)
- [docs/ux_flows/grblhal/change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/change_tool_screen.md?plain=1)
- [docs/ux_flows/grblhal/files_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/files_screen.md?plain=1)
- [docs/ux_flows/grblhal/settings_list_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/settings_list_screen.md?plain=1)
- [main/core/commands/esp460.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp)
- [main/core/esp3d_hal.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_hal.cpp)
- [main/core/includes/esp3d_hal.h](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_hal.h)
- [main/display/cnc/fluidnc/screens/change_tool_screen.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/change_tool_screen.h)
- [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp)
- [main/display/cnc/fluidnc/screens/esp3d_screen_type.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h)
- [main/display/cnc/fluidnc/screens/files_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp)
- [main/display/cnc/grblhal/screens/esp3d_screen_type.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/grblhal/screens/esp3d_screen_type.cpp)
- [main/display/esp3d_translations_init.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp)
- [main/display/esp3d_translations_list.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h)
- [main/modules/translations/esp3d_translation_service.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp)
- [main/modules/translations/esp3d_translation_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h)
- [tools/language_packs/template.lng](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng)
- [tools/language_packs/ui_fr-fr.lng](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/ui_fr-fr.lng)

## Objet et périmètre

Cette page explique le système d'internationalisation (i18n) utilisé dans l'ensemble du firmware PiBot CNC Pendant. Elle détaille la façon d'ajouter de nouvelles chaînes traduisibles au moyen du motif X-macro, la structure des fichiers de langue, l'architecture de `ESP3DTranslationService` et le processus de changement de langue à l'exécution.

Le système est conçu pour une grande efficacité mémoire : il utilise des blobs `LNG1` mappés en mémoire pour les traductions actives et une table de repli anglaise résidant en flash, ce qui garantit une utilisation nulle de la DRAM pour le stockage des chaînes.

---

## Architecture du système de traduction

Le système de traduction utilise un motif X-macro à triple expansion. Une définition unique d'une chaîne de traduction sert à générer l'énumération `ESP3DLabel`, une table de recherche des ID liés aux fichiers et les valeurs de chaînes anglaises par défaut stockées dans `.rodata` en flash.

### Flux de données de la traduction

Sources :[main/display/esp3d_translations_list.h#36-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L36-L47)[main/display/esp3d_translations_init.cpp#26-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L26-L37)[main/modules/translations/esp3d_translation_service.cpp#132-139](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L132-L139)

---

## Détails d'implémentation

### Le motif X-macro

Le système repose sur la macro `ESP3D_TR_DEF(label, id, text)`. Elle est étendue dans différents contextes :

1. Génération de l'énumération : dans `esp3d_translations_list.h`, elle crée la classe d'énumération `ESP3DLabel` utilisée dans le code C++. [main/display/esp3d_translations_list.h#37-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L37-L47)
2. Table de repli anglaise : dans `esp3d_translations_init.cpp`, elle remplit `kEnglishTexts[]`, un tableau `const char* const` stocké en flash. [main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37)
3. Mappage des ID : dans `esp3d_translations_id_map.h`, elle crée une correspondance entre l'énumération et le `file_id` stable (représenté sous la forme `l_X`) utilisé dans les packs de langue. [main/modules/translations/esp3d_translation_service.cpp#132-139](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L132-L139)

### Plages d'ID fixes

Pour éviter les conflits entre les éléments principaux de l'interface et les fonctionnalités propres à certains firmware CNC, les ID sont répartis en tranches :

- 0-499 : étiquettes de l'interface principale (Settings, Files, Info). [tools/language_packs/template.lng#7](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L7-L7)
- 500-999 : étiquettes du système CNC (Jogging, Probing, Tool Change). [tools/language_packs/template.lng#8](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L8-L8)
- 1000 et plus : étiquettes spécifiques à la cible (fonctionnalités propres à FluidNC/grblHAL). [tools/language_packs/template.lng#9](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L9-L9)

Sources :[main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37)[tools/language_packs/template.lng#6-9](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L6-L9)

---

## Travailler avec les fichiers de langue

Les fichiers de langue existent sous deux formes : des fichiers texte `.lng` bruts pour le développement et des blobs binaires `LNG1` stockés dans la partition `ui_resources` pour la production.

### Format des fichiers (.lng)

Les fichiers sources utilisent un format de type INI avec les sections `[translations]` et `[info]`. [tools/language_packs/template.lng#11-196](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L11-L196)

```
[translations]
l_0=English
l_1=Settings
l_500=Change Tool
 
[info]
code=en
name=English (default)
```

- l_X : la clé représente l'ID fixe défini dans les fichiers `.inc`. Les ID sont permanents et ne doivent jamais être modifiés une fois attribués. [tools/language_packs/template.lng#3](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L3-L3)
- l_0 : par convention, l'ID 0 correspond au nom de la langue elle-même. [tools/language_packs/template.lng#14](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L14-L14)

Sources :[tools/language_packs/template.lng#3-14](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L3-L14)[tools/language_packs/ui_fr-fr.lng#1-77](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/ui_fr-fr.lng#L1-L77)

### Structure du blob binaire (LNG1)

Pour des raisons de performance à l'exécution, les traductions sont compilées en blobs binaires au moyen de `lang_packs.py`. La structure se compose de :

1. En-tête : un `LangBlobHeader` de 40 octets comprenant la valeur magique `'LNG1'`, le code de langue et le nombre d'entrées. [main/modules/translations/esp3d_translation_service.cpp#51-57](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L51-L57)
2. Index : tableau trié de `LangBlobEntry` contenant le `file_id` et le décalage de la chaîne. [main/modules/translations/esp3d_translation_service.cpp#58-61](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L58-L61)
3. Pool : chaînes UTF-8 terminées par NUL. [main/modules/translations/esp3d_translation_service.cpp#48](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L48-L48)

Sources :[main/modules/translations/esp3d_translation_service.cpp#45-65](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L45-L65)

---

## Utiliser les traductions dans le code

### Accès aux chaînes

L'interface principale est `esp3dTranslationService.translate(ESP3DLabel label, ...)`. Elle prend en charge la mise en forme de type `printf` et renvoie directement un pointeur vers la flash mappée ou `.rodata` lorsqu'aucune mise en forme n'est requise (zéro copie). [main/modules/translations/esp3d_translation_service.h#64-67](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L64-L67)

```
// Example: Setting a label text with translation
lv_label_set_text(status_label, esp3dTranslationService.translate(ESP3DLabel::loading));
```

Pour les applications qui nécessitent les chaînes brutes (par exemple, la commande `[ESP460]DUMP`), `getRawTranslation()` est utilisée afin de préserver les spécificateurs de format. [main/modules/translations/esp3d_translation_service.h#71](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L71-L71)[main/core/commands/esp460.cpp#61](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp#L61-L61)

### Gestion des langues

Le singleton `ESP3DTranslationService` gère le cycle de vie des données de traduction :

1. Analyse : `getLanguagesList()` parcourt les emplacements de partition (identifiés par `ESP3D_LANG_SLOT_IDS_INIT`) à la recherche des blobs `LNG1` disponibles. [main/modules/translations/esp3d_translation_service.h#81](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L81-L81)[main/modules/translations/esp3d_translation_service.cpp#67-68](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L67-L68)
2. Chargement : `begin()` lit le réglage de langue (`ESP3DSettingIndex::esp3d_ui_language`) et mappe le blob de la partition flash correspondante. [main/modules/translations/esp3d_translation_service.cpp#180-205](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L180-L205)
3. Recherche : `lookup(label)` vérifie d'abord le blob binaire actif au moyen d'une recherche binaire ; si l'étiquette est absente ou si aucun blob n'est chargé, elle revient à `esp3d_translations_english(label)`. [main/modules/translations/esp3d_translation_service.cpp#278-305](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L278-L305)

Sources :[main/modules/translations/esp3d_translation_service.cpp#180-205](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L180-L205)[main/modules/translations/esp3d_translation_service.h#64-71](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L64-L71)

---

## Ajouter de nouvelles chaînes traduisibles

Pour ajouter une nouvelle chaîne au firmware :

1. Identifier la catégorie : choisir Core (0-499), System (500-999) ou Target (1000+).
2. Modifier le fichier .inc : ajouter un nouveau `ESP3D_TR_DEF` à la fin de la section appropriée.

- Exemple : `ESP3D_TR_DEF(my_new_status, 550, "Status Active")`
3. Utiliser dans l'interface : référencer le nouveau membre de l'énumération : `ESP3DLabel::my_new_status`.
4. Mettre à jour les traductions : ajouter `l_550=Status Actif` aux fichiers `.lng`.

### Flux d'implémentation pour une nouvelle chaîne

```mermaid
sequenceDiagram
    participant Dev as Développeur
    participant INC as Fichier de définition .inc
    participant SVC as ESP3DTranslationService
    participant UI as Composant UI
    Dev->>INC: Ajouter ESP3D_TR_DEF(my_label | 200 | "Hello")
    Note over INC: L'expansion génère ESP3DLabel::my_label
    UI->>SVC: translate(ESP3DLabel::my_label)
    SVC->>SVC: fileIdForLabel(my_label) -> 200
    SVC->>SVC: Recherche binaire de l'ID 200 dans le blob LNG1
    SVC-->>UI: Retourne "Bonjour" (par ex. pack français)
    SVC-->>UI: Retourne "Hello" (repli anglais depuis .rodata)
```

Sources:[main/display/esp3d_translations_list.h#37-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L37-L47)[main/modules/translations/esp3d_translation_service.cpp#132-139](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L132-L139)[main/modules/translations/esp3d_translation_service.cpp#278-305](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L278-L305)

---

## Tests et débogage

- Validation : le service valide les blobs lors de l'initialisation, en vérifiant l'en-tête magique "LNG1", le tri des entrées et la terminaison des chaînes. [main/modules/translations/esp3d_translation_service.cpp#83-120](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L83-L120)
- Étiquettes manquantes : si un index d'étiquette dépasse les tables internes, le mécanisme de repli renvoie `???`. [main/display/esp3d_translations_init.cpp#47-49](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L47-L49)
- Dump : la commande `ESP460` permet de dumper la table de traduction courante afin de la vérifier. [main/core/commands/esp460.cpp#51-77](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp#L51-L77)
- Sélection de la langue : `languages_screen` (implémenté via `ListMenuScreen`) permet de changer de langue à l'exécution en parcourant le système de fichiers/les partitions pour détecter les packs disponibles. [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#134-136](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L134-L136)

Sources:[main/modules/translations/esp3d_translation_service.cpp#83-120](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L83-L120)[main/display/esp3d_translations_init.cpp#45-51](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L45-L51)[main/core/commands/esp460.cpp#51-77](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp#L51-L77)[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#134-136](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L134-L136)
