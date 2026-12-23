import type { Language, Translations } from './language.ts'
import type { ActionOf, Address } from './commands.ts'

export type ModelInfo = { id: string; name: string; provider: string; vision: boolean; local: boolean }
export type MemoryChange = {
  id: string
  agentId: string
  revision: number
  before: string
  after: string
  created: number
  source?: { taskId: string; turnId: string }
}
export type Preference = NonNullable<ActionOf<'agent.save'>['conditions']>[number] & {
  id: string
  revision: number
  created: number
  source?: { taskId: string; turnId: string }
}
export type Agent = Omit<ActionOf<'agent.save'>, 'kind' | 'agentId' | 'conditions'> & {
  conditions?: Preference[]
  id: string
  archived: boolean
  legacy?: { source: string; space: string; agent: string; guideHash?: string }
}
export type AgentDescription = Pick<Agent, 'name' | 'instructions'>
export type ProfileChange = {
  id: string
  agentId: string
  revision: number
  before: AgentDescription
  after: AgentDescription
  created: number
  source?: { taskId: string; turnId: string }
}
export type Method = Omit<ActionOf<'method.save'>, 'kind' | 'methodId'> & {
  id: string
  updated: number
  guide?: import('./method-guide.ts').MethodGuide
  recipe?: import('./analysis.ts').TableRecipe
  legacy?: {
    skillId: string
    ownerId: string
    scopeId?: string
    revision: number
    digest: string
    channels: string[]
  }
}
export type Schedule = Omit<ActionOf<'schedule.save'>, 'kind' | 'scheduleId' | 'sampleHash'> & {
  id: string
  next: number | null
  completed?: boolean
  checkedAt?: number
  // Initial baseline (also used by pre-upgrade monitors) moves only on success.
  lastHash?: string
  observedHash?: string
  success?: { time: number; hash?: string; taskId: string }
  retryAt?: number
  sourceWait?: string
  last?: {
    time: number
    taskId?: string
    turnId?: string
    error?: string
    hash?: string
    occurrence?: string
    manual?: boolean
    retried?: boolean
    hit?: import('./watch.ts').Hit
    superseded?: boolean
    state?: 'active' | 'done' | 'failed' | 'retry' | 'attention' | 'stopped'
  }
}
export type Resource = {
  id: string
  name: string
  size: number
  mime: string
  hash: string
  path?: string
  rootId?: string
}
export type MaterialUse = {
  resourceId: string
  name: string
  hash: string
  policy: 'current' | 'snapshot' | 'history'
  sheet?: string
  keys?: string[]
}
export type OriginalPreview = {
  indexEntry?: string
  sources?: MaterialUse[]
  path: string
  operation: 'apply' | 'undo'
  token: string
  patch: string
  before: string
  after: string
  merged: boolean
  version: number
}
export type Publication = {
  createdFile?: { dev: number; ino: number; birth: number; modified: number; mode: number }
  recall?: {
    id: string
    state: 'pending' | 'stored' | 'failed' | 'unknown'
    message?: string
    preview: string
  }
  group?: { id: string; count: number; index: number }
  original?: {
    turnId: string
    sourceId: string
    operation: OriginalPreview['operation']
    beforeId: string
    indexEntry?: string
    /** Exact application receipt being reversed, never a path search. */
    undoOf?: string
  }
  id: string
  taskId: string
  artifactId: string
  resourceId: string
  version: number
  rootId: string
  path: string
  created: number
  state: 'writing' | 'saved' | 'same' | 'failed' | 'unknown'
  code?: string
  message?: string
}
export type PublicationCheck = {
  recall?: { token: string; size: number; hash: string }
  record: Publication
  current: 'matching' | 'changed' | 'unavailable'
  file?: string
}
export type Root = { id: string; name: string; path: string }
export type Progress = { result: 'more' | 'blocked' | 'ready'; evidence: string; next?: string }
export type Goal = {
  reviewTokens?: number
  usedTokens?: number
  lastReview?: number
  incomplete?: number
  revision: number
  progress?: Progress
  reason?: string
  id: string
  text: string
  target: string
  limit: number
  attempts: number
  state: 'active' | 'review' | 'met' | 'stopped'
  evidence?: string
}
export type TaskHit = Task & {
  match?: { kind: 'tasks' | 'turns' | 'artifacts'; id: string; excerpt: string }
}
export type Remaining = {
  kind:
    'goal' | 'search' | 'action' | 'check' | 'edit' | 'delegation' | 'followup' | 'program' | 'output'
  detail: string
  translations?: Translations<{ detail: string }>
  reference?: string
  turnId?: string
}

