import React, { useRef, useState } from 'react';
import {
  Sparkles,
  Library,
  BookmarkCheck,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  Sun,
  Moon,
  Flame,
  Download,
  Upload,
  CheckCircle2,
  Loader2,
  X,
  Play,
  ShieldCheck,
  Cloud,
} from 'lucide-react';
import {
  KOKORO_VOICES,
  type KokoroVoiceId,
  type ThemeMode,
  type UserStats,
} from '../types/lesson';
import { playSentence, type KokoroModelState } from '../utils/audioEngine';

export type ShellTab = 'home' | 'library' | 'review' | 'admin';

interface AppShellProps {
  activeTab: ShellTab;
  onTabChange: (tab: ShellTab) => void;
  hideChrome?: boolean;
  externalSettingsOpen?: boolean;
  onExternalSettingsClose?: () => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
  soundFxEnabled: boolean;
  onToggleSoundFx: () => void;
  voiceId: KokoroVoiceId;
  onChangeVoice: (voiceId: KokoroVoiceId) => void;
  modelState: KokoroModelState;
  cachedAudioCount: number;
  stats: UserStats;
  reviewBadgeCount: number;
  onExportData: () => void;
  onImportData: (file: File) => void;
  children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({
  activeTab,
  onTabChange,
  hideChrome = false,
  externalSettingsOpen = false,
  onExternalSettingsClose,
  theme,
  onToggleTheme,
  soundFxEnabled,
  onToggleSoundFx,
  voiceId,
  onChangeVoice,
  modelState,
  cachedAudioCount,
  stats,
  reviewBadgeCount,
  onExportData,
  onImportData,
  children,
}) => {
  const [internalSettingsOpen, setInternalSettingsOpen] = useState(false);
  const settingsOpen = internalSettingsOpen || externalSettingsOpen;
  const closeSettings = () => {
    setInternalSettingsOpen(false);
    onExternalSettingsClose?.();
  };
  const [testingVoiceId, setTestingVoiceId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const activeVoice = KOKORO_VOICES.find((v) => v.id === voiceId) ?? KOKORO_VOICES[0];

  const handleTestVoice = (id: KokoroVoiceId) => {
    setTestingVoiceId(id);
    const v = KOKORO_VOICES.find((item) => item.id === id);
    playSentence({
      text: 'Practice makes progress. Let us enjoy learning English today!',
      voiceId: id,
      accent: v?.accent ?? 'en-GB',
      rate: 1.0,
      onEnd: () => setTestingVoiceId(null),
      onError: () => setTestingVoiceId(null),
    });
  };

  const navItems: { id: ShellTab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { id: 'home', label: '今日学习', icon: <Sparkles className="w-4 h-4" /> },
    { id: 'library', label: '课程库', icon: <Library className="w-4 h-4" /> },
    {
      id: 'review',
      label: '复习本',
      icon: <BookmarkCheck className="w-4 h-4" />,
      badge: reviewBadgeCount,
    },
  ];

  return (
    <div className="min-h-screen ambient-backdrop flex flex-col md:flex-row">
      {/* 桌面端左侧极简导航栏 */}
      {!hideChrome && (
        <aside
          className="hidden md:flex md:w-60 md:flex-col md:justify-between border-r sticky top-0 h-screen p-4 shrink-0"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--bg-secondary) 78%, transparent)',
            borderColor: 'var(--border-color)',
            backdropFilter: 'blur(20px)',
          }}
        >
          <div className="space-y-7">
            {/* Brand */}
            <button
              onClick={() => onTabChange('home')}
              className="flex items-center gap-3 px-2 py-1 text-left cursor-pointer group"
            >
              <div
                className="w-9 h-9 rounded-xl flex items-center justify-center font-black text-sm text-white shadow-lg"
                style={{
                  background: 'linear-gradient(135deg, #38bdf8 0%, #10b981 100%)',
                }}
              >
                ES
              </div>
              <div>
                <div className="font-bold text-sm tracking-tight">EchoStudio</div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  通用沉浸式英语工作台
                </div>
              </div>
            </button>

            {/* 三大核心导航 */}
            <nav className="space-y-1.5">
              {navItems.map((item) => {
                const isAct = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => onTabChange(item.id)}
                    className={`w-full px-3.5 py-2.5 rounded-xl text-sm font-medium flex items-center justify-between transition cursor-pointer ${
                      isAct ? 'text-white shadow-sm' : 'hover:opacity-90'
                    }`}
                    style={
                      isAct
                        ? {
                            background:
                              'linear-gradient(135deg, rgba(56,189,248,0.22), rgba(16,185,129,0.16))',
                            border: '1px solid rgba(56,189,248,0.35)',
                            color: 'var(--text-primary)',
                          }
                        : { color: 'var(--text-secondary)', border: '1px solid transparent' }
                    }
                  >
                    <span className="flex items-center gap-2.5">
                      <span className={isAct ? 'text-sky-400' : 'opacity-75'}>{item.icon}</span>
                      <span>{item.label}</span>
                    </span>
                    {item.badge && item.badge > 0 ? (
                      <span className="px-1.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/20 text-amber-400">
                        {item.badge}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </nav>
          </div>

          {/* 底部低调 AI 语音胶囊 + 音色设置 */}
          <div className="space-y-2.5">
            {/* 打卡徽章 */}
            <div
              className="px-3 py-2 rounded-xl border flex items-center justify-between text-xs"
              style={{
                backgroundColor: 'var(--bg-card)',
                borderColor: 'var(--border-color)',
              }}
            >
              <span className="flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
                <Flame className="w-3.5 h-3.5 text-amber-400" />
                <span>连续学习</span>
              </span>
              <span className="font-bold text-amber-400">{stats.streakDays} 天</span>
            </div>

            {/* 云端音频状态胶囊 */}
            <div
              className="px-3 py-2.5 rounded-xl border space-y-1.5"
              style={{
                backgroundColor: 'var(--bg-card)',
                borderColor: 'var(--border-color)',
              }}
            >
              <div className="flex items-center justify-between text-[11px]">
                <span className="flex items-center gap-1.5 font-medium truncate">
                  {modelState.status === 'loading' ? (
                    <Loader2 className="w-3.5 h-3.5 text-sky-400 animate-spin shrink-0" />
                  ) : modelState.status === 'ready' ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  ) : (
                    <Cloud className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                  )}
                  <span className="truncate" style={{ color: 'var(--text-secondary)' }}>
                    {modelState.status === 'ready'
                      ? '云端 + 离线语音就绪'
                      : modelState.status === 'loading'
                      ? `加载离线语音 ${modelState.progress}%`
                      : '云端按需播放（免下载）'}
                  </span>
                </span>
              </div>
              {modelState.status === 'loading' && (
                <div className="w-full h-1 rounded-full bg-slate-700/60 overflow-hidden">
                  <div
                    className="h-full bg-sky-400 transition-all duration-300"
                    style={{ width: `${modelState.progress}%` }}
                  />
                </div>
              )}
              <div className="text-[11px] flex items-center justify-between" style={{ color: 'var(--text-muted)' }}>
                <span className="truncate">{activeVoice.label}</span>
                <span>{cachedAudioCount} 句已缓存</span>
              </div>
            </div>

            <button
              onClick={() => setInternalSettingsOpen(true)}
              className="w-full px-3 py-2.5 rounded-xl border text-xs font-medium flex items-center justify-between cursor-pointer hover:opacity-85 transition"
              style={{
                backgroundColor: 'var(--bg-card)',
                borderColor: 'var(--border-color)',
                color: 'var(--text-secondary)',
              }}
            >
              <span className="flex items-center gap-2">
                <SlidersHorizontal className="w-3.5 h-3.5 text-sky-400" />
                <span>音色与偏好设置</span>
              </span>
              <span className="text-[10px] opacity-60">试听</span>
            </button>

            <button
              onClick={() => onTabChange('admin')}
              className={`w-full px-3 py-2 rounded-xl border text-xs font-medium flex items-center justify-between cursor-pointer transition ${
                activeTab === 'admin' ? 'ring-1 ring-emerald-400/60 text-emerald-400' : 'hover:opacity-85'
              }`}
              style={{
                backgroundColor: activeTab === 'admin' ? 'rgba(16, 185, 129, 0.12)' : 'var(--bg-card)',
                borderColor: 'var(--border-color)',
                color: activeTab === 'admin' ? '#34d399' : 'var(--text-muted)',
              }}
            >
              <span className="flex items-center gap-2">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                <span>云端管理后台</span>
              </span>
              <span className="text-[10px] opacity-70">密钥</span>
            </button>
          </div>
        </aside>
      )}

      {/* 主舞台区域 */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* 移动端极简顶栏 */}
        {!hideChrome && (
          <header
            className="md:hidden sticky top-0 z-30 pt-safe border-b backdrop-blur-md"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--bg-primary) 82%, transparent)',
              borderColor: 'var(--border-color)',
            }}
          >
            <div className="h-14 px-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div
                className="w-7 h-7 rounded-lg flex items-center justify-center font-black text-xs text-white"
                style={{ background: 'linear-gradient(135deg, #38bdf8 0%, #10b981 100%)' }}
              >
                ES
              </div>
              <span className="font-bold text-sm">EchoStudio</span>
            </div>
            <div className="flex items-center gap-2">
              {modelState.status === 'loading' && (
                <span className="text-[11px] text-sky-400 flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  {modelState.progress}%
                </span>
              )}
              <button
                onClick={() => setInternalSettingsOpen(true)}
                className="p-2 rounded-lg border cursor-pointer"
                style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
              >
                <SlidersHorizontal className="w-4 h-4" />
              </button>
            </div>
            </div>
          </header>
        )}

        <main
          className={`flex-1 w-full max-w-5xl mx-auto px-3.5 sm:px-6 lg:px-8 ${
            hideChrome ? 'py-4 pt-safe pb-safe' : 'py-5 pb-24 md:pb-8'
          }`}
        >
          {children}
        </main>

        {/* 移动端底部 Dock */}
        {!hideChrome && (
          <nav
            className="md:hidden fixed bottom-0 inset-x-0 z-30 border-t pb-safe backdrop-blur-xl"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--bg-secondary) 94%, transparent)',
              borderColor: 'var(--border-color)',
            }}
          >
            <div className="h-16 px-4 flex items-center justify-around">
              {navItems.map((item) => {
                const isAct = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => onTabChange(item.id)}
                    className="flex flex-col items-center justify-center gap-1 min-w-16 py-1.5 text-[11px] font-semibold relative cursor-pointer active:scale-95 transition"
                    style={{ color: isAct ? 'var(--accent)' : 'var(--text-muted)' }}
                  >
                    {item.icon}
                    <span>{item.label}</span>
                    {item.badge && item.badge > 0 ? (
                      <span className="absolute top-0.5 right-1.5 px-1.5 rounded-full text-[10px] font-bold bg-amber-500 text-white">
                        {item.badge}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </nav>
        )}
      </div>

      {/* 音色与偏好设置抽屉 */}
      {settingsOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-sm"
          onClick={closeSettings}
        >
          <div
            className="w-full sm:max-w-sm h-full border-l p-5 sm:p-6 pt-safe pb-safe overflow-y-auto space-y-6"
            style={{
              backgroundColor: 'var(--bg-secondary)',
              borderColor: 'var(--border-color)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h2 className="font-bold text-base">音色与学习偏好</h2>
              <button
                onClick={closeSettings}
                className="p-1.5 rounded-lg hover:opacity-75 cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* 主题与交互微音效 */}
            <div className="space-y-2.5">
              <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                外观与反馈
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={onToggleTheme}
                  className="p-3 rounded-xl border text-xs font-medium flex items-center justify-center gap-2 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-card)',
                    borderColor: 'var(--border-color)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {theme === 'dark' ? <Moon className="w-4 h-4 text-sky-400" /> : <Sun className="w-4 h-4 text-amber-500" />}
                  <span>{theme === 'dark' ? '沉浸深色' : '护眼浅色'}</span>
                </button>

                <button
                  onClick={onToggleSoundFx}
                  className="p-3 rounded-xl border text-xs font-medium flex items-center justify-center gap-2 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-card)',
                    borderColor: 'var(--border-color)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {soundFxEnabled ? (
                    <Volume2 className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <VolumeX className="w-4 h-4 text-slate-400" />
                  )}
                  <span>{soundFxEnabled ? '正向音效开' : '交互已静音'}</span>
                </button>
              </div>
            </div>

            {/* AI 音色选择与即时试听 */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                  Kokoro-82M 朗读音色
                </span>
                <span className="text-[11px] text-emerald-400">
                  {modelState.status === 'ready' ? '离线可用' : `${modelState.progress}%`}
                </span>
              </div>
              <div className="space-y-1.5">
                {KOKORO_VOICES.map((v) => {
                  const selected = v.id === voiceId;
                  return (
                    <div
                      key={v.id}
                      onClick={() => onChangeVoice(v.id)}
                      className={`p-3 rounded-xl border flex items-center justify-between cursor-pointer transition ${
                        selected ? 'ring-1 ring-sky-400/60' : 'hover:opacity-90'
                      }`}
                      style={{
                        backgroundColor: selected ? 'var(--bg-hover)' : 'var(--bg-card)',
                        borderColor: selected ? 'var(--accent)' : 'var(--border-color)',
                      }}
                    >
                      <div>
                        <div className="text-sm font-medium">{v.label}</div>
                        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {v.accent === 'en-GB' ? '英式发音 · British' : '美式发音 · American'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleTestVoice(v.id);
                        }}
                        className="px-2.5 py-1 rounded-lg border text-xs flex items-center gap-1 cursor-pointer"
                        style={{
                          borderColor: 'var(--border-color)',
                          color: testingVoiceId === v.id ? 'var(--accent)' : 'var(--text-secondary)',
                        }}
                      >
                        <Play className="w-3 h-3" />
                        <span>{testingVoiceId === v.id ? '播放中' : '试听'}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 学习数据备份 */}
            <div className="space-y-2.5 pt-2 border-t" style={{ borderColor: 'var(--border-color)' }}>
              <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                学习存档管理
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={onExportData}
                  className="px-3 py-2.5 rounded-xl border text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-card)',
                    borderColor: 'var(--border-color)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>导出备份</span>
                </button>
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="px-3 py-2.5 rounded-xl border text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-card)',
                    borderColor: 'var(--border-color)',
                    color: 'var(--text-secondary)',
                  }}
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>恢复备份</span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/json"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) onImportData(f);
                    e.target.value = '';
                  }}
                />
              </div>
            </div>

            {/* 云端后台管理入口（移动端） */}
            <div className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--border-color)' }}>
              <button
                onClick={() => {
                  closeSettings();
                  onTabChange('admin');
                }}
                className="w-full px-3.5 py-2.5 rounded-xl border text-xs font-semibold flex items-center justify-between cursor-pointer text-emerald-400"
                style={{
                  backgroundColor: 'rgba(16, 185, 129, 0.08)',
                  borderColor: 'rgba(16, 185, 129, 0.35)',
                }}
              >
                <span className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4" />
                  <span>进入云端教材管理后台</span>
                </span>
                <span className="text-[10px] opacity-80">管理员</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
