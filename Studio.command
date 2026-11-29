#!/bin/zsh
set -e
cd "${0:A:h}"
export PATH="/Library/Frameworks/Python.framework/Versions/Current/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
exec python3 studio_server.py --reuse "$@"
