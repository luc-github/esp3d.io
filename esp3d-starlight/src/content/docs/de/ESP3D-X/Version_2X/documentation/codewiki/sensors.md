---
title: "Sensormodul"
---

# Sensormodul

Absicherung: `ESP3D_SENSOR_FEATURE` (CMake-Option `SENSOR_SERVICE`)

> **Status: inaktiv / nicht ausgeliefert.** `SENSOR_SERVICE` ist vollständig in `cmake/features.cmake` und `cmake/sanity_check.cmake` eingebunden, und der Laufzeitcode (`main/modules/sensors/`, `[ESP210]`, `[ESP400]/[ESP401]`-Einstellungen, der mDNS-`sensor`-TXT-Datensatz) ist vollständig und baubar — aber **kein `CMakeLists.txt` oder `variants.py` eines Boards setzt `SENSOR_SERVICE` derzeit auf `ON`**. Dies ist vorbereitender Grundstein für einen zukünftigen ESP3D-X-Port mit Sensorhardware, kein Fehler und kein Versehen. Nichts davon gilt für einen derzeit ausgelieferten SKU.

---

## Einführung

Das Sensormodul (`main/modules/sensors/`) bietet eine einheitliche Schnittstelle zum Auslesen von Umgebungsdaten aus einem von mehreren Hardware-Sensortreibern, die bei der Erstellung in die Firmware kompiliert werden. Ein einzelnes globales `esp3d_sensor`-Objekt verwaltet den ausgewählten Sensor, übernimmt die periodische Abfrage, formatiert die Ausgabe für den Befehl `[ESP210]` und benachrichtigt registrierte Callbacks über jede erfolgreiche Messung.

Das Modul ist eine **zur Compile-Zeit ausgewählte Abstraktion mit nur einem Treiber**: Pro Build wird genau ein Sensortreiber kompiliert, ausgewählt über die CMake-Optionen `SENSOR_SERVICE` + `SENSOR_DHT` / `SENSOR_BMP280` / `SENSOR_ANALOG` (erzwungen in `cmake/sanity_check.cmake:186-201`). Es gehört zur Gruppe [Speicherung & Konfiguration](filesystem.md) und damit zum Dateisystem, zum Update-Service und zu den Modulen für Konfigurationsdateien, weil das Abfrageintervall eine persistente Einstellung ist, die über NVS mittels [`ESP3DSettings`](Core_Platform_and_Infrastructure.md) gespeichert wird.

---

## Architekturübersicht

```mermaid
graph TD
    A[ESP3DX::begin\nmain/core/esp3d_x.cpp] --> B[esp3d_sensor.begin]
    B --> J[ESP3DSettings - NVS\nesp3d_sensor_interval\nStandard 30 000 ms]
    J --> B

    B --> C{SENSOR_TYPE\nCMake-Option}
    C -->|SENSOR_DHT| D[DHT One-wire-Treiber\nhardware/common/drivers/sensor_dht]
    C -->|SENSOR_BMP280| E[BMP280 / BME280 I²C-Treiber\nhardware/common/drivers/sensor_bmp280]
    C -->|SENSOR_ANALOG| G[sensor_analog-Treiber\nhardware/common/drivers/sensor_analog]

    G --> H[ESP-IDF ADC-Oneshot-Einheit]
    H --> I[sensor_analog_converter_fn_t\ncustomizations/sensor_analog]

    K[Netzwerk-Dienst-Tick\nesp3d_x_network.cpp] --> L[esp3d_sensor.handle]
    L --> M{Intervall abgelaufen?}
    M -->|ja| N[doRead\nzur Compile-Zeit verzweigt\nkein Laufzeit-Dispatch]
    N --> O[ESP3DSensorData]
    O --> P[esp3d_sensor_cb_t-Callback\nsynchron aufgerufen]
    O --> Q[getDataString\nz. B. 24.5C 65.2%]
    P --> R[Aktion des Aufrufers\nz. B. Push nach esp3d_values\noder WebSocket]
    Q --> T[ESP210-Befehlshandler\nTyp + Intervall + Messwert]
```

---

## Komponenten-Diagramm

