# Zero-Dollar (`$0.00`) Gas City + Tutor + FreeRouter Setup Guide

*No credit card, no paid AI subscriptions, and no config-file editing required.*

---

## Step 0 — Optional 2-Minute Browser Tour (Before Installing Anything)

1. Open **<https://gas-city-tutor.ralph-behnke91.workers.dev>** in your web browser.
2. Click **Lesson 01** to see how Gas City works (a **Mayor** agent coordinating worker agents across your projects), and click **Terminal Sandbox** to try commands right in your browser first.

---

## Step 1 — Open a Terminal

* **Windows 10 / 11:** Open **PowerShell**, run `wsl --install`, restart if asked, then open **Ubuntu** from your Start menu.
* **Mac:** Open the **Terminal** app (press `Cmd + Space`, type `Terminal`, press Enter).
* **Linux:** Open your **Terminal** app.

---

## Step 2 — Install Gas City & Set Your Name/Email

1. If you don't already have **Homebrew** (`brew`), paste this line and press **Enter**:

   ```bash
   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
   ```

   *(If Homebrew prints 2 lines at the end saying "Run these commands in your terminal to add Homebrew to your PATH", copy and run those 2 lines.)*

2. Install **Gas City** and **Node.js** in one command:

   ```bash
   brew install gascity node
   ```

   *(Tip for Mac/Zsh users: if typing `gc version` opens Git instead of printing a Gas City version number, run `unalias gc` first.)*

3. Tell Git and Gas City's database (Dolt) your name and email (replace with yours):

   ```bash
   git config --global user.name "Your Name"
   git config --global user.email "you@example.com"
   dolt config --global --add user.name "Your Name"
   dolt config --global --add user.email "you@example.com"
   ```

---

## Step 3 — Create Your `$0.00` Gas City & Install Tutor + FreeRouter

Copy and paste these 4 lines:

```bash
gc init ~/gas-city --template gastown --no-start
cd ~/gas-city
gc import add https://github.com/behnker/Gas_City_Tutor --name tutor
gc import add https://github.com/behnker/gc-free-router --name freerouter
```

Now run the automatic `$0.00` setup and safety tune-up (no manual file editing needed):

```bash
gc freerouter setup-city --zero-budget
gc tutor govern --enable
```

**What just happened automatically:**

* Installed the free open-source coding CLI (`@kilocode/cli`).
* Configured every Gas City agent role to run **100% on `$0.00` free tiers** (all paid models are strictly blocked so you cannot be charged).
* Started your local **FreeRouter Live Cockpit** — open **<http://127.0.0.1:4010/>** in your web browser right now to see it live! *(OVHcloud's keyless free sandbox is already green and ready with zero keys.)*

---

## Step 4 — Add 2 Free API Keys (No Credit Card Needed — Unlocks High Speed)

While FreeRouter already works keyless, adding **Groq** and **Google AI Studio** takes 2 minutes (both are free with no credit card) and gives your agents huge daily speed and capacity:

1. **Add Groq (Fastest Free Coding Model — Does NOT Train on Your Data):**
   * Open <https://console.groq.com/keys> → sign in with Google or GitHub → click **Create API Key** → copy the key.
   * Back in your terminal (inside `~/gas-city`), run:

     ```bash
     gc freerouter add-key groq
     ```

   * Paste your key *(nothing will appear on screen while pasting — that hides your secret!)* and press **Enter**.

2. **Add Google AI Studio (Free 1-Million-Token Gemini Flash):**
   * Open <https://aistudio.google.com/apikey> → sign in with Google → click **Create API key** → copy the key.
   * In your terminal, run:

     ```bash
     gc freerouter add-key google
     ```

   * Paste your key and press **Enter**.
   * *(Transparency note shown on your `http://127.0.0.1:4010/` dashboard: Google's unpaid free tier can log prompts to improve models, so FreeRouter marks it `Trains on Data: YES (Free Tier)` for open-source/learning projects, while keeping Groq & OVHcloud marked `NO (Zero-Train)` for private projects.)*

3. Check that your providers are green:

   ```bash
   gc freerouter status
   ```

   *(Refresh **<http://127.0.0.1:4010/>** in your browser — you'll see both green with live quota-reset countdown timers.)*

---

## Step 5 — Start Gas City & Talk to Your `$0` Mayor

1. Start your city and open the Mayor chat:

   ```bash
   cd ~/gas-city
   gc start
   gc session attach gastown.mayor
   ```

2. Try giving your Mayor a first test task, for example:
   > *"Onboard a new public project called demo-notes and build a clean single-page notes app with a smoke test."*

3. Watch **<http://127.0.0.1:4010/>** in your browser while it works — you will see:
   * **Live In-Flight Model Calls** streaming in real time,
   * **Audit History** showing which free model handled each job,
   * **Router Paid API Spend Today: `$0.0000`**.

---

## Handy Everyday Controls

* **Leave the Mayor screen (while keeping it running in background):** Press `Ctrl + B`, let go, then press `D`.
* **Scroll up inside a Gas City `tmux` terminal:** Press `Ctrl + B`, let go, then press `[` → use `PageUp` / `PageDown` / Arrow keys → press `q` to return to typing.
* **Reconnect to the Mayor screen anytime:** `cd ~/gas-city && gc session attach gastown.mayor`
* **Shut down all background agents when finished for the day:** `cd ~/gas-city && gc stop`
* **Open the Tutor locally from your terminal anytime:** `cd ~/gas-city && gc tutor serve --open`
