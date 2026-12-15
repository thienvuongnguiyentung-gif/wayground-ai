#!/usr/bin/env bash
#
# Buduje paczki rozszerzenia i mostka.
#
# Użycie:
#   ./scripts/package.sh              # testy + paczki
#   ./scripts/package.sh --skip-tests # tylko paczki
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

SKIP_TESTS=0
for arg in "$@"; do
  case "$arg" in
    --skip-tests) SKIP_TESTS=1 ;;
    -h|--help)
      sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Nieznana opcja: $arg" >&2
      exit 1
      ;;
  esac
done

for tool in node zip; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Brak wymaganego narzędzia: $tool" >&2
    exit 1
  fi
done

VERSION="$(node -e 'const fs=require("fs");const m=JSON.parse(fs.readFileSync("extension/manifest.json","utf8"));process.stdout.write(m.version)')"
NAME="wayground-ai"
DIST="$ROOT/dist"
STAGE="$DIST/.stage"

echo "→ Wersja: $VERSION"

# Walidacja manifestu i podstawowych plików.
node -e '
const fs = require("fs");
const manifest = JSON.parse(fs.readFileSync("extension/manifest.json", "utf8"));
for (const key of ["manifest_version", "name", "version"]) {
  if (manifest[key] === undefined) throw new Error(`manifest.json: brak ${key}`);
}
if (manifest.manifest_version !== 2) throw new Error("manifest.json: oczekiwano Manifest V2");
const required = [
  "extension/gemini.js",
  "extension/background.js",
  "extension/popup.html",
  "extension/popup.css",
  "extension/popup.js",
  "extension/content/content.js",
  "extension/content/detector.js",
  "extension/content/content.css",
  "extension/icons/icon16.png",
  "extension/icons/icon32.png",
  "extension/icons/icon48.png",
  "extension/icons/icon128.png",
];
for (const file of required) {
  if (!fs.existsSync(file)) throw new Error(`Brak pliku: ${file}`);
}
' 

if [ "$SKIP_TESTS" -eq 0 ]; then
  echo "→ Testy mostka"
  npm test --prefix server
fi

rm -rf "$DIST"
mkdir -p "$DIST" "$STAGE/extension/content" "$STAGE/extension/icons"

# Produkcyjne pliki rozszerzenia — bez testów HTML.
cp extension/manifest.json extension/gemini.js extension/background.js extension/popup.html extension/popup.css extension/popup.js "$STAGE/extension/"
cp extension/content/content.js extension/content/detector.js extension/content/content.css "$STAGE/extension/content/"
cp extension/icons/icon16.png extension/icons/icon32.png extension/icons/icon48.png extension/icons/icon128.png "$STAGE/extension/icons/"

zip_dir() {
  local src="$1"
  local out="$2"
  (cd "$src" && zip -qr -X -D "$out" . -x '*.DS_Store')
}

echo "→ Pakuję rozszerzenie (Firefox / Orion)"
zip_dir "$STAGE/extension" "$DIST/$NAME-firefox-$VERSION.zip"
cp "$DIST/$NAME-firefox-$VERSION.zip" "$DIST/$NAME-firefox-$VERSION.xpi"
zip_dir "$STAGE/extension" "$DIST/$NAME-orion-$VERSION.zip"

echo "→ Generuję userscript (Safari / Orion Userscripts)"
node -e '
const fs = require("fs");
const css = fs.readFileSync("extension/content/content.css", "utf8");
const gemini = fs.readFileSync("extension/gemini.js", "utf8");
const detector = fs.readFileSync("extension/content/detector.js", "utf8");
const content = fs.readFileSync("extension/content/content.js", "utf8");
const header = [
  "// ==UserScript==",
  "// @name         Wayground AI Companion",
  "// @namespace    https://wayground.com/",
  "// @version      " + process.argv[1],
  "// @description  Podpowiedzi AI dla Wayground (OpenAI / Gemini).",
  "// @match        https://wayground.com/*",
  "// @match        https://*.wayground.com/*",
  "// @match        https://quizizz.com/*",
  "// @match        https://*.quizizz.com/*",
  "// @match        http://localhost/*",
  "// @match        http://127.0.0.1/*",
  "// @run-at       document-idle",
  "// @grant        none",
  "// ==/UserScript==",
  "",
  "(() => {",
  "  if (document.getElementById(\"wga-page-styles\")) return;",
  "  const st = document.createElement(\"style\");",
  "  st.id = \"wga-page-styles\";",
  "  st.textContent = " + JSON.stringify(css) + ";",
  "  (document.head || document.documentElement).appendChild(st);",
  "})();",
  "",
].join("\n");
fs.writeFileSync(process.argv[2], header + gemini + "\n" + detector + "\n" + content, "utf8");
' "$VERSION" "$DIST/$NAME.user.js"

echo "→ Pakuję całość (rozszerzenie + mostek + dokumentacja)"
mkdir -p "$STAGE/all/server"
cp README.md LICENSE test-quiz.html "$STAGE/all/"
cp -R "$STAGE/extension" "$STAGE/all/extension"
# W paczce „wszystko” zostawiamy też harnessy testowe i skrypt pakowania.
cp extension/detector-tests.html extension/background-tests.html extension/ui-tests.html "$STAGE/all/extension/"
mkdir -p "$STAGE/all/scripts"
cp scripts/package.sh "$STAGE/all/scripts/package.sh"
cp server/package.json server/config.example.json server/config.groq.example.json server/config.gemini.example.json server/.gitignore "$STAGE/all/server/"
cp -R server/src "$STAGE/all/server/src"
zip_dir "$STAGE/all" "$DIST/$NAME-$VERSION.zip"

# Kontrola, że do paczek nie trafił prywatny config.
for archive in "$DIST"/*.zip; do
  if unzip -l "$archive" 2>/dev/null | grep -qE '(^|/)config\.json$'; then
    echo "Błąd: $archive zawiera config.json" >&2
    exit 1
  fi
done

rm -rf "$STAGE"

if command -v shasum >/dev/null 2>&1; then
  (cd "$DIST" && shasum -a 256 ./*.zip ./*.xpi > SHA256SUMS.txt)
elif command -v sha256sum >/dev/null 2>&1; then
  (cd "$DIST" && sha256sum ./*.zip ./*.xpi > SHA256SUMS.txt)
fi

echo
echo "Gotowe. Paczki w $DIST:"
ls -lh "$DIST" | sed '1d'
if [ -f "$DIST/SHA256SUMS.txt" ]; then
  echo
  echo "Sumy SHA-256: $DIST/SHA256SUMS.txt"
fi
