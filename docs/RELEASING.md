# Releasing

1. `npm version minor` (or `patch`, `major`). It changes `package.json` and makes the tag.
2. `git push --follow-tags`. The *Installers* workflow builds for Windows, macOS and Linux, tries each build, and puts them in
   a **draft** release.
3. Read the draft on GitHub, edit its notes and publish it. Only then do installed copies find it: on **Check now**, or within
   six hours where looking by itself is turned on (it's off by default).

Keep the `latest*.yml` and `.blockmap` files in the release: the app reads them to update. To take a version back, publish a
higher one; the app never goes back to a lower number.

`npm run dist` builds for the system it runs on. The workflow also runs on pull requests that touch packaging; those builds are
under the run's *Artifacts*.

## Signing

Releases work unsigned, with a warning at the first start, except that a Mac app can't update itself. Add these as repository
secrets (Settings → Secrets and variables → Actions) and the next release is signed:

| Secret | What it is |
| --- | --- |
| `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD` | A *Developer ID Application* certificate as a base64 `.p12`, and its password. Needs the Apple Developer Program. |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | For Apple's notarization, without which macOS still warns. |
| `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` | A code signing certificate as a base64 `.pfx`, and its password. |

- Once a signed Mac version is out, everybody on an unsigned one downloads it by hand one last time.
- After a signed Windows release, keep signing with the same publisher name: the app refuses an update from another.
- Certificate authorities now keep most new Windows keys on hardware or in a cloud service, which gives no `.pfx`.
  electron-builder signs with Azure's service through `win.azureSignOptions` instead.
