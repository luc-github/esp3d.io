---
title: "PiBot CNC Pendant-Dokumentation"
---

## Einführung

Das PiBot CNC Pendant ist ein ESP32-basiertes Handbediengerät, das eine umfassende und vielseitige Benutzeroberfläche bereitstellen soll. Es integriert ein Farb-TFT-Display, einen Touch-Controller, analoge Eingänge, eine MicroSD-Karten-Schnittstelle, Tasten, einen Drehgeber und einen 4-Stellungsschalter. Diese Kombination von Schnittstellen ermöglicht die Erstellung verschiedener interaktiver Projekte, von Hausautomatisierungs-Steuerungen über Roboter-Schnittstellensysteme bis hin zu Überwachungs- und Kontrollsystemen.

## GPIO-Konfiguration des ESP32

### GPIO-Funktionstabelle (numerische Reihenfolge)

Die folgende Tabelle listet alle ESP32-GPIO-Pins von 0 bis 39 und ihre Funktionen im PiBot auf:

| GPIO | Funktion | Komponente | Beschreibung |
|------|----------|-----------|-------------|
| GPIO0 | BOOT | System | Pin zur Auswahl des Boot-Modus (Strapping-Pin) |
| GPIO1 | TX0 | System UART0 | Sendeleitung der seriellen Schnittstelle |
| GPIO2 | TFT_DC | TFT-Bildschirm | Daten-/Befehlsauswahl für den Bildschirm |
| GPIO3 | RX0 | System UART0 | Empfangsleitung der seriellen Schnittstelle |
| GPIO4 | Taste 1| Tastenmatrix | Taste mit direkter Masseverbindung |
| GPIO5 | SD_CS | MicroSD-Karte | Chip Select für die microSD-Karte |
| GPIO6 | SPI Flash | System | Interne SPI-Flash-Verbindung, nicht für externe Verwendung verfügbar |
| GPIO7 | SPI Flash | System | Interne SPI-Flash-Verbindung, nicht für externe Verwendung verfügbar |
| GPIO8 | SPI Flash | System | Interne SPI-Flash-Verbindung, nicht für externe Verwendung verfügbar |
| GPIO9 | SPI Flash | System | Interne SPI-Flash-Verbindung, nicht für externe Verwendung verfügbar |
| GPIO10 | SPI Flash | System | Interne SPI-Flash-Verbindung, nicht für externe Verwendung verfügbar |
| GPIO11 | SPI Flash | System | Interne SPI-Flash-Verbindung, nicht für externe Verwendung verfügbar |
| GPIO12 | TFT_MISO | TFT-Bildschirm | Master In Slave Out für den Bildschirm |
| GPIO13 | TFT_MOSI | TFT-Bildschirm | Master Out Slave In für den Bildschirm |
| GPIO14 | TFT_CLK | TFT-Bildschirm | SPI-Takt für den Bildschirm |
| GPIO15 | TFT_CS | TFT-Bildschirm | Chip Select für den Bildschirm |
| GPIO16 | Taste 2 | Tastenmatrix | Taste mit direkter Masseverbindung |
| GPIO17 | Taste 3 | Tastenmatrix | Taste mit direkter Masseverbindung |
| GPIO18 | SD_CLK | MicroSD-Karte | Taktsignal für die microSD-Karte |
| GPIO19 | SD_MISO | MicroSD-Karte | Master In Slave Out für die microSD-Karte |
| GPIO20 | Nicht verfügbar | - | GPIO im ESP32-Gehäuse nicht herausgeführt |
| GPIO21 | TFT_LED | TFT-Bildschirm | Steuerung der Hintergrundbeleuchtung |
| GPIO22 | Encoder A | Drehgeber | A-Signal (ohne Pull-up-Widerstände) |
| GPIO23 | SD_MOSI | MicroSD-Karte | Master Out Slave In für die microSD-Karte |
| GPIO24 | Nicht verfügbar | - | GPIO im ESP32-Gehäuse nicht herausgeführt |
| GPIO25 | TOUCH_SCL | Touch-Controller | I2C-Takt für FT6336U |
| GPIO26 | Buzzer (mit SC8002B, passiv) |  | |
| GPIO27 | Encoder B | Drehgeber | B-Signal (ohne Pull-up-Widerstände) |
| GPIO28 | Nicht verfügbar | - | GPIO im ESP32-Gehäuse nicht herausgeführt |
| GPIO29 | Nicht verfügbar | - | GPIO im ESP32-Gehäuse nicht herausgeführt |
| GPIO30 | Nicht verfügbar | - | GPIO im ESP32-Gehäuse nicht herausgeführt |
| GPIO31 | Nicht verfügbar | - | GPIO im ESP32-Gehäuse nicht herausgeführt |
| GPIO32 | TOUCH_SDA | Touch-Controller | I2C-Daten für FT6336U |
| GPIO33 | Analoger Eingang | Potentiometer | Mittlerer Abgriff des 10K-Potentiometers  |
| GPIO34 | Schalterstellung 1 | 4-Stellungsschalter | Mit 10K-Pull-up-Widerstand |
| GPIO35 | Schalterstellung 2 | 4-Stellungsschalter | Mit 10K-Pull-up-Widerstand |
| GPIO36 | TOUCH_IRQ | Touch-Controller | Interrupt-Signal von FT6336U |
| GPIO37 | Nicht verfügbar | - | GPIO im ESP32-Gehäuse nicht herausgeführt |
| GPIO38 | Nicht verfügbar | - | GPIO im ESP32-Gehäuse nicht herausgeführt |
| GPIO39 | Schalterstellung 3 | 4-Stellungsschalter | Mit 10K-Pull-up-Widerstand |

