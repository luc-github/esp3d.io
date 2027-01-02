---
title: "Sensor-Modul — Referenz"
---

Guard: `ESP3D_SENSOR_FEATURE` (CMake-Option `SENSOR_SERVICE`)

---

> **Status: inaktiv / nicht ausgeliefert.** `SENSOR_SERVICE` ist vollständig in `cmake/features.cmake` und `cmake/sanity_check.cmake` eingebunden, und der Runtime-Code (`main/modules/sensors/`, `[ESP210]`, Einstellungen `[ESP400]/[ESP401]`, der mDNS-TXT-Datensatz `sensor`) ist komplett und baubar — aber **keine einzige `CMakeLists.txt` eines Boards und keine einzige `variants.py` setzt `SENSOR_SERVICE` (oder `SENSOR_DHT`/`SENSOR_BMP280`/`SENSOR_ANALOG`) auf `ON`**. Die Variable taucht überhaupt nicht in der `OPTION()`-Liste einer Board-`CMakeLists.txt` auf (bestätigt durch eine Suche im gesamten Repository — nur `main/CMakeLists.txt` und die Dateien `cmake/*.cmake` referenzieren die Variable). Dies ist vorbereitender Grundstein für einen zukünftigen ESP3D-X-Port mit Sensor-Hardware (laut Maintainer), kein Fehler und keine Vernachlässigung. Nichts in diesem Dokument gilt für ein aktuell ausgeliefertes SKU, einschließlich des PiBot CNC Pendant.

---

## Unterstützte Sensortypen

Pro Build wird genau **ein** Sensortreiber kompiliert — `SENSOR_SERVICE` erfordert, dass genau einer von `SENSOR_DHT`, `SENSOR_BMP280`, `SENSOR_ANALOG` ausgewählt wird (erzwingen in `cmake/sanity_check.cmake:186-201`, "Enable exactly one of...").

| Typ | CMake-Flag | Feature-Define | Treiber | Daten |
|---|---|---|---|---|
| DHT11 / DHT22 | `SENSOR_DHT` | `ESP3D_SENSOR_DHT_FEATURE` | `hardware/common/drivers/sensor_dht/` | Temperatur (°C), Luftfeuchtigkeit (%) |
| BMP280 / BME280 | `SENSOR_BMP280` | `ESP3D_SENSOR_BMP280_FEATURE` | `hardware/common/drivers/sensor_bmp280/` | Temperatur, Druck, Luftfeuchtigkeit (nur BME280) |
| Analog (ADC) | `SENSOR_ANALOG` | `ESP3D_SENSOR_ANALOG_FEATURE` | `hardware/common/drivers/sensor_analog/` | Roher ADC-Wert + konvertierter Wert über eine Benutzerfunktion |

### DHT-Treiber

`hardware/common/drivers/sensor_dht/sensor_dht.h` / `.c` — bit-manipuliertes One-Wire-Protokoll auf einem einzigen GPIO (`sensor_dht_config_t::data_pin`), benötigt einen externen 4.7k–10k Pull-up. `sensor_dht_read()` ist blockierend (~4-5 ms) und verwendet einen FreeRTOS-Critical-Section (`portMUX`) für das zeitkritische Bitlesen. Minimales Intervall für ein erneutes Lesen: 1 s (DHT11) / 2 s (DHT22) — schnelleres Abfragen liefert veraltete Daten oder Lesefehler.

### BMP280/BME280-Treiber

`hardware/common/drivers/sensor_bmp280/sensor_bmp280.h` / `.c` — I2C-Sensor; `sensor_bmp280_configure()` prüft den Bus, liest die Chip-ID, um BMP280 gegenüber BME280 automatisch zu erkennen, und lädt die Kalibrierungsdaten. Der I2C-Bus muss vor dem Aufruf bereits initialisiert sein (z. B. über `bus_i2c_init()`). Luftfeuchtigkeit wird nur für den BME280 befüllt (`sensor_bmp280_data_t`/`ESP3DSensorData::humidity_valid` bleibt bei einem reinen BMP280 `false` — `esp3d_sensor.cpp:123-126`).

### Analog-Treiber

