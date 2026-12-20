import { describe, it, expect } from 'vitest';
import { diffSentence } from './diffEngine';
import { computeNextReview, isDueForReview } from './srsEngine';
import {
  buildLessonFromText,
  parseLessonJson,
  getLessonJsonTemplate,
  splitSentences,
} from './lessonImporter';
import { aggregateShadowingScores, scoreSpokenSentence } from './speechScoring';
import { buildUpcomingOrder } from './audioEngine';
import {
  buildAutoStages,
  filterCachedBooksAndLessons,
  getLessonsForBook,
  makeLessonKey,
  parseCurriculumConfig,
  resolveLesson,
} from '../config/curriculum';
import {
  concatPcmSegments,
  concatPcmSegmentsWithTimeline,
  encodePcmToWav,
  trimPcmSilence,
} from './audioMerger';
import {
  alignAudioToTargetSentences,
  alignSentencesWithWhisperWords,
  autoSegmentBySilence,
  computeAutoSliceBoundaries,
  findSpeechIslandsInRange,
  groupWhisperChunksIntoSentences,
  refineBoundsWithLrcAnchors,
  snapSegmentsToSilence,
} from './audioSlicer';
import { splitAudioIntoSpeechWindows } from './audioVad';
import { parseLrcContent } from './lrcParser';

describe('diffSentence 听写与默写比对引擎', () => {
  it('完全匹配时应忽略大小写和标点差异并给出 100% 准确率', () => {
    const res = diffSentence('Last week, I went to the theatre!', 'last week i went to the theatre');
    expect(res.isExactMatch).toBe(true);
    expect(res.accuracy).toBe(100);
    expect(res.tokens.every((t) => t.status === 'correct')).toBe(true);
  });

  it('存在拼写错误与漏词时应精准标出 wrong 与 missing', () => {
    const res = diffSentence('I had a very good seat.', 'I has a good seat');
    expect(res.isExactMatch).toBe(false);
    expect(res.tokens.some((t) => t.status === 'wrong' && t.expected === 'had')).toBe(true);
    expect(res.tokens.some((t) => t.status === 'missing' && t.word === 'very')).toBe(true);
    expect(res.accuracy).toBeLessThan(100);
  });
});

describe('srsEngine 艾宾浩斯遗忘曲线调度', () => {
  it('good 反馈应推进间隔天数，forgot 反馈应重置为 1 天', () => {
    const now = 1_700_000_000_000;
    const step1 = computeNextReview(0, 'good', now);
    expect(step1.nextStep).toBe(1);
    expect(step1.intervalDays).toBe(2);

    const reset = computeNextReview(3, 'forgot', now);
    expect(reset.nextStep).toBe(0);
    expect(reset.intervalDays).toBe(1);

    expect(isDueForReview(now - 1000, now)).toBe(true);
    expect(isDueForReview(step1.nextReviewAt, now)).toBe(false);
  });
});

describe('lessonImporter 课文一键导入与关卡生成', () => {
  it('应能从纯文本自动切句并生成完整四关数据结构', () => {
    const lesson = buildLessonFromText({
      bookId: 'nce-2',
      id: 3,
      title: 'Please send me a card',
      zhTitle: '请给我寄一张明信片',
      enText: 'Postcards always spoil my holidays. Last summer, I went to Italy.',
      zhText: '明信片总搅得我假日不得安宁。去年夏天，我去了意大利。',
    });
    expect(lesson.bookId).toBe('nce-2');
    expect(lesson.id).toBe(3);
    expect(lesson.isPlayable).toBe(true);
    expect(lesson.sentences).toHaveLength(2);
    expect(lesson.grammarClozes.length).toBeGreaterThan(0);
    expect(lesson.syntaxOrders.length).toBeGreaterThan(0);
  });

  it('粘贴多段英文或句号后无空格时，应按英文句号精准断句且保护缩写', () => {
    const raw = `Last week Mr. Smith went to the theatre.He had a good seat!\nThe play was 3.5 hours long. "I can't hear a word!" he said.`;
    const res = splitSentences(raw, false);
    expect(res).toEqual([
      'Last week Mr. Smith went to the theatre.',
      'He had a good seat!',
      'The play was 3.5 hours long.',
      '"I can\'t hear a word!" he said.',
    ]);
  });

  it('应能解析标准单课 JSON 模板', () => {
    const raw = getLessonJsonTemplate('nce-3', 4);
    const parsedList = parseLessonJson(raw);
    expect(parsedList).toHaveLength(1);
    expect(parsedList[0].bookId).toBe('nce-3');
    expect(parsedList[0].id).toBe(4);
    expect(parsedList[0].isPlayable).toBe(true);
    expect(parsedList[0].sentences.length).toBeGreaterThan(0);
  });
});

