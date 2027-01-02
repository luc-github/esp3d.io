---
title: "Konfigurationsdatei-Modul"
---

# Konfigurationsdatei-Modul

## Übersicht

Das Modul **Konfigurationsdatei** (`ESP3DConfigFile`) ist ein schlanker Parser für Dateien im INI-Stil, der Konfigurationsdateien liest und optional bereinigt, die auf einem beliebigen Dateisystem liegen, das über [`ESP3DGlobalFileSystem`](filesystem.md) bereitgestellt wird. Er arbeitet vollständig mit Stack-Puffern fester Größe und ist damit sicher im Rahmen der Speicherbeschränkungen dieser auf ESP32 basierenden Firmware für das CNC-Handbediengerät.

Das Modul dient zwei unterschiedlichen Anwendungsfällen:

| Anwendungsfall | Konstruktor | `processFile()`-Aufruf |
|---|---|---|
| **Vollständiger Scan mit Callback** | Einen `processingFunction_t` angeben | `processFile()` — durchläuft jedes `(section, key, value)`-Tripel |
| **Suche nach einem einzelnen Schlüssel** | Kein Callback (`fn = nullptr`) | `processFile(section, key, buf, size)` — stoppt beim ersten Treffer |

Nach der Verarbeitung kann `revokeFile()` die Originaldatei atomar durch eine bereinigte Kopie ersetzen, in der die markierten geschützten Schlüssel maskiert werden, und anschließend die Originaldatei löschen. So wird verhindert, dass die Zugangsdaten bei den nächsten Starts erneut wirksam werden.

---

## Dateien

| Datei | Aufgabe |
|---|---|
| `main/modules/config_file/esp3d_config_file.h` | Klassendeklaration, `processingFunction_t`-Typdefinition |
| `main/modules/config_file/esp3d_config_file.cpp` | Implementierung |

---

## Abhängigkeiten

| Abhängigkeit | Zweck |
|---|---|
| [`ESP3DGlobalFileSystem`](filesystem.md) (`globalFs`) | Öffnen / Schließen / Lesen / Schreiben / Umbenennen / Entfernen / Prüfen, ob eine Datei existiert |
| `esp3d_log` | Protokollierung auf Fehlerstufe bei Parse- und E/A-Fehlern |

---

## INI-Format

```ini
; This is a comment
# This is also a comment

[section_name]
KEY=value
Another Key = spaced value
```

**Vom Parser erzwungene Regeln:**