export type OriginalReceipt = {
  turnId: string
  name: string
  stage: OriginalTarget['stage'] | 'copy'
  artifactId?: string
  sourceId?: string
}
export type Outcome = {
  originals?: OriginalReceipt[]
  state: 'replied' | 'delivered' | 'partial' | 'review' | 'pending' | 'unconfirmed' | 'not_applied'
  remaining: Remaining[]
}

export type Task = {
  outcome?: Outcome
  id: string
  agentId: string
  title: string
  model: string
  roots: string[]
  rootsRevision?: number
  pinned: boolean
  archived: boolean
  archivedWith?: string
  paused: boolean
  created: number
  updated: number
  origin: string
  active?: string
  completionCursor?: number
  followUpNotice?: {
    version: string
    title: string
    detail: string
    parts?: { target: string; message: string }
    cursor: number
  }
  status:
    | 'idle'
    | 'running'
    | 'waiting'
    | 'failed'
    | 'stopped'
    | 'done'
    | 'pending'
    | 'unconfirmed'
    | 'not_applied'
    | 'partial'
    | 'review'
  parent?: { id: string; mode: 'fork' | 'aside' | 'edit' | 'delegate'; at?: string }
  legacy?: { source: string; remoteId: string; sessionId?: string; partial: boolean; folders: string[] }
  goal?: Goal
}
export type QuestionField = {
  prompt: string
  choices: string[]
  multiple: boolean
}
export type PreparationDraft = {
  refresh?: { previous: string; path: string }[]
  name: string
  from?: string[]
  artifactId?: string
  version?: number
  issue?: string
}
export type Request = {
  /** Context available when the question was asked, separate from the human's answer. */
  basis?: {
    materials: MaterialUse[]
    sources: string[]
    editions: { id: string; name: string; version: number }[]
    more?: boolean
    changed?: string[]
  }
  // A direct question in the assistant response can hold the same Pi input.
  yielded?: true
  preparation?: {
    pendingCalls?: string[]
    goal: string
    file?: string
    parked?: boolean
    history: {
      goal: string
      user: boolean
      summary?: string
      start: number
      end?: number
      drafts?: PreparationDraft[]
      reminded?: boolean
    }[]
  }
  methodChange?: {
    base?: Pick<Method, 'id' | 'revision' | 'name'>
    draft: Pick<Method, 'name' | 'description' | 'instructions'>
    trialTaskId?: string
    saved?: Pick<Method, 'id' | 'revision' | 'name'>
  }
  originalSelection?: { label: string; rootId: string; path: string }[]
  methodSelection?: boolean
  preference?: true
  selection?: { id: string; name: string; version: string }
  decision?: import('./decisions.ts').Decision
  program?: {
    id: string
    version: string
    path: string
    signature: string
    files: string[]
    inputs?: string[]
    outputs?: string[]
  }
  decidedBy?: string
  handoff?: boolean
  windowRevision?: string
  forwarded?: { taskId: string; turnId: string; requestId: string; revision: number; attempt: number }
  verification?: {
    targets: string[]
    lines: string[]
    sourceIds: string[]
    after?: string
    parametersAt: number
    translations?: Translations<{ lines?: string[]; after?: string }>
  }
  id: string
  kind: 'question' | 'permission' | 'reconcile'
  title: string
  detail: string
  /** Optional presentation of host-authored prompts. Responses always use the
   * canonical options, even if another device shows a different language. */
  translations?: Translations<{ title: string; detail?: string }>
  options: string[]
  fields?: QuestionField[]
  revision: number
  answer?: string
  /** Only the values submitted by a person, without the assistant's field captions. */
  responses?: string[][]
  answeredAt?: number
}
export type FollowUp = {
  id: string
  turnId: string
  revision: number
  reason: 'offline' | 'connection' | 'receipt'
  state: 'waiting' | 'paused' | 'scheduled' | 'checking' | 'ready' | 'done' | 'dismissed'
  server: string
  tool: string
  subject: string
  target: string
  created: number
  updated: number
  effectId?: string
  canQuery: boolean
  lastEvent?: number
  message?: string
  proof?: Resource
}
export type Observation = {
  recovery?: boolean
  unavailable?: 'offline' | 'connection'
  jsonOffset?: number
  origin?: {
    attempt: number
    revision: number
    connection: string
    parameters?: string
    keys?: Record<string, string>
  }
  id: string
  server: string
  tool: string
  version: string
  captured: number
  resource: Resource
  content: 'reference' | 'body' | 'text' | 'empty'
  discussion: 'absent' | 'some' | 'empty' | 'unknown'
  more: boolean
  limited: boolean
}
export type WorkspaceLookup = {
  mode: 'body' | 'names'
  match?: 'identifier' | 'literal'
  rootId: string
  path: string
  query: string
  start: number
  end: number
  total: number
  searched: number
  snapshot: string
  next?: string
  skipped?: Record<string, number>
  hits?: { path: string; line: number; hash: string; query: string; ordinal: number; offset: number }[]
}
export type Step = {
  writableReadAt?: number
  pageProbe?: { edition: string; evidence: string }
  difference?: { revision: number; missing: string[]; extra: string[] }
  failure?: { request: string; reason: string; count: number }
  lookup?: WorkspaceLookup
  id: string
  name: string
  status: 'running' | 'done' | 'error' | 'waiting'
  summary: string
  reading?: import('./material.ts').Reading
}
export type Usage = {
  input: number
  output: number
  cacheRead?: number
  cacheWrite?: number
  reasoning?: number
  cost?: number
  partial?: boolean
}
export type TurnStatus =
  'queued' | 'running' | 'waiting' | 'stopping' | 'stopped' | 'failed' | 'done' | 'removed'
