import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  FileText,
  FileJson,
  Mic,
  Download,
  Upload,
  Sparkles,
  Save,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  Languages,
  Loader2,
  Play,
  Square,
  Wand2,
  Merge,
  Scissors,
  Plus,
  Undo2,
  Redo2,
} from 'lucide-react';
import { AudioWaveformEditor } from './AudioWaveformEditor';
import type { BookId, BookMeta, LessonData, SentenceItem } from '../types/lesson';
import { findBookMeta } from '../config/curriculum';
import {
  buildLessonFromText,
  getLessonJsonTemplate,
  parseLessonJson,
  splitSentences,
} from '../utils/lessonImporter';
import {
  alignAudioToTargetSentences,
  alignSentencesWithWhisperWords,
  autoSegmentBySilence,
  decodeAndConcatAudioBlobs,
  decodeLessonAudioFile,
  findSpeechIslandsInRange,
  groupWhisperChunksIntoSentences,
  refineBoundsWithLrcAnchors,
  sliceSingleSegment,
  type AudioSliceSegment,
  type DecodedLessonAudio,
} from '../utils/audioSlicer';
import {
  transcribeWithWhisperWords,
  type WhisperProgressInfo,
  type WhisperWordChunk,
} from '../utils/whisperAligner';
import {
  deleteAudioProject,
  deleteRealAudioBlobs,
  getAudioProject,
  getRealAudioUrl,
  saveAudioProject,
  setRealAudioBlob,
} from '../utils/audioCache';
import { diffSentence } from '../utils/diffEngine';
import { parseLrcContent, readLrcFileText } from '../utils/lrcParser';
import { translateEnSentencesBatch } from '../utils/translator';
import { adminUploadAudioSlice } from '../utils/cloudApi';

export type WorkbenchInitialMode = 'text' | 'audio' | 'json';

interface ContentWorkbenchModalProps {
  books: BookMeta[];
  initialBookId?: BookId;
  initialLessonId?: number;
  initialMode?: WorkbenchInitialMode;
  editingLesson?: LessonData;
  isCustomLesson?: boolean;
  /** 若在管理员后台打开，传入密钥即可在保存时自动上传音频切片至云端 R2 */
  cloudAdminKey?: string;
  onClose: () => void;
  onSaveLessons: (lessons: LessonData[]) => void | Promise<void>;
  onDeleteCustom?: (bookId: BookId, lessonId: number) => void;
  onAudioChanged?: () => void;
}

interface EditableAudioRow extends AudioSliceSegment {
  uid: string;
  en: string;
  zh: string;
  matchedOriginalEn?: string;
  /** 原始 LRC 或云端导入的时间锚点，用于多次「吸附无波区」时始终锚定原句位置、防止漂移 */
  anchorStartSec?: number;
  anchorEndSec?: number;
}

interface AudioRowSnapshot {
  uid: string;
  startSec: number;
  endSec: number;
  en: string;
  zh: string;
  matchedOriginalEn?: string;
  anchorStartSec?: number;
  anchorEndSec?: number;
}

const MAX_UNDO_STEPS = 40;

function toAudioRowSnapshot(rows: EditableAudioRow[]): AudioRowSnapshot[] {
  return rows.map((r) => ({
    uid: r.uid,
    startSec: r.startSec,
    endSec: r.endSec,
    en: r.en,
    zh: r.zh,
    matchedOriginalEn: r.matchedOriginalEn,
    anchorStartSec: r.anchorStartSec,
    anchorEndSec: r.anchorEndSec,
  }));
}

function findBestRef(recognizedEn: string, existing: SentenceItem[]): SentenceItem | null {
  let best: SentenceItem | null = null;
  let bestScore = 0;
  for (const s of existing) {
    // 双向相似度校验：避免“Lesson 1 A private conversation”因包含部分词而误匹配结尾句“It's a private conversation!”
    const forward = diffSentence(s.en, recognizedEn).accuracy;
    const backward = diffSentence(recognizedEn, s.en).accuracy;
    const minAcc = Math.min(forward, backward);
    const avgAcc = (forward + backward) / 2;
    if (minAcc >= 65 && avgAcc > bestScore) {
      bestScore = avgAcc;
      best = s;
    }
  }
  return best;
}

