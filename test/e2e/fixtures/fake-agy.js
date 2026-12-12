#!/usr/bin/env node
// Local fixture. No browser, network or real credentials.
const fs = require('fs');
const marker = process.env.FAKE_AGY_SIGNED_IN;
const args = process.argv.slice(2).join(' ');
if (!marker) process.exit(2);
if (args === '--version') console.log('agy 1.5.0');
else if (args === 'login --status') {
  if (fs.existsSync(marker)) console.log('Signed in as demo@example.invalid (Google OAuth).');
  else { console.error('Not signed in.'); process.exitCode = 1; }
} else if (args === 'login') {
  console.log('https://accounts.google.com/o/oauth2/v2/auth?state=sample');
  setInterval(() => { if (fs.existsSync(marker)) process.exit(0); }, 100);
} else if (args === 'logout') fs.rmSync(marker, { force: true });
else if (args === 'models') console.log('gemini-test\tGemini T\nother-model\tOther');
else process.exitCode = 2;
