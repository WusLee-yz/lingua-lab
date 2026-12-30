# Lingua Lab

**English** · [简体中文](README.zh-CN.md) · [Set up with a coding assistant](#set-up-with-a-coding-assistant) · [Manual installation](#manual-installation) · [Create your account](#create-your-account) · [Import your own material](#import-your-own-material)

Lingua Lab is a language learning website you can run on your own computer. Turn articles, videos and podcasts you enjoy into lessons. Listen and type one sentence at a time, look up unfamiliar words and review them in the sentences where you found them.

**Want to try a lesson first?** Choose English to try both reading and listening. The examples come with Lingua Lab and work without an AI key.

![Today shows a reading lesson on the left and a listening lesson with audio on the right](docs/images/today.png)

## Set up with a coding assistant

On GitHub, use the copy button at the top right of the box below. Paste the whole prompt into a coding assistant that can run commands on your computer, such as Codex, Antigravity or DeepSeek Harness. The assistant sets up the site. You choose your password in your browser.

**Once you paste the prompt, follow along in the chat.** The assistant will send a setup link, wait for you to create your account, walk you through a lesson and leave you with instructions for your computer.

```text
Please help me set up Lingua Lab as a private language learning website on this computer. Guide me in English.
The project is at https://github.com/WusLee-yz/lingua-lab

Check for an existing installation and data first. Reuse them and preserve my lessons and settings.
If the project is missing, clone it. Read the project README and AGENT_SETUP.md.
In one message, ask which language I want to learn, my current level, which language to use for explanations and what to call the site.
Also ask which YouTubers I want to follow (channel links or @handles) and how often to check each channel for new videos, for example every 6 hours. Let me skip subscriptions.
Prefer running directly on my computer. Docker is optional. Start with the built-in lessons. Leave paid services and external imports off for now.
Keep the website local to this computer and require sign-in to read lessons. Start the site and check the homepage, database and background worker.

Walk me through the README from “Create your account” through “More help” in this chat so I can follow along without reopening the documentation.
1. Send the actual setup link. Show me how to find the setup token privately on my computer, confirm the languages and select the example lessons. Wait for me to create my account in the browser. If I already have an account, help me sign in.
2. Once I sign in, check which lesson I can open and guide me through a dictation or reading exercise. Show me how to shadow a speaker, retell a passage, save words and review them. If there are no examples, explain how to add my first lesson.
3. Show me where to configure AI for lessons, import material, subscribe to channels and check jobs. If I chose channels, explain which videos the first check might import and whether I could be charged. Wait for my confirmation before enabling automatic lessons at each channel’s chosen interval. Avoid duplicate subscriptions.
4. Leave me a short guide in the chat with links to the homepage and Studio, how to start and stop the site, where my data lives, how to back it up and how to invite others. Explain what happens on this computer when I close the browser, terminal or assistant, or put the computer to sleep. Use plain language that a complete beginner can understand.
Keep passwords, tokens and keys on this computer. Never put them in the chat.
```

Prefer to set it up yourself? Follow the [manual installation](#manual-installation) steps, then come back here to create your account.

## Create your account

Once the site is running, both setup methods lead here. If you already have an account, just sign in.

- **With a coding assistant**, open the link it sent you and follow its instructions to find the setup token on your computer. Keep using the addresses and folder paths it gave you.
- **With a manual installation**, open the [setup page](http://127.0.0.1:8080/login?mode=setup) and use the token you just saw in your terminal.

You only need the setup token once. Anyone who can reach the setup page and has the token can create the owner account. Keep it private and out of screenshots.

Check the site title and languages. This example uses Chinese explanations for an English learner. If you already chose your languages, keep those settings.

| Setting | What to choose for this example |
| --- | --- |
| Target language | English, for a short article and a 19-second recording |
| Native language | Chinese, for translations and explanations in Chinese |
| Add example lessons automatically | Leave this checked |
| Setup token | Paste it into the setup page. Keep it out of the chat |

Choose a username and a password of at least eight characters, then create the owner account. If you used a coding assistant, go back to the chat and say **“I’ve created my account.”** The assistant can now walk you through your first lesson.

## Try dictation

The listening example is available in English. If you’re learning another language, open a reading lesson from **Today** and skip to the next section.

From **Today**, open *Ten Quiet Minutes* and choose **Dictate**. Listen to the first sentence, type what you heard and select **Check answer**. In the example below, the learner wrote *minute* instead of *minutes* and missed *reading*.

![The correction highlights the missing plural ending and the omitted word in red](docs/images/listening.png)

In the text box, press `Ctrl+Enter` to replay the sentence or `Enter` to check your answer. For speaking practice, use **Shadow** to repeat after the speaker, then **Retell** to say it in your own words using just the keywords.

## Save new words as you read

Open *How Pocket Forests Cool City Blocks* and select an underlined word to see its meaning. Save it to **Vocabulary** to review it later in the original sentence. Rate how hard it was to remember, and Lingua Lab will schedule your next review. In **Grammar**, you can fill in the blanks in sentences from past lessons.

![A reading lesson with translations, vocabulary and grammar notes](docs/images/reading.png)

- Reading examples are available in English, German, Japanese, French and Spanish. The English listening example uses synthetic narration. You can also [add another language](SELF_HOSTING.md#language-profiles-and-study-aids).
- Menus and explanations for example lessons are available in Chinese, English, Japanese, French, Spanish and German. Changing the interface language leaves existing translations as they are.
- **No examples in sight?** Sign in as the owner, go to **Studio → Jobs → Example lessons**, choose a language and select **Add examples**.

## Import your own material

**Why configure AI if an assistant already set up the site?** You can study the built-in examples right away. Lingua Lab doesn’t automatically use your coding assistant’s model. You only need to configure a model when you want to turn your own material into lessons.

Open the Studio link your assistant gave you or the [default local Studio page](http://127.0.0.1:8080/studio). Select **Configure AI**, choose a provider, enter the model and save. **If the import button shows a lock, complete this step first.** A cloud provider receives the material it processes and may charge for usage.

For a first import, go to **Import → Text** and paste a short passage you wrote in the language you’re learning. Check the target and native languages, then select **Queue Import Job**. Open **Jobs** to follow its progress and open the finished lesson.

| What you have | Where to start |
| --- | --- |
| A web article or a passage | Enter the URL under **Web** or paste the passage under **Text** |
| A YouTube video | Check for captions first. You can also supply SRT or VTT subtitles |
| An audio file or a podcast | Choose **Audio** or **Podcast**. Without a transcript, [set up speech recognition](SELF_HOSTING.md#6-asr-speech-to-text-recipes) |
| A channel or publication you follow | Add a YouTube channel or RSS feed under **Sources** |

![Studio shows the import options and job queue](docs/images/studio.png)

## Turn new YouTube videos into listening lessons automatically

**Already picked channels during setup?** Check your channels and their schedules under **Studio → Sources**. If the assistant enabled them, go straight to **Jobs** to find your new lessons.

To add a channel yourself, configure AI in **Studio** first. Suppose you want to check every six hours and use only videos up to 15 minutes long.

1. Open **Studio → Sources** and choose **YouTube · Channel / Playlist**. Give the source a name and paste the channel link or `@handle`.
2. Choose the target language, native language and level. Enter `6` for **Check Interval (hrs)** and `900` for **Max Duration (sec)**. Select **Add Subscription**. Each channel can have its own schedule.
3. Select **Run now** to try it right away. Open **Jobs** to follow progress and find new lessons. To pause automatic checks, select **Disable** next to the channel.

Each check looks at the five most recent videos and selects up to three it hasn’t processed for that subscription. The first check may include videos published before you subscribed. If a video has no usable captions, you’ll need to [set up speech recognition](SELF_HOSTING.md#6-asr-speech-to-text-recipes).

### Will I still get new lessons if I close the browser?

**Yes, as long as Lingua Lab is running.** You use the browser to study. Lingua Lab checks channels and creates lessons in the background.

- **If a coding assistant started the site**, check the instructions it left you. If it used a temporary terminal, quitting the assistant may also stop the site.
- **If you started the site directly in a terminal**, you can close the browser. Keep that terminal window open. Closing it or pressing `Ctrl+C` stops the site.
- **If you used Docker**, you can close both the browser and terminal. Keep Docker and its `lingualab` container running.

**Can I turn off my computer?** If it hosts the site, you can turn off the screen. Automatic checks pause while the computer is asleep or off. They resume once the computer is online and Lingua Lab is running again.

If another computer, such as a server or NAS, keeps the site running, you can turn off your own computer and still get new lessons.

## Will I keep my progress if I stop the site?

**Yes.** If you used a coding assistant, save the homepage link, startup instructions and data location it gave you. Start the site the same way next time, using the same data folder or volume, to pick up where you left off. Before changing computers, follow the assistant’s instructions to stop the site and back up your data.

For a manual installation, follow the steps for the method you chose.

- **Running directly on your computer** — Press `Ctrl+C` in the terminal that started the site. Next time, open the project folder in a terminal and run `uv run --project server --frozen lingualab-server`. Lessons and progress live in the project’s `data/` folder. Stop the site and back up that entire folder before changing computers.
- **Running with Docker** — In the project folder, run `docker compose stop` to pause the site and `docker compose start` to resume. Docker stores your data in the `lingualab_data` volume. **Never use `docker compose down -v` to stop the site. It deletes the data volume.** Make a [full backup](SELF_HOSTING.md#full-backup) before changing computers.

The two methods store data in different places. Migrate your data before switching methods. A JSON export alone cannot restore the whole site.

By default, a new site is only accessible on your computer and requires sign-in. Invited learners share lessons. Each person has their own progress, vocabulary and grammar records.

## More help

- [Guided setup with a coding assistant](AGENT_SETUP.md) · [Server or NAS deployment](SELF_HOSTING.md) · [Inviting study partners](SELF_HOSTING.md#8-multi-user--small-circle-invite-workflow)
- [Choosing an AI provider](SELF_HOSTING.md#5-llm-providers) · [Troubleshooting](SELF_HOSTING.md#10-troubleshooting--security-notes)
- [Local development and tests](CONTRIBUTING.md) · [Lesson data format](SCHEMA.md) · [MIT license](LICENSE)

The example lessons are original. Before importing or sharing other material, make sure you have the right to use it and follow the source platform’s terms.

## Manual installation

**Docker is optional.** Choose either a direct installation or Docker. If an earlier version stored your lessons in `./data`, read the [migration instructions](SELF_HOSTING.md#migrating-from-a-host-directory) before switching to Docker.

### 1. Download the project

Install Git, open a terminal and run these commands. If you already have the project, open its folder instead.

```sh
git clone https://github.com/WusLee-yz/lingua-lab.git
cd lingua-lab
```

### 2. Choose how to start the site

**Option A · Run directly on your computer**

This works on macOS, Linux and Windows with WSL. You’ll need Node.js 24 or later with npm, Python 3.13 or later, and uv. Install FFmpeg if you plan to work with audio.

```sh
npm ci
npm run build
uv run --project server --frozen lingualab-server
```

Leave this terminal running. Open a second terminal in the same `lingua-lab` folder and run this command to see your setup token.

```sh
cat data/.setup_token
```

**Option B · Run with Docker**

If Docker is installed and running with Docker Compose 2.24 or later, skip Option A and run these commands in the project folder.

```sh
docker compose up -d --build --wait
docker compose exec -T lingualab cat /data/.setup_token
```

Once the site is running, return to [Create your account](#create-your-account). On future visits, open the [homepage](http://127.0.0.1:8080/) to continue learning.
