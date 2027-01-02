---
title: "Mit Übersetzungen arbeiten"
---

# Mit Übersetzungen arbeiten
Relevante Quelldateien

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

## Zweck und Umfang

Diese Seite erklärt das Internationalisierungs-System (i18n), das in der gesamten PiBot-CNC-Handbediengerät-Firmware verwendet wird. Sie beschreibt im Detail, wie neue übersetzbare Strings mit dem X-Makro-Muster hinzugefügt werden, wie die Struktur der Sprachdateien aussieht, wie die Architektur des `ESP3DTranslationService` aufgebaut ist und wie das Sprachwechseln zur Laufzeit funktioniert.

Das System ist auf eine hohe Speichereffizienz ausgelegt: Es verwendet memory-gemappte `LNG1`-Blobs für aktive Übersetzungen und eine im Flash abgelegte englische Fallback-Tabelle, wodurch für die Speicherung von Strings kein DRAM verbraucht wird.

---

## Architektur des Übersetzungssystems

Das Übersetzungssystem verwendet ein X-Makro-Muster mit dreifacher Expansion. Eine einzige Definition eines Übersetzungs-Strings dient dazu, die `ESP3DLabel`-Aufzählung, eine Nachschlagetabelle für dateibasierte IDs und die standardmäßigen englischen Stringwerte in `.rodata` im Flash zu erzeugen.

### Datenfluss der Übersetzungen

