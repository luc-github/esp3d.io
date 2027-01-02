---
title: "Modul des Übersetzungsdienstes"
---

# Modul des Übersetzungsdienstes

Der **Übersetzungsdienst** stellt mehrsprachige Unterstützung der Benutzeroberfläche zur Laufzeit für die ESP3D-X-Firmware des Handbediengeräts bereit. Er liefert übersetzte Zeichenketten aus LNG1-Blobs, die in der Flash-Partition `ui_resources` speicherabgebildet sind, mit einem Fallback pro Beschriftung auf englische Zeichenketten, die direkt in `.rodata` der Firmware kompiliert sind. Im normalen Betrieb wird niemals eine Kopie einer Zeichenkette im Heap angelegt.

---

## Inhaltsverzeichnis

1. [Architekturübersicht](#architekturübersicht)
2. [Wichtige Dateien](#wichtige-dateien)
3. [Format des LNG1-Binary-Blobs](#format-des-lng1-binär-blobs)
4. [ID-Map-System](#id-zuordnungssystem)
5. [Lebenszyklus des Dienstes](#service-lebenszyklus)
6. [Ablauf der Übersetzungssuche](#ablauf-der-übersetzungssuche)
7. [Verwaltung der Sprachliste](#verwaltung-der-sprachlisten)
8. [Aktualisierung des Sprachpakets auf der SD-Karte](#aktualisierung-des-sprachpakets-über-die-sd-karte)
9. [Datenstrukturen](#datenstrukturen)
10. [Referenz der öffentlichen API](#referenz-zur-öffentlichen-api)
11. [Konfigurationskonstanten](#konfigurationskonstanten)
12. [Hinweise zum Speicher](#speicheraspekte)
13. [Erstellen eines Sprachpakets](#erstellen-eines-sprachpakets)
14. [Verwandte Module](#verwandte-module)

---

## Architekturübersicht

Das Übersetzungssystem arbeitet über drei Schichten hinweg:

```mermaid
graph TD
    subgraph FW["Firmware (fest einkompiliert)"]
        EN["esp3d_translations_english()\n.rodata - kein DRAM"]
        DEFS["esp3d_translations_defs.inc\nesp3d_system_translations_defs.inc\nesp3d_target_translations_defs.inc\n(X-Makro-Definitionen)"]
        IDMAP["ESP3DTranslationIdMap[]\nfile_id ↔ ESP3DLabel\n(Flash, nicht DRAM)"]
    end

    subgraph PART["ui_resources-Partition (mmap-gemappter Flash-Speicher)"]
        SLOT1["lang1-Blob\n(LNG1-Format)"]
        SLOT2["lang2-Blob\n(LNG1-Format)"]
        SLOT3["lang3-Blob\n(LNG1-Format)"]
    end

    subgraph SVC["ESP3DTranslationService"]
        BEGIN["begin()\nEinstellung lesen → Slots durchsuchen → Blob fixieren"]
        LOOKUP["lookup()\nBinäre Suche im Blob\nFallback → english()"]
        TRANSLATE["translate(label, ...)\nFormat-String oder Zeiger zurückgeben"]
        LIST["getLanguagesList()\nSlot-Header scannen"]
    end

    subgraph SETTINGS["ESP3DSettings (NVS)"]
        LANG_SETTING["esp3d_ui_language\n(Sprachcode-Zeichenkette)"]
    end

    subgraph SD["SD-Karte (optional)"]
        LNG_FILE["ui_*.lng INI-Dateien"]
    end

    subgraph UPDATE["SD-Update-Pfad"]
        PARSE["lngPackIniCallback()"]
        BUILD["LngPackBuild-Puffer\n(~9 KB Heap, einzelne Allokierung)"]
        WRITE["esp3d_resources_write_blob()"]
    end

    subgraph UI["UI-Ansichten"]
        LANG_SCR["languages_screen.cpp\n(Auswahl + Anwenden)"]
        ALL_SCR["Alle anderen Ansichten\n(esp3dTranslationService.translate)"]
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

Beim Start liest `begin()` den dauerhaft gespeicherten Sprachcode aus NVS, durchsucht die drei Partitionsslots und fixiert den passenden Blob-Pointer. Alle folgenden `translate()`-Aufrufe führen eine binäre Suche in diesem Blob durch; Bezeichnungen, die nicht im Blob enthalten sind, greifen auf die kompilierte englische Tabelle zurück. Es werden niemals String-Daten in den DRAM kopiert.

---

## Wichtige Dateien

| Datei | Zweck |
|---|---|
| `main/modules/translations/esp3d_translation_service.h` | Deklaration der Klasse `ESP3DTranslationService` |
| `main/modules/translations/esp3d_translation_service.cpp` | Service-Implementierung, Blob-Validierung, SD-Update-Pfad |
| `main/display/esp3d_translations_id_map.h` | `ESP3DTranslationIdEntry`, `ESP3DTranslationIdMap[]`, Lookup-Helfer |
| `main/display/esp3d_lang_packs.h` | Generierte Slot-Anzahl- und djb2-ID-Konstanten (`ESP3D_LANG_SLOT_*`) |
| `main/display/esp3d_translations_list.h` | `ESP3DLabel`-Enum (ein Wert pro übersetzbarem String) |

Die von `esp3d_translations_id_map.h` eingebundenen `.inc`-Dateien sind X-Macro-Tabellen, die vom Build-System generiert werden:

| `.inc`-Datei | Geltungsbereich |
|---|---|
| `esp3d_translations_defs.inc` | Gemeinsame UI-Bezeichnungen |
| `esp3d_system_translations_defs.inc` | System-/Kommunikationsbezeichnungen |
| `esp3d_target_translations_defs.inc` | CNC-Zielsystemspezifische Bezeichnungen |

---

## Format des LNG1-Binär-Blobs

Jeder Sprachslot in der Partition `ui_resources` speichert genau einen LNG1-Blob. Das Format ist Little-Endian und muss mit `tools/build_scripts/lang_packs.py` übereinstimmen.

### Byte-Layout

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

### Struct-Definitionen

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

### Validierungsregeln (durch `validateLangBlob()` erzwungen)

| Regel | Detail |
|---|---|
| Minimale Größe | ≥ `sizeof(LangBlobHeader)` (40 Bytes) |
| Magic-Number | `hdr->magic == "LNG1"` |
| Nicht leer | `hdr->count > 0` |
| Einträge passen | `40 + count × 4 ≤ blobSize` |
| NUL-terminiert | `blob[blobSize - 1] == 0` |
| Sortiert | `entries[i].file_id > entries[i-1].file_id` (strikt aufsteigend) |
| Gültige Offsets | Jeder `entry.offset` ≥ entriesEnd und < blobSize |

---

## ID-Zuordnungssystem

Jede übersetzbare Zeichenkette hat zwei Bezeichner, die synchron bleiben müssen:

| Bezeichner | Typ | Verwendet in |
|---|---|---|
| `ESP3DLabel` | C++ enum-Wert | Quellcode — wird an `translate()` übergeben |
| `file_id` (l_X) | `uint16_t` | `.lng`-Dateien auf SD, LNG1-Blob-Einträge |

Die Zuordnung wird in `ESP3DTranslationIdMap[]` gepflegt, einer Compile-Time-Tabelle, die aus X-Makros generiert wird:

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

Der Service verwendet einen schnellen Pfad mit O(1): `fileIdForLabel()` prüft, ob `ESP3DTranslationIdMap[idx].label == label` ist (wahr, wenn die Tabelle in Enum-Reihenfolge generiert wird) und greift nur dann auf einen linearen Suchlauf zurück, wenn diese Annahme nicht zutrifft.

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

## Service-Lebenszyklus

```mermaid
sequenceDiagram
    participant MAIN as main.cpp / ESP3DX::begin()
    participant SVC  as ESP3DTranslationService
    participant NVS  as ESP3DSettings (NVS)
    participant RES  as esp3d_resources (gemappter Flash-Speicher)

    MAIN->>SVC: begin()
    SVC->>NVS: readString(esp3d_ui_language)
    NVS-->>SVC: "fr" (oder "default" / "")

    alt code == "default" oder leer
        SVC-->>MAIN: _started=true, _blob=nullptr (Englisch)
    else Angeforderte Sprache
        loop Slot 0..2
            SVC->>RES: esp3d_resources_get_blob(kLangSlotIds[i], &size)
            RES-->>SVC: Blob-Pointer + Größe
            SVC->>SVC: validateLangBlob()
            SVC->>SVC: Code vergleichen (strcasecmp)
            alt Übereinstimmung gefunden
                SVC->>SVC: _blob = blob, _blobSize, _blobCount
            end
        end
        SVC-->>MAIN: _started=true
    end

    MAIN->>SVC: translate(label, ...)
    SVC-->>MAIN: const char* (im Flash-Speicher, keine Kopie)

    MAIN->>SVC: end()
    SVC->>SVC: _blob=nullptr, _blobSize=0
```

### Schritte von `begin()`

1. Gesamten Zustand zurücksetzen (`_blob = nullptr`, `_blobSize = 0`, `_blobCount = 0`).
2. `ESP3DSettingIndex::esp3d_ui_language` aus NVS lesen.
3. Wenn der gespeicherte Code leer oder `"default"` ist: als gestartet markieren und zurückkehren — Englisch wird verwendet.
4. Die drei Partition-Slots (`lang1`, `lang2`, `lang3`) durchlaufen:
   - Den Blob-Zeiger über `esp3d_resources_get_blob()` abrufen.
   - Mit `validateLangBlob()` validieren.
   - Das `code`-Feld des Blobs (ohne Beachtung der Groß-/Kleinschreibung) mit dem angeforderten Code vergleichen.
   - Bei Übereinstimmung: `_blob`, `_blobSize`, `_blobCount` speichern und abbrechen.
5. Wenn kein Slot übereinstimmt: einen Fehler protokollieren und auf Englisch zurückfallen (`_blob` bleibt `nullptr`).
6. `_started = true` setzen.

### Schritte von `end()`

Löscht `_blob`, `_blobSize`, `_blobCount`. Berührt NVS nicht; die Spracheinstellung bleibt über Neustarts hinweg erhalten.

---

## Ablauf der Übersetzungssuche

```mermaid
flowchart TD
    A["translate(label, ...)"] --> B{_started?}
    B -- Nein --> Z["return '???' "]
    B -- Ja --> C{Label gültig?}
    C -- Nein --> Z
    C -- Ja --> D["fileIdForLabel(label)\n→ file_id"]
    D --> E{_blob != nullptr?}

    E -- Ja --> F["Binäre Suche in LangBlobEntry[]\nnach file_id"]
    F --> G{Gefunden?}
    G -- Ja --> CHK{"Gleiche printf-Konvertierungen\nwie Englisch? (a14)"}
    CHK -- Ja --> H["Blob + entry.offset zurückgeben\n(mmgemappter Flash-Pointer)"]
    CHK -- Nein --> I
    G -- Nein --> I["esp3d_translations_english(label)\n(.rodata-Pointer der Firmware)"]
    E -- Nein --> I

    H --> J{Enthält '%'?}
    I --> J
    J -- Nein --> K["Pointer direkt zurückgeben\n(ohne Kopie)"]
    J -- Ja --> L["vsnprintf in localBuffer[64]\noder malloc, wenn größer"]
    L --> M["In einem statischen std::string speichern\n(unter dem Formatierungs-Mutex)\nc_str() zurückgeben"]
```

Die binäre Suche läuft auf dem sortierten `LangBlobEntry`-Array in O(log n). Labels, die im Blob vorhanden sind, geben einen direkten Pointer in den gemappten Flash-Speicher zurück. Labels, die nicht im Blob enthalten sind (z. B. nach dem Erstellen des Packs zur Firmware hinzugefügt), fallen transparent auf Englisch zurück.

**Sicherheitsregeln a14:**

- **Formatprüfung.** Ein Pack-String wird nur verwendet, wenn er genau dieselben `printf`-Konvertierungen in derselben Reihenfolge wie die englische Referenz enthält (`%%` wird übersprungen; ein einzelnes `%` am Ende zählt als Konvertierung). Andernfalls würde `translate()` fehlende oder falsche Varargs lesen und könnte abstürzen: Stattdessen wird der englische String verwendet, zusammen mit einem Fehlerprotokoll, das die String-ID nennt. Strings ohne `%` auf beiden Seiten durchlaufen einen Schnellpfad ohne Prüfung. Ein Sprachpack kann therefore also niemals ein Format verändern; Meldungen, die Zahlen benötigen, verwenden ein festes Format um ein Label ohne Spezifikatoren.
- **Formatierungs-Mutex.** `translate()` und `getEntry()` werden aus dem LVGL-Task und aus dem Gcode-Host-Task aufgerufen; die gemeinsamen statischen Formatierungspuffer (`std::string`, `char[]`) werden jetzt unter einem Mutex geschrieben, da gleichzeitige unsynchronisierte Schreibzugriffe eine Data Race darstellten (Gefahr der Heap-Korruption). Der zurückgegebene Pointer ist weiterhin ein gemeinsamer Puffer: Aufrufer, die ihn behalten (Titel, Einheit-Labels), kopieren ihn zuerst.
- **Speichermangel.** Das Speichern einer formatierten Übersetzung oder das Aufzählen der Sprachpacks (`getLanguagesList()`) fängt `std::bad_alloc` ab: Es wird ein Fehlerprotokoll mit dem freien Heap und dem größten Block erzeugt, und alles Bislang Gesammelte wird zurückgegeben, anstatt das Board zurückzusetzen.

---

## Verwaltung der Sprachlisten

`getLanguagesList()` durchsucht alle drei Partitionsslots, um die Listen zu erstellen, die von `getLanguagesLabels()` und `getLanguagesValues()` zurückgegeben werden. Der Eintrag "English (default)" wird immer zuerst mit dem Wert `"default"` eingefügt.

```
_values = ["default", "fr", "de"]
_labels = ["English (default)", "Français", "Deutsch"]
```

Diese Vektoren werden von `languages_screen.cpp` verwendet, um die Sprachauswahl-Benutzeroberfläche zu füllen. Nachdem der Benutzer eine Auswahl bestätigt hat, schreibt der Bildschirm den gewählten Code in den NV-Speicher (`esp3d_ui_language`) und löst einen Neustart aus. `begin()` bindet beim nächsten Bootvorgang den neuen Blob fest.

---

## Aktualisierung des Sprachpakets über die SD-Karte

Wenn der Update-Dienst `.lng`-Dateien auf der SD-Karte findet, ruft er `esp3d_lang_packs_update_from_sd()` auf (wird nur kompiliert, wenn `ESP3D_SD_CARD_FEATURE` aktiviert ist). Dies konvertiert Pakete im INI-Format in LNG1-Blobs und schreibt sie in den entsprechenden Partitionsslot.

### Format der .lng-Dateien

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

- Abschnitts- und Schlüsselnamen sind unabhängig von Groß- und Kleinschreibung.
- Zeichenkettenwerte unterstützen Escape-Sequenzen: `\n`, `\t`, `\r`, `\\`.
- Unbekannte `l_X`-IDs (nicht in diesem Firmware-Build vorhanden) werden stillschweigend übersprungen.
- Doppelte IDs behalten das erste Vorkommen.
- Der Code `"default"` ist reserviert und wird abgelehnt.

### Update-Ablauf

```mermaid
flowchart TD
    A["esp3d_lang_packs_update_from_sd()"] --> B["SD-Wurzel nach /ui_*.lng durchsuchen"]
    B --> C{Dateien gefunden?}
    C -- Nein --> Z["0 zurückgeben"]
    C -- Ja --> D["malloc LngPackBuild\n(~9 KB Heap, ein einzelner Block)"]
    D --> E{Allokation OK?}
    E -- Nein --> Z
    E -- Ja --> F["Für jede ui_*.lng-Datei"]

    F --> G["lngBuildAndWritePack(path)"]
    G --> G1["INI parsen über ESP3DConfigFile\n+ lngPackIniCallback()"]
    G1 --> G2["Validieren: Slot, Code, Name, Anzahl"]
    G2 --> G3["Sort entries by file_id\n(insertion sort)"]
    G3 --> G4["Compact pool:\nmove strings after real entries"]
    G4 --> G5["LangBlobHeader + Einträge direkt am Ort zusammensetzen"]
    G5 --> G6["esp3d_resources_write_blob()\n→ partition slot"]
    G6 --> H{Erfolgreich?}
    H -- Ja --> I["Umbenennen /ui_x.lng → /ui_x.ok"]
    H -- Nein --> J["Umbenennen /ui_x.lng → /ui_x.bad"]
    I & J --> K["Nächste Datei"]
    K --> F
    F --> L["LngPackBuild freigeben"]
    L --> M["Geschriebene Anzahl zurückgeben"]
```

### Pool-Kompaktierung

`LngPackBuild` allokiert den Pool ab `kLngPoolStart` im Voraus (Einlagsbereich im Worst Case = `40 + ESP3DTranslationIdMapSize × 4`). Nach dem Parsen ist die tatsächliche Anzahl der Einträge bekannt, und der Pool wird mit `memmove` nach links verschoben, um die ungenutzte Lücke zu beseitigen. Auf diese Weise wird jede sekundäre Allokation vermieden.

```
Before compaction:
[header 40B][entries×MAX][unused gap][pool strings]
                         ↑ kLngPoolStart

After compaction:
[header 40B][entries×actual][pool strings]
```

Die String-Offsets werden vor dem Schreiben in den finalen Blob um die Verschiebungsgröße angepasst.

### Dateibenennung nach dem Update

| Ergebnis | Umbenannt in |
|---|---|
| Erfolg | `/ui_x.ok` |
| Fehler | `/ui_x.bad` |

Wenn der Zielname bereits existiert, wird vor dem Umbenennen auf eine nummerierte Variante (`/ui_x.ok1`, `/ui_x.ok2`, …) ausgewichen, nach dem gleichen Muster wie der Haupt-Update-Service.

---

## Datenstrukturen

### `LangBlobHeader` (intern, `esp3d_translation_service.cpp`)

| Feld | Typ | Größe | Beschreibung |
|---|---|---|---|
| `magic` | `char[4]` | 4 B | Muss `"LNG1"` sein |
| `code` | `char[8]` | 8 B | Sprachcode, mit NUL aufgefüllt (z. B. `"fr"`) |
| `name` | `char[24]` | 24 B | Anzeigename, mit NUL aufgefülltes UTF-8 |
| `count` | `uint16_t` | 2 B | Anzahl der `LangBlobEntry`-Datensätze |
| `reserved` | `uint16_t` | 2 B | Reserviert, muss 0 sein |
| **Gesamt** | | **40 B** | Wird mit `static_assert` überprüft |

### `LangBlobEntry` (intern, `esp3d_translation_service.cpp`)

| Feld | Typ | Größe | Beschreibung |
|---|---|---|---|
| `file_id` | `uint16_t` | 2 B | Numerische l_X-ID; Array aufsteigend sortiert |
| `offset` | `uint16_t` | 2 B | Byte-Offset vom Blob-Anfang zum NUL-String |
| **Gesamt** | | **4 B** | Wird mit `static_assert` überprüft |

### `ESP3DTranslationIdEntry` (`esp3d_translations_id_map.h`)

| Feld | Typ | Beschreibung |
|---|---|---|
| `file_id` | `uint16_t` | Numerische l_X-ID, die in `.lng`-Dateien und LNG1-Blobs verwendet wird |
| `label` | `ESP3DLabel` | Interner Enum-Wert, der im Quellcode verwendet wird |

### `LngPackBuild` (intern, anonymer Namespace, nur SD-Update)

| Feld | Typ | Beschreibung |
|---|---|---|
| `entries[]` | `LangBlobEntry[ESP3DTranslationIdMapSize]` | Sammelt die geparsten Einträge |
| `blob[]` | `uint8_t[ESP3D_LANG_SLOT_SIZE]` | Arbeitspuffer (8 192 B); wird zum finalen Blob |
| `poolPos` | `uint32_t` | Schreibcursor in `blob` (beginnt bei `kLngPoolStart`) |
| `count` | `uint16_t` | Anzahl der gesammelten gültigen Einträge |
| `slot` | `int` | Ziel-Slot (1–3) aus `[info]` `target_slot` |
| `code[9]` | `char` | Sprachcode aus `[info]` |
| `name[25]` | `char` | Anzeigename aus `[info]` |

Wird für den gesamten Update-Durchlauf mit einem einzigen `malloc(sizeof(LngPackBuild))` (~9 KB) reserviert und danach sofort wieder freigegeben.

---

## Referenz zur öffentlichen API

### `ESP3DTranslationService`

#### Lebenszyklus

| Methode | Gibt zurück | Beschreibung |
|---|---|---|
| `begin()` | `bool` | Liest die NVS-Spracheinstellung, durchsucht die Partition-Slots und pinnt den aktiven Blob. Gibt `true` bei Erfolg zurück (einschließlich englischem Fallback). |
| `handle()` | `void` | Kein Vorgang (No-op); existiert aus Konsistenzgründen mit den anderen Service-Modulen. |
| `end()` | `void` | Gibt die Blob-Referenz frei (`_blob = nullptr`). Die NVS-Einstellung bleibt erhalten. |

#### Zugriff auf Übersetzungen

| Methode | Gibt zurück | Beschreibung |
|---|---|---|
| `translate(ESP3DLabel label, ...)` | `const char*` | Übersetzt `label` mit optionaler `printf`-ähnlicher Formatierung. Für Strings ohne `%` wird der mmapped Pointer direkt zurückgegeben (zero copy). |
| `getRawTranslation(ESP3DLabel label)` | `const char*` | Gibt den rohen Übersetzungsstring ohne Formatierung zurück. `%d`/`%s`-Spezifizierer bleiben unverändert (wird vom Befehls-Dump von `[ESP460]` verwendet). |
| `getEntry(ESP3DLabel label)` | `const char*` | Gibt den l_X-Schlüsselstring für ein Label zurück (z. B. `"l_0"`). Wird von den WebUI-/ESP3D-Befehlshandlern verwendet. |

#### Sprachverwaltung

| Methode | Gibt zurück | Beschreibung |
|---|---|---|
| `getLanguagesList()` | `uint16_t` | Durchsucht alle Partition-Slots und füllt die internen Label-/Wert-Vektoren. Gibt die Gesamtzahl einschließlich des eingebauten englischen Eintrags zurück. |
| `getLanguagesLabels()` | `std::vector<std::string>` | Anzeigenamen (z. B. `"Français"`). Zuerst `getLanguagesList()` aufrufen. |
| `getLanguagesValues()` | `std::vector<std::string>` | In NVS gespeicherte Code-Werte (z. B. `"fr"`). Zuerst `getLanguagesList()` aufrufen. |
| `getLanguageCode()` | `const char*` | Der aktuell aktive Sprachcode (`"default"` bei Englisch). |

#### Status

| Methode | Gibt zurück | Beschreibung |
|---|---|---|
| `started()` | `bool` | `true` nach einem erfolgreichen Aufruf von `begin()`. |

### Globale Instanz

```cpp
extern ESP3DTranslationService esp3dTranslationService;
```

Alle Ansichten rufen `esp3dTranslationService.translate(ESP3DLabel::some_label)` direkt auf.

### C-Helper (SD-Update)

```cpp
// Defined in esp3d_translation_service.cpp, guarded by ESP3D_SD_CARD_FEATURE
uint8_t esp3d_lang_packs_update_from_sd();
```

Durchsucht das SD-Wurzelverzeichnis nach `/ui_*.lng`-Dateien, wandelt jede einzelne in einen LNG1-Blob um, schreibt sie in den Slot, der in der Datei im Abschnitt `[info]` durch `target_slot` angegeben ist, und benennt die Datei in `.ok` oder `.bad` um. Gibt die Anzahl der erfolgreich geschriebenen Pakete zurück.

### C-Englisch-Fallback

```cpp
// Defined in esp3d_translations_init.cpp (generated from X-macros)
const char* esp3d_translations_english(ESP3DLabel label);
```

Gibt einen Zeiger auf `.rodata` der Firmware für einen beliebigen Bezeichner zurück. Wird von `lookup()` aufgerufen, wenn der aktive Blob keinen Eintrag für diesen Bezeichner enthält oder wenn kein Blob geladen ist (Englisch-Modus).

---

## Konfigurationskonstanten

Alle Konstanten in `main/display/esp3d_lang_packs.h` werden automatisch von `tools/build_scripts/generate_resources.py` erzeugt und dürfen nicht manuell bearbeitet werden.

| Konstante | Wert | Beschreibung |
|---|---|---|
| `ESP3D_LANG_SLOT_COUNT` | `3` | Anzahl der Sprach-Slots in der Partition `ui_resources` |
| `ESP3D_LANG_SLOT_SIZE` | `8192` | Maximale Blob-Größe pro Slot in Bytes |
| `ESP3D_LANG_SLOT_ID_LANG1` | `0x68B8` | djb2-Ressourcen-ID für Slot 1 |
| `ESP3D_LANG_SLOT_ID_LANG2` | `0x68B9` | djb2-Ressourcen-ID für Slot 2 |
| `ESP3D_LANG_SLOT_ID_LANG3` | `0x68BA` | djb2-Ressourcen-ID für Slot 3 |
| `ESP3D_LANG_SLOT_IDS_INIT` | `{0x68B8, 0x68B9, 0x68BA}` | Initialisierung für das Array `kLangSlotIds[]` |

Der Service ordnet den Slot-Index der Ressourcen-ID wie folgt zu:

```cpp
static const uint16_t kLangSlotIds[ESP3D_LANG_SLOT_COUNT] = ESP3D_LANG_SLOT_IDS_INIT;
```

Der NVS-Schlüssel für die aktive Sprache ist `ESP3DSettingIndex::esp3d_ui_language` (eine kurze Zeichenfolge, z. B. `"fr"` oder `"default"`).

---

## Speicheraspekte

Der Übersetzungsdienst ist darauf ausgelegt, innerhalb der starken Heap-Beschränkungen des ESP32 zu arbeiten (im Bluetooth-Modus sind nur etwa 10 KB frei).

| Aspekt | Strategie |
|---|---|
| Speicherung der Zeichenfolgen | Zeiger direkt auf den per mmap gemappten Flash-Speicher oder `.rodata` — keine DRAM-Kopien |
| ID-Zuordnungstabelle | Im Flash-Speicher (nicht in DRAM) als `static const`-Array gespeichert |
| Sprachlisten | `std::vector<std::string>`, die nur während der Aufrufe von `getLanguagesList()` erstellt werden |
| Formatierung in `translate()` | Verwendet `char localBuffer[64]` auf dem Stack für kurze Zeichenfolgen; greift nur dann auf `malloc` zurück, wenn das formatierte Ergebnis 63 Bytes überschreitet (wird sofort nach dem Kopieren in `static std::string` freigegeben) |
| SD-Update-Puffer | Einzelnes `malloc(sizeof(LngPackBuild))` ≈ 9 KB; wird nur während des Updates zugewiesen und unmittelbar danach freigegeben |
| Slot-Validierung | `validateLangBlob()` validiert vollständig innerhalb des gemappten Bereichs; keine Daten werden nach DRAM kopiert |

**Kritisch**: `translate()` gibt einen `static std::string::c_str()`-Zeiger zurück, wenn eine Formatierung erforderlich ist. Dieser Zeiger wird durch den nächsten Aufruf von `translate()` mit einem Formatbezeichner ungültig. Aufrufer müssen das Ergebnis sofort verwenden oder es kopieren, bevor sie einen weiteren formatierten Übersetzungsauftrag ausführen.

---

## Erstellen eines Sprachpakets

1. **Zeichenfolgenliste besorgen** — `tools/language_packs/build_template.py` ausführen, um eine `.lng`-Vorlage zu erzeugen, die alle `l_X`-Schlüssel mit ihren englischen Standardwerten enthält.

2. **Übersetzungen eintragen** — den Abschnitt `[translations]` bearbeiten. Unterstützte Escape-Sequenzen: `\n`, `\t`, `\r`, `\\`. Behalten Sie jedes `%d` / `%s` / `%lu`… des englischen Texts in derselben Reihenfolge bei: Eine Zeichenfolge, deren Konvertierungen abweichen, wird ignoriert und auf Englisch angezeigt (a14).

3. **Metadaten festlegen** im Abschnitt `[info]`:
   ```ini
   [info]
   code        = fr           ; short language code (≤7 chars, not "default")
   name        = Français     ; display name shown in the language picker (≤23 chars)
   target_slot = 1            ; 1, 2, or 3 — which slot to write
   ```

4. **Prüfung** mit `tools/language_packs/audit_translations.py`, um fehlende oder unbekannte Schlüssel zu erkennen.

5. **Bereitstellung über SD-Karte** — kopieren Sie die Datei als `/ui_mypack.lng` in das Wurzelverzeichnis der SD-Karte (der Name muss mit `ui_` beginnen und mit `.lng` enden). Beim nächsten Start konvertiert der Update-Dienst die Datei und benennt sie in `/ui_mypack.ok` um. Der in diesen Slot geschriebene Sprachcode kann anschließend unter **Settings → Language** ausgewählt werden.

6. **Bereitstellung über das Build-System** — legen Sie die `.lng`-Datei in das Ressourcen-Manifest ab, damit `generate_resources.py` sie während des Builds einbindet. Die vollständige Pipeline ist in `docs/ui_resources/development.md` beschrieben.

---

## Verwandte Module

| Modul | Beziehung |
|---|---|
| [`esp3d_core`](esp3d_core.md) | `ESP3DSettings` (NVS) speichert den aktiven Sprachcode; `ESP3DX::begin()` ruft `esp3dTranslationService.begin()` auf |
| [`values`](values.md) | Das beobachtbare System `ESP3DValues` löst nach einer Sprachänderung Aktualisierungen der Benutzeroberfläche aus |
| [`Build,_Resource_&_Development_Toolchain`](Build_and_Development_Tools.md) | `generate_resources.py` erzeugt `esp3d_lang_packs.h`; `build_template.py` und `audit_translations.py` unterstützen das Erstellen von Sprachpaketen |
| [`Storage_&_Configuration`](Storage_and_Configuration.md) (über das Modul `config_file`) | `ESP3DConfigFile` parst `.lng`-INI-Dateien von der SD-Karte; `esp3d_sd` stellt die Verzeichnisiteration für den Update-Scan bereit |


## Entwurfsdokumente (Repository)

- [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
- [language_packs](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/language_packs.md)
