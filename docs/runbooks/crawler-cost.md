# Runbook: Crawler and bot cost

Vercel bills the team for CDN requests and function invocations. In the 24
hours to 2026-12-23 02:20 UTC, synac.app took about 39,900 requests, and most
came from crawlers. The included CDN tier is 1M requests a month for the whole
team, about 33,000 a day.

Two things keep that down: the Vercel Firewall, and links that do not prefetch.

## Live firewall settings

Set on 2026-12-23 on the `synac-web` Vercel project. The settings live in
Vercel, not in this repo. Update this table when you change them.

| Order | Setting                              | Action    | Matches                                                             |
| ----- | ------------------------------------ | --------- | ------------------------------------------------------------------- |
| 1     | Rule `Bypass: robots, sitemaps, RSS` | bypass    | GET and HEAD on `/robots.txt`, every sitemap, `/changelog/rss.xml`  |
| 2     | Rule `Bypass: public API`            | bypass    | any method under `/api/`                                            |
| 3     | Rule `Bypass: link previews`         | bypass    | GET and HEAD from preview User-Agents (Slack, Discord, WhatsApp...) |
| 4     | Rule `Bypass: Applebot from Apple`   | bypass    | GET and HEAD, User-Agent contains `Applebot`, network is AS714      |
| 5     | Managed ruleset Bot Protection       | challenge | traffic that does not behave like a browser, except verified bots   |
| 6     | Managed ruleset AI Bots              | deny      | known AI crawlers                                                   |

Vercel does not bill challenged or denied requests as CDN Requests or Fast Data
Transfer. A bypassed request skips every later rule and ruleset, but not
Vercel's DDoS mitigation.

Why each bypass exists:

- **Robots, sitemaps, RSS.** Their readers are not browsers and cannot pass a
  challenge.
- **Public API.** `docs/api.md` documents it for scripts, and the app rate
  limits `/api/v1` itself. The Deploy workflow also calls
  `/api/v1/internal/revalidate` with curl. Without this rule, content deploys
  fail at the revalidate step.
- **Link previews.** Vercel verifies Facebook, X, and LinkedIn, but not Slack,
  Discord, Telegram, WhatsApp, Mastodon, or Bluesky. iMessage fetches previews
  from the sender's own device. The rule trusts the User-Agent, so a scraper can
  copy one. If that happens, narrow the rule.
- **Applebot.** It feeds Siri and Spotlight search, but Vercel lists it as an AI
  crawler. The network condition keeps out copies of its User-Agent.

The rule ids begin with `rule_test_bypass_`. They were created as header-gated
test rules, and Vercel keeps the first id. They are the live rules.

AI Bots also denies AI search and assistant agents, such as OAI-SearchBot,
Claude-SearchBot, and ChatGPT-User. To let one back in, add a bypass rule for
it, and remove it from `apps/web/src/app/robots.ts` if it is listed there.

## Read the settings

Use a Vercel token with access to the team. Do not print it.

```sh
curl -sS -H "Authorization: Bearer $VERCEL_TOKEN" \
  "https://api.vercel.com/v1/security/firewall/config/active?projectId=$PROJECT_ID&teamId=$TEAM_ID" |
  jq '{version, managedRules, rules: [.rules[] | {id, name, active, action}]}'
```

The dashboard shows the same settings under **Firewall → Configure**, and the
past day of matches under **Firewall → Traffic**. For counts, send this body to
`POST https://api.vercel.com/metrics/v1?teamId=$TEAM_ID`. It covers the past 24
hours at most.

```json
{
  "metrics": {
    "value": { "metric": "vercel.request.count", "aggregation": "count" }
  },
  "outputs": ["value"],
  "groupBy": ["wafAction", "wafRuleId"],
  "rowLimit": 50,
  "orderBy": [{ "metric": "value", "direction": "desc" }],
  "scope": { "ownerId": "<team id>", "projectIds": ["<project id>"] },
  "timeRange": {
    "start": "<24 h ago, 2026-01-01T00:00:00Z form>",
    "end": "<now>"
  }
}
```

Group by `clientUserAgent`, `asnName`, `route`, or `clientJa4Digest` to find a
source. Bot Protection matches appear as `managed_bot_filter`.

## Check that visitors still get through

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://synac.app/robots.txt                # 200
curl -s -o /dev/null -w '%{http_code}\n' https://synac.app/sitemap.xml               # 200
curl -s -o /dev/null -w '%{http_code}\n' https://synac.app/api/healthz               # 200
curl -s -o /dev/null -w '%{http_code}\n' -A Twitterbot/1.0 https://synac.app/about   # 200
curl -s -o /dev/null -w '%{http_code}\n' https://synac.app/about                     # 429, challenged
```

Open a page in a real browser too. curl cannot imitate Googlebot, because Vercel
verifies the crawler's network. Read the metrics for `Googlebot` and `bingbot`
User-Agents instead, and expect `allow`.

## Roll back

Change only the setting that causes harm. Under **Firewall → Configure**, set
Bot Protection to Off or Log, set AI Bots to Allow or Log, or switch off one
rule. A change takes effect within seconds.

Do not restore an older configuration version. That also undoes every later
change.

Before you add a rule:

- Test it with an extra condition on a random header, then remove the condition.
- Do not add a persistent block (`actionDuration`), a country block, or Attack
  Mode. Each one can lock out real readers.

## Why links do not prefetch

Every page renders per request, because the Content Security Policy carries a
new nonce each time. No route has a `loading.tsx`. A prefetch therefore returns
no page content, and still costs a request, a proxy run, and a render. Before
this change one view of `/terms` sent 108 prefetches, and one view of an entry
page sent 18.

`apps/web/src/components/ui/Link.tsx` turns prefetching off. ESLint rejects a
direct `next/link` import, and `apps/e2e/tests/prefetch.spec.ts` fails if a page
prefetches.
