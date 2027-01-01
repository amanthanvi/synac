# Runbook: Crawler and bot cost

Vercel bills the team for CDN requests and function invocations. In the 24
hours to 2026-12-23 02:20 UTC, synac.app took about 39,900 requests, and most
came from crawlers. The included CDN tier is 1M requests a month for the whole
team, about 33,000 a day.

Two things keep that down: the Vercel Firewall, and links that do not prefetch.

## Live firewall settings

Set on 2026-12-23 on the `synac-web` Vercel project, with rule 5 added on
2027-01-01. The settings live in Vercel, not in this repo. Update this table
when you change them.

| Order | Setting                              | Action    | Matches                                                                                          |
| ----- | ------------------------------------ | --------- | ------------------------------------------------------------------------------------------------ |
| 1     | Rule `Bypass: robots, sitemaps, RSS` | bypass    | GET and HEAD on `/robots.txt`, every sitemap, `/changelog/rss.xml`                               |
| 2     | Rule `Bypass: public API`            | bypass    | any method under `/api/`                                                                         |
| 3     | Rule `Bypass: link previews`         | bypass    | GET and HEAD from preview User-Agents (Slack, Discord, WhatsApp...)                              |
| 4     | Rule `Bypass: Applebot from Apple`   | bypass    | GET and HEAD, User-Agent contains `Applebot`, network is AS714                                   |
| 5     | Rule `Bypass: AI search crawlers`    | bypass    | GET and HEAD from Claude-SearchBot and OAI-SearchBot, each from its vendor's published addresses |
| 6     | Managed ruleset Bot Protection       | challenge | traffic that does not behave like a browser, except verified bots                                |
| 7     | Managed ruleset AI Bots              | deny      | known AI crawlers                                                                                |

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
- **AI search crawlers.** Claude-SearchBot and OAI-SearchBot index pages for
  search in Claude and ChatGPT. AI Bots denies them by default. The rule needs
  both the User-Agent and an address the vendor publishes, so a copied
  User-Agent alone does not match. The training crawlers ClaudeBot and GPTBot
  stay denied.

The ids of rules 1 to 4 begin with `rule_test_bypass_`. They were created as
header-gated test rules, and Vercel keeps the first id. They are the live rules.

AI Bots still denies other AI agents, such as ChatGPT-User. To let one in, add
it to rule 5 with its vendor's published addresses, and remove it from
`apps/web/src/app/robots.ts` if it is listed there. Claude-SearchBot and
OAI-SearchBot are not listed there, so the `*` group applies to them: every
public page is allowed and `/api` is not.

## Read the settings

Use a Vercel token with access to the team. Do not print it.

```sh
printf 'Authorization: Bearer %s\n' "$VERCEL_TOKEN" | curl -fsS -H @- \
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

## Keep the AI search addresses current

The vendors change their address lists. If one drifts, its crawler is denied
again with no other symptom. Compare the live rule with the published lists once
a month, and whenever the metrics show `deny` or `challenge` for either
User-Agent:

```sh
(
  set -eu
  drift=0
  dir=$(mktemp -d)
  trap 'rm -rf "$dir"' EXIT
  printf 'Authorization: Bearer %s\n' "$VERCEL_TOKEN" |
    curl -fsS -H @- -o "$dir/live.json" \
      "https://api.vercel.com/v1/security/firewall/config/active?projectId=$PROJECT_ID&teamId=$TEAM_ID"

  compare() {
    echo "== $1 (< live only, > published only)"
    curl -fsSL -o "$dir/vendor.json" "$2"
    jq -r --arg ua "$1/" '
      [.rules[] | select(.active and .name == "Bypass: AI search crawlers")
        | .conditionGroup[].conditions | select(any(.[]; .value == $ua))
        | .[] | select(.type == "ip_address") | .value[]]
      | if length == 0 then error("no live addresses") else sort[] end
    ' "$dir/live.json" >"$dir/live.txt"
    jq -r '
      [.prefixes[] | .ipv4Prefix // .ipv6Prefix]
      | if length == 0 then error("no published addresses") else sort[] end
    ' "$dir/vendor.json" >"$dir/vendor.txt"
    if diff "$dir/live.txt" "$dir/vendor.txt"; then echo same; else drift=1; fi
  }
  compare Claude-SearchBot https://claude.com/crawling/bots.json
  compare OAI-SearchBot https://openai.com/searchbot.json
  exit "$drift"
)
```

The command exits 0 only when both crawlers print `same`. If it lists address
differences, edit the address list in rule 5 under **Firewall → Configure**. If
it stops with a curl or jq error, the check did not finish, so fix that first.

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
User-Agents instead, and expect `allow`. The same applies to `Claude-SearchBot`
and `OAI-SearchBot`, where the expected result is `bypass` on ordinary pages.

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