export type Correction = {
  // Omission keeps the current requirement, null explicitly releases it.
  required?: import('./delivery.ts').Target | null
  text: string
  files?: string[]
  revision: number
  state: 'received' | 'applied' | 'missed'
}
export type VerifiedFile = {
  reused?: { artifactId: string; reason: string }
  name: string
  version: number
  resourceId: string
  hash: string
  archive?: { name: string; hash: string; size: number }
}
export type ActionReceipt = {
  programSignature?: string
  replacedBy?: string
  received?: boolean
  reconnect?: boolean
  readback?: { status: 'pending' | 'matched' | 'different'; sourceId?: string; labels: string[] }
  manual?: boolean
  id: string
  name: string
  target?: string
  state: 'issued' | 'queued' | 'confirmed' | 'unknown' | 'denied' | 'rejected'
  attempt?: number
}
export type EvidenceCoverage = {
  decisions?: number
  notes?: number
  omitted?: number
  requirements: { turnId: string; revision: number }[]
  sources: (Omit<MaterialUse, 'policy'> & { turnId: string; policy?: MaterialUse['policy'] })[]
  superseded: string[]
  missing: string[]
  limited: boolean
}
export type ReviewItem = {
  question: string
  status: 'passed' | 'contradiction' | 'inconclusive'
  reason: string
  claim?: string
  evidence?: Review['evidence']
}
export type Review = {
  items?: ReviewItem[]
  coverage?: EvidenceCoverage
  status: 'requested' | 'checking' | 'passed' | 'contradiction' | 'inconclusive'
  claim?: string
  reason?: string
  evidence?: { resourceId: string; name: string; quote: string; offset: number }
}
export type Delegation = {
  sourceCount?: number
  cited?: string[]
  incompleteIds?: string[]
  resultLength?: number
  group: string
  taskId: string
  turnId: string
  assistant: string
  question: string
  revision: number
  attempt: number
  state: 'running' | 'waiting' | 'done' | 'failed' | 'stopped' | 'partial'
  result?: string
  sources: Resource[]
}
// The obligation exists before a tool succeeds. An observed file is a version,
// while the requested location survives a re-read, correction or restart.
export type ExpectedFile = {
  verbatimHash?: string
  awaitingEvidence?: true
  id?: string
  stale?: string[]
  name: string
  artifactId?: string
  after?: number
  program?: boolean
  state: 'pending' | 'verified' | 'cancelled'
}
export type OriginalTarget = {
  supersededBy?: string
  requested?: boolean
  pendingId?: string
  path?: string
  rootId?: string
  unread?: boolean
  unavailable?: string
  source?: Resource
  artifactId?: string
  publication?: Pick<Publication, 'id' | 'state' | 'version' | 'code' | 'message' | 'created'>
  installed?: string
  withdrawnBy?: string
  stage: 'missing' | 'draft' | 'applied' | 'undone' | 'accepted' | 'matched' | 'cancelled'
  allowCopy: boolean
}
export type Calculation = {
  duringPreparation?: true
  label: string
  expression: string
  value: string
  unit?: string
  file?: string
  at?: string
  sources?: { name: string; resourceId?: string; quote: string }[]
}
export type Turn = {
  /** A decision to use a version already read. The original author and version never change. */
  adoptions?: {
    artifactId: string
    version: number
    resourceId: string
    attempt: number
    revision: number
    reason: string
  }[]
  /** Explicit user condition on producing a result. The witness belongs to one attempt only. */
  prerequisite?: {
    request: string
    /** Explicitly named, separate preparations while waiting for a person's answer. */
    independentDrafts?: string[]
    proof?: {
      source: string
      keys: string[]
      value: string
      facts?: { source: string; field?: string; value: string }[]
      inputs: MaterialUse[]
    }
  }
  calculations?: Calculation[]
  calculationRepair?: number
  calculationGap?: string
  answerGap?: string
  noteUpdates?: { artifactId: string; noteId: string }[]
  pagePlan?: number
  pageFailures?: {
    artifactId: string
    detail: string
    action?: import('./page.ts').PageAction
    retry?: { id: string; version: number; resourceId: string; action: import('./page.ts').PageAction }
  }[]
  changes?: import('./judgments.ts').StateChange
  judgments?: import('./judgments.ts').Judgments
  proposalRepair?: number
  proposalGap?: string
  methodRepair?: number
  methodGap?: string
  preferenceRepair?: number
  preferenceGap?: string
  decisionRepair?: number
  decisionGap?: string
  priorGuides?: Resource[]
  refreshOf?: { turnId: string; path: string }
  guides?: { resource: Resource; project: string; limited?: boolean }[]
  preferences?: Pick<Preference, 'id' | 'scope' | 'target' | 'expires' | 'revision'>[]
  schedule?: { id: string; occurrence: string; retry?: boolean; hit?: import('./watch.ts').Hit }
  followUp?: string
  reviewScope?: string[]
  originalId?: string
  originals?: OriginalTarget[]
  reversal?: {
    turnId: string
    members: {
      path: string
      sourceId: string
      installed: string
      artifactId: string
      verified?: string
      issue?: string
    }[]
  }
  expected?: ExpectedFile[]
  mounted?: Resource[]
  copies?: { name: string; artifactId: string }[]
  delegations?: Delegation[]
  blocked?: {
    name: string
    key: string
    detail: string
    revision: number
    fingerprint: string
    steps: number
    count: number
    dismissed?: boolean
  }[]
  recovery?: {
    at: number
    revision: number
    attempt: number
    mode: 'waiting' | 'verify' | 'stopping' | 'changed' | 'resume'
    completed: number
    pending: string[]
    refreshed?: {
      previous: string
      current?: string
      name: string
      note: string
      rootId?: string
      through?: number
      attachment?: string
    }[]
  }
  /** Locations are hints. Prior bytes are not a current read or a write grant. */
  locations?: { rootId: string; path: string; previous: string; original?: true }[]
  workspace?: import('./changes.ts').WorkspaceInterval[]
  continueFrom?: string
  outcome?: Outcome
  review?: Review
  actions?: ActionReceipt[]
  assistants?: { id: string; name: string; revision: number; created: boolean }[]
  required?: import('./delivery.ts').Target
  analysis?: import('./analysis.ts').Analysis
  /** Language of this generated workbook, independent of the reader’s current UI. */
  outputLanguage?: Language
  // A specialized filename sent to the text writer is evidence of an
  // attempted file, distinct from the user's explicit requirement.
  rejectedFormat?: 'workbook' | 'pdf'
  repair?: { attempt: number; revision: number }
  answerRepair?: {
    revision: number
    reason: 'empty' | 'length' | 'overLimit' | 'outsideList' | 'pageEvidence' | 'receiptOnly'
  }
  windowLabel?: string
  /** Only a saved correction owns this receipt. The independent check
   * of the new bytes is still required before a successful outcome. */
  amendment?: {
    artifactId: string
    from: number
    to: number
    issue: Pick<Review, 'reason' | 'claim' | 'evidence'>
  }
  tableChecks?: import('./analysis.ts').TableCheck[]
  tableRepair?: number
  tableGaps?: { name: string; artifactId: string; version: number; detail: string }[]
  currentRepair?: number
  lookupRepair?: number
  stalled?: string
  trailGap?: { detail: string; reference?: string }
  synthesis?: {
    forced?: boolean
    detail?: string
    reason: 'cycle' | 'repeated' | 'budget' | 'requested' | 'rounds' | 'blocked' | 'polling'
    batches: number
    reads: number
  }
  // Tool progress before the latest change cannot exhaust the revised search.
  revisedAfterStep?: number
  // The first receipt retains the shape used by older clients and snapshots.
  verified?: VerifiedFile & { additional?: VerifiedFile[] }
  id: string
  taskId: string
  legacy?: { responseId: string }
  text: string
  files: string[]
  think?: boolean
  model: string
  selectedModel?: string
  status: TurnStatus
  held?: boolean
  goal?: { id: string; ordinal: number; automatic: boolean; progress?: Progress }
  revision: number
  created: number
  finished?: number
  reply: string
  steps: Step[]
  sample?: import('./material.ts').RowSample
  // Short text attachments fully supplied in the prompt, without a tool call.
  inlineText?: string[]
  sources?: Observation[]
  error?: string
  /** Presentation added when reading a task. Never written to history. */
  translations?: Translations<{ error: string }>
  requests: Request[]
  // Keep the latest entry readable by clients on protocol 1.
  correction?: Correction
  previousCorrections?: Correction[]
  skill?: { id: string; version: string; name: string }
  changedSkill?: { id: string; version: string; path?: string; detail: string }
  example?: { id: string; checks: string; results?: { text: string; passed: boolean }[] }
  lesson?: import('./learning.ts').Lesson
  experiment?: import('./learning.ts').Experiment
  methodTrial?: { taskId: string; turnId: string; requestId: string; name: string }
  method?: { id: string; name: string; revision: number }
  usage?: Usage
  attempt: number
}
export type Adjustment = {
  row: number
  order: string
  previous: { gross: number; refund: number }
  next: { gross: number; refund: number }
  total: number
}
export type Edition = {
  preparedFor?: string
  trial?: import('./page.ts').PageTrial
  inputs?: MaterialUse[]
  programSignature?: string
  /** Only the generating calculation can provide these figures. */
  report?: { rows: number; net: number; gross?: number; refund?: number }
  analysis?: import('./analysis.ts').Analysis
  /** The editable JSON needs its media to travel to another installation. */
  bundle?: true
  adjustment?: Adjustment
  attempt?: number
  revision?: number
  version: number
  resource: Resource
  created: number
  turnId?: string
}
export type Annotation = {
  id: string
  version: number
  anchor: string
  text: string
  created: number
  response?: {
    state: 'addressed' | 'question' | 'conflict'
    reason: string
    turnId: string
    version: number
  }
  resolved?: { version: number; at: number }
}
export type Artifact = {
  original?: { rootId: string; path: string }
  id: string
  taskId: string
  name: string
  kind:
    | 'file'
    | 'markdown'
    | 'workbook'
    | 'analysis'
    | 'design'
    | 'text'
    | 'image'
    | 'cut'
    | 'video'
    | 'office'
  derivedFrom?: { resource: Resource; artifactId?: string; version?: number }
  version: number
  editions: Edition[]
  notes: Annotation[]
}
export type Item = {
  carry?: Remaining[]
  followUps?: FollowUp[]
  task: Task
  turns: Turn[]
  before?: number
  resources: Resource[]
  artifacts: Artifact[]
  effects: {
    id: string
    turnId: string
    name: string
    target?: string
    state: 'issued' | 'unknown' | 'queued'
    created: number
  }[]
  cursor: number
}
export type Extension = {
  tools?: string[]
  approvalTools?: string[]
  id: string
  name: string
  source: 'skill' | 'mcp' | 'builtin' | 'plugin'
  version?: string
  documentCount?: number
  dependencies?: import('./skill-files.ts').SkillDependencies
  transport?: 'stdio' | 'http'
  temporary?: { address: string; active: boolean }
  available: boolean
  detail: string
}
export type Home = Address & {
  protocol: 1
  hostId: string
  clientId: string
  name: string
  access: 'owner' | 'control' | 'view'
  device?: Pick<import('./connect.ts').Device, 'id' | 'label' | 'approvals'>
  devicesRevision?: number
  recentChanges?: Pick<
    Task,
    'id' | 'title' | 'updated' | 'status' | 'origin' | 'completionCursor' | 'followUpNotice' | 'outcome'
  >[]
  activity?: import('./activity.ts').ActivityPage
  cursor: number
  agents: Agent[]
  canConfigureModels?: boolean
  models: ModelInfo[]
  preferred: string
  remote?: string
  tasks: Task[]
  hasMore: boolean
  history?: { agentId: string; tasks: Task[]; hasMore: boolean }
  methods: Method[]
  schedules: Schedule[]
  channels?: {
    configured: boolean
    connections?: import('./channels.ts').ChannelConnection[]
    routes: import('./channels.ts').Destination[]
    attention: boolean
  }
  roots: Root[]
  extensions: Extension[]
}
/** Progress of the current Pi generation, independent of the user's run attempt. */
export type ModelWait = {
  phase: 'answer' | 'thinking' | 'arguments' | 'retry' | 'deferred' | 'compacting'
  attempt: number
  since: number
  until?: number
}
export type Pulse =
  | { type: 'changed'; cursor: number; taskId?: string }
  | {
      type: 'live'
      taskId: string
      turnId: string
      text: string
      step?: string
      attempt: number
      /** Latest user amendment included in this generation. */
      revision?: number
      modelWait?: ModelWait
      saving?: true
    }
  | { type: 'reset'; cursor: number }
  | { type: 'revoked' }