### Vollständige Pin-Belegung

Die folgende Tabelle enthält eine vollständige Übersicht aller physischen ESP32-Pins und ihrer Funktionen im PiBot:

| Pin | GPIO | Funktion | Komponente | Beschreibung |
|-----|------|----------|-----------|-------------|
| 1 | 3V3 | Stromversorgung | Stromversorgung | 3.3V-Stromausgang |
| 2 | EN | Reset | System | Reset-/Enable-Pin (mit TFT_RST verbunden) |
| 3 | GPIO36/VP | TOUCH_IRQ | Touch-Controller | Interrupt-Signal von FT6336U |
| 4 | GPIO39/VN | Schalterstellung 3 | 4-Stellungsschalter | Mit 10K-Pull-up-Widerstand |
| 5 | GPIO34 | Schalterstellung 1 | 4-Stellungsschalter | Mit 10K-Pull-up-Widerstand |
| 6 | GPIO35 | Schalterstellung 2 | 4-Stellungsschalter | Mit 10K-Pull-up-Widerstand |
| 7 | GPIO32 | TOUCH_SDA | Touch-Controller | I2C-Daten für FT6336U |
| 8 | GPIO33 | Analoger Eingang | Potentiometer | Mittlerer Abgriff des 10K-Potentiometers |
| 9 | GPIO25 | TOUCH_SCL | Touch-Controller | I2C-Takt für FT6336U |
| 10 | GPIO26 |Buzzer (mit SC8002B, passiv) |||
| 11 | GPIO27 | Encoder B | Drehgeber | B-Signal (ohne Pull-up-Widerstände) |
| 12 | GPIO14 | TFT_CLK | TFT-Bildschirm | SPI-Takt für den Bildschirm |
| 13 | GPIO12 | TFT_MISO | TFT-Bildschirm | Master In Slave Out für den Bildschirm |
| 14 | GND | Masse | Stromversorgung | Masseverbindung |
| 15 | GPIO13 | TFT_MOSI | TFT-Bildschirm | Master Out Slave In für den Bildschirm |
| 16 | GPIO9 | SPI Flash | System | Interne SPI-Flash-Verbindung, nicht für externe Verwendung verfügbar |
| 17 | GPIO10 | SPI Flash | System | Interne SPI-Flash-Verbindung, nicht für externe Verwendung verfügbar |
| 18 | GPIO11 | SPI Flash | System | Interne SPI-Flash-Verbindung, nicht für externe Verwendung verfügbar |
| 19 | GPIO6 | SPI Flash | System | Interne SPI-Flash-Verbindung, nicht für externe Verwendung verfügbar |
| 20 | GPIO7 | SPI Flash | System | Interne SPI-Flash-Verbindung, nicht für externe Verwendung verfügbar |
| 21 | GPIO8 | SPI Flash | System | Interne SPI-Flash-Verbindung, nicht für externe Verwendung verfügbar |
| 22 | GPIO5 | SD_CS | MicroSD-Karte | Chip Select für die microSD-Karte |
| 23 | GPIO3/RX0 | RX0 | System UART0 | Empfangsleitung der seriellen Schnittstelle |
| 24 | GPIO1/TX0 | TX0 | System UART0 | Sendeleitung der seriellen Schnittstelle |
| 25 | GPIO0 | BOOT | System | Pin zur Auswahl des Boot-Modus (Strapping-Pin) |
| 26 | GPIO2 | TFT_DC | TFT-Bildschirm | Daten-/Befehlsauswahl für den Bildschirm |
| 27 | GPIO4 | Taste 1| Tastenmatrix | Taste mit direkter Masseverbindung |
| 28 | GPIO15 | TFT_CS | TFT-Bildschirm | Chip Select für den Bildschirm |
| 29 | GPIO16 | Taste 2| Tastenmatrix | Taste mit direkter Masseverbindung |
| 30 | GPIO17 | Taste 3| Tastenmatrix | Taste mit direkter Masseverbindung |
| 31 | GPIO18 | SD_CLK | MicroSD-Karte | Taktsignal für die microSD-Karte |
| 32 | GPIO19 | SD_MISO | MicroSD-Karte | Master In Slave Out für die microSD-Karte |
| 33 | GPIO21 | TFT_LED | TFT-Bildschirm | Steuerung der Hintergrundbeleuchtung |
| 34 | GPIO22 | Encoder A | Drehgeber | A-Signal (ohne Pull-up-Widerstände) |
| 35 | GPIO23 | SD_MOSI | MicroSD-Karte | Master Out Slave In für die microSD-Karte |
| 36 | GND | Masse | Stromversorgung | Masseverbindung |
| 37 | VIN | Stromversorgungseingang | Stromversorgung | 5V-Stromversorgungseingang |
| 38 | GPIO37 | Nicht verfügbar | - | GPIO im ESP32-Gehäuse nicht herausgeführt |
| 39 | GPIO38 | Nicht verfügbar | - | GPIO im ESP32-Gehäuse nicht herausgeführt |
| 40 | GPIO24 | Nicht verfügbar | - | GPIO im ESP32-Gehäuse nicht herausgeführt |
| 41 | GPIO28 | Nicht verfügbar | - | GPIO im ESP32-Gehäuse nicht herausgeführt |
| 42 | GPIO29 | Nicht verfügbar | - | GPIO im ESP32-Gehäuse nicht herausgeführt |
| 43 | GPIO30 | Nicht verfügbar | - | GPIO im ESP32-Gehäuse nicht herausgeführt |
| 44 | GPIO31 | Nicht verfügbar | - | GPIO im ESP32-Gehäuse nicht herausgeführt |

