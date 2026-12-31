---
title: "Modulo del servizio di traduzione"
---

# Modulo del servizio di traduzione

Il **Servizio di traduzione** fornisce in fase di runtime il supporto multi-lingua dell'interfaccia per il firmware della pulsantiera ESP3D-X. Fornisce le stringhe tradotte da blob LNG1 mappati in memoria, memorizzati nella partizione flash `ui_resources`, con un fallback per singola etichetta verso le stringhe in inglese compilate direttamente nella `.rodata` del firmware. Durante il funzionamento normale non viene mai creata una copia di alcuna stringa nell'heap.

---

## Indice

1. [Panoramica dell'architettura](#panoramica-dellarchitettura)
2. [File principali](#file-principali)
3. [Formato del blob binario LNG1](#formato-del-blob-binario-lng1)
4. [Sistema ID Map](#sistema-di-mappatura-id)
5. [Ciclo di vita del servizio](#ciclo-di-vita-del-servizio)
6. [Flusso di ricerca della traduzione](#flusso-di-ricerca-della-traduzione)
7. [Gestione dell'elenco delle lingue](#gestione-degli-elenchi-delle-lingue)
8. [Aggiornamento del pacchetto linguistico della scheda SD](#aggiornamento-del-pacchetto-di-lingue-da-scheda-sd)
9. [Strutture dati](#strutture-dati)
10. [Riferimento dell'API pubblica](#riferimento-dellapi-pubblica)
11. [Costanti di configurazione](#costanti-di-configurazione)
12. [Considerazioni sulla memoria](#considerazioni-sulla-memoria)
13. [Creazione di un pacchetto linguistico](#creazione-di-un-language-pack)
14. [Moduli correlati](#moduli-correlati)

---

## Panoramica dell'architettura

Il sistema di traduzione opera su tre livelli:

```mermaid
graph TD
    subgraph FW["Firmware (integrato in compilazione)"]
        EN["esp3d_translations_english()\n.rodata - zero DRAM"]
        DEFS["esp3d_translations_defs.inc\nesp3d_system_translations_defs.inc\nesp3d_target_translations_defs.inc\n(definizioni X-macro)"]
        IDMAP["ESP3DTranslationIdMap[]\nfile_id ↔ ESP3DLabel\n(flash, non DRAM)"]
    end

    subgraph PART["Partizione ui_resources (flash mappata in memoria)"]
        SLOT1["Blob lang1\n(formato LNG1)"]
        SLOT2["Blob lang2\n(formato LNG1)"]
        SLOT3["Blob lang3\n(formato LNG1)"]
    end

    subgraph SVC["ESP3DTranslationService"]
        BEGIN["begin()\nlettura impostazione → scansione slot → puntatore al blob"]
        LOOKUP["lookup()\nricerca binaria nel blob\nfallback → english()"]
        TRANSLATE["translate(label, ...)\nformatta la stringa o restituisce il puntatore"]
        LIST["getLanguagesList()\nscan slot headers"]
    end

    subgraph SETTINGS["ESP3DSettings (NVS)"]
        LANG_SETTING["esp3d_ui_language\n(language code string)"]
    end

    subgraph SD["Scheda SD (facoltativa)"]
        LNG_FILE["file INI ui_*.lng"]
    end

    subgraph UPDATE["Percorso di aggiornamento SD"]
        PARSE["lngPackIniCallback()"]
        BUILD["LngPackBuild buffer\n(~9 KB heap, single alloc)"]
        WRITE["esp3d_resources_write_blob()"]
    end

    subgraph UI["Schermate dell'interfaccia"]
        LANG_SCR["languages_screen.cpp\n(select + apply)"]
        ALL_SCR["All other screens\n(esp3dTranslationService.translate)"]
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

All'avvio `begin()` legge il codice lingua persistito da NVS, scansiona i tre slot di partizione e fissa il puntatore del blob corrispondente. Tutte le chiamate successive a `translate()` eseguono una ricerca binaria in quel blob; le etichette non presenti nel blob ricorrono alla tabella in inglese compilata nel codice. Nessun dato di stringa viene mai copiato in DRAM.

---

## File principali

| File | Scopo |
|---|---|
| `main/modules/translations/esp3d_translation_service.h` | Dichiarazione della classe `ESP3DTranslationService` |
| `main/modules/translations/esp3d_translation_service.cpp` | Implementazione del servizio, convalida del blob, percorso di aggiornamento da SD |
| `main/display/esp3d_translations_id_map.h` | `ESP3DTranslationIdEntry`, `ESP3DTranslationIdMap[]`, helper di ricerca |
| `main/display/esp3d_lang_packs.h` | Costanti generate con il numero di slot e gli ID djb2 (`ESP3D_LANG_SLOT_*`) |
| `main/display/esp3d_translations_list.h` | Enum `ESP3DLabel` (un valore per ogni stringa traducibile) |

I file `.inc` inclusi da `esp3d_translations_id_map.h` sono tabelle X-macro generate dal sistema di build:

| File `.inc` | Ambito |
|---|---|
| `esp3d_translations_defs.inc` | Etichette UI comuni |
| `esp3d_system_translations_defs.inc` | Etichette di sistema/comunicazione |
| `esp3d_target_translations_defs.inc` | Etichette specifiche del target CNC |

---

## Formato del blob binario LNG1

Ogni slot lingua nella partizione `ui_resources` memorizza esattamente un blob LNG1. Il formato è little-endian e deve corrispondere a `tools/build_scripts/lang_packs.py`.

### Layout dei byte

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

### Definizioni delle struct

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

### Regole di convalida (imposte da `validateLangBlob()`)

| Regola | Dettaglio |
|---|---|
| Dimensione minima | ≥ `sizeof(LangBlobHeader)` (40 byte) |
| Magic | `hdr->magic == "LNG1"` |
| Non vuoto | `hdr->count > 0` |
| Le voci rientrano | `40 + count × 4 ≤ blobSize` |
| Terminato con NUL | `blob[blobSize - 1] == 0` |
| Ordinato | `entries[i].file_id > entries[i-1].file_id` (crescente rigoroso) |
| Offset validi | Ogni `entry.offset` ≥ entriesEnd e < blobSize |

---

## Sistema di mappatura ID

Ogni stringa traducibile ha due identificatori che devono restare sincronizzati:

| Identificatore | Tipo | Usato in |
|---|---|---|
| `ESP3DLabel` | valore enum C++ | Codice sorgente — passato a `translate()` |
| `file_id` (l_X) | `uint16_t` | File `.lng` su SD, voci del blob LNG1 |

La mappatura è mantenuta in `ESP3DTranslationIdMap[]`, una tabella generata a tempo di compilazione da X-macro:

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

Il servizio usa un percorso veloce O(1): `fileIdForLabel()` verifica se `ESP3DTranslationIdMap[idx].label == label` (vero quando la tabella è generata nell'ordine dell'enum), ricorrendo a una scansione lineare solo se questa ipotesi non vale.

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

## Ciclo di vita del servizio

```mermaid
sequenceDiagram
    participant MAIN as main.cpp / ESP3DX::begin()
    participant SVC  as ESP3DTranslationService
    participant NVS  as ESP3DSettings (NVS)
    participant RES  as esp3d_resources (flash mappata in memoria)

    MAIN->>SVC: begin()
    SVC->>NVS: readString(esp3d_ui_language)
    NVS-->>SVC: "fr" (o "default" / "")

    alt code == "default" o vuoto
        SVC-->>MAIN: _started=true, _blob=nullptr (inglese)
    else lingua richiesta
        loop slot 0..2
            SVC->>RES: esp3d_resources_get_blob(kLangSlotIds[i], &size)
            RES-->>SVC: puntatore del blob + dimensione
            SVC->>SVC: validateLangBlob()
            SVC->>SVC: confronto del codice (strcasecmp)
            alt corrispondenza trovata
                SVC->>SVC: _blob = blob, _blobSize, _blobCount
            end
        end
        SVC-->>MAIN: _started=true
    end

    MAIN->>SVC: translate(label, ...)
    SVC-->>MAIN: const char* (risidente in flash, nessuna copia)

    MAIN->>SVC: end()
    SVC->>SVC: _blob=nullptr, _blobSize=0
```

### Passi di `begin()`

1. Azzera tutto lo stato (`_blob = nullptr`, `_blobSize = 0`, `_blobCount = 0`).
2. Legge `ESP3DSettingIndex::esp3d_ui_language` da NVS.
3. Se il codice memorizzato è vuoto o `"default"`: segna l'avvio e ritorna — viene usato l'inglese.
4. Itera i tre slot di partizione (`lang1`, `lang2`, `lang3`):
   - Recupera il puntatore al blob tramite `esp3d_resources_get_blob()`.
   - Valida con `validateLangBlob()`.
   - Confronta il campo `code` del blob (senza distinguere maiuscole e minuscole) con il codice richiesto.
   - In caso di corrispondenza: memorizza `_blob`, `_blobSize`, `_blobCount` e interrompe.
5. Se nessuno slot corrisponde: registra un errore e torna all'inglese (`_blob` resta `nullptr`).
6. Imposta `_started = true`.

### Passi di `end()`

Azzera `_blob`, `_blobSize`, `_blobCount`. Non tocca NVS; la preferenza di lingua viene conservata tra i riavvii.

---

## Flusso di ricerca della traduzione

```mermaid
flowchart TD
    A["translate(label, ...)"] --> B{_started?}
    B -- No --> Z["return '???'"]
    B -- Sì --> C{etichetta valida?}
    C -- No --> Z
    C -- Sì --> D["fileIdForLabel(label)\n→ file_id"]
    D --> E{_blob != nullptr?}

    E -- Sì --> F["Ricerca binaria in LangBlobEntry[]\nper file_id"]
    F --> G{Trovato?}
    G -- Sì --> CHK{"Same printf conversions\nas English? (a14)"}
    CHK -- Sì --> H["Return blob + entry.offset\n(mmapped flash pointer)"]
    CHK -- No --> I
    G -- No --> I["esp3d_translations_english(label)\n(firmware .rodata pointer)"]
    E -- No --> I

    H --> J{Contiene '%'?}
    I --> J
    J -- No --> K["Return pointer directly\n(zero copy)"]
    J -- Sì --> L["vsnprintf into localBuffer[64]\nor malloc if larger"]
    L --> M["Memorizza in std::string statico\n(sotto il mutex di formattazione)\nRestituisci c_str()"]
```

La ricerca binaria viene eseguita sull'array ordinato `LangBlobEntry` in O(log n). Le etichette presenti nel blob restituiscono un puntatore diretto nella flash mappata in memoria. Le etichette assenti dal blob (ad esempio, aggiunte al firmware dopo la creazione del pack) ricorrono in modo trasparente all'inglese.

**Regole di sicurezza a14:**

- **Controllo del formato.** Una stringa del pack viene usata solo se ha esattamente le stesse conversioni `printf`, nello stesso ordine, del riferimento in inglese (`%%` ignorato; un `%` penzolante alla fine conta come una conversione). Altrimenti `translate()` leggerebbe varargs mancanti o errati e potrebbe causare un crash: viene usata la stringa in inglese, con un log di errore che indica l'id della stringa. Le stringhe senza `%` da nessuna delle due parti seguono un percorso veloce senza controllo. Quindi un pack linguistico non può mai alterare un formato; i messaggi che richiedono numeri usano un formato fisso attorno a un'etichetta senza specificatori.
- **Mutex di formattazione.** `translate()` e `getEntry()` vengono chiamate dal task LVGL e dal task host gcode; i buffer di formattazione statici condivisi (`std::string`, `char[]`) ora vengono scritti sotto un mutex, poiché scritture concorrenti non sincronizzate costituivano una data race (rischio di corruzione dell'heap). Il puntatore restituito è comunque un buffer condiviso: chi lo conserva (titoli, etichette delle unità) lo copia prima.
- **Memoria esaurita.** Salvare una traduzione formattata, oppure enumerare i pack linguistici (`getLanguagesList()`), intercetta `std::bad_alloc`: viene registrato un log di errore con l'heap libero e il blocco più grande, e viene restituito tutto ciò che è stato raccolto finora, invece di resettare la scheda.

---

## Gestione degli elenchi delle lingue

`getLanguagesList()` analizza tutti e tre gli slot di partizione per costruire gli elenchi restituiti da `getLanguagesLabels()` e `getLanguagesValues()`. La voce "English (default)" viene sempre inserita per prima con il valore `"default"`.

```
_values = ["default", "fr", "de"]
_labels = ["English (default)", "Français", "Deutsch"]
```

Questi vettori vengono utilizzati da `languages_screen.cpp` per popolare l'interfaccia di selezione della lingua. Dopo che l'utente conferma una scelta, la schermata scrive il codice selezionato in NVS (`esp3d_ui_language`) e avvia un riavvio. `begin()` al boot successivo fissa il nuovo blob.

---

## Aggiornamento del pacchetto di lingue da scheda SD

Quando il servizio di aggiornamento trova i file `.lng` sulla scheda SD, chiama `esp3d_lang_packs_update_from_sd()` (compilato solo quando `ESP3D_SD_CARD_FEATURE` è abilitato). Questo converte i pacchetti in formato INI in blob LNG1 e li scrive nello slot di partizione appropriato.

### Formato del file .lng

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

- I nomi delle sezioni e delle chiavi non distinguono maiuscole da minuscole.
- I valori stringa supportano sequenze di escape: `\n`, `\t`, `\r`, `\\`.
- Gli ID `l_X` sconosciuti (non presenti in questa build del firmware) vengono ignorati silenziosamente.
- Gli ID duplicati mantengono la prima occorrenza.
- Il codice `"default"` è riservato e viene rifiutato.

### Sequenza di aggiornamento

```mermaid
flowchart TD
    A["esp3d_lang_packs_update_from_sd()"] --> B["Cerca /ui_*.lng nella radice SD"]
    B --> C{File trovati?}
    C -- No --> Z["Restituisci 0"]
    C -- Sì --> D["malloc LngPackBuild\n(~9 KB di heap, blocco singolo)"]
    D --> E{Allocazione OK?}
    E -- No --> Z
    E -- Sì --> F["Per ogni file ui_*.lng"]

    F --> G["lngBuildAndWritePack(path)"]
    G --> G1["Analizza INI tramite ESP3DConfigFile\n+ lngPackIniCallback()"]
    G1 --> G2["Valida: slot, codice, nome, conteggio"]
    G2 --> G3["Sort entries by file_id\n(insertion sort)"]
    G3 --> G4["Compact pool:\nmove strings after real entries"]
    G4 --> G5["Assembla LangBlobHeader + voci direttamente sul posto"]
    G5 --> G6["esp3d_resources_write_blob()\n→ partition slot"]
    G6 --> H{Successo?}
    H -- Sì --> I["Rinomina /ui_x.lng → /ui_x.ok"]
    H -- No --> J["Rinomina /ui_x.lng → /ui_x.bad"]
    I & J --> K["File successivo"]
    K --> F
    F --> L["libera LngPackBuild"]
    L --> M["Restituisce il numero di scritti"]
```

### Compattazione del pool

`LngPackBuild` preallocates the pool starting at `kLngPoolStart` (regione delle voci nel caso peggiore = `40 + ESP3DTranslationIdMapSize × 4`). Dopo il parsing, il numero reale di voci è noto e il pool viene spostato a sinistra con `memmove` per eliminare lo spazio non utilizzato. In questo modo si evita qualsiasi allocazione secondaria.

```
Before compaction:
[header 40B][entries×MAX][unused gap][pool strings]
                         ↑ kLngPoolStart

After compaction:
[header 40B][entries×actual][pool strings]
```

Gli offset delle stringhe vengono regolati in base alla quantità di spostamento prima di essere scritti nel blob finale.

### Nome dei file dopo l'aggiornamento

| Risultato | Rinominato in |
|---|---|
| Successo | `/ui_x.ok` |
| Fallimento | `/ui_x.bad` |

Se il nome di destinazione esiste già, prima della rinomina viene spostato su una variante numerata (`/ui_x.ok1`, `/ui_x.ok2`, …), usando lo stesso schema del servizio di aggiornamento principale.

---

## Strutture dati

### `LangBlobHeader` (interna, `esp3d_translation_service.cpp`)

| Campo | Tipo | Dimensione | Descrizione |
|---|---|---|---|
| `magic` | `char[4]` | 4 B | Deve essere `"LNG1"` |
| `code` | `char[8]` | 8 B | Codice lingua, con padding NUL (ad es. `"fr"`) |
| `name` | `char[24]` | 24 B | Nome visualizzato, UTF-8 con padding NUL |
| `count` | `uint16_t` | 2 B | Numero di record `LangBlobEntry` |
| `reserved` | `uint16_t` | 2 B | Riservato, deve essere 0 |
| **Totale** | | **40 B** | Verificato tramite `static_assert` |

### `LangBlobEntry` (interna, `esp3d_translation_service.cpp`)

| Campo | Tipo | Dimensione | Descrizione |
|---|---|---|---|
| `file_id` | `uint16_t` | 2 B | Id numerico l_X; array ordinato in modo crescente |
| `offset` | `uint16_t` | 2 B | Offset in byte dall'inizio del blob alla stringa NUL |
| **Totale** | | **4 B** | Verificato tramite `static_assert` |

### `ESP3DTranslationIdEntry` (`esp3d_translations_id_map.h`)

| Campo | Tipo | Descrizione |
|---|---|---|
| `file_id` | `uint16_t` | Id numerico l_X usato nei file `.lng` e nei blob LNG1 |
| `label` | `ESP3DLabel` | Valore enum interno usato nel codice sorgente |

### `LngPackBuild` (namespace anonima interna, solo aggiornamento SD)

| Campo | Tipo | Descrizione |
|---|---|---|
| `entries[]` | `LangBlobEntry[ESP3DTranslationIdMapSize]` | Accumula le voci analizzate |
| `blob[]` | `uint8_t[ESP3D_LANG_SLOT_SIZE]` | Buffer di lavoro (8 192 B); diventa il blob finale |
| `poolPos` | `uint32_t` | Cursore di scrittura in `blob` (parte da `kLngPoolStart`) |
| `count` | `uint16_t` | Numero di voci valide accumulate |
| `slot` | `int` | Slot di destinazione (1–3) da `target_slot` in `[info]` |
| `code[9]` | `char` | Codice lingua da `[info]` |
| `name[25]` | `char` | Nome visualizzato da `[info]` |

Allocato come singolo `malloc(sizeof(LngPackBuild))` (~9 KB) per l'intero passaggio di aggiornamento, quindi liberato immediatamente dopo.

---

## Riferimento dell'API pubblica

### `ESP3DTranslationService`

#### Ciclo di vita

| Metodo | Restituisce | Descrizione |
|---|---|---|
| `begin()` | `bool` | Legge l'impostazione della lingua in NVS, scansiona gli slot della partizione, fissa il blob attivo. Restituisce `true` in caso di successo (incluso il fallback in inglese). |
| `handle()` | `void` | Nessuna operazione; esiste per coerenza con gli altri moduli del servizio. |
| `end()` | `void` | Rilascia il riferimento al blob (`_blob = nullptr`). L'impostazione NVS viene conservata. |

#### Accesso alle traduzioni

| Metodo | Restituisce | Descrizione |
|---|---|---|
| `translate(ESP3DLabel label, ...)` | `const char*` | Traduce `label` con formattazione opzionale in stile `printf`. Per le stringhe senza `%` il puntatore mmappato viene restituito direttamente (zero copy). |
| `getRawTranslation(ESP3DLabel label)` | `const char*` | Restituisce la stringa di traduzione grezza senza formattazione. Gli specificatori `%d`/`%s` vengono mantenuti verbatim (usato dal dump del comando `[ESP460]`). |
| `getEntry(ESP3DLabel label)` | `const char*` | Restituisce la stringa chiave l_X per una label (ad es. `"l_0"`). Usato dai gestori dei comandi WebUI/ESP3D. |

#### Gestione delle lingue

| Metodo | Restituisce | Descrizione |
|---|---|---|
| `getLanguagesList()` | `uint16_t` | Scansiona tutti gli slot della partizione e popola i vettori interni label/valore. Restituisce il conteggio totale inclusa la voce inglese integrata. |
| `getLanguagesLabels()` | `std::vector<std::string>` | Nomi visualizzati (ad es. `"Français"`). Chiama prima `getLanguagesList()`. |
| `getLanguagesValues()` | `std::vector<std::string>` | Valori dei codici memorizzati in NVS (ad es. `"fr"`). Chiama prima `getLanguagesList()`. |
| `getLanguageCode()` | `const char*` | Codice della lingua attualmente attiva (`"default"` quando è inglese). |

#### Stato

| Metodo | Restituisce | Descrizione |
|---|---|---|
| `started()` | `bool` | `true` dopo una chiamata a `begin()` riuscita. |

### Istanza globale

```cpp
extern ESP3DTranslationService esp3dTranslationService;
```

Tutte le schermate chiamano direttamente `esp3dTranslationService.translate(ESP3DLabel::some_label)`.

### Helper C (aggiornamento SD)

```cpp
// Defined in esp3d_translation_service.cpp, guarded by ESP3D_SD_CARD_FEATURE
uint8_t esp3d_lang_packs_update_from_sd();
```

Scansiona la radice della SD per cercare i file `/ui_*.lng`, converte ciascuno in un blob LNG1, lo scrive nello slot indicato da `target_slot` nella sezione `[info]` del file e rinomina il file in `.ok` o `.bad`. Restituisce il numero di pacchetti scritti correttamente.

### Fallback in inglese C

```cpp
// Defined in esp3d_translations_init.cpp (generated from X-macros)
const char* esp3d_translations_english(ESP3DLabel label);
```

Restituisce un puntatore alla `.rodata` del firmware per qualsiasi etichetta. Chiamata da `lookup()` quando il blob attivo non ha una voce per quell'etichetta, oppure quando non è caricato alcun blob (modalità inglese).

---

## Costanti di configurazione

Tutte le costanti in `main/display/esp3d_lang_packs.h` sono generate automaticamente da `tools/build_scripts/generate_resources.py` e non devono essere modificate manualmente.

| Costante | Valore | Descrizione |
|---|---|---|
| `ESP3D_LANG_SLOT_COUNT` | `3` | Numero di slot linguistici nella partizione `ui_resources` |
| `ESP3D_LANG_SLOT_SIZE` | `8192` | Dimensione massima del blob per slot in byte |
| `ESP3D_LANG_SLOT_ID_LANG1` | `0x68B8` | ID risorsa djb2 per lo slot 1 |
| `ESP3D_LANG_SLOT_ID_LANG2` | `0x68B9` | ID risorsa djb2 per lo slot 2 |
| `ESP3D_LANG_SLOT_ID_LANG3` | `0x68BA` | ID risorsa djb2 per lo slot 3 |
| `ESP3D_LANG_SLOT_IDS_INIT` | `{0x68B8, 0x68B9, 0x68BA}` | Inizializzatore per l'array `kLangSlotIds[]` |

Il servizio associa l'indice dello slot all'ID risorsa tramite:

```cpp
static const uint16_t kLangSlotIds[ESP3D_LANG_SLOT_COUNT] = ESP3D_LANG_SLOT_IDS_INIT;
```

La chiave NVS della lingua attiva è `ESP3DSettingIndex::esp3d_ui_language` (una stringa breve, ad es. `"fr"` o `"default"`).

---

## Considerazioni sulla memoria

Il servizio di traduzione è progettato per funzionare entro i severi vincoli di heap dell'ESP32 (fino a ~10 KB liberi in modalità Bluetooth).

| Aspetto | Strategia |
|---|---|
| Archiviazione delle stringhe | Puntatori direttamente nella flash mappata in memoria o in `.rodata` — nessuna copia in DRAM |
| Tabella della mappa ID | Archiviata in flash (non in DRAM) come array `static const` |
| Elenchi delle lingue | `std::vector<std::string>` costruito solo durante le chiamate a `getLanguagesList()` |
| Formattazione di `translate()` | Usa un `char localBuffer[64]` sullo stack per le stringhe brevi; ricorre a `malloc` solo quando il risultato formattato supera i 63 byte (liberato immediatamente dopo la copia in `static std::string`) |
| Buffer di aggiornamento SD | Un singolo `malloc(sizeof(LngPackBuild))` ≈ 9 KB; allocato solo durante l'aggiornamento, liberato immediatamente dopo |
| Convalida degli slot | `validateLangBlob()` valida interamente all'interno della regione mappata in memoria; nessun dato viene copiato in DRAM |

**Critico**: `translate()` restituisce un puntatore `static std::string::c_str()` quando è necessaria la formattazione. Questo puntatore viene invalidato dalla chiamata successiva a `translate()` con uno specificatore di formato. Chiama il risultato immediatamente o lo copia prima di effettuare un'altra chiamata di traduzione con formato.

---

## Creazione di un Language Pack

1. **Ottieni l'elenco delle stringhe** — esegui `tools/language_packs/build_template.py` per generare un template `.lng` contenente tutte le chiavi `l_X` con i loro valori predefiniti in inglese.

2. **Inserisci le traduzioni** — modifica la sezione `[translations]`. Sequenze di escape supportate: `\n`, `\t`, `\r`, `\\`. Mantieni ogni `%d` / `%s` / `%lu`… del testo inglese, nello stesso ordine: una stringa le cui conversioni sono diverse viene ignorata e mostrata in inglese (a14).

3. **Imposta i metadati** nella sezione `[info]`:
   ```ini
   [info]
   code        = fr           ; short language code (≤7 chars, not "default")
   name        = Français     ; display name shown in the language picker (≤23 chars)
   target_slot = 1            ; 1, 2, or 3 — which slot to write
   ```

4. **Audit** con `tools/language_packs/audit_translations.py` per rilevare chiavi mancanti o sconosciute.

5. **Distribuzione tramite scheda SD** — copia il file come `/ui_mypack.lng` nella radice della scheda SD (il nome deve iniziare con `ui_` e terminare con `.lng`). Al successivo avvio, il servizio di aggiornamento lo converterà e lo rinominerà in `/ui_mypack.ok`. Il codice lingua scritto in questo slot potrà quindi essere selezionato da **Settings → Language**.

6. **Distribuzione tramite il sistema di build** — inserisci il file `.lng` nel manifest delle risorse in modo che `generate_resources.py` lo includa durante la build. Consulta `docs/ui_resources/development.md` per l'intera pipeline.

---

## Moduli correlati

| Modulo | Relazione |
|---|---|
| [`esp3d_core`](esp3d_core.md) | `ESP3DSettings` (NVS) memorizza il codice lingua attivo; `ESP3DX::begin()` chiama `esp3dTranslationService.begin()` |
| [`values`](values.md) | Il sistema osservabile `ESP3DValues` provoca l'aggiornamento dell'interfaccia dopo il cambio di lingua |
| [`Build,_Resource_&_Development_Toolchain`](Build_and_Development_Tools.md) | `generate_resources.py` genera `esp3d_lang_packs.h`; `build_template.py` e `audit_translations.py` supportano la creazione dei pacchetti |
| [`Storage_&_Configuration`](Storage_and_Configuration.md) (tramite il modulo `config_file`) | `ESP3DConfigFile` analizza i file INI `.lng` dalla SD; `esp3d_sd` fornisce l'iterazione delle directory per la scansione di aggiornamento |


## Documenti di progettazione (repository)

- [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
- [language_packs](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/language_packs.md)
