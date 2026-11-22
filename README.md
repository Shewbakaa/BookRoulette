# BookRoulette

A phone-first PWA: spin a 3D book carousel roulette to pick your next read.

## Local development

```bash
npm install
npm run dev
```

Open http://localhost:5173/BookRoulette/?demo

## Tests

```bash
npx vitest run
```

## Deploy

Deployed to GitHub Pages by `.github/workflows/deploy.yml` on push to `main`.
In the repo: Settings -> Pages -> Source: GitHub Actions.

## Account & sync setup

Signing in is optional. While `src/firebaseConfig.ts` exports `null`, the Account menu row is
hidden and no Firebase code is downloaded. To turn sync on (one time, in the
[Firebase console](https://console.firebase.google.com)):

1. **Create a project** (Add project). Google Analytics is not needed.
2. **Authentication -> Get started -> Sign-in method:** enable **Google** (pick a support email)
   and **Email/Password** (leave "Email link" off).
3. **Authentication -> Settings -> Authorized domains:** add `shewbakaa.github.io`
   (`localhost` is there already for development).
4. **Firestore Database -> Create database:** choose a location and start in **production mode**.
5. **Firestore Database -> Rules:** replace the rules with the contents of `firestore.rules`
   from this repo and click **Publish**.
6. **Project settings -> General -> Your apps -> Web (`</>`):** register a web app (no hosting
   needed) and copy the `firebaseConfig` object it shows.
7. Paste it into `src/firebaseConfig.ts`:

   ```ts
   export const firebaseConfig: FirebaseOptions | null = {
     apiKey: '...',
     authDomain: '...',
     projectId: '...',
     appId: '...',
     // plus storageBucket / messagingSenderId if the console shows them
   };
   ```

   These values identify the project; they are not secrets. Access is protected by the
   Firestore rules and the authorized-domain list. Commit and push to deploy.

Each signed-in person gets one document, `users/{uid}`, holding their book list. They can
delete their account and synced books from the Account sheet at any time.

## iPhone tip

Open the site in Safari -> Share -> Add to Home Screen. The camera (barcode scan) needs https.
