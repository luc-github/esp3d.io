---
title: "Time Service — ESP3D-X-Referenz"
---

# Time Service — ESP3D-X-Referenz

Guard: `ESP3D_TIMESTAMP_FEATURE`

Der Time Service verwaltet die Synchronisierung der Systemuhr. Wenn er aktiviert ist, kann er über NTP (Internetzeit) synchronisieren oder einen manuell bereitgestellten Zeitstempel annehmen. Er gehört zur Gruppe **Network & Web Services** und benötigt für den NTP-Betrieb eine aktive WiFi-STA-Verbindung.

---

## Dateien

| Datei | Rolle |
|---|---|
| `main/modules/time/esp3d_time_service.h` | Deklaration der Klasse `TimeService` |
| `main/modules/time/esp3d_time_service.cpp` | Vollständige Implementierung |

---

## Globale Instanz

```cpp
extern TimeService esp3dTimeService;
```

Eine einzelne Singleton-Instanz, definiert in der `.cpp`-Datei. Alle Aufrufer verwenden diese Instanz direkt.

---

## Klassendeklaration

```cpp
class TimeService final {
 public:
  TimeService();
  ~TimeService();
  bool begin();
  void end();
  void handle();
  const char* getCurrentTime();
  const char* getTimeZone();
  bool updateTimeZone(bool fromsettings = false);
  bool setTime(const char* stime);
  bool setTimeZone(const char* stime);
  bool started();
  bool isInternetTime(bool readfromsettings = false);
 private:
  int _get_time_zone_offset_min();
  bool _started;
  uint64_t _dispatch_time;
  bool _is_internet_time;
  std::string _time_zone;
  std::string _server_url[CONFIG_LWIP_SNTP_MAX_SERVERS];
  uint8_t _server_count;
};
```

---

## Lebenszyklus

### `begin()` → `bool`

1. Ruft `end()` bedingungslos auf, um einen vorhandenen Zustand zurückzusetzen.
2. Wendet die aktuelle Zeitzone über `updateTimeZone(true)` an, unabhängig von der Einstellung für die Internetzeit.
3. Wenn `esp3d_use_internet_time` **nicht** gesetzt ist, gibt `true` sofort zurück (manueller Modus — Zeitzone angewendet, SNTP nicht gestartet).
4. Prüft den aktiven Netzwerkmodus. NTP wird nur im **WiFi-STA-Modus** gestartet (`ESP3DNetworkMode::wifi_sta`). Alle anderen Modi — off, AP, AP-config, AP-limited, BT-serial, BT-BLE — geben `false` zurück.
5. Lädt die NTP-Server-URLs aus den NVS-Schlüsseln `esp3d_time_server1`, `esp3d_time_server2`, `esp3d_time_server3` (bis zu `CONFIG_LWIP_SNTP_MAX_SERVERS` Server; leere Zeichenketten werden übersprungen).
6. Konfiguriert `SNTP_OPMODE_POLL` und `SNTP_SYNC_MODE_IMMED`, registriert jeden Server und ruft `esp_sntp_init()` auf.
7. Zeichnet den Start-Tick in `_dispatch_time` auf, um den Countdown des Timeouts zu beginnen.

### `handle()`

Wird aus der Hauptschleife der Anwendung aufgerufen. Nur aktiv, wenn `_started` den Wert `true` hat und `_dispatch_time != 0` ist (Warten auf die NTP-Synchronisierung).

**Abfrageintervall:** alle `TIMEOUT_NTP_REFRESH` = **5 000 ms**.

Bei jedem Abruf:
- Ruft `time(nullptr)` auf und prüft, ob das Ergebnis nach 1970 liegt (`> 0`).
- Bei gültiger Zeit: formatiert den Zeitstempel und übergibt ihn an `ESP3DValuesIndex::status_bar_label` (wenn `ESP3D_HAS_STATUS_BAR` definiert ist), setzt anschließend `_dispatch_time = 0`, um die Abfrage zu beenden.
- Bei Timeout (`elapsed > TIMEOUT_NTP_REQUEST` = **180 000 ms**): protokolliert den Fehler, setzt `_dispatch_time = 0` und stoppt ohne weiteren Versuch.

