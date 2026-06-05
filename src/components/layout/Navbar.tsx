import { useState, useEffect } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Home, Library, BookMarked, Languages, Settings, X, Eye, EyeOff, Moon, Sun } from 'lucide-react';
import { clsx } from 'clsx';
import { useTheme } from '../../context/ThemeContext';
import { useApp } from '../../context/AppContext';

function SettingsModal({ onClose }: { onClose: () => void }) {
  const [hasKey, setHasKey] = useState(false);
  const [newKey, setNewKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');

  useEffect(() => {
    fetch('/api/settings')
      .then((r) => r.json())
      .then((d: { hasDeepseekKey?: boolean }) => setHasKey(Boolean(d.hasDeepseekKey)))
      .catch(() => {});
  }, []);

  const handleSave = async () => {
    if (!newKey.trim()) return;
    setIsSaving(true);
    setSaveMsg('');
    try {
      const r = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deepseekKey: newKey.trim() }),
      });
      if (!r.ok) throw new Error('Failed to save');
      setHasKey(true);
      setNewKey('');
      setSaveMsg('API key saved successfully.');
    } catch {
      setSaveMsg('Failed to save. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[300] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={onClose} />
      <div className="relative bg-surface rounded-3xl border border-border shadow-2xl w-full max-w-md p-8">
        <div className="flex items-center justify-between mb-8">
          <h2 className="font-serif font-bold text-2xl text-text-primary">Settings</h2>
          <button onClick={onClose} className="text-text-muted hover:text-text-primary transition-colors">
            <X size={20} />
          </button>
        </div>

        <div className="space-y-5">
          <div>
            <label className="text-xs font-bold uppercase tracking-[0.18em] text-text-muted mb-3 block">
              DeepSeek API Key
            </label>
            <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl border border-border bg-bg mb-3">
              <span className={`w-2 h-2 rounded-full flex-shrink-0 ${hasKey ? 'bg-green-500' : 'bg-red-400'}`} />
              <span className="text-xs text-text-secondary font-medium">
                {hasKey ? 'API key is configured' : 'No API key — AI features are disabled'}
              </span>
            </div>
            <div className="relative">
              <input
                type={showKey ? 'text' : 'password'}
                value={newKey}
                onChange={(e) => setNewKey(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleSave()}
                placeholder={hasKey ? 'Enter new key to replace…' : 'sk-…'}
                className="w-full px-4 py-3 pr-10 bg-bg border border-border rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-mono"
              />
              <button
                type="button"
                onClick={() => setShowKey((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary transition-colors"
              >
                {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
          </div>

          <button
            onClick={handleSave}
            disabled={!newKey.trim() || isSaving}
            className="w-full bg-accent text-white py-3 rounded-full text-sm font-bold disabled:opacity-40 hover:bg-opacity-90 transition-all"
          >
            {isSaving ? 'Saving…' : 'Save API Key'}
          </button>

          {saveMsg && (
            <p className={`text-xs text-center font-medium ${saveMsg.startsWith('Failed') ? 'text-red-500' : 'text-green-600'}`}>
              {saveMsg}
            </p>
          )}

          <p className="text-[11px] text-text-muted leading-relaxed border-t border-border/40 pt-4">
            Your key is stored locally on this server only. Get yours at{' '}
            <span className="font-semibold text-accent">platform.deepseek.com</span>.
          </p>
        </div>
      </div>
    </div>
  );
}

export const Navbar = () => {
  const location = useLocation();
  const [showSettings, setShowSettings] = useState(false);
  const { isDark, toggleTheme } = useTheme();
  const { reviewStats } = useApp();

  const navItems = [
    { name: 'Dashboard', path: '/', icon: Home },
    { name: 'Bookshelf', path: '/books', icon: Library },
    { name: 'Vocabulary', path: '/vocab', icon: BookMarked },
    { name: 'Translations', path: '/translations', icon: Languages },
  ];

  return (
    <>
      <nav className="fixed bottom-0 left-0 right-0 md:top-0 md:bottom-auto md:left-0 md:w-20 md:h-screen bg-[var(--color-surface-overlay)] backdrop-blur-sm border-t md:border-t-0 md:border-r border-border z-50 flex md:flex-col items-center justify-around md:justify-center md:gap-8 px-4 py-3 md:px-0">
        <Link to="/" className="hidden md:flex mb-8 group transition-transform hover:scale-105">
          <div className="w-10 h-12 bg-accent rounded-sm flex items-center justify-center text-white font-serif italic text-xl shadow-sm">
            L
          </div>
        </Link>
        {navItems.map((item) => {
          const isActive = location.pathname === item.path;
          const Icon = item.icon;
          return (
            <Link
              key={item.path}
              to={item.path}
              className={clsx(
                "relative flex flex-col md:flex-row items-center gap-1 p-2 rounded-xl transition-all duration-200",
                isActive ? "text-accent bg-accent-light" : "text-text-muted hover:text-text-secondary hover:bg-bg"
              )}
            >
              <Icon size={24} />
              {item.name === 'Vocabulary' && reviewStats && reviewStats.todayDue > 0 && (
                <span className="absolute top-0 right-0 md:top-0.5 md:right-1 bg-red-500 text-white text-[9px] font-bold rounded-full min-w-[16px] h-4 flex items-center justify-center px-1 leading-none">
                  {reviewStats.todayDue}
                </span>
              )}
              <span className="text-[10px] md:hidden font-medium">{item.name}</span>
            </Link>
          );
        })}
        <button
          onClick={toggleTheme}
          className="flex flex-col md:flex-row items-center gap-1 p-2 rounded-xl transition-all duration-200 text-text-muted hover:text-text-secondary hover:bg-bg md:mt-auto"
          title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          {isDark ? <Sun size={24} /> : <Moon size={24} />}
          <span className="text-[10px] md:hidden font-medium">{isDark ? 'Light' : 'Dark'}</span>
        </button>
        <button
          onClick={() => setShowSettings(true)}
          className="flex flex-col md:flex-row items-center gap-1 p-2 rounded-xl transition-all duration-200 text-text-muted hover:text-text-secondary hover:bg-bg md:mb-6"
          title="Settings"
        >
          <Settings size={24} />
          <span className="text-[10px] md:hidden font-medium">Settings</span>
        </button>
      </nav>
      {showSettings && <SettingsModal onClose={() => setShowSettings(false)} />}
    </>
  );
};
