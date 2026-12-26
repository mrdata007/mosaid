# mosaid-outreach

Finds Moroccan companies, finds how to reach them, writes a short personal message in French or Arabic,
sends it once you approve it, and sorts the replies.

**Read [section 1 of the deployment guide](docs/DEPLOYMENT.md#1-the-law-read-this-before-sending-anything)
before you send anything.** Moroccan law and Meta both ask for more than a STOP line.

```
mosaid-outreach/
├── README.md                    this file
├── .env.example                 list of settings to fill in
├── requirements.txt             Python packages
├── requirements-dev.txt         the same, plus the test tools
├── db/
│   └── schema.sql               the tables
├── scrapers/
│   ├── apify_gmaps.py           companies from Google Maps, 8 cities
│   └── csv_importer.py          companies from Apollo, Charika, Kerix, marchespublics.gov.ma files
├── pipeline/
│   ├── enrich_and_draft.py      the main step: website, emails, AI message
│   ├── website.py               reads the homepage and the About page
│   └── emails.py                FullEnrich and the email check
├── outreach/
│   ├── smartlead_sync.py        sends approved leads to Smartlead
│   ├── whatsapp_sender.py       sends approved WhatsApp templates
│   ├── reply_webhook.py         receives and sorts the replies
│   ├── reply_text.py            finds what the person really wrote, spots STOP
│   ├── smartlead.py             talks to Smartlead
│   └── whatsapp.py              talks to Meta
├── scripts/
│   ├── init_db.py               creates the tables
│   ├── check_batch.py           read, export and approve the messages
│   └── consent.py               records who agreed and who refused
├── common/
│   ├── copy_rules.py            the writing rules (change the message style here)
│   ├── llm.py                   talks to Claude or Gemini
│   ├── config.py                reads the settings
│   ├── db.py                    saves leads, removes duplicates
│   ├── http.py                  web calls with retries
│   └── normalize.py             cleans names, phones, cities, web addresses
├── n8n/
│   ├── mosaid_pipeline.json     the same main step, ready to import in n8n
│   ├── nodes.js                 the code inside the n8n workflow
│   └── build_workflow.py        rebuilds the JSON after a change
├── tests/                       automatic checks, no real service is called
└── docs/
    └── DEPLOYMENT.md            the law, domains, warmup, WhatsApp, n8n, reply server
```

## 1. Install

You need Python 3.11 or newer and a Postgres 15+ database made for outreach only. [Neon](https://neon.com) has a free plan that is enough to start.
Do not use the Mosaid product database.

Everything below runs from this folder:

```bash
cd mosaid-outreach
python3 -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env
```

Open `.env`. For the test batch, fill in: `DATABASE_URL`, `SENDER_NAME`, `APIFY_TOKEN`, `FULLENRICH_API_KEY`,
`MILLIONVERIFIER_API_KEY` and `ANTHROPIC_API_KEY`. Nothing is sent without the Smartlead and WhatsApp keys.

To use Gemini instead of Claude: `LLM_PROVIDER=gemini` and `GEMINI_API_KEY`.

## 2. Create the tables

```bash
python -m scripts.init_db
```

You should see `Database ready.` and the table names. Running it again is harmless.

## 3. Test batch: 50 construction firms in Casablanca

```bash
# Find 50 companies on Google Maps. Apify stops at 3 dollars.
python -m scrapers.apify_gmaps --segment btp --city Casablanca --limit 50 --max-cost-usd 3

# Read their websites, find emails, write the messages. This uses paid credits.
python -m pipeline.enrich_and_draft --segment btp --city Casablanca --limit 50
```

If the second command stops halfway, run it again. Finished companies are not done twice. Companies that were in progress
at that moment come back after 2 hours.

## 4. Check before going further

```bash
python -m scripts.check_batch --segment btp --city Casablanca --csv exports/casablanca_btp.csv
```

This prints every message, then totals. Read all 50. **Do not scale up unless all of this is true:**

| Check | Go on if |
|---|---|
| Website read | at least 30 of the companies that have a site |
| Email can be sent now | at least 15 |
| Messages breaking a rule | 5 or fewer |
| Failed or not finished | 0 |
| Facts | nothing invented about any company, in all 50 |
| Language and sector | right for at least 47 |
| Tone | you would send it yourself, word for word |

These limits are starting points chosen by judgement, not measured results. If the tone is off, edit `SYSTEM_PROMPT` in
`common/copy_rules.py`, then try a small batch in another city.

Approve what you like. The number is the `#` in front of each company.

```bash
python -m scripts.check_batch --approve 12 15 18
python -m scripts.check_batch --reject 14
python -m scripts.check_batch --segment btp --city Casablanca --approve-clean   # all that broke no rule, once you have read them
```

A message that is not approved can never be sent.

## 5. Send

Set up the domains and the warmup first ([deployment guide](docs/DEPLOYMENT.md)). Without `--send`, these commands only
show who would receive a message.

```bash
python -m outreach.smartlead_sync --sector btp --limit 20
python -m outreach.smartlead_sync --sector btp --limit 20 --send

python -m outreach.whatsapp_sender --show-templates     # the texts to submit to Meta
python -m outreach.whatsapp_sender                      # only people whose WhatsApp agreement is recorded
python -m outreach.whatsapp_sender --send
```

`--send` adds the leads to your Smartlead campaign. Smartlead then sends them on the campaign's own schedule.

## 6. Other lead lists

```bash
python -m scrapers.csv_importer imports/apollo.csv --source apollo --segment trading --dry-run
python -m scrapers.csv_importer imports/apollo.csv --source apollo --segment trading
```

`--dry-run` shows how the columns were understood and saves nothing. Always run it first. If a column is missed, name it:
`--map "name=Raison sociale"`. Sources: `apollo`, `charika`, `kerix`, `directory`, `marchespublics`.

## 7. People who agree or refuse

```bash
python -m scripts.consent --email a@societe.ma --source "salon SIB"
python -m scripts.consent --phone 0661234567 --whatsapp --source "appel du 5 janvier"
python -m scripts.consent --phone 0661234567 --opt-out
```

A STOP, by email or WhatsApp, blocks the whole company for good, even if it is imported again later.

## 8. Run the automatic checks

They empty their database, so it must have "test" in its name.

```bash
pip install -r requirements-dev.txt
createdb outreach_test
TEST_DATABASE_URL=postgresql://localhost/outreach_test python -m pytest -q
```

After changing `common/copy_rules.py` or `n8n/nodes.js`, run `python -m n8n.build_workflow` and import the JSON again.
