# Zero-Dollar (`$0.00`) Gas City + Tutor + FreeRouter Setup Guide

*No credit card, no paid AI subscriptions, and no config-file editing required.*

---

## Step 0 — Optional 2-Minute Browser Tour (Before Installing Anything)

1. Open **<https://gas-city-tutor.ralph-behnke91.workers.dev>** in your web browser.
2. Click **Lesson 01** to see how Gas City works (a **Mayor** agent coordinating worker agents across your projects), and click **Terminal Sandbox** to try commands right in your browser first.

---

## Step 1 — Open the Right Terminal (Pick Windows, Mac, or Linux)

> **Why Windows and Mac differ here:** Gas City runs on Linux/Unix commands. **Macs** already have a Unix terminal built in (no Ubuntu needed). **Windows 10 / 11** uses an official built-in Microsoft feature (**WSL**) that adds a real **Ubuntu** terminal window right inside Windows.

---

### Option A — Windows 10 / 11 (Step-by-Step)

#### 1A. Check if Ubuntu is ALREADY installed on your PC
1. Press the **Windows key** on your keyboard (or click the **Start** button on your taskbar) and type **`Ubuntu`**.
2. Look under the **Apps** section of the Start menu:
   * **If you see an orange circle icon named `Ubuntu` (or `Ubuntu 24.04 LTS` / `Ubuntu 22.04 LTS`):** Click it. If a terminal window opens with a prompt ending in **`$`** (for example, `alex@PC:~$`), **Ubuntu is already installed — skip straight to Step 2!**
   * **Watch out:** If clicking "Ubuntu" opens a web browser search (Bing) or a Microsoft Store "Get" page instead of an installed app, **Ubuntu is not installed yet** — continue to **1B** below.
   * *(Optional quick check if you already have PowerShell open: run `wsl -l -v`. If `Ubuntu` is listed, just run `wsl -d Ubuntu` to enter it immediately.)*

#### 1B. If Ubuntu is NOT installed yet — Install it
1. Press the **Windows key** and type **`PowerShell`**.
2. **Important (Administrator mode required):** Do **not** normal-click it — **right-click `Windows PowerShell`** (or click **Run as administrator** in the Start menu panel), then click **Yes** on the Windows permission popup.
3. Paste this exact command and press **Enter**:

   ```powershell
   wsl --install -d Ubuntu
   ```

4. Wait for the download to reach `100%`. When it finishes and asks you to reboot, **restart your computer**.

#### 1C. After your PC restarts — Where to find & open Ubuntu
* Wait ~30 seconds after logging back into Windows — an **Ubuntu** setup window usually pops open automatically.
* **If nothing pops open automatically after restarting, use any of these 3 ways to open it:**
  1. **Start Menu:** Press the **Windows key**, type **`Ubuntu`**, and click the orange **`Ubuntu`** app icon.
  2. **Windows Terminal dropdown:** Open the **Terminal** app, click the small **`v` downward arrow** next to the `+` tab button at the top bar, and click **Ubuntu**.
  3. **From PowerShell:** Open normal **PowerShell** and run `wsl -d Ubuntu`. *(On some older Windows 10/11 machines, the pre-reboot command only turns on WSL itself — if PowerShell says Ubuntu is not installed yet, run `wsl --install -d Ubuntu` once more; it will install Ubuntu in ~60 seconds with no second reboot.)*

#### 1D. First-Time Ubuntu Username & "Invisible" Password
1. The very first time Ubuntu opens, it asks: `Enter new UNIX username:` → type a simple lowercase name with no spaces (for example, `alex`) and press **Enter**.
2. Next it asks: `New password:` → type a password you'll remember and press **Enter**, then type it again to confirm.
   * **Don't panic when nothing appears on screen!** Linux hides password typing completely (no dots or `*` stars). Just type your password and press **Enter**.

#### 1E. Quick Check — Confirm You Are Inside Ubuntu Before Step 2
Look at the text to the left of your typing cursor:
* **If it starts with `PS C:\...>` or `C:\...>`:** You are still in Windows PowerShell (`brew` and `gc` will **not** work here). Type **`wsl`** and press **Enter** to switch into Ubuntu.
* **If it ends with `$` (for example, `alex@DESKTOP-123:~$`):** You are inside **Ubuntu**! Keep this window open for **Steps 2–5**.

---

### Option B — Mac (macOS)

*(You do **not** need WSL or Ubuntu on a Mac.)*
1. Press **`Cmd (⌘) + Space`** on your keyboard to open Spotlight Search.
2. Type **`Terminal`** and press **Enter**.
3. A terminal window opens with a prompt ending in **`%`** or **`$`** (for example, `alex@MacBook ~ %`). Keep this window open for **Steps 2–5**.

---

### Option C — Linux

* Open your **Terminal** app (`Ctrl + Alt + T` on Ubuntu Desktop) and continue to **Step 2**.

---

## Step 2 — Install Gas City & Set Your Name/Email

1. **Windows (Ubuntu) users only** — install basic Linux build tools first (takes ~20 seconds; enter the Ubuntu password you created in Step 1D when asked):

   ```bash
   sudo apt-get update && sudo apt-get install -y build-essential procps curl file git
   ```

   *(Mac users: skip line 1 above — Homebrew automatically installs Apple's Command Line Tools if needed.)*

2. If you don't already have **Homebrew** (`brew`), paste this line and press **Enter**:

   ```bash
   /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
   ```

   **Right after Homebrew finishes**, activate `brew` in your terminal:
   * **On Windows (Ubuntu) or Linux**, run:

     ```bash
     echo 'eval "$(/home/linuxbrew/.linuxbrew/bin/brew shellenv)"' >> ~/.bashrc
     eval "$(/home/linuxbrew/.linuxbrew/bin/brew shellenv)"
     ```

   * **On Mac (Apple Silicon M1/M2/M3/M4)**, if `brew --version` says command not found, run:

     ```bash
     echo 'eval "$(/opt/homebrew/bin/brew shellenv)"' >> ~/.zprofile
     eval "$(/opt/homebrew/bin/brew shellenv)"
     ```

3. Install **Gas City** and **Node.js** in one command:

   ```bash
   brew install gascity node
   ```

   *(Tip for Mac/Zsh users: if typing `gc version` opens Git instead of printing a Gas City version number, run `unalias gc` first.)*

4. Tell Git and Gas City's database (Dolt) your name and email (replace with yours):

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
