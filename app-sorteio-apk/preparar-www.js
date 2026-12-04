'use strict';
// Copia os arquivos de ../public/sorteio para ./www com caminhos relativos para empacotar no APK/iOS.
const fs = require('node:fs');
const path = require('node:path');

const orig = path.join(__dirname, '..', 'public', 'sorteio');
const dest = path.join(__dirname, 'www');
fs.mkdirSync(dest, { recursive: true });

for (const arq of ['index.html', 'sorteio.css', 'sorteio.js', 'logo.png']) {
  const de = path.join(orig, arq);
  const para = path.join(dest, arq);
  if (arq === 'index.html') {
    const html = fs.readFileSync(de, 'utf8')
      .replaceAll('/sorteio/logo.png', './logo.png')
      .replaceAll('/sorteio/sorteio.css', './sorteio.css')
      .replaceAll('/sorteio/sorteio.js', './sorteio.js')
      .replace(/<link rel="manifest"[^>]*>\r?\n?/, '');
    fs.writeFileSync(para, html, 'utf8');
  } else if (arq === 'sorteio.js') {
    const js = fs.readFileSync(de, 'utf8').replace("'/sorteio/sw.js'", "'./sw.js'");
    fs.writeFileSync(para, js, 'utf8');
  } else {
    fs.copyFileSync(de, para);
  }
}
console.log('Arquivos preparados em app-sorteio-apk/www');
