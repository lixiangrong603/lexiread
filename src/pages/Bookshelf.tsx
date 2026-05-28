import React, { useEffect, useState, useMemo } from 'react';
import { useApp } from '../context/AppContext';
import { PageWrapper } from '../components/layout/PageWrapper';
import { Plus, X, Search, Upload, Loader2, Trash2 } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { clsx } from 'clsx';
import { Book, COVER_COLORS } from '../types';
import { Link } from 'react-router-dom';

export default function Bookshelf() {
  const { state, dispatch } = useApp();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [addMode, setAddMode] = useState<'manual' | 'import'>('import');
  const [isImporting, setIsImporting] = useState(false);
  const [bookToDelete, setBookToDelete] = useState<Book | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [importError, setImportError] = useState('');

  const [newBook, setNewBook] = useState({
    title: '',
    author: '',
    language: 'EN' as 'EN' | 'FR',
    totalPages: 0,
  });

  const [importForm, setImportForm] = useState({
    title: '',
    author: '',
    language: 'FR' as 'EN' | 'FR',
    file: null as File | null,
  });

  const handleAddBook = (e: React.FormEvent) => {
    e.preventDefault();
    const randomColor = COVER_COLORS[Math.floor(Math.random() * COVER_COLORS.length)];
    
    const book: Book = {
      id: `b_${Date.now()}`,
      ...newBook,
      currentPage: 0,
      status: 'reading',
      coverColor: randomColor,
      sourceType: 'manual',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    dispatch({ type: 'ADD_BOOK', payload: book });
    setIsModalOpen(false);
    setNewBook({ title: '', author: '', language: 'EN', totalPages: 0 });
  };

  const handleImportBook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!importForm.file) {
      setImportError('Please choose a PDF or EPUB file first.');
      return;
    }

    setIsImporting(true);
    setImportError('');
    const formData = new FormData();
    formData.append('file', importForm.file);
    formData.append('language', importForm.language);
    if (importForm.title.trim()) {
      formData.append('title', importForm.title.trim());
    }
    if (importForm.author.trim()) {
      formData.append('author', importForm.author.trim());
    }

    try {
      const response = await fetch('/api/books/import', {
        method: 'POST',
        body: formData,
      });
      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload.error || 'Import failed.');
      }

      dispatch({ type: 'ADD_BOOK', payload: payload.book as Book });
      setIsModalOpen(false);
      setImportForm({ title: '', author: '', language: 'FR', file: null });
      setAddMode('import');
    } catch (error) {
      setImportError(error instanceof Error ? error.message : 'Import failed.');
    } finally {
      setIsImporting(false);
    }
  };

  const filteredBooks = useMemo(() => state.books.filter(b =>
    b.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
    b.author.toLowerCase().includes(searchQuery.toLowerCase())
  ), [state.books, searchQuery]);

  useEffect(() => {
    if (!bookToDelete) {
      return;
    }

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isDeleting) {
        setBookToDelete(null);
        setDeleteError('');
      }
    };

    window.addEventListener('keydown', handleEscape);
    return () => window.removeEventListener('keydown', handleEscape);
  }, [bookToDelete, isDeleting]);

  const handleDeleteBook = async () => {
    if (!bookToDelete) {
      return;
    }

    setDeleteError('');
    setIsDeleting(true);

    try {
      const response = await fetch(`/api/books/${bookToDelete.id}`, { method: 'DELETE' });
      const payload = await response.json().catch(() => null) as { error?: string } | null;

      if (!response.ok) {
        throw new Error(payload?.error || 'Failed to delete this book.');
      }

      dispatch({ type: 'SET_BOOKS', payload: state.books.filter((entry) => entry.id !== bookToDelete.id) });
      dispatch({ type: 'SET_VOCAB', payload: state.vocab.filter((entry) => entry.bookId !== bookToDelete.id) });
      setBookToDelete(null);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : 'Failed to delete this book.');
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <PageWrapper title="My Bookshelf" subtitle="Manage your reading list">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-8">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-text-muted" size={18} />
          <input 
            type="text"
            placeholder="Find a masterpiece..."
            className="w-full pl-12 pr-4 py-3 bg-surface border border-border rounded-2xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium text-sm shadow-sm"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
        <button 
          onClick={() => setIsModalOpen(true)}
          className="bg-accent text-white px-8 py-3 rounded-full font-bold shadow-sm hover:bg-opacity-90 active:scale-95 transition-all flex items-center justify-center gap-2"
        >
          <Plus size={20} />
          Add to Collection
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-4 sm:gap-5">
        {filteredBooks.map((book) => (
          <Link key={book.id} to={`/books/${book.id}`} className="group">
            <motion.div 
              whileHover={{ y: -5 }}
              className="flex flex-col h-full"
            >
              <div 
                className="aspect-[3/4] rounded-lg shadow-sm mb-2 relative overflow-hidden flex flex-col items-center justify-end p-3 sm:p-4 text-center transition-all group-hover:shadow-lg group-hover:-rotate-1"
                style={{ backgroundColor: book.coverColor }}
              >
                {book.sourceType === 'imported' ? (
                  <span className="absolute left-2 top-2 px-1.5 py-0.5 rounded-full bg-[var(--color-surface-overlay)] text-[8px] font-bold uppercase tracking-[0.14em] text-text-primary">
                    {book.contentType}
                  </span>
                ) : null}
                <div className="absolute top-0 right-0 flex items-center gap-1 p-2">
                  <span className={clsx(
                    "px-1.5 py-0.5 rounded-full text-[8px] font-bold text-white shadow-sm",
                    book.language === 'EN' ? "bg-en" : "bg-fr"
                  )}>
                    {book.language}
                  </span>
                  <button
                    type="button"
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      setDeleteError('');
                      setBookToDelete(book);
                    }}
                    className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--color-surface-overlay)] text-text-muted shadow-sm transition-colors hover:bg-red-500/10 hover:text-red-500"
                    aria-label={`Delete ${book.title}`}
                    title="Delete Book"
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
                <p className="font-serif text-[9px] italic text-black/80 mb-1 truncate w-full">{book.author}</p>
                <h3 className="font-serif font-bold text-black text-sm leading-tight line-clamp-3 mb-1.5">
                  {book.title}
                </h3>
                <div className="w-full bg-black/20 h-1 rounded-full overflow-hidden">
                  <div 
                    className="bg-black/60 h-full transition-all duration-700"
                    style={{ width: `${(book.currentPage / book.totalPages) * 100}%` }}
                  />
                </div>
              </div>
            </motion.div>
          </Link>
        ))}
      </div>

      <AnimatePresence>
        {isModalOpen && (
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-6">
            <motion.div 
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-black/20 backdrop-blur-sm"
              onClick={() => setIsModalOpen(false)}
            />
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="bg-surface w-full max-w-md rounded-3xl p-8 border border-border shadow-xl relative z-10"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between mb-6">
                <h2 className="text-2xl font-serif font-medium">Add New Book</h2>
                <button onClick={() => setIsModalOpen(false)} className="text-text-muted hover:text-text-primary">
                  <X size={24} />
                </button>
              </div>

              <div className="bg-bg p-1 rounded-full mb-6 flex gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setAddMode('import');
                    setImportError('');
                  }}
                  className={clsx(
                    'flex-1 py-2 rounded-full text-xs font-bold uppercase tracking-[0.14em] transition-colors',
                    addMode === 'import' ? 'bg-surface text-text-primary shadow-sm' : 'text-text-secondary'
                  )}
                >
                  Import PDF/EPUB
                </button>
                <button
                  type="button"
                  onClick={() => setAddMode('manual')}
                  className={clsx(
                    'flex-1 py-2 rounded-full text-xs font-bold uppercase tracking-[0.14em] transition-colors',
                    addMode === 'manual' ? 'bg-surface text-text-primary shadow-sm' : 'text-text-secondary'
                  )}
                >
                  Manual Entry
                </button>
              </div>
              
              {addMode === 'manual' ? (
                <form onSubmit={handleAddBook} className="space-y-4">
                  <div>
                    <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">Book Title</label>
                    <input
                      required
                      type="text"
                      className="w-full px-4 py-2.5 bg-bg border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium"
                      placeholder="e.g. The Great Gatsby"
                      value={newBook.title}
                      onChange={e => setNewBook({...newBook, title: e.target.value})}
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">Author</label>
                    <input
                      required
                      type="text"
                      className="w-full px-4 py-2.5 bg-bg border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium"
                      placeholder="e.g. F. Scott Fitzgerald"
                      value={newBook.author}
                      onChange={e => setNewBook({...newBook, author: e.target.value})}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">Language</label>
                      <select
                        className="w-full px-4 py-2.5 bg-bg border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium"
                        value={newBook.language}
                        onChange={e => setNewBook({...newBook, language: e.target.value as 'EN' | 'FR'})}
                      >
                        <option value="EN">English</option>
                        <option value="FR">French</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">Total Pages</label>
                      <input
                        required
                        type="number"
                        min="1"
                        className="w-full px-4 py-2.5 bg-bg border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium"
                        placeholder="e.g. 180"
                        value={newBook.totalPages || ''}
                        onChange={e => setNewBook({...newBook, totalPages: parseInt(e.target.value) || 0})}
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    className="w-full bg-accent text-white py-3 rounded-xl font-bold shadow-sm hover:bg-opacity-90 transition-all mt-4"
                  >
                    Save to Bookshelf
                  </button>
                </form>
              ) : (
                <form onSubmit={handleImportBook} className="space-y-4">
                  <div>
                    <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">File</label>
                    <label className="w-full px-4 py-4 bg-bg border border-dashed border-border rounded-xl flex items-center gap-3 text-sm text-text-secondary cursor-pointer hover:border-accent/60 transition-colors">
                      <Upload size={18} className="text-accent" />
                      <span className="font-medium truncate">{importForm.file ? importForm.file.name : 'Choose a PDF or EPUB file'}</span>
                      <input
                        type="file"
                        accept=".pdf,.epub"
                        className="hidden"
                        onChange={(event) => {
                          const file = event.target.files?.[0] ?? null;
                          setImportForm((prev) => ({ ...prev, file }));
                        }}
                      />
                    </label>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">Title (optional)</label>
                    <input
                      type="text"
                      className="w-full px-4 py-2.5 bg-bg border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium"
                      placeholder="Use file metadata if empty"
                      value={importForm.title}
                      onChange={(event) => setImportForm((prev) => ({ ...prev, title: event.target.value }))}
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">Author (optional)</label>
                    <input
                      type="text"
                      className="w-full px-4 py-2.5 bg-bg border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium"
                      placeholder="Use file metadata if empty"
                      value={importForm.author}
                      onChange={(event) => setImportForm((prev) => ({ ...prev, author: event.target.value }))}
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-text-secondary uppercase tracking-wider mb-1.5 ml-1">Language</label>
                    <select
                      className="w-full px-4 py-2.5 bg-bg border border-border rounded-xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium"
                      value={importForm.language}
                      onChange={(event) => setImportForm((prev) => ({ ...prev, language: event.target.value as 'EN' | 'FR' }))}
                    >
                      <option value="FR">French</option>
                      <option value="EN">English</option>
                    </select>
                  </div>

                  {importError ? (
                    <p className="text-xs text-red-500 font-medium">{importError}</p>
                  ) : null}

                  <button
                    type="submit"
                    disabled={isImporting}
                    className="w-full bg-accent text-white py-3 rounded-xl font-bold shadow-sm hover:bg-opacity-90 transition-all mt-4 disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                  >
                    {isImporting ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
                    {isImporting ? 'Importing and Parsing...' : 'Import to Bookshelf'}
                  </button>
                </form>
              )}
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {bookToDelete ? (
          <div className="fixed inset-0 z-[120] flex items-center justify-center p-4 sm:p-6">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-black/25 backdrop-blur-sm"
              onClick={() => {
                if (!isDeleting) {
                  setBookToDelete(null);
                  setDeleteError('');
                }
              }}
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              className="relative z-10 w-full max-w-md rounded-3xl border border-border bg-surface p-7 shadow-2xl"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="mb-5 flex items-start justify-between gap-4">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-red-500">Permanent Delete</p>
                  <h2 className="mt-2 font-serif text-2xl font-bold text-text-primary">Delete this book?</h2>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setBookToDelete(null);
                    setDeleteError('');
                  }}
                  disabled={isDeleting}
                  className="text-text-muted transition-colors hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
                  aria-label="Close delete dialog"
                >
                  <X size={20} />
                </button>
              </div>

              <div className="rounded-2xl border border-red-500/20 bg-red-500/10 p-4 text-sm leading-relaxed text-text-secondary">
                <p className="font-medium text-text-primary">{bookToDelete.title}</p>
                <p className="mt-2">This will permanently remove the book and all associated words, translations, bookmarks, notes, and imported files.</p>
              </div>

              {deleteError ? (
                <p className="mt-4 text-sm leading-relaxed text-red-500">{deleteError}</p>
              ) : null}

              <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setBookToDelete(null);
                    setDeleteError('');
                  }}
                  disabled={isDeleting}
                  className="rounded-full border border-border bg-bg px-5 py-2.5 text-sm font-semibold text-text-secondary transition-colors hover:bg-surface disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteBook()}
                  disabled={isDeleting}
                  className="inline-flex items-center justify-center gap-2 rounded-full bg-red-500 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-red-600 disabled:cursor-not-allowed disabled:bg-red-300"
                >
                  <Trash2 size={15} />
                  {isDeleting ? 'Deleting...' : 'Delete Everything'}
                </button>
              </div>
            </motion.div>
          </div>
        ) : null}
      </AnimatePresence>
    </PageWrapper>
  );
}
