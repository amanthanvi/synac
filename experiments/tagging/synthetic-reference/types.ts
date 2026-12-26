export const TAG_IDS = [
  'T01',
  'T02',
  'T03',
  'T04',
  'T05',
  'T06',
  'T07',
  'T08',
  'T09',
  'T10',
  'T11',
] as const;

export type TagId = (typeof TAG_IDS)[number];
export type Polarity = 'positive' | 'negative';

export type RubricRule = Readonly<{
  id: string;
  text: string;
}>;

export type RubricAnchor = Readonly<{
  id: string;
  entryReference: string;
  polarity: Polarity;
}>;

export type TagRubric = Readonly<{
  id: TagId;
  slug: string;
  name: string;
  definition: string;
  inclusionRules: readonly RubricRule[];
  exclusionRules: readonly RubricRule[];
  anchors: readonly RubricAnchor[];
}>;

export type FrozenRubric = Readonly<{
  schemaVersion: 'synac-tag-rubric-v2';
  taxonomyVersion: '2';
  protocolVersion: 'synac-ai-adjudication-v1';
  globalRules: readonly RubricRule[];
  tags: readonly TagRubric[];
}>;

export type ClassificationSense = Readonly<{
  key: string;
  order: number;
  label: string | null;
  expandedForm: string | null;
  definitionText: string;
  examples: readonly string[];
  sourceSlugs: readonly string[];
}>;

export type ClassificationEntry = Readonly<{
  key: string;
  entryType: 'TERM' | 'ACRONYM';
  slug: string;
  title: string;
  aliases: readonly string[];
  summaryText: string | null;
  senses: readonly ClassificationSense[];
}>;

export type HashedClassificationEntry = Readonly<{
  entry: ClassificationEntry;
  entryHash: string;
}>;

export type ReviewedControlRow = Readonly<{
  entryKey: string;
  polarity: Polarity;
  ruleId: string;
  senseKey: string;
  quote: string;
  rationale: string;
  primaryReviewer: string;
  secondaryReviewer: string;
}>;

export type ReviewedControlFile = Readonly<{
  schemaVersion: 'synac-reviewed-controls-v1';
  tagId: TagId;
  tagSlug: string;
  rows: readonly ReviewedControlRow[];
}>;

export type ReviewedControlFileBinding = Readonly<{
  tagId: TagId;
  tagSlug: string;
  fileName: string;
  fileHash: string;
  rowCount: number;
}>;

export type LoadedReviewedControl = Readonly<{
  tagId: TagId;
  tagSlug: string;
  fileHash: string;
  row: ReviewedControlRow;
}>;

export type LoadedReviewedControls = Readonly<{
  files: readonly ReviewedControlFileBinding[];
  rows: readonly LoadedReviewedControl[];
}>;