```mermaid
classDiagram
    class ESP3DSensorData {
        +bool valid
        +float temperature
        +bool temperature_valid
        +float humidity
        +bool humidity_valid
        +float pressure
        +bool pressure_valid
        +float analog_value
        +bool analog_valid
        +int analog_raw
    }

    class ESP3DSensor {
        -bool _started
        -uint32_t _interval
        -int64_t _lastReadTime
        -ESP3DSensorData _data
        -esp3d_sensor_cb_t _callback
        -void* _callbackCtx
        -char _dataString[128]
        +begin() bool
        +end() void
        +handle() void
        +started() bool
        +interval() uint32_t
        +setInterval(uint32_t) void
        +readNow() bool
        +getData() const ESP3DSensorData&
        +getDataString() const char*
        +setCallback(cb, ctx) void
        +getModelString()$ const char*
        -doRead() bool
    }

    class sensor_analog_config_t {
        +adc_unit_t adc_unit
        +adc_channel_t adc_channel
        +adc_atten_t adc_atten
        +adc_bitwidth_t adc_bitwidth
        +sensor_analog_converter_fn_t converter
        +const char* unit
    }

    class sensor_analog_data_t {
        +bool valid
        +int raw
        +float value
    }

    ESP3DSensor *-- ESP3DSensorData : besitzt (value-Mitglied)
    ESP3DSensor ..> sensor_analog_config_t : vom BSP vor begin vorkonfiguriert
    ESP3DSensor ..> sensor_analog_data_t : vom Treiber bei jedem Lesen erzeugt
```

---

## Kernkomponenten

### `ESP3DSensorData` — Einheitliches Struct für Messwerte

**Datei:** `main/modules/sensors/esp3d_sensor.h`

Ein flaches Struct, das einen vollständigen Sensorwert darstellt. Alle Felder sind immer vorhanden, unabhängig davon, welcher Treiber kompiliert wurde. Felder, die nicht vom aktiven Treiber erzeugt werden, behalten den Wert `0.0f / 0`, und ihre `_valid`-Flag ist auf `false` gesetzt.

| Feld | Typ | Beschreibung |
|---|---|---|
| `valid` | `bool` | `true`, wenn die letzte Messung insgesamt erfolgreich war |
| `temperature` | `float` | Temperatur in °C |
| `temperature_valid` | `bool` | `true` für DHT11, DHT22, BMP280, BME280 |
| `humidity` | `float` | Relative Luftfeuchtigkeit in % |
| `humidity_valid` | `bool` | `true` für DHT11, DHT22, BME280 |
| `pressure` | `float` | Luftdruck (vom Treiber definierte Einheit) |
| `pressure_valid` | `bool` | `true` für BMP280, BME280 |
| `analog_value` | `float` | Umgerechneter Analogwert (z. B. Spannung in V) |
| `analog_valid` | `bool` | `true` für den ANALOG-Treiber |
| `analog_raw` | `int` | Roher 12-Bit-ADC-Wert (nur ANALOG-Treiber) |

---

### `ESP3DSensor` — Sensor-Manager

**Datei:** `main/modules/sensors/esp3d_sensor.h` / `esp3d_sensor.cpp`

Die zentrale Verwaltungsklasse. Eine einzige globale Instanz `esp3d_sensor` ist am Ende des Headers deklariert. Die Klasse ist `final` und nicht kopierbar. Sie normalisiert die Ergebnisse jedes kompilierten Treibers in das gemeinsame Struct `ESP3DSensorData` — der Verwender muss nie wissen, welcher Treiber kompiliert wurde.

#### Lebenszyklus

```mermaid
stateDiagram-v2
    [*] --> Uninitialized
    Uninitialized --> Started : begin()\nIntervall aus NVS lesen\nTreiber von board_init vorkonfiguriert
    Started --> Started : handle()\nperiodisches doRead + Callback, wenn das Intervall abgelaufen ist
    Started --> Started : readNow()\nsofortiges Lesen unter Umgehung des Intervalltimers
    Started --> Uninitialized : end()
```

#### Methodenreferenz