### `end()`

Stoppt SNTP (`esp_sntp_stop()`), falls es zuvor gestartet wurde, setzt alle privaten Member auf die Standardwerte zurück und setzt `_started = false`.

---

## Zeitkonstanten

| Konstante | Wert | Zweck |
|---|---|---|
| `TIMEOUT_NTP_REQUEST` | 180 000 ms (3 min) | Maximale Wartezeit auf eine erfolgreiche NTP-Synchronisierung nach `begin()` |
| `TIMEOUT_NTP_REFRESH` | 5 000 ms | Intervall zwischen den Abprüfungen von `handle()` |

---

## NTP-Konfiguration

| NVS-Einstellungsschlüssel | Bedeutung |
|---|---|
| `esp3d_use_internet_time` | `true` = NTP-Synchronisierung; `false` = nur manuell |
| `esp3d_time_server1` | URL des primären NTP-Servers |
| `esp3d_time_server2` | URL des sekundären NTP-Servers |
| `esp3d_time_server3` | URL des tertiären NTP-Servers |

SNTP wird konfiguriert mit:
- `SNTP_OPMODE_POLL` — periodische Abfrage
- `SNTP_SYNC_MODE_IMMED` — empfangene Zeit sofort anwenden (kein schrittweises Nachstellen)

---

## Behandlung der Zeitzone

### Speicherformat (NVS-Schlüssel `esp3d_timezone`)

```
+HH:MM   east of UTC   (e.g. "+05:30" for IST)
-HH:MM   west of UTC   (e.g. "-05:00" for EST)
```

### Umkehrung des POSIX-Vorzeichens

Die POSIX-Umgebungsvariable `TZ` verwendet das **entgegengesetzte Vorzeichen** im Vergleich zur Konvention für den UTC-Offset. `updateTimeZone()` kehrt das Vorzeichen um, bevor `setenv("TZ", ...)` / `tzset()` aufgerufen wird:

| NVS-Wert | Resultierender `TZ`-String |
|---|---|
| `+05:30` | `GMT-5:30` |
| `-05:00` | `GMT+5:00` |
| `+00:00` | `GMT-0:00` |

### `updateTimeZone(bool fromsettings = false)` → `bool`

- `fromsettings = true`: liest zuerst `esp3d_timezone` aus NVS.
- `fromsettings = false` (Standard): verwendet den gecachten Member `_time_zone`.
- Prüft, ob die Zeichenkette dem Format `[+-]HH:MM` entspricht.
- Ruft `setenv("TZ", converted, 1)` und anschließend `tzset()` auf.
- Gibt `false` zurück, wenn das Format ungültig ist oder `setenv` fehlschlägt.

### `setTimeZone(const char* stime)` → `bool`

Speichert die Zeichenkette in `_time_zone` und ruft `updateTimeZone()` auf. **Nicht** persistent in NVS — der Aufrufer muss in den Einstellungen speichern, wenn eine Persistenz erforderlich ist.

### `getTimeZone()` → `const char*`

Gibt `_time_zone.c_str()` zurück. Gültig bis zum nächsten Aufruf von `setTimeZone()` oder `end()`.

### `_get_time_zone_offset_min()` → `int` (privat)

Gibt den Zeitzone-Offset in **Minuten** zurück, wobei das Vorzeichen für Zonen mit `+` negiert wird (POSIX-Konvention). Wird von `setTime()` verwendet, um den korrekten `timeval` zu berechnen, wenn ein manuell bereitgestellter Zeitstempel angewendet wird.

---

## Manuelle Zeit

### `setTime(const char* stime)` → `bool`

