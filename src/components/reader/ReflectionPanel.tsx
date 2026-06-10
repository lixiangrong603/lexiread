import { useState } from 'react';
import { motion } from 'motion/react';
import { BookmarkPlus, X } from 'lucide-react';
import type { ReadingNote } from '../../types';

interface ReflectionPanelProps {
  text: string;
  pageNumber: number;
  bookId: string;
  onSave: (note: ReadingNote) => void;
  onClose: () => void;
}

export function ReflectionPanel({
  text,
  pageNumber,
  bookId,
  onSave,
  onClose,
}: ReflectionPanelProps) {
  const [reflection, setReflection] = useState('');
  const [saved, setSaved] = useState(false);

  const handleSave = () => {
    const trimmed = reflection.trim();
    if (!trimmed) return;

    const noteId = `rn_${Date.now()}`;
    const createdAt = new Date().toISOString();

    onSave({
      id: noteId,
      bookId,
      pageNumber,
      quotedText: text,
      reflection: trimmed,
      createdAt,
    });

    try {
      fetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: noteId,
          bookId,
          pageNumber,
          quotedText: text,
          reflection: trimmed,
          createdAt,
        }),
      }).catch(() => {});
    } catch {
      // Non-critical background save
    }

    setSaved(true);
    setTimeout(() => onClose(), 600);
  };

  const displayText = text.length > 100 ? text.slice(0, 97) + '…' : text;

  return (
    <motion.div
      drag
      dragMomentum={false}
      initial={{ opacity: 0, x: 28, y: 16 }}
      animate={{ opacity: 1, x: 0, y: 0 }}
      exit={{ opacity: 0, x: 28, y: 16 }}
      className="fixed right-4 top-24 z-[200] w-[min(26rem,calc(100vw-1.5rem))] md:right-6"
    >
      <div className="bg-surface rounded-2xl shadow-2xl border border-accent/20 overflow-hidden cursor-grab active:cursor-grabbing">
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-bg bg-bg/60">
          <div className="flex-1 min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-text-muted mb-1">
              Page {pageNumber} · 写感想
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
              <p className="text-sm text-accent font-medium">感想已保存</p>
            </div>
          ) : (
            <>
              <textarea
                value={reflection}
                onChange={(e) => setReflection(e.target.value)}
                placeholder="写下你的感受..."
                rows={5}
                className="w-full rounded-xl border border-border bg-bg px-4 py-3 text-sm text-text-primary placeholder:text-text-muted resize-none focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all"
                autoFocus
              />
              <div className="flex justify-end mt-3">
                <button
                  onClick={handleSave}
                  disabled={!reflection.trim()}
                  className="bg-accent text-white py-2.5 px-6 rounded-full text-xs font-bold hover:bg-opacity-90 transition-all disabled:opacity-30 flex items-center gap-2"
                >
                  <BookmarkPlus size={13} />
                  保存感想
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </motion.div>
  );
}