| Methode | Beschreibung |
|---|---|
| `begin()` | Liest das Abfrageintervall aus `ESP3DSettings` (NVS-Schlüssel `esp3d_sensor_interval`, Standard 30 000 ms). Der Treiber auf niedriger Ebene **muss** bereits von `board_init` konfiguriert sein. Gibt bei Erfolg `true` zurück. |
| `end()` | Beendet die Abfrage und setzt den internen Zustand zurück. |
| `handle()` | Nicht blockierende, durch Intervall gesteuerte Abfrage. Wird vom Tick des Netzwerkdienstes aufgerufen. Ruft `doRead()` auf, wenn das Intervall abgelaufen ist, und löst anschließend den Callback synchron aus. |
| `readNow()` | Löst eine sofortige Abfrage außerhalb des normalen Intervallplans aus. Gibt bei Erfolg `true` zurück. |
| `getData()` | Gibt eine `const`-Referenz auf die zuletzt gecachte `ESP3DSensorData` zurück. |
| `getDataString()` | Formatiert die Daten als ESP210-kompatiblen String (z. B. `"24.5[C] 65.2[%]"`). Gibt einen Zeiger auf einen internen statischen Puffer mit 128 Byte zurück — gültig bis zum nächsten Aufruf. |
| `setCallback(cb, ctx)` | Registriert einen Callback, der nach jeder erfolgreichen Abfrage aufgerufen wird. Übergeben Sie `nullptr`, um die Registrierung aufzuheben. |
| `setInterval(ms)` | Ändert das Abfrageintervall zur Laufzeit. `0` deaktiviert die automatische Abfrage (verwenden Sie `readNow()` manuell). |
| `getModelString()` | **Statisch.** Verzweigung zur Compile-Zeit. Gibt `"DHT11"`, `"DHT22"`, `"BMP280"`, `"BME280"` oder `"ANALOG"` zurück. |
| `started()` | Gibt `true` zurück, wenn aktiv. |
| `interval()` | Gibt das aktuelle Abfrageintervall in Millisekunden zurück. |

---

### `esp3d_sensor_cb_t` — Daten-Callback-Typ

```c
typedef void (*esp3d_sensor_cb_t)(const ESP3DSensorData &data, void *user_ctx);
```