describe('speechScoring 口语跟读多维打分引擎', () => {
  it('完整准确跟读应给出 S 级高分与全绿 exact 标记', () => {
    const report = scoreSpokenSentence(
      'Last week I went to the theatre.',
      'last week i went to the theatre',
      3000
    );
    expect(report.mode).toBe('scored');
    expect(report.overall).toBeGreaterThanOrEqual(93);
    expect(report.grade).toBe('S');
    expect(report.words.every((w) => w.status === 'exact')).toBe(true);
  });

  it('近似音或轻微偏差应标记 close，漏读词应标记 missed', () => {
    const report = scoreSpokenSentence(
      'I had a very good seat.',
      'I had a very good',
      2500
    );
    expect(report.mode).toBe('scored');
    expect(report.words.some((w) => w.word === 'seat' && w.status === 'missed')).toBe(true);
    expect(report.completeness).toBeLessThan(100);
  });

  it('未识别到人声时应平滑降级为 self-check 模式', () => {
    const report = scoreSpokenSentence('Excuse me!', '');
    expect(report.mode).toBe('self-check');
    expect(report.overall).toBe(0);
  });

  it('复读汇总引擎应正确计算整篇平均分、等级与薄弱句列表', () => {
    const r0 = scoreSpokenSentence('It was Sunday.', 'it was sunday', 1400);
    const r1 = scoreSpokenSentence('I never get up early on Sundays.', 'i never get up', 2500);
    const summary = aggregateShadowingScores({ 0: r0, 1: r1 }, [0, 1]);
    expect(summary.scoredCount).toBe(2);
    expect(summary.totalCount).toBe(2);
    expect(summary.overall).toBeGreaterThan(50);
    expect(summary.weakSentenceIndices).toContain(1);
  });
});

describe('audioEngine 播放预缓存队列排序', () => {
  it('播放第 i 句时应将 i+1、i+2 等后续句子排在最前面优先缓存', () => {
    const order = buildUpcomingOrder(['s1', 's2', 's3', 's4', 's5'], 1);
    expect(order).toEqual(['s3', 's4', 's5', 's1', 's2']);
  });
});

describe('curriculum 通用教材配置引擎', () => {
  it('应按任意总课数自动生成阶段分组并支持解析自定义教材配置包', () => {
    const stages = buildAutoStages(25, 10);
    expect(stages).toHaveLength(3);
    expect(stages[2].range).toEqual([21, 25]);

    const config = parseCurriculumConfig(
      JSON.stringify({
        books: [{ id: 'ielts-1', shortName: '雅思精听', name: '雅思真题精听', totalLessons: 15 }],
        lessons: [
          {
            bookId: 'ielts-1',
            id: 1,
            unit: 1,
            title: 'Campus Tour',
            zhTitle: '校园导览',
            sentences: [{ id: 's1', en: 'Welcome to the campus.', zh: '欢迎来到校园。' }],
          },
        ],
      })
    );
    expect(config.books[0].id).toBe('ielts-1');
    expect(config.books[0].stages.length).toBeGreaterThan(0);
    expect(config.lessons[0].isPlayable).toBe(true);
  });

  it('严格执行云端按需勾选缓存原则：无本地缓存课文的教材与未缓存课号绝不返回空壳占位数据', () => {
    const books = [
      {
        id: 'empty-book',
        shortName: '空壳教材',
        name: '未下载教材',
        enName: '',
        totalLessons: 96,
        description: '',
        stages: buildAutoStages(96, 24),
      },
      {
        id: 'cached-book',
        shortName: '已勾选教材',
        name: '已缓存教材',
        enName: '',
        totalLessons: 50,
        description: '',
        stages: buildAutoStages(50, 25),
      },
    ];

    const cachedLessons = {
      [makeLessonKey('cached-book', 1)]: {
        bookId: 'cached-book',
        id: 1,
        unit: 1,
        title: 'Lesson One',
        zhTitle: '第一课',
        grammarFocus: [],
        isPlayable: true,
        sentences: [{ id: 's1', en: 'Hello there.', zh: '你好。' }],
        grammarClozes: [],
        syntaxOrders: [],
      },
      [makeLessonKey('orphan-book', 2)]: {
        bookId: 'orphan-book',
        id: 2,
        unit: 1,
        title: 'Orphan',
        zhTitle: '孤儿课',
        grammarFocus: [],
        isPlayable: true,
        sentences: [{ id: 's2', en: 'Orphan sentence.', zh: '孤儿句。' }],
        grammarClozes: [],
        syntaxOrders: [],
      },
    };

    const sanitized = filterCachedBooksAndLessons(books, cachedLessons);
    expect(sanitized.books).toHaveLength(1);
    expect(sanitized.books[0].id).toBe('cached-book');
    expect(Object.keys(sanitized.customLessons)).toEqual([makeLessonKey('cached-book', 1)]);

    // 已缓存教材仅返回真实缓存的 1 课，绝不伪造其余 49 课空壳占位卡
    const list = getLessonsForBook(sanitized.books[0], sanitized.customLessons);
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(1);

    // 未缓存的课号直接返回 undefined
    expect(resolveLesson(sanitized.books, 'cached-book', 2, sanitized.customLessons)).toBeUndefined();
    expect(resolveLesson(sanitized.books, 'empty-book', 1, sanitized.customLessons)).toBeUndefined();
  });
});