export const ContentWorkbenchModal: React.FC<ContentWorkbenchModalProps> = ({
  books,
  initialBookId,
  initialLessonId = 1,
  initialMode = 'text',
  editingLesson,
  isCustomLesson = false,
  cloudAdminKey,
  onClose,
  onSaveLessons,
  onDeleteCustom,
  onAudioChanged,
}) => {
  const isEditing = Boolean(editingLesson);
  const [mode, setMode] = useState<WorkbenchInitialMode>(initialMode);

  // 共享元信息（文本建课 & 音频建课统一共用）
  const [bookId, setBookId] = useState<BookId>(
    editingLesson?.bookId ?? initialBookId ?? books[0]?.id ?? 'nce-2'
  );
  const [lessonId, setLessonId] = useState<number>(editingLesson?.id ?? initialLessonId);
  const [title, setTitle] = useState(editingLesson?.title ?? '');
  const [zhTitle, setZhTitle] = useState(editingLesson?.zhTitle ?? '');

  // 模式 1：文本编辑状态
  const [enText, setEnText] = useState(
    editingLesson ? editingLesson.sentences.map((s) => s.en).join('\n') : ''
  );
  const [zhText, setZhText] = useState(
    editingLesson
      ? editingLesson.sentences
          .map((s) => (s.zh === '（未提供对应中文翻译）' ? '' : s.zh))
          .join('\n')
      : ''
  );

  // 模式 2：音频识别校准状态
  const [uploadedAudioBlob, setUploadedAudioBlob] = useState<Blob | null>(null);
  const [decoded, setDecoded] = useState<DecodedLessonAudio | null>(null);
  const [fullAudioUrl, setFullAudioUrl] = useState<string | null>(null);
  const [whisperChunks, setWhisperChunks] = useState<WhisperWordChunk[]>([]);
  const [audioFileName, setAudioFileName] = useState('');
  const [lrcFileName, setLrcFileName] = useState('');
  const [pendingLrcText, setPendingLrcText] = useState<string | null>(null);
  const [audioRows, setAudioRows] = useState<EditableAudioRow[]>([]);
  const [undoStack, setUndoStack] = useState<AudioRowSnapshot[][]>([]);
  const [redoStack, setRedoStack] = useState<AudioRowSnapshot[][]>([]);
  const audioRowsRef = useRef<EditableAudioRow[]>([]);
  const lastMergePushRef = useRef<{ key: string; ts: number }>({ key: '', ts: 0 });
  const [audioAlignMode, setAudioAlignMode] = useState<'asr' | 'existing'>('asr');
  const [isRecognizing, setIsRecognizing] = useState(false);
  const [isRestoringProject, setIsRestoringProject] = useState(false);
  const [restoredFromSaved, setRestoredFromSaved] = useState(false);
  const [whisperProgress, setWhisperProgress] = useState<WhisperProgressInfo | null>(null);
  const [existingRealCount, setExistingRealCount] = useState(0);
  const [playingUid, setPlayingUid] = useState<string | null>(null);
  const [selectedAudioUid, setSelectedAudioUid] = useState<string | null>(null);
  const [silenceSensitivity, setSilenceSensitivity] = useState<'tight' | 'normal' | 'loose'>('normal');
  const [isLoadingCloudWaveform, setIsLoadingCloudWaveform] = useState(false);
  const [cloudMasterAudioUrl, setCloudMasterAudioUrl] = useState<string | null>(null);
  const [isDraggingAudio, setIsDraggingAudio] = useState(false);

  // 模式 3：JSON 状态
  const [jsonText, setJsonText] = useState(
    editingLesson ? JSON.stringify(editingLesson, null, 2) : ''
  );

  // 通用翻译/保存/错误状态
  const [isTranslating, setIsTranslating] = useState(false);
  const [translateProgress, setTranslateProgress] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const audioFileInputRef = useRef<HTMLInputElement>(null);
  const lrcFileInputRef = useRef<HTMLInputElement>(null);
  const textLrcFileInputRef = useRef<HTMLInputElement>(null);
  const jsonFileInputRef = useRef<HTMLInputElement>(null);
  const enTextareaRef = useRef<HTMLTextAreaElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const jsonTextareaRef = useRef<HTMLTextAreaElement>(null);
  const segPlayerRef = useRef<HTMLAudioElement | null>(null);

  const currentBookMeta = findBookMeta(books, bookId);
  const maxLessons = currentBookMeta.totalLessons;

  const stopSegPreview = () => {
    if (segPlayerRef.current) {
      segPlayerRef.current.pause();
      segPlayerRef.current = null;
    }
    setPlayingUid(null);
  };

  useEffect(() => {
    if (editingLesson && editingLesson.sentences.length > 0) {
      void Promise.all(editingLesson.sentences.map((s) => getRealAudioUrl(s.en))).then((urls) => {
        setExistingRealCount(urls.filter(Boolean).length);
      });
    }
    return () => {
      stopSegPreview();
      audioRows.forEach((r) => URL.revokeObjectURL(r.url));
      if (fullAudioUrl) URL.revokeObjectURL(fullAudioUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 自动恢复本课上次保存过的音频识别工程（含原音频、波形、词级时间戳与每句裁剪结果），再次打开即可继续精修
  useEffect(() => {
    let cancelled = false;
    const restoreSavedProject = async () => {
      setIsRestoringProject(true);
      setRestoredFromSaved(false);
      try {
        const saved = await getAudioProject(bookId, lessonId);
        if (cancelled) return;
        if (!saved) {
          return;
        }
        const data = await decodeLessonAudioFile(saved.audioBlob);
        if (cancelled) return;

        const restoredUrl = URL.createObjectURL(saved.audioBlob);
        setUploadedAudioBlob(saved.audioBlob);
        setAudioFileName(saved.fileName);
        setFullAudioUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return restoredUrl;
        });
        setDecoded(data);
        setWhisperChunks(saved.whisperChunks ?? []);
        setAudioAlignMode(saved.alignMode ?? 'asr');

        const restoredRows: EditableAudioRow[] = saved.rows.map((r, idx) => {
          const seg = sliceSingleSegment(data, idx, r.startSec, r.endSec);
          return {
            ...seg,
            uid: `saved-${idx}-${Date.now()}`,
            en: r.en,
            zh: r.zh,
            matchedOriginalEn: r.matchedOriginalEn,
          };
        });
        replaceAudioRows(restoredRows);
        setRestoredFromSaved(true);
      } catch {
        // 忽略恢复失败，用户可随时重新上传
      } finally {
        if (!cancelled) setIsRestoringProject(false);
      }
    };

    void restoreSavedProject();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, lessonId]);

  const handleLoadCloudWaveform = async () => {
    if (!editingLesson || editingLesson.sentences.length === 0) return;
    const withAudio = editingLesson.sentences.filter((s) => Boolean(s.audioUrl));
    if (withAudio.length === 0) return;

    setError(null);
    setIsLoadingCloudWaveform(true);
    try {
      const uniqueUrls = Array.from(new Set(withAudio.map((s) => s.audioUrl!)));
      const hasFullRange =
        uniqueUrls.length === 1 &&
        withAudio.every(
          (s) => typeof s.startSec === 'number' && typeof s.endSec === 'number'
        );

      if (hasFullRange) {
        // 原版整篇 MP3 模式：直接拉取 1 个未修改的原版音频文件
        const res = await fetch(uniqueUrls[0]);
        if (!res.ok) throw new Error(`拉取原版音频失败 (${res.status})`);
        const blob = await res.blob();
        const data = await decodeLessonAudioFile(blob);
        const url = URL.createObjectURL(blob);
        setUploadedAudioBlob(blob);
        setCloudMasterAudioUrl(uniqueUrls[0]);
        setAudioFileName(`${editingLesson.title || `Lesson-${editingLesson.id}`}.mp3`);
        setFullAudioUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return url;
        });
        setDecoded(data);

        const nextRows: EditableAudioRow[] = withAudio.map((orig, idx) => {
          const sSec = orig.startSec ?? 0;
          const eSec = orig.endSec ?? data.durationSec;
          const seg = sliceSingleSegment(data, idx, sSec, eSec);
          return {
            ...seg,
            uid: `cloud-${idx}-${Date.now()}`,
            en: orig.en ?? '',
            zh: orig.zh && orig.zh !== '（未提供对应中文翻译）' ? orig.zh : '',
            matchedOriginalEn: orig.en,
            anchorStartSec: sSec,
            anchorEndSec: eSec,
          };
        });
        replaceAudioRows(nextRows);
        clearAudioHistory();
        if (nextRows[0]) setSelectedAudioUid(nextRows[0].uid);
        return;
      }

      // 兼容旧切片模式
      const blobs = await Promise.all(
        withAudio.map(async (s) => {
          const res = await fetch(s.audioUrl!);
          if (!res.ok) throw new Error(`拉取音频失败 (${res.status})`);
          return await res.blob();
        })
      );
      const { decoded: data, fullWavBlob, bounds } = await decodeAndConcatAudioBlobs(blobs);
      const url = URL.createObjectURL(fullWavBlob);
      setUploadedAudioBlob(fullWavBlob);
      setCloudMasterAudioUrl(null);
      setAudioFileName(`${editingLesson.title || `Lesson-${editingLesson.id}`}-cloud.wav`);
      setFullAudioUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return url;
      });
      setDecoded(data);

      const nextRows: EditableAudioRow[] = bounds.map((b, idx) => {
        const seg = sliceSingleSegment(data, idx, b.startSec, b.endSec);
        const orig = withAudio[idx];
        return {
          ...seg,
          uid: `cloud-${idx}-${Date.now()}`,
          en: orig?.en ?? '',
          zh: orig?.zh && orig.zh !== '（未提供对应中文翻译）' ? orig.zh : '',
          matchedOriginalEn: orig?.en,
          anchorStartSec: b.startSec,
          anchorEndSec: b.endSec,
        };
      });
      replaceAudioRows(nextRows);
      clearAudioHistory();
      if (nextRows[0]) setSelectedAudioUid(nextRows[0].uid);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载云端音频波形失败');
    } finally {
      setIsLoadingCloudWaveform(false);
    }
  };

  // 若进入音频精修且本地暂无缓存工程，但当前课程已有云端音频，自动拉取拼回完整波形供断句编辑
  useEffect(() => {
    if (
      mode === 'audio' &&
      !isRestoringProject &&
      !decoded &&
      !isLoadingCloudWaveform &&
      editingLesson?.sentences.some((s) => Boolean(s.audioUrl))
    ) {
      void handleLoadCloudWaveform();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, isRestoringProject]);

  useEffect(() => {
    window.setTimeout(() => {
      if (mode === 'text') {
        if (isEditing) enTextareaRef.current?.focus();
        else titleInputRef.current?.focus();
      } else if (mode === 'json') {
        jsonTextareaRef.current?.focus();
      }
    }, 30);
  }, [mode, isEditing]);

  useEffect(() => {
    audioRowsRef.current = audioRows;
  }, [audioRows]);

  const clearAudioHistory = () => {
    setUndoStack([]);
    setRedoStack([]);
    lastMergePushRef.current = { key: '', ts: 0 };
  };

  const pushUndoSnapshot = (rows?: EditableAudioRow[], mergeKey?: string) => {
    const source = rows ?? audioRowsRef.current;
    if (source.length === 0) return;
    const now = Date.now();
    if (
      mergeKey &&
      lastMergePushRef.current.key === mergeKey &&
      now - lastMergePushRef.current.ts < 650
    ) {
      lastMergePushRef.current.ts = now;
      return;
    }
    lastMergePushRef.current = { key: mergeKey ?? '', ts: now };
    const snap = toAudioRowSnapshot(source);
    setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_STEPS - 1)), snap]);
    setRedoStack([]);
  };

  const applyAudioSnapshot = (snapshot: AudioRowSnapshot[]) => {
    if (!decoded) return;
    stopSegPreview();
    const next: EditableAudioRow[] = snapshot.map((item, idx) => ({
      ...sliceSingleSegment(decoded, idx, item.startSec, item.endSec),
      uid: item.uid,
      en: item.en,
      zh: item.zh,
      matchedOriginalEn: item.matchedOriginalEn,
      anchorStartSec: item.anchorStartSec,
      anchorEndSec: item.anchorEndSec,
    }));
    replaceAudioRows(next);
    if (next.length > 0 && !next.some((r) => r.uid === selectedAudioUid)) {
      setSelectedAudioUid(next[0].uid);
    }
  };

  const handleUndoAudio = () => {
    if (!decoded || undoStack.length === 0) return;
    const target = undoStack[undoStack.length - 1];
    const currentSnap = toAudioRowSnapshot(audioRowsRef.current);
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev.slice(-(MAX_UNDO_STEPS - 1)), currentSnap]);
    lastMergePushRef.current = { key: '', ts: 0 };
    applyAudioSnapshot(target);
  };

  const handleRedoAudio = () => {
    if (!decoded || redoStack.length === 0) return;
    const target = redoStack[redoStack.length - 1];
    const currentSnap = toAudioRowSnapshot(audioRowsRef.current);
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev.slice(-(MAX_UNDO_STEPS - 1)), currentSnap]);
    lastMergePushRef.current = { key: '', ts: 0 };
    applyAudioSnapshot(target);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (mode !== 'audio' || !decoded) return;
      const target = e.target as HTMLElement | null;
      const isTextInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA');
      if (isTextInput) return;

      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const lower = e.key.toLowerCase();
      if (lower === 'z' && !e.shiftKey) {
        if (undoStack.length > 0) {
          e.preventDefault();
          handleUndoAudio();
        }
      } else if (lower === 'y' || (lower === 'z' && e.shiftKey)) {
        if (redoStack.length > 0) {
          e.preventDefault();
          handleRedoAudio();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose, mode, decoded, undoStack, redoStack]);

  const previewEnSentences = useMemo(
    () => (enText.trim() ? splitSentences(enText, false) : []),
    [enText]
  );
  const previewZhSentences = useMemo(
    () => (zhText.trim() ? splitSentences(zhText, true) : []),
    [zhText]
  );
  const isTextAligned =
    previewEnSentences.length > 0 &&
    (previewZhSentences.length === 0 || previewEnSentences.length === previewZhSentences.length);

  const jsonPreview = useMemo(() => {
    if (!jsonText.trim()) return { lessons: [] as LessonData[], parseError: null as string | null };
    try {
      const parsed = parseLessonJson(jsonText, bookId, books);
      return { lessons: parsed, parseError: null };
    } catch (err) {
      return {
        lessons: [] as LessonData[],
        parseError: err instanceof Error ? err.message : 'JSON 格式有误',
      };
    }
  }, [jsonText, bookId, books]);

  const replaceAudioRows = (next: EditableAudioRow[]) => {
    stopSegPreview();
    setAudioRows((prev) => {
      prev.forEach((r) => URL.revokeObjectURL(r.url));
      return next;
    });
  };

  const referenceSentences = useMemo<SentenceItem[]>(() => {
    if (editingLesson && editingLesson.sentences.length > 0) return editingLesson.sentences;
    if (previewEnSentences.length > 0) {
      return previewEnSentences.map((en, i) => ({
        id: `tmp-${i}`,
        en,
        zh: previewZhSentences[i] ?? '',
      }));
    }
    return [];
  }, [editingLesson, previewEnSentences, previewZhSentences]);

  const buildRowsFromAsr = (data: DecodedLessonAudio, chunks: WhisperWordChunk[]): number => {
    setAudioAlignMode('asr');
    const grouped = groupWhisperChunksIntoSentences(chunks, data.durationSec);
    const next: EditableAudioRow[] = grouped.map((g, idx) => {
      const seg = sliceSingleSegment(data, idx, g.startSec, g.endSec);
      const ref = findBestRef(g.en, referenceSentences);
      return {
        ...seg,
        uid: `asr-${idx}-${Date.now()}`,
        en: g.en,
        zh: ref?.zh && ref.zh !== '（未提供对应中文翻译）' ? ref.zh : '',
        matchedOriginalEn: ref?.en,
      };
    });
    replaceAudioRows(next);
    return next.length;
  };

  const buildRowsFromExisting = (data: DecodedLessonAudio, chunks: WhisperWordChunk[]) => {
    if (referenceSentences.length === 0) return;
    setAudioAlignMode('existing');
    const aligned = alignSentencesWithWhisperWords(
      referenceSentences.map((s) => s.en),
      chunks,
      data.durationSec
    );
    const next: EditableAudioRow[] = aligned.map((b, idx) => {
      const seg = sliceSingleSegment(data, idx, b.startSec, b.endSec);
      return {
        ...seg,
        uid: `ex-${idx}-${Date.now()}`,
        en: referenceSentences[idx]?.en ?? '',
        zh: referenceSentences[idx]?.zh ?? '',
      };
    });
    replaceAudioRows(next);
  };

  const runWhisperRecognition = async (data: DecodedLessonAudio) => {
    setError(null);
    setIsRecognizing(true);
    setWhisperProgress({
      stage: 'loading',
      progress: 5,
      detail: '正在准备 Whisper AI 识别模型...',
    });

    try {
      const { chunks } = await transcribeWithWhisperWords(
        data.mono,
        data.sampleRate,
        (info) => setWhisperProgress(info)
      );
      setWhisperChunks(chunks);
      const count = buildRowsFromAsr(data, chunks);
      if (count === 0) {
        if (referenceSentences.length > 0) {
          handleOfflineSilenceSliceFromData(data);
          setError('Whisper 未识别出清晰英文句子，已自动切换「离线静音谷切分」对齐已有课文，请检查各句时间轴。');
        } else {
          setError('未能从该音频中识别出有效英文句子（可能是静音、纯音乐或人声过轻），请更换音频或先在「文本建课」录入课文后使用离线静音谷切分。');
        }
      }
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : '';
      if (/fetch|network|timeout|abort/i.test(rawMsg)) {
        setError(
          'Whisper AI 模型下载失败（网络拉取受阻）。请检查网络或切换 Wi-Fi 后重试；若已有本课课文，可直接点击下方「离线静音谷切分对齐」免模型切分！'
        );
      } else {
        setError(rawMsg || '音频解码或识别失败，请检查音频格式');
      }
    } finally {
      setIsRecognizing(false);
      setWhisperProgress(null);
    }
  };

  const applyLrcToAudio = (
    data: DecodedLessonAudio,
    lrcText: string,
    fileName?: string
  ): number => {
    const parsed = parseLrcContent(lrcText, data.durationSec);
    if (parsed.segments.length === 0) {
      setError('LRC 字幕文件中未解析出有效时间戳句子（格式示例：[00:12.30]Hello world.）');
      return 0;
    }

    if (parsed.title && !title.trim()) {
      setTitle(parsed.title);
    }

    setAudioAlignMode('asr');
    setWhisperChunks([]);
    if (fileName) setLrcFileName(fileName);
    setPendingLrcText(null);

    const snapped = refineBoundsWithLrcAnchors(
      data.mono,
      data.sampleRate,
      data.durationSec,
      parsed.segments.map((s) => ({ startSec: s.startSec, endSec: s.endSec }))
    );

    const next: EditableAudioRow[] = parsed.segments.map((seg, idx) => {
      const b = snapped[idx] ?? seg;
      const sliced = sliceSingleSegment(data, idx, b.startSec, b.endSec);
      const ref = findBestRef(seg.en, referenceSentences);
      const fallbackZh = ref?.zh && ref.zh !== '（未提供对应中文翻译）' ? ref.zh : '';
      return {
        ...sliced,
        uid: `lrc-${idx}-${Date.now()}`,
        en: seg.en,
        zh: seg.zh || fallbackZh,
        matchedOriginalEn: ref?.en,
        anchorStartSec: seg.startSec,
        anchorEndSec: seg.endSec,
      };
    });
    replaceAudioRows(next);
    return next.length;
  };

  const handleLoadLrcAsArticle = async (file: File) => {
    setError(null);
    try {
      const text = await readLrcFileText(file);
      const parsed = parseLrcContent(text);
      if (parsed.segments.length === 0) {
        setError('LRC 文件中未解析出有效句子内容');
        return;
      }
      if (parsed.title && !title.trim()) {
        setTitle(parsed.title);
      }
      setEnText(parsed.segments.map((s) => s.en).join('\n'));
      const hasAnyZh = parsed.segments.some((s) => s.zh.trim().length > 0);
      if (hasAnyZh) {
        setZhText(parsed.segments.map((s) => s.zh).join('\n'));
      }
    } catch {
      setError('读取 LRC 文件失败，请确认文件格式正确');
    }
  };

  const handleUploadLrcFile = async (file: File) => {
    setError(null);
    try {
      const text = await readLrcFileText(file);
      if (decoded) {
        applyLrcToAudio(decoded, text, file.name);
      } else {
        setPendingLrcText(text);
        setLrcFileName(file.name);
      }
    } catch {
      setError('读取 LRC 字幕文件失败，请确认文件格式正确');
    }
  };

  const handleUploadAudioAndLrcFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (list.length === 0) return;

    const lrcFile = list.find((f) => /\.(lrc|txt)$/i.test(f.name));
    const audioFile = list.find(
      (f) => f.type.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|aac|flac|webm)$/i.test(f.name)
    );

    if (lrcFile && !audioFile) {
      await handleUploadLrcFile(lrcFile);
      return;
    }

    if (audioFile) {
      let lrcOverride: { text: string; name: string } | undefined;
      if (lrcFile) {
        const text = await readLrcFileText(lrcFile);
        lrcOverride = { text, name: lrcFile.name };
      }
      await handleUploadAudioFile(audioFile, lrcOverride);
      return;
    }

    setError('请上传 MP3 / WAV / M4A / OGG 音频文件或 .lrc 字幕文件');
  };

  const handleUploadAudioFile = async (
    file: File,
    lrcOverride?: { text: string; name: string }
  ) => {
    setError(null);
    setRestoredFromSaved(false);
    setUploadedAudioBlob(file);
    setCloudMasterAudioUrl(null);
    setAudioFileName(file.name);
    if (!title.trim()) {
      setTitle(file.name.replace(/\.[^.]+$/, ''));
    }
    if (fullAudioUrl) URL.revokeObjectURL(fullAudioUrl);
    setFullAudioUrl(URL.createObjectURL(file));

    setIsRecognizing(true);
    setWhisperProgress({
      stage: 'loading',
      progress: 2,
      detail: '正在解码音频波形...',
    });

    try {
      const data = await decodeLessonAudioFile(file);
      setDecoded(data);

      const lrcTextToUse = lrcOverride?.text ?? pendingLrcText;
      const lrcNameToUse = lrcOverride?.name ?? lrcFileName;
      if (lrcTextToUse) {
        applyLrcToAudio(data, lrcTextToUse, lrcNameToUse);
        setIsRecognizing(false);
        setWhisperProgress(null);
        return;
      }

      await runWhisperRecognition(data);
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : '';
      setError(rawMsg || '音频解码失败，请检查音频文件格式是否受浏览器支持');
      setIsRecognizing(false);
      setWhisperProgress(null);
    }
  };

  /** 基于 LRC/原时间轴锚点指导音频切分（优先尊重 LRC 时间戳 + 静音区局部精修，彻底避免盲切错位） */
  const handleOfflineSilenceSliceFromData = (data: DecodedLessonAudio) => {
    if (referenceSentences.length === 0) return;
    setError(null);
    setAudioAlignMode('existing');

    // 若当前行或参考句子自带 LRC/云端时间锚点，严格以锚点时间指导切分，绝不盲目重切
    const hasRowAnchors =
      audioRows.length === referenceSentences.length &&
      audioRows.every(
        (r) => typeof r.anchorStartSec === 'number' && typeof r.anchorEndSec === 'number'
      );
    const hasRefAnchors = referenceSentences.every(
      (s) => typeof s.startSec === 'number' && typeof s.endSec === 'number'
    );

    const bounds = hasRowAnchors
      ? refineBoundsWithLrcAnchors(
          data.mono,
          data.sampleRate,
          data.durationSec,
          audioRows.map((r) => ({
            startSec: r.anchorStartSec!,
            endSec: r.anchorEndSec!,
            text: r.en,
          }))
        )
      : hasRefAnchors
      ? refineBoundsWithLrcAnchors(
          data.mono,
          data.sampleRate,
          data.durationSec,
          referenceSentences.map((s) => ({
            startSec: s.startSec!,
            endSec: s.endSec!,
            text: s.en,
          }))
        )
      : alignAudioToTargetSentences(
          data.mono,
          data.sampleRate,
          data.durationSec,
          referenceSentences.map((s) => s.en)
        );

    const next: EditableAudioRow[] = bounds.map((b, idx) => {
      const seg = sliceSingleSegment(data, idx, b.startSec, b.endSec);
      const anchorStart = hasRowAnchors
        ? audioRows[idx].anchorStartSec
        : hasRefAnchors
        ? referenceSentences[idx].startSec
        : undefined;
      const anchorEnd = hasRowAnchors
        ? audioRows[idx].anchorEndSec
        : hasRefAnchors
        ? referenceSentences[idx].endSec
        : undefined;
      return {
        ...seg,
        uid: `vad-${idx}-${Date.now()}`,
        en: referenceSentences[idx]?.en ?? '',
        zh: referenceSentences[idx]?.zh ?? '',
        anchorStartSec: anchorStart,
        anchorEndSec: anchorEnd,
      };
    });
    replaceAudioRows(next);
    if (next[0]) setSelectedAudioUid(next[0].uid);
  };

  const handleOfflineSilenceSlice = () => {
    if (!decoded) return;
    pushUndoSnapshot(audioRows);
    handleOfflineSilenceSliceFromData(decoded);
  };

  /** 将当前音频句与上一句无缝合并（文字拼接 + 音频时间合并重新裁剪） */
  const handleMergeAudioRowUp = (idx: number) => {
    if (!decoded || idx <= 0) return;
    pushUndoSnapshot(audioRows);
    stopSegPreview();
    setAudioRows((prev) => {
      const upper = prev[idx - 1];
      const curr = prev[idx];
      if (!upper || !curr) return prev;

      URL.revokeObjectURL(upper.url);
      URL.revokeObjectURL(curr.url);

      const mergedSeg = sliceSingleSegment(decoded, idx - 1, upper.startSec, curr.endSec);
      const mergedRow: EditableAudioRow = {
        ...mergedSeg,
        uid: upper.uid,
        en: `${upper.en.trim()} ${curr.en.trim()}`.trim(),
        zh: `${upper.zh.trim()}${curr.zh.trim()}`.trim(),
        matchedOriginalEn: upper.matchedOriginalEn,
      };
      return [...prev.slice(0, idx - 1), mergedRow, ...prev.slice(idx + 1)];
    });
  };

  /**
   * 仅合并音频、保留全部文字不变：
   * 将下一句的音频区间并入当前句，后续句音频整体后移一格，末句自动认领末尾剩余语音波形。
   * 专门一键修复「某句被切成两段 → 后续文字与音频整体错位一格 + 结尾多出一段波形」的情况。
   */
  const handleMergeNextAudioKeepText = (idx: number) => {
    if (!decoded || idx < 0 || idx >= audioRows.length - 1) return;
    pushUndoSnapshot(audioRows);
    stopSegPreview();
    setError(null);
    setAudioRows((prev) => {
      const n = prev.length;
      if (idx < 0 || idx >= n - 1) return prev;

      const oldLastEnd = prev[n - 1].endSec;
      const tailIslands = findSpeechIslandsInRange(
        decoded.mono,
        decoded.sampleRate,
        decoded.durationSec,
        Math.min(decoded.durationSec, oldLastEnd + 0.05),
        decoded.durationSec,
        0.28
      );

      let lastStart: number;
      let lastEnd: number;
      if (tailIslands.length > 0) {
        const firstTail = tailIslands[0];
        const lastTail = tailIslands[tailIslands.length - 1];
        lastStart = Number(
          Math.max(oldLastEnd, firstTail.startSec - 0.08).toFixed(2)
        );
        lastEnd = Number(
          Math.min(decoded.durationSec, Math.max(lastStart + 0.15, lastTail.endSec + 0.14)).toFixed(2)
        );
      } else {
        lastStart = Number(Math.min(decoded.durationSec - 0.15, oldLastEnd).toFixed(2));
        lastEnd = Number(decoded.durationSec.toFixed(2));
      }

      const nextBounds = prev.map((r, i) => {
        if (i < idx) return { startSec: r.startSec, endSec: r.endSec };
        if (i === idx) return { startSec: r.startSec, endSec: prev[idx + 1].endSec };
        if (i < n - 1) return { startSec: prev[i + 1].startSec, endSec: prev[i + 1].endSec };
        return { startSec: lastStart, endSec: lastEnd };
      });

      return prev.map((row, i) => {
        const b = nextBounds[i];
        if (b.startSec === row.startSec && b.endSec === row.endSec) return row;
        URL.revokeObjectURL(row.url);
        return {
          ...row,
          ...sliceSingleSegment(decoded, i, b.startSec, b.endSec),
        };
      });
    });
  };

  const handleUpdateBoundary = (uid: string, nextStart: number, nextEnd: number) => {
    if (!decoded) return;
    stopSegPreview();
    setAudioRows((prev) => {
      const targetIdx = prev.findIndex((r) => r.uid === uid);
      if (targetIdx < 0) return prev;
      const prevRow = targetIdx > 0 ? prev[targetIdx - 1] : null;
      const nextRow = targetIdx < prev.length - 1 ? prev[targetIdx + 1] : null;

      // 严格防交叉：当前句起点 >= 上一句终点，当前句终点 <= 下一句起点
      const minStartAllowed = prevRow ? Math.max(0, prevRow.endSec) : 0;
      const maxEndAllowed = nextRow ? Math.min(decoded.durationSec, nextRow.startSec) : decoded.durationSec;

      const clampedStartMax = Math.max(minStartAllowed, Math.min(decoded.durationSec - 0.15, nextEnd - 0.15));
      const safeStart = Number(Math.max(minStartAllowed, Math.min(clampedStartMax, nextStart)).toFixed(2));
      const clampedEndMin = Math.min(maxEndAllowed, safeStart + 0.15);
      const safeEnd = Number(Math.max(clampedEndMin, Math.min(maxEndAllowed, nextEnd)).toFixed(2));

      const targetRow = prev[targetIdx];
      if (targetRow.startSec === safeStart && targetRow.endSec === safeEnd) return prev;
      pushUndoSnapshot(prev, `boundary-${uid}`);

      return prev.map((row, idx) => {
        if (row.uid !== uid) return row;
        URL.revokeObjectURL(row.url);
        return { ...row, ...sliceSingleSegment(decoded, idx, safeStart, safeEnd) };
      });
    });
  };

  const handleAdjustAudioBoundary = (uid: string, field: 'startSec' | 'endSec', delta: number) => {
    const target = audioRows.find((r) => r.uid === uid);
    if (!target) return;
    if (field === 'startSec') {
      handleUpdateBoundary(uid, target.startSec + delta, target.endSec);
    } else {
      handleUpdateBoundary(uid, target.startSec, target.endSec + delta);
    }
  };

  /** 一键基于 LRC/原始锚点 + 静音区局部精修（保留句数与文字 100% 不变，绝不跨句错位） */
  const handleSnapAllToSilence = () => {
    if (!decoded || audioRows.length === 0) return;
    pushUndoSnapshot(audioRows);
    setError(null);
    stopSegPreview();
    const snapped = refineBoundsWithLrcAnchors(
      decoded.mono,
      decoded.sampleRate,
      decoded.durationSec,
      audioRows.map((r) => ({
        startSec: r.anchorStartSec ?? r.startSec,
        endSec: r.anchorEndSec ?? r.endSec,
        text: r.en,
      }))
    );
    setAudioRows((prev) =>
      prev.map((row, idx) => {
        const b = snapped[idx];
        if (!b || (b.startSec === row.startSec && b.endSec === row.endSec)) return row;
        URL.revokeObjectURL(row.url);
        return { ...row, ...sliceSingleSegment(decoded, idx, b.startSec, b.endSec) };
      })
    );
  };

  /** 纯静音谷自由自动断句（无需 Whisper 模型，按停顿自动切出干净句子） */
  const handleAutoSegmentBySilence = () => {
    if (!decoded) return;
    pushUndoSnapshot(audioRows);
    setError(null);
    stopSegPreview();
    const minSilenceSec =
      silenceSensitivity === 'tight' ? 0.3 : silenceSensitivity === 'loose' ? 0.72 : 0.45;
    const bounds = autoSegmentBySilence(decoded.mono, decoded.sampleRate, decoded.durationSec, {
      minSilenceSec,
      minSegmentSec: 0.7,
      maxSegmentSec: 18,
    });
    if (bounds.length === 0) {
      setError('未能检测到有效语音断句，请尝试调整断句灵敏度或手动新增句子。');
      return;
    }

    const oldRows = audioRows;
    const next: EditableAudioRow[] = bounds.map((b, idx) => {
      const seg = sliceSingleSegment(decoded, idx, b.startSec, b.endSec);
      const inherited =
        oldRows.length === bounds.length
          ? oldRows[idx]
          : idx < referenceSentences.length
          ? referenceSentences[idx]
          : undefined;
      return {
        ...seg,
        uid: `auto-${idx}-${Date.now()}`,
        en: inherited?.en ?? '',
        zh: inherited?.zh ?? '',
      };
    });
    replaceAudioRows(next);
    if (next[0]) setSelectedAudioUid(next[0].uid);
    if (referenceSentences.length > 0 && bounds.length !== referenceSentences.length) {
      setError(
        `自由断句切出 ${bounds.length} 段（与已有课文 ${referenceSentences.length} 句数量不一致），请点击「对齐已有课文 (${referenceSentences.length}句)」自动合并/对齐为 1:1 精确句数！`
      );
    }
  };

  /** 在指定时间点（如波形指针处）将覆盖该时间点的句子一分为二 */
  const handleSplitAtTime = (timeSec: number) => {
    if (!decoded) return;
    const idx = audioRows.findIndex(
      (r) => timeSec > r.startSec + 0.15 && timeSec < r.endSec - 0.15
    );
    if (idx < 0) return;
    pushUndoSnapshot(audioRows);
    stopSegPreview();

    const target = audioRows[idx];
    const splitSec = Number(timeSec.toFixed(2));
    URL.revokeObjectURL(target.url);

    const words = target.en.trim().split(/\s+/).filter(Boolean);
    let firstEn = target.en;
    let secondEn = '';
    if (words.length >= 2) {
      const ratio = (splitSec - target.startSec) / Math.max(0.1, target.endSec - target.startSec);
      const cutWordIdx = Math.max(1, Math.min(words.length - 1, Math.round(words.length * ratio)));
      firstEn = words.slice(0, cutWordIdx).join(' ');
      secondEn = words.slice(cutWordIdx).join(' ');
    }

    const seg1 = sliceSingleSegment(decoded, idx, target.startSec, splitSec);
    const seg2 = sliceSingleSegment(decoded, idx + 1, splitSec, target.endSec);
    const newUid2 = `split-${Date.now()}`;

    const row1: EditableAudioRow = {
      ...seg1,
      uid: target.uid,
      en: firstEn,
      zh: target.zh,
      matchedOriginalEn: target.matchedOriginalEn,
    };
    const row2: EditableAudioRow = {
      ...seg2,
      uid: newUid2,
      en: secondEn,
      zh: '',
    };

    setAudioRows((prev) => [...prev.slice(0, idx), row1, row2, ...prev.slice(idx + 1)]);
    setSelectedAudioUid(newUid2);
  };

  /** 在指定时间点插入新句片段 */
  const handleAddAtTime = (timeSec: number) => {
    if (!decoded) return;
    pushUndoSnapshot(audioRows);
    stopSegPreview();
    const startSec = Number(Math.max(0, Math.min(decoded.durationSec - 0.3, timeSec)).toFixed(2));
    const endSec = Number(Math.min(decoded.durationSec, startSec + 2.5).toFixed(2));
    const seg = sliceSingleSegment(decoded, audioRows.length, startSec, endSec);
    const uid = `add-${Date.now()}`;
    const newRow: EditableAudioRow = { ...seg, uid, en: '', zh: '' };
    setAudioRows((prev) => [...prev, newRow].sort((a, b) => a.startSec - b.startSec));
    setSelectedAudioUid(uid);
  };

  /** 在第 idx 句下方插入一条新句 */
  const handleInsertRowAfter = (idx: number) => {
    if (!decoded) return;
    const curr = audioRows[idx];
    const nextRow = audioRows[idx + 1];
    if (!curr) return;
    pushUndoSnapshot(audioRows);
    stopSegPreview();
    const startSec = Number(Math.min(decoded.durationSec - 0.25, curr.endSec).toFixed(2));
    const defaultEnd = nextRow ? Math.max(startSec + 0.5, nextRow.startSec) : startSec + 2.5;
    const endSec = Number(Math.min(decoded.durationSec, defaultEnd).toFixed(2));
    const seg = sliceSingleSegment(decoded, idx + 1, startSec, endSec);
    const uid = `ins-${Date.now()}`;
    const row: EditableAudioRow = { ...seg, uid, en: '', zh: '' };
    setAudioRows((prev) => [...prev.slice(0, idx + 1), row, ...prev.slice(idx + 1)]);
    setSelectedAudioUid(uid);
  };

  const handlePlayAudioRow = (row: EditableAudioRow) => {
    if (playingUid === row.uid) {
      stopSegPreview();
      return;
    }
    stopSegPreview();
    const audio = new Audio(row.url);
    segPlayerRef.current = audio;
    setPlayingUid(row.uid);
    audio.onended = () => setPlayingUid(null);
    audio.onerror = () => setPlayingUid(null);
    void audio.play().catch(() => setPlayingUid(null));
  };

  /** 一键自动翻译（文本模式） */
  const handleAutoTranslateTextMode = async () => {
    if (previewEnSentences.length === 0 || isTranslating) return;
    setError(null);
    setIsTranslating(true);
    setTranslateProgress(`准备翻译 ${previewEnSentences.length} 句...`);
    try {
      const translated = await translateEnSentencesBatch(
        previewEnSentences,
        (done, total) => {
          setTranslateProgress(`翻译中 (${done}/${total})...`);
        },
        { adminKey: cloudAdminKey, title }
      );
      setZhText(translated.join('\n'));
    } catch (err) {
      setError(err instanceof Error ? err.message : '自动翻译失败，请检查网络连接');
    } finally {
      setIsTranslating(false);
      setTranslateProgress('');
    }
  };

  /** 一键自动翻译（音频识别模式） */
  const handleAutoTranslateAudioMode = async () => {
    if (audioRows.length === 0 || isTranslating) return;
    pushUndoSnapshot(audioRows);
    setError(null);
    setIsTranslating(true);
    const hasMissing = audioRows.some((r) => !r.zh.trim());
    const targetIndices = audioRows
      .map((r, i) => ({ r, i }))
      .filter(({ r }) => (!hasMissing ? true : !r.zh.trim()))
      .map(({ i }) => i);

    setTranslateProgress(`准备翻译 ${targetIndices.length} 句...`);
    try {
      await translateEnSentencesBatch(
        targetIndices.map((i) => audioRows[i].en),
        (done, total, batchIdx, zh) => {
          const rowIdx = targetIndices[batchIdx];
          setTranslateProgress(`翻译中 (${done}/${total})...`);
          setAudioRows((prev) =>
            prev.map((row, idx) => (idx === rowIdx ? { ...row, zh } : row))
          );
        },
        { adminKey: cloudAdminKey, title }
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '自动翻译失败，请检查网络连接');
    } finally {
      setIsTranslating(false);
      setTranslateProgress('');
    }
  };

  /** 提交保存：文本模式 */
  const handleSubmitText = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsSaving(true);
    try {
      const lesson = buildLessonFromText({
        bookId,
        id: lessonId,
        title,
        zhTitle,
        enText,
        zhText,
        books,
      });
      await onSaveLessons([lesson]);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '文本解析或保存失败');
    } finally {
      setIsSaving(false);
    }
  };

  /** 提交保存：音频识别建课/更新模式（同步保存校准文本 + 真人单句语音 / 云端 R2） */
  const handleSubmitAudio = async (e: React.FormEvent) => {
    e.preventDefault();
    const validRows = audioRows.filter((r) => r.en.trim().length > 0);
    if (validRows.length === 0) {
      setError('请先上传音频并等待识别出至少一句有效英文');
      return;
    }

    stopSegPreview();
    setIsSaving(true);
    setError(null);
    try {
      const stage =
        currentBookMeta.stages.find((s) => lessonId >= s.range[0] && lessonId <= s.range[1]) ??
        currentBookMeta.stages[0];

      // 云端模式：直接原封不动上传整篇原版音频（不切片、不重编码），各句共享 audioUrl + startSec/endSec
      let masterAudioUrl: string | undefined = cloudMasterAudioUrl ?? undefined;
      if (cloudAdminKey && uploadedAudioBlob && !masterAudioUrl) {
        masterAudioUrl = await adminUploadAudioSlice(
          cloudAdminKey,
          uploadedAudioBlob,
          bookId,
          lessonId,
          0
        );
        setCloudMasterAudioUrl(masterAudioUrl);
      }

      const sentences: SentenceItem[] = [];
      for (let i = 0; i < validRows.length; i++) {
        const r = validRows[i];
        const en = r.en.trim();
        if (masterAudioUrl) {
          if (uploadedAudioBlob && i === 0) {
            await setRealAudioBlob(en, uploadedAudioBlob, masterAudioUrl);
          }
          sentences.push({
            id: `${bookId}-l${lessonId}-s${i + 1}`,
            en,
            zh: r.zh.trim() || '（未提供对应中文翻译）',
            audioUrl: masterAudioUrl,
            startSec: Number(r.startSec.toFixed(2)),
            endSec: Number(r.endSec.toFixed(2)),
          });
        } else {
          await setRealAudioBlob(en, r.blob);
          sentences.push({
            id: `${bookId}-l${lessonId}-s${i + 1}`,
            en,
            zh: r.zh.trim() || '（未提供对应中文翻译）',
            startSec: Number(r.startSec.toFixed(2)),
            endSec: Number(r.endSec.toFixed(2)),
          });
        }
      }

      // 同步持久化完整音频识别工程，方便下次打开继续调整边界/合并/文案
      if (uploadedAudioBlob) {
        await saveAudioProject({
          bookId,
          lessonId,
          fileName: audioFileName || `lesson-${lessonId}.audio`,
          alignMode: audioAlignMode,
          audioBlob: uploadedAudioBlob,
          whisperChunks,
          rows: validRows.map((r) => ({
            en: r.en.trim(),
            zh: r.zh.trim(),
            startSec: r.startSec,
            endSec: r.endSec,
            matchedOriginalEn: r.matchedOriginalEn,
          })),
          updatedAt: Date.now(),
        });
      }

      const lesson: LessonData = {
        bookId,
        id: lessonId,
        unit: stage?.unit ?? 1,
        title: title.trim() || `Lesson ${lessonId}`,
        zhTitle: zhTitle.trim() || `第 ${lessonId} 课`,
        grammarFocus: editingLesson?.grammarFocus ?? ['真人原声', '精听训练'],
        isPlayable: true,
        sentences,
        grammarClozes: editingLesson?.grammarClozes ?? [],
        syntaxOrders: editingLesson?.syntaxOrders ?? [],
      };

      await onSaveLessons([lesson]);
      onAudioChanged?.();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存真人语音与课文失败');
    } finally {
      setIsSaving(false);
    }
  };

  /** 提交保存：JSON 批量模式 */
  const handleSubmitJson = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsSaving(true);
    try {
      const lessons = parseLessonJson(jsonText, bookId, books);
      await onSaveLessons(lessons);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'JSON 解析或保存失败');
    } finally {
      setIsSaving(false);
    }
  };

  const handleClearRealAudio = async () => {
    if (!editingLesson) return;
    if (!window.confirm('确定清除本课已导入的真人语音，恢复自动 Kokoro AI 文本转语音吗？')) return;
    await deleteRealAudioBlobs(editingLesson.sentences.map((s) => s.en));
    await deleteAudioProject(bookId, lessonId);
    setExistingRealCount(0);
    setUploadedAudioBlob(null);
    setDecoded(null);
    setWhisperChunks([]);
    setAudioFileName('');
    setRestoredFromSaved(false);
    replaceAudioRows([]);
    setFullAudioUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    onAudioChanged?.();
  };

  const hasMatchedOriginals = audioRows.some(
    (r) => r.matchedOriginalEn && r.matchedOriginalEn !== r.en
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-md p-0 sm:p-5"
      onClick={onClose}
    >
      <div
        className="w-full max-w-6xl h-[100dvh] sm:h-[90vh] rounded-none sm:rounded-3xl border-0 sm:border shadow-2xl overflow-hidden flex flex-col pt-safe pb-safe"
        style={{
          backgroundColor: 'var(--bg-secondary)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text-primary)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶部栏：统一三模式切换 */}
        <div
          className="px-4 sm:px-6 py-3 sm:py-4 border-b flex flex-wrap items-center justify-between gap-2.5 sm:gap-3 shrink-0"
          style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
        >
          <div>
            <h2 className="font-bold text-base sm:text-lg leading-tight">
              {isEditing
                ? `课程内容与音频工作台 · ${currentBookMeta.shortName} L${lessonId}`
                : '新建 / 导入课程工作台'}
            </h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              支持纯文本建课（自动 AI 配音 + 一键翻译）或上传真人音频（自动识别文字 + 人工校准合并 + 音画同步）
            </p>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 w-full sm:w-auto justify-between sm:justify-end">
            <div
              className="inline-flex p-1 rounded-xl border gap-1 overflow-x-auto no-scrollbar"
              style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border-color)' }}
            >
              {(
                [
                  { id: 'text', label: '文本编辑', icon: <FileText className="w-3.5 h-3.5 shrink-0" /> },
                  { id: 'audio', label: '音频识别', icon: <Mic className="w-3.5 h-3.5 shrink-0" /> },
                  { id: 'json', label: 'JSON 批量', icon: <FileJson className="w-3.5 h-3.5 shrink-0" /> },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setMode(t.id);
                    setError(null);
                  }}
                  className={`px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition ${
                    mode === t.id ? 'text-white' : ''
                  }`}
                  style={
                    mode === t.id
                      ? { backgroundColor: 'var(--accent)' }
                      : { color: 'var(--text-secondary)' }
                  }
                >
                  {t.icon}
                  <span>{t.label}</span>
                </button>
              ))}
            </div>

            <button
              onClick={onClose}
              className="p-2 rounded-xl border hover:opacity-80 cursor-pointer shrink-0"
              style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 共享元信息条（文本模式和音频模式都直接填写教材、课号与标题） */}
        {mode !== 'json' && (
          <div
            className="px-6 py-3 border-b grid grid-cols-2 sm:grid-cols-12 gap-3 shrink-0"
            style={{ borderColor: 'var(--border-color)' }}
          >
            <div className="sm:col-span-2">
              <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
                所属教材
              </label>
              <select
                value={bookId}
                onChange={(e) => {
                  setBookId(e.target.value);
                  if (!isEditing) setLessonId(1);
                }}
                className="w-full px-3 py-2 rounded-xl border text-xs font-medium outline-none"
                style={{
                  backgroundColor: 'var(--bg-card)',
                  borderColor: 'var(--border-color)',
                  color: 'var(--text-primary)',
                }}
              >
                {books.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.shortName}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
                课号 (1–{maxLessons})
              </label>
              <input
                type="number"
                min={1}
                max={maxLessons}
                value={lessonId}
                onChange={(e) =>
                  setLessonId(Math.max(1, Math.min(maxLessons, Number(e.target.value))))
                }
                className="w-full px-3 py-2 rounded-xl border text-xs font-mono-code outline-none"
                style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
              />
            </div>

            <div className="col-span-2 sm:col-span-4">
              <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
                英文标题
              </label>
              <input
                ref={titleInputRef}
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="如 A private conversation"
                className="w-full px-3 py-2 rounded-xl border text-xs outline-none focus:ring-2 focus:ring-sky-400/40"
                style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
              />
            </div>

            <div className="col-span-2 sm:col-span-4">
              <label className="block text-[11px] mb-1" style={{ color: 'var(--text-muted)' }}>
                中文标题
              </label>
              <input
                type="text"
                value={zhTitle}
                onChange={(e) => setZhTitle(e.target.value)}
                placeholder="如 私人谈话"
                className="w-full px-3 py-2 rounded-xl border text-xs outline-none focus:ring-2 focus:ring-sky-400/40"
                style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
              />
            </div>
          </div>
        )}

        {error && (
          <div className="px-6 py-2.5 bg-rose-500/15 border-b border-rose-500/30 text-rose-400 text-xs shrink-0">
            {error}
          </div>
        )}

        {/* ==================== 模式 1：文本建课与双栏精修 ==================== */}
        {mode === 'text' && (
          <form onSubmit={handleSubmitText} className="flex-1 flex flex-col min-h-0">
            <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 overflow-y-auto lg:overflow-hidden">
              <div
                className="lg:col-span-6 p-4 sm:p-5 flex flex-col gap-4 border-b lg:border-b-0 lg:border-r min-h-0 lg:overflow-y-auto"
                style={{ borderColor: 'var(--border-color)' }}
              >
                <div className="flex-1 flex flex-col min-h-48">
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      英文正文（自动按句号/问号/感叹号断句）
                    </label>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => textLrcFileInputRef.current?.click()}
                        className="px-2.5 py-1 rounded-lg border text-[11px] font-semibold text-violet-400 flex items-center gap-1 cursor-pointer hover:bg-violet-500/10"
                        style={{ borderColor: 'rgba(139,92,246,0.4)' }}
                      >
                        <FileText className="w-3 h-3" />
                        <span>从 .lrc 加载文章</span>
                      </button>
                      <input
                        ref={textLrcFileInputRef}
                        type="file"
                        accept=".lrc,.txt"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void handleLoadLrcAsArticle(f);
                          e.target.value = '';
                        }}
                      />
                      <span className="text-[11px] font-mono-code text-sky-400">
                        已识别 {previewEnSentences.length} 句
                      </span>
                    </div>
                  </div>
                  <textarea
                    ref={enTextareaRef}
                    required
                    value={enText}
                    onChange={(e) => setEnText(e.target.value)}
                    placeholder="直接贴入整篇英文课文，未上传真人音频时将自动使用 Kokoro-82M AI 朗读..."
                    className="flex-1 w-full p-4 rounded-2xl border font-mono-code text-sm leading-relaxed outline-none focus:ring-2 focus:ring-sky-400/50 resize-none"
                    style={{
                      backgroundColor: 'var(--bg-card)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>

                <div className="flex-1 flex flex-col min-h-40">
                  <div className="flex items-center justify-between mb-1.5 gap-2">
                    <label className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                      中文翻译（支持一键自动翻译）
                    </label>
                    <button
                      type="button"
                      disabled={previewEnSentences.length === 0 || isTranslating}
                      onClick={() => void handleAutoTranslateTextMode()}
                      className="px-2.5 py-1 rounded-lg border text-[11px] font-semibold text-emerald-400 flex items-center gap-1 cursor-pointer hover:bg-emerald-500/10 disabled:opacity-40"
                      style={{ borderColor: 'rgba(16,185,129,0.4)' }}
                    >
                      {isTranslating ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Languages className="w-3 h-3" />
                      )}
                      <span>{isTranslating ? translateProgress : '一键自动翻译中文'}</span>
                    </button>
                  </div>
                  <textarea
                    value={zhText}
                    onChange={(e) => setZhText(e.target.value)}
                    placeholder="可点击上方「一键自动翻译中文」，或手动粘贴中文翻译..."
                    className="flex-1 w-full p-4 rounded-2xl border text-sm leading-relaxed outline-none focus:ring-2 focus:ring-sky-400/50 resize-none"
                    style={{
                      backgroundColor: 'var(--bg-card)',
                      borderColor: 'var(--border-color)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
              </div>

              {/* 右栏：实时逐句对齐预览 */}
              <div
                className="lg:col-span-6 p-5 flex flex-col min-h-0"
                style={{ backgroundColor: 'color-mix(in srgb, var(--bg-primary) 50%, transparent)' }}
              >
                <div className="flex items-center justify-between gap-2 mb-3 shrink-0">
                  <div className="text-xs font-bold">实时断句与中英对齐预览</div>
                  {previewEnSentences.length > 0 && (
                    <span
                      className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                        isTextAligned
                          ? 'bg-emerald-500/15 text-emerald-400'
                          : 'bg-amber-500/15 text-amber-400'
                      }`}
                    >
                      {isTextAligned ? (
                        <>
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>
                            {previewZhSentences.length === 0
                              ? `已切分 ${previewEnSentences.length} 句`
                              : `${previewEnSentences.length} 句完美对齐`}
                          </span>
                        </>
                      ) : (
                        <>
                          <AlertTriangle className="w-3.5 h-3.5" />
                          <span>
                            英 {previewEnSentences.length} / 中 {previewZhSentences.length} 偏差
                          </span>
                        </>
                      )}
                    </span>
                  )}
                </div>

                <div className="flex-1 overflow-y-auto space-y-2 pr-1">
                  {previewEnSentences.length === 0 ? (
                    <div
                      className="h-full rounded-2xl border border-dashed flex flex-col items-center justify-center text-center p-6 text-xs space-y-1.5"
                      style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
                    >
                      <FileText className="w-7 h-7 opacity-40" />
                      <div>在左侧粘贴英文正文，右侧实时预览逐句切分结果</div>
                      <div>若手里有真人 MP3，可直接切到顶部「音频识别建课」</div>
                    </div>
                  ) : (
                    previewEnSentences.map((s, idx) => (
                      <div
                        key={idx}
                        className="p-3 rounded-2xl border flex items-start gap-2.5"
                        style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
                      >
                        <span className="text-[11px] font-mono-code font-bold text-sky-400 mt-0.5 shrink-0">
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <div className="space-y-0.5 min-w-0">
                          <div className="text-sm font-medium leading-relaxed">{s}</div>
                          {previewZhSentences[idx] && (
                            <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                              {previewZhSentences[idx]}
                            </div>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>

            <div
              className="px-6 py-4 border-t flex items-center justify-between gap-3 shrink-0"
              style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
            >
              <div className="flex items-center gap-3">
                {isEditing && isCustomLesson && onDeleteCustom && (
                  <button
                    type="button"
                    onClick={() => {
                      if (window.confirm('确定要删除/重置这篇自定义文章吗？')) {
                        onDeleteCustom(bookId, lessonId);
                        onClose();
                      }
                    }}
                    className="px-3.5 py-2 rounded-xl border text-xs font-medium text-rose-400 flex items-center gap-1.5 cursor-pointer hover:bg-rose-500/10"
                    style={{ borderColor: 'rgba(244,63,94,0.35)' }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>删除/重置</span>
                  </button>
                )}
                <span className="hidden sm:inline text-xs" style={{ color: 'var(--text-muted)' }}>
                  未上传真人音频时，保存后自动走 Kokoro-82M 语音朗读
                </span>
              </div>

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2.5 rounded-xl border text-sm cursor-pointer"
                  style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="px-6 py-2.5 rounded-xl text-sm font-bold text-white flex items-center gap-1.5 cursor-pointer shadow-md"
                  style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)' }}
                >
                  {isEditing ? <Save className="w-4 h-4" /> : <Sparkles className="w-4 h-4" />}
                  <span>
                    {isEditing ? '保存文章修改' : `保存并解锁 ${currentBookMeta.shortName} L${lessonId}`}
                  </span>
                </button>
              </div>
            </div>
          </form>
        )}

        {/* ==================== 模式 2：上传音频自动识别文字 + 人工校准 + 自动翻译 ==================== */}
        {mode === 'audio' && (
          <form onSubmit={handleSubmitAudio} noValidate className="flex-1 flex flex-col min-h-0">
            <div className="flex-1 min-h-0 flex flex-col p-4 sm:p-5 gap-3 overflow-hidden">
              {/* 操作工具条（固定在顶部） */}
              <div
                className="p-3 rounded-2xl border flex flex-wrap items-center justify-between gap-2.5 shrink-0"
                style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
              >
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={isRecognizing}
                    onClick={() => audioFileInputRef.current?.click()}
                    className="px-4 py-2 rounded-xl text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer shadow-md disabled:opacity-50"
                    style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)' }}
                  >
                    <Upload className="w-4 h-4" />
                    <span>{decoded ? '更换音频 / MP3+LRC' : '选择音频或 MP3+LRC'}</span>
                  </button>
                  <input
                    ref={audioFileInputRef}
                    type="file"
                    accept="audio/*,.lrc,.txt"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files && e.target.files.length > 0) {
                        void handleUploadAudioAndLrcFiles(e.target.files);
                      }
                      e.target.value = '';
                    }}
                  />

                  <button
                    type="button"
                    disabled={isRecognizing}
                    onClick={() => lrcFileInputRef.current?.click()}
                    className="px-3 py-2 rounded-xl border text-xs font-semibold text-violet-400 flex items-center gap-1.5 cursor-pointer hover:bg-violet-500/10 disabled:opacity-50"
                    style={{ borderColor: 'rgba(139,92,246,0.4)' }}
                    title="导入 .lrc 同步字幕文件，免模型按时间轴精确切分"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>{lrcFileName ? '更换 LRC 字幕' : '导入 .lrc 字幕'}</span>
                  </button>
                  <input
                    ref={lrcFileInputRef}
                    type="file"
                    accept=".lrc,.txt"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUploadLrcFile(f);
                      e.target.value = '';
                    }}
                  />

                  {audioFileName && (
                    <span className="text-xs font-mono-code text-sky-400">
                      {audioFileName} {decoded ? `(${decoded.durationSec.toFixed(1)}s)` : ''}
                    </span>
                  )}

                  {lrcFileName && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-violet-500/15 text-violet-400">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      字幕：{lrcFileName}
                      {pendingLrcText && !decoded ? '（待上传音频）' : ''}
                    </span>
                  )}

                  {isRestoringProject && (
                    <span className="inline-flex items-center gap-1.5 text-xs text-sky-400">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      正在恢复上次保存的音频与识别结果...
                    </span>
                  )}

                  {restoredFromSaved && !isRestoringProject && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-sky-500/15 text-sky-400">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      已恢复上次保存的识别工程，可直接继续调整
                    </span>
                  )}

                  {existingRealCount > 0 && !restoredFromSaved && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-400">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      当前已绑定 {existingRealCount} 句真人语音
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {decoded && !isRecognizing && (
                    <div
                      className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl border text-[11px]"
                      style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border-color)' }}
                    >
                      {referenceSentences.length > 0 ? (
                        <button
                          type="button"
                          onClick={handleOfflineSilenceSlice}
                          className="px-2.5 py-1 rounded-lg font-semibold text-white bg-sky-500 hover:bg-sky-400 flex items-center gap-1 cursor-pointer"
                          title="严格按已有课文/LRC 句数切分音频，结合全局 DP 自动消除语速漂移与结尾提示音"
                        >
                          <Scissors className="w-3 h-3" />
                          <span>按课文智能断句 ({referenceSentences.length}句)</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={handleAutoSegmentBySilence}
                          className="px-2.5 py-1 rounded-lg font-semibold text-white bg-sky-500 hover:bg-sky-400 flex items-center gap-1 cursor-pointer"
                          title="根据静音停顿自由切分音频"
                        >
                          <Scissors className="w-3 h-3" />
                          <span>自动断句</span>
                        </button>
                      )}
                      {audioRows.length > 0 && (
                        <button
                          type="button"
                          onClick={handleSnapAllToSilence}
                          className="px-2.5 py-1 rounded-lg font-semibold text-amber-400 hover:bg-amber-500/15 flex items-center gap-1 cursor-pointer"
                          title="保留当前所有句子和文字不变，一键把每句起止边界吸附到平坦无波静音区"
                        >
                          <Wand2 className="w-3 h-3" />
                          <span>吸附无波区</span>
                        </button>
                      )}
                      {referenceSentences.length > 0 && (
                        <>
                          <select
                            value={silenceSensitivity}
                            onChange={(e) =>
                              setSilenceSensitivity(e.target.value as 'tight' | 'normal' | 'loose')
                            }
                            className="px-1 py-0.5 rounded-lg bg-transparent outline-none text-[11px]"
                            style={{ color: 'var(--text-muted)' }}
                            title="纯自由静音切分停顿灵敏度"
                          >
                            <option value="tight">紧凑 0.30s</option>
                            <option value="normal">标准 0.45s</option>
                            <option value="loose">宽松 0.72s</option>
                          </select>
                          <button
                            type="button"
                            onClick={handleAutoSegmentBySilence}
                            className="px-2 py-1 rounded-lg font-medium hover:bg-slate-500/15 cursor-pointer"
                            style={{ color: 'var(--text-muted)' }}
                            title="忽略已有课文句数，纯按音频静音停顿自由切分"
                          >
                            自由切分
                          </button>
                        </>
                      )}
                    </div>
                  )}

                  {decoded && whisperChunks.length > 0 && !isRecognizing && (
                    <div
                      className="inline-flex p-0.5 rounded-xl border text-[11px]"
                      style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border-color)' }}
                    >
                      <button
                        type="button"
                        onClick={() => buildRowsFromAsr(decoded, whisperChunks)}
                        className={`px-2.5 py-1 rounded-lg font-semibold cursor-pointer ${
                          audioAlignMode === 'asr' ? 'text-white' : ''
                        }`}
                        style={
                          audioAlignMode === 'asr'
                            ? { backgroundColor: 'var(--accent)' }
                            : { color: 'var(--text-secondary)' }
                        }
                      >
                        音频自然识别 (音画100%同步)
                      </button>
                      {referenceSentences.length > 0 && (
                        <button
                          type="button"
                          onClick={() => buildRowsFromExisting(decoded, whisperChunks)}
                          className={`px-2.5 py-1 rounded-lg font-semibold cursor-pointer ${
                            audioAlignMode === 'existing' ? 'text-white' : ''
                          }`}
                          style={
                            audioAlignMode === 'existing'
                              ? { backgroundColor: 'var(--accent)' }
                              : { color: 'var(--text-secondary)' }
                          }
                        >
                          对齐已有课文
                        </button>
                      )}
                    </div>
                  )}

                  {decoded && audioRows.length > 0 && !isRecognizing && (
                    <>
                      {decoded && audioRows.length > 0 && !isRecognizing && (
                        <div
                          className="inline-flex items-center gap-0.5 p-0.5 rounded-xl border text-[11px]"
                          style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border-color)' }}
                        >
                          <button
                            type="button"
                            disabled={undoStack.length === 0}
                            onClick={handleUndoAudio}
                            className="px-2 py-1 rounded-lg font-semibold flex items-center gap-1 cursor-pointer hover:bg-slate-500/15 disabled:opacity-35 disabled:cursor-not-allowed"
                            style={{ color: 'var(--text-primary)' }}
                            title="撤回上一步调整 (Ctrl+Z)"
                          >
                            <Undo2 className="w-3.5 h-3.5" />
                            <span>撤回</span>
                          </button>
                          <button
                            type="button"
                            disabled={redoStack.length === 0}
                            onClick={handleRedoAudio}
                            className="px-2 py-1 rounded-lg font-semibold flex items-center gap-1 cursor-pointer hover:bg-slate-500/15 disabled:opacity-35 disabled:cursor-not-allowed"
                            style={{ color: 'var(--text-primary)' }}
                            title="前进到下一步调整 (Ctrl+Y / Ctrl+Shift+Z)"
                          >
                            <Redo2 className="w-3.5 h-3.5" />
                            <span>前进</span>
                          </button>
                        </div>
                      )}

                      {hasMatchedOriginals && (
                        <button
                          type="button"
                          onClick={() =>
                            setAudioRows((prev) =>
                              prev.map((r) =>
                                r.matchedOriginalEn ? { ...r, en: r.matchedOriginalEn } : r
                              )
                            )
                          }
                          className="px-2.5 py-1.5 rounded-xl border text-xs font-semibold text-amber-400 flex items-center gap-1 cursor-pointer hover:bg-amber-500/10"
                          style={{ borderColor: 'rgba(245,158,11,0.4)' }}
                        >
                          <Wand2 className="w-3.5 h-3.5" />
                          <span>套用原课文校准</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isTranslating || audioRows.length === 0}
                        onClick={() => void handleAutoTranslateAudioMode()}
                        className="px-3 py-1.5 rounded-xl border text-xs font-semibold text-emerald-400 flex items-center gap-1 cursor-pointer hover:bg-emerald-500/10 disabled:opacity-50"
                        style={{ borderColor: 'rgba(16,185,129,0.4)' }}
                      >
                        {isTranslating ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Languages className="w-3.5 h-3.5" />
                        )}
                        <span>{isTranslating ? translateProgress : '一键自动翻译中文'}</span>
                      </button>
                    </>
                  )}

                  {existingRealCount > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleClearRealAudio()}
                      className="px-2.5 py-1.5 rounded-xl border text-xs text-rose-400 flex items-center gap-1 cursor-pointer"
                      style={{ borderColor: 'rgba(244,63,94,0.35)' }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>清除真人语音</span>
                    </button>
                  )}
                </div>
              </div>

              {isLoadingCloudWaveform ? (
                <div
                  className="p-12 rounded-2xl border flex flex-col items-center justify-center gap-3 text-center"
                  style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
                >
                  <Loader2 className="w-8 h-8 text-sky-400 animate-spin" />
                  <div className="text-sm font-bold text-sky-400">
                    正在从云端拉取本课音频并合成完整波形图...
                  </div>
                  <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    加载完成后可直接拖动起止边界、断句并调整对应文本
                  </div>
                </div>
              ) : isRecognizing ? (
                <div
                  className="p-12 rounded-2xl border flex flex-col items-center justify-center gap-4 text-center"
                  style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
                >
                  <Loader2 className="w-9 h-9 text-sky-400 animate-spin" />
                  <div className="space-y-1">
                    <div className="text-sm font-bold text-sky-400">
                      {whisperProgress?.detail ?? '正在用本地 Whisper 识别音频文字与精确时间轴...'}
                    </div>
                    <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                      识别完成后可自由修改每句英文/中文、合并断句、删除开头旁白并一键翻译
                    </div>
                  </div>
                  {whisperProgress && (
                    <div className="w-full max-w-md space-y-1">
                      <div className="h-2 rounded-full bg-slate-700/60 overflow-hidden">
                        <div
                          className={`h-full bg-sky-400 transition-all duration-300 ${
                            whisperProgress.stage === 'transcribing' ? 'animate-pulse' : ''
                          }`}
                          style={{ width: `${whisperProgress.progress}%` }}
                        />
                      </div>
                      <div className="text-xs font-mono-code text-sky-400">
                        {whisperProgress.stage === 'transcribing'
                          ? '正在听音转写每一句...'
                          : `${whisperProgress.progress}%`}
                      </div>
                    </div>
                  )}
                </div>
              ) : decoded && audioRows.length > 0 ? (
                <>
                  {/* 完整交互式波形图断句台（固定在顶部，不随句子列表滚动） */}
                  <div className="shrink-0">
                    <AudioWaveformEditor
                      decoded={decoded}
                      fullAudioUrl={fullAudioUrl}
                      rows={audioRows}
                      selectedUid={selectedAudioUid ?? audioRows[0]?.uid ?? null}
                      onSelectRow={(uid) => setSelectedAudioUid(uid)}
                      onBoundaryChange={handleUpdateBoundary}
                      onSplitAtTime={handleSplitAtTime}
                      onAddAtTime={handleAddAtTime}
                    />
                  </div>

                  {/* 逐句校准卡片（独立上下滚动） */}
                  <div className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-2.5 pb-1">
                    {audioRows.map((row, idx) => {
                      const isPlayingThis = playingUid === row.uid;
                      const isSelected = selectedAudioUid === row.uid;
                      return (
                        <div
                          key={row.uid}
                          onClick={() => setSelectedAudioUid(row.uid)}
                          className={`p-3.5 rounded-2xl border space-y-2.5 transition ${
                            isSelected ? 'ring-1 ring-sky-400/70' : ''
                          }`}
                          style={{
                            backgroundColor: 'var(--bg-card)',
                            borderColor:
                              isPlayingThis || isSelected ? 'var(--accent)' : 'var(--border-color)',
                          }}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono-code font-bold text-sky-400">
                                #{String(idx + 1).padStart(2, '0')}
                              </span>
                              <label className="inline-flex items-center gap-1 font-mono-code" style={{ color: 'var(--text-muted)' }}>
                                <span>起</span>
                                <input
                                  type="number"
                                  step="0.01"
                                  min={idx > 0 ? audioRows[idx - 1].endSec : 0}
                                  max={Math.max(
                                    idx > 0 ? audioRows[idx - 1].endSec : 0,
                                    Number((row.endSec - 0.15).toFixed(2))
                                  )}
                                  value={row.startSec}
                                  onChange={(e) => {
                                    const v = Number(e.target.value);
                                    if (!Number.isNaN(v)) handleUpdateBoundary(row.uid, v, row.endSec);
                                  }}
                                  className="w-16 px-1.5 py-0.5 rounded border text-[11px] font-mono-code outline-none"
                                  style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border-color)', color: 'var(--text-primary)' }}
                                />
                              </label>
                              <label className="inline-flex items-center gap-1 font-mono-code" style={{ color: 'var(--text-muted)' }}>
                                <span>终</span>
                                <input
                                  type="number"
                                  step="0.01"
                                  min={Number((row.startSec + 0.15).toFixed(2))}
                                  max={
                                    idx < audioRows.length - 1
                                      ? audioRows[idx + 1].startSec
                                      : Number(decoded.durationSec.toFixed(2))
                                  }
                                  value={row.endSec}
                                  onChange={(e) => {
                                    const v = Number(e.target.value);
                                    if (!Number.isNaN(v)) handleUpdateBoundary(row.uid, row.startSec, v);
                                  }}
                                  className="w-16 px-1.5 py-0.5 rounded border text-[11px] font-mono-code outline-none"
                                  style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border-color)', color: 'var(--text-primary)' }}
                                />
                              </label>
                              <span className="font-mono-code text-[10px]" style={{ color: 'var(--text-muted)' }}>
                                ({(row.endSec - row.startSec).toFixed(2)}s)
                              </span>
                              {row.matchedOriginalEn && row.matchedOriginalEn !== row.en && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setAudioRows((prev) =>
                                      prev.map((r) =>
                                        r.uid === row.uid
                                          ? { ...r, en: row.matchedOriginalEn! }
                                          : r
                                      )
                                    )
                                  }
                                  className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-400 cursor-pointer hover:bg-amber-500/25"
                                >
                                  校对为原课文拼写
                                </button>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              {idx > 0 && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleMergeAudioRowUp(idx);
                                  }}
                                  className="px-2 py-1 rounded-lg border text-purple-400 flex items-center gap-1 cursor-pointer hover:bg-purple-500/10"
                                  style={{ borderColor: 'rgba(168,85,247,0.35)' }}
                                  title="把这句的文字和音频无缝合并到上一句（句数 -1）"
                                >
                                  <Merge className="w-3 h-3" />
                                  <span>并入上句</span>
                                </button>
                              )}
                              {idx < audioRows.length - 1 && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleMergeNextAudioKeepText(idx);
                                  }}
                                  className="px-2 py-1 rounded-lg border text-cyan-400 flex items-center gap-1 cursor-pointer hover:bg-cyan-500/10"
                                  style={{ borderColor: 'rgba(34,211,238,0.4)' }}
                                  title="保留全部文字不变：将下一句音频并入本句，后续句音频整体后移一格，末句自动覆盖末尾剩余语音"
                                >
                                  <Merge className="w-3 h-3 rotate-180" />
                                  <span>并下音</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleSplitAtTime((row.startSec + row.endSec) / 2);
                                }}
                                disabled={row.endSec - row.startSec < 0.4}
                                className="px-2 py-1 rounded-lg border text-amber-400 flex items-center gap-1 cursor-pointer hover:bg-amber-500/10 disabled:opacity-35"
                                style={{ borderColor: 'rgba(245,158,11,0.35)' }}
                                title="从中点将此句拆分为两句（也可在上方波形图拖动指针精准断开）"
                              >
                                <Scissors className="w-3 h-3" />
                                <span>拆分</span>
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleInsertRowAfter(idx);
                                }}
                                className="px-2 py-1 rounded-lg border text-emerald-400 flex items-center gap-1 cursor-pointer hover:bg-emerald-500/10"
                                style={{ borderColor: 'rgba(16,185,129,0.35)' }}
                                title="在此句下方插入新句"
                              >
                                <Plus className="w-3 h-3" />
                                <span>下插</span>
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleAdjustAudioBoundary(row.uid, 'startSec', -0.1);
                                }}
                                className="px-1.5 py-1 rounded-lg border cursor-pointer"
                                style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
                              >
                                起-0.1
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleAdjustAudioBoundary(row.uid, 'startSec', 0.1);
                                }}
                                className="px-1.5 py-1 rounded-lg border cursor-pointer"
                                style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
                              >
                                起+0.1
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleAdjustAudioBoundary(row.uid, 'endSec', -0.1);
                                }}
                                className="px-1.5 py-1 rounded-lg border cursor-pointer"
                                style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
                              >
                                终-0.1
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleAdjustAudioBoundary(row.uid, 'endSec', 0.1);
                                }}
                                className="px-1.5 py-1 rounded-lg border cursor-pointer"
                                style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
                              >
                                终+0.1
                              </button>
                              <button
                                type="button"
                                onClick={() => handlePlayAudioRow(row)}
                                className={`px-2.5 py-1 rounded-lg font-semibold flex items-center gap-1 cursor-pointer ${
                                  isPlayingThis ? 'bg-sky-500 text-white' : 'bg-sky-500/15 text-sky-400'
                                }`}
                              >
                                {isPlayingThis ? (
                                  <Square className="w-3 h-3 fill-current" />
                                ) : (
                                  <Play className="w-3 h-3 fill-current" />
                                )}
                                <span>{isPlayingThis ? '停' : '试听'}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  pushUndoSnapshot(audioRows);
                                  stopSegPreview();
                                  setAudioRows((prev) => {
                                    const t = prev.find((r) => r.uid === row.uid);
                                    if (t) URL.revokeObjectURL(t.url);
                                    return prev.filter((r) => r.uid !== row.uid);
                                  });
                                }}
                                className="p-1.5 rounded-lg text-rose-400 hover:bg-rose-500/15 cursor-pointer"
                                title="删除此句（如删除开头旁白）"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
                            <input
                              type="text"
                              value={row.en}
                              onChange={(e) =>
                                setAudioRows((prev) =>
                                  prev.map((r) =>
                                    r.uid === row.uid ? { ...r, en: e.target.value } : r
                                  )
                                )
                              }
                              placeholder="英文句子（可直接修改校准）"
                              className="w-full px-3 py-2 rounded-xl border font-mono-code text-sm outline-none focus:ring-2 focus:ring-sky-400/50"
                              style={{
                                backgroundColor: 'var(--bg-secondary)',
                                borderColor: 'var(--border-color)',
                                color: 'var(--text-primary)',
                              }}
                            />
                            <input
                              type="text"
                              value={row.zh}
                              onChange={(e) =>
                                setAudioRows((prev) =>
                                  prev.map((r) =>
                                    r.uid === row.uid ? { ...r, zh: e.target.value } : r
                                  )
                                )
                              }
                              placeholder="中文翻译（点击「一键自动翻译中文」或手动填写）"
                              className="w-full px-3 py-2 rounded-xl border text-sm outline-none focus:ring-2 focus:ring-emerald-400/50"
                              style={{
                                backgroundColor: 'var(--bg-secondary)',
                                borderColor: 'var(--border-color)',
                                color: 'var(--text-primary)',
                              }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              ) : (
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDraggingAudio(true);
                  }}
                  onDragLeave={() => setIsDraggingAudio(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDraggingAudio(false);
                    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                      void handleUploadAudioAndLrcFiles(e.dataTransfer.files);
                    }
                  }}
                  onClick={() => audioFileInputRef.current?.click()}
                  className={`p-14 rounded-2xl border-2 border-dashed flex flex-col items-center justify-center text-center gap-3 cursor-pointer transition ${
                    isDraggingAudio ? 'border-sky-400 bg-sky-500/10' : 'hover:border-sky-400/60'
                  }`}
                  style={{ borderColor: isDraggingAudio ? undefined : 'var(--border-strong)', color: 'var(--text-muted)' }}
                >
                  <Mic className="w-10 h-10 text-sky-400 opacity-80" />
                  <div className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                    拖拽或点击上传 MP3 + LRC 字幕，或单独上传整篇英语音频
                  </div>
                  <p className="text-xs max-w-lg leading-relaxed">
                    同时选入 <strong>MP3 + LRC</strong> 可免模型秒级精确切分与导入双语字幕；单独上传音频则由本地 <strong>Whisper AI</strong> 自动转写与对齐，保存后一次性建课并绑定真人原声！
                  </p>
                  {decoded && !isRecognizing && (
                    <div className="mt-2 flex flex-wrap items-center justify-center gap-2.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void runWhisperRecognition(decoded);
                        }}
                        className="px-4 py-2 rounded-xl border text-xs font-semibold text-sky-400 bg-sky-500/10 cursor-pointer hover:bg-sky-500/20 transition"
                        style={{ borderColor: 'rgba(14,165,233,0.45)' }}
                      >
                        重新解析当前音频
                      </button>
                      {referenceSentences.length > 0 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOfflineSilenceSlice();
                          }}
                          className="px-4 py-2 rounded-xl border text-xs font-semibold text-emerald-400 bg-emerald-500/10 cursor-pointer hover:bg-emerald-500/20 transition"
                          style={{ borderColor: 'rgba(16,185,129,0.45)' }}
                        >
                          离线静音谷切分对齐已有 {referenceSentences.length} 句课文（免下载模型）
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div
              className="px-4 sm:px-6 py-3 sm:py-4 border-t flex items-center justify-between gap-2.5 shrink-0"
              style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
            >
              <span className="hidden sm:inline text-xs" style={{ color: 'var(--text-muted)' }}>
                保存将同时写入校准后的课文文本，并绑定这 {audioRows.length} 句真人音频
              </span>
              <div className="flex items-center justify-end gap-2.5 w-full sm:w-auto">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2.5 rounded-xl border text-sm whitespace-nowrap shrink-0 cursor-pointer"
                  style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={audioRows.length === 0 || isSaving || isRecognizing}
                  className="flex-1 sm:flex-initial px-4 sm:px-6 py-2.5 rounded-xl text-sm font-bold text-white flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 shadow-md"
                  style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)' }}
                >
                  {isSaving ? <Loader2 className="w-4 h-4 animate-spin shrink-0" /> : <Save className="w-4 h-4 shrink-0" />}
                  <span>保存课文与 {audioRows.length} 句真人语音</span>
                </button>
              </div>
            </div>
          </form>
        )}

        {/* ==================== 模式 3：JSON 批量双栏模式 ==================== */}
        {mode === 'json' && (
          <form onSubmit={handleSubmitJson} className="flex-1 flex flex-col min-h-0">
            <div
              className="px-6 py-3 border-b flex flex-wrap items-center justify-between gap-2 shrink-0"
              style={{ borderColor: 'var(--border-color)' }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const content = getLessonJsonTemplate(bookId, lessonId, books);
                    const blob = new Blob([content], { type: 'application/json' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `${bookId}-lesson-${lessonId}-template.json`;
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                  className="px-3 py-1.5 rounded-lg border text-xs flex items-center gap-1.5 cursor-pointer"
                  style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>下载 JSON 模板</span>
                </button>
                <button
                  type="button"
                  onClick={() => jsonFileInputRef.current?.click()}
                  className="px-3 py-1.5 rounded-lg border text-xs flex items-center gap-1.5 cursor-pointer"
                  style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>选择本地 JSON 文件</span>
                </button>
                <input
                  ref={jsonFileInputRef}
                  type="file"
                  accept="application/json"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) {
                      const reader = new FileReader();
                      reader.onload = () => setJsonText(String(reader.result ?? ''));
                      reader.readAsText(f);
                    }
                    e.target.value = '';
                  }}
                />
              </div>
              <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                支持单课对象或整册数组批量导入
              </span>
            </div>

            <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 overflow-hidden">
              <div
                className="lg:col-span-7 p-5 flex flex-col border-b lg:border-b-0 lg:border-r min-h-0"
                style={{ borderColor: 'var(--border-color)' }}
              >
                <textarea
                  ref={jsonTextareaRef}
                  required
                  value={jsonText}
                  onChange={(e) => setJsonText(e.target.value)}
                  placeholder='粘贴单课 JSON 或整册数组...'
                  className="flex-1 w-full p-4 rounded-2xl border text-xs font-mono-code leading-relaxed outline-none focus:ring-2 focus:ring-sky-400/50 resize-none"
                  style={{
                    backgroundColor: 'var(--bg-card)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              <div
                className="lg:col-span-5 p-5 flex flex-col min-h-0 overflow-y-auto"
                style={{ backgroundColor: 'color-mix(in srgb, var(--bg-primary) 50%, transparent)' }}
              >
                <div className="text-xs font-bold mb-3">JSON 实时校验预览</div>
                {jsonPreview.parseError ? (
                  <div className="p-4 rounded-2xl border border-rose-500/40 bg-rose-500/10 text-rose-400 text-xs">
                    {jsonPreview.parseError}
                  </div>
                ) : jsonPreview.lessons.length === 0 ? (
                  <div
                    className="flex-1 rounded-2xl border border-dashed flex items-center justify-center text-xs"
                    style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
                  >
                    粘贴 JSON 后实时预览课程清单
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-emerald-400">
                      ✓ 校验通过：共 {jsonPreview.lessons.length} 篇课文
                    </div>
                    {jsonPreview.lessons.map((l) => (
                      <div
                        key={`${l.bookId}-${l.id}`}
                        className="p-3 rounded-2xl border"
                        style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
                      >
                        <div className="text-xs font-bold text-sky-400">
                          {findBookMeta(books, l.bookId).shortName} · L{l.id} ({l.sentences.length} 句)
                        </div>
                        <div className="text-sm font-semibold">{l.title}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div
              className="px-6 py-4 border-t flex justify-end gap-2.5 shrink-0"
              style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
            >
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded-xl border text-sm cursor-pointer"
                style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
              >
                取消
              </button>
              <button
                type="submit"
                className="px-6 py-2.5 rounded-xl text-sm font-bold text-white cursor-pointer shadow-md"
                style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)' }}
              >
                确认导入 JSON
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
