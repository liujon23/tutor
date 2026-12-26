# First-time setup

Start-to-finish guide for standing up the tutor on your own machine and (optionally)
reaching it from your phone. Assumes no command-line comfort: if you've never
used a terminal, take [the easy way](#the-easy-way-let-claude-set-it-up) and let
Claude do the typing. The fuller ops reference is **APP.md**.

## Which Claude plan?

Everything here (app lessons, course design, terminal lessons) runs on
**Claude Code**, so you need a plan that includes it.

- **Free: doesn't work.** The free plan doesn't include Claude Code.
- **Pro or Max: everything works.**
- **No subscription: an API key** from the [Anthropic Console](https://console.anthropic.com/),
  billed per use instead of monthly.

Lessons run on *your* account; nothing is shared with anyone else.

## The easy way: let Claude set it up

Claude can do almost all of this for you through the **Code** tab of the Claude
desktop app (included with Pro and Max).

1. Install the Claude desktop app from [claude.com/download](https://claude.com/download)
   and sign in.
2. Make an empty folder with a short path, for example `Documents\Claude` on
   Windows or `Documents/Claude` on a Mac.
3. Open the **Code** tab, choose that folder, and send:

   > Set up the tutor app from https://github.com/liujon23/tutor in this folder,
   > following its SETUP.md. I'm not technical: explain each step in plain
   > words, and stop and tell me exactly what to click or type whenever
   > something needs me.

Claude installs what's missing, downloads the tutor, builds it, and starts it.
A few steps are yours, because they need you personally:

- **Approving installers.** Windows asks "Do you want to allow this app to make
  changes?"; a Mac asks for your password.
- **Your token** ([Step 2](#step-2--auth)). It signs in through your browser, and
  it's a key to your subscription, so run those two commands yourself and don't
  paste the token into the chat.
- **Phone access, if you want it** ([Step 5](#step-5--reach-it-from-your-phone-optional)).
  It needs a free Tailscale account and a computer that stays on while you study.
  You make the account, sign in on both devices, and tap *Add to Home Screen*.

Afterwards, whenever you want Claude to design a course with you, open the new
**`tutor`** folder itself in the Code tab (not the folder above it). That's
where Claude finds the tutor's course-design instructions.

## For the agent doing the setup

If you're an AI agent setting this up for someone, this is the whole job. The
steps below have the detail.

1. **Check the tools:** `node --version` (20.19+ or 22.12+), `git --version`,
   `claude --version`. Install what's missing (Step 0), then use a new shell.
2. **Check git's identity:** `git config user.name` and `git config user.email`.
   If either is empty, ask the person what to use. Don't invent one.
3. **Clone and build:** `git clone https://github.com/liujon23/tutor`, then
   `npm run setup` inside it. It asks nothing and is safe to re-run.
4. **Hand over the token step.** The person runs `claude setup-token` and
   `npm run set-token` in their own terminal, in the `tutor` folder. Both are
   interactive, and the token is a key to their subscription: don't run them
   yourself, ask for the token in chat, or read `.env`.
5. **Verify:** `npm run validate` should report three `OK` lines, and
   `npm run echo-test` should end in `echo test PASSED` (it sends one short
   message on their plan).
6. **Start it:** `npm run serve` runs until stopped, so run it in the background.
   `http://127.0.0.1:4321/api/status` returns JSON once it's up.
7. **Ask about phone access.** Don't skip this or decide for them. Tell the person
   that the tutor can also run on their phone, that it needs a Tailscale account
   (free for personal use) and the Tailscale app on both devices, and that it only
   works while this computer is on, awake and running the tutor. Then ask if they
   want it. If yes, guide them through
   [Step 5](#step-5--reach-it-from-your-phone-optional) one part at a time: they
   make the account, sign in on each device and approve links; you can run the
   commands. If no, tell them they can add it later.
8. **Hand over day-to-day running.** Stop your server, then have the person start
   their own with the [launcher](#keeping-it-running).

Things to know:

- On Windows PowerShell, if `npm` fails because "running scripts is disabled on
  this system", call `npm.cmd` instead of changing the execution policy.
- Learning data is in `my-data/`, its own git repository. Don't commit it to this
  one. To keep it elsewhere: `npm run init-data -- --dir <path> --yes`.
- For phone access, use `tailscale serve`, never `tailscale funnel`: the app has no
  login, and funnel would put it on the public internet.
- To design a course, start a new session in the `tutor` folder itself, so the
  skills in `.claude/skills/` load.

## Step 0 — Install the basics

Skip anything you already have. (Claude does this part for you on the easy way.)

- **A terminal** is the window you type commands into. Windows: press Start and
  type *PowerShell*. Mac: press ⌘-Space and type *Terminal*. After installing
  anything below, **close the terminal and open a new one** so it notices.
- **Node.js** (which includes `npm`): the **LTS** installer from
  [nodejs.org](https://nodejs.org/), with every default. The setup script checks
  the version and tells you if yours is too old.
- **Git**: Windows, the installer from [git-scm.com](https://git-scm.com/downloads/win),
  with every default. Mac: run `xcode-select --install` and accept.
  Then tell git who you are, once, or your lessons won't be committed. The name
  and email only label your own lesson history:

  ```bash
  git config --global user.name "Your Name"
  git config --global user.email "you@example.com"
  ```

- **Claude Code's command-line tool**, which `claude setup-token` needs (the
  desktop app alone may not add it). Windows, in PowerShell:

  ```powershell
  irm https://claude.ai/install.ps1 | iex
  ```

  Mac, in Terminal:

  ```bash
  curl -fsSL https://claude.ai/install.sh | bash
  ```

- **Only if you want the tutor on your phone:** a Tailscale account and app.
  [Step 5](#step-5--reach-it-from-your-phone-optional) covers it; you can do it
  later.

## Step 1 — Install and build

```bash
git clone https://github.com/liujon23/tutor
cd tutor
npm run setup
```

This installs the app's parts, builds it, and creates your `my-data/` folder
from the starter courses (see [Where your data lives](#where-your-data-lives)).
It's safe to run again any time. Every command from here on runs **inside the
`tutor` folder**; if you open a new terminal, `cd` back into it first.

## Step 2 — Auth

The app needs a token that lets it use your Claude plan. Run these two
commands, one at a time:

```bash
claude setup-token
```

```bash
npm run set-token
```

The first signs you in through your browser and prints a long token starting
with `sk-ant-oat`. Copy all of it. The second asks you to paste it (nothing shows
on screen as you paste, on purpose), saves it to a file called `.env`, and
sends a one-line test message to check it works. If the test passes, you're done.

The token is a key to your whole subscription. It lives only in `.env` on this
machine: never in the app's pages, never committed (`.env` is gitignored).
It lasts **one year**; when lessons start failing with an auth error, redo this
step.

No subscription? Put an API key in `.env` instead: copy `.env.example` to
`.env`, delete the `#` in front of `ANTHROPIC_API_KEY=`, paste the key after the
`=`, and check it with `npm run echo-test`.

## Step 3 — Try the app on the PC

```bash
npm run serve
```

Open **http://127.0.0.1:4321**. You should see the select screen with the bundled
example course (three lanes: AI, Science & Technology Studies, modern art
history). Start a tight lesson and say hello.

> **Prefer the terminal?** Lessons can also run inside Claude Code with no
> server and no token — see **CLI.md**.

## Step 4 — Make the course yours

The example course is a real, working curriculum — feel free to just start it.
When you want your own subjects, open Claude Code in the `tutor` folder (in
the desktop app: the Code tab, with `tutor` as the folder) and say *"I want to
start learning X"*. The `course-setup` skill designs a lane with you: goals, a sweep of
what you already know, then a unit/topic skeleton with curated sources. Add your
name to the title of `my-data/data/profile.md` and the tutor will use it.

## Where your data lives

Everything the tutor remembers about you — three files under `data/` plus
archived transcripts — lives in **`my-data/`**, created for you on first setup
from the starter courses. It is *not* part of this code repo: `my-data/` is
gitignored here, so pulling code updates can never collide with your learning
history, and nothing personal can ride along if you ever send a pull request.

**Every lesson is one commit** in that folder, which `npm run setup` initializes
as its own little git repository. Your history becomes a readable log, and a bad
lesson's write-back can be undone with `git revert`. Nothing is committed on
your behalf — your first lesson is the first commit.

Two things you might want:

```bash
npm run init-data -- --dir ../my-study   # keep it somewhere else entirely
npm run init-data                        # turn on lesson history if you skipped it
```

Moving it takes your existing history with it and records the new path in
`.env`. For an off-site backup, add a **private** remote yourself and set
`TUTOR_GIT_PUSH=1` in `.env`; each lesson commit then pushes in the background.
Everything (app, CLI, skills) honors `TUTOR_DATA_DIR`.

> Prefer no version control at all? Skip the git step — lessons still save
> normally, you just lose rollback and the readable log.

## Step 5 — Reach it from your phone (optional)

Skip this if you'll only study on the computer. The tutor always runs on your
computer; your phone just connects to it. So phone access needs:

- **A computer that's on.** It has to be awake and running the tutor whenever you
  study on the phone. If it's off or asleep, the phone can't load the app.
- **A Tailscale account.** [Tailscale](https://tailscale.com/) is a separate service
  that privately connects your own devices, so the phone reaches your computer
  from anywhere, not just at home. It's free for personal use.
- **The Tailscale app on both** the computer and the phone, signed in to that same
  account and connected.

**1. Set up the computer.** Install Tailscale from
[tailscale.com/download](https://tailscale.com/download), open it, and log in. The
first login creates your account, using an existing one such as Google.

**2. Set up the phone.** Install Tailscale from the App Store or Google Play, log in
with the **same account**, and allow the VPN connection it asks for. Keep it
connected whenever you use the tutor.

**3. Share the tutor with your devices.** In a new terminal on the computer, run this
**once**:

```bash
tailscale serve --bg 4321
```

It may print a link and wait, asking you to turn on Serve and HTTPS certificates.
Open the link and approve, and the command finishes on its own. The setting
survives restarts, so you won't need to run it again.

**4. Restart the tutor** with the launcher ([Keeping it running](#keeping-it-running)).
It looks up its Tailscale address when it starts, so a server that was already
running will refuse the phone.

**5. Open it on the phone.** On the computer, `tailscale serve status` prints the
address, which looks like `https://<your-pc-name>.<your-tailnet>.ts.net/`. Open it
in the phone's browser, then use **Add to Home Screen** to install it like an app.

The tutor itself only listens on your computer. Tailscale makes it reachable, and
only to your own devices.

> **`serve`, never `funnel`.** They're one word apart and they do opposite things:
> `tailscale serve` reaches your own devices, `tailscale funnel` publishes to the
> whole internet. The tutor has no login — anyone who reached a funnelled URL could
> read your transcripts and spend your Claude subscription. The server checks for
> this at startup and refuses to run if it finds a funnel on its port, but the
> habit is the real protection.

## Keeping it running

The app only works while its server is running on the PC, and the phone can
only reach it while the PC is **on and awake**. If you study from your phone,
set the PC not to sleep while plugged in (Windows: Settings → System → Power;
Mac: System Settings → Battery/Energy).

The simplest way to start it: double-click `restart-tutor.cmd` (Windows) /
`restart-tutor.command` (macOS) in the `tutor` folder, and leave that window
open while you study. Closing the window stops the app. A server Claude started
for you stops when that Claude session ends, so use the launcher day to day. It
also rebuilds the web app first (`npm run restart` does the same from a
terminal). To put it on your Desktop, see **DEVELOPING.md**.

## Updating to a new version

Close the server window, then in the `tutor` folder:

```bash
git pull
npm run setup
```

`git pull` downloads the new code; `npm run setup` installs anything new it needs
and rebuilds the app. Then start the server again. The launcher alone isn't
enough after an update, because it doesn't install new parts. Your lessons in
`my-data/` aren't touched.

## Troubleshooting

- **"node / npm / git / claude is not recognized" or "command not found"** —
  you just installed it, but the terminal was already open. Close it, open a new
  one, `cd` back into the `tutor` folder, and try again.
- **"running scripts is disabled on this system" (Windows)** — PowerShell is
  blocking npm's script. Type `npm.cmd` in place of `npm`, or use Command Prompt.
- **"web/dist not found"** — run `npm run setup` (or `npm run build:web`) first.
- **Auth error during a lesson** — redo Step 2 (`claude setup-token`, then
  `npm run set-token`), then restart the server.
- **`git pull` says local changes to `package-lock.json` "would be overwritten"** —
  setup used to modify that file. Run `git checkout package-lock.json`, then
  `git pull` again.
- **The wrap-up says "git commit failed"** — usually git doesn't know your name
  and email yet; run the two `git config` commands in
  [Step 0](#step-0--install-the-basics). The lesson itself is saved, and the next
  lesson's commit picks it up.
- **Saying "I want to start learning X" doesn't start a course design** — Claude
  Code has to be opened in the `tutor` folder itself, where the course-setup
  instructions live (`.claude/skills/`). Reopen it there and ask again.
- **Phone can't connect** — check in this order: the computer is on and awake; the
  tutor is running on it (`http://127.0.0.1:4321` opens there); Tailscale is
  connected on *both* devices with the same account; `tailscale serve status` on
  the computer lists port 4321.
- **"unrecognized Host"** — the server only answers to localhost and its own
  tailnet name (it logs the list as `hosts: …` at startup). If Tailscale was set up
  or connected after the tutor started, restart the tutor. If you reach it under
  some other name, add it: `TUTOR_ALLOWED_HOSTS=my-name.example` in `.env`.
- **Server refuses to start, complaining about a funnel** — run
  `tailscale funnel --https=443 off`, then `tailscale serve --bg 4321`.
- **"port already in use"** — another copy is running, or set `TUTOR_PORT=4322`
  (and point `tailscale serve` at the same port).
- **Clone fails on Windows with "Filename too long"** — the demo's artwork files
  have long content-hash names, so a deeply nested folder can exceed the legacy
  260-character path limit. Either clone somewhere shorter (`C:\dev\tutor`) or
  run `git config --global core.longpaths true` and clone again.