describe('audioMerger 多句录音无缝拼接与 WAV 编码', () => {
  it('应按指定句间静音间隔拼接 PCM 并产出合法 RIFF/WAVE Blob', async () => {
    const seg1 = new Float32Array([0.2, 0.4, 0.6]);
    const seg2 = new Float32Array([-0.2, -0.5]);
    const merged = concatPcmSegments([seg1, seg2], 10, 0.5); // 5个静音采样点
    expect(merged.length).toBe(3 + 5 + 2);
    expect(merged[0]).toBeCloseTo(0.2);
    expect(merged[4]).toBe(0);
    expect(merged[8]).toBeCloseTo(-0.2);

    const wavBlob = encodePcmToWav(merged, 16000);
    expect(wavBlob.type).toBe('audio/wav');
    expect(wavBlob.size).toBe(44 + merged.length * 2);
  });

  it('应能裁剪单句首尾冗余静音并输出每句准确起始时间轴', () => {
    const noisy = new Float32Array([0, 0, 0, 0, 0.5, 0.3, 0, 0, 0, 0]);
    const trimmed = trimPcmSilence(noisy, 100, 0.01, 0.01); // pad = 1 sample
    expect(trimmed.length).toBeLessThan(noisy.length);

    const { startTimes } = concatPcmSegmentsWithTimeline(
      [new Float32Array(100), new Float32Array(200)],
      100,
      0.2
    );
    expect(startTimes[0]).toBe(0);
    expect(startTimes[1]).toBeCloseTo(1.2);
  });
});