## Detaillierte Spezifikationen

### TFT-Bildschirm
- 3.2-Zoll-TFT-Bildschirm mit 320×240 Auflösung
- ILI9341-LCD-Controller
- SPI-Schnittstelle
- Pin-Belegung:
  - TFT_CS (GPIO15): Chip Select
  - TFT_DC (GPIO2): Daten-/Befehlsauswahl
  - TFT_MOSI (GPIO13): MOSI (SDI)
  - TFT_CLK (GPIO14): SCK-Takt
  - TFT_MISO (GPIO12): MISO (SDO)
  - TFT_RST: Mit dem EN-Pin des ESP32 verbunden (keine Softwaresteuerung erforderlich)
  - TFT_LED (GPIO21): Steuerung der Hintergrundbeleuchtung

### Touch-Controller
- FT6336U Touch-Controller
- I2C-Schnittstelle
- Pin-Belegung:
  - TOUCH_SDA (GPIO32): I2C-Daten
  - TOUCH_SCL (GPIO25): I2C-Takt
  - TOUCH_IRQ (GPIO36): Interrupt

### MicroSD-Karten-Schnittstelle
- SPI-Schnittstelle
- Pin-Belegung:
  - MISO (GPIO19): Master In Slave Out
  - CS (GPIO5): Chip Select
  - MOSI (GPIO23): Master Out Slave In
  - CLK (GPIO18): Taktsignal

### Tastenmatrix
- Drei Tasten mit direkter Masseverbindung (ohne Pull-up-Widerstände)
- Pin-Belegung:
  - Taste 1 (GPIO4)
  - Taste 2 (GPIO16)
  - Taste 3 (GPIO17)

### Drehgeber
- Keine Pull-up-Widerstände bestückt
- Pin-Belegung:
  - Encoder A (GPIO22)
  - Encoder B (GPIO27)

### 4-Stellungsschalter
- Konfiguriert mit 10K-Pull-up-Widerständen
- Pin-Belegung:
  - Stellung 1 (GPIO34)
  - Stellung 2 (GPIO35)
  - Stellung 3 (GPIO39)
  - Stellung 0 (Keine aktiv - alle Pins high wegen der Pull-up-Widerstände)

### Analoger Eingang
- GPIO33 ist mit dem mittleren Abgriff des 10K-Potentiometers verbunden (3.3V oben, GND unten)

### Buzzer
- Passiver Buzzer an GPIO26 mit SC8002B-Audioverstärker

## Hinweise zur Verwendung
- Der Drehgeber ist ohne interne Pull-up-Widerstände konfiguriert
- Die Tasten der Tastenmatrix sind direkt mit Masse verbunden (ohne Pull-up-Widerstände)
- Der Reset des TFT-Bildschirms ist an den EN-Pin des ESP32 angeschlossen und benötigt keine Softwaresteuerung
- Die internen SPI-Flash-Pins (GPIO6-11) stehen für externe Verwendung nicht zur Verfügung
- Die UART0-Pins (GPIO1/TX0, GPIO3/RX0) werden für Programmierung und Fehlersuche verwendet
- Die GPIOs 20, 24, 28-31 und 37-38 sind im ESP32-Gehäuse nicht physisch herausgeführt
- GPIO0 ist ein Strapping-Pin, der den Boot-Modus beeinflusst und sorgfältig behandelt werden sollte
- Die GPIOs 34-39 sind reine Eingangspins und können nicht als Ausgänge verwendet werden
