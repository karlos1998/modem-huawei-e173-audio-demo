# Instrukcja użycia

Poniżej znajdziesz skrócone kroki, jak przygotować plik audio i uruchomić skrypt.

## Wymagania
- Node.js oraz npm
- ffmpeg (i opcjonalnie ffprobe do weryfikacji parametrów pliku)
- Dostęp do urządzeń/portów wymaganych przez Twoje środowisko (np. porty szeregowe)

## Opis
To testowy program zaprojektowany z myślą o modemie **Huawei E173** z odblokowaną funkcją audio.  
Pozwala on automatycznie wykonywać połączenia głosowe z modemu, odtwarzać wskazany plik audio po odebraniu połączenia przez odbiorcę oraz jednocześnie nagrywać całą rozmowę do plików WAV (`rec_*.wav`).

Po uruchomieniu:
- modem Huawei E173 wybiera podany numer telefonu (argument w linii poleceń),
- po odebraniu połączenia odtwarzany jest przygotowany plik audio (odbiorca słyszy treść),
- równolegle nagrywana jest cała rozmowa w wysokiej jakości.

Zastosowania:
- testy i diagnostyka modemów Huawei E173 w trybie audio,
- symulacja połączeń w systemach IVR,
- automatyczne powiadomienia głosowe,
- rejestrowanie testowych rozmów w celach analitycznych lub szkoleniowych.

## Konwersja pliku audio (wymagana)
Skrypt wymaga pliku WAV: 8000 Hz, mono, 16-bit signed (s16).  
Jeśli masz np. `elevator.mp3`, przekonwertuj go w następujący sposób:
```bash
ffmpeg -y -i elevator.mp3 \
  -af "highpass=f=150,lowpass=f=3400,aresample=8000:resampler=soxr:dither_method=triangular,volume=-3dB" \
  -ac 1 -ar 8000 -sample_fmt s16 output_8k_mono_s16.wav
```

## Przykład użycia
```bash
node run.mjs +48123456789 output_8k_mono_s16.wav
```
W powyższym przykładzie program zadzwoni na numer +48 123 456 789, odtworzy plik output_8k_mono_s16.wav, a nagranie rozmowy zapisze w plikach rec_*.wav.
