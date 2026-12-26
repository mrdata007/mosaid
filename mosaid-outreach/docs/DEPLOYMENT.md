# Going live

Do the sections in order. Allow about three weeks, because new mailboxes must warm up before they send.

## 1. The law: read this before sending anything

This is not legal advice. Have a Moroccan lawyer confirm it.

- **A STOP line is not enough.** The [CNDP's sheet on prospecting](https://www.cndp.ma/wp-content/uploads/2025/07/fiche_CNDP_Prospection_RT_fr.pdf)
  asks for the person's agreement **before** the first electronic message, and for the file to be declared to the CNDP
  before you start. There is an exception for your existing customers and similar products.
- Ignoring someone's refusal can mean a fine of 20,000 to 200,000 DH and 3 months to 1 year in prison (law 09-08, article 59).
- **Ask the lawyer:** do shared company addresses such as `contact@` fall under this rule? The sheet does not settle it.
- **WhatsApp:** [Meta requires an agreement](https://developers.facebook.com/documentation/business-messaging/whatsapp/getting-opt-in)
  before your first message. The sender refuses anyone without one. Treat WhatsApp-only leads as a call list.

`EMAIL_AUDIENCE` in `.env` decides who may receive email:

| Value | Who |
|---|---|
| `consented` | only people whose agreement you recorded. The safest |
| `company_addresses` | those, plus shared addresses such as `contact@`. The default |
| `all` | everyone, including named people from Apollo or FullEnrich. The riskiest |

Before launch: declare the file to the CNDP, choose the setting with your lawyer, and be ready to tell anyone who asks where
you found their details (it is in the `source` and `source_notes` columns).

## 2. Buy separate domains

Never send cold email from `mosaid.ma`. If it is reported as spam, your invoices and password emails suffer too.

1. Buy 2 or 3 close names. Check that they are free and that nobody else uses the name.
2. Redirect each one to `https://mosaid.ma`.
3. Create 2 mailboxes per domain on Google Workspace or Microsoft 365, with a real person's name and photo.

At 30 emails a day each, 6 mailboxes send about 180 a day.

## 3. DNS records

Add these at the place where you bought the domain, for **every** sending domain.

| What for | Type | Name | Value |
|---|---|---|---|
| SPF: who may send | TXT | `@` | Google: `v=spf1 include:_spf.google.com ~all`<br>Microsoft: `v=spf1 include:spf.protection.outlook.com ~all` |
| DKIM: signature | as given | as given | Google: Admin console > Apps > Google Workspace > Gmail > Authenticate email. Microsoft: Defender portal > Email authentication > DKIM. Copy the record, then switch signing on |
| DMARC: what to do with fakes | TXT | `_dmarc` | `v=DMARC1; p=none; rua=mailto:dmarc@YOUR-DOMAIN` |
| Tracking domain | CNAME | `track` | the value Smartlead shows in the mailbox settings |

- Only **one** SPF record per domain. Two records break it.
- After 2 weeks with no problem in the DMARC reports, change `p=none` to `p=quarantine`.
- Check with `dig +short TXT YOUR-DOMAIN` and `dig +short TXT _dmarc.YOUR-DOMAIN`.
- Then send an email to a Gmail address, open "Show original", and look for three times PASS: SPF, DKIM, DMARC.

The tracking domain only matters if you track opens or clicks. For a first message it is better to track neither: the
email has no link, and tracking adds hidden code that filters notice. Set the domain anyway, so it is ready.

## 4. Warm up for 14 days

Connect the mailboxes in Smartlead and switch warmup on. Send **no** cold email during these 14 days.

| Days | Warmup emails per day, per mailbox |
|---|---|
| 1 and 2 | 5 |
| 3 and 4 | 10 |
| 5 and 6 | 15 |
| 7 and 8 | 20 |
| 9 and 10 | 25 |
| 11 and 12 | 30 |
| 13 and 14 | 35 |

Then start slowly and leave warmup on at a low level:

| Days | Cold emails per day, per mailbox |
|---|---|
| 15 to 17 | 10 |
| 18 to 21 | 20 |
| 22 to 28 | 30 |
| after | 30 to 40. **Never more than 40** |

Set that limit on each mailbox in Smartlead. This program does not enforce it: Smartlead does the sending.

Stop and look for the cause if more than 2% of emails bounce, if anyone reports spam more than 1 time in 1,000, or if the
warmup score falls.

## 5. Smartlead campaigns

Create one campaign per sector: construction, trading, general SME, fiduciaire. In each:

1. One email step. Subject: `{{subject}}`. Body: `{{body}}`. Nothing else. The name and the STOP line are already inside.
2. Attach the mailboxes, set the daily limit, choose Monday to Friday, 9:00 to 17:00, time zone Casablanca.
3. Turn off open and click tracking. Stop the sequence when the person replies.
4. Put the campaign number (it is in the web address) in `.env`, for example `SMARTLEAD_CAMPAIGN_BTP=12345`.
5. Add a webhook: `https://YOUR-REPLY-SERVER/webhooks/smartlead?token=YOUR_SMARTLEAD_WEBHOOK_TOKEN`, with the events
   email sent, email reply, email bounce and lead unsubscribed.

**First test:** put your own address in a campaign and look at the email. If you see `<br>` in the text, set
`SMARTLEAD_BODY_FORMAT=text`. If all lines are stuck together, set it to `html`.

## 6. WhatsApp

1. In Meta Business, create an app with WhatsApp, add a number, and create a permanent token for a system user.
2. Run `python -m outreach.whatsapp_sender --show-templates`. Submit both texts to Meta as **Marketing** templates named
   `mosaid_intro_fr` (French) and `mosaid_intro_ar` (Arabic). Wait for approval. Changing `SENDER_NAME` later means a new approval.
3. Webhook address: `https://YOUR-REPLY-SERVER/webhooks/whatsapp`. Verify token: your `WHATSAPP_VERIFY_TOKEN`.
   Subscribe to `messages` and `user_preferences`.
4. Fill in the `WHATSAPP_` lines in `.env`. `WHATSAPP_APP_SECRET` is in the app's basic settings.
5. Record each agreement with `scripts.consent`, then send. The limit is `WHATSAPP_DAILY_CAP` (50) a day.

## 7. Reply server

It must run all the time on a server with a web address, otherwise STOP requests are not received. **Do not send anything
before it works.** Example for Ubuntu, with a copy of this folder in `/opt/mosaid-outreach` and a user named `outreach`:

```ini
# /etc/systemd/system/mosaid-replies.service
[Unit]
Description=Mosaid reply server
After=network-online.target

[Service]
User=outreach
WorkingDirectory=/opt/mosaid-outreach
ExecStart=/opt/mosaid-outreach/.venv/bin/uvicorn outreach.reply_webhook:app --host 127.0.0.1 --port 8090 --no-access-log
Restart=always

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now mosaid-replies
curl http://127.0.0.1:8090/health        # {"ok":true}
```

Put Caddy or Nginx in front for https. With Caddy: `replies.YOUR-DOMAIN { reverse_proxy 127.0.0.1:8090 }`.
`--no-access-log` keeps the Smartlead token out of the log files. Switch off the web server's own log for this address too.

Handling replies:

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://YOUR-REPLY-SERVER/replies
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
     -d '{"text": "your own wording, or leave {} to use the suggestion"}' https://YOUR-REPLY-SERVER/replies/7/approve
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://YOUR-REPLY-SERVER/replies/7/reject
```

- WhatsApp: approving sends the text. Meta allows this only within 24 hours of the person's message.
- Email: approving gives you the text back. Paste it in Smartlead's inbox and send it there.
- STOP: the person is blocked at once and Smartlead is told. If Smartlead was down, run
  `python -m scripts.consent --resync-opt-outs`. Running it once a day is a good habit.

**Test before launch:** reply STOP from your own address, then check that
`select * from suppressions;` shows it.

## 8. n8n (optional)

The workflow does the same job as `pipeline.enrich_and_draft`, on the same tables. You can use either, or both.

1. In n8n: Workflows > Import from file > `n8n/mosaid_pipeline.json`.
2. Create these credentials and choose them in the nodes marked in red:

| Credential | Type | Content |
|---|---|---|
| Outreach database | Postgres | the outreach database, with SSL on for a cloud database such as Neon |
| Claude (Anthropic) | Anthropic | your API key |
| FullEnrich | Header Auth | name `Authorization`, value `Bearer YOUR_KEY` |
| MillionVerifier | Query Auth | name `api`, value your key |

3. Open the "Settings" node and check `sender_name` (who signs), the city, the sector and the number of leads.
   No MillionVerifier or FullEnrich account: set `check_emails` or `use_fullenrich` to `false`.
4. Press "Execute workflow" and look at the result with `scripts.check_batch`.
5. When you are happy, enable the "Every hour" node and activate the workflow.

Good to know:

- The Mosaid n8n stops a run after 10 minutes at most. That is why it takes 3 leads at a time and asks FullEnrich only 3 times
  per lead. For 50 leads, use the Python command.
- The Mosaid n8n cannot reach the Mosaid product database, by design. Give it the separate outreach database.
- The workflow opens public websites. Keep the n8n firewall script of the Mosaid server switched on.
- The n8n version writes with Claude only. Gemini works in the Python version.

## 9. Launch list

- [ ] Lawyer consulted, file declared to the CNDP, `EMAIL_AUDIENCE` chosen
- [ ] SPF, DKIM and DMARC all PASS on every domain
- [ ] 14 days of warmup done, limits set on every mailbox
- [ ] A test email to yourself looks right
- [ ] A STOP from yourself is saved, by email and on WhatsApp
- [ ] The 50 Casablanca messages were read and passed the table in the README
- [ ] First sending: 20 leads, then wait 2 days and read the replies
