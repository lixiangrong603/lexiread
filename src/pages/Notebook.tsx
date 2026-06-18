import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { PageWrapper } from '../components/layout/PageWrapper';
import { BookOpen, ArrowRight } from 'lucide-react';
import { motion } from 'motion/react';
import type { Book, ReadingNote } from '../types';
import { useApp } from '../context/AppContext';
import { useLanguage } from '../context/LanguageContext';

interface BookWithNotes {
  book: Book;
  noteCount: number;
  latestNote?: ReadingNote;
}

export default function Notebook() {
  const { state } = useApp();
  const { t } = useLanguage();
  const [booksWithNotes, setBooksWithNotes] = useState<BookWithNotes[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      const results: BookWithNotes[] = [];
      const fetches = state.books.map(async (book) => {
        try {
          const r = await fetch(`/api/books/${book.id}/notes`);
          if (!r.ok) return;
          const notes: ReadingNote[] = await r.json();
          if (!cancelled && Array.isArray(notes) && notes.length > 0) {
            results.push({
              book,
              noteCount: notes.length,
              latestNote: notes[0],
            });
          }
        } catch {
          // skip books with no notes or errors
        }
      });
      await Promise.all(fetches);
      if (!cancelled) {
        setBooksWithNotes(results);
        setLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, [state.books]);

  if (loading) {
    return (
      <PageWrapper>
        <div className="py-20 text-center">
          <p className="text-text-muted text-sm">{t('notebook.loading')}</p>
        </div>
      </PageWrapper>
    );
  }

  return (
    <PageWrapper>
      <div className="mb-10">
        <h1 className="text-4xl font-serif font-bold text-text-primary tracking-tight mb-3">{t('notebook.title')}</h1>
      </div>

      {booksWithNotes.length === 0 ? (
        <div className="py-20 text-center">
          <BookOpen size={48} className="mx-auto text-text-muted mb-4" />
          <p className="text-text-secondary font-medium mb-2">{t('notebook.noNotesYet')}</p>
          <p className="text-text-muted text-sm">
            {t('notebook.openBookPrompt')}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {booksWithNotes.map(({ book, noteCount, latestNote }) => (
            <motion.div
              key={book.id}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
            >
              <Link
                to={`/notes/${book.id}`}
                className="block bg-surface border border-border rounded-2xl p-6 hover:border-accent/30 hover:shadow-md transition-all group"
              >
                <div className="flex items-start gap-4 mb-4">
                  <div
                    className="w-12 h-16 rounded-md flex-shrink-0 shadow-sm"
                    style={{ backgroundColor: book.coverColor }}
                  />
                  <div className="min-w-0">
                    <h3 className="font-serif font-bold text-text-primary text-lg leading-tight truncate">
                      {book.title}
                    </h3>
                    <p className="text-text-muted text-sm italic mt-0.5">{book.author}</p>
                  </div>
                </div>

                <div className="flex items-center gap-2 text-xs text-text-muted mb-3">
                  <span className="bg-bg px-2 py-1 rounded-full font-bold">{noteCount} {t('notebook.notes')}</span>
                </div>

                {latestNote && (
                  <p className="text-xs text-text-secondary line-clamp-2 leading-relaxed mb-4 pl-3 border-l-2 border-accent/30">
                    {latestNote.reflection.slice(0, 80)}{latestNote.reflection.length > 80 ? '...' : ''}
                  </p>
                )}

                <div className="flex items-center gap-2 text-accent text-xs font-bold group-hover:gap-3 transition-all">
                  {t('notebook.viewNotebook')} <ArrowRight size={14} />
                </div>
              </Link>
            </motion.div>
          ))}
        </div>
      )}
    </PageWrapper>
  );
}
