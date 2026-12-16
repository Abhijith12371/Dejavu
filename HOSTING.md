# Put DejaVu online at dejavu.abhijith71.dev

These steps put DejaVu on the internet so the VS Code extension and the website work from anywhere. Your portfolio at abhijith71.dev is not touched.

You only need to do the parts that involve your accounts. Your API keys are typed into Render and never go into the code.

## 1. Code on GitHub

Render builds the server from a GitHub repository. The `.env` file with your keys is never uploaded (it is in `.gitignore`).

## 2. Create the server on Render (free)

1. Go to https://render.com and sign up with your GitHub account.
2. Click **New → Blueprint** and pick the DejaVu repository. Render reads `render.yaml` and sets everything up.
3. Render asks for two secret values. Paste them from your `.env` file:
   - `HINDSIGHT_API_KEY`
   - `LLM_API_KEY` (your DeepSeek key)
4. Click **Apply**. The first build takes about 5 minutes. When it says **Live**, open the `https://dejavu-xxxx.onrender.com` link it shows. You should see the DejaVu homepage.

Render creates a random **access token** for you (`DEJAVU_API_TOKEN`). Find it under **Environment** on the service page. Anyone who uses your server needs this token. Give it only to people you trust, such as hackathon judges, because every request uses your DeepSeek and Hindsight credits.

## 3. Use your own domain

1. In Render, open the service → **Settings → Custom Domains → Add**, and type `dejavu.abhijith71.dev`.
2. Render shows a **CNAME** target like `dejavu-xxxx.onrender.com`.
3. In **Hostinger → Domains → abhijith71.dev → DNS / Nameservers → Add record**:
   - Type: `CNAME`
   - Name: `dejavu`
   - Points to / Target: the Render target from step 2
   - Leave the other records alone.
4. Back in Render, click **Verify**. HTTPS is set up automatically, usually within 5–30 minutes.

## 4. Point the VS Code extension at it

1. In VS Code settings, search **DejaVu** and set **Server Url** to `https://dejavu.abhijith71.dev`.
2. Run **DejaVu: Set Access Token** from the Command Palette and paste the token.

An online server can only read repositories that are on GitHub (it can't see folders on your computer). The extension sends the repository's GitHub link automatically.

## 5. Private GitHub repositories (optional)

The server reads public repositories with no setup. To also read private ones:

1. On GitHub, open **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Under **Repository access**, choose **Only select repositories** and pick the private repos DejaVu should read.
3. Under **Permissions → Repository permissions**, set **Contents** to **Read-only**. Leave everything else at No access.
4. Generate it and copy it.
5. On Render, open your service → **Environment**, add `DEJAVU_GITHUB_TOKEN` with that token, and save. Render restarts the server.

The token is sent only to github.com, only while reading. It is never saved in the clones, the state files or the logs.
Anyone who has your `DEJAVU_API_TOKEN` can connect any repository this GitHub token can read, so give both only to people you trust.

## Good to know (free plan)

- After 15 minutes without visitors the server sleeps. The next visit wakes it in about a minute.
- When it restarts it forgets which repositories are connected (just connect again). Everything it learned stays in Hindsight memory.
- The Starter plan ($7/month) removes both limits.
