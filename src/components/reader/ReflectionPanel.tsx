import { useState } from 'react';
import { motion } from 'motion/react';
import { BookmarkPlus, Loader2, X } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';
import { useDragHandle } from '../../hooks/useDragHandle';
import type { ReadingNote } from '../../types';

interface ReflectionPanelProps {
  text: string;
  pageNumber: number;
  bookId: string;
  panelTop?: number;
  panelLeft?: number;
  maxPanelHeight?: number;
  onSave: (note: ReadingNote) => void;
  onClose: () => void;
}

export function ReflectionPanel({
  text,
  pageNumber,
  bookId,
  panelTop,
  panelLeft,
  maxPanelHeight,
  onSave,
  onClose,
}: ReflectionPanelProps) {
  const [reflection, setReflection] = useState('');
  const [saved, setSaved] = useState(false);

  const [saving, setSaving] = useState(false);
  const { t } = useLanguage();
  const { dragControls, dragHandleClassName, dragHandleDown } = useDragHandle();

  const handleSave = async () => {
    const trimmed = reflection.trim();
    if (!trimmed || saving) return;

    const noteId = `rn_${Date.now()}`;
    const createdAt = new Date().toISOString();

    const note: ReadingNote = {
      id: noteId,
      bookId,
      pageNumber,
      quotedText: text,
      reflection: trimmed,
      createdAt,
    };

    setSaving(true);
    try {
      const r = await fetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(note),
      });
      if (!r.ok) throw new Error(`Server returned ${r.status}`);
      onSave(note);
      setSaved(true);
      setTimeout(() => onClose(), 600);
    } catch (err) {
      console.error('Failed to save reflection:', err);
    } finally {
      setSaving(false);
    }
  };

  const displayText = text.length > 100 ? text.slice(0, 97) + '…' : text;

  return (
    <motion.div
      drag
      dragControls={dragControls}
      dragListener={false}
      dragMomentum={false}
      initial={{ opacity: 0, x: 28, y: 16 }}
      animate={{ opacity: 1, x: 0, y: 0 }}
      exit={{ opacity: 0, x: 28, y: 16 }}
      className="fixed z-[200] w-[min(26rem,calc(100vw-1.5rem))]"
      style={{
        top: panelTop !== undefined ? `${panelTop}px` : '6rem',
        left: panelLeft !== undefined ? `${panelLeft}px` : undefined,
        right: panelLeft === undefined ? '1.5rem' : undefined,
        ...(maxPanelHeight !== undefined ? { maxHeight: `${maxPanelHeight}px`, overflow: 'hidden' } : {}),
      }}
    >
      <div className="bg-surface rounded-2xl shadow-2xl border border-accent/20 overflow-hidden">
        <div
          className={`flex items-start justify-between gap-3 px-5 py-4 border-b border-bg bg-bg/60 ${dragHandleClassName}`}
          onPointerDown={dragHandleDown}
        >
          <div className="flex-1 min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-text-muted mb-1">
              {t('reflection.pageReflect', {page: pageNumber})}
            </p>
            <p className="text-sm text-text-primary leading-snug line-clamp-2 italic">
              &ldquo;{displayText}&rdquo;
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-text-muted hover:text-text-primary transition-colors flex-shrink-0 mt-0.5"
          >
            <X size={18} />
          </button>
        </div>

        <div className="px-5 py-4">
          {saved ? (
            <div className="py-6 text-center">
              <p className="text-sm text-accent font-medium">{t('reflection.saved')}</p>
            </div>
          ) : (
            <>
              <textarea
                value={reflection}
                onChange={(e) => setReflection(e.target.value)}
                placeholder={t('reflection.placeholder')}
                rows={5}
                className="w-full rounded-xl border border-border bg-bg px-4 py-3 text-sm text-text-primary placeholder:text-text-muted resize-none focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all"
                autoFocus
              />
              <div className="flex justify-end mt-3">
                <button
                  onClick={handleSave}
                  disabled={!reflection.trim() || saving}
                  className="bg-accent text-white py-2.5 px-6 rounded-full text-xs font-bold hover:bg-opacity-90 transition-all disabled:opacity-30 flex items-center gap-2"
                >
                  {saving ? <Loader2 size={13} className="animate-spin" /> : <BookmarkPlus size={13} />}
                  {t('reflection.save')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </motion.div>
  );
}
