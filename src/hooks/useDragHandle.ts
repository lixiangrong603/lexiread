import { useCallback } from 'react';
import { useDragControls } from 'motion/react';

export function useDragHandle() {
  const dragControls = useDragControls();

  const dragHandleDown = useCallback((e: React.PointerEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest('button, input, textarea, select, a, [role="button"]')) return;
    dragControls.start(e);
  }, [dragControls]);

  return {
    dragControls,
    dragHandleClassName: 'cursor-grab active:cursor-grabbing' as const,
    dragHandleDown,
  };
}
