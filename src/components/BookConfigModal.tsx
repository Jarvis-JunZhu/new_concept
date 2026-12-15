import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  BookPlus,
  Save,
  Trash2,
  Download,
  Upload,
  RotateCcw,
} from 'lucide-react';
import type { BookMeta, CurriculumConfig } from '../types/lesson';
import { buildAutoStages, parseCurriculumConfig } from '../config/curriculum';

interface BookConfigModalProps {
  books: BookMeta[];
  editingBook?: BookMeta;
  onClose: () => void;
  onSaveBook: (book: BookMeta, isNew: boolean) => void;
  onDeleteBook: (bookId: string) => void;
  onExportCurriculum: () => void;
  onImportCurriculum: (config: CurriculumConfig, replaceAll: boolean) => void;
  onResetDefaultBooks: () => void;
}

export const BookConfigModal: React.FC<BookConfigModalProps> = ({
  books,
  editingBook,
  onClose,
  onSaveBook,
  onDeleteBook,
  onExportCurriculum,
  onImportCurriculum,
  onResetDefaultBooks,
}) => {
  const isEditing = Boolean(editingBook);
  const [tab, setTab] = useState<'book' | 'pack'>('book');

  const [shortName, setShortName] = useState(editingBook?.shortName ?? '');
  const [name, setName] = useState(editingBook?.name ?? '');
  const [enName, setEnName] = useState(editingBook?.enName ?? '');
  const [description, setDescription] = useState(editingBook?.description ?? '');
  const [totalLessons, setTotalLessons] = useState<number>(editingBook?.totalLessons ?? 20);
  const [perStage, setPerStage] = useState<number>(() => {
    if (editingBook && editingBook.stages.length > 0) {
      const first = editingBook.stages[0];
      return Math.max(1, first.range[1] - first.range[0] + 1);
    }
    return 10;
  });

  const [packError, setPackError] = useState<string | null>(null);
  const [replaceAll, setReplaceAll] = useState(false);
  const packFileRef = useRef<HTMLInputElement>(null);
  const shortNameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (tab === 'book') {
      window.setTimeout(() => shortNameRef.current?.focus(), 30);
    }
  }, [tab]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleSubmitBook = (e: React.FormEvent) => {
    e.preventDefault();
    const safeShort = shortName.trim() || name.trim();
    if (!safeShort) return;

    const safeTotal = Math.max(1, Math.min(500, Number(totalLessons) || 10));
    const safePerStage = Math.max(1, Math.min(safeTotal, Number(perStage) || 10));

    // 若是编辑且总课数和每阶段课数都没变，保留原有的自定义阶段名；否则按新课数自动重分阶段
    const keepOriginalStages =
      editingBook &&
      editingBook.totalLessons === safeTotal &&
      editingBook.stages.length > 0 &&
      editingBook.stages[0].range[1] - editingBook.stages[0].range[0] + 1 === safePerStage;

    const book: BookMeta = {
      id:
        editingBook?.id ??
        `book-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      shortName: safeShort,
      name: name.trim() || safeShort,
      enName: enName.trim() || 'Custom English Course',
      description: description.trim(),
      totalLessons: safeTotal,
      stages: keepOriginalStages
        ? editingBook.stages
        : buildAutoStages(safeTotal, safePerStage),
    };

    onSaveBook(book, !isEditing);
    onClose();
  };

  const handlePackFile = (file: File) => {
    setPackError(null);
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const config = parseCurriculumConfig(String(reader.result ?? ''));
        onImportCurriculum(config, replaceAll);
        onClose();
      } catch (err) {
        setPackError(err instanceof Error ? err.message : '课程配置包解析失败');
      }
    };
    reader.readAsText(file);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-md p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl max-h-[92dvh] overflow-y-auto rounded-t-3xl sm:rounded-3xl border shadow-2xl flex flex-col pb-safe"
        style={{
          backgroundColor: 'var(--bg-secondary)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text-primary)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="px-6 py-4 border-b flex items-center justify-between"
          style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
        >
          <div className="flex items-center gap-2.5">
            <BookPlus className="w-5 h-5 text-sky-400" />
            <div>
              <h2 className="font-bold text-base">
                {isEditing ? `配置教材 · ${editingBook?.shortName}` : '教材与课程包配置'}
              </h2>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                所有教材、总课数与文章均为独立配置，可自由新建或导入整套课程包
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-xl border cursor-pointer"
            style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tab 切换 */}
        {!isEditing && (
          <div
            className="px-6 pt-3 flex gap-2 border-b pb-3"
            style={{ borderColor: 'var(--border-color)' }}
          >
            <button
              type="button"
              onClick={() => setTab('book')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                tab === 'book' ? 'text-white' : ''
              }`}
              style={
                tab === 'book'
                  ? { backgroundColor: 'var(--accent)' }
                  : { backgroundColor: 'var(--bg-card)', color: 'var(--text-secondary)' }
              }
            >
              新建自定义教材
            </button>
            <button
              type="button"
              onClick={() => setTab('pack')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                tab === 'pack' ? 'text-white' : ''
              }`}
              style={
                tab === 'pack'
                  ? { backgroundColor: 'var(--accent)' }
                  : { backgroundColor: 'var(--bg-card)', color: 'var(--text-secondary)' }
              }
            >
              整套配置包导入 / 导出
            </button>
          </div>
        )}

        {tab === 'book' ? (
          <form onSubmit={handleSubmitBook} className="p-6 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>
                  教材简称 *
                </label>
                <input
                  ref={shortNameRef}
                  type="text"
                  required
                  value={shortName}
                  onChange={(e) => setShortName(e.target.value)}
                  placeholder="如：外刊精读 / 雅思口语 / 老友记"
                  className="w-full px-3.5 py-2.5 rounded-xl border text-sm outline-none focus:ring-2 focus:ring-sky-400/50"
                  style={{
                    backgroundColor: 'var(--bg-card)',
                    borderColor: 'var(--border-color)',
                  }}
                />
              </div>

              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>
                  完整标题
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="如：经济学人精选 20 篇"
                  className="w-full px-3.5 py-2.5 rounded-xl border text-sm outline-none focus:ring-2 focus:ring-sky-400/50"
                  style={{
                    backgroundColor: 'var(--bg-card)',
                    borderColor: 'var(--border-color)',
                  }}
                />
              </div>
            </div>

            <div>
              <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>
                英文副标题（可选）
              </label>
              <input
                type="text"
                value={enName}
                onChange={(e) => setEnName(e.target.value)}
                placeholder="如：The Economist Selected Readings"
                className="w-full px-3.5 py-2.5 rounded-xl border text-sm outline-none"
                style={{
                  backgroundColor: 'var(--bg-card)',
                  borderColor: 'var(--border-color)',
                }}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>
                  总课数 (1–500)
                </label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  required
                  value={totalLessons}
                  onChange={(e) => setTotalLessons(Number(e.target.value))}
                  className="w-full px-3.5 py-2.5 rounded-xl border text-sm font-mono-code outline-none"
                  style={{
                    backgroundColor: 'var(--bg-card)',
                    borderColor: 'var(--border-color)',
                  }}
                />
              </div>
              <div>
                <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>
                  每阶段/单元课数
                </label>
                <input
                  type="number"
                  min={1}
                  max={200}
                  required
                  value={perStage}
                  onChange={(e) => setPerStage(Number(e.target.value))}
                  className="w-full px-3.5 py-2.5 rounded-xl border text-sm font-mono-code outline-none"
                  style={{
                    backgroundColor: 'var(--bg-card)',
                    borderColor: 'var(--border-color)',
                  }}
                />
              </div>
            </div>

            <div>
              <label className="block text-xs mb-1" style={{ color: 'var(--text-secondary)' }}>
                教材简介（可选）
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="如：每日一篇精选外刊，主攻盲听与复读"
                className="w-full px-3.5 py-2.5 rounded-xl border text-sm outline-none"
                style={{
                  backgroundColor: 'var(--bg-card)',
                  borderColor: 'var(--border-color)',
                }}
              />
            </div>

            <div className="flex items-center justify-between pt-3 border-t" style={{ borderColor: 'var(--border-color)' }}>
              <div>
                {isEditing && editingBook && books.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      if (
                        window.confirm(
                          `确定移除教材「${editingBook.shortName}」吗？（不会删除你的学习总统计）`
                        )
                      ) {
                        onDeleteBook(editingBook.id);
                        onClose();
                      }
                    }}
                    className="px-3.5 py-2 rounded-xl border text-xs font-medium text-rose-400 flex items-center gap-1.5 cursor-pointer"
                    style={{ borderColor: 'rgba(244,63,94,0.35)' }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>删除教材</span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl border text-sm cursor-pointer"
                  style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl text-sm font-bold text-white flex items-center gap-1.5 cursor-pointer"
                  style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)' }}
                >
                  <Save className="w-4 h-4" />
                  <span>{isEditing ? '保存教材配置' : '创建教材'}</span>
                </button>
              </div>
            </div>
          </form>
        ) : (
          <div className="p-6 space-y-5">
            {packError && (
              <div className="p-3 rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-400 text-xs">
                {packError}
              </div>
            )}

            <div
              className="p-4 rounded-2xl border space-y-3"
              style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
            >
              <div className="font-semibold text-sm">导出当前完整教材配置包</div>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                将当前所有教材结构（books）与全部已就绪课文（lessons）打包为一个标准 JSON 文件，方便跨设备迁移、二次编辑或分享给朋友。
              </p>
              <button
                type="button"
                onClick={onExportCurriculum}
                className="px-4 py-2 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
              >
                <Download className="w-3.5 h-3.5 text-sky-400" />
                <span>导出 curriculum.json 配置包</span>
              </button>
            </div>

            <div
              className="p-4 rounded-2xl border space-y-3"
              style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
            >
              <div className="font-semibold text-sm">导入外部教材配置包 (JSON)</div>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                导入任意符合 <code>CurriculumConfig</code> 规范的 JSON 文件，即可一键加载整套自定义英语教材与文章。
              </p>

              <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
                <input
                  type="checkbox"
                  checked={replaceAll}
                  onChange={(e) => setReplaceAll(e.target.checked)}
                  className="accent-sky-500"
                />
                <span>完全替换现有书架（不勾选则合并追加到现有书架）</span>
              </label>

              <button
                type="button"
                onClick={() => packFileRef.current?.click()}
                className="px-4 py-2 rounded-xl text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                <Upload className="w-3.5 h-3.5" />
                <span>选择 JSON 配置包文件</span>
              </button>
              <input
                ref={packFileRef}
                type="file"
                accept="application/json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handlePackFile(f);
                  e.target.value = '';
                }}
              />
            </div>

            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={() => {
                  if (window.confirm('确定恢复默认预置教材列表吗？（你导入的自定义文章仍会保留）')) {
                    onResetDefaultBooks();
                    onClose();
                  }
                }}
                className="px-3 py-1.5 rounded-xl border text-xs flex items-center gap-1.5 cursor-pointer"
                style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>恢复默认预置教材</span>
              </button>

              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl border text-xs cursor-pointer"
                style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
              >
                关闭
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
