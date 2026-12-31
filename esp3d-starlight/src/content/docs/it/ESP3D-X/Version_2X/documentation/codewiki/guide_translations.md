---
title: "Lavorare con le traduzioni"
---

# Lavorare con le traduzioni
File sorgenti rilevanti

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

## Scopo e ambito

Questa pagina descrive il sistema di internazionalizzazione (i18n) utilizzato in tutto il firmware PiBot CNC Pendant. Illustra in dettaglio come aggiungere nuove stringhe traducibili con lo schema X-macro, la struttura dei file di lingua, l'architettura di `ESP3DTranslationService` e il processo di cambio lingua a runtime.

Il sistema è progettato per un'elevata efficienza di memoria: usa blob `LNG1` mappati in memoria per le traduzioni attive e una tabella di fallback in inglese risiedente in flash, garantendo un utilizzo di DRAM pari a zero per l'archiviazione delle stringhe.

---

## Architettura del sistema di traduzione

Il sistema di traduzione usa uno schema X-macro a triplice espansione. Un'unica definizione di una stringa di traduzione viene usata per generare l'enumerazione `ESP3DLabel`, una mappa di ricerca per ID basati su file e i valori delle stringhe in inglese predefiniti memorizzati in `.rodata` in flash.

### Flusso dei dati di traduzione

