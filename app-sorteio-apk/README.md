# Sorteio Barbearia Premium — Gerar APK (Android) e App iOS

Esta pasta concentra tudo o que você precisa para empacotar o app de sorteio (`../public/sorteio`) como aplicativo nativo **Android (`.apk`)** ou **iOS**.

---

## Opção 1 — Mais rápida (sem instalar Android Studio): gerar `.apk` pelo PWABuilder

Como o sorteio já está publicado na Vercel em `https://SEU-SITE.vercel.app/sorteio` com manifest e Service Worker (PWA):

1. Acesse https://www.pwabuilder.com.
2. Cole a URL `https://SEU-SITE.vercel.app/sorteio` e clique em **Start**.
3. Clique em **Package For Stores → Android** e depois em **Download Package**.
4. Dentro do `.zip` baixado está o arquivo `.apk` pronto para instalar em qualquer celular Android.

> **No iPhone (iOS):** arquivos `.apk` não rodam no iOS. No iPhone, basta abrir `https://SEU-SITE.vercel.app/sorteio` no **Safari → Compartilhar → Adicionar à Tela de Início** para usar como app em tela cheia e offline.

---

## Opção 2 — Compilar o `.apk` localmente com Capacitor + Android Studio

Pré-requisito: [Android Studio](https://developer.android.com/studio) instalado no computador.

```bash
cd app-sorteio-apk
npm install
npm run android:add
npm run android:open
```

No Android Studio: **Build → Build Bundle(s) / APK(s) → Build APK(s)**.

Para **iOS** (requer Mac com Xcode):
```bash
cd app-sorteio-apk
npm install
npm run ios:add
npm run ios:open
```
