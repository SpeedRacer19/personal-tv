# Listing Personal TV in Unraid Community Apps

Everything Community Apps (CA) reads is already in this repo:

| File | What it is |
| --- | --- |
| [`ca_profile.xml`](../ca_profile.xml) | The repository profile CA shows (required, must be in the repo root) |
| [`unraid/personal-tv-ai-host.xml`](../unraid/personal-tv-ai-host.xml) | Template for the lite image (`:latest`) |
| [`unraid/personal-tv-ai-host-aio.xml`](../unraid/personal-tv-ai-host-aio.xml) | Template for the all-in-one image (`:aio`, Kokoro built in) |
| [`unraid/icon.png`](../unraid/icon.png) | 512×512 app icon |
| [`LICENSE`](../LICENSE) | MIT, which CA requires to be an OSI-approved license in the repo root |

The templates use the `bridge` network, no personal defaults, and only ask for the port and the clips folder up front. Everything else is under "Show more settings" or, better, in the app's setup wizard.

## Steps (need the repo owner)

1. **Make the repository public.** CA only lists public repositories, and the template's `TemplateURL` and `Icon` point at `raw.githubusercontent.com/SpeedRacer19/personal-tv/main/...`, which only work once it's public. (GitHub → Settings → General → Danger Zone → Change visibility.) Check nothing private is in the history first. If you'd rather keep this repo private, create a small public repo (say `personal-tv-unraid`) with `ca_profile.xml`, `LICENSE`, `icon.png` and the two templates, and change the `TemplateURL` and `Icon` URLs to point there.
2. **Make sure both images are public**: GitHub → Packages → `personal-tv-ai-host` → Package settings → Change visibility → Public. (Already done for this package.)
3. **Optional but recommended: a support thread.** Post in the Unraid forums' *Docker Containers* section, then add its URL as `<Forum>` in `ca_profile.xml` and as `<Support>` in both templates (they point at GitHub issues today).
4. **Submit** at <https://ca.unraid.net/submit/new>: sign in, enter the repository URL, then run **Validate** and **Scan**. Fix anything it flags and run them again after each change. Moderators review new repositories; once accepted, the apps appear in CA within a few hours of each sync.
5. **After it's listed**, changes to the templates in `main` reach CA automatically on its next sync. Users get new images through Unraid's normal "update ready" check.

Field reference: <https://ca.unraid.net/submit/help/xml-field-reference>. Profile format: <https://ca.unraid.net/submit/help/repository-info-xml>.