Fonti:[main/display/esp3d_translations_list.h#36-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L36-L47)[main/display/esp3d_translations_init.cpp#26-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L26-L37)[main/modules/translations/esp3d_translation_service.cpp#132-139](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L132-L139)

---

## Dettagli dell'implementazione

### Lo schema X-macro

Il sistema si basa sulla macro `ESP3D_TR_DEF(label, id, text)`. Essa viene espansa in contesti diversi:

1. Generazione dell'enumerazione: in `esp3d_translations_list.h` crea la enum class `ESP3DLabel` usata nel codice C++. [main/display/esp3d_translations_list.h#37-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L37-L47)
2. Tabella di fallback in inglese: in `esp3d_translations_init.cpp` popola `kEnglishTexts[]`, un array `const char* const` memorizzato in flash. [main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37)
3. Mappatura degli ID: in `esp3d_translations_id_map.h` crea una mappatura tra l'enumerazione e il `file_id` stabile (rappresentato come `l_X`) usato nei pacchetti di lingua. [main/modules/translations/esp3d_translation_service.cpp#132-139](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L132-L139)

### Intervalli di ID fissi

Per prevenire conflitti tra gli elementi principali dell'interfaccia e funzioni specifiche di alcuni firmware CNC, gli ID sono ripartiti:

- 0-499: etichette principali dell'interfaccia (Impostazioni, File, Info). [tools/language_packs/template.lng#7](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L7-L7)
- 500-999: etichette del sistema CNC (Jogging, Probing, Tool Change). [tools/language_packs/template.lng#8](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L8-L8)
- 1000+: etichette specifiche del target (funzioni esclusive di FluidNC/grblHAL). [tools/language_packs/template.lng#9](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L9-L9)

Fonti:[main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37)[tools/language_packs/template.lng#6-9](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L6-L9)

---

## Lavorare con i file di lingua

I file di lingua esistono in due forme: file di testo `.lng` grezzi per lo sviluppo e blob binari `LNG1` memorizzati nella partizione `ui_resources` per la produzione.

### Formato del file (.lng)

I file sorgente usano un formato in stile INI con le sezioni `[translations]` e `[info]`. [tools/language_packs/template.lng#11-196](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L11-L196)

```
[translations]
l_0=English
l_1=Settings
l_500=Change Tool
 
[info]
code=en
name=English (default)
```

- l_X: la chiave rappresenta l'ID fisso definito nei file `.inc`. Gli ID sono permanenti e non devono mai essere modificati una volta assegnati. [tools/language_packs/template.lng#3](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L3-L3)
- l_0: per convenzione, l'ID 0 è il nome della lingua stessa. [tools/language_packs/template.lng#14](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L14-L14)

Fonti:[tools/language_packs/template.lng#3-14](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L3-L14)[tools/language_packs/ui_fr-fr.lng#1-77](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/ui_fr-fr.lng#L1-L77)

### Struttura del blob binario (LNG1)

Per motivi di prestazioni a runtime, le traduzioni vengono compilate in blob binari tramite `lang_packs.py`. La struttura è composta da:

1. Header: `LangBlobHeader` di 40 byte che include il magic `'LNG1'`, il codice della lingua e il numero di voci. [main/modules/translations/esp3d_translation_service.cpp#51-57](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L51-L57)
2. Indice: array ordinato di `LangBlobEntry` contenente il `file_id` e l'offset della stringa. [main/modules/translations/esp3d_translation_service.cpp#58-61](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L58-L61)
3. Pool: stringhe UTF-8 terminate con NUL. [main/modules/translations/esp3d_translation_service.cpp#48](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L48-L48)

Fonti:[main/modules/translations/esp3d_translation_service.cpp#45-65](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L45-L65)

---

## Usare le traduzioni nel codice

### Accesso alle stringhe

L'interfaccia principale è `esp3dTranslationService.translate(ESP3DLabel label, ...)`. Supporta la formattazione in stile `printf` e restituisce un puntatore direttamente al flash mappato in memoria o a `.rodata` quando non è richiesta alcuna formattazione (zero-copy). [main/modules/translations/esp3d_translation_service.h#64-67](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L64-L67)

```
// Example: Setting a label text with translation
lv_label_set_text(status_label, esp3dTranslationService.translate(ESP3DLabel::loading));
```

Per le applicazioni che richiedono le stringhe grezze (ad esempio il comando `[ESP460]DUMP`), si usa `getRawTranslation()` per preservare i specificatori di formato. [main/modules/translations/esp3d_translation_service.h#71](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L71-L71)[main/core/commands/esp460.cpp#61](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp#L61-L61)

### Gestione delle lingue

Il singleton `ESP3DTranslationService` gestisce il ciclo di vita dei dati di traduzione:

1. Scansione: `getLanguagesList()` scandisce gli slot della partizione (identificati da `ESP3D_LANG_SLOT_IDS_INIT`) alla ricerca di blob `LNG1` disponibili. [main/modules/translations/esp3d_translation_service.h#81](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L81-L81)[main/modules/translations/esp3d_translation_service.cpp#67-68](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L67-L68)
2. Caricamento: `begin()` legge l'impostazione della lingua (`ESP3DSettingIndex::esp3d_ui_language`) e mappa il blob della partizione di flash corrispondente. [main/modules/translations/esp3d_translation_service.cpp#180-205](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L180-L205)
3. Ricerca: `lookup(label)` verifica prima il blob binario attivo mediante una ricerca binaria; se l'etichetta è assente o nessun blob è caricato, ricorre a `esp3d_translations_english(label)`. [main/modules/translations/esp3d_translation_service.cpp#278-305](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L278-L305)

Fonti:[main/modules/translations/esp3d_translation_service.cpp#180-205](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L180-L205)[main/modules/translations/esp3d_translation_service.h#64-71](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L64-L71)

---

## Aggiungere nuove stringhe traducibili

Per aggiungere una nuova stringa al firmware:

1. Identificare la categoria: scegliere Core (0-499), System (500-999) o Target (1000+).
2. Modificare il file .inc: aggiungere una nuova `ESP3D_TR_DEF` alla fine della sezione appropriata.

- Esempio: `ESP3D_TR_DEF(my_new_status, 550, "Status Active")`
3. Usarla nell'interfaccia: fare riferimento al nuovo membro dell'enumerazione: `ESP3DLabel::my_new_status`.
4. Aggiornare le traduzioni: aggiungere `l_550=Status Actif` nei file `.lng`.

### Flusso di implementazione per una nuova stringa

```mermaid
sequenceDiagram
    participant Dev as Sviluppatore
    participant INC as File di definizione .inc
    participant SVC as ESP3DTranslationService
    participant UI as Componente dell'interfaccia
    Dev->>INC: Aggiungi ESP3D_TR_DEF(my_label | 200 | "Hello")
    Note over INC: L'espansione genera ESP3DLabel::my_label
    UI->>SVC: translate(ESP3DLabel::my_label)
    SVC->>SVC: fileIdForLabel(my_label) -> 200
    SVC->>SVC: Ricerca binaria dell'ID 200 nel blob LNG1
    SVC-->>UI: Restituisce "Bonjour" (ad esempio pacchetto francese)
    SVC-->>UI: Restituisce "Hello" (fallback in inglese da .rodata)
```

Sources:[main/display/esp3d_translations_list.h#37-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L37-L47)[main/modules/translations/esp3d_translation_service.cpp#132-139](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L132-L139)[main/modules/translations/esp3d_translation_service.cpp#278-305](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L278-L305)

---

## Test e debug

- Convalida: il servizio convalida i blob durante l'inizializzazione, controllando l'header magico "LNG1", l'ordinamento delle voci e la terminazione delle stringhe. [main/modules/translations/esp3d_translation_service.cpp#83-120](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L83-L120)
- Etichette mancanti: se un indice di etichetta supera le tabelle interne, il meccanismo di fallback restituisce `???`. [main/display/esp3d_translations_init.cpp#47-49](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L47-L49)
- Dump: il comando `ESP460` consente di eseguire il dump della tabella di traduzione corrente per la verifica. [main/core/commands/esp460.cpp#51-77](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp#L51-L77)
- Selezione della lingua: `languages_screen` (implementato tramite `ListMenuScreen`) permette il passaggio dinamico a runtime scandendo il filesystem/le partizioni alla ricerca dei pacchetti disponibili. [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#134-136](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L134-L136)

Sources:[main/modules/translations/esp3d_translation_service.cpp#83-120](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L83-L120)[main/display/esp3d_translations_init.cpp#45-51](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L45-L51)[main/core/commands/esp460.cpp#51-77](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp#L51-L77)[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#134-136](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L134-L136)
