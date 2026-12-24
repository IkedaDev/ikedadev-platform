import { useRef, type KeyboardEvent, type ReactNode } from 'react';

export interface TabItem<T extends string = string> {
  id: T;
  label: string;
  icon?: ReactNode;
  badge?: string | number;
  disabled?: boolean;
}

export interface TabsProps<T extends string = string> {
  items: readonly TabItem<T>[];
  value: T;
  onChange: (next: T) => void;
  variant?: 'underline' | 'segmented';
  size?: 'sm' | 'md';
  ariaLabel: string;
  className?: string;
}

export function Tabs<T extends string = string>({
  items,
  value,
  onChange,
  variant = 'underline',
  size = 'md',
  ariaLabel,
  className = '',
}: TabsProps<T>) {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>, currentIndex: number) => {
    const enabledIndices = items
      .map((item, idx) => (item.disabled ? -1 : idx))
      .filter((idx) => idx !== -1);
    if (enabledIndices.length <= 1) return;

    const currentPos = enabledIndices.indexOf(currentIndex);
    if (currentPos === -1) return;

    let nextIndex: number | null = null;
    if (e.key === 'ArrowRight') {
      nextIndex = enabledIndices[(currentPos + 1) % enabledIndices.length];
    } else if (e.key === 'ArrowLeft') {
      nextIndex = enabledIndices[(currentPos - 1 + enabledIndices.length) % enabledIndices.length];
    } else if (e.key === 'Home') {
      nextIndex = enabledIndices[0];
    } else if (e.key === 'End') {
      nextIndex = enabledIndices[enabledIndices.length - 1];
    }

    if (nextIndex !== null) {
      e.preventDefault();
      const targetItem = items[nextIndex];
      if (targetItem) {
        onChange(targetItem.id);
        buttonRefs.current[nextIndex]?.focus();
      }
    }
  };

  const classes = [
    'kropy-tabs',
    `kropy-tabs-${variant}`,
    size === 'sm' ? 'kropy-tabs-sm' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={classes} role="tablist" aria-label={ariaLabel}>
      {items.map((item, idx) => {
        const isActive = item.id === value;
        return (
          <button
            key={item.id}
            ref={(el) => {
              buttonRefs.current[idx] = el;
            }}
            type="button"
            role="tab"
            aria-selected={isActive}
            tabIndex={isActive ? 0 : -1}
            disabled={item.disabled}
            className={`kropy-tab-btn ${isActive ? 'is-active' : ''}`}
            onClick={() => {
              if (!item.disabled && item.id !== value) {
                onChange(item.id);
              }
            }}
            onKeyDown={(e) => handleKeyDown(e, idx)}
          >
            {item.icon && (
              <span className="kropy-tab-icon" aria-hidden="true">
                {item.icon}
              </span>
            )}
            <span className="kropy-tab-label">{item.label}</span>
            {item.badge !== undefined && item.badge !== null && (
              <span className="kropy-tab-badge">{item.badge}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
