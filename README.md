<h1 align="center">📬 Cloudflare IMAP MCP</h1>

<p align="center">
  Give Claude, ChatGPT and other AI agents access to your email. It can read, organize and draft, but never send.
</p>

<div align="center">
  <img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue">
  <img alt="Runs on Cloudflare Workers" src="https://img.shields.io/badge/runs%20on-Cloudflare%20Workers-f38020">
  <img alt="Model Context Protocol server" src="https://img.shields.io/badge/MCP-remote%20server-black">
</div>

<div align="center">
  <sub>Created by <a href="https://github.com/michaeltroya">Michael Troya</a></sub>
</div>

<br/>

<p align="center">
  <a href="#features"><strong>Features</strong></a> ·
  <a href="#set-up"><strong>Set up</strong></a> ·
  <a href="#connect-your-ai-app"><strong>Connect your AI app</strong></a> ·
  <a href="#security"><strong>Security</strong></a> ·
  <a href="#documentation"><strong>Documentation</strong></a>
</p>
<br/>

A remote [MCP](https://modelcontextprotocol.io) server for any IMAP mailbox. It runs on your own Cloudflare account, so it works from your phone with your computer off.

Try asking:

> Show me unread emails from this week and tell me which ones need a reply.

> Draft a reply to the last email from Sam saying Thursday works.

## Features

- 📥 **Read and search** - Find emails by sender, subject, text or date, in any folder
- ✍️ **Drafts** - Write new emails and threaded replies, saved in your own Drafts folder for you to review
- 🗂 **Organize** - Mark as read, star, and move to another folder
- 🚫 **Never sends** - There is no send tool and no permanent delete
- 🔐 **Private sign-in** - Sign in through Cloudflare Access, using Google or any login you set up there. Only one email address is let in
- 🫙 **Stores no mail** - Each request connects to your mailbox, does its job and disconnects
- ☁️ **Nothing to keep running** - One Cloudflare Worker, with no server or database to look after
- 👷 **GitHub Actions** - Checks pull requests and deploys when you merge

## Set up

You need a [Cloudflare account](https://dash.cloudflare.com/sign-up) with Zero Trust turned on, and a mailbox that supports IMAP.

1. **Get the code.** Install Node.js 22.19 or newer and [pnpm](https://pnpm.io/installation), then:

   ```bash
   git clone https://github.com/michaeltroya/cloudflare-imap-mcp
   cd cloudflare-imap-mcp
   pnpm install
   pnpm exec wrangler login
   ```

2. **Add your settings** in `wrangler.jsonc`:

   | Setting           | What to put                                                                                      |
   | ----------------- | ------------------------------------------------------------------------------------------------ |
   | `PUBLIC_URL`      | `https://email-mcp.<your-subdomain>.workers.dev`. Your subdomain is shown under Workers & Pages. |
   | `ACCESS_TEAM_URL` | `https://<your-team>.cloudflareaccess.com`. Your team name is in the Zero Trust settings.        |
   | `IMAP_HOST`       | Your mail server. See [Mail providers](#mail-providers).                                         |

   Do not put a `/` at the end of the addresses.

3. **Deploy.** This also creates the storage that remembers sign-ins.

   ```bash
   pnpm run deploy
   ```

4. **Create the sign-in.** In the [Cloudflare dashboard](https://dash.cloudflare.com), go to **Zero Trust → Access controls → Applications**, create a **SaaS application** and choose **OIDC**, not SAML. Then set:
   - **Scopes:** `openid` and `email`
   - **Redirect URL:** your `PUBLIC_URL` followed by `/callback`
   - **PKCE:** on. Leave "Allow PKCE without Client Secret" off.
   - **Access policy:** allow only your own email address

   Copy the client ID and client secret before you leave the page.

5. **Save your secrets.** Run each command and paste the value when asked:

   ```bash
   pnpm exec wrangler secret put ACCESS_CLIENT_ID      # from step 4
   pnpm exec wrangler secret put ACCESS_CLIENT_SECRET  # from step 4
   pnpm exec wrangler secret put ALLOWED_EMAIL         # the email you sign in with
   pnpm exec wrangler secret put MAIL_USER             # your mailbox address
   pnpm exec wrangler secret put MAIL_PASSWORD         # an app password for the mailbox
   ```

   Use an app password instead of your main password, so you can cancel it at any time.

## Connect your AI app

Your server's address is your `PUBLIC_URL` followed by `/mcp`:

```
https://email-mcp.<your-subdomain>.workers.dev/mcp
```

- **Claude:** go to **Settings → Connectors → Add custom connector** and paste the address.
- **ChatGPT:** add a custom MCP server, paste the address and choose **OAuth**. Keep the settings it fills in.
- **Claude Code:** run `claude mcp add --transport http email <address>`, then use `/mcp` to sign in.

Click **Allow and sign in**, and you're done. Start with "Show me my 5 latest emails".

## Security

Read this before you connect an important inbox.

- **Emails can try to trick your agent.** Anyone can send you an email with hidden instructions. This server labels email content as untrusted, but no label stops every attack. Avoid using it in chats that can also browse the web or send data elsewhere, and check actions before you approve them.
- **Your AI provider sees the emails your agent opens.**
- **Protect your Cloudflare account.** Anyone who can edit your Workers can get your mailbox password. Turn on two-factor login.
- **Only click Allow if you started it.** The page shows which app is asking and where access will go.

**To cut off access right away,** delete the app password at your mail provider. Then change `SIGN_IN_VERSION` in `wrangler.jsonc` and deploy, which disconnects every app. Do both before you add a new password, or apps that were already connected will work again.

**If your mail server sends anything placed in a certain folder,** do not use this with it. A few servers can be set up that way. Moving emails to a folder named Outbox is blocked, but the folder can have another name.

Found a security problem? Please [report it privately](https://github.com/michaeltroya/cloudflare-imap-mcp/security/advisories/new) instead of opening an issue.

# Documentation

### Tools

| Tool                 | What it does                                                                  |
| -------------------- | ----------------------------------------------------------------------------- |
| `list_folders`       | Lists folders with message and unread counts                                  |
| `search_emails`      | Searches one folder, newest first                                             |
| `read_email`         | Reads an email's text and lists its attachments, without marking it as read   |
| `create_draft`       | Saves a new email in Drafts                                                   |
| `create_reply_draft` | Saves a reply, or reply all, in the right thread                              |
| `update_draft`       | Replaces a draft and moves the old version to Trash                           |
| `flag_emails`        | Marks emails read or unread, or stars them                                    |
| `move_emails`        | Moves emails to another folder                                                |

### Mail providers

The server must accept IMAP over TLS on port 993 with a username and password. Common ones:

| Provider                | `IMAP_HOST`             |
| ----------------------- | ----------------------- |
| Fastmail                | `imap.fastmail.com`     |
| Gmail                   | `imap.gmail.com`        |
| iCloud Mail             | `imap.mail.me.com`      |
| Namecheap Private Email | `mail.privateemail.com` |

These have not all been tested. If one does not work, please [open an issue](https://github.com/michaeltroya/cloudflare-imap-mcp/issues). Outlook.com is not supported, because it needs its own OAuth sign-in.

### Limits

- One mailbox and one person per server.
- Attachments are listed but cannot be opened.
- Drafts are plain text, and drafts with attachments cannot be edited.
- Very long emails are cut off at 50,000 characters.
- Cloudflare's free plan allows 10 ms of processing per request, so large emails may need the paid plan.

### How it works

```mermaid
flowchart LR
  app[Claude, ChatGPT<br/>or another agent] -->|MCP| worker[Your Cloudflare Worker]
  worker -->|sign-in| access[Cloudflare Access]
  worker -->|IMAP over TLS| mail[Your mailbox]
```

The server is built with [ImapFlow](https://imapflow.com), the [Cloudflare Agents SDK](https://developers.cloudflare.com/agents/) and [workers-oauth-provider](https://github.com/cloudflare/workers-oauth-provider). Changes to your mailbox are logged with folder names and message numbers, never the contents of an email.

### Scripts

- `pnpm typecheck` - Checks the code with TypeScript
- `pnpm test` - Runs the tests
- `pnpm run deploy` - Checks the code and deploys it to Cloudflare

### Deploy from GitHub

Pull requests are type checked, tested and built. To also deploy when you merge to `main`, open **Settings → Secrets and variables → Actions** in your GitHub repository and add:

- **Secret** `CLOUDFLARE_API_TOKEN`: a Cloudflare token made with the **Edit Cloudflare Workers** template
- **Variable** `CLOUDFLARE_ACCOUNT_ID`: your Cloudflare account ID

## License

MIT. See [LICENSE](LICENSE).

## Feedback and issues

Please file feedback and issues [here](https://github.com/michaeltroya/cloudflare-imap-mcp/issues).
