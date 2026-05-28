import type { ReactNode } from 'react';

interface ReaderFloatingControlItem {
  id: string;
  label: string;
  icon?: ReactNode;
  isActive?: boolean;
  onClick: () => void;
  ariaLabel?: string;
}

interface ReaderFloatingControlsProps {
  items: ReaderFloatingControlItem[];
}

export function ReaderFloatingControls({ items }: ReaderFloatingControlsProps) {
  if (items.length === 0) {
    return null;
  }

  return (
    <div className="reader-floating-controls">
      <div className="reader-floating-controls__panel">
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={item.onClick}
            aria-label={item.ariaLabel ?? item.label}
            title={item.label}
            className={`reader-floating-controls__button${item.isActive ? ' is-active' : ''}`}
          >
            {item.icon ? <span className="reader-floating-controls__icon" aria-hidden="true">{item.icon}</span> : null}
          </button>
        ))}
      </div>
      <div className="reader-floating-controls__edge" aria-hidden="true" />
    </div>
  );
}