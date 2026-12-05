#!/bin/sh
# Builds the marketing site with the web editor served beside it at ./app/.
# Used by site/vercel.json (Vercel project with Root Directory "kaatchat/site").
# The Supabase URL and publishable key are public by design (row-level security
# protects the data); Vercel environment variables override them.
set -e
cd "$(dirname "$0")/.."
npm ci --ignore-scripts
VITE_SUPABASE_URL="${VITE_SUPABASE_URL:-https://mvkllfrxernxiznvoyvy.supabase.co}" \
VITE_SUPABASE_KEY="${VITE_SUPABASE_KEY:-sb_publishable_dfVbbZ0Afg4h8oQkeVeRPg_slY4nNyE}" \
  npm run build
rm -rf site/app
cp -r dist site/app
# Turn on the site's "Edit online" buttons, pointing at the editor beside it.
sed -i "s#appUrl: ''#appUrl: './app/'#" site/config.js
grep -q "appUrl: './app/'" site/config.js