`hardware/common/drivers/sensor_analog/sensor_analog.h` / `.c` — ADC-Oneshot-Lesen (`esp_adc/adc_oneshot.h`) auf einer konfigurierbaren Einheit/Kanal/Dämpfung/Bitbreite, mit einem optionalen Funktionszeiger `sensor_analog_converter_fn_t`, um den rohen ADC-Code in eine physikalische Einheit umzuwandeln (Temperatur, Spannung, %, ...); `unit` ist ein Anzeigetext, der in `sensor_analog_config_t` gesetzt wird.

---

## Treiberarchitektur

```
ESP3DSensor (main/modules/sensors/esp3d_sensor.h/.cpp)   ← single C++ facade, one instance: esp3d_sensor
        |
        | doRead()  — #if-selected at compile time, only one branch compiled in
        v
sensor_dht_read() | sensor_bmp280_read() | sensor_analog_read()   ← C driver, board-specific pin config
```

- `ESP3DSensor` (`main/modules/sensors/esp3d_sensor.h:69`) ist der einzige Facade, unabhängig davon, welcher Treiber kompiliert ist. Er normalisiert die Ergebnisse in eine `ESP3DSensorData`-Struktur (`esp3d_sensor.h:32-43`, die Felder Temperatur/Luftfeuchtigkeit/Druck/Analog, jedes mit einem `_valid`-Flag; Felder, die für den kompilierten Sensortyp nicht zutreffen, bleiben `false`).
- Der Low-Level-Treiber selbst muss bereits durch den Board-Init-Code konfiguriert sein (`sensor_dht_configure()` / `sensor_bmp280_configure()` / `sensor_analog_configure()`), bevor `ESP3DSensor::begin()` aufgerufen wird — `ESP3DSensor` berührt die GPIO/I2C/ADC-Konfiguration nie direkt (`esp3d_sensor.h:76-79`).
- `doRead()` (`esp3d_sensor.cpp:94-146`) ist eine einzige `#if/#elif`-Kette, die den kompilierten Treiber auswählt; es gibt keinen Runtime-Dispatch und keine Unterstützung für mehrere gleichzeitig verwendete Sensortypen in einem Build.
- `getModelString()` (`esp3d_sensor.cpp:75-88`) und `getDataString()` (`esp3d_sensor.cpp:224-268`) sind ebenfalls über Compile-Zweige verzweigt und erzeugen z. B. `"24.5[C] 65.2[%]"` für DHT, `"24.5[C] 1013.2[Pa] 65.2[%]"` für BME280 bzw. im Stil `"12.3[V]"` für Analog.

### Abfragemodell

- `ESP3DSensor::begin()` (`esp3d_sensor.cpp:152`) liest das Abfrageintervall aus dem NVS (`ESP3DSettingIndex::esp3d_sensor_interval`, Standard `30000` ms — `main/core/includes/esp3d_settings_defs.inc:717-722`) und wird einmal beim Booten aus `main/core/esp3d_x.cpp:149-155` aufgerufen.
- `ESP3DSensor::handle()` (`esp3d_sensor.cpp:186`) ist ein nicht blockierendes, intervallgesteuertes Abfragen (vergleicht die mit `esp_timer_get_time()` verstrichene Zeit mit `_interval`, kein eigener FreeRTOS-Delay/Task) und wird bei jedem Netzwerk-Service-Tick aus `main/modules/network/esp3d_x_network.cpp:107-109` aufgerufen. Wenn `_interval == 0` ist, ist das automatische Abfragen deaktiviert — `readNow()` kann weiterhin ein sofortiges Lesen erzwingen.
- Bei erfolgreichem Lesen wird ein registrierter Callback (`esp3d_sensor_cb_t`, gesetzt über `setCallback()`) synchron aus dem Kontext aufgerufen, der `handle()`/`readNow()` aufgerufen hat — keine Indirektion über Observer/Registrierung.

---

## Integration in `ESP3DValuesIndex` / `esp3d_values`

**Keine.** Anders als die meisten anderen Subsysteme in diesem Codebase (WiFi, Verbindungsstatus usw.) registriert das Sensor-Modul **kein** beobachtbares `ESP3DValuesIndex`. Es gibt keinen `sensor_*`-Eintrag im Values-System, und derzeit registriert sich auch keine UI-Ansicht und kein LVGL-Widget für Sensordaten. Sensordaten werden nur bereitgestellt über:

