# App Store releases

The `iOS release` workflow defaults to public App Store submission:

```sh
gh workflow run ios.yml --repo asiusai/app --ref release
```

Builds run on GitHub-hosted macOS. The validation workflow checks Swift tests and simulator compilation separately.
Release CI signs, uploads, waits for Apple processing, and submits the exact build for review.
Apple releases approved versions automatically. Review acceptance and public availability are separate states.

Use `distribution=testflight` for beta uploads or `distribution=build-only` for signed artifacts without uploading.
Public versions advance automatically unless `version_name` is supplied. An active review blocks another release.
Update `release-notes.txt` or provide `release_notes` with the changes users should see.

The published listing and screenshots transfer to new versions. Existing price and territory settings remain in App Store Connect.
France remains excluded. Additional localizations require localized release notes before submission automation can support them.

To check status or resume a processed build without uploading again:

```sh
gh workflow run app-store.yml --repo asiusai/app --ref release -f action=status
gh workflow run app-store.yml --repo asiusai/app --ref release \
  -f action=submit -f version_name=VERSION -f build_number=BUILD
```

Resuming the same submitted or released build performs no writes.
Conflicting builds and unrelated review items require inspection in App Store Connect.
