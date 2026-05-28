import { useEffect, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';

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
  anchorRef?: RefObject<HTMLElement | null>;
}

export function ReaderFloatingControls({ items, anchorRef }: ReaderFloatingControlsProps) {
  const [desktopStyle, setDesktopStyle] = useState<CSSProperties | undefined>(undefined);

  useEffect(() => {
    if (typeof window === 'undefined' || !anchorRef?.current) {
      setDesktopStyle(undefined);
      return;
    }

    const updatePosition = () => {
      const anchor = anchorRef.current;
      if (!anchor || window.innerWidth <= 1023) {
        setDesktopStyle(undefined);
        return;
      }

      const rect = anchor.getBoundingClientRect();
      const right = Math.max(0, window.innerWidth - rect.right - 1);
      const top = Math.max(16, rect.top + 18);

      setDesktopStyle({
        position: 'fixed',
        right: `${right}px`,
        top: `${top}px`,
      });
    };

    updatePosition();

    const resizeObserver = new ResizeObserver(() => updatePosition());
    resizeObserver.observe(anchorRef.current);
    window.addEventListener('resize', updatePosition);

    return () => {
      resizeObserver.disconnect();
      window.removeEventListener('resize', updatePosition);
    };
  }, [anchorRef]);

  if (items.length === 0) {
    return null;
  }

  return (
    <div className="reader-floating-controls" style={desktopStyle}>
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