- Befehl `[ESP210]` (`main/core/commands/esp210.cpp:32`) — Abfrageintervall lesen/schreiben (Schreiben nur für Administratoren), gibt Typ + Intervall + aktuellen formatierten Wert als Klartext oder JSON zurück.
- `[ESP400]` (`main/core/commands/esp400.cpp:549`) — listet `esp3d_sensor_interval` unter den allgemeinen Einstellungen auf.
- `[ESP401]` (`main/core/commands/esp401.cpp:229-230`) — genereller Schreibpfad für Einstellungen; beim Schreiben von `esp3d_sensor_interval` wird zusätzlich `esp3d_sensor.setInterval(value32)` aufgerufen, um die Änderung live zu übernehmen.
- `[ESP420]` (`main/core/commands/esp420.cpp:868`) — enthält die aktuelle Sensorablesung (oder `"OFF"`, falls nicht gestartet) im Geräte-Info-Dump.
- mDNS-TXT-Datensatz `sensor` in `_device-info._tcp` (`docs/features/mdns.md`, Quelle: `ESP3DSensor::getModelString()`) — meldet `"DHT22"`, `"BMP280"`, `"BME280"` oder `"ANALOG"`, wenn das Feature kompiliert ist.

Eine zukünftige UI-Integration (eine Kachel auf einer Statusansicht usw.) müsste einen neuen `ESP3DValuesIndex`-Eintrag hinzufügen und die Callback-Daten von `esp3d_sensor` dorthin schreiben — diese Anbindung existiert derzeit nicht.

---

## Einbindung in den Build

| Aspekt | Ort |
|---|---|
| Feature-Flags | `SENSOR_SERVICE` / `SENSOR_DHT` / `SENSOR_BMP280` / `SENSOR_ANALOG` — kein `OPTION()` in einer Board-`CMakeLists.txt`; überall als nicht gesetzt/`OFF` gelesen |
| Guard "exactly one type" | `cmake/sanity_check.cmake:186-201` |
| Compile-Defines | `cmake/features.cmake:282-291` → `ESP3D_SENSOR_FEATURE`, `ESP3D_SENSOR_{DHT,BMP280,ANALOG}_FEATURE` |
| Quellverzeichnis eingebunden | `main/CMakeLists.txt:54-56` — `modules/sensors` nur, wenn `SENSOR_SERVICE` |
| Komponentenausechluss, wenn deaktiviert | `cmake/features.cmake:242-256` — die IDF-Komponenten `sensor_analog`/`sensor_bmp280`/`sensor_dht` werden ausgeschlossen, außer ihr spezifisches Flag ist aktiv |
| NVS-Einstellung | `main/core/includes/esp3d_settings_defs.inc:717-722` — `esp3d_sensor_interval`, Standard `30000` ms |

---

## Wichtige Dateien

| Datei | Rolle |
|---|---|
| `main/modules/sensors/esp3d_sensor.h` / `.cpp` | `ESP3DSensor`-Facade — `begin()`/`handle()`/`readNow()`/`getDataString()` |
| `hardware/common/drivers/sensor_dht/sensor_dht.{h,c,config.h}` | DHT11/DHT22-One-Wire-Treiber |
| `hardware/common/drivers/sensor_bmp280/sensor_bmp280.{h,c,config.h}` | BMP280/BME280-I2C-Treiber |
| `hardware/common/drivers/sensor_analog/sensor_analog.{h,c,config.h}` | ADC-Oneshot-Treiber |
| `main/core/commands/esp210.cpp` | `[ESP210]` — Intervall lesen/schreiben, aktuelle Ablesung abrufen |
| `main/core/commands/esp400.cpp` / `esp401.cpp` | Allgemeine Einbindung für Auflisten/Schreiben von Einstellungen |
| `main/core/commands/esp420.cpp` | `[ESP420]` Geräte-Info-Dump |
| `main/core/esp3d_x.cpp:149-155` | `esp3d_sensor.begin()` beim Booten |
| `main/modules/network/esp3d_x_network.cpp:107-109` | Abfrage-Tick von `esp3d_sensor.handle()` |
| `main/core/includes/esp3d_settings_defs.inc:711-724` | Definition der NVS-Einstellung `esp3d_sensor_interval` |
| `cmake/features.cmake` / `cmake/sanity_check.cmake` | Einbindung der Feature-Flags und Validierung "exactly one sensor type" |

## Verwandte Dokumentation

- [mdns.md](mdns-services.md) — `sensor`-TXT-Datensatz in `_device-info._tcp`.