- Zeilen, die (nach dem Bereinigen) mit `;` oder `#` beginnen, werden stillschweigend übersprungen.
- Ein Abschnittsheader ist eine Zeile, deren erstes Nicht-Leerzeichen `[` ist und deren letztes Nicht-Leerzeichen `]` ist.
- Ein Schlüssel/Wert-Paar erfordert, dass `=` irgendwo zwischen Position 1 und `len-2` vorkommt (d. h. Schlüssel und Wert müssen nicht leer sein — ein bloßes `KEY=` wird nicht akzeptiert).
- Führende und nachgestellte Leerzeichen werden bei Abschnitten, Schlüsseln und Werten entfernt.
- Zeilen, die `LINE_MAX_SIZE` (255) überschreiten, werden hart abgeschnitten; die Felder für Abschnitt/Schlüssel/Wert werden einzeln begrenzt (siehe [Grenzen](#grenzen)).
- Ein Schlüssel/Wert-Paar ist nur gültig, wenn zuvor mindestens ein Abschnittsheader gelesen wurde; verwaiste `KEY=value`-Zeilen vor dem ersten `[section]` werden ignoriert.

---

## API

### Typ: `processingFunction_t`

```cpp
typedef std::function<bool(const char*, const char*, const char*)> processingFunction_t;
```

Signatur des Callbacks: `(section, key, value) → bool`. `false` zurückgeben, um einen Verarbeitungsfehler zu melden; der Parser vermerkt dies, fährt aber bis zum Dateiende fort. Der am Ende von `processFile()` zurückgegebene Wert spiegelt jedes `false` aus dem Callback wider.

---

### Konstruktor

```cpp
ESP3DConfigFile(const char* path,
                processingFunction_t fn = nullptr,
                const char* scrambledpath = nullptr,
                const char** protectedkeys = nullptr);
```

| Parameter | Beschreibung |
|---|---|
| `path` | Dateisystempfad der zu lesenden INI-Datei. |
| `fn` | Callback, der pro Schlüssel/Wert-Paar aufgerufen wird. Für den Einzel-Schlüssel-Modus `nullptr` übergeben. |
| `scrambledpath` | Zielpfad, der von `revokeFile()` verwendet wird. Nur erforderlich, wenn eine Bereinigung nötig ist. |
| `protectedkeys` | Mit `nullptr` beendeter Array von Schlüsselnamen, deren Werte in der bereinigten Datei durch `********` ersetzt werden. Wird ignoriert, wenn `scrambledpath` `nullptr` ist. |

---

### `processFile()`

```cpp
bool processFile(const char* section_request = nullptr,
                 const char* key_request    = nullptr,
                 char*       value_found    = nullptr,
                 size_t      max_size       = 0);
```

Öffnet die Datei, parst sie Zeile für Zeile und geht wie folgt vor:

- **Callback-Modus** (`_pfunction` gesetzt): ruft den Callback für jedes gültige `(section, key, value)`-Tripel auf. Gibt `false` zurück, wenn die Datei nicht geöffnet werden kann oder wenn ein Callback-Aufruf `false` zurückgegeben hat.
- **Suchmodus** (kein Callback): durchsucht die Datei, bis sowohl `section_request` als auch `key_request` übereinstimmen, kopiert den Wert nach `value_found` (NUL-terminiert, auf `max_size` begrenzt) und stoppt dann frühzeitig. Gibt nur dann `false` zurück, wenn die Datei nicht geöffnet werden kann.

Im Suchmodus gibt ein Ergebnis "nicht gefunden" `true` zurück, wobei `value_found` unverändert bleibt — Aufrufer müssen es vor dem Aufruf mit einem Standardwert initialisieren.

---

### `revokeFile()`

```cpp
bool revokeFile();
```

Voraussetzung ist, dass `scrambledpath` beim Konstruieren angegeben wurde. Schritte:

1. Wenn `scrambledpath` bereits existiert, wird es in `scrambledpath1`, `scrambledpath2`, … umbenannt, bis ein freier Name gefunden ist.
2. `scrambledpath` zum Schreiben und `path` zum Lesen öffnen.
3. Jede nicht leere Zeile kopieren. Wenn der Schlüssel der Zeile mit einem Eintrag in `protectedkeys` übereinstimmt (Groß-/Kleinschreibung ignorierend), wird `KEY=********` anstelle des ursprünglichen Werts geschrieben.
4. Beide Dateien schließen und anschließend **den ursprünglichen `path` löschen**.

Gibt `false` zurück und lässt `path` unverändert, wenn ein Schritt fehlschlägt.

**Die Prüfung geschützter Schlüssel** erfolgt in `isScrambleKey()`: Der Kandidaten-Schlüsselstring muss mit dem Anfang der rohen Zeile übereinstimmen (Groß-/Kleinschreibung ignorierend), gefolgt von optionalen Leerzeichen und dann `=`. Das bedeutet, dass `AP_Password = secret` korrekt vom Eintrag `"AP_Password"` der geschützten Schlüssel erkannt wird.

---

### Hilfsfunktionen zur Zeilenprüfung

Diese Methoden sind `public`, sind aber als interne Hilfsfunktionen gedacht, die von `processFile()` und `revokeFile()` verwendet werden. Sie arbeiten direkt auf dem übergebenen Puffer.

| Methode | Signatur | Beschreibung |
|---|---|---|
| `trimSpaces` | `char* trimSpaces(char* line, uint8_t maxsize=0)` | Entfernt führende und nachgestellte Leerzeichen; wenn `maxsize > 0`, wird auf diese Länge gekürzt. Gibt einen Zeiger in `line` zurück (keine Kopie). |
| `isComment` | `bool isComment(char* line)` | Gibt `true` zurück, wenn das erste Zeichen `;` oder `#` ist. |
| `isSection` | `bool isSection(char* line)` | Gibt `true` zurück, wenn die Zeile mit `[` beginnt und mit `]` endet. |
| `isValue` | `bool isValue(char* line)` | Gibt `true` zurück, wenn `=` an einer anderen Position als der ersten oder der letzten vorkommt (Länge ≥ 3 erforderlich). |
| `getSectionName` | `char* getSectionName(char* line)` | Entfernt `[` und `]` direkt in `line`; gibt den bereinigten Zeiger auf den Inhalt zurück. |
| `getKeyName` | `char* getKeyName(char* line)` | Ersetzt das erste `=` durch `\0`; gibt den bereinigten Schlüssel zurück. Ändert `line`. |
| `getValue` | `char* getValue(char* line)` | Gibt den bereinigten Teilstring nach dem von `getKeyName()` eingefügten `\0` zurück. Muss auf demselben Puffer nach `getKeyName()` aufgerufen werden. |

> **Warnung:** `getSectionName`, `getKeyName` und `getValue` verändern den übergebenen Puffer. Sie dürfen nur auf der Arbeitskopie innerhalb von `processFile()` / `revokeFile()` aufgerufen werden.

---

## Grenzen

| Konstante | Wert | Gilt für |
|---|---|---|
| `LINE_MAX_SIZE` | 255 | Länge der rohen Zeile (Bytes, ohne `\0`) |
| `SECTION_MAX_SIZE` | 30 | Abschnittsname nach dem Bereinigen |
| `KEY_MAX_SIZE` | 30 | Schlüsselname nach dem Bereinigen |
| `VALUE_MAX_SIZE` | 128 | Wert-String nach dem Bereinigen |

Alle internen Puffer werden auf dem Stack alloziert. Während des Parsevorgangs findet keine dynamische Allokation statt.

---

## Bekannte Aufrufer

### Update-Dienst (`ESP3DUpdateService`)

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

`ESP3DProtectedKeys` ist in `esp3d_update_service.cpp` definiert:

```cpp
const char* ESP3DProtectedKeys[] = {
    "NOTIF_TOKEN1", "NOTIF_TOKEN2",
    "AP_Password",
    /* ... */
    nullptr
};
```

Die vollständige Liste und die zugehörigen Einstellungen finden Sie unter [Update-Dienst](update_service.md).

---

### Übersetzungsdienst (`ESP3DTranslationService`)

```cpp
// main/modules/translations/esp3d_translation_service.cpp
ESP3DConfigFile pack(fullPath.c_str(), lngPackIniCallback);
pack.processFile();   // callback mode — no revocation
```

Sprachpakete mit der Dateiendung `.lng` verwenden dasselbe INI-Format. Siehe [Übersetzungen](translations.md).

---

### UI-Design-Parser (`UIManager`)

```cpp
// main/display/esp3d_ui.cpp
ESP3DConfigFile themeFile(ESP3D_SD_FS_HEADER "/esp3dtheme.ini", s_parseThemeIniEntry);
themeFile.processFile();   // callback mode — no revocation
```

Design-Anpassungsdateien, die beim Start von der SD-Karte geladen werden. Siehe [UI-Core](ui_core.md).

---

### Makro-Verwaltung

```cpp
// main/display/cnc/screens/macro_manager.cpp
ESP3DConfigFile configFile(MACRO_FILE_PATH, processMacroEntry);
configFile.processFile();   // callback mode — no revocation
```

Makro-Listen, die im internen Flash-Dateisystem gespeichert sind.

---

## Verwendungsmuster

### Vollständiger Scan mit Callback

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

### Suche nach einem einzelnen Schlüssel

```cpp
char value[32] = "default";
ESP3DConfigFile cfg("/sdcard/settings.ini");  // no callback
cfg.processFile("network", "ssid", value, sizeof(value));
// value holds the matched string, or "default" if not found
```

### Verarbeiten und anschließend bereinigen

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

## Hinweise zum Design

- Die Klasse ist `final` — sie ist nicht als Basisklasse gedacht.
- Der `extern "C"`-Block in der Headerdatei erlaubt das Einbinden des Headers in C-Übersetzungseinheiten, obwohl `ESP3DConfigFile` eine C++-Klasse ist.
- `getValue()` ist abhängig von dem `\0`, der vom Aufruf von `getKeyName()` in den Puffer geschrieben wird. Die beiden Aufrufe werden innerhalb von `processFile()` / `revokeFile()` immer paarweise auf demselben lokalen Array `line[]` ausgeführt. `getValue()` auf einem unveränderten Puffer aufzurufen, ist nicht definiertes Verhalten.
- Der Callback enthält keinen Zeiger auf Benutzerdaten. Aufrufer, die einen Zustand benötigen (z. B. der UI-Design-Parser, der Übersetzungsdienst), speichern diesen in einem Pointer auf Modulebene, der vor `processFile()` gesetzt und danach wieder geleert wird.
