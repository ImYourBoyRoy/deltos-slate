# Setting up Google Drive sign-in

The code for Google Drive is finished, but Google lets an app sign people in
only after its owner has registered it. Until then **Google Drive** does not
appear under **Settings > Backup and sync**. This takes one person with a Google
account about half an hour, plus Google's review.

The app asks for one permission, `drive.file`: it sees only files it made
itself. Google counts that as non-sensitive, so there is no paid security
review. Check this against Google's current rules before you publish.

## 1. Register the app (once)

In the [Google Cloud console](https://console.cloud.google.com/):

1. Create a project, for example "Deltos Slate".
2. **APIs & Services > Library:** enable the **Google Drive API**.
3. **Google Auth Platform > Branding:** name, logo, support address, home page
   and privacy policy. The last two must be on a domain you have verified.
4. **Audience:** choose **External**, then **Publish app**. While it is in
   "Testing", only listed test users can sign in, and they are signed out after
   seven days.
5. **Data access:** add `https://www.googleapis.com/auth/drive.file` and nothing
   else.

## 2. Create the clients

All of them in the same project, so that a computer and a phone see the same
files.

- **Desktop app.** Gives a client ID and a "client secret". Google says that the
  secret of a desktop program is not confidential, but keep it out of Git.
- **Android**, package name `com.deltos.slate`, one client for each signing key:
  the SHA-1 of the key you test with, of the upload key, and of the **Play app
  signing** key (Play Console > App integrity). Without the last one, sign-in
  fails in the version people get from the store.

      keytool -list -v -keystore <your keystore>

## 3. Build with it

Set these when building. A release needs them as secrets in the CI, passed to
the build steps in `.github/workflows/release.yml`.

| Variable | For |
|---|---|
| `SLATE_GOOGLE_DESKTOP_ID` | Windows, macOS and Linux |
| `SLATE_GOOGLE_DESKTOP_SECRET` | Windows, macOS and Linux |
| `SLATE_GOOGLE_ANDROID=1` | Android; the IDs are not needed in the app |

## 4. Try it

Not done yet, because there is no registration: everything up to Google's own
sign-in page was tested against a stand-in for Google Drive.

1. Sign in, start a backup and check the folder **Deltos Slate** in Drive.
2. The same account on a second device, with **Keep in sync**.
3. Close the app on the phone and look again after an hour or two.
4. Remove the app under *Google Account > Third-party connections*. The next run
   has to ask for a new sign-in.

## How it works

- Computer: the person's browser, PKCE and a one-time address on `127.0.0.1`.
  The lasting token goes into the system's password store.
- Android: Google Play services shows the window and keeps the sign-in. The app
  stores no token. A phone without Google Play cannot use this.
- iPhone: not written. It needs an iOS client and `ASWebAuthenticationSession`.
- Removing a place deletes the token from this device only. Taking the permission
  back at Google would sign out the person's other devices, too.
