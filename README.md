# Wayground AI Companion

Podpowiedzi AI do quizów **Wayground** (dawniej Quizizz), z myślą o **Firefox na Androidzie** i **Orionie na iOS**.

Rozszerzenie wykrywa aktualne pytanie i pokazuje sugerowaną odpowiedź po kliknięciu. **Nigdy nie klika opcji, nie wpisuje tekstu i nie wysyła odpowiedzi za użytkownika.** To celowo „podpowiadacz”, a nie automat.

Projekt powstał na bazie pomysłów i detekcji pytań z [greape/Ai-Quiz-Extension](https://github.com/greape/Ai-Quiz-Extension) (MIT), ale został przepisany pod Wayground i wymienny silnik AI (OpenCode, Gemini, Groq lub inne API OpenAI-compatible).

> Korzystaj z rozszerzenia zgodnie z zasadami swojego quizu i tylko w prywatnych testach. Autor nie zachęca do oszukiwania.

---

## Spis treści

- [Jak to działa](#jak-to-działa)
- [Wymagania](#wymagania)
- [Szybki start](#szybki-start)
- [OpenCode jako silnik AI](#opencode-jako-silnik-ai)
- [Darmowe modele: Gemini i Groq](#darmowe-modele-gemini-i-groq)
- [Inne modele (OpenAI-compatible)](#inne-modele-openai-compatible)
- [Konfiguracja mostka](#konfiguracja-mostka)
- [Instalacja rozszerzenia](#instalacja-rozszerzenia)
  - [Firefox na komputerze](#firefox-na-komputerze)
  - [Firefox na Androidzie](#firefox-na-androidzie)
  - [Orion na iOS](#orion-na-ios)
- [Połączenie telefonu z mostkiem](#połączenie-telefonu-z-mostkiem)
- [Obsługa](#obsługa)
- [API mostka](#api-mostka)
- [Testy](#testy)
- [Pakowanie](#pakowanie)
- [Rozwiązywanie problemów](#rozwiązywanie-problemów)
- [Ograniczenia i bezpieczeństwo](#ograniczenia-i-bezpieczeństwo)
- [Licencja](#licencja)

---

## Jak to działa

```
┌──────────────────────────────┐
│  Wayground / Quizizz (HTTPS) │
│  ┌────────────────────────┐  │
│  │ content script         │  │   wykrywa pytanie i opcje,
│  │ panel „Wayground AI”   │  │   pokazuje podpowiedź
│  └───────────┬────────────┘  │
└──────────────┼───────────────┘
               │  HTTPS + Bearer token
               ▼
┌──────────────────────────────┐
│  Mostek Node.js (:8787)      │   walidacja, limit zapytań,
│  /api/health /api/models     │   prompt i parser odpowiedzi
│  /api/answer                 │
└──────────────┬───────────────┘
               │  HTTP + Basic Auth (lokalnie)
               ▼
┌──────────────────────────────┐
│  OpenCode (:4096)            │
│  darmowe modele / Twoje      │
│  klucze / subskrypcja        │
└──────────────────────────────┘
```

Telefon nie uruchomi OpenCode ani Node.js, dlatego mostek działa na komputerze (Mac/PC/Linux), a telefon łączy się z nim przez sieć. Każdy tester powinien uruchomić **własny** mostek i własną instancję OpenCode.

### Struktura projektu

```
wayground-ai/
├── extension/          # rozszerzenie (Manifest V2)
│   ├── manifest.json
│   ├── background.js
│   ├── popup.html/.css/.js
│   ├── content/        # detektor + panel + style strony
│   ├── icons/
│   ├── detector-tests.html
│   ├── background-tests.html
│   └── ui-tests.html
├── server/             # mostek Node.js
│   ├── src/
│   ├── test/
│   ├── config.example.json
│   ├── config.gemini.example.json
│   ├── config.groq.example.json
│   └── package.json
├── scripts/package.sh  # paczki ZIP/XPI
├── test-quiz.html      # makieta Wayground do testów
└── dist/               # wynik pakowania (po uruchomieniu skryptu)
```

---

## Wymagania

- **Node.js 20+** na komputerze, na którym działa mostek.
- **OpenCode CLI** (dla providera `opencode`) — [opencode.ai](https://opencode.ai). Opcjonalnie: możesz zamiast niego użyć darmowego Gemini lub Groq (patrz [Darmowe modele](#darmowe-modele-gemini-i-groq)).
- **Telefon i komputer w tej samej sieci** (albo Tailscale / tunel HTTPS).
- **Firefox Android** lub **Orion iOS**. Do testów wygodny jest też Firefox na komputerze.
- Dla iOS: **HTTPS** do mostka. Wayground działa po HTTPS, a WebKit blokuje zapytania HTTP z bezpiecznej strony (mixed content). Najprościej: Tailscale Serve albo cloudflared.

---

## Szybki start

> Nie chcesz uruchamiać OpenCode? Najprostszy darmowy wariant to [Gemini albo Groq](#darmowe-modele-gemini-i-groq) — bez karty kredytowej i z dziennym limitem zapytań.

W katalogu `wayground-ai`:

```bash
cd server
npm run init          # tworzy config.json i losowy token mostka
```

Uruchom OpenCode w drugim terminalu:

```bash
OPENCODE_PASSWORD="moje-haslo" opencode serve --port 4096
```

Uzupełnij `server/config.json`:

- `opencodePassword` — to samo hasło, które podałeś przy `opencode serve`,
- `model` — wybierz model z listy `opencode models`, np. `opencode/deepseek-v4.1-flash-free`,
- `host` — `0.0.0.0`, jeśli telefon ma łączyć się przez sieć lokalną.

Uruchom mostek:

```bash
npm start
```

W konsoli zobaczysz adresy, np.:

```
local: http://127.0.0.1:8787
LAN:   http://192.168.1.50:8787
```

Zainstaluj rozszerzenie (patrz [Instalacja](#instalacja-rozszerzenia)), otwórz panel, wpisz adres mostka i **token z `config.json`**, zapisz i sprawdź połączenie.

---

## OpenCode jako silnik AI

### Instalacja i logowanie

```bash
# macOS / Linux (skrypt instalacyjny OpenCode)
curl -fsSL https://opencode.ai/install | bash

# sprawdzenie modeli
opencode models

# opcjonalnie: połączenie konta / dostawcy
opencode auth login
```

OpenCode potrafi korzystać z darmowych modeli udostępnianych przez OpenCode oraz z modeli, do których dodasz własne klucze (OpenAI, Anthropic, OpenRouter itd.).

### Serwer z hasłem

```bash
OPENCODE_PASSWORD="moje-haslo" opencode serve --port 4096
```

- API OpenCode jest chronione **Basic Auth**: użytkownik `opencode`, hasło z `OPENCODE_PASSWORD`.
- Mostek wysyła te dane z `opencodeUsername` / `opencodePassword`.
- Jeśli nie ustawisz hasła, OpenCode może wygenerować własne — wtedy wpisz je do konfiguracji mostka. Najbezpieczniej zawsze ustawiać `OPENCODE_PASSWORD`.

### Wybór modelu

Lista modeli widzianych przez OpenCode:

```bash
opencode models
# lub przez API:
curl -u opencode:moje-haslo http://127.0.0.1:4096/api/model
```

W `server/config.json` pole `model` ma format **`providerID/modelID`**, np.:

```json
"model": "opencode/deepseek-v4.1-flash-free"
```

Po uruchomieniu mostka możesz też wybrać model w panelu rozszerzenia (przycisk **Odśwież modele**), bez edycji pliku.

> **Ważne:** darmowe modele mają limity. Gdy OpenCode zwróci `Free usage limit reached` (HTTP 429/502), poczekaj, wybierz inny model, dodaj własny klucz dostawcy albo rozważ OpenCode Go. Mostek nie obchodzi limitów.

### Test połączenia

```bash
curl -H "Authorization: Bearer <token>" http://127.0.0.1:8787/api/health
```

Odpowiedź powinna zawierać `"upstream": { "reachable": true, "version": "..." }`.

---

## Darmowe modele: Gemini i Groq

Mostek obsługuje oba przez to samo API OpenAI-compatible. Nie potrzebujesz do tego OpenCode.

### Gemini (dobry wybór do quizów)

Do codziennego użytku wybierz **`gemini-3.5-flash-lite`**:

- **500 zapytań dziennie** i 15 zapytań na minutę (limit współdzielony przez modele Flash/Flash-Lite),
- bez karty kredytowej, klucz z Google AI Studio,
- dobry kompromis między jakością a szybkością dla pytań quizowych.

Modele `gemini-3.8-flash` i `gemini-4-hydrogen` są co prawda darmowe, ale mają tylko **20 zapytań dziennie** — nie nadają się do codziennego testowania. Możesz ich użyć wyjątkowo do trudnego pytania.

#### Konfiguracja

1. Wygeneruj klucz na [aistudio.google.com/apikey](https://aistudio.google.com/apikey).
2. W katalogu `server` uruchom:

```bash
GEMINI_API_KEY="..." npm run init:gemini
```

To tworzy `config.json` z providerem `openai`, adresem Gemini i modelem `gemini-3.5-flash-lite`. Jeśli plik już istnieje, dodaj `-- --force` — **nadpisze konfigurację i wygeneruje nowy token**:

```bash
GEMINI_API_KEY="..." npm run init:gemini -- --force
```

3. Uruchom mostek i wpisz w panelu rozszerzenia nowy token z `config.json`:

```bash
npm start
```

W panelu ustaw **Domyślny model z mostka**, jeśli wcześniej wybrano model OpenCode lub Groq.

Równoważna konfiguracja ręczna:

```json
"provider": "openai",
"openaiBaseUrl": "https://generativelanguage.googleapis.com/v1beta/openai/",
"openaiApiKey": "klucz-z-ai-studio",
"openaiModel": "gemini-3.5-flash-lite"
```

> **Prywatność:** darmowy tier Gemini może wykorzystywać treść zapytań do ulepszania produktów Google. Nie używaj go do wrażliwych materiałów. Płatny tier tego nie robi.

> **Limity:** 500 RPD resetuje się o północy czasu pacyficznego. Sprawdź aktualne wartości na [ai.google.dev/gemini-api/docs/rate-limits](https://ai.google.dev/gemini-api/docs/rate-limits).

### Groq (alternatywa: 1000 zapytań dziennie)

Jeśli 500 zapytań dziennie to za mało, Groq daje **1000 zapytań dziennie** i 30 RPM dla `openai/gpt-oss-120b`, również bez karty kredytowej:

```bash
GROQ_API_KEY="gsk_..." npm run init:groq
npm start
```

Ręcznie:

```json
"provider": "openai",
"openaiBaseUrl": "https://api.groq.com/openai/v1",
"openaiApiKey": "gsk_...",
"openaiModel": "openai/gpt-oss-120b"
```

Inne modele Groq:

- `openai/gpt-oss-20b` — szybszy i lżejszy,
- `qwen/qwen3.8-27b` — dobry do zadań tekstowych.

> **Ważne:** identyfikator modelu Groq zaczyna się od `openai/`. Nie usuwaj tego prefiksu — mostek sam radzi sobie z prefiksem dodawanym do listy modeli.

### Gdy limit nie wystarcza

- **OpenRouter** — 50 zapytań dziennie na modelach `:free`; 1000 dziennie po jednorazowym doładowaniu 10 USD.
- **Ollama / LM Studio** — bez limitów i opłat, ale model działa lokalnie na Twoim komputerze.
- **OpenCode** — darmowe modele OpenCode, ale z własnym limitem (patrz wyżej).

Limity sprawdzaj w dokumentacji: [Gemini](https://ai.google.dev/gemini-api/docs/rate-limits), [Groq](https://console.groq.com/docs/rate-limits). Mogą się zmieniać.

---

## Inne modele (OpenAI-compatible)

Mostek nie jest przywiązany do OpenCode. Ustaw w `config.json`:

```json
"provider": "openai",
"openaiBaseUrl": "https://api.openai.com/v1",
"openaiApiKey": "sk-...",
"openaiModel": "gpt-4o-mini"
```

Działa to z każdym API zgodnym z OpenAI, m.in.:

- **OpenAI** — `https://api.openai.com/v1`
- **Gemini** — `https://generativelanguage.googleapis.com/v1beta/openai/` (darmowy wariant, patrz wyżej)
- **Groq** — `https://api.groq.com/openai/v1` (darmowy wariant, patrz wyżej)
- **OpenRouter** — `https://openrouter.ai/api/v1`
- **Ollama** — `http://127.0.0.1:11434/v1`, klucz np. `ollama`, model `llama3.2`
- **LM Studio** — `http://127.0.0.1:1234/v1`

Provider `openai` wysyła żądania bezpośrednio do `/chat/completions` (nie przez OpenCode). Dzięki temu możesz użyć darmowego Gemini lub Groq, własnego klucza albo lokalnego modelu.

Do testów UI bez AI służy `"provider": "mock"` — odpowiada prostymi, fałszywymi danymi.

---

## Konfiguracja mostka

Plik `server/config.json` (tworzony przez `npm run init`, uprawnienia `600`):

| Pole | Domyślnie | Opis |
|------|-----------|------|
| `host` | `0.0.0.0` (init) | `127.0.0.1` = tylko lokalnie; `0.0.0.0` = sieć lokalna |
| `port` | `8787` | Port mostka |
| `token` | losowy | Token `Bearer` dla rozszerzenia |
| `provider` | `opencode` | `opencode`, `openai` lub `mock` |
| `model` | `opencode/deepseek-v4.1-flash-free` | Model w formacie `provider/model` |
| `opencodeUrl` | `http://127.0.0.1:4096` | Adres API OpenCode |
| `opencodeUsername` | `opencode` | Użytkownik Basic Auth OpenCode |
| `opencodePassword` | — | Hasło z `OPENCODE_PASSWORD` |
| `openaiBaseUrl` | `https://api.openai.com/v1` | Adres API OpenAI-compatible |
| `openaiApiKey` | — | Klucz API (provider `openai`) |
| `openaiModel` | `gpt-4o-mini` | Model (provider `openai`) |
| `timeoutMs` | `90000` | Limit czasu generowania (5–180 s) |
| `maxQuestions` | `10` | Maks. pytań w jednym żądaniu (1–25) |
| `requestsPerMinute` | `30` | Limit zapytań `/api/answer` na IP; `0` = bez limitu |

Wszystkie pola można nadpisać zmiennymi środowiska:

```bash
WGA_TOKEN=... WGA_PORT=8787 WGA_PROVIDER=opencode \
OPENCODE_URL=http://127.0.0.1:4096 OPENCODE_PASSWORD=... \
WGA_MODEL=opencode/deepseek-v4.1-flash-free \
npm start
```

Dostępne zmienne: `WGA_CONFIG`, `WGA_HOST`, `WGA_PORT`, `WGA_TOKEN`, `WGA_PROVIDER`, `WGA_MODEL`, `OPENCODE_URL`, `OPENCODE_USERNAME`, `OPENCODE_PASSWORD`, `OPENAI_BASE_URL`, `OPENAI_API_KEY`, `WGA_OPENAI_MODEL`, `WGA_TIMEOUT_MS`, `WGA_MAX_QUESTIONS`, `WGA_REQUESTS_PER_MINUTE`.

> Nie wystawiaj mostka bezpośrednio do internetu. Token chroni API, ale mostek nie jest hardened serwerem publicznym. Do zdalnego dostępu używaj Tailscale albo tunelu z dodatkowym ograniczeniem dostępu.

---

## Instalacja rozszerzenia

Gotowe paczki buduje `./scripts/package.sh` (patrz [Pakowanie](#pakowanie)). Powstają m.in.:

- `dist/wayground-ai-firefox-<wersja>.zip` i `.xpi`
- `dist/wayground-ai-orion-<wersja>.zip`
- `dist/wayground-ai-<wersja>.zip` — wszystko razem z mostkiem i README

Do szybkich testów możesz też załadować katalog `extension/` bez pakowania.

### Firefox na komputerze

1. Otwórz `about:debugging#/runtime/this-firefox`.
2. **Load Temporary Add-on…** → wskaż `extension/manifest.json`.
3. Otwórz `http://localhost:8000/test-quiz.html` (serwer uruchom np. w katalogu projektu: `python3 -m http.server 8000`).
4. Kliknij ikonę rozszerzenia → **Otwórz panel** → ustaw adres mostka i token.

### Firefox na Androidzie

Firefox Android nie instaluje niepodpisanych rozszerzeń z pliku (poza Nightly z wyłączoną weryfikacją). Najpewniejsza droga to **podpisanie XPI jako AMO unlisted**:

1. Załóż konto na [addons.mozilla.org](https://addons.mozilla.org) i wygeneruj klucze API (Developer Hub → API Keys).
2. Zbuduj paczkę i podpisz ją na komputerze:

   ```bash
   npx web-ext sign \
     --source-dir extension \
     --artifacts-dir web-ext-artifacts \
     --api-key "$AMO_JWT_ISSUER" \
     --api-secret "$AMO_JWT_SECRET" \
     --channel unlisted
   ```

   `web-ext` sprawdzi manifest i wyśle go do AMO. Podpisany plik `.xpi` znajdziesz w `web-ext-artifacts/`.

3. Przenieś `.xpi` na telefon (np. przez AirDrop, chmurę albo `adb push`).
4. Otwórz plik w Firefoxie na Androidzie i potwierdź instalację. Możesz też wysłać sobie link do wersji z AMO.
5. Po instalacji otwórz Wayground, panel rozszerzenia i wpisz adres mostka oraz token.

**Alternatywa dla zaawansowanych:** Firefox Nightly na Androidzie + `xpinstall.signatures.required = false` w `about:config`. To działa tylko w Nightly/Beta i bywa zmieniane przez Mozillę — nie polecam jako głównej drogi.

> Firefox Android usypia rozszerzenia w tle. Jeśli panel nie odpowiada, wróć do karty Wayground i otwórz panel ponownie. Content script potrafi też łączyć się z mostkiem bezpośrednio, jeśli tło zostanie uśpione.

### Orion na iOS

Orion (Kagi) obsługuje rozszerzenia WebExtensions instalowane z pliku:

1. Zbuduj `dist/wayground-ai-orion-<wersja>.zip`.
2. Przenieś ZIP na iPada/iPhone'a (AirDrop, Pliki, iCloud Drive).
3. W Orionie otwórz menu rozszerzeń: **`+` → Install from File** (w zależności od wersji: Settings → Extensions → Install from File).
4. Wskaż ZIP i potwierdź instalację.
5. Włącz rozszerzenie i zezwól mu na dostęp do `wayground.com`.
6. Otwórz Wayground, panel rozszerzenia i wpisz **HTTPS-owy** adres mostka oraz token.

Wskazówki dla iOS:

- **Wymagany HTTPS.** Lokalny `http://192.168.x.x:8787` zostanie zablokowany jako mixed content. Użyj Tailscale Serve lub cloudflared (poniżej).
- Orion może zawieszać skrypty tła. Content script ma awaryjne bezpośrednie `fetch`, ale nadal obowiązuje HTTPS i CORS.
- Po aktualizacji rozszerzenia czasem trzeba usunąć starą wersję i zainstalować ZIP ponownie.

---

## Połączenie telefonu z mostkiem

### Wariant A: sieć lokalna (najprostszy, tylko Android)

1. Ustaw `"host": "0.0.0.0"` w `config.json`.
2. Uruchom mostek i znajdź adres LAN w konsoli (`http://192.168...:8787`).
3. W panelu rozszerzenia wpisz ten adres i token.
4. Jeśli nie działa: sprawdź firewall komputera, czy telefon jest w tej samej sieci i czy sieć nie izoluje klientów (guest Wi-Fi / AP isolation).

Na iOS ten wariant zwykle **nie zadziała** z powodu mixed content. Przejdź do wariantu B.

### Wariant B: Tailscale Serve (polecany dla iOS)

1. Zainstaluj Tailscale na komputerze i telefonie, zaloguj oba do tego samego tailnetu.
2. Włącz MagicDNS i HTTPS w konsoli Tailscale (DNS → HTTPS Certificates).
3. Uruchom mostek lokalnie (`host` może zostać `127.0.0.1`).
4. Wystaw mostek przez Tailscale:

   ```bash
   tailscale serve --bg http://127.0.0.1:8787
   ```

5. Tailscale pokaże adres w stylu `https://twoj-mac.<tailnet>.ts.net`. Wpisz go w rozszerzeniu (bez końcowego `/`).
6. Sprawdź na telefonie w Safari: `https://twoj-mac.<tailnet>.ts.net/api/health` powinno zwrócić 401 bez tokenu — to dobry znak, że trasa działa.

Tailscale nie wystawia mostka do publicznego internetu, a ruch jest szyfrowany. To najbezpieczniejsza opcja dla prywatnych testów.

### Wariant C: cloudflared (szybki tunel publiczny)

```bash
cloudflared tunnel --url http://127.0.0.1:8787
```

Cloudflare wypisze publiczny adres `https://losowy-*.trycloudflare.com`. Wpisz go w rozszerzeniu. Pamiętaj:

- to jest **publiczny** adres — token mostka jest jedyną ochroną,
- nie używaj tego trybu do długotrwałego wystawienia,
- limity i dostępność zależą od Cloudflare.

### Czego unikać

- **Self-signed HTTPS** — iOS go nie zaufa, a ręczne instalowanie certyfikatu w Orionie to zwykle ślepa uliczka.
- **HTTP z HTTPS** — przeglądarki zablokują mixed content.
- **`localhost` na telefonie** — oznacza telefon, nie komputer; wyjątkiem jest Orion z lokalnym mostkiem na tym samym urządzeniu, co jest rzadkie.

---

## Obsługa

Po otwarciu pytania w Wayground:

1. Kliknij pływający przycisk **✦** (FAB) w prawym dolnym rogu.
2. Panel pokaże wykryte pytanie i opcje.
3. Kliknij **Skanuj pytanie** — mostek zapyta model.
4. Najpierw zobaczysz zajawkę („Model ma propozycję”). Kliknij **Pokaż odpowiedź**, aby zobaczyć sugestię i podświetlenie właściwej opcji.
5. **Kopiuj** skopiuje samą odpowiedź (przydatne przy pytaniach tekstowych).
6. **Ustawienia** pozwalają zmienić adres mostka, token, model i włączyć autoskanowanie.

Autoskanowanie (domyślnie **wyłączone**) obserwuje zmiany w DOM i samo pobiera podpowiedź po zmianie pytania. Nadal niczego nie klika — tylko przygotowuje sugestię i pokazuje kropkę na FAB-ie.

Panel i style są odizolowane w Shadow DOM, więc nie kolidują z CSS Wayground. Podświetlenia na stronie to wyłącznie obramowania i odznaki.

---

## API mostka

Wszystkie endpointy `/api/*` wymagają nagłówka:

```
Authorization: Bearer <token>
```

### `GET /api/health`

```bash
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8787/api/health
```

```json
{
  "ok": true,
  "service": "wayground-ai-bridge",
  "version": "0.1.0",
  "provider": "opencode",
  "model": "opencode/deepseek-v4.1-flash-free",
  "upstream": { "reachable": true, "version": "2.5.1", "error": null },
  "limits": { "maxQuestions": 10, "requestsPerMinute": 30 }
}
```

### `GET /api/models`

Lista modeli z OpenCode (lub mocka). Przy providerze `openai` mostek próbuje odczytać `/models`; jeśli API tego nie wspiera, zostaw model w `config.json`.

```json
{
  "ok": true,
  "provider": "opencode",
  "models": [
    { "ref": "opencode/deepseek-v4.1-flash-free", "name": "DeepSeek V4.1 Flash Free", "free": true }
  ]
}
```

### `POST /api/answer`

```bash
curl -X POST http://127.0.0.1:8787/api/answer \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "questions": [
      {
        "id": "q0",
        "type": "choice",
        "text": "What is the capital of France?",
        "options": ["London", "Paris", "Berlin", "Madrid"]
      }
    ]
  }'
```

Odpowiedź:

```json
{
  "ok": true,
  "answers": [
    {
      "id": "q0",
      "optionIndexes": [1],
      "answer": "B",
      "text": "Paris",
      "confidence": 0.97,
      "reason": "Paris jest stolicą Francji."
    }
  ],
  "meta": {
    "provider": "opencode",
    "model": "opencode/deepseek-v4.1-flash-free",
    "questionCount": 1
  }
}
```

Pola:

- `type`: `choice`, `text` lub `open` (gdy brak opcji),
- `multi: true` dla „select all that apply”,
- `model` (opcjonalnie) — nadpisuje model z konfiguracji, format `provider/model`.

Kody błędów: `UNAUTHORIZED`, `NO_QUESTIONS`, `TOO_MANY_QUESTIONS`, `NOT_ENOUGH_OPTIONS`, `RATE_LIMITED`, `OPENCODE_AUTH`, `OPENCODE_TIMEOUT`, `OPENCODE_HTTP_*`, `INTERNAL_ERROR`.

---

## Testy

Testy mostka (bez sieci, z lokalnymi atrapami):

```bash
cd server
npm test
```

Testy detektora (prawdziwy `content/detector.js` na makietach DOM):

```
extension/detector-tests.html
```

Możesz otworzyć plik bezpośrednio albo przez serwer:

```bash
python3 -m http.server 8000
# http://localhost:8000/extension/detector-tests.html
```

Testy UI z podstawionym mostkiem (sprawdzają, że rozszerzenie **nie klika** opcji):

```bash
cd extension
python3 -m http.server 8123
# http://localhost:8123/ui-tests.html
```

Testy tła dla API opartego wyłącznie na Promise (jak Firefox/Orion):

```
extension/background-tests.html
```

Możesz je otworzyć przez ten sam serwer HTTP:

```bash
# http://localhost:8123/background-tests.html
```

Oczekiwane wyniki: **11/11** testów detektora, **6/6** testów tła i **8/8** testów UI. Testy nie łączą się z prawdziwym mostkiem (testy tła podstawiają `fetch`).

Test integracyjny z prawdziwym OpenCode:

```bash
OPENCODE_PASSWORD="test" opencode serve --port 4096
TOKEN=... OPENCODE_PASSWORD=test npm start --prefix server
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8787/api/health
curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8787/api/models
```

---

## Pakowanie

```bash
./scripts/package.sh
# lub szybciej, bez testów:
./scripts/package.sh --skip-tests
```

Skrypt:

1. sprawdza `manifest.json` i wersję,
2. opcjonalnie uruchamia `npm test`,
3. buduje paczki w `dist/`:

| Plik | Zawartość |
|------|-----------|
| `wayground-ai-firefox-<wersja>.zip` | rozszerzenie do AMO / testów |
| `wayground-ai-firefox-<wersja>.xpi` | to samo, gotowe do podpisania lub instalacji w Nightly |
| `wayground-ai-orion-<wersja>.zip` | rozszerzenie dla Oriona |
| `wayground-ai-<wersja>.zip` | całość: rozszerzenie + mostek + README + test-quiz |

Paczki rozszerzenia **nie zawierają** plików testowych (`detector-tests.html`, `background-tests.html`, `ui-tests.html`), `config.json` ani `node_modules`.

Podpisanie XPI dla AMO:

```bash
npx web-ext sign \
  --source-dir extension \
  --artifacts-dir web-ext-artifacts \
  --api-key "$AMO_JWT_ISSUER" \
  --api-secret "$AMO_JWT_SECRET" \
  --channel unlisted
```

---

## Rozwiązywanie problemów

| Objaw | Przyczyna / rozwiązanie |
|-------|--------------------------|
| „Mostek odrzucił token” | Token w rozszerzeniu różni się od `token` w `config.json`. Skopiuj ponownie. |
| „Nie mogę połączyć się z mostkiem” | Sprawdź adres, firewall, `host: 0.0.0.0`, tę samą sieć. Na iOS sprawdź, czy adres jest HTTPS. |
| Health działa, ale odpowiedzi nie | OpenCode nie odpowiada lub model jest zły. Sprawdź `upstream` w `/api/health` i `opencode models`. |
| `OPENCODE_AUTH` | Złe hasło Basic Auth. Ustaw `opencodePassword` takie samo jak `OPENCODE_PASSWORD`. |
| `Model not found` | Zły `model` w configu lub model niedostępny. Odśwież listę w panelu, użyj `opencode models`. |
| `Free usage limit reached` | Limit darmowych modeli. Poczekaj, wybierz inny model, dodaj własny klucz albo OpenCode Go. |
| Pusta lista modeli | OpenCode dopiero startuje albo nie widzi providerów. Sprawdź `curl -u opencode:<hasło> http://127.0.0.1:4096/api/model`. |
| Panel się nie pojawia | Odśwież stronę Wayground po instalacji; rozszerzenie działa tylko na `wayground.com`, `quizizz.com` i `localhost`. |
| Firefox Android nie instaluje XPI | Niepodpisane XPI są blokowane. Podpisz przez AMO unlisted (patrz wyżej). |
| Orion nie widzi rozszerzenia | Zainstaluj ZIP ponownie, włącz rozszerzenie w ustawieniach Oriona i zezwól na domenę. |
| iOS blokuje żądania | Mixed content. Użyj Tailscale/cloudflared i adresu HTTPS. |
| Autoskan nie działa po zmianie pytania | Sprawdź, czy opcja jest włączona; Wayground czasem przebudowuje DOM dopiero po animacji. Kliknij „Skanuj pytanie”. |
| Stare podświetlenie zostaje | Kliknij „Skanuj pytanie” albo odśwież stronę; rozszerzenie czyści oznaczenia przy nowym pytaniu. |

---

## Ograniczenia i bezpieczeństwo

- **Brak automatycznego odpowiadania.** To świadoma decyzja: rozszerzenie tylko podświetla i pokazuje sugestię.
- **Jeden mostek = jedno konto OpenCode.** Każdy tester uruchamia własny mostek; nie udostępniaj swojego tokenu.
- **Darmowe modele mają limity** i mogą się zmieniać. Dlatego mostek wspiera też `openai` (dowolne API zgodne z OpenAI) i `mock`.
- **Treść quizu trafia do dostawcy modelu.** Nie używaj rozszerzenia z materiałami poufnymi.
- **Selektorów Wayground może się zmienić.** Detektor ma kilka warstw (specyficzne `data-testid`, opcje, ogólne akapity), ale po dużej zmianie UI może wymagać poprawki.
- **Mobile WebExtensions są ograniczone.** Orion może usypiać tło; Firefox Android może wymagać podpisanego XPI. Content script ma fallback bezpośredniego połączenia.
- **Nie wystawiaj mostka publicznie bez potrzeby.** Token + HTTPS + Tailscale to minimum dla prywatnych testów.

---

## Licencja

MIT. Projekt inspirowany [greape/Ai-Quiz-Extension](https://github.com/greape/Ai-Quiz-Extension) (MIT) — oryginalny kod detekcji pytań był punktem wyjścia, ale rozszerzenie zostało przepisane pod Wayground, panel podpowiedzi i mostek OpenCode.
