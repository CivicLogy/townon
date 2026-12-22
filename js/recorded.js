// Content loading, recorded results for the starter sentences, and the on-phone topic guess used without a server.

// Kept in step with content/*.json; used only when those files cannot be loaded.
const BACKUP_TOPICS = [
  { id: 'streetlight', name: '골목 가로등' },
  { id: 'crosswalk', name: '안전한 횡단보도' },
  { id: 'bench', name: '쉴 수 있는 의자' },
  { id: 'trash', name: '쓰레기통' },
  { id: 'park', name: '공원과 나무' },
  { id: 'parking', name: '주차 공간' },
  { id: 'bus', name: '버스 정류장' },
  { id: 'playground', name: '놀이터' },
  { id: 'library', name: '도서관' },
  { id: 'sports', name: '운동할 곳' },
  { id: 'market', name: '가게와 시장' },
  { id: 'seaside', name: '바닷가 산책길' },
];
const BACKUP_STARTERS = [
  ['주말에 시간이 비면', '나무 사이를 걷고 싶어요', 'park'],
  ['우리 동네에 없는 건', '바다 보며 걷는 길이에요', 'seaside'],
  ['동네에서 하나만 먼저 고친다면', '밤에 깜깜한 골목길이요', 'streetlight'],
].map(([text, ending, topic]) => ({
  text, endings: [{ text: ending, result: { status: 'match', topic, candidates: [topic] } }],
}));

const WORDS = {
  streetlight: ['가로등', '어두', '어둡', '깜깜', '캄캄', '조명', '불빛', '밤길', '골목', '무서', '무섭'],
  crosswalk: ['횡단보도', '건널목', '신호등', '건너', '과속', '스쿨존', '통학'],
  bench: ['의자', '벤치', '앉', '쉴', '쉬어', '다리 아', '다리가 아'],
  trash: ['쓰레기', '휴지통', '분리수거', '재활용', '담배꽁초', '냄새', '지저분'],
  park: ['공원', '나무', '꽃', '잔디', '녹지', '그늘', '숲'],
  parking: ['주차', '차 댈', '차를 댈', '차 세울', '자동차'],
  bus: ['버스', '정류장', '배차', '환승', '대중교통', '지하철'],
  playground: ['놀이터', '미끄럼틀', '그네', '아이들', '뛰어놀', '놀 곳'],
  library: ['도서관', '책', '공부', '독서', '열람실'],
  sports: ['운동', '체육', '헬스', '농구', '축구', '배드민턴', '자전거', '수영', '러닝'],
  market: ['시장', '가게', '마트', '상점', '식당', '카페', '편의점', '장보', '장 보'],
  seaside: ['바다', '바닷', '해변', '해안', '산책'],
};
const COMMON = ['streetlight', 'bench', 'park'];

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

// -> {topics: Map(id -> topic with neighbor and answers [{text, card}]), starters: [{text, endings: [{text, result}]}]}. Never rejects.
export async function loadContent(base) {
  const [t, x] = await Promise.all([
    getJSON(base + 'topics.json').then((d) => d.topics).catch(() => null),
    getJSON(base + 'starters.json').then((d) => d.starters).catch(() => null),
  ]);
  const topics = new Map((t && t.length ? t : BACKUP_TOPICS).map((topic) => [topic.id, withNeighbor(topic)]));
  const starters = (x && x.length ? x : BACKUP_STARTERS)
    .map((s) => ({ text: s.text, endings: s.endings.filter((e) => topics.has(e.result.topic)) }));
  return { topics, starters };
}

export function recordedResult(text, content) {
  for (const s of content.starters) {
    const hit = s.endings.find((e) => `${s.text} ${e.text}` === text);
    if (hit) return { candidates: [], ...hit.result };
  }
  return null;
}

// Word matching only offers topics to tap; it never decides one by itself.
export function localGuess(text, content) {
  const scored = Object.keys(WORDS)
    .filter((id) => content.topics.has(id))
    .map((id) => ({ id, n: WORDS[id].filter((w) => text.includes(w)).length }))
    .filter((s) => s.n)
    .sort((a, b) => b.n - a.n)
    .map((s) => s.id);
  const rest = [...COMMON, ...content.topics.keys()].filter((id) => content.topics.has(id));
  return { status: 'unsure', topic: null, candidates: [...new Set([...scored, ...rest])].slice(0, 3) };
}
