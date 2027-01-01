# Served-model public-anchor OpenAI Batch API results

Benchmark hash: `28ae4540e3c7e84564e1e4fd0c337d80105ebb13d6b34c569329c75ccf2c465b`

| Rank | Model | Effort | Contract | Balanced accuracy | Macro-F1 | Worst Tag | Abstain | Mirror flips | Elapsed | Input | Cached input | Output | Reasoning | Batch cost |
| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | gpt-5.6-terra | max | PASS | 97.7% | 97.7% | 90.0% | 0.0% | 0.9% | 511.0s | 74396 | 0 | 71929 | 60242 | $0.505970 |
| 2 | gpt-5.6-terra | xhigh | PASS | 96.8% | 96.8% | 85.0% | 0.0% | 0.9% | 511.0s | 74396 | 0 | 29285 | 17242 | $0.250106 |
| 3 | gpt-5.6-terra | low | PASS | 95.9% | 95.9% | 80.0% | 0.0% | 0.9% | 511.0s | 74396 | 0 | 14104 | 1536 | $0.159020 |
| 4 | gpt-5.6-luna | max | FAIL | 96.4% | 96.4% | 85.0% | 0.0% | 1.8% | 373.0s | 74396 | 0 | 102372 | 91366 | $0.068863 |
| 5 | gpt-5.6-luna | low | FAIL | 95.9% | 95.9% | 80.0% | 0.0% | 4.5% | 373.0s | 74396 | 0 | 11602 | 183 | $0.014401 |
| 6 | gpt-5.6-terra | high | FAIL | 95.5% | 95.4% | 80.0% | 0.0% | 1.8% | 511.0s | 74396 | 0 | 17862 | 6116 | $0.181568 |
| 7 | gpt-5.6-terra | medium | FAIL | 95.5% | 95.4% | 80.0% | 0.0% | 0.0% | 511.0s | 74396 | 0 | 15240 | 3055 | $0.165836 |
| 8 | gpt-5.6-luna | high | FAIL | 94.5% | 94.5% | 80.0% | 0.0% | 1.8% | 373.0s | 74396 | 0 | 23562 | 12603 | $0.021577 |
| 9 | gpt-5.6-luna | xhigh | FAIL | 94.5% | 94.5% | 80.0% | 0.0% | 1.8% | 373.0s | 74396 | 0 | 47270 | 35647 | $0.035802 |
| 10 | gpt-5.6-luna | medium | FAIL | 94.1% | 94.1% | 75.0% | 0.0% | 4.5% | 373.0s | 74396 | 0 | 16102 | 3405 | $0.017101 |

## Contract validation failures

- `api-raw/luna-max.json`: luna-max.json/af6646e7182baa88/passB: unknown rule ID exclude:5 (and 1 more)
- `api-raw/luna-low.json`: luna-low.json/793d8fb657ac10a7/passB: unknown rule ID include:6 (and 23 more)
- `api-raw/terra-high.json`: terra-high.json/681cbb7d12581e7c/passA: unknown rule ID exclude:5 (and 2 more)
- `api-raw/terra-medium.json`: terra-medium.json/ee3c6111b01b7d0e/passB: unknown rule ID exclude:9 (and 47 more)
- `api-raw/luna-high.json`: luna-high.json/7f7187f58b68ec99/passB: unknown rule ID exclude:6 (and 1 more)
- `api-raw/luna-xhigh.json`: luna-xhigh.json/b3c6586c33ce2526/passB: unknown rule ID exclude:4
- `api-raw/luna-medium.json`: luna-medium.json/7f7187f58b68ec99/passA: unknown rule ID exclude:6 (and 2 more)


Abstentions count as errors. Each metric pools the original-order and
reverse-order passes. “Worst Tag” is the minimum balanced accuracy across the
eleven contracts. Elapsed time is whole-Batch wall time shared by every configuration.

“Contract” includes semantic rule-index and evidence-key validation in addition
to the JSON shape. All collected OpenAI Batch responses satisfied the requested strict JSON
schema; a Contract failure means an ancillary provenance citation was invalid,
not that the verdict was missing or malformed.

Decisions: [bake-off memo](../../../docs/research/served-model-tagging-bakeoff.md).

This public-anchor pilot is a contract-comprehension screen, not unseen-corpus
accuracy or release certification. This run recorded $1.420243 in Batch charges. Current
official synchronous rates are $0.20 input / $1.20 output per million tokens
for Luna and $2.00 / $12.00 for Terra; Batch halves those rates.
