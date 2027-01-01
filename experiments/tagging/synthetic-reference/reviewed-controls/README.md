# Reviewed source controls

These are source-verified Entry/Tag decisions, one file per tag, named
`<tag-slug>.json`. There are 25 positive and 25 negative rows for each of the 11
tags, 550 in total. The emitter assigns the positive rows directly, at score 1.0.
The loader rejects any other JSON file.

The release report records the hash of every file here, and `pnpm tagging:check`
fails when one changes. Editing a row therefore needs a new tag release.

## File schema

```json
{
  "schemaVersion": "synac-reviewed-controls-v1",
  "tagId": "T01",
  "tagSlug": "identity-access",
  "rows": [
    {
      "entryKey": "TERM:example-entry",
      "polarity": "positive",
      "ruleId": "T01-I01",
      "senseKey": "source:exact-sense-key",
      "quote": "Exact nonempty text from that sense",
      "rationale": "The quoted source text directly entails the cited rubric rule.",
      "primaryReviewer": "reviewer-id-1",
      "secondaryReviewer": "reviewer-id-2"
    }
  ]
}
```

Every object is strict: extra or missing properties are rejected. The file's
`tagId` and `tagSlug` must match its frozen rubric tag and file name.

## Evidence rules

- `entryKey` must identify an exact live compiled Entry.
- `senseKey` must identify an exact live sense belonging to that Entry.
- `quote` is case-sensitive and must occur verbatim in that sense's definition,
  label, expanded form, or an example. Titles, aliases, summaries, search text,
  relationships, and inferred keywords are not acceptable source evidence.
- `ruleId` must be one exact global rule ID or, for positive rows, an inclusion
  rule for the file's tag; for negative rows, an exclusion rule for that tag.
- `rationale` must be nonempty, source/rubric-entailment specific, and no more
  than 60 words.
- Reviewer IDs must be nonempty, trimmed, and distinct. Two reviewers attest to
  the source/rubric entailment; model output is not review evidence.
- One Entry/tag cell may occur only once. Conflicting polarities and repeated
  rows fail.
- Do not add derived fields, such as entry hashes, to these files.

## How the rows were reviewed

Each row has two distinct reviewers: `primary-lane-a` with `secondary-lane-c` for
200 rows, `primary-lane-b` with `secondary-lane-a` for 200, and `primary-lane-c`
with `secondary-lane-b` for 150. Rows were revised until both accepted, so the
final 550 of 550 is not an agreement rate and must not be presented as one. This
is a synthetic reference, not human gold or proof of semantic accuracy.

## Retired model panel

A panel of local models was once meant to label 1,500 Entries. It stopped after a
7-job pilot, and no released tag depends on it. Its code, protocol and hashes are
at commit `26b1f671e`, which is also needed to read the pilot's encrypted records
kept outside Git. That generation's manifest hash is
`sha256:9c134ed97d45ba4a386c00084d366a1f37f6cdb8dd0784def3b6bfddea7cdf90`.