describe('audioSlicer 根据文章自动静音谷点裁剪', () => {
  it('应准确在两段语音之间的静音谷点处切分出与句子数一致的片段', () => {
    // 构造 200 帧 (每帧 0.02s = 总长 4.0s)：
    // 10..90 帧为第一句声音，90..115 帧为句间静音谷，115..190 帧为第二句声音
    const energies = new Float32Array(200);
    for (let i = 10; i < 90; i++) energies[i] = 0.4;
    for (let i = 115; i < 190; i++) energies[i] = 0.4;

    const bounds = computeAutoSliceBoundaries(
      energies,
      0.02,
      4.0,
      ['Last week I went to the theatre.', 'I had a very good seat.'],
      0
    );
    expect(bounds).toHaveLength(2);
    // 切点应落在 90..115 帧 (1.8s ~ 2.3s) 静音谷内
    expect(bounds[0].endSec).toBeGreaterThanOrEqual(1.8);
    expect(bounds[0].endSec).toBeLessThanOrEqual(2.3);
    expect(bounds[1].startSec).toBe(bounds[0].endSec);
  });

  it('Whisper 词级强制对齐应自动跳过开头旁白并精准锁定正文每句起止时间', () => {
    const mockWhisperChunks = [
      // 开头 0~5.5s 为教材标题旁白，应被自动跳过
      { text: ' Lesson', timestamp: [0.2, 0.8] as [number, number] },
      { text: ' one.', timestamp: [0.8, 1.3] as [number, number] },
      { text: ' A', timestamp: [1.5, 1.7] as [number, number] },
      { text: ' private', timestamp: [1.7, 2.3] as [number, number] },
      { text: ' conversation.', timestamp: [2.3, 3.2] as [number, number] },
      // 正文第 1 句 (6.0s ~ 8.5s)
      { text: ' Last', timestamp: [6.0, 6.4] as [number, number] },
      { text: ' week', timestamp: [6.4, 6.8] as [number, number] },
      { text: ' I', timestamp: [6.8, 7.0] as [number, number] },
      { text: ' went', timestamp: [7.0, 7.4] as [number, number] },
      { text: ' to', timestamp: [7.4, 7.6] as [number, number] },
      { text: ' the', timestamp: [7.6, 7.8] as [number, number] },
      { text: ' theatre.', timestamp: [7.8, 8.5] as [number, number] },
      // 正文第 2 句 (9.2s ~ 11.0s)
      { text: ' I', timestamp: [9.2, 9.4] as [number, number] },
      { text: ' had', timestamp: [9.4, 9.7] as [number, number] },
      { text: ' a', timestamp: [9.7, 9.9] as [number, number] },
      { text: ' good', timestamp: [9.9, 10.3] as [number, number] },
      { text: ' seat.', timestamp: [10.3, 11.0] as [number, number] },
    ];

    const aligned = alignSentencesWithWhisperWords(
      ['Last week I went to the theatre.', 'I had a good seat.'],
      mockWhisperChunks,
      12.0
    );

    expect(aligned).toHaveLength(2);
    // 第 1 句自动跳过 0~5.5s 旁白，精准落在 5.9s ~ 8.6s 左右
    expect(aligned[0].startSec).toBeGreaterThanOrEqual(5.8);
    expect(aligned[0].startSec).toBeLessThanOrEqual(6.1);
    expect(aligned[0].endSec).toBeGreaterThanOrEqual(8.4);
    expect(aligned[0].endSec).toBeLessThanOrEqual(8.7);
    expect(aligned[0].confidence).toBe(100);
    // 第 2 句精准落在 9.1s ~ 11.1s
    expect(aligned[1].startSec).toBeGreaterThanOrEqual(9.0);
    expect(aligned[1].endSec).toBeGreaterThanOrEqual(10.9);
    expect(aligned[1].confidence).toBe(100);
  });

  it('按 Whisper 自然句切分应根据句末标点与长停顿精确成句', () => {
    const chunks = [
      { text: ' Hello', timestamp: [0.5, 0.9] as [number, number] },
      { text: ' world.', timestamp: [0.9, 1.4] as [number, number] },
      { text: ' How', timestamp: [1.8, 2.0] as [number, number] },
      { text: ' are', timestamp: [2.0, 2.2] as [number, number] },
      { text: ' you?', timestamp: [2.2, 2.6] as [number, number] },
    ];
    const grouped = groupWhisperChunksIntoSentences(chunks, 3.0);
    expect(grouped).toHaveLength(2);
    expect(grouped[0].en).toBe('Hello world.');
    expect(grouped[1].en).toBe('How are you?');
    expect(grouped[0].endSec).toBeLessThanOrEqual(grouped[1].startSec);
  });

  it('VAD 预分段应将 78s 长音频在静音停顿处切分为多个 <=20s 的单调不重叠语音段，且保留开头标题', () => {
    const sr = 16000;
    const totalSec = 78;
    const pcm = new Float32Array(sr * totalSec);
    // 模拟真实新概念 2 第 1 课结构：标题(0.5~3s)、提问(4.5~12s)、正文每句约 3s 间隔 0.9s
    const speechRanges: Array<[number, number]> = [
      [0.5, 3.0],
      [4.5, 12.0],
      [14.0, 17.5],
      [18.5, 22.0],
      [23.0, 26.5],
      [27.5, 31.0],
      [32.0, 36.0],
      [37.0, 41.0],
      [42.0, 46.5],
      [47.5, 52.0],
      [53.0, 58.0],
      [59.0, 65.0],
      [66.0, 72.0],
      [73.0, 77.2],
    ];
    for (const [s, e] of speechRanges) {
      for (let i = Math.floor(s * sr); i < Math.floor(e * sr); i++) {
        pcm[i] = 0.25 * Math.sin(i * 0.1);
      }
    }

    const windows = splitAudioIntoSpeechWindows(pcm, sr);
    expect(windows.length).toBeGreaterThanOrEqual(4);
    // 开头 0.5s~3.0s 标题段必须被完整覆盖，绝不丢失
    expect(windows[0].startSec).toBeLessThanOrEqual(0.5);
    for (let i = 0; i < windows.length; i++) {
      expect(windows[i].endSec - windows[i].startSec).toBeLessThanOrEqual(20.5);
      if (i > 0) {
        expect(windows[i].startSec).toBeGreaterThanOrEqual(windows[i - 1].endSec - 0.01);
      }
    }
    expect(windows[windows.length - 1].endSec).toBeGreaterThanOrEqual(77.2);
  });
});

