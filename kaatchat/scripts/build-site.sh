#!/bin/sh
# Builds the marketing site with the web editor served beside it at ./editor/.
# Used by vercel.json (Root Directory "kaatchat") and site/vercel.json
# (Root Directory "kaatchat/site"): either way the site is at / and the
# editor at /editor.
# The Supabase URL and publishable key are public by design (row-level security
# protects the data); Vercel environment variables override them.
set -e
cd "$(dirname "$0")/.."
npm ci --ignore-scripts
VITE_SUPABASE_URL="${VITE_SUPABASE_URL:-https://mvkllfrxernxiznvoyvy.supabase.co}" \
VITE_SUPABASE_KEY="${VITE_SUPABASE_KEY:-sb_publishable_dfVbbZ0Afg4h8oQkeVeRPg_slY4nNyE}" \
  npm run build
rm -rf site/app site/editor
cp -r dist site/editor
# Turn on the site's "Edit online" buttons, pointing at the editor beside it.
sed -i "s#appUrl: ''#appUrl: './editor/'#" site/config.js
grep -q "appUrl: './editor/'" site/config.js
