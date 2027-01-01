#!/usr/bin/env bash
# Builds guard.jar, which is kept in the repository so that the app needs no Java of its own. Run it after a change in src/ (JDK 9 to 25).
set -euo pipefail
cd "$(dirname "$0")"
out=$(mktemp -d); trap 'rm -rf "$out"' EXIT
javac -nowarn -Xlint:-options --release 8 -g:none -d "$out" src/apiworkbench/*.java
printf 'Premain-Class: apiworkbench.Guard\nBoot-Class-Path: guard.jar\nCan-Retransform-Classes: true\n' > "$out/manifest"
rm -f guard.jar
jar --create --file guard.jar --manifest "$out/manifest" --date 2027-01-01T00:00:00Z -C "$out" apiworkbench
