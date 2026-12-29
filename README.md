# Claude Usage Monitor

See how much each Claude conversation is costing you. If your usage jumps, pick a time range and see which thread accounts for the most. Search by conversation name to see its estimated cost, how many requests it made, and which models it used.

In this example, **Website audit** accounts for **$12.48** of the **$16.15** in estimated usage over one hour.

![Example Claude Usage Monitor dashboard. The selected hour shows $16.15 in estimated usage, including $12.48 for Website audit.](docs/images/dashboard-example.png)

*Illustrated dashboard example with sample data.*

The dollar amounts are estimates from Claude. They can include usage covered by your subscription, so check Claude’s billing page for what you actually paid. The monitor starts collecting new usage after you connect it.

## Will it work with my Claude account?

| I use… | Can I track it? |
| --- | --- |
| **Claude Code in a terminal** | Yes. The setup prompt walks you through turning on usage reporting. |
| **Claude on the web or desktop in a Team or Enterprise workspace** | Yes, for sessions that send usage events, including supported chats in unified Claude. A workspace admin enables monitoring. |
| **Claude on the web or desktop in a personal workspace** | This connection requires a Team or Enterprise workspace. If you use Claude Code in a terminal, follow the first row. |

In unified Claude, start from the usual chat box. A conversation appears in the monitor when Claude sends usage events for it. For example, Anthropic documents monitoring for chats that Claude moves into a cloud session. [Anthropic’s monitoring guide](https://support.claude.com/en/articles/14477985-monitor-claude-cowork-activity-with-opentelemetry)

## Set up with one prompt

Copy the whole block below into **Claude Code** or **ChatGPT with terminal or browser access**. Give the assistant a folder to work in. It can do most of the setup and pause when you need to sign in or change a setting. If your assistant only has chat, the same prompt asks it to guide you one step at a time.

```text
Help me set up Claude Usage Monitor so I can see the estimated cost of each Claude
conversation by name and time range.

Repository: https://github.com/bobchandra/claude-usage-monitor
Exact setup commands: https://github.com/bobchandra/claude-usage-monitor/blob/main/docs/manual-setup.md

1. Ask whether I use Claude Code in a terminal or Claude on the web or desktop.
   For web or desktop, ask whether I have a Team or Enterprise workspace and
   access to its Monitoring settings. If I only use Claude on the web or
   desktop in a personal workspace, explain the coverage limit and stop before
   deploying. Ask whether the workspace already sends usage data somewhere
   and keep any existing collector in place.
2. If you have a terminal, check for Git, Node.js and a Cloudflare account
   session. Use a new folder and clone the repository. Follow the manual
   setup guide to install the Cloudflare CLI, create a fresh database, apply
   its schema and deploy the Worker in my Cloudflare account. Reuse resources
   from this setup if you are resuming after a sign-in. Leave email alerts off.
   Pause if I need to sign in, approve an installation, or choose an account.
3. Use two different random secrets for the dashboard and the event collector.
   Keep them out of the chat, command output, and Git. Use the ignored private
   secrets file described in the guide, or ask me to enter values privately
   where needed. Check the Worker's /health page and open the dashboard.
4. For a Team or Enterprise workspace, guide me to Organization settings →
   Data and privacy → Monitoring. Find the OpenTelemetry section for Cowork,
   cloud sessions, and unified chat and Cowork. Set my Worker’s HTTPS URL as
   the destination, choose HTTP/JSON, and tell me where to enter the
   Authorization header privately. Keep content capture off. For Claude Code,
   use the telemetry environment variables in the guide for a fresh terminal
   session and keep prompt and tool content logging off. Ask before changing
   an existing organization-wide destination or persistent shell configuration.
5. Have me start a fresh chat or session in the Claude interface I normally use.
   The monitor shows sessions that send usage events. Wait for the first events or show me
   how to check if you cannot see the dashboard. Help me give the session a
   readable name, then filter by that name and a time range. Finish by
   giving me my dashboard link and saying which steps you verified.

Carry out the steps you can with your tools. When I need to act, tell me exactly
what to click or give me one short command block at a time. Wait for my result
before moving on. If you have no terminal or browser tools, guide me through the
same sequence without claiming you ran it.
```

[Manual setup, exact commands, and troubleshooting](docs/manual-setup.md)

## Find what a conversation cost

Open the dashboard, enter the conversation name and time range, and select **Apply**. You’ll see its estimated cost, how many requests Claude made, and a breakdown by model and prompt. If a conversation first appears as a session ID, use **Map a conversation title** to give it a name. The dashboard remembers it for future searches.

The code is available under the [MIT license](LICENSE). This version runs in your own Cloudflare account.

Built by [Bob Chandra](https://bobchandra.com). [Why I built it and how it works](https://bobchandra.com/claude-usage-monitor/).
