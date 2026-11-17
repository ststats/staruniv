#!/bin/sh
# templates/assets/gifski.wasm을 만든다: gifski-lite에 한 장씩 받아 바로 줄이는 stream.rs를 붙이고, 안 바뀐 곳을 다시
# 그리지 않게(denoise.patch), 색 고르기를 덜 반복해 빠르게(speed.patch) 고쳐 wasm으로 빌드한다. 빠르게 해도 움직이는 곳이
# 더 지글거리지 않게 imagequant의 디더 맵은 켜 둔다(imagequant.patch).
# 필요: Rust(stable), rustup target add wasm32-unknown-unknown
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git clone -q https://github.com/jamsinclair/gifski-lite "$work/lite"
git -C "$work/lite" checkout -q 2e3299f3dce0b7c36eea3f40b772d7c813a7cc47
(cd "$work/lite" && cargo fetch -q --locked)
iq=$(ls -d "${CARGO_HOME:-$HOME/.cargo}"/registry/src/*/imagequant-4.3.0 | head -n 1)
cp -r "$iq" "$work/imagequant"
(cd "$work/imagequant" && git apply "$here/imagequant.patch")
git -C "$work/lite" apply "$here/denoise.patch"
git -C "$work/lite" apply "$here/speed.patch"
cp "$here/stream.rs" "$work/lite/src/stream.rs"
sed -i 's/^mod encoderust;/mod encoderust;\npub mod stream;/' "$work/lite/src/lib.rs"
(cd "$work/lite" && cargo build -q --release --locked --target wasm32-unknown-unknown --lib)
cp "$work/lite/target/wasm32-unknown-unknown/release/gifski_lite.wasm" "$here/../../templates/assets/gifski.wasm"
