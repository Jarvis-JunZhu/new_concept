/**
 * 浏览器麦克风录音与实时 60fps 声波采样器
 */
export interface RecordingResult {
  blob: Blob;
  url: string;
  durationMs: number;
}

export class VoiceRecorder {
  private mediaStream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: BlobPart[] = [];
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private rafId: number | null = null;
  private startedAt = 0;

  async start(onSpectrum: (bars: number[]) => void): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('当前浏览器不支持麦克风录音，请使用 Chrome 或 Edge');
    }

    this.mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    this.chunks = [];
    this.startedAt = Date.now();

    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : MediaRecorder.isTypeSupported('audio/webm')
      ? 'audio/webm'
      : '';

    this.recorder = mimeType
      ? new MediaRecorder(this.mediaStream, { mimeType })
      : new MediaRecorder(this.mediaStream);

    this.recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) {
        this.chunks.push(e.data);
      }
    };

    // 实时音频可视化分析
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (Ctx) {
      this.audioCtx = new Ctx();
      const source = this.audioCtx.createMediaStreamSource(this.mediaStream);
      this.analyser = this.audioCtx.createAnalyser();
      this.analyser.fftSize = 64;
      this.analyser.smoothingTimeConstant = 0.72;
      source.connect(this.analyser);

      const dataArray = new Uint8Array(this.analyser.frequencyBinCount);
      const tick = () => {
        if (!this.analyser) return;
        this.analyser.getByteFrequencyData(dataArray);
        // 采样 20 根美观对称的声波柱（0.12 - 1.0）
        const bars: number[] = [];
        for (let i = 0; i < 20; i++) {
          const val = dataArray[i % dataArray.length] ?? 0;
          bars.push(Math.max(0.14, Math.min(1, val / 185)));
        }
        onSpectrum(bars);
        this.rafId = requestAnimationFrame(tick);
      };
      tick();
    }

    this.recorder.start();
  }

  stop(): Promise<RecordingResult | null> {
    return new Promise((resolve) => {
      const durationMs = Math.max(200, Date.now() - this.startedAt);
      const cleanup = () => {
        if (this.rafId !== null) {
          cancelAnimationFrame(this.rafId);
          this.rafId = null;
        }
        if (this.audioCtx) {
          void this.audioCtx.close().catch(() => {});
          this.audioCtx = null;
        }
        this.analyser = null;
        if (this.mediaStream) {
          this.mediaStream.getTracks().forEach((t) => t.stop());
          this.mediaStream = null;
        }
      };

      if (!this.recorder || this.recorder.state === 'inactive') {
        cleanup();
        resolve(null);
        return;
      }

      const rec = this.recorder;
      rec.onstop = () => {
        const blob = new Blob(this.chunks, { type: rec.mimeType || 'audio/webm' });
        const url = URL.createObjectURL(blob);
        this.recorder = null;
        cleanup();
        resolve({ blob, url, durationMs });
      };

      try {
        rec.stop();
      } catch {
        cleanup();
        resolve(null);
      }
    });
  }
}
