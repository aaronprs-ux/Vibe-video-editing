# YouTube Auto-Upload — One-Time Setup

This lets VibeCut post your rendered shorts straight to **your** YouTube channel.
You set this up **once**. It uses your own Google account (free), in "Testing" mode,
so no Google app-verification is needed.

> **Heads up — two limits to know:**
> - **~6 uploads per day.** YouTube's free API quota allows roughly 6 video uploads
>   per day. That's a hard Google limit.
> - **Re-connect about once a week.** In Testing mode Google expires the login every
>   ~7 days. When that happens, just click **Connect YouTube** again (10 seconds).

---

## Step 1 — Create a Google Cloud project (free)

1. Go to <https://console.cloud.google.com/projectcreate>
2. Name it anything (e.g. "VibeCut Uploads") → **Create**.

## Step 2 — Turn on the YouTube Data API

1. Go to <https://console.cloud.google.com/apis/library/youtube.googleapis.com>
2. Make sure your new project is selected (top bar) → click **Enable**.

## Step 3 — Set up the consent screen

1. Go to <https://console.cloud.google.com/apis/credentials/consent>
2. Choose **External** → **Create**.
3. Fill in App name (e.g. "VibeCut"), your email for the two email fields → **Save and Continue**.
4. **Scopes** page → just **Save and Continue** (we request scopes from the app).
5. **Test users** page → **Add Users** → add the Gmail address of the YouTube
   channel you'll post to → **Save and Continue**.
6. Leave it in **Testing** status (do NOT publish — testing needs no verification).

## Step 4 — Create OAuth credentials

1. Go to <https://console.cloud.google.com/apis/credentials>
2. **Create Credentials → OAuth client ID**.
3. Application type: **Web application**.
4. Under **Authorized redirect URIs**, click **Add URI** and paste exactly:
   ```
   http://localhost:3001/api/youtube/oauth-callback
   ```
5. **Create**. A box pops up with your **Client ID** and **Client Secret** — keep it open.

## Step 5 — Put the credentials into VibeCut

Open the file **`.env.local`** in your VibeCut folder and add these two lines
(paste your real values):

```
YOUTUBE_CLIENT_ID=your-client-id-here.apps.googleusercontent.com
YOUTUBE_CLIENT_SECRET=your-client-secret-here
```

Save the file, then restart VibeCut (close it and click START.sh again).

## Step 6 — Connect your channel in the app

1. In VibeCut, open the **YouTube** panel and click **Connect YouTube**.
2. A browser tab opens → sign in with the Gmail you added as a test user → **Allow**.
3. You'll see "✓ YouTube connected". Done.

(You'll see a Google "unverified app" warning during sign-in — that's expected for a
personal Testing-mode app. Click **Advanced → Go to VibeCut (unsafe)** to continue.
It's your own app, so it's safe.)

---

## Posting

After you **render and save** a short, a **Post to YouTube** button appears.
Click it, confirm the title/description, and it uploads as **Unlisted** by default
(so nothing goes public until you choose to). Change the privacy in the dialog if
you want Public or Private.
