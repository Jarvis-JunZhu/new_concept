import React, { useCallback, useEffect, useState } from 'react';
import {
  ShieldCheck,
  KeyRound,
  Plus,
  Trash2,
  Pencil,
  CloudUpload,
  CheckCircle2,
  AlertCircle,
  Loader2,
  BookPlus,
  Mic,
  Eye,
  EyeOff,
  LogOut,
  Database,
  HardDrive,
  FileJson,
  Cloud,
  Languages,
  Search,
  Square,
  X,
} from 'lucide-react';
import type { BookMeta, LessonData } from '../types/lesson';
import {
  DEFAULT_BOOKS,
  buildAutoStages,
  loadBuiltinNce2SeedLessons,
} from '../config/curriculum';
import {
  adminCleanupLegacyR2Audio,
  adminDeleteBook,
  adminDeleteLesson,
  adminFetchBookLessons,
  adminFetchBooks,
  adminSaveBook,
  adminSaveLessons,
  adminTranslateSentences,
  checkCloudHealth,
  getSavedAdminKey,
  setSavedAdminKey,
  verifyAdminKey,
  type CloudBookMeta,
  type CloudHealth,
} from '../utils/cloudApi';
import {
  ContentWorkbenchModal,
  type WorkbenchInitialMode,
} from '../components/ContentWorkbenchModal';

interface AdminConsolePageProps {
  onGoBookshelf?: () => void;
}

