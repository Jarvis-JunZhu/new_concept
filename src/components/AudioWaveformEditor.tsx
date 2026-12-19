import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Pause,
  Scissors,
  Plus,
  ZoomIn,
  ZoomOut,
  AudioWaveform,
} from 'lucide-react';
import type { DecodedLessonAudio } from '../utils/audioSlicer';

export interface WaveformSegmentItem {
  uid: string;
  startSec: number;
  endSec: number;
  en: string;
}

interface AudioWaveformEditorProps {
  decoded: DecodedLessonAudio;
  fullAudioUrl: string | null;
  rows: WaveformSegmentItem[];
  selectedUid: string | null;
  onSelectRow: (uid: string) => void;
  onBoundaryChange: (uid: string, startSec: number, endSec: number) => void;
  onSplitAtTime: (timeSec: number) => void;
  onAddAtTime: (timeSec: number) => void;
}

function formatTimeSec(sec: number): string {
  const safe = Math.max(0, sec);
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  const cs = Math.floor((safe % 1) * 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export const AudioWaveformEditor: React.FC<AudioWaveformEditorProps> = ({
  decoded,
  fullAudioUrl,
  rows,
  selectedUid,
  onSelectRow,
  onBoundaryChange,
  onSplitAtTime,
  onAddAtTime,
}) => {
  const [zoom, setZoom] = useState<number>(1);
  const [cursorSec, setCursorSec] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [containerWidth, setContainerWidth] = useState<number>(720);
  const [hoverCursor, setHoverCursor] = useState<'default' | 'ew-resize' | 'pointer'>('default');
  const [dragPreview, setDragPreview] = useState<{
    uid: string;
    edge: 'start' | 'end';
    sec: number;
  } | null>(null);

  const scrollBoxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const dragStateRef = useRef<{
    uid: string;
    edge: 'start' | 'end';
    minSec: number;
    maxSec: number;
    currentSec: number;
    origStart: number;
    origEnd: number;
  } | null>(null);

  const duration = Math.max(0.1, decoded.durationSec);
  const canvasWidth =
    zoom === 1 ? containerWidth : Math.max(containerWidth, Math.round(containerWidth * zoom));
  const canvasHeight = 136;
  const rulerHeight = 22;

  // 监听外层容器宽度自适应
  useEffect(() => {
    const el = scrollBoxRef.current;
    if (!el) return;
    const update = () => {
      if (el.clientWidth > 0) setContainerWidth(el.clientWidth);
    };
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  // 同步音频播放指针
  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      if (audioRef.current && !audioRef.current.paused) {
        setCursorSec(audioRef.current.currentTime);
        rafId = window.requestAnimationFrame(tick);
      }
    };
    if (isPlaying) {
      rafId = window.requestAnimationFrame(tick);
    }
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [isPlaying]);

  // 高分辨率波形柱缓存（随 canvasWidth 变化重算）
  const waveBars = useMemo(() => {
    const barCount = Math.max(120, Math.min(4000, Math.floor(canvasWidth / 2)));
    const mono = decoded.mono;
    const step = Math.max(1, Math.floor(mono.length / barCount));
    const vals = new Float32Array(barCount);
    let maxPeak = 0.001;
    for (let i = 0; i < barCount; i++) {
      const s = i * step;
      const e = Math.min(mono.length, s + step);
      let pk = 0;
      for (let j = s; j < e; j++) {
        const v = Math.abs(mono[j]);
        if (v > pk) pk = v;
      }
      vals[i] = pk;
      if (pk > maxPeak) maxPeak = pk;
    }
    for (let i = 0; i < barCount; i++) {
      vals[i] = Math.max(0.04, vals[i] / maxPeak);
    }
    return vals;
  }, [decoded.mono, canvasWidth]);

  // 绘制完整波形、时间刻度、句子区间、边界手柄与播放指针
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = canvasWidth * dpr;
    canvas.height = canvasHeight * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    // 1. 背景
    ctx.fillStyle = '#0b1322';
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);

    // 2. 时间刻度尺
    ctx.fillStyle = '#111c32';
    ctx.fillRect(0, 0, canvasWidth, rulerHeight);
    ctx.strokeStyle = 'rgba(148,163,184,0.22)';
    ctx.beginPath();
    ctx.moveTo(0, rulerHeight);
    ctx.lineTo(canvasWidth, rulerHeight);
    ctx.stroke();

    const pxPerSec = canvasWidth / duration;
    const stepSec =
      pxPerSec >= 60 ? 1 : pxPerSec >= 25 ? 2 : pxPerSec >= 10 ? 5 : pxPerSec >= 4 ? 10 : 20;

    ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';
    for (let t = 0; t <= duration; t += stepSec) {
      const x = t * pxPerSec;
      ctx.strokeStyle = 'rgba(148,163,184,0.35)';
      ctx.beginPath();
      ctx.moveTo(x, rulerHeight - 6);
      ctx.lineTo(x, rulerHeight);
      ctx.stroke();

      ctx.fillStyle = '#94a3b8';
      const m = Math.floor(t / 60);
      const s = Math.floor(t % 60);
      ctx.fillText(`${m}:${String(s).padStart(2, '0')}`, Math.min(canvasWidth - 28, x + 3), 10);
    }

    const waveTop = rulerHeight + 4;
    const waveHeight = canvasHeight - waveTop - 6;
    const waveMidY = waveTop + waveHeight / 2;

    // 3. 句子区间色块
    rows.forEach((r, idx) => {
      const sSec =
        dragPreview && dragPreview.uid === r.uid && dragPreview.edge === 'start'
          ? dragPreview.sec
          : r.startSec;
      const eSec =
        dragPreview && dragPreview.uid === r.uid && dragPreview.edge === 'end'
          ? dragPreview.sec
          : r.endSec;

      const x1 = (sSec / duration) * canvasWidth;
      const x2 = (eSec / duration) * canvasWidth;
      const w = Math.max(2, x2 - x1);
      const isSelected = r.uid === selectedUid;

      ctx.fillStyle = isSelected
        ? 'rgba(14, 165, 233, 0.24)'
        : idx % 2 === 0
        ? 'rgba(16, 185, 129, 0.11)'
        : 'rgba(56, 189, 248, 0.08)';
      ctx.fillRect(x1, rulerHeight, w, canvasHeight - rulerHeight);

      // 序号标签
      if (w >= 18) {
        ctx.fillStyle = isSelected ? '#38bdf8' : 'rgba(148,163,184,0.85)';
        ctx.font = 'bold 10px ui-monospace, monospace';
        ctx.fillText(`#${idx + 1}`, x1 + 4, rulerHeight + 10);
      }
    });

    // 4. 波形柱
    const barW = canvasWidth / waveBars.length;
    for (let i = 0; i < waveBars.length; i++) {
      const amp = waveBars[i];
      const h = Math.max(2, amp * (waveHeight * 0.9));
      const x = i * barW;
      const t = (i / waveBars.length) * duration;
      const inSelected = rows.some(
        (r) => r.uid === selectedUid && t >= r.startSec && t <= r.endSec
      );
      ctx.fillStyle = inSelected ? 'rgba(56, 189, 248, 0.9)' : 'rgba(148, 163, 184, 0.52)';
      ctx.fillRect(x, waveMidY - h / 2, Math.max(1, barW - 0.5), h);
    }

    // 5. 句子边界线与可拖动手柄
    rows.forEach((r) => {
      const sSec =
        dragPreview && dragPreview.uid === r.uid && dragPreview.edge === 'start'
          ? dragPreview.sec
          : r.startSec;
      const eSec =
        dragPreview && dragPreview.uid === r.uid && dragPreview.edge === 'end'
          ? dragPreview.sec
          : r.endSec;

      const x1 = (sSec / duration) * canvasWidth;
      const x2 = (eSec / duration) * canvasWidth;
      const isSelected = r.uid === selectedUid;

      // 起点线
      ctx.strokeStyle = isSelected ? '#10b981' : 'rgba(16,185,129,0.55)';
      ctx.lineWidth = isSelected ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(x1, rulerHeight);
      ctx.lineTo(x1, canvasHeight);
      ctx.stroke();

      // 终点线
      ctx.strokeStyle = isSelected ? '#f59e0b' : 'rgba(245,158,11,0.45)';
      ctx.lineWidth = isSelected ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(x2, rulerHeight);
      ctx.lineTo(x2, canvasHeight);
      ctx.stroke();

      if (isSelected) {
        // 起点手柄（绿色小三角/块）
        ctx.fillStyle = '#10b981';
        ctx.fillRect(x1 - 4, rulerHeight, 8, 12);
        // 终点手柄（琥珀色小块）
        ctx.fillStyle = '#f59e0b';
        ctx.fillRect(x2 - 4, canvasHeight - 12, 8, 12);
      }
    });

    // 6. 播放指针（蓝色竖线）
    const playX = (cursorSec / duration) * canvasWidth;
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(playX, 0);
    ctx.lineTo(playX, canvasHeight);
    ctx.stroke();

    ctx.fillStyle = '#38bdf8';
    ctx.beginPath();
    ctx.moveTo(playX - 5, 0);
    ctx.lineTo(playX + 5, 0);
    ctx.lineTo(playX, 7);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }, [canvasWidth, canvasHeight, duration, rows, selectedUid, waveBars, cursorSec, dragPreview]);

  const xToSec = useCallback(
    (clientX: number): number => {
      const canvas = canvasRef.current;
      if (!canvas) return 0;
      const rect = canvas.getBoundingClientRect();
      const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
      return Number(((x / Math.max(1, rect.width)) * duration).toFixed(2));
    },
    [duration]
  );

  // 检测鼠标是否命中某句起止边界（优先检测当前选中句）
  const hitTestEdge = useCallback(
    (clientX: number): { uid: string; edge: 'start' | 'end'; sec: number } | null => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const thresholdPx = 7;

      const ordered = [...rows].sort((a, b) =>
        a.uid === selectedUid ? -1 : b.uid === selectedUid ? 1 : 0
      );

      for (const r of ordered) {
        const xStart = (r.startSec / duration) * rect.width;
        const xEnd = (r.endSec / duration) * rect.width;
        if (Math.abs(x - xStart) <= thresholdPx) {
          return { uid: r.uid, edge: 'start', sec: r.startSec };
        }
        if (Math.abs(x - xEnd) <= thresholdPx) {
          return { uid: r.uid, edge: 'end', sec: r.endSec };
        }
      }
      return null;
    },
    [rows, selectedUid, duration]
  );

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const hit = hitTestEdge(e.clientX);
    if (hit) {
      const rowIdx = rows.findIndex((r) => r.uid === hit.uid);
      if (rowIdx < 0) return;
      const row = rows[rowIdx];
      const prevRow = rowIdx > 0 ? rows[rowIdx - 1] : null;
      const nextRow = rowIdx < rows.length - 1 ? rows[rowIdx + 1] : null;
      const minStartAllowed = prevRow ? Math.max(0, prevRow.endSec) : 0;
      const maxEndAllowed = nextRow ? Math.min(duration, nextRow.startSec) : duration;

      onSelectRow(row.uid);
      dragStateRef.current = {
        uid: row.uid,
        edge: hit.edge,
        // 严格防交叉：当前句起点不得早于上一句终点，终点不得晚于下一句起点
        minSec:
          hit.edge === 'start'
            ? Math.min(minStartAllowed, Math.max(0, row.endSec - 0.15))
            : row.startSec + 0.15,
        maxSec:
          hit.edge === 'start'
            ? row.endSec - 0.15
            : Math.max(maxEndAllowed, Math.min(duration, row.startSec + 0.15)),
        currentSec: hit.sec,
        origStart: row.startSec,
        origEnd: row.endSec,
      };
      setDragPreview({ uid: row.uid, edge: hit.edge, sec: hit.sec });
      return;
    }

    // 非边界点击：定位播放指针并选中对应句子
    const sec = xToSec(e.clientX);
    setCursorSec(sec);
    if (audioRef.current) {
      audioRef.current.currentTime = sec;
    }
    const matched = rows.find((r) => sec >= r.startSec && sec <= r.endSec);
    if (matched) {
      onSelectRow(matched.uid);
    }
  };

  useEffect(() => {
    const handleMove = (e: MouseEvent) => {
      const drag = dragStateRef.current;
      if (!drag) return;
      const rawSec = xToSec(e.clientX);
      const clamped = Number(Math.max(drag.minSec, Math.min(drag.maxSec, rawSec)).toFixed(2));
      drag.currentSec = clamped;
      setDragPreview({ uid: drag.uid, edge: drag.edge, sec: clamped });
    };

    const handleUp = () => {
      const drag = dragStateRef.current;
      if (!drag) return;
      dragStateRef.current = null;
      setDragPreview(null);
      if (drag.edge === 'start') {
        onBoundaryChange(drag.uid, drag.currentSec, drag.origEnd);
      } else {
        onBoundaryChange(drag.uid, drag.origStart, drag.currentSec);
      }
    };

    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [xToSec, onBoundaryChange]);

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (dragStateRef.current) return;
    const hit = hitTestEdge(e.clientX);
    setHoverCursor(hit ? 'ew-resize' : 'pointer');
  };

  const togglePlayFromCursor = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      audio.currentTime = cursorSec;
      void audio.play();
      setIsPlaying(true);
    } else {
      audio.pause();
      setIsPlaying(false);
    }
  };

  const canSplitAtCursor = rows.some(
    (r) => cursorSec > r.startSec + 0.15 && cursorSec < r.endSec - 0.15
  );

  return (
    <div
      className="p-3.5 rounded-2xl border space-y-2.5"
      style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
    >
      {/* 顶部控制条 */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-1.5 font-semibold">
            <AudioWaveform className="w-4 h-4 text-sky-400" />
            <span>完整波形断句台</span>
          </span>
          <span className="font-mono-code text-[11px] text-sky-400">
            {formatTimeSec(cursorSec)} / {formatTimeSec(duration)}
          </span>
          <span className="hidden md:inline text-[11px]" style={{ color: 'var(--text-muted)' }}>
            点击波形定位试听 · 拖动绿/橙边界线调起止点
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {fullAudioUrl && (
            <button
              type="button"
              onClick={togglePlayFromCursor}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1 cursor-pointer ${
                isPlaying ? 'bg-sky-500 text-white' : 'bg-sky-500/15 text-sky-400 hover:bg-sky-500/25'
              }`}
            >
              {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3 fill-current" />}
              <span>{isPlaying ? '暂停' : '从指针试听'}</span>
            </button>
          )}

          <button
            type="button"
            disabled={!canSplitAtCursor}
            onClick={() => onSplitAtTime(cursorSec)}
            className="px-2.5 py-1 rounded-lg border text-[11px] font-semibold text-amber-400 flex items-center gap-1 cursor-pointer hover:bg-amber-500/10 disabled:opacity-35 disabled:cursor-not-allowed"
            style={{ borderColor: 'rgba(245,158,11,0.4)' }}
            title={
              canSplitAtCursor
                ? `在 ${cursorSec.toFixed(2)}s 处将当前句拆分为两句`
                : '请先点击波形，把蓝色指针放到某句内部再点击断开'
            }
          >
            <Scissors className="w-3 h-3" />
            <span>在指针处断句</span>
          </button>

          <button
            type="button"
            onClick={() => onAddAtTime(cursorSec)}
            className="px-2.5 py-1 rounded-lg border text-[11px] font-semibold text-emerald-400 flex items-center gap-1 cursor-pointer hover:bg-emerald-500/10"
            style={{ borderColor: 'rgba(16,185,129,0.4)' }}
            title={`从 ${cursorSec.toFixed(2)}s 处插入一个新句子片段`}
          >
            <Plus className="w-3 h-3" />
            <span>此处新增句</span>
          </button>

          <div
            className="inline-flex items-center rounded-lg border p-0.5 text-[11px]"
            style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-secondary)' }}
          >
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(1, z / 2))}
              disabled={zoom <= 1}
              className="p-1 rounded hover:bg-sky-500/15 disabled:opacity-35 cursor-pointer"
              title="缩小波形"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="px-1.5 font-mono-code text-[10px]">{zoom}x</span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(8, z * 2))}
              disabled={zoom >= 8}
              className="p-1 rounded hover:bg-sky-500/15 disabled:opacity-35 cursor-pointer"
              title="放大波形（精细断句）"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* 可缩放、可横向滚动的完整波形 Canvas */}
      <div
        ref={scrollBoxRef}
        className={`w-full rounded-xl border border-slate-700/60 bg-[#0b1322] ${
          zoom > 1 ? 'overflow-x-auto' : 'overflow-x-hidden'
        }`}
      >
        <canvas
          ref={canvasRef}
          onMouseDown={handleMouseDown}
          onMouseMove={handleCanvasMouseMove}
          onMouseLeave={() => setHoverCursor('default')}
          style={{
            width: `${canvasWidth}px`,
            height: `${canvasHeight}px`,
            cursor: hoverCursor,
            display: 'block',
          }}
        />
      </div>

      {/* 隐藏原生 audio 驱动指针播放 */}
      {fullAudioUrl && (
        <audio
          ref={audioRef}
          src={fullAudioUrl}
          onEnded={() => setIsPlaying(false)}
          onPause={() => setIsPlaying(false)}
          onPlay={() => setIsPlaying(true)}
          className="hidden"
        />
      )}
    </div>
  );
};
