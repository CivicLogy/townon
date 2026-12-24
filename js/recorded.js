// Content loading, recorded results for the starter sentences, and the on-phone topic guess used without a server.

// Kept in step with content/*.json; used only when those files cannot be loaded.
const BACKUP_TOPICS = [
  { id: 'park', name: '공원과 나무' },
  { id: 'parking', name: '주차 공간' },
  { id: 'playground', name: '놀이터' },
  { id: 'library', name: '도서관' },
  { id: 'sports', name: '운동할 곳' },
  { id: 'market', name: '동네 시장' },
  { id: 'seaside', name: '바닷가 산책길' },
];
const BACKUP_PLACES = [
  ['apartment', '아파트'], ['shops', '상가'], ['villa', '빌라 골목'], ['market', '시장'], ['home', '우리 집 앞'],
  ['crossroads', '사거리'], ['sea', '바닷가'], ['factory', '공장'], ['park', '공원'],
].map(([id, name]) => ({ id, name }));
const BACKUP_STARTERS = [
  ['주말에 시간이 비면', '공원에서 산책하고 싶어요', 'park'],
  ['우리 동네에 없는 건', '바다 보며 걷는 길이에요', 'seaside'],
  ['동네에서 하나만 먼저 고친다면', '저녁에는 맨날 골목길에 주차할 곳이 없어요', 'parking'],
].map(([text, ending, topic]) => ({
  text, endings: [{ text: ending, result: { status: 'match', topic, candidates: [topic] } }],
}));

const WORDS = {
  park: ['공원', '나무', '꽃', '잔디', '녹지', '그늘', '숲'],
  parking: ['주차', '차 댈', '차를 댈', '차 세울', '자동차'],
  playground: ['놀이터', '미끄럼틀', '그네', '아이들', '뛰어놀', '놀 곳'],
  library: ['도서관', '책', '공부', '독서', '열람실'],
  sports: ['운동', '체육', '헬스', '농구', '축구', '배드민턴', '자전거', '수영', '러닝'],
  market: ['시장', '가게', '마트', '상점', '식당', '카페', '편의점', '장보', '장 보'],
  seaside: ['바다', '바닷', '해변', '해안', '산책'],
};

async function getJSON(url) {
  for (let tries = 0; ; tries++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 5000);
    try {
      const res = await fetch(url, { signal: ctl.signal });
      if (!res.ok) throw new Error(url + ' ' + res.status);
      return await res.json();
    } catch (e) {
      if (tries) throw e;
    } finally {
      clearTimeout(timer);
    }
  }
}

// The neighbour's worry and the three ways to settle it. A topic whose texts are missing or broken gets these, which fit any place.
function withNeighbor(topic) {
  const { neighbor, answers } = topic;
  if (neighbor && Array.isArray(answers) && answers.length === 3 && answers.every((a) => a && a.text && a.card)) return topic;
  const wish = `${topic.name}, 꼭 있으면 해요. 단,`;
  return {
    ...topic,
    neighbor: '좋긴 한데 세금이 많이 들까 걱정이에요.',
    answers: [
      { text: '작게 먼저 해 보기', card: `${wish} 작게 먼저 해 봐 주세요.` },
      { text: '주민 의견부터 모으기', card: `${wish} 주민 의견부터 모아 주세요.` },
      { text: '있는 곳을 고쳐 쓰기', card: `${wish} 있는 곳을 고쳐 써 주세요.` },
    ],
  };
}

// -> {topics: Map(id -> topic with neighbor and answers [{text, card}]), places: Map(id -> {id, name}), starters: [{text, endings: [{text, result}]}]}. Never rejects.
export async function loadContent(base) {
  const [t, x] = await Promise.all([
    getJSON(base + 'topics.json').catch(() => ({})),
    getJSON(base + 'starters.json').then((d) => d.starters).catch(() => null),
  ]);
  const places = new Map((t.places && t.places.length ? t.places : BACKUP_PLACES).map((p) => [p.id, p]));
  const topics = new Map((t.topics && t.topics.length ? t.topics : BACKUP_TOPICS).map((topic) => [topic.id, withNeighbor(topic)]));
  const starters = (x && x.length ? x : BACKUP_STARTERS)
    .map((s) => ({ text: s.text, endings: s.endings.filter((e) => topics.has(e.result.topic)) }));
  return { topics, places, starters };
}

export function recordedResult(text, content) {
  for (const s of content.starters) {
    const hit = s.endings.find((e) => `${s.text} ${e.text}` === text);
    if (hit) return { candidates: [], ...hit.result };
  }
  return null;
}

// What the town shows, as one word for town.js: 'library' (on its usual tile), 'library@factory' (there instead),
// '@villa' (a place alone: its tile comes up, nothing new is built), null (nothing).
const KEPT = ['sea', 'crossroads'];              // no building takes the place of these
export function spotOf(topic, place) {
  if (!topic) return place ? '@' + place : null;
  // The seaside walk belongs to the sea; "시장이 없어요" names the wish, not a place.
  return !place || topic === 'seaside' || place === topic || KEPT.includes(place) ? topic : `${topic}@${place}`;
}

// Word matching only offers topics to tap; it never decides one by itself. Without a hit there is nothing to offer.
export function localGuess(text, content) {
  const scored = Object.keys(WORDS)
    .filter((id) => content.topics.has(id))
    .map((id) => ({ id, n: WORDS[id].filter((w) => text.includes(w)).length }))
    .filter((s) => s.n)
    .sort((a, b) => b.n - a.n)
    .map((s) => s.id);
  return { status: 'unsure', topic: null, place: null, candidates: scored.slice(0, 3) };
}