describe('parseLrcContent LRC 字幕解析引擎', () => {
  it('应解析标准英文 LRC 与同行双语、同时间戳双语并提取标题', () => {
    const lrc = `
[ti:A private conversation]
[ar:New Concept English]
[00:05.20]Last week I went to the theatre.
[00:05.20]上星期我去看戏。
[00:09.50]I had a very good seat. | 我的座位很好。
[00:13.00]The play was very interesting.
`;
    const res = parseLrcContent(lrc, 18.0);
    expect(res.title).toBe('A private conversation');
    expect(res.segments).toHaveLength(3);
    expect(res.segments[0]).toEqual({
      en: 'Last week I went to the theatre.',
      zh: '上星期我去看戏。',
      startSec: 5.2,
      endSec: 9.5,
    });
    expect(res.segments[1]).toEqual({
      en: 'I had a very good seat.',
      zh: '我的座位很好。',
      startSec: 9.5,
      endSec: 13.0,
    });
    expect(res.segments[2]).toEqual({
      en: 'The play was very interesting.',
      zh: '',
      startSec: 13.0,
      endSec: 18.0,
    });
  });
});

describe('数字等价比对兼容（1 与 one、5,000 与 five thousand）', () => {
  it('听写比对应将 1 与 one、5,000 与 five thousand 视为完全匹配', () => {
    const r1 = diffSentence('I have 1 apple.', 'I have one apple.');
    expect(r1.isExactMatch).toBe(true);
    expect(r1.accuracy).toBe(100);

    const r2 = diffSentence('Things happened 5,000 years ago.', 'Things happened five thousand years ago.');
    expect(r2.isExactMatch).toBe(true);
    expect(r2.accuracy).toBe(100);

    const r3 = diffSentence('She was the first student.', 'She was the 1st student.');
    expect(r3.isExactMatch).toBe(true);
  });
});

