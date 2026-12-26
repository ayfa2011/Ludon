import { readFileSync } from 'node:fs';

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const firebase = readJson('firebase.json');
const app = readJson('firebase-applet-config.json');
const expectedDatabase = 'ai-studio-dinachari-d8d06c78-427c-41b3-a5e0-bb3c435fb676';

if (app.projectId !== 'probable-media-g53bd' ||
    app.firestoreDatabaseId !== expectedDatabase ||
    firebase.firestore?.database !== expectedDatabase ||
    firebase.firestore?.rules !== 'firestore.rules') {
  throw new Error('Firebase project, database or rules configuration changed. Review before deploying.');
}
for (const path of ['firestore.rules', 'tests/firestore.rules.test.ts']) {
  if (!readFileSync(path, 'utf8').trim()) throw new Error(`${path} is empty`);
}
console.log('Firebase project configuration verified.');