Sources:[main/display/esp3d_translations_list.h#36-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L36-L47)[main/display/esp3d_translations_init.cpp#26-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L26-L37)[main/modules/translations/esp3d_translation_service.cpp#132-139](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L132-L139)

---

## Implementierungsdetails

### Das X-Makro-Muster

Das System stützt sich auf das Makro `ESP3D_TR_DEF(label, id, text)`. Es wird in unterschiedlichen Zusammenhängen expandiert:

1. Erzeugung der Aufzählung: In `esp3d_translations_list.h` erzeugt es die Enum-Klasse `ESP3DLabel`, die im C++-Code verwendet wird. [main/display/esp3d_translations_list.h#37-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L37-L47)
2. Englische Fallback-Tabelle: In `esp3d_translations_init.cpp` füllt sie `kEnglishTexts[]`, ein `const char* const`-Array, das im Flash gespeichert wird. [main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37)
3. ID-Zuordnung: In `esp3d_translations_id_map.h` erzeugt sie eine Zuordnung zwischen der Aufzählung und der stabilen `file_id` (dargestellt als `l_X`), die in den Sprachpaketen verwendet wird. [main/modules/translations/esp3d_translation_service.cpp#132-139](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L132-L139)

### Feste ID-Bereiche

Um Kollisionen zwischen Kern-Elementen der Benutzeroberfläche und bestimmten CNC-Firmware-Funktionen zu verhindern, sind die IDs aufgeteilt:

- 0-499: Labels des Kern-Bereichs der Benutzeroberfläche (Einstellungen, Dateien, Informationen). [tools/language_packs/template.lng#7](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L7-L7)
- 500-999: Labels des CNC-Systems (Jogging, Probing, Werkzeugwechsel). [tools/language_packs/template.lng#8](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L8-L8)
- 1000+: Zielerspezifische Labels (besondere Funktionen von FluidNC/grblHAL). [tools/language_packs/template.lng#9](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L9-L9)

Sources:[main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37)[tools/language_packs/template.lng#6-9](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L6-L9)

---

## Arbeiten mit Sprachdateien

Sprachdateien liegen in zwei Formen vor: rohe `.lng`-Textdateien für die Entwicklung und binäre `LNG1`-Blobs, die in der Partition `ui_resources` für den Produktivbetrieb gespeichert werden.

### Dateiformat (.lng)

Die Quelldateien verwenden ein INI-ähnliches Format mit den Abschnitten `[translations]` und `[info]`. [tools/language_packs/template.lng#11-196](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L11-L196)

```
[translations]
l_0=English
l_1=Settings
l_500=Change Tool
 
[info]
code=en
name=English (default)
```

- l_X: Der Schlüssel steht für die feste ID, die in den `.inc`-Dateien definiert ist. IDs sind dauerhaft und dürfen nach der Vergabe niemals geändert werden. [tools/language_packs/template.lng#3](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L3-L3)
- l_0: Nach Konvention ist ID 0 der Name der Sprache selbst. [tools/language_packs/template.lng#14](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L14-L14)

Sources:[tools/language_packs/template.lng#3-14](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L3-L14)[tools/language_packs/ui_fr-fr.lng#1-77](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/ui_fr-fr.lng#L1-L77)

### Aufbau des Binär-Blobs (LNG1)

Aus Gründen der Laufzeitperformance werden die Übersetzungen mit `lang_packs.py` in binäre Blobs kompiliert. Der Aufbau besteht aus:

1. Kopf: 40 Bytes großer `LangBlobHeader` mit der Magie `'LNG1'`, dem Sprachcode und der Anzahl der Einträge. [main/modules/translations/esp3d_translation_service.cpp#51-57](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L51-L57)
2. Index: Sortiertes Array aus `LangBlobEntry` mit der `file_id` und dem String-Offset. [main/modules/translations/esp3d_translation_service.cpp#58-61](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L58-L61)
3. Pool: NUL-beendete UTF-8-Strings. [main/modules/translations/esp3d_translation_service.cpp#48](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L48-L48)

Sources:[main/modules/translations/esp3d_translation_service.cpp#45-65](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L45-L65)

---

## Verwendung von Übersetzungen im Code

### Auf Strings zugreifen

Die primäre Schnittstelle ist `esp3dTranslationService.translate(ESP3DLabel label, ...)`. Sie unterstützt Formatierungen im `printf`-Stil und gibt bei Bedarf ohne Formatierung einen Zeiger direkt auf den gemappten Flash-Bereich oder auf `.rodata` zurück (zero-copy). [main/modules/translations/esp3d_translation_service.h#64-67](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L64-L67)

```
// Example: Setting a label text with translation
lv_label_set_text(status_label, esp3dTranslationService.translate(ESP3DLabel::loading));
```

Für Anwendungen, die rohe Strings benötigen (z. B. der Befehl `[ESP460]DUMP`), wird `getRawTranslation()` verwendet, um die Formatierungsspezifizierer zu erhalten. [main/modules/translations/esp3d_translation_service.h#71](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L71-L71)[main/core/commands/esp460.cpp#61](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp#L61-L61)

### Sprachverwaltung

Das Singleton `ESP3DTranslationService` verwaltet den Lebenszyklus der Übersetzungsdaten:

1. Scannen: `getLanguagesList()` durchsucht die Partitions-Slots (identifiziert durch `ESP3D_LANG_SLOT_IDS_INIT`) nach verfügbaren `LNG1`-Blobs. [main/modules/translations/esp3d_translation_service.h#81](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L81-L81)[main/modules/translations/esp3d_translation_service.cpp#67-68](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L67-L68)
2. Laden: `begin()` liest die Sprach-Einstellung (`ESP3DSettingIndex::esp3d_ui_language`) und mappt den entsprechenden Blob der Flash-Partition. [main/modules/translations/esp3d_translation_service.cpp#180-205](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L180-L205)
3. Nachschlagen: `lookup(label)` prüft zuerst den aktiven Binär-Blob mit einer binären Suche; fehlt das Label oder ist kein Blob geladen, wird auf `esp3d_translations_english(label)` zurückgegriffen. [main/modules/translations/esp3d_translation_service.cpp#278-305](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L278-L305)

Sources:[main/modules/translations/esp3d_translation_service.cpp#180-205](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L180-L205)[main/modules/translations/esp3d_translation_service.h#64-71](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L64-L71)

---

## Hinzufügen neuer übersetzbarer Strings

So wird ein neuer String in die Firmware aufgenommen:

1. Kategorie bestimmen: Kern (0-499), System (500-999) oder Ziel (1000+) wählen.
2. `.inc`-Datei bearbeiten: Neues `ESP3D_TR_DEF` am Ende des passenden Abschnitts einfügen.

- Beispiel: `ESP3D_TR_DEF(my_new_status, 550, "Status Active")`
3. In der Benutzeroberfläche verwenden: Auf das neue Enum-Member verweisen: `ESP3DLabel::my_new_status`.
4. Übersetzungen aktualisieren: `l_550=Status Actif` in den `.lng`-Dateien ergänzen.

### Ablauf der Implementierung für einen neuen String

```mermaid
sequenceDiagram
    participant Dev as Entwickler
    participant INC as .inc Definitionsdatei
    participant SVC as ESP3DTranslationService
    participant UI as UI-Komponente
    Dev->>INC: ESP3D_TR_DEF(my_label | 200 | "Hello") hinzufügen
    Note over INC: Die Expansion erzeugt ESP3DLabel::my_label
    UI->>SVC: translate(ESP3DLabel::my_label)
    SVC->>SVC: fileIdForLabel(my_label) -> 200
    SVC->>SVC: Binäre Suche nach ID 200 im LNG1-Blob
    SVC-->>UI: "Bonjour" zurückgeben (z. B. französisches Paket)
    SVC-->>UI: "Hello" zurückgeben (englischer Fallback aus .rodata)
```

Sources:[main/display/esp3d_translations_list.h#37-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L37-L47)[main/modules/translations/esp3d_translation_service.cpp#132-139](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L132-L139)[main/modules/translations/esp3d_translation_service.cpp#278-305](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L278-L305)

---

## Testen und Debugging

- Validierung: Der Dienst validiert die Blobs während der Initialisierung und prüft dabei den "LNG1"-Magic-Header, die Sortierung der Einträge und die Beendigung der Zeichenketten. [main/modules/translations/esp3d_translation_service.cpp#83-120](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L83-L120)
- Fehlende Labels: Wenn ein Label-Index die internen Tabellen überschreitet, gibt der Fallback-Mechanismus `???` zurück. [main/display/esp3d_translations_init.cpp#47-49](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L47-L49)
- Ausgeben: Mit dem Befehl `ESP460` kann die aktuelle Übersetzungstabelle zur Überprüfung ausgegeben werden. [main/core/commands/esp460.cpp#51-77](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp#L51-L77)
- Sprachauswahl: `languages_screen` (implementiert über `ListMenuScreen`) ermöglicht das Umschalten zur Laufzeit, indem das Dateisystem/die Partitionen nach den verfügbaren Paketen durchsucht wird. [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#134-136](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L134-L136)

Sources:[main/modules/translations/esp3d_translation_service.cpp#83-120](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L83-L120)[main/display/esp3d_translations_init.cpp#45-51](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L45-L51)[main/core/commands/esp460.cpp#51-77](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp#L51-L77)[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#134-136](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L134-L136)
