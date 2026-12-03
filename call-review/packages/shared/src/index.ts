export type CallPhase =
  | "home"
  | "incoming"
  | "connecting"
  | "greeting"
  | "review"
  // 복습을 마치고 대화로 넘어가는 안내(따라 말하기가 아니라 내 생각을 말하는 시간임을 알려 준다).
  | "talk-intro"
  | "free-talk"
  | "closing"
  | "complete";

export type InputMode = "voice" | "text";

export type LearningSourceType = "word" | "sentence";

export type LearningHistoryItem = {
  id: string;
  studentId: string;
  sourceType: LearningSourceType;
  sourceLabel: string;
  promptKo: string;
  answerEn: string;
  hint?: string;
  // 이 표현을 틀린 학습 차시와 그 학습 시각(ISO). 같은 표현을 여러 차시에서 틀렸다면 가장 최근 것.
  lessonLabel?: string;
  studiedAt?: string;
};

export type LearningTarget = {
  id: string;
  sourceLabel: string;
  promptKo: string;
  answerEn: string;
  hint: string;
};

export type ConversationChoice = {
  id: string;
  answerEn: string;
  meaningKo: string;
};

export type ConversationTurn = {
  id: string;
  relatedExpression: string;
  questionEn: string;
  questionMeaningKo: string;
  answerHint: string;
  previewVoiceAnswer: string;
  choices: ConversationChoice[];
};

export type FreeTalkPlan = {
  maxTurns: number;
  idleStopSeconds: number;
  turns: ConversationTurn[];
};

export type CallPlan = {
  id: string;
  studentId: string;
  title: string;
  scheduledAtLabel: string;
  estimatedMinutes: number;
  targets: LearningTarget[];
  freeTalk: FreeTalkPlan;
};

// 표현별 통화 결과. correct: 한 번에 맞힘 / hinted: 힌트 받고 맞힘(다음 통화에 한 번 더) /
// retry: 끝내 못 맞힘(복습 필요) / skipped: 넘김.
export type CallTargetOutcome = "correct" | "hinted" | "retry" | "skipped";

// 지난 통화에서 표현별로 낸 결과. 다음 통화 문항의 우선순위를 정하는 데 쓴다.
export type PracticeRecord = {
  answerEn: string;
  outcome: CallTargetOutcome;
  practicedAt: string;
};

export type BuildCallPlanInput = {
  id: string;
  studentId: string;
  scheduledAtLabel: string;
  items: LearningHistoryItem[];
  freeTalk: FreeTalkPlan;
  estimatedMinutes?: number;
  maxTargets?: number;
  practiced?: PracticeRecord[];
};

function defaultHint(sourceType: LearningSourceType): string {
  if (sourceType === "word") {
    return "첫소리를 떠올리며 영어 단어로 말해봐.";
  }
  return "핵심 동사와 시제를 먼저 확인해봐.";
}

function expressionKey(answerEn: string): string {
  return answerEn.toLowerCase().replace(/[.?!,]/g, "").replace(/\s+/g, " ").trim();
}

