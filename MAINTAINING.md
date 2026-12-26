# Maintaining Ludo Link

1. In AI Studio, open Settings → GitHub and pull available changes before editing.
2. Make the intended change. Avoid modifying `firestore.rules`, `firebase.json`,
   `firebase-applet-config.json`, or the deployment workflow unless necessary.
3. Push to GitHub and inspect the changed files and the Actions run. If working
   on a branch, use a pull request to review changes before merging.
4. GitHub Pages deployment waits for TypeScript, game tests, Firestore emulator
   rules tests and the Firebase configuration check. A failed check blocks the
   new Pages deployment. It does not undo a push to the repository.
5. Firestore rules are deployed separately. Deploy only reviewed, tested rules
   to the named database with `firebase deploy --only firestore:rules --project probable-media-g53bd`.
   Verify the release and test room creation and gameplay afterward.

The branch `backup/ludo-sync-926560d` preserves the sync fix at commit
`926560d`. Git history can also be used to recover individual files.
