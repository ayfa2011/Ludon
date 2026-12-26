# Ludo Link

Multiplayer Ludo built with React, TypeScript, Vite, and Firebase Firestore (named database configured in `firebase-applet-config.json` and `firebase.json`).

## Prerequisites

- **Node.js 22+** and **npm**
- **Java 21+ (JDK)** — required by the Firebase Firestore Emulator when running `npm run test:rules`
- **Firebase CLI** (`firebase-tools`) — optional globally; `npm run test:rules` uses your local `firebase` binary if installed and otherwise falls back to `npx --yes -p firebase-tools`

## Local Verification & Testing

1. **Install dependencies**

   ```bash
   npm ci
   ```

2. **Typecheck & Lint Security Rules**

   ```bash
   npm run lint
   npx eslint firestore.rules
   ```

3. **Run Game Engine & Phase 2 Unit Tests**

   ```bash
   npm test
   ```

4. **Run Firestore Security Rules Tests (Emulator)**

   Ensure Java (`java -version`) is available on your `PATH`, then run:

   ```bash
   npm run test:rules
   ```

5. **Build Production Bundle**

   ```bash
   npm run build
   ```

## Security Architecture Note

Firestore Security Rules enforce strict dice-to-token step arithmetic, Home Gate progression, safe-square and capture position geometry, deterministic turn order, and state-machine (`awaitingMove`, `diceValue`, `placements`, `roundState`) transitions. However, because dice rolls originate from the turn owner's client in a serverless Firestore-only architecture, full RNG dice fairness and authoritative server-side move execution would require moving roll and move commits to a trusted backend (such as Cloud Functions or an Express server).