// study-api 학습 시각(studyDateTime)은 시간대 없는 한국 시간이다. 통화 시각(UTC ISO)과 비교할 수 있게 바꾼다.
export function kstToIso(value?: string | null): string | undefined {
  const text = value?.trim().replace(" ", "T");
  if (!text) return undefined;
  const withZone = /(Z|[+-]\d{2}:?\d{2})$/.test(text) ? text : `${text.length === 10 ? `${text}T00:00:00` : text}+09:00`;
  const date = new Date(withZone);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

export const MAX_CALL_TARGETS = 10;
const ROTATION_TARGETS = 3;

export type CallPlanSelection = {
  // new: 지난 복습 이후 새로 학습한 차시의 오답 / review: 복습 필요(틀림·넘김) / rotation: 모두 맞혀 돌아가며 다시 보기
  mode: "new" | "review" | "rotation" | "empty";
  items: LearningHistoryItem[];
};

type CallPick = { main: LearningHistoryItem[]; extra: LearningHistoryItem[] };

// 단어와 문장을 번갈아 하나씩 고른다(10문항이면 5:5). main은 이번 통화에서 꼭 볼 표현이고,
// extra는 한쪽이 모자랄 때 그 종류만 다른 종류 수만큼 채우는 표현이다(통화가 쓸데없이 길어지지 않게).
// 한쪽 종류가 아예 없거나 다 떨어지면 남은 자리는 다른 종류의 main으로 채운다. 결과는 단어 먼저, 문장 나중.
function pickWordsAndSentences(words: CallPick, sentences: CallPick, maxTargets: number): LearningHistoryItem[] {
  const pools = {
    word: { main: [...words.main], extra: [...words.extra] },
    sentence: { main: [...sentences.main], extra: [...sentences.extra] },
  };
  const picked: Record<"word" | "sentence", LearningHistoryItem[]> = { word: [], sentence: [] };
  while (picked.word.length + picked.sentence.length < maxTargets) {
    const order = picked.word.length <= picked.sentence.length ? (["word", "sentence"] as const) : (["sentence", "word"] as const);
    const type = order.find((kind) => {
      const other = kind === "word" ? "sentence" : "word";
      return pools[kind].main.length > 0 || (pools[kind].extra.length > 0 && picked[kind].length < picked[other].length);
    });
    if (!type) break;
    const pool = pools[type];
    picked[type].push((pool.main.length > 0 ? pool.main : pool.extra).shift()!);
  }
  return [...picked.word, ...picked.sentence];
}

// 출제 규칙
// 1. 새 학습 우선: 표현을 마지막으로 통화에서 연습한 뒤(또는 한 번도 연습 안 한 상태에서) 학습 차시에서 또 틀린 표현.
//    최근 학습한 차시부터, 차시 안에서는 학습 순서대로. 여러 차시를 학습했으면 모두 내되 최대 10문항.
// 2. 복습 필요: 가장 최근 통화 결과가 틀림(먼저)·힌트로 완료·넘김인 표현. 오래전에 연습한 것부터.
//    새 학습이 10문항보다 적으면 남는 자리를 이 표현으로 채우고, 새 학습이 없으면 이 표현만 최대 10문항.
// 3. 둘 다 없으면(모두 맞힘) 가장 오래전에 연습한 표현 3개를 돌아가며 다시 본다.
// 어느 경우든 단어와 문장을 반반(10문항이면 5:5) 고른다. 한 종류가 모자라면 그 종류는 다음 단계 표현
// (복습 필요 → 맞힌 표현 중 오래전에 연습한 것)으로 다른 종류 수만큼 채우고, 그래도 없으면 다른 종류로 채운다.
export function selectCallItems(
  items: LearningHistoryItem[],
  practiced: PracticeRecord[] = [],
  maxTargets = MAX_CALL_TARGETS,
): CallPlanSelection {
  const latest = new Map<string, PracticeRecord>();
  for (const record of practiced) {
    const key = expressionKey(record.answerEn);
    const seen = latest.get(key);
    if (!seen || seen.practicedAt < record.practicedAt) latest.set(key, record);
  }
  const ranked = items.map((item, order) => ({ item, order, record: latest.get(expressionKey(item.answerEn)) }));
  type Ranked = (typeof ranked)[number];

  const isFresh = ({ item, record }: Ranked) => !record || (item.studiedAt ?? "") > record.practicedAt;
  const fresh = ranked
    .filter(isFresh)
    .sort((a, b) => (b.item.studiedAt ?? "").localeCompare(a.item.studiedAt ?? "") || a.order - b.order);

  const outcomeRank = { retry: 0, hinted: 1, skipped: 2, correct: 3 } as const;
  const review = ranked
    .filter((entry) => !isFresh(entry) && entry.record!.outcome !== "correct")
    .sort(
      (a, b) =>
        outcomeRank[a.record!.outcome] - outcomeRank[b.record!.outcome] ||
        a.record!.practicedAt.localeCompare(b.record!.practicedAt) ||
        a.order - b.order,
    );

  const mastered = ranked
    .filter((entry) => !isFresh(entry) && entry.record!.outcome === "correct")
    .sort((a, b) => a.record!.practicedAt.localeCompare(b.record!.practicedAt) || a.order - b.order);

  const byType = (list: Ranked[], word: boolean) =>
    list.filter(({ item }) => (item.sourceType === "word") === word).map(({ item }) => item);
  const pick = (main: Ranked[], extra: Ranked[], limit: number) =>
    pickWordsAndSentences(
      { main: byType(main, true), extra: byType(extra, true) },
      { main: byType(main, false), extra: byType(extra, false) },
      limit,
    );

  // 종류마다 새 학습을 먼저 담고, 모자란 자리는 복습 필요 표현으로 채운다.
  if (fresh.length > 0) return { mode: "new", items: pick([...fresh, ...review], mastered, maxTargets) };
  if (review.length > 0) return { mode: "review", items: pick(review, mastered, maxTargets) };
  if (mastered.length > 0) return { mode: "rotation", items: pick(mastered, [], Math.min(ROTATION_TARGETS, maxTargets)) };
  return { mode: "empty", items: [] };
}

export function buildCallPlanFromLearningItems({
  id,
  studentId,
  scheduledAtLabel,
  items,
  freeTalk,
  estimatedMinutes = 5,
  maxTargets = MAX_CALL_TARGETS,
  practiced = [],
}: BuildCallPlanInput): CallPlan {
  // 고른 문항은 이미 단어 먼저, 문장 나중 순서다(종류 안에서는 우선순위 순).
  const selected = selectCallItems(items, practiced, maxTargets).items;

  return {
    id,
    studentId,
    title: "오늘의 5분 관리 전화",
    scheduledAtLabel,
    estimatedMinutes,
    targets: selected.map((item) => ({
      id: item.id,
      sourceLabel: item.sourceLabel,
      promptKo: item.promptKo,
      answerEn: item.answerEn,
      hint: item.hint ?? defaultHint(item.sourceType),
    })),
    freeTalk,
  };
}

const IDLE_STOP_SECONDS = 20;

function isWord(answerEn: string): boolean {
  return !answerEn.trim().includes(" ");
}

// AI 질문 생성 전까지 쓰는 결정론적 자유대화 템플릿.
// 복습 표현마다 질문 하나를 만들어, 오늘 표현을 근거로 대화한다는 원칙을 지킨다.
// 짧은 대화는 복습 문항 수와 상관없이 3번. 서버(free-talk·결과 저장)도 이 횟수까지만 받는다.
export const FREE_TALK_TURNS = 3;
// AI 질문을 만들 때 보내는 표현 수(서버 free-talk 상한과 같다). 우선순위가 높은 문항부터 보낸다.
export const FREE_TALK_EXPRESSIONS = 5;

// 복습 문항 채점. 축약형(He's = He is), 대소문자, 문장부호, 띄어쓰기 차이는 맞은 것으로 본다.
// exact: 표기까지 같음(끝 문장부호·따옴표 모양 차이만 허용) / close: 위 차이만 있음(정답 처리) / wrong: 틀림.
export type ReviewGrade = "exact" | "close" | "wrong";

const CONTRACTIONS: [RegExp, string][] = [
  [/\bcan't\b/g, "can not"],
  [/\bcannot\b/g, "can not"],
  [/\bwon't\b/g, "will not"],
  [/\bshan't\b/g, "shall not"],
  [/\bain't\b/g, "is not"],
  [/\blet's\b/g, "let us"],
  [/\bi'm\b/g, "i am"],
  [/n't\b/g, " not"],
  [/'re\b/g, " are"],
  [/'ve\b/g, " have"],
  [/'ll\b/g, " will"],
];

// 같은 말을 다르게 적는 경우(OK = Okay, 2 = two). 음성 인식이 어느 쪽으로든 적는다.
const SAME_WORDS: Record<string, string> = {
  ok: "okay",
  okey: "okay",
  zero: "0",
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
  ten: "10",
  eleven: "11",
  twelve: "12",
  thirteen: "13",
  fourteen: "14",
  fifteen: "15",
  sixteen: "16",
  seventeen: "17",
  eighteen: "18",
  nineteen: "19",
  twenty: "20",
};

// 음성 인식이 앞뒤에 붙이는 망설임 소리.
const FILLERS = new Set(["um", "umm", "uh", "uhm", "er", "erm", "hmm"]);

// 교재 정답에 섞여 오는 HTML 문자(&#39; 등)와 여러 모양의 따옴표를 보통 글자로 바꾼다.
function plainText(text: string): string {
  return text
    .replace(/&(#39|#x27|apos|rsquo|lsquo);/gi, "'")
    .replace(/&(quot|ldquo|rdquo|#34);/gi, '"')
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/[’‘`´ʼ′＇]/g, "'")
    .replace(/[“”]/g, '"');
}

// 'S·'D는 뜻이 여러 가지라(He's = He is / He has, Mom's = Mom is / 엄마의) 가능한 풀이를 모두 만든다.
const AMBIGUOUS: [RegExp, string[]][] = [
  [/^(.+)'s$/, ["$1 is", "$1 has", "$1 s"]],
  [/^(.+)'d$/, ["$1 would", "$1 had"]],
];
const MAX_VARIANTS = 32;

function answerVariants(text: string): Set<string> {
  let value = plainText(text).toLowerCase().replace(/\bo\.\s?k\b\.?/g, "okay");
  for (const [pattern, replacement] of CONTRACTIONS) value = value.replace(pattern, replacement);
  let variants = [""];
  for (const token of value.split(/\s+/).filter(Boolean)) {
    const word = token.replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "");
    const rule = AMBIGUOUS.find(([pattern]) => pattern.test(word));
    const options = rule ? rule[1].map((replacement) => word.replace(rule[0], replacement)) : [token];
    const next: string[] = [];
    for (const head of variants) for (const option of options) if (next.length < MAX_VARIANTS) next.push(`${head} ${option}`);
    variants = next;
  }
  return new Set(variants.map(canonicalWords));
}

function canonicalWords(text: string): string {
  return text
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word && !FILLERS.has(word))
    .map((word) => SAME_WORDS[word] ?? word)
    .join(" ");
}

function surfaceForm(text: string): string {
  return plainText(text).replace(/\s+/g, " ").trim().replace(/[.!?]+$/, "");
}

function sameMeaningForm(answer: string, expected: string): boolean {
  const answers = answerVariants(answer);
  const expecteds = answerVariants(expected);
  for (const value of answers) {
    if (expecteds.has(value)) return true;
    // 띄어쓰기만 다른 경우(T-shirt = tshirt, every day = everyday)
    const joined = value.replace(/\s+/g, "");
    for (const target of expecteds) if (joined && joined === target.replace(/\s+/g, "")) return true;
  }
  return false;
}

// 교재 정답이 "Hi./Hello."처럼 여러 개면 그중 하나만 맞아도 된다.
function expectedOptions(expected: string): string[] {
  const options = plainText(expected).split(/\s*\/\s*/).map((option) => option.trim()).filter(Boolean);
  return options.length > 1 ? [expected, ...options] : [expected];
}

export function gradeReviewAnswer(answer: string, expected: string): ReviewGrade {
  if (!answer.trim()) return "wrong";
  const options = expectedOptions(expected);
  if (options.some((option) => surfaceForm(answer) === surfaceForm(option))) return "exact";
  return options.some((option) => sameMeaningForm(answer, option)) ? "close" : "wrong";
}

// ---- 영어 한 줄 일기 ----
// 학생이 오늘 있었던 일을 한국어(글·말)나 사진으로 알려 주면 AI가 영어 일기 문장 3개(쉬움·보통·도전)를 추천하고,
// 고른 문장을 듣고 따라 말한 뒤 하루 한 줄로 저장한다. 담당 교사가 보고 댓글을 남기며, 다음 전화에서 다시 연습한다.

export const DIARY_MOODS = [
  { key: "happy", emoji: "😊", label: "좋았어" },
  { key: "excited", emoji: "😆", label: "신났어" },
  { key: "yummy", emoji: "😋", label: "맛있었어" },
  { key: "proud", emoji: "😎", label: "뿌듯했어" },
  { key: "tired", emoji: "😴", label: "피곤했어" },
  { key: "sad", emoji: "😢", label: "속상했어" },
] as const;
export type DiaryMood = (typeof DIARY_MOODS)[number]["key"];

export const DIARY_LEVEL_LABELS = { easy: "쉬움", standard: "보통", challenge: "도전" } as const;
export type DiaryLevel = keyof typeof DIARY_LEVEL_LABELS;

// BFF diary.ts DiaryEntryView와 같다.
export type DiaryEntry = {
  id: string;
  date: string;
  source: "text" | "voice" | "photo";
  noteKo: string | null;
  mood: DiaryMood | null;
  sentenceEn: string;
  meaningKo: string;
  level: DiaryLevel;
  usedWord: string | null;
  practice: { attempts: number; passed: boolean; heard?: string };
  createdAt: string;
  updatedAt: string;
  teacherComment?: { body: string; teacherName: string | null; at: string };
  commentReadAt?: string;
};

export const DIARY_CALL_LABEL = "일기 문장";
const DIARY_RECENT_DAYS = 7;

// 다음 전화에서 다시 말해 볼 일기: 최근 7일 일기 중, 쓴(고친) 뒤로 아직 통화에서 연습하지 않은 가장 최근 것 하나.
export function pickDiaryForCall(entries: DiaryEntry[], practiced: PracticeRecord[] = [], now = new Date()): DiaryEntry | null {
  const since = new Date(now.getTime() - DIARY_RECENT_DAYS * 24 * 60 * 60 * 1000).toISOString();
  return (
    [...entries]
      .filter((entry) => entry.updatedAt >= since)
      .sort((a, b) => b.date.localeCompare(a.date))
      .find(
        (entry) =>
          !practiced.some(
            (record) => expressionKey(record.answerEn) === expressionKey(entry.sentenceEn) && record.practicedAt > entry.updatedAt,
          ),
      ) ?? null
  );
}

// 통화 문항 맨 뒤(문장 복습 뒤)에 일기 문장을 넣는다. 문항 수 상한(10)은 지킨다.
export function addDiaryTarget(targets: LearningTarget[], entry: DiaryEntry | null, maxTargets = MAX_CALL_TARGETS): LearningTarget[] {
  if (!entry || targets.some((target) => expressionKey(target.answerEn) === expressionKey(entry.sentenceEn))) return targets;
  return [
    ...targets.slice(0, maxTargets - 1),
    {
      id: `diary-${entry.id}`,
      sourceLabel: DIARY_CALL_LABEL,
      promptKo: entry.meaningKo,
      answerEn: entry.sentenceEn,
      hint: "내가 쓴 영어 일기 문장이에요. 다시 듣고 따라 말해 보세요.",
    },
  ];
}

// ---- 영어 한 줄 일기: 듣고 따라 말하기 ----

// 따라 말하기 결과. 문장 단어마다 말했는지(순서대로 맞은 단어) 표시하고, 거의 다 말했으면 통과.
export type RepeatResult = { words: { text: string; said: boolean }[]; ratio: number; passed: boolean };

// 주어+'s는 대부분 is로 말한다(It's = It is). 소유격(Mom's)은 그대로 둔다.
const PRONOUN_IS = /\b(it|that|he|she|what|there|here|who|where|this)'s\b/g;

function repeatWords(text: string): string[] {
  let value = plainText(text).toLowerCase().replace(PRONOUN_IS, "$1 is");
  for (const [pattern, replacement] of CONTRACTIONS) value = value.replace(pattern, replacement);
  return canonicalWords(value).split(" ").filter(Boolean);
}

export function repeatMatch(expected: string, heard: string): RepeatResult {
  const tokens = expected.trim().split(/\s+/).filter(Boolean);
  // 화면 낱말(token) 하나가 여러 비교 낱말이 될 수 있다(didn't → did not).
  const want = tokens.flatMap((token, index) => repeatWords(token).map((word) => ({ word, index })));
  if (want.length === 0) return { words: tokens.map((text) => ({ text, said: false })), ratio: 0, passed: false };
  if (gradeReviewAnswer(heard, expected) !== "wrong") {
    return { words: tokens.map((text) => ({ text, said: true })), ratio: 1, passed: true };
  }
  const have = repeatWords(heard);
  // 최장 공통 부분열로 순서대로 말한 낱말을 찾는다.
  const table = Array.from({ length: want.length + 1 }, () => new Array<number>(have.length + 1).fill(0));
  for (let i = want.length - 1; i >= 0; i -= 1) {
    for (let j = have.length - 1; j >= 0; j -= 1) {
      table[i]![j] = want[i]!.word === have[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  const matched = new Set<number>();
  for (let i = 0, j = 0; i < want.length && j < have.length; ) {
    if (want[i]!.word === have[j]) {
      matched.add(i);
      i += 1;
      j += 1;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) i += 1;
    else j += 1;
  }
  const missedTokens = new Set(want.filter((_, position) => !matched.has(position)).map(({ index }) => index));
  const missing = want.length - matched.size;
  return {
    words: tokens.map((text, index) => ({ text, said: !missedTokens.has(index) && want.some((item) => item.index === index) })),
    ratio: matched.size / want.length,
    // 짧은 문장은 한 낱말, 긴 문장은 다섯 낱말에 하나까지 빠져도 통과.
    passed: missing <= Math.max(1, Math.floor(want.length * 0.2)),
  };
}

function letters(text: string): string {
  return plainText(text).toLowerCase().replace(/[^a-z0-9]/g, "");
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length]!;
}

// 철자만 살짝 틀린 답(schol → school). 다른 단어로 보지 않고 철자를 다시 보게 한다.
export function isNearSpelling(answer: string, expected: string): boolean {
  const a = letters(answer);
  const b = letters(expected);
  if (!a || !b || a === b) return false;
  return editDistance(a, b) <= (b.length <= 5 ? 1 : 2);
}

// 틀린 답이 정답에 얼마나 가까운지. 가까우면 "거의 맞혔어요", 멀면 다른 위로 말을 고른다.
export function isCloseMiss(answer: string, expected: string): boolean {
  if (isNearSpelling(answer, expected)) return true;
  const want = canonicalWords(plainText(expected).toLowerCase()).split(" ").filter(Boolean);
  if (want.length < 2) return false;
  const have = new Set(canonicalWords(plainText(answer).toLowerCase()).split(" "));
  return want.filter((word) => have.has(word)).length / want.length >= 0.6;
}

// 틀린 답에서 고칠 곳 표시. 내 답 낱말 중 정답에 없거나 순서가 어긋난 것은 wrong,
// 정답 낱말이 빠진 자리(그 자리에 다른 말도 하지 않은 곳)는 gap(___)으로 넣는다. 빠진 낱말 자체는 알려 주지 않는다.
export type AnswerMark = { text: string; wrong: boolean; gap?: boolean };

export function markAnswerWords(answer: string, expected: string): AnswerMark[] {
  const tokens = plainText(answer).trim().split(/\s+/).filter(Boolean);
  const have = tokens.flatMap((token, index) => repeatWords(token).map((word) => ({ word, index })));
  let best: { marks: AnswerMark[]; matched: number; misses: number } | null = null;
  for (const option of expectedOptions(expected)) {
    const want = repeatWords(option);
    // 최장 공통 부분열로 정답 순서대로 맞게 말한 낱말을 찾는다.
    const table = Array.from({ length: want.length + 1 }, () => new Array<number>(have.length + 1).fill(0));
    for (let i = want.length - 1; i >= 0; i -= 1) {
      for (let j = have.length - 1; j >= 0; j -= 1) {
        table[i]![j] = want[i] === have[j]!.word ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
      }
    }
    const matched = new Set<number>();
    const gaps = new Set<number>();
    let skipped = false;
    let extra = false;
    const closeSegment = (beforeToken: number) => {
      if (skipped && !extra) gaps.add(beforeToken);
      skipped = false;
      extra = false;
    };
    for (let i = 0, j = 0; i < want.length || j < have.length; ) {
      if (i < want.length && j < have.length && want[i] === have[j]!.word) {
        closeSegment(have[j]!.index);
        matched.add(j);
        i += 1;
        j += 1;
      } else if (j < have.length && (i >= want.length || table[i]![j + 1]! >= table[i + 1]![j]!)) {
        extra = true;
        j += 1;
      } else {
        skipped = true;
        i += 1;
      }
    }
    closeSegment(tokens.length);
    const wrongTokens = new Set(have.filter((_, position) => !matched.has(position)).map(({ index }) => index));
    const marks: AnswerMark[] = [];
    tokens.forEach((text, index) => {
      if (gaps.has(index)) marks.push({ text: "___", wrong: true, gap: true });
      marks.push({ text, wrong: wrongTokens.has(index) });
    });
    if (gaps.has(tokens.length)) marks.push({ text: "___", wrong: true, gap: true });
    const misses = wrongTokens.size + gaps.size;
    if (!best || matched.size > best.matched || (matched.size === best.matched && misses < best.misses)) {
      best = { marks, matched: matched.size, misses };
    }
  }
  return best?.marks ?? tokens.map((text) => ({ text, wrong: true }));
}

// 문장 문항을 글자로 답할 때는 빈칸 단어만 써도 된다(문장 전체를 써도 된다).
export function blankAnswerTarget(answerEn: string): string {
  return sentenceBlanks(answerEn).blanks.join(" ");
}

// 음성 인식에 미리 알려 줄 정답(Azure 구문 목록). 아이가 작게·빨리 말해도 정답 쪽으로 알아듣게 한다
// (실험: "I'm good at drawing." → 힌트 없이 "I'm gonna try.", 힌트를 주면 정답). 틀리게 말한 답을 정답으로 바꾸지는 않았다.
// 정답이 "Hi./Hello."처럼 여럿이면 모두, 문장이면 빈칸 단어도 함께 준다.
const MAX_SPEECH_HINTS = 6;

export function speechHintsFor(answerEn: string): string[] {
  const options = plainText(answerEn)
    .split(/\s*\/\s*/)
    .map((option) => option.replace(/\s+/g, " ").trim())
    .filter((option) => option && /[A-Za-z]/.test(option) && !/[가-힣]/.test(option));
  const hints = new Set<string>(options);
  for (const option of options) {
    if (!isSentence(option)) continue;
    const blank = blankAnswerTarget(option);
    if (blank) hints.add(blank);
  }
  return [...hints].slice(0, MAX_SPEECH_HINTS);
}

// 소리가 같은 단어. 음성 인식은 정답 힌트를 줘도 단어 하나만 들으면 흔한 쪽(pair·flower·night)으로 적어서,
// 바르게 말해도 틀렸다고 나왔다. 말로 답한 단어 문항에서만 정답으로 본다(글자로 쓴 답은 철자를 그대로 채점한다).
const HOMOPHONE_GROUPS: string[][] = [
  ["pear", "pair", "pare"], ["flour", "flower"], ["knight", "night"], ["right", "write"], ["sea", "see"],
  ["son", "sun"], ["meat", "meet"], ["hour", "our"], ["know", "no"], ["knew", "new"], ["hear", "here"],
  ["eight", "ate"], ["one", "won"], ["blue", "blew"], ["bear", "bare"], ["deer", "dear"], ["tail", "tale"],
  ["mail", "male"], ["week", "weak"], ["road", "rode"], ["buy", "by", "bye"], ["wear", "where"],
  ["weather", "whether"], ["hole", "whole"], ["piece", "peace"], ["plain", "plane"], ["sail", "sale"],
  ["steal", "steel"], ["stair", "stare"], ["break", "brake"], ["cell", "sell"], ["cent", "scent", "sent"],
  ["flu", "flew"], ["fair", "fare"], ["hair", "hare"], ["heal", "heel"], ["hi", "high"], ["knot", "not"],
  ["made", "maid"], ["rain", "reign"], ["wait", "weight"], ["way", "weigh"], ["wood", "would"],
  ["toe", "tow"], ["tea", "tee"], ["waist", "waste"], ["allowed", "aloud"], ["berry", "bury"],
  ["board", "bored"], ["cereal", "serial"], ["dew", "due"], ["die", "dye"], ["fir", "fur"],
  ["groan", "grown"], ["guessed", "guest"], ["herd", "heard"], ["higher", "hire"], ["in", "inn"],
  ["eye", "i"], ["missed", "mist"], ["pail", "pale"], ["pain", "pane"], ["passed", "past"],
  ["poor", "pour", "pore"], ["principal", "principle"], ["scene", "seen"], ["sole", "soul"], ["some", "sum"],
  ["stake", "steak"], ["tide", "tied"], ["threw", "through"], ["which", "witch"], ["whine", "wine"],
  ["wail", "whale"], ["yolk", "yoke"], ["ant", "aunt"], ["band", "banned"], ["chews", "choose"],
];
const HOMOPHONES = new Map<string, Set<string>>();
for (const group of HOMOPHONE_GROUPS) for (const word of group) HOMOPHONES.set(word, new Set(group));

function singleWord(text: string): string | null {
  const words = plainText(text)
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/^[^a-z']+|[^a-z']+$/g, ""))
    .filter((word) => word && !FILLERS.has(word));
  return words.length === 1 ? words[0]! : null;
}

// 들은 단어가 정답과 소리만 같은 단어면 정답을 돌려준다. 아니면 들은 그대로 돌려준다.
export function heardAsAnswer(heard: string, answerEn: string): string {
  const said = singleWord(heard);
  if (!said) return heard;
  for (const option of expectedOptions(answerEn)) {
    const want = singleWord(option);
    if (want && want !== said && HOMOPHONES.get(want)?.has(said)) return option.trim();
  }
  return heard;
}

// 단어 문항에서 음성 인식이 붙인 문장 꼴(첫 글자 대문자, 끝 마침표)을 걷어 낸다: "Bread." → "bread".
// 정답이 대문자로 시작하면(Monday, Korea) 첫 글자는 그대로 둔다. 내 답이 I로 시작해도 그대로 둔다.
export function tidyHeardWord(heard: string, answerEn: string): string {
  if (isSentence(answerEn)) return heard;
  const text = heard.trim().replace(/[\s.!?。]+$/, "");
  const answerStartsLower = /^[^A-Za-z]*[a-z]/.test(answerEn.trim());
  if (!answerStartsLower || /^I(?:\b|')/.test(text)) return text;
  return text.replace(/^([^A-Za-z]*)([A-Z])/, (_, head: string, letter: string) => head + letter.toLowerCase());
}

export function gradeSentenceTyped(answer: string, answerEn: string): ReviewGrade {
  const whole = gradeReviewAnswer(answer, answerEn);
  if (whole !== "wrong") return whole;
  return gradeReviewAnswer(answer, blankAnswerTarget(answerEn));
}

// 욕설·나쁜 말 걸러내기. 학생 답(말·글자)에 있으면 채점·AI로 보내지 않고 주의를 준다.
// 정상 단어를 잘못 잡지 않도록 영어는 단어 단위로, 한국어는 띄어쓰기를 지운 뒤 확실한 표현만 찾는다.
const BAD_ENGLISH =
  /\b(f+u+c+k+\w*|f[*#@]+c?k\w*|f[*#]{2,}\w*|motherf\w+|shit|shits|shitty|shitting|bullshit|s[*#]{2,}t|bitch|bitches|bitchy|b[*#]{2,}h|asshole|assholes|a[*#]{2,}hole|bastards?|dickheads?|pussy|cunts?|sluts?|whores?|fag|fags|faggots?|retards?|retarded|nigga|niggas|nigger|niggers|wtf|stfu|dumbass|jackass|piss off|son of a bitch|kill yourself|kys)\b/i;
const BAD_KOREAN = [
  "씨발", "시발", "씨바", "씨팔", "ㅅㅂ", "ㅆㅂ", "병신", "븅신", "ㅂㅅ", "개새끼", "개새기", "새끼야", "존나", "좆",
  "지랄", "ㅈㄹ", "미친놈", "미친년", "미친새끼", "닥쳐", "꺼져", "엿먹어", "썅", "염병", "느금마", "니애미",
];

export function containsBadWords(text: string): boolean {
  const plain = plainText(text);
  const english = plain.toLowerCase().replace(/[0]/g, "o").replace(/[1!]/g, "i").replace(/[3]/g, "e").replace(/[$]/g, "s").replace(/@(?=\w)/g, "a");
  if (BAD_ENGLISH.test(plain) || BAD_ENGLISH.test(english)) return true;
  // 욕과 글자가 겹치는 보통 낱말(시발점·시발역)은 먼저 지운다.
  const compact = plain.replace(/[\s.,!?~^*_\-]/g, "").replace(/시발(점|역)/g, "");
  return BAD_KOREAN.some((word) => compact.includes(word));
}

export const BAD_WORDS_FEEDBACK = "앗, 그런 말은 쓰지 않아요. 바르고 고운 말로 다시 대답해 볼까요?";

// 복습 한 문항에서 답할 수 있는 횟수. 1·2번째 오답에는 힌트를 주고, 3번째 오답이면 정답을 알려 주고 넘어간다.
export const MAX_REVIEW_ATTEMPTS = 3;

// 영어 알파벳 이름 뒤 조사: m(엠)·n(엔)만 받침이 있어 "으로", 나머지(l·r은 ㄹ 받침)는 "로".
function letterWithRo(letter: string): string {
  return `${letter}${/^[mn]$/i.test(letter) ? "으로" : "로"}`;
}

function answerWords(answerEn: string): string[] {
  return answerEn.trim().replace(/[.!?]+$/, "").split(/\s+/).filter(Boolean);
}

function firstLetter(answerEn: string): string {
  return answerEn.trim().match(/[A-Za-z]/)?.[0]?.toLowerCase() ?? "";
}

// 문장 복습은 본학습처럼 베플리가 읽어 주는 문장을 따라 말하되, 핵심 단어 1~2개를 비워 보여 준다.
// 비우는 단어: 관사·대명사·be동사 같은 기능어가 아닌 3글자 이상 단어 중 긴 것(짧은 문장 1개, 6단어 이상 2개).
const FUNCTION_WORDS = new Set(
  ("a an the is am are was were be been being do does did to of in on at for from with by about into over under " +
    "and or but so if then than i you he she it we they me him her us them my your his its our their mine yours " +
    "this that these those there here what who when where why how which can could will would shall should may might must " +
    "not no yes have has had very too also just some any all one").split(" "),
);
const BLANK = "_____";

export function isSentence(answerEn: string): boolean {
  return !isWord(answerEn);
}

export function sentenceBlanks(answerEn: string): { masked: string; blanks: string[] } {
  const tokens = answerEn.trim().split(/\s+/).filter(Boolean);
  const cores = tokens.map((token) => token.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, ""));
  const candidates = cores
    .map((core, index) => ({ core, index }))
    .filter(({ core }) => /^[A-Za-z]{3,}$/.test(core) && !FUNCTION_WORDS.has(core.toLowerCase()));
  const pool = candidates.length > 0 ? candidates : cores.map((core, index) => ({ core, index })).filter(({ core }) => /^[A-Za-z]{2,}$/.test(core));
  const count = tokens.length >= 6 ? 2 : 1;
  const picked = new Set(
    [...pool]
      .sort((a, b) => b.core.length - a.core.length || b.index - a.index)
      .slice(0, count)
      .map(({ index }) => index),
  );
  const masked = tokens.map((token, index) => (picked.has(index) ? token.replace(cores[index]!, BLANK) : token)).join(" ");
  const blanks = [...picked].sort((a, b) => a - b).map((index) => cores[index]!);
  return { masked, blanks };
}

// 단어 — 1번째 오답: 길이로 감을 잡게 하고, 2번째 오답: 철자 모양(g _ _ d)을 보여 준다. 정답 전체는 말하지 않는다.
// 문장 — 1번째 오답: 빈칸 단어의 첫 글자, 2번째 오답: 말할 때는 문장 전체를 보여 주고 따라 읽게 하고,
// 글자로 답할 때는 빈칸 단어의 철자 모양(c _ _ _ _)을 보여 준다.
export function reviewHint(answerEn: string, level: 1 | 2, mode: "speak" | "type" = "speak"): string {
  const words = answerEn.trim().split(/\s+/).filter(Boolean);
  if (words.length <= 1) {
    const word = answerEn.trim().replace(/[.!?]+$/, "");
    const letters = word.replace(/[^A-Za-z]/g, "");
    if (level === 1) return `${letters.length}글자짜리 영어 단어예요. 뜻을 다시 떠올려 볼까요?`;
    const shape = [...word].map((char, index) => (index === 0 || !/[A-Za-z]/.test(char) ? char : "_")).join(" ");
    return `${letterWithRo(firstLetter(word))} 시작해요. ${shape}`;
  }
  const { blanks } = sentenceBlanks(answerEn);
  if (level === 1) {
    const starts = blanks.map((word) => `"${word[0]!.toLowerCase()}…"`);
    return mode === "type"
      ? `빈칸 단어는 ${starts.join(", ")}로 시작해요. 빈칸 단어만 써도 돼요.`
      : `빈칸 단어는 ${starts.join(", ")}로 시작해요. 다시 듣고 문장 전체를 말해 보세요.`;
  }
  if (mode === "type") {
    const shapes = blanks.map((word) => [...word].map((char, index) => (index === 0 ? char.toLowerCase() : "_")).join(" "));
    return `빈칸 단어 모양이에요. ${shapes.join(" / ")}`;
  }
  return `문장을 보고 그대로 따라 읽어 보세요. ${answerEn.trim()}`;
}

// 뜻은 맞지만 이번 레슨에서 배운 표현이 아닐 때(good 자리에 nice). 오답으로 세지 않고 다시 말해 보게 한다.
export function alternativeAnswerMessage(answer: string, answerEn: string): string {
  const words = answerWords(answerEn);
  if (words.length <= 1) {
    return `"${answer.trim().replace(/[.!?]+$/, "")}"도 맞는 말이에요! 그런데 이번 레슨에서는 ${letterWithRo(firstLetter(answerEn))} 시작하는 단어를 찾고 있어요.`;
  }
  return `뜻은 잘 통해요! 이번 레슨에서 배운 문장으로 다시 말해 볼까요? "${words[0]} …"로 시작해요.`;
}

// AI 질문을 못 만들 때 쓰는 결정론적 짧은 대화. 복습 표현을 그대로 묻거나 퀴즈처럼 쓰지 않는다.
// 학생에게 바로 물을 수 있는 질문 문장(Do you like movies?)이 있으면 그것으로, 없으면 하루 이야기로 대화한다.
export function pickTalkTopic(targets: LearningTarget[]): LearningTarget | undefined {
  return targets.find((target) => {
    const text = target.answerEn.trim();
    return !isWord(text) && text.endsWith("?") && /\byou\b/i.test(text);
  });
}

const DAILY_TALK_QUESTION = "How was your day today?";

function turn(id: string, relatedExpression: string, questionEn: string, questionMeaningKo: string, answerHint: string, choices: [string, string][]): ConversationTurn {
  return {
    id,
    relatedExpression,
    questionEn,
    questionMeaningKo,
    answerHint,
    previewVoiceAnswer: choices[0]![0],
    choices: choices.map(([answerEn, meaningKo], index) => ({ id: `${id}-${"abc"[index]}`, answerEn, meaningKo })),
  };
}

export function buildTemplateFreeTalk(targets: LearningTarget[]): FreeTalkPlan {
  const topic = pickTalkTopic(targets);
  const expression = topic?.answerEn.trim() ?? DAILY_TALK_QUESTION;

  const opening = topic
    ? turn("talk-1", expression, expression, topic.promptKo, "Yes나 No로 시작해서 한 문장으로 말해 봐요.", [
        ["Yes, I do.", "응, 그래."],
        ["No, I don't.", "아니, 안 그래."],
        ["A little.", "조금."],
      ])
    : turn("talk-1", expression, expression, "오늘 하루 어땠어?", "It was…로 시작해서 한 문장으로 말해 봐요.", [
        ["It was good.", "좋았어."],
        ["It was fun.", "재미있었어."],
        ["I was a little tired.", "조금 피곤했어."],
      ]);

  // 앱이 학생 대답 뒤에 "Okay." 같은 맞장구를 먼저 말하므로, 후속 질문은 맞장구 없이 바로 묻는다.
  const followUps: ConversationTurn[] = topic
    ? [
        turn("talk-2", expression, "Can you tell me more about that?", "그것에 대해 조금 더 말해 줄래?", "I like…나 It is…로 한 문장 더 말해 봐요.", [
          ["I like it a lot.", "나는 그게 정말 좋아."],
          ["It is fun.", "재미있어."],
          ["I'm not sure.", "잘 모르겠어."],
        ]),
        turn("talk-3", expression, "Why do you think so?", "왜 그렇게 생각해?", "Because…로 시작해 봐요.", [
          ["Because it is fun.", "재미있으니까."],
          ["Because I like it.", "좋아하니까."],
          ["I don't know.", "모르겠어."],
        ]),
      ]
    : [
        turn("talk-2", expression, "What did you do after school?", "학교 끝나고 뭐 했어?", "I played…나 I went to…로 말해 봐요.", [
          ["I played games.", "게임을 했어."],
          ["I went to an academy.", "학원에 갔어."],
          ["I did my homework.", "숙제를 했어."],
        ]),
        turn("talk-3", expression, "What do you want to do this weekend?", "이번 주말에는 뭐 하고 싶어?", "I want to…로 시작해 봐요.", [
          ["I want to go to the park.", "공원에 가고 싶어."],
          ["I want to watch a movie.", "영화를 보고 싶어."],
          ["I want to sleep a lot.", "푹 자고 싶어."],
        ]),
      ];

  const turns = [opening, ...followUps].slice(0, FREE_TALK_TURNS);
  return { maxTurns: turns.length, idleStopSeconds: IDLE_STOP_SECONDS, turns };
}

export type CallReport = {
  callId: string;
  studentId: string;
  completedAtLabel: string;
  reviewedCount: number;
  needsReviewCount: number;
  expressions: string[];
  coachComment: string;
};

export type TeacherCallRow = {
  id: string;
  studentLabel: string;
  status: "예정" | "완료" | "재통화 필요";
  scheduledAtLabel: string;
  focusLabel: string;
  followUpLabel: string;
};

// 저장된 지난 통화 결과. 마이페이지에서 눌러 그날의 리포트를 다시 본다.
export type PastCallReport = {
  endedAt: string;
  finishReason: "completed" | "stopped" | "no-response";
  reviewedCount: number;
  targets: {
    id: string;
    sourceLabel: string;
    promptKo: string;
    answerEn: string;
    outcome: CallTargetOutcome;
    learnerAnswer?: string;
  }[];
  // 짧은 대화: 베플리 질문과 내 대답(리포트에서 대화 형식으로 다시 본다).
  conversation: { questionEn: string; answer: string }[];
  // 짧은 대화가 끝난 뒤 베플리가 남긴 피드백(교사 리포트에도 같은 글이 보인다).
  talkFeedback?: string;
};

export type CallHistoryEntry = {
  id: string;
  completedAtLabel: string;
  focusLabel: string;
  resultLabel: string;
  expressions: string[];
  report?: PastCallReport;
};

export type TeacherScheduleSettings = {
  studentLabel: string;
  weekdays: string[];
  time: string;
  callsPerWeek: number;
  reminderMinutesBefore: number;
  managedBy: "teacher";
};