describe('autoSegmentBySilence 纯静音谷自由自动断句', () => {
  it('应按静音停顿长度自动切分出对应语音片段且时间单调不重叠', () => {
    const sr = 16000;
    const totalSec = 10;
    const pcm = new Float32Array(sr * totalSec);
    // 3 段清晰人声，中间间隔 0.8s 静音
    const ranges: Array<[number, number]> = [
      [0.4, 2.6],
      [3.4, 5.8],
      [6.6, 9.2],
    ];
    for (const [s, e] of ranges) {
      for (let i = Math.floor(s * sr); i < Math.floor(e * sr); i++) {
        pcm[i] = 0.25 * Math.sin(i * 0.12);
      }
    }

    const segs = autoSegmentBySilence(pcm, sr, totalSec, { minSilenceSec: 0.45 });
    expect(segs).toHaveLength(3);
    expect(segs[0].startSec).toBeLessThanOrEqual(0.45);
    expect(segs[0].endSec).toBeGreaterThanOrEqual(2.6);
    expect(segs[1].startSec).toBeGreaterThanOrEqual(segs[0].endSec);
    expect(segs[2].startSec).toBeGreaterThanOrEqual(segs[1].endSec);
    expect(segs[2].endSec).toBeGreaterThanOrEqual(9.1);
    // 确认起终点没有粘连，保留了句间无波静音空隙
    expect(segs[1].startSec - segs[0].endSec).toBeGreaterThan(0.2);
  });

  it('snapSegmentsToSilence 应将偏到波形上的切点精准吸附回平坦无波静音区', () => {
    const sr = 16000;
    const totalSec = 10;
    const pcm = new Float32Array(sr * totalSec);
    const ranges: Array<[number, number]> = [
      [0.5, 2.8],
      [3.8, 6.2],
      [7.2, 9.4],
    ];
    for (const [s, e] of ranges) {
      for (let i = Math.floor(s * sr); i < Math.floor(e * sr); i++) {
        pcm[i] = 0.28 * Math.sin(i * 0.12);
      }
    }

    // 模拟 LRC 切偏且粘连的初始边界（例如 3.9 切进了第 2 句波形里）
    const snapped = snapSegmentsToSilence(pcm, sr, totalSec, [
      { startSec: 0, endSec: 3.9 },
      { startSec: 3.9, endSec: 6.1 },
      { startSec: 6.1, endSec: 10 },
    ]);

    expect(snapped).toHaveLength(3);
    // 第 1 句终点和第 2 句起点应回到 2.8~3.8 的静音区，而不是 3.9
    expect(snapped[0].endSec).toBeLessThanOrEqual(3.2);
    expect(snapped[1].startSec).toBeGreaterThanOrEqual(3.4);
    expect(snapped[1].startSec).toBeLessThanOrEqual(3.85);
    // 第 2 句终点和第 3 句起点应回到 6.2~7.2 的静音区
    expect(snapped[1].endSec).toBeLessThanOrEqual(6.5);
    expect(snapped[2].startSec).toBeGreaterThanOrEqual(6.8);
    expect(snapped[2].startSec).toBeLessThanOrEqual(7.25);
  });

  it('alignAudioToTargetSentences 应自动合并句内短停顿，确保段数 100% 等于目标句数', () => {
    const sr = 16000;
    const totalSec = 10;
    const pcm = new Float32Array(sr * totalSec);
    // 4 个语音岛，但中间两个岛之间只有 0.35s 短停顿（同一句内停顿），目标句数 = 3
    const ranges: Array<[number, number]> = [
      [0.4, 2.0],
      [3.0, 4.4],
      [4.75, 6.2],
      [7.4, 9.2],
    ];
    for (const [s, e] of ranges) {
      for (let i = Math.floor(s * sr); i < Math.floor(e * sr); i++) {
        pcm[i] = 0.25 * Math.sin(i * 0.12);
      }
    }

    const aligned = alignAudioToTargetSentences(pcm, sr, totalSec, [
      'Lesson 5.',
      'Listen to the tape then answer this question.',
      'Good morning.',
    ]);

    expect(aligned).toHaveLength(3);
    // 第 2 段应自动合并 [3.0, 4.4] 和 [4.75, 6.2]
    expect(aligned[1].startSec).toBeLessThanOrEqual(3.0);
    expect(aligned[1].endSec).toBeGreaterThanOrEqual(6.2);
    // 第 3 段应精准覆盖 [7.4, 9.2]
    expect(aligned[2].startSec).toBeLessThanOrEqual(7.4);
    expect(aligned[2].endSec).toBeGreaterThanOrEqual(9.2);
  });

  it('LRC 锚点精修与自由断句应自动剔除结尾孤立的“叮”提示音', () => {
    const sr = 16000;
    const totalSec = 10;
    const pcm = new Float32Array(sr * totalSec);
    // 第 1 句 [0.5, 2.5]，第 2 句 [3.5, 6.2]，停顿 1.1s 后响一声 0.35s 的“叮” [7.3, 7.65]
    const ranges: Array<[number, number]> = [
      [0.5, 2.5],
      [3.5, 6.2],
      [7.3, 7.65],
    ];
    for (const [s, e] of ranges) {
      for (let i = Math.floor(s * sr); i < Math.floor(e * sr); i++) {
        pcm[i] = 0.25 * Math.sin(i * 0.14);
      }
    }

    const refined = snapSegmentsToSilence(pcm, sr, totalSec, [
      { startSec: 0.4, endSec: 3.1 },
      { startSec: 3.1, endSec: 10.0 },
    ]);
    expect(refined).toHaveLength(2);
    // 第 2 句终点应落在 6.2 附近，绝不能把 7.3~7.65 的“叮”包进去
    expect(refined[1].endSec).toBeGreaterThanOrEqual(6.15);
    expect(refined[1].endSec).toBeLessThanOrEqual(6.55);

    const autoSegs = autoSegmentBySilence(pcm, sr, totalSec, { minSilenceSec: 0.45 });
    expect(autoSegs).toHaveLength(2);
    expect(autoSegs[1].endSec).toBeLessThanOrEqual(6.55);
  });

  it('当 LRC 锚点偏晚落入下句波形内时，应优先吸附到左侧句间大静音而非右侧词间小缝隙', () => {
    const sr = 16000;
    const totalSec = 24;
    const pcm = new Float32Array(sr * totalSec);
    // 复现 NCE1 L3 #04/#05 真实场景：
    // #04: 11.7~14.2 | 句间大静音 14.2~16.7 (2.5s) | #05: 16.7~17.8 + 0.2s词间缝隙 + 18.0~20.0
    const ranges: Array<[number, number]> = [
      [11.7, 14.2],
      [16.7, 17.8],
      [18.0, 20.0],
      [22.1, 23.2],
    ];
    for (const [s, e] of ranges) {
      for (let i = Math.floor(s * sr); i < Math.floor(e * sr); i++) {
        pcm[i] = 0.26 * Math.sin(i * 0.13);
      }
    }

    // LRC 原始锚点：17.56 落在了 16.7~17.8 波形内部（偏晚 0.86s）
    const refined = snapSegmentsToSilence(pcm, sr, totalSec, [
      { startSec: 11.71, endSec: 17.56 },
      { startSec: 17.56, endSec: 22.0 },
      { startSec: 22.0, endSec: 24.0 },
    ]);

    expect(refined).toHaveLength(3);
    // #04 必须在 14.2~14.5 结束，绝不能把 16.7~17.8 吃进来
    expect(refined[0].endSec).toBeGreaterThanOrEqual(14.2);
    expect(refined[0].endSec).toBeLessThanOrEqual(14.55);
    // #05 必须完整包含 16.7~20.0
    expect(refined[1].startSec).toBeLessThanOrEqual(16.7);
    expect(refined[1].startSec).toBeGreaterThanOrEqual(15.2);
    expect(refined[1].endSec).toBeGreaterThanOrEqual(20.0);
    expect(refined[1].endSec).toBeLessThanOrEqual(20.4);
  });

  it('当英音 MP3 相比美音 LRC 存在累计 +5s 语速漂移且末尾有片尾提示音时，DP 应精准对齐全部句子', () => {
    const sr = 16000;
    const totalSec = 32;
    const pcm = new Float32Array(sr * totalSec);
    // 6 句英音 MP3 真实波形（比 LRC 慢 ~20%）+ 末尾 27~28s 有一声“叮”
    const realRanges: Array<[number, number]> = [
      [1.2, 2.4],
      [3.5, 4.8],
      [6.2, 9.6],
      [11.4, 14.2],
      [16.2, 19.6],
      [21.5, 23.4],
      [26.8, 27.3], // 末尾孤立“叮”
    ];
    for (const [s, e] of realRanges) {
      for (let i = Math.floor(s * sr); i < Math.floor(e * sr); i++) {
        pcm[i] = 0.25 * Math.sin(i * 0.12);
      }
    }

    // 美音 LRC 时间戳（语速更快，最后一句比真实英音早了近 4 秒）
    const lrcAnchors = [
      { startSec: 0.8, endSec: 2.9 },
      { startSec: 2.9, endSec: 5.5 },
      { startSec: 5.5, endSec: 9.8 },
      { startSec: 9.8, endSec: 13.5 },
      { startSec: 13.5, endSec: 17.5 },
      { startSec: 17.5, endSec: 32.0 },
    ];

    const aligned = snapSegmentsToSilence(pcm, sr, totalSec, lrcAnchors);
    expect(aligned).toHaveLength(6);
    // 验证第 5、6 句克服了 3~4s 累计漂移，精准落在实际英音波形无波边界上，且不含末尾“叮”
    expect(aligned[4].startSec).toBeLessThanOrEqual(16.2);
    expect(aligned[4].endSec).toBeGreaterThanOrEqual(19.6);
    expect(aligned[5].startSec).toBeGreaterThanOrEqual(20.5);
    expect(aligned[5].startSec).toBeLessThanOrEqual(21.5);
    expect(aligned[5].endSec).toBeGreaterThanOrEqual(23.4);
    expect(aligned[5].endSec).toBeLessThanOrEqual(24.0);
  });

  it('不应误删末尾真实短句（0.8s 同频人声），从而避免把 Listen to the tape... 拆成两句造成全局错位', () => {
    const sr = 16000;
    const totalSec = 22;
    const pcm = new Float32Array(sr * totalSec);
    // 5 句：第 3 句含 0.59s 句内停顿，第 5 句是 0.8s 短句且距前句 1.4s（与前句同频人声，不是“叮”）
    const realRanges: Array<[number, number]> = [
      [1.0, 2.2],
      [3.2, 4.5],
      [6.4, 7.8],
      [8.39, 10.6],
      [11.8, 13.6],
      [15.0, 15.8],
    ];
    for (const [s, e] of realRanges) {
      for (let i = Math.floor(s * sr); i < Math.floor(e * sr); i++) {
        pcm[i] = 0.25 * Math.sin(i * 0.12);
      }
    }

    const aligned = refineBoundsWithLrcAnchors(pcm, sr, totalSec, [
      { startSec: 1.0, endSec: 2.3, text: 'Lesson 9' },
      { startSec: 3.1, endSec: 4.6, text: 'How are you today?' },
      {
        startSec: 6.3,
        endSec: 10.7,
        text: 'Listen to the tape then answer this question.',
      },
      { startSec: 11.7, endSec: 13.8, text: 'How is Emma?' },
      { startSec: 14.9, endSec: 16.0, text: 'Fine.' },
    ]);

    expect(aligned).toHaveLength(5);
    // 第 3 句必须完整包含 6.4~10.6（不可被拆开）
    expect(aligned[2].startSec).toBeLessThanOrEqual(6.4);
    expect(aligned[2].endSec).toBeGreaterThanOrEqual(10.6);
    // 第 5 句必须保留末尾 15.0~15.8 短句，绝不能被当成“叮”删掉
    expect(aligned[4].startSec).toBeLessThanOrEqual(15.0);
    expect(aligned[4].endSec).toBeGreaterThanOrEqual(15.8);

    // 校验 findSpeechIslandsInRange 能找到末尾剩余语音岛，供「并下音」自动认领
    const tail = findSpeechIslandsInRange(pcm, sr, totalSec, 13.7, totalSec);
    expect(tail).toHaveLength(1);
    expect(tail[0].startSec).toBeCloseTo(15.0, 1);
  });

  it('当 LRC 从 00:09.77 才开始时（新概念2/3/4），DP 应自动跳过开头旁白语音岛', () => {
    const sr = 16000;
    const totalSec = 26;
    const pcm = new Float32Array(sr * totalSec);
    const realRanges: Array<[number, number]> = [
      [1.5, 5.4],   // 开头旁白 1: Lesson 1. A private conversation.
      [6.8, 10.4],  // 开头旁白 2: First listen and then answer the question.
      [12.8, 16.1], // 正文 LRC #1: Why did the writer complain...
      [17.0, 19.2], // 正文 LRC #2: Last week I went to the theatre.
      [20.2, 22.0], // 正文 LRC #3: I had a very good seat.
    ];
    for (const [s, e] of realRanges) {
      for (let i = Math.floor(s * sr); i < Math.floor(e * sr); i++) {
        pcm[i] = 0.25 * Math.sin(i * 0.12);
      }
    }

    const aligned = refineBoundsWithLrcAnchors(pcm, sr, totalSec, [
      { startSec: 9.77, endSec: 15.91, text: 'Why did the writer complain to the people behind him?' },
      { startSec: 15.91, endSec: 19.39, text: 'Last week I went to the theatre.' },
      { startSec: 19.39, endSec: 22.07, text: 'I had a very good seat.' },
    ]);

    expect(aligned).toHaveLength(3);
    // 必须跳过 1.5~5.4 和 6.8~10.4 两段开头旁白，直接从 12.8s 开始第 1 句！
    expect(aligned[0].startSec).toBeGreaterThanOrEqual(11.5);
    expect(aligned[0].startSec).toBeLessThanOrEqual(12.8);
    expect(aligned[0].endSec).toBeGreaterThanOrEqual(16.1);
    expect(aligned[2].endSec).toBeGreaterThanOrEqual(22.0);
  });
});

describe('口语评分同音数字与短句流利度', () => {
  it('Lesson 1 读成 lesson one / lesson won / listen one 均应得高分且短句不过度扣流利分', () => {
    const r1 = scoreSpokenSentence('Lesson 1', 'lesson one', 2200);
    expect(r1.accuracy).toBe(100);
    expect(r1.completeness).toBe(100);
    expect(r1.overall).toBeGreaterThanOrEqual(95);

    const r2 = scoreSpokenSentence('Lesson 1', 'lesson won', 2100);
    expect(r2.accuracy).toBe(100);
    expect(r2.completeness).toBe(100);
    expect(r2.overall).toBeGreaterThanOrEqual(95);

    const r3 = scoreSpokenSentence('Lesson 1', 'listen one', 2000);
    expect(r3.completeness).toBe(100);
    expect(r3.overall).toBeGreaterThanOrEqual(90);
  });
});