Wird **synchron** aus demselben Ausführungskontext wie `handle()` oder `readNow()` aufgerufen — keine Indirektion über Observer/Registrierung. Das Sensormodul selbst bietet keine `ESP3DValuesIndex`-Integration; diese Anbindung muss vom Aufrufer ergänzt werden, wenn eine Anzeige in der Benutzeroberfläche erforderlich ist (siehe [ESP3DValues Integration](#integration-in-esp3dvaluesindex--esp3d_values) unten).

> ⚠️ **LVGL-Einschränkung:** Wenn der Callback LVGL-Objekte verändert, muss er von Core 1 (dem LVGL-Task) aufgerufen werden. Verwenden Sie eine Änderungsprüfung, bevor Sie Widgets aktualisieren, um unnötige Neuzeichnungen zu vermeiden.

---

## Unterstützte Sensortypen

```mermaid
graph LR
    OPT[SENSOR_TYPE\nMake-Option] --> D1[SENSOR_DHT\nDHT11 / DHT22\none-wire]
    OPT --> D2[SENSOR_BMP280\nBMP280 / BME280\nI²C]
    OPT --> D3[SENSOR_ANALOG\nADC oneshot\n+ Benutzer-Converter]
    D3 --> C1[sensor_analog_configure\nhardware/common/drivers/sensor_analog]
    D3 --> C2[sensor_analog_deinit]
    D3 --> C3[sensor_analog_converter_fn_t\ncustomizations/sensor_analog]
```

Pro Build wird genau **ein** Treiber kompiliert. `SENSOR_SERVICE` erfordert die Auswahl von genau einem von `SENSOR_DHT`, `SENSOR_BMP280` oder `SENSOR_ANALOG` — erzwungen in `cmake/sanity_check.cmake:186-201`.

| CMake-Flag | Feature-Define | Treiberpfad | Befüllte Daten |
|---|---|---|---|
| `SENSOR_DHT` | `ESP3D_SENSOR_DHT_FEATURE` | `hardware/common/drivers/sensor_dht/` | `temperature`, `humidity` |
| `SENSOR_BMP280` | `ESP3D_SENSOR_BMP280_FEATURE` | `hardware/common/drivers/sensor_bmp280/` | `temperature`, `pressure`, `humidity` (nur BME280) |
| `SENSOR_ANALOG` | `ESP3D_SENSOR_ANALOG_FEATURE` | `hardware/common/drivers/sensor_analog/` | `analog_value`, `analog_raw` |

### DHT-Treiber (`sensor_dht`)

One-Wire-Protokoll durch Bit-Banging auf einem einzigen GPIO (`sensor_dht_config_t::data_pin`). Erfordert einen externen Pull-up-Widerstand von 4,7 kΩ–10 kΩ. `sensor_dht_read()` ist **blockierend (~4–5 ms)** und verwendet einen FreeRTOS-Critical-Section (`portMUX`) für die zeitkritische Bit-Lesung.

> **Mindestintervall für erneutes Lesen:** 1 s für DHT11, 2 s für DHT22. Schnelleres Abfragen liefert veraltete Daten oder Lesefehler.

### BMP280-/BME280-Treiber (`sensor_bmp280`)

I²C-Sensor. `sensor_bmp280_configure()` prüft den Bus, liest die Chip-ID, um zwischen BMP280 und BME280 zu unterscheiden, und lädt die Kalibrierungsdaten. **Der I²C-Bus muss initialisiert sein** (z. B. über `bus_i2c_init()`), bevor die Funktion aufgerufen wird. Luftfeuchtigkeit wird nur für BME280 befüllt — `ESP3DSensorData::humidity_valid` bleibt bei einem reinen BMP280 `false`.

### Analog-Treiber (`sensor_analog`)

ADC-Oneshot-Lesung über ESP-IDF `esp_adc/adc_oneshot.h`. Konfigurierbare Einheit, Kanal, Dämpfung und Bitbreite. Ein optionaler Funktionszeiger `sensor_analog_converter_fn_t` wandelt den rohen ADC-Wert in eine physikalische Einheit um. Das Feld `unit` in `sensor_analog_config_t` ist eine Zeichenkette für die Anzeige, die in `getDataString()` verwendet wird.

Die vollständige API des Analog-Treibers finden Sie in [analog_sensor.md](analog_sensor.md).

#### `sensor_analog_config_t`

| Feld | Typ | Beschreibung |
|---|---|---|
| `adc_unit` | `adc_unit_t` | `ADC_UNIT_1` oder `ADC_UNIT_2` |
| `adc_channel` | `adc_channel_t` | ADC-Kanal, der am Sensorpin angeschlossen ist |
| `adc_atten` | `adc_atten_t` | Eingangsdämpfung (beeinflusst den messbaren Spannungsbereich) |
| `adc_bitwidth` | `adc_bitwidth_t` | ADC-Auflösung (typischerweise 12 Bit auf ESP32-S3) |
| `converter` | `sensor_analog_converter_fn_t` | `raw int → float`. `NULL` übergeben, um den Rohwert durchzureichen. |
| `unit` | `const char*` | Anzeige-Label für die Einheit, z. B. `"V"`, `"C"`, `"%"` |

#### Standard-Converter (`customizations/sensor_analog/customizations.h`)

```c
static inline float sensor_analog_converter(int raw_value) {
    return (float)raw_value * 3.9f / 4095.0f;
}
```

Mappt den 12-Bit-ADC-Bereich (0–4095) auf 0–3,9 V. Ersetzen Sie ihn durch eine boardspezifische Funktion, um in Temperatur, Prozent oder eine beliebige andere Einheit umzurechnen.

---

## Datenfluss

```mermaid
flowchart TD
    A[Hardware-Pin\nADC / One-wire / I²C] --> B[Low-Level-Treiber\nsensor_analog / sensor_dht / sensor_bmp280]
    B --> C[Treiberdatenstruktur\nz. B. sensor_analog_data_t]
    C --> D[ESP3DSensor::doRead\nVerzweigung zur Kompilierzeit\nkein Dispatch zur Laufzeit\nwird ESP3DSensorData zugeordnet]
    D --> E[ESP3DSensorData\nzwischengespeichert im Member _data]
    E --> F[getData\nkonstante Referenz auf die zwischengespeicherte Struktur]
    E --> G[getDataString\nstatischer Puffer mit 128 Byte\nz. B. 24.5C 65.2% oder 1.23V]
    E --> H[Callback esp3d_sensor_cb_t\nwird bei jedem Lesen synchron aufgerufen]
    G --> I[ESP210-Befehlshandler\nTyp + Intervall + Messwert\nKlartext oder JSON]
    I --> J[Aktiver Transportweg\nSerial / BT / USB / WiFi]
    H --> K[Vom Aufrufer definierte Aktion\nz. B. esp3d_values.set_value\noder WebSocket-Push]
```

---

## Initialisierung und Abfrageabfolge

```mermaid
sequenceDiagram
    participant Boot as ESP3DX::begin
    participant BSP as board_init (BSP)
    participant Drv as Treiber auf niedriger Ebene
    participant Mgr as ESP3DSensor
    participant NVS as ESP3DSettings (NVS)
    participant Tick as Netzwerk-Tick\nesp3d_x_network.cpp

    BSP->>Drv: sensor_*_configure(&config)
    Note over Drv: ADC / I²C / GPIO initialisiert\ndriver ready for reads

    Boot->>Mgr: esp3d_sensor.begin()
    Mgr->>NVS: readUint32(esp3d_sensor_interval)
    NVS-->>Mgr: _interval ms (Standard 30 000)
    Mgr-->>Boot: true (_started = true)

    loop Jeder Netzwerk-Service-Tick
        Tick->>Mgr: esp3d_sensor.handle()
        Mgr->>Mgr: elapsed >= _interval?
        alt ja
            Mgr->>Drv: doRead() - Treiber-Leseaufruf
            Drv-->>Mgr: Treiber-Datenstruktur
            Mgr->>Mgr: ESP3DSensorData füllen
            Mgr->>Mgr: _callback(_data, _callbackCtx) aufrufen
        else nein
            Mgr->>Mgr: keine Aktion
        end
    end
```

---

## Integration in `ESP3DValuesIndex` / `esp3d_values`

**Standardmäßig keine.** Anders als die meisten anderen Subsysteme (WiFi-Status, Verbindungsstatus usw.) registriert das Sensormodul **kein** `ESP3DValuesIndex`-Observable. Im Values-System gibt es keinen `sensor_*`-Eintrag, und derzeit registriert sich keine UI-Ansicht und kein LVGL-Widget für Sensordaten.

Sensordaten werden derzeit nur über ESP-Befehle und mDNS bereitgestellt:

| Bereitstellungspunkt | Detail |
|---|---|
| `[ESP210]` | Abfrageintervall lesen/setzen (Setzen nur für Administratoren); gibt Typ + Intervall + aktuellen formatierten Wert als Klartext oder JSON zurück (`main/core/commands/esp210.cpp:32`) |
| `[ESP400]` | Listet `esp3d_sensor_interval` unter den allgemeinen Einstellungen auf (`esp400.cpp:549`) |
| `[ESP401]` | Allgemeines Schreiben von Einstellungen; beim Schreiben von `esp3d_sensor_interval` wird zusätzlich live `esp3d_sensor.setInterval(value32)` aufgerufen (`esp401.cpp:229-230`) |
| `[ESP420]` | Enthält den aktuellen Sensorwert (oder `"OFF"`, falls nicht gestartet) im Geräteinformations-Dump (`esp420.cpp:868`) |
| mDNS-`sensor`-TXT-Datensatz | Meldet den kompilierten Modellnamen — siehe [Netzwerk- und Webdienste](Network_and_Web_Services.md) |

Eine spätere UI-Integration (z. B. eine Kachel auf einer Statusansicht) würde das Hinzufügen eines neuen `ESP3DValuesIndex`-Eintrags und das Übergeben der Callback-Daten an `esp3d_values` erfordern — diese Anbindung existiert derzeit nicht. Siehe [values.md](values.md) für die API des beobachtbaren Systems.

---

## Build-Konfiguration

```mermaid
flowchart LR
    A[Board CMakeLists.txt\nSENSOR_SERVICE=ON\nSENSOR_ANALOG=ON] --> B[cmake/features.cmake\nZuordnung definieren]
    B --> C[ESP3D_SENSOR_FEATURE\nESP3D_SENSOR_ANALOG_FEATURE]
    C --> D[sensor_analog.c kompiliert\nhardware/common/drivers/sensor_analog]
    C --> E[customizations/sensor_analog/customizations.h\neingebunden für Konverterfunktion]
    C --> F[main/modules/sensors/ eingebunden\nmain/CMakeLists.txt]
    C --> G[ESP3DSensor::doRead\nverwendet sensor_analog_read-Zweig]
    H[cmake/sanity_check.cmake\nZeilen 186-201] -->|genau einen Typ erzwingen| C
```

| CMake-Flag | Muss zusätzlich zu `SENSOR_SERVICE` auf ON sein | Kompilierter Treiber |
|---|---|---|
| `SENSOR_DHT` | Ja | DHT11/DHT22 One-Wire |
| `SENSOR_BMP280` | Ja | BMP280/BME280 I²C |
| `SENSOR_ANALOG` | Ja | ADC-Oneshot + Benutzer-Converter |
| _(keines gesetzt)_ | — | Von `cmake/sanity_check.cmake` abgelehnt |

---

## ESP32-Speicherbeschränkungen

Das Sensormodul folgt den Speicherbeschränkungsregeln des Projekts:

- **Keine dynamische Speicherallokierung** in `handle()` oder `doRead()` — alle Puffer sind fest.
- `_dataString[128]` ist ein statisch bemessener Member-Puffer für `getDataString()`.
- `ESP3DSensorData` ist ein Wert-Member innerhalb von `ESP3DSensor` (liegt in `.bss`, kein Heap).
- Der Callback ist ein einzelner Funktionszeiger — keine Heap-Allokierung für Listen der registrierten Empfänger.
- `sensor_analog_config_t` wird während `sensor_analog_configure()` in den treiberinternen statischen Speicher kopiert — keine Allokierung zur Laufzeit nach der Initialisierung.

---

## Wichtige Dateien

| Datei | Rolle |
|---|---|
| `main/modules/sensors/esp3d_sensor.h` / `.cpp` | `ESP3DSensor`-Facade — `begin()`/`handle()`/`readNow()`/`getDataString()` |
| `hardware/common/drivers/sensor_dht/sensor_dht.{h,c,config.h}` | DHT11/DHT22 One-Wire-Treiber |
| `hardware/common/drivers/sensor_bmp280/sensor_bmp280.{h,c,config.h}` | BMP280/BME280 I²C-Treiber |
| `hardware/common/drivers/sensor_analog/sensor_analog.{h,c,config.h}` | ADC-Oneshot-Treiber |
| `customizations/sensor_analog/customizations.h` | Standard-ADC → Spannungs-Converter (`raw * 3.9 / 4095`) |
| `main/core/commands/esp210.cpp` | `[ESP210]` — Intervall lesen/schreiben, aktuelle Messung abrufen |
| `main/core/commands/esp400.cpp` / `esp401.cpp` | Integration in die allgemeine Einstellungsliste/-schreiben |
| `main/core/commands/esp420.cpp` | `[ESP420]` Ausgabe der Geräteinformationen |
| `main/core/esp3d_x.cpp:149-155` | `esp3d_sensor.begin()` beim Booten |
| `main/modules/network/esp3d_x_network.cpp:107-109` | Abfragetakt von `esp3d_sensor.handle()` |
| `main/core/includes/esp3d_settings_defs.inc:711-724` | NVS-Einstellung `esp3d_sensor_interval` (Standard 30 000 ms) |
| `cmake/features.cmake` | Zuordnung Feature-Flag → Define |
| `cmake/sanity_check.cmake:186-201` | Durchsetzung von "Genau ein Sensortyp" |

---

## Verwandte Dokumentation

| Dokument | Relevanz |
|---|---|
| [analog_sensor.md](analog_sensor.md) | Vollständige `sensor_analog`-Treiber-API (ADC-Konfiguration, Deinit, Datenstruktur) |
| [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) | Alle Hardware-Treiber: Display, Touch, IO-Expander, physische Eingänge |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | `ESP3DSettings` (NVS), beobachtbares `ESP3DValues`-System |
| [values.md](values.md) | `ESP3DValues`-API — erforderlich, falls später eine UI-Integration ergänzt wird |
| [filesystem.md](filesystem.md) | Geschwistermodul in der Gruppe Speicher & Konfiguration |
| [update_service.md](update_service.md) | Geschwistermodul in der Gruppe Speicher & Konfiguration |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) | mDNS-TXT-Datensatz `sensor`, Kommunikationstransporte |
| [bsp_board_initialization.md](bsp_board_initialization.md) | BSP `board_init()` — vorkonfigurierte Sensortreiber pro Board |


## Design-Dokumente (Repository)

- [sensors](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)