Parst eine Zeichenkette mit einem ISO-8601-Zeitstempel und setzt die Systemuhr über `settimeofday()`.

Akzeptierte Formate:
- `%Y-%m-%dT%H:%M:%S` (mit Sekunden)
- `%Y-%m-%dT%H:%M` (ohne Sekunden)

Ein eventuelles Zeitzonen-Suffix in der Zeichenkette wird ignoriert; stattdessen wird der gespeicherte Offset aus `_time_zone` über `_get_time_zone_offset_min()` angewendet.

Gibt `false` zurück, wenn das Parsen fehlschlägt.

---

## Ausgabe der aktuellen Zeit

### `getCurrentTime()` → `const char*`

Gibt die aktuelle lokale Zeit in folgender Form zurück:

```
%Y-%m-%d %H:%M:%S
```

Beispiel: `"2026-09-01 14:32:07"`

> **Warnung:** Der Rückgabewert zeigt auf einen internen **statischen Puffer**. Er wird bei jedem Aufruf überschrieben und ist bei gleichzeitigen Aufrufern **nicht threadsicher**.

---

## Integration in die Statusleiste

Wenn `ESP3D_HAS_STATUS_BAR` definiert ist, übergibt `handle()` die formatierte Zeit-Zeichenkette nach einer erfolgreichen NTP-Synchronisierung an das beobachtbare System:

```cpp
esp3dValues.set(ESP3DValuesIndex::status_bar_label,
                getCurrentTime(),
                ESP3DValuesCbAction::Update);
```

Dieses Update wird einmal ausgelöst — unmittelbar nach dem ersten empfangenen gültigen Zeitwert — nicht bei jedem Abfragetick.

---

## Einschränkungen des Netzwerkmodus

Der NTP-Start ist vom Netzwerkmodus zum Zeitpunkt des Aufrufs von `begin()` abhängig:

| Netzwerkmodus | NTP gestartet |
|---|---|
| `wifi_sta` | Ja |
| `wifi_ap` | Nein |
| `wifi_ap_config` | Nein |
| `wifi_ap_limited` | Nein |
| `off` | Nein |
| `bt_serial` | Nein |
| `bt_ble` | Nein |

In allen Nicht-STA-Modi gibt `begin()` `false` zurück. Die Zeitzone wird dennoch bedingungslos angewendet.

---

## Statusabfrage

| Methode | Rückgabe |
|---|---|
| `started()` | `true`, wenn `begin()` erfolgreich war und `end()` noch nicht aufgerufen wurde |
| `isInternetTime(bool readfromsettings = false)` | `true`, wenn der NTP-Modus aktiv ist; liest aus NVS, wenn `readfromsettings = true` ist |

---

## Zusammenfassung der Einstellungsschlüssel

| Schlüssel | Gelesen von |
|---|---|
| `esp3d_use_internet_time` | `begin()`, `isInternetTime()` |
| `esp3d_timezone` | `updateTimeZone()` |
| `esp3d_time_server1` | `begin()` |
| `esp3d_time_server2` | `begin()` |
| `esp3d_time_server3` | `begin()` |

Alle Lesevorgänge erfolgen über [ESP3DSettings](config_file.md) (NVS-gestützt).

---

## Verwandte Module

| Modul | Beziehung |
|---|---|
| [Verbindungsverwaltung](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Stellt den aktiven Netzwerkmodus bereit, der in `begin()` abgefragt wird, um den NTP-Start zu steuern |
| [ESP3DSettings](config_file.md) | NVS-Lesevorgänge für alle fünf Einstellungsschlüssel |
| [ESP3DValues](values.md) | Erhält den `status_bar_label`-Push nach erfolgreicher NTP-Synchronisierung |
| [mDNS](mdns.md) | Veröffentlicht `time = "ntp"` / `"manual"` im TXT-Datensatz `_device-info._tcp` |