export const AdminConsolePage: React.FC<AdminConsolePageProps> = ({ onGoBookshelf }) => {
  const [adminKey, setAdminKey] = useState<string>(() => getSavedAdminKey());
  const [keyInput, setKeyInput] = useState<string>(() => getSavedAdminKey());
  const [unlocked, setUnlocked] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [health, setHealth] = useState<CloudHealth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // 成功提示 4 秒后自动收起，避免长期占屏
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const [books, setBooks] = useState<CloudBookMeta[]>([]);
  const [selectedBookId, setSelectedBookId] = useState<string>('');
  const [lessons, setLessons] = useState<LessonData[]>([]);
  const [loadingBooks, setLoadingBooks] = useState(false);
  const [loadingLessons, setLoadingLessons] = useState(false);

  // 新建/编辑教材表单
  const [bookModalOpen, setBookModalOpen] = useState(false);
  const [editingBook, setEditingBook] = useState<CloudBookMeta | null>(null);
  const [bId, setBId] = useState('');
  const [bShortName, setBShortName] = useState('');
  const [bName, setBName] = useState('');
  const [bEnName, setBEnName] = useState('');
  const [bTotal, setBTotal] = useState(20);
  const [bDesc, setBDesc] = useState('');
  const [bPublished, setBPublished] = useState(true);
  const [savingBook, setSavingBook] = useState(false);

  // 一键迁移 / 批量 AI 翻译 / 筛选状态
  const [migratingNce2, setMigratingNce2] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyMissingZh, setOnlyMissingZh] = useState(false);
  const [isBatchTranslating, setIsBatchTranslating] = useState(false);
  const [translateProgressText, setTranslateProgressText] = useState('');
  const [isCleaningR2, setIsCleaningR2] = useState(false);
  const batchTranslateAbortRef = React.useRef(false);

  // 课文与音频工作台弹窗
  const [workbenchTarget, setWorkbenchTarget] = useState<{
    bookId: string;
    lessonId: number;
    mode: WorkbenchInitialMode;
    editingLesson?: LessonData;
  } | null>(null);

  useEffect(() => {
    void checkCloudHealth()
      .then(setHealth)
      .catch(() => setHealth({ ok: false, hasDb: false, hasBucket: false, hasAdminKey: false }));
  }, []);

  const loadBooks = useCallback(
    async (key: string, preferBookId?: string) => {
      setLoadingBooks(true);
      setError(null);
      try {
        const list = await adminFetchBooks(key);
        setBooks(list);
        const target =
          preferBookId && list.some((b) => b.id === preferBookId)
            ? preferBookId
            : selectedBookId && list.some((b) => b.id === selectedBookId)
            ? selectedBookId
            : list[0]?.id ?? '';
        setSelectedBookId(target);
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载云端教材失败');
      } finally {
        setLoadingBooks(false);
      }
    },
    [selectedBookId]
  );

  const loadLessons = useCallback(async (key: string, bookId: string) => {
    if (!bookId) {
      setLessons([]);
      return;
    }
    setLoadingLessons(true);
    try {
      const list = await adminFetchBookLessons(key, bookId);
      setLessons(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载云端课文失败');
    } finally {
      setLoadingLessons(false);
    }
  }, []);

  useEffect(() => {
    if (unlocked && adminKey && selectedBookId) {
      void loadLessons(adminKey, selectedBookId);
    }
  }, [unlocked, adminKey, selectedBookId, loadLessons]);

  // 自动尝试使用会话缓存密钥解锁
  useEffect(() => {
    const saved = getSavedAdminKey();
    if (!saved) return;
    void verifyAdminKey(saved)
      .then(() => {
        setAdminKey(saved);
        setUnlocked(true);
        void loadBooks(saved);
      })
      .catch(() => {
        setSavedAdminKey('');
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyInput.trim()) return;
    setVerifying(true);
    setError(null);
    try {
      await verifyAdminKey(keyInput.trim());
      setAdminKey(keyInput.trim());
      setUnlocked(true);
      await loadBooks(keyInput.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : '管理员密钥验证失败');
    } finally {
      setVerifying(false);
    }
  };

  const handleLogout = () => {
    setSavedAdminKey('');
    setAdminKey('');
    setUnlocked(false);
    setBooks([]);
    setLessons([]);
  };

  const openNewBookModal = () => {
    setEditingBook(null);
    setBId(`book-${Date.now().toString(36)}`);
    setBShortName('');
    setBName('');
    setBEnName('');
    setBTotal(20);
    setBDesc('');
    setBPublished(true);
    setBookModalOpen(true);
  };

  const openEditBookModal = (b: CloudBookMeta) => {
    setEditingBook(b);
    setBId(b.id);
    setBShortName(b.shortName);
    setBName(b.name);
    setBEnName(b.enName);
    setBTotal(b.totalLessons);
    setBDesc(b.description);
    setBPublished(b.isPublished);
    setBookModalOpen(true);
  };

  const handleSaveBookForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bId.trim() || !bShortName.trim()) return;
    setSavingBook(true);
    setError(null);
    try {
      const stages =
        editingBook && editingBook.totalLessons === bTotal && editingBook.stages.length > 0
          ? editingBook.stages
          : buildAutoStages(bTotal, Math.min(24, bTotal));

      await adminSaveBook(adminKey, {
        id: bId.trim(),
        shortName: bShortName.trim(),
        name: bName.trim() || bShortName.trim(),
        enName: bEnName.trim(),
        totalLessons: bTotal,
        description: bDesc.trim(),
        stages,
        isPublished: bPublished,
      });
      setBookModalOpen(false);
      setNotice(`教材「${bShortName.trim()}」已保存到云端`);
      await loadBooks(adminKey, bId.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存教材失败');
    } finally {
      setSavingBook(false);
    }
  };

  const handleTogglePublish = async (b: CloudBookMeta) => {
    try {
      await adminSaveBook(adminKey, {
        ...b,
        isPublished: !b.isPublished,
      });
      await loadBooks(adminKey, b.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换发布状态失败');
    }
  };

  const handleDeleteBook = async (b: CloudBookMeta) => {
    if (!window.confirm(`确定彻底删除云端教材「${b.shortName}」及其全部课文吗？`)) return;
    try {
      await adminDeleteBook(adminKey, b.id);
      setNotice(`已删除教材「${b.shortName}」`);
      await loadBooks(adminKey);
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除教材失败');
    }
  };

  /** 一键初始化新概念 2 (96 课) 到云端 D1 */
  const handleMigrateNce2ToCloud = async () => {
    setMigratingNce2(true);
    setError(null);
    setNotice(null);
    try {
      const nce2Meta = DEFAULT_BOOKS.find((b) => b.id === 'nce-2') ?? DEFAULT_BOOKS[0];
      await adminSaveBook(adminKey, { ...nce2Meta, isPublished: true, sortOrder: 10 });
      const seedLessons = await loadBuiltinNce2SeedLessons();
      const count = await adminSaveLessons(adminKey, seedLessons);
      setNotice(`已成功将《${nce2Meta.shortName}》共 ${count} 课全部写入云端 D1！`);
      await loadBooks(adminKey, nce2Meta.id);
      await loadLessons(adminKey, nce2Meta.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '迁移新概念2上云失败');
    } finally {
      setMigratingNce2(false);
    }
  };

  const isMissingZh = (zh?: string) => {
    const t = (zh ?? '').trim();
    return !t || t === '（未提供对应中文翻译）';
  };

  const missingZhLessons = lessons.filter(
    (l) => l.sentences.length > 0 && l.sentences.some((s) => isMissingZh(s.zh))
  );

  const filteredLessons = lessons.filter((l) => {
    if (onlyMissingZh && !l.sentences.some((s) => isMissingZh(s.zh))) return false;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      String(l.id).includes(q) ||
      `l${l.id}`.includes(q) ||
      l.title.toLowerCase().includes(q) ||
      (l.zhTitle ?? '').toLowerCase().includes(q)
    );
  });

  /** 批量调用云端 Agnes AI 为当前教材所有缺翻译课文补齐地道中文译文 */
  const handleBatchTranslateMissing = async () => {
    if (!selectedBook || missingZhLessons.length === 0 || isBatchTranslating) return;
    batchTranslateAbortRef.current = false;
    setIsBatchTranslating(true);
    setError(null);
    setNotice(null);
    let doneCount = 0;

    try {
      for (let i = 0; i < missingZhLessons.length; i++) {
        if (batchTranslateAbortRef.current) break;
        const lesson = missingZhLessons[i];
        setTranslateProgressText(
          `AI 翻译 (${i + 1}/${missingZhLessons.length}) · L${lesson.id} ${lesson.title}...`
        );
        const translations = await adminTranslateSentences(
          adminKey,
          lesson.sentences.map((s) => s.en),
          lesson.title
        );
        const updatedSentences = lesson.sentences.map((s, idx) => ({
          ...s,
          zh: translations[idx]?.trim() || s.zh,
        }));
        await adminSaveLessons(adminKey, [{ ...lesson, sentences: updatedSentences }]);
        doneCount++;
      }
      await loadLessons(adminKey, selectedBook.id);
      setNotice(
        batchTranslateAbortRef.current
          ? `已暂停批量翻译，本次已完成 ${doneCount} 课`
          : `批量 AI 翻译完成！已补齐 ${selectedBook.shortName} 共 ${doneCount} 课中文译文`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '批量 AI 翻译中断');
    } finally {
      setIsBatchTranslating(false);
      setTranslateProgressText('');
    }
  };

  /** 安全清理 R2 中未被任何 D1 课文引用的历史旧切片 */
  const handleCleanupLegacyR2 = async () => {
    if (isCleaningR2) return;
    setIsCleaningR2(true);
    setError(null);
    setNotice(null);
    try {
      let totalDeleted = 0;
      let rounds = 0;
      let hasMore = true;
      while (hasMore && rounds < 20) {
        const res = await adminCleanupLegacyR2Audio(adminKey);
        totalDeleted += res.deleted;
        hasMore = res.hasMore && res.deleted > 0;
        rounds++;
      }
      setNotice(`R2 清理完成！共安全回收 ${totalDeleted} 个未被引用的历史旧音频文件。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '清理 R2 旧音频失败');
    } finally {
      setIsCleaningR2(false);
    }
  };

  const selectedBook = books.find((b) => b.id === selectedBookId) ?? null;
  const nce2CloudBook = books.find((b) => b.id === 'nce-2');
  const showMigrateNce2Btn = !nce2CloudBook || (nce2CloudBook.readyCount ?? 0) < 96;

  if (!unlocked) {
    return (
      <div className="max-w-md mx-auto py-8 sm:py-14 space-y-5">
        <div className="glass-panel rounded-3xl p-6 sm:p-8 space-y-5">
          <div className="flex items-center gap-3">
            <div
              className="w-11 h-11 rounded-2xl flex items-center justify-center text-white shrink-0"
              style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)' }}
            >
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-lg font-extrabold">云端内容管理后台</h1>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                输入管理员密钥解锁教材配置与云端音频发布
              </p>
            </div>
          </div>

          {health && (
            <div
              className="p-3.5 rounded-2xl border text-xs space-y-1.5"
              style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border-color)' }}
            >
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
                  <Database className="w-3.5 h-3.5 text-sky-400" />
                  Cloudflare D1 数据库
                </span>
                <span className={health.hasDb ? 'text-emerald-400 font-semibold' : 'text-amber-400'}>
                  {health.hasDb ? '已绑定' : '未绑定'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
                  <HardDrive className="w-3.5 h-3.5 text-sky-400" />
                  Cloudflare R2 音频存储
                </span>
                <span className={health.hasBucket ? 'text-emerald-400 font-semibold' : 'text-amber-400'}>
                  {health.hasBucket ? '已绑定' : '未绑定'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5" style={{ color: 'var(--text-secondary)' }}>
                  <KeyRound className="w-3.5 h-3.5 text-sky-400" />
                  ADMIN_KEY 密钥变量
                </span>
                <span className={health.hasAdminKey ? 'text-emerald-400 font-semibold' : 'text-amber-400'}>
                  {health.hasAdminKey ? '已配置' : '未配置'}
                </span>
              </div>
            </div>
          )}

          {error && (
            <div className="p-3 rounded-xl border bg-rose-500/10 border-rose-500/30 text-rose-400 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleUnlock} className="space-y-4">
            <div>
              <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                管理员密钥 (ADMIN_KEY)
              </label>
              <input
                type="password"
                required
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                placeholder="请输入 Cloudflare 环境变量配置的 ADMIN_KEY..."
                className="w-full px-4 py-3 rounded-xl border text-sm outline-none focus:ring-2 focus:ring-sky-400/50"
                style={{
                  backgroundColor: 'var(--bg-secondary)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>

            <button
              type="submit"
              disabled={verifying}
              className="w-full py-3 rounded-xl text-sm font-bold text-white flex items-center justify-center gap-2 cursor-pointer shadow-lg disabled:opacity-50"
              style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)' }}
            >
              {verifying ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
              <span>{verifying ? '正在校验...' : '解锁后台管理'}</span>
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* 顶栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-emerald-400" />
            <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight">云端教材与音频管理后台</h1>
          </div>
          <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
            在这里配置并发布教材与云端音频，所有用户即可在「云端教材库」勾选加载使用，无需本地下载模型
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onGoBookshelf && (
            <button
              type="button"
              onClick={onGoBookshelf}
              className="px-3.5 py-2 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:border-sky-400 text-sky-400"
              style={{ backgroundColor: 'var(--bg-card)', borderColor: 'rgba(56,189,248,0.4)' }}
            >
              <Cloud className="w-4 h-4" />
              <span>去前台勾选体验</span>
            </button>
          )}

          {showMigrateNce2Btn && (
            <button
              type="button"
              disabled={migratingNce2}
              onClick={() => void handleMigrateNce2ToCloud()}
              className="px-3.5 py-2 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:border-emerald-400 text-emerald-400 disabled:opacity-50"
              style={{ backgroundColor: 'var(--bg-card)', borderColor: 'rgba(16,185,129,0.4)' }}
            >
              {migratingNce2 ? <Loader2 className="w-4 h-4 animate-spin" /> : <CloudUpload className="w-4 h-4" />}
              <span>{migratingNce2 ? '正在迁移 96 课...' : '一键导入新概念2 (96课) 上云'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={openNewBookModal}
            className="px-4 py-2 rounded-xl text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer shadow-md"
            style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)' }}
          >
            <BookPlus className="w-4 h-4" />
            <span>新建云端教材</span>
          </button>

          <button
            type="button"
            onClick={handleLogout}
            className="px-3 py-2 rounded-xl border text-xs flex items-center gap-1 cursor-pointer"
            style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>锁定</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-2xl border bg-rose-500/10 border-rose-500/30 text-rose-400 text-xs flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="p-1 rounded-lg hover:bg-rose-500/15 cursor-pointer shrink-0"
            title="关闭提示"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {notice && (
        <div className="p-3.5 rounded-2xl border bg-emerald-500/10 border-emerald-500/35 text-emerald-400 text-xs flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{notice}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="p-1 rounded-lg hover:bg-emerald-500/15 cursor-pointer shrink-0"
            title="关闭提示"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* 左侧：云端教材列表 */}
        <div className="lg:col-span-4 space-y-3">
          <div className="text-xs font-bold uppercase tracking-wider px-1" style={{ color: 'var(--text-muted)' }}>
            云端教材目录 ({books.length})
          </div>

          {loadingBooks ? (
            <div className="glass-panel rounded-2xl p-8 flex items-center justify-center">
              <Loader2 className="w-5 h-5 animate-spin text-sky-400" />
            </div>
          ) : books.length === 0 ? (
            <div
              className="glass-panel rounded-2xl p-6 text-center text-xs space-y-2"
              style={{ color: 'var(--text-muted)' }}
            >
              <div>暂无云端教材</div>
              <div>可点击右上角「新建云端教材」或「一键导入新概念2」</div>
            </div>
          ) : (
            <div className="space-y-2.5">
              {books.map((b) => {
                const active = b.id === selectedBookId;
                return (
                  <div
                    key={b.id}
                    onClick={() => setSelectedBookId(b.id)}
                    className={`p-3.5 rounded-2xl border cursor-pointer transition ${
                      active ? 'ring-2 ring-sky-400/60' : 'hover:opacity-90'
                    }`}
                    style={{
                      backgroundColor: active ? 'var(--bg-hover)' : 'var(--bg-card)',
                      borderColor: active ? 'var(--accent)' : 'var(--border-color)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-sky-400 truncate">{b.shortName}</span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleTogglePublish(b);
                          }}
                          className={`px-2 py-0.5 rounded-md text-[10px] font-semibold flex items-center gap-1 cursor-pointer ${
                            b.isPublished
                              ? 'bg-emerald-500/15 text-emerald-400'
                              : 'bg-slate-500/20 text-slate-400'
                          }`}
                          title={b.isPublished ? '已发布（点击下架为草稿）' : '草稿（点击发布给所有用户）'}
                        >
                          {b.isPublished ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                          <span>{b.isPublished ? '已发布' : '草稿'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            openEditBookModal(b);
                          }}
                          className="p-1 rounded-lg opacity-65 hover:opacity-100 hover:text-sky-400 cursor-pointer"
                          title="编辑教材"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteBook(b);
                          }}
                          className="p-1 rounded-lg opacity-65 hover:opacity-100 hover:text-rose-400 cursor-pointer"
                          title="删除教材"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="font-bold text-sm mt-1 truncate">{b.name}</div>
                    <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      已配置 {b.readyCount} / {b.totalLessons} 课
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* 右侧：当前选中教材的云端课文与音频管理 */}
        <div className="lg:col-span-8 space-y-3">
          {selectedBook ? (
            <div className="glass-panel rounded-3xl p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b" style={{ borderColor: 'var(--border-color)' }}>
                <div>
                  <h2 className="font-bold text-base">
                    {selectedBook.shortName} · 云端课文 ({lessons.length})
                  </h2>
                  <p className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    导入 MP3 + LRC 或音频切片后将永久存储在 Cloudflare R2，用户端直接秒播
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {missingZhLessons.length > 0 && !isBatchTranslating && (
                    <button
                      type="button"
                      onClick={() => void handleBatchTranslateMissing()}
                      className="px-3 py-1.5 rounded-xl border text-xs font-semibold text-emerald-400 flex items-center gap-1.5 cursor-pointer hover:bg-emerald-500/10"
                      style={{ borderColor: 'rgba(16,185,129,0.4)' }}
                      title="调用 Agnes AI 为当前教材所有缺翻译课文补齐地道中文译文"
                    >
                      <Languages className="w-3.5 h-3.5" />
                      <span>批量 AI 补齐翻译 ({missingZhLessons.length}课)</span>
                    </button>
                  )}

                  {isBatchTranslating && (
                    <button
                      type="button"
                      onClick={() => {
                        batchTranslateAbortRef.current = true;
                      }}
                      className="px-3 py-1.5 rounded-xl border text-xs font-semibold text-rose-400 flex items-center gap-1 cursor-pointer bg-rose-500/10"
                      style={{ borderColor: 'rgba(244,63,94,0.4)' }}
                    >
                      <Square className="w-3 h-3 fill-rose-400" />
                      <span>暂停翻译</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={isCleaningR2}
                    onClick={() => void handleCleanupLegacyR2()}
                    className="px-3 py-1.5 rounded-xl border text-xs font-medium flex items-center gap-1.5 cursor-pointer hover:text-amber-400 hover:border-amber-400/50 disabled:opacity-50"
                    style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
                    title="安全扫描并删除 R2 中未被任何 D1 课文引用的历史旧切片"
                  >
                    {isCleaningR2 ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="w-3.5 h-3.5" />
                    )}
                    <span>清理 R2 旧文件</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setWorkbenchTarget({
                        bookId: selectedBook.id,
                        lessonId: (lessons[lessons.length - 1]?.id ?? 0) + 1,
                        mode: 'json',
                      })
                    }
                    className="px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:border-sky-400 hover:text-sky-400"
                    style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
                  >
                    <FileJson className="w-3.5 h-3.5" />
                    <span>JSON 批量</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setWorkbenchTarget({
                        bookId: selectedBook.id,
                        lessonId: (lessons[lessons.length - 1]?.id ?? 0) + 1,
                        mode: 'audio',
                      })
                    }
                    className="px-3 py-1.5 rounded-xl border text-xs font-semibold text-sky-400 flex items-center gap-1.5 cursor-pointer hover:bg-sky-500/10"
                    style={{ borderColor: 'rgba(56,189,248,0.4)' }}
                  >
                    <Mic className="w-3.5 h-3.5" />
                    <span>音频识别建课</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setWorkbenchTarget({
                        bookId: selectedBook.id,
                        lessonId: (lessons[lessons.length - 1]?.id ?? 0) + 1,
                        mode: 'text',
                      })
                    }
                    className="px-3 py-1.5 rounded-xl text-xs font-bold text-white flex items-center gap-1 cursor-pointer"
                    style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)' }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>新增课文</span>
                  </button>
                </div>
              </div>

              {translateProgressText && (
                <div className="px-3.5 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-400/30 text-emerald-400 text-xs flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span>{translateProgressText}</span>
                </div>
              )}

              {/* 搜索与缺翻译筛选条 */}
              {lessons.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-44">
                    <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 opacity-50" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="按课号、英文或中文标题搜索..."
                      className="w-full pl-8 pr-3 py-1.5 rounded-xl border text-xs outline-none focus:ring-2 focus:ring-sky-400/40"
                      style={{
                        backgroundColor: 'var(--bg-secondary)',
                        borderColor: 'var(--border-color)',
                        color: 'var(--text-primary)',
                      }}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setOnlyMissingZh((v) => !v)}
                    className={`px-3 py-1.5 rounded-xl border text-xs font-semibold cursor-pointer transition ${
                      onlyMissingZh
                        ? 'bg-amber-500/20 text-amber-400 border-amber-400/50'
                        : 'hover:text-amber-400'
                    }`}
                    style={
                      !onlyMissingZh
                        ? { borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }
                        : undefined
                    }
                  >
                    仅看缺翻译 ({missingZhLessons.length})
                  </button>
                </div>
              )}

              {loadingLessons ? (
                <div className="py-12 flex justify-center">
                  <Loader2 className="w-5 h-5 animate-spin text-sky-400" />
                </div>
              ) : filteredLessons.length === 0 ? (
                <div className="py-12 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                  {lessons.length === 0
                    ? '本教材暂无云端课文，点击右上角「新增课文」或「音频识别建课」开始配置'
                    : '没有符合筛选条件的课文'}
                </div>
              ) : (
                <div className="space-y-2 max-h-[60vh] overflow-y-auto pr-1">
                  {filteredLessons.map((lesson) => {
                    const cloudAudioCount = lesson.sentences.filter((s) => Boolean(s.audioUrl)).length;
                    const allHasCloudAudio =
                      lesson.sentences.length > 0 && cloudAudioCount === lesson.sentences.length;
                    const zhDoneCount = lesson.sentences.filter((s) => !isMissingZh(s.zh)).length;
                    const allHasZh =
                      lesson.sentences.length > 0 && zhDoneCount === lesson.sentences.length;
                    const busyKey = `${lesson.bookId}-${lesson.id}`;

                    return (
                      <div
                        key={busyKey}
                        className="p-3 rounded-2xl border flex flex-wrap items-center justify-between gap-2.5"
                        style={{
                          backgroundColor: 'var(--bg-secondary)',
                          borderColor: 'var(--border-color)',
                        }}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="px-2 py-0.5 rounded-md text-[11px] font-mono-code font-bold bg-sky-500/15 text-sky-400">
                              L{String(lesson.id).padStart(2, '0')}
                            </span>
                            <span className="font-bold text-sm truncate">{lesson.title}</span>
                            <span className="text-xs truncate" style={{ color: 'var(--text-muted)' }}>
                              {lesson.zhTitle}
                            </span>
                          </div>
                          <div className="flex items-center gap-3 mt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                            <span>{lesson.sentences.length} 句</span>
                            <span className={allHasCloudAudio ? 'text-emerald-400 font-semibold' : 'text-amber-400'}>
                              云端 R2 音频：{cloudAudioCount}/{lesson.sentences.length}
                            </span>
                            <span className={allHasZh ? 'text-emerald-400 font-semibold' : 'text-amber-400'}>
                              中文译文：{zhDoneCount}/{lesson.sentences.length}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              setWorkbenchTarget({
                                bookId: lesson.bookId,
                                lessonId: lesson.id,
                                mode: 'audio',
                                editingLesson: lesson,
                              })
                            }
                            className="px-2.5 py-1.5 rounded-lg border text-[11px] cursor-pointer hover:text-sky-400"
                            style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
                          >
                            配音频
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              setWorkbenchTarget({
                                bookId: lesson.bookId,
                                lessonId: lesson.id,
                                mode: 'text',
                                editingLesson: lesson,
                              })
                            }
                            className="p-1.5 rounded-lg border cursor-pointer hover:text-sky-400"
                            style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
                            title="编辑课文"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={async () => {
                              if (!window.confirm(`确定删除云端课文 Lesson ${lesson.id} 吗？`)) return;
                              await adminDeleteLesson(adminKey, lesson.bookId, lesson.id);
                              await loadLessons(adminKey, lesson.bookId);
                              await loadBooks(adminKey, lesson.bookId);
                            }}
                            className="p-1.5 rounded-lg border cursor-pointer hover:text-rose-400"
                            style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
                            title="删除课文"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div className="glass-panel rounded-3xl p-10 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              请在左侧选择或新建一本云端教材
            </div>
          )}
        </div>
      </div>

      {/* 新建/编辑云端教材弹窗 */}
      {bookModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-md p-4"
          onClick={() => setBookModalOpen(false)}
        >
          <form
            onSubmit={handleSaveBookForm}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-3xl border p-6 space-y-4 shadow-2xl"
            style={{
              backgroundColor: 'var(--bg-secondary)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            <h3 className="font-bold text-base">
              {editingBook ? `编辑教材 · ${editingBook.shortName}` : '新建云端教材'}
            </h3>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--text-muted)' }}>
                  教材 ID *
                </label>
                <input
                  type="text"
                  required
                  disabled={Boolean(editingBook)}
                  value={bId}
                  onChange={(e) => setBId(e.target.value)}
                  placeholder="如 nce-2 / ielts-1"
                  className="w-full px-3 py-2 rounded-xl border text-xs outline-none disabled:opacity-50"
                  style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
                />
              </div>
              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--text-muted)' }}>
                  教材简称 *
                </label>
                <input
                  type="text"
                  required
                  value={bShortName}
                  onChange={(e) => setBShortName(e.target.value)}
                  placeholder="如 新概念 2"
                  className="w-full px-3 py-2 rounded-xl border text-xs outline-none"
                  style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--text-muted)' }}>
                  完整标题
                </label>
                <input
                  type="text"
                  value={bName}
                  onChange={(e) => setBName(e.target.value)}
                  placeholder="如 第二册 · 实践与进步"
                  className="w-full px-3 py-2 rounded-xl border text-xs outline-none"
                  style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
                />
              </div>
              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--text-muted)' }}>
                  总课数
                </label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={bTotal}
                  onChange={(e) => setBTotal(Math.max(1, Number(e.target.value) || 20))}
                  className="w-full px-3 py-2 rounded-xl border text-xs outline-none"
                  style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
                />
              </div>
            </div>

            <div>
              <label className="block text-xs mb-1" style={{ color: 'var(--text-muted)' }}>
                简介说明
              </label>
              <input
                type="text"
                value={bDesc}
                onChange={(e) => setBDesc(e.target.value)}
                placeholder="如 构建核心英语语法骨架与经典短文"
                className="w-full px-3 py-2 rounded-xl border text-xs outline-none"
                style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
              />
            </div>

            <label className="flex items-center gap-2 text-xs cursor-pointer">
              <input
                type="checkbox"
                checked={bPublished}
                onChange={(e) => setBPublished(e.target.checked)}
              />
              <span>立即发布（勾选后所有普通用户可在云端教材库看到并加载）</span>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setBookModalOpen(false)}
                className="px-4 py-2 rounded-xl border text-xs cursor-pointer"
                style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
              >
                取消
              </button>
              <button
                type="submit"
                disabled={savingBook}
                className="px-5 py-2 rounded-xl text-xs font-bold text-white cursor-pointer disabled:opacity-50"
                style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)' }}
              >
                {savingBook ? '保存中...' : '保存教材'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 复用内容与音频工作台（带 cloudAdminKey，保存时直接写云端 R2 + D1） */}
      {workbenchTarget && (
        <ContentWorkbenchModal
          books={books as BookMeta[]}
          initialBookId={workbenchTarget.bookId}
          initialLessonId={workbenchTarget.lessonId}
          initialMode={workbenchTarget.mode}
          editingLesson={workbenchTarget.editingLesson}
          cloudAdminKey={adminKey}
          onClose={() => setWorkbenchTarget(null)}
          onSaveLessons={async (savedLessons) => {
            await adminSaveLessons(adminKey, savedLessons);
            setNotice(`已发布 ${savedLessons.length} 课到云端！`);
            await loadBooks(adminKey, workbenchTarget.bookId);
            await loadLessons(adminKey, workbenchTarget.bookId);
          }}
        />
      )}
    </div>
  );
};
