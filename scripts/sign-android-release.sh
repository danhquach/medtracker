#!/usr/bin/env bash
# Signs the release APK and refuses anything that isn't the live-site app at the expected version (MT-206).
#   scripts/sign-android-release.sh <unsigned.apk> <version name> <signed.apk>
# ANDROID_KEYSTORE: the signing keystore, base64. Android only installs an update signed with the same key
# as the installed app, so the certificate is checked too.
set -euo pipefail
unsigned=$1 version=$2 out=$3
cert=9b009bb793fbc0c5ac9a45779ef7ff16430054fc6691b3c6ed5aa1ec9d6cba30

fail() {
  echo "${GITHUB_ACTIONS:+::error::}$1" >&2
  rm -f "$out"
  exit 1
}

[ -n "${ANDROID_KEYSTORE:-}" ] || fail 'ANDROID_KEYSTORE is empty. Add it to the android-release environment (docs/OPERATIONS.md).'
tools=$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -1)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
(umask 077 && printf %s "$ANDROID_KEYSTORE" | base64 -d > "$work/keystore") || fail 'ANDROID_KEYSTORE is not valid base64.'

# Alias and password are the ones Android Studio gives every debug keystore; only the file is secret.
"$tools/apksigner" sign --ks "$work/keystore" --ks-key-alias androiddebugkey --ks-pass pass:android \
  --v4-signing-enabled false --out "$out" "$unsigned" || fail 'Signing failed.'

signer=$("$tools/apksigner" verify --print-certs "$out" | sed -n 's/.*certificate SHA-256 digest: //p' | sort -u)
[ "$signer" = "$cert" ] || fail "Signed with the wrong key ($signer)."

info=$("$tools/aapt2" dump badging "$out")
grep -q "^package: name='app.medtracker.android' .*versionName='$version'" <<< "$info" || fail "Not MedTracker $version."
! grep -q '^application-debuggable' <<< "$info" || fail 'The APK is debuggable.'
unzip -p "$out" assets/capacitor.config.json | jq -e '.server.url == "https://danhquach.github.io/medtracker/"' > /dev/null ||
  fail 'The APK does not load the live site.'
echo "$out: MedTracker $version, signed"
