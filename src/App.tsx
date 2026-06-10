import { BrowserRouter as Router, Routes, Route } from 'react-router-dom';
import { AppProvider } from './context/AppContext';
import { ThemeProvider } from './context/ThemeContext';
import { Navbar } from './components/layout/Navbar';
import { AnimatePresence } from 'motion/react';
import Dashboard from './pages/Dashboard';
import Bookshelf from './pages/Bookshelf';
import BookDetail from './pages/BookDetail';
import TranslationsLibrary from './pages/TranslationsLibrary';
import VocabLibrary from './pages/VocabLibrary';
import ReviewSession from './pages/ReviewSession';
import Notebook from './pages/Notebook';
import NotebookDetail from './pages/NotebookDetail';

export default function App() {
  return (
    <ThemeProvider>
    <AppProvider>
      <Router>
        <div className="flex flex-col md:flex-row min-h-screen bg-bg">
          <Navbar />
          <div className="flex-1">
            <AnimatePresence mode="wait">
              <Routes>
                <Route path="/" element={<Dashboard />} />
                <Route path="/books" element={<Bookshelf />} />
                <Route path="/books/:id" element={<BookDetail />} />
                <Route path="/vocab" element={<VocabLibrary />} />
                <Route path="/review" element={<ReviewSession />} />
                <Route path="/notes" element={<Notebook />} />
                <Route path="/notes/:bookId" element={<NotebookDetail />} />
                <Route path="/translations" element={<TranslationsLibrary />} />
              </Routes>
            </AnimatePresence>
          </div>
        </div>
      </Router>
    </AppProvider>
    </ThemeProvider>
  );
}
