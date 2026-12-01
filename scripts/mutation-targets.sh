#!/usr/bin/env bash
# Comma-separated logic files a PR must leave without surviving mutants: every changed
# source file plus every source a changed test imports. Components, the app shell and DI,
# the i18n setup, the camera, audio and wake-lock adapters, interfaces and test doubles
# stay out.
set -euo pipefail
base="$1"

resolve() {
  local p="$1"
  for c in "$p" "$p.ts" "$p.tsx" "$p/index.ts"; do [ -f "$c" ] && { echo "$c"; return; }; done
}

# A deleted test counts too, through the imports it had on the base branch.
git diff --name-only --diff-filter=AMRD "$base"...HEAD -- src tests |
  while read -r f; do
    case "$f" in
      tests/*.test.ts | tests/*.test.tsx)
        { [ -f "$f" ] && cat "$f" || git show "$base:$f"; } |
          grep -oE "from '[^']+'" | sed -E "s/from '(.*)'/\1/" |
          while read -r spec; do
            case "$spec" in
              @/*) resolve "src/${spec#@/}" ;;
              .*) resolve "$(realpath -m --relative-to=. "$(dirname "$f")/$spec")" ;;
            esac
          done
        ;;
      *) [ -f "$f" ] && echo "$f" ;;
    esac
  done |
  grep -E '^src/.*\.tsx?$' |
  grep -vE '\.d\.ts$|\.tsx$|^src/shared/di/|^src/presentation/i18n/|/I[A-Z][A-Za-z]+\.ts$|/Fake[A-Za-z]+\.ts$|/InMemory[A-Za-z]+\.ts$|^src/infrastructure/ppg/CameraSignalSource\.ts$|/(breathAudio|useAmbientSound|useWakeLock|usePrefersReducedMotion)\.ts$' |
  sort -u | paste -sd, -
