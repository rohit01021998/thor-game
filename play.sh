#!/usr/bin/env bash
# Open Thunderborn in Chrome on the NVIDIA GPU (PRIME render offload).
# Linux Chrome otherwise tends to use the CPU's weak built-in graphics.
# Usage: ./play.sh [url]   (default: local server on port 8000)
URL="${1:-http://127.0.0.1:8000/}"
__NV_PRIME_RENDER_OFFLOAD=1 __GLX_VENDOR_LIBRARY_NAME=nvidia __VK_LAYER_NV_optimus=NVIDIA_only \
  google-chrome --user-data-dir="$HOME/.cache/thunderborn-chrome" --ignore-gpu-blocklist \
  --no-first-run --new-window "$URL" >/dev/null 2>&1 &
echo "Launched on NVIDIA GPU: $URL"
