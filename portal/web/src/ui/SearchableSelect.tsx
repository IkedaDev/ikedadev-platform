import { Check, ChevronDown, Loader2, Search, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';

export interface SearchableOption {
  value: string;
  label: string;
  description?: string;
  badge?: string;
}

export interface SearchableSelectProps {
  label?: string;
  required?: boolean;
  error?: string;
  hint?: string;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyMessage?: string;
  value: string;
  selectedOption?: SearchableOption | null;
  options: SearchableOption[];
  isLoading?: boolean;
  disabled?: boolean;
  onSearchChange?: (query: string) => void;
  onChange: (value: string, option: SearchableOption | null) => void;
  id?: string;
}

export function SearchableSelect({
  label,
  required,
  error,
  hint,
  placeholder = 'Selecciona una opción...',
  searchPlaceholder = 'Buscar...',
  emptyMessage = 'Sin resultados para tu búsqueda.',
  value,
  selectedOption = null,
  options,
  isLoading = false,
  disabled = false,
  onSearchChange,
  onChange,
  id,
}: SearchableSelectProps) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  const listboxId = `${fieldId}-listbox`;

  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [cachedSelected, setCachedSelected] = useState<SearchableOption | null>(selectedOption);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (selectedOption) {
      setCachedSelected(selectedOption);
    } else if (!value) {
      setCachedSelected(null);
    }
  }, [selectedOption, value]);

  const resolvedSelected = useMemo<SearchableOption | null>(() => {
    if (!value) return null;
    if (selectedOption && selectedOption.value === value) return selectedOption;
    const found = options.find((opt) => opt.value === value);
    if (found) return found;
    if (cachedSelected && cachedSelected.value === value) return cachedSelected;
    return null;
  }, [value, selectedOption, options, cachedSelected]);

  const displayedOptions = useMemo(() => {
    if (onSearchChange) return options;
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        (opt.description?.toLowerCase().includes(q) ?? false) ||
        (opt.badge?.toLowerCase().includes(q) ?? false),
    );
  }, [options, query, onSearchChange]);

  const closeDropdown = useCallback(
    (restoreFocus = false) => {
      setIsOpen(false);
      setQuery('');
      onSearchChange?.('');
      if (restoreFocus) {
        triggerRef.current?.focus();
      }
    },
    [onSearchChange],
  );

  // Capture-phase Escape handler so closing the dropdown stops propagation before DrawerProvider receives it
  useEffect(() => {
    if (!isOpen) return;
    const handleCaptureKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeDropdown(true);
      }
    };
    window.addEventListener('keydown', handleCaptureKeyDown, true);
    return () => window.removeEventListener('keydown', handleCaptureKeyDown, true);
  }, [isOpen, closeDropdown]);

  // Close when clicking outside
  useEffect(() => {
    if (!isOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        closeDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleMouseDown);
    return () => document.removeEventListener('mousedown', handleMouseDown);
  }, [isOpen, closeDropdown]);

  // Focus search input when opening
  useEffect(() => {
    if (isOpen) {
      setActiveIndex(0);
      const raf = requestAnimationFrame(() => {
        searchInputRef.current?.focus();
      });
      return () => cancelAnimationFrame(raf);
    }
  }, [isOpen]);

  // Keep activeIndex in bounds when list changes
  useEffect(() => {
    if (activeIndex >= displayedOptions.length) {
      setActiveIndex(0);
    }
  }, [displayedOptions.length, activeIndex]);

  const handleSelect = useCallback(
    (opt: SearchableOption) => {
      setCachedSelected(opt);
      onChange(opt.value, opt);
      closeDropdown(true);
    },
    [onChange, closeDropdown],
  );

  const handleClear = useCallback(() => {
    setCachedSelected(null);
    onChange('', null);
    triggerRef.current?.focus();
  }, [onChange]);

  const handleSearchInputChange = (nextQuery: string) => {
    setQuery(nextQuery);
    setActiveIndex(0);
    onSearchChange?.(nextQuery);
  };

  const handleSearchKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (displayedOptions.length > 0) {
        setActiveIndex((prev) => (prev + 1) % displayedOptions.length);
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (displayedOptions.length > 0) {
        setActiveIndex((prev) => (prev - 1 + displayedOptions.length) % displayedOptions.length);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = displayedOptions[activeIndex];
      if (target) {
        handleSelect(target);
      }
    } else if (e.key === 'Tab') {
      closeDropdown(false);
    }
  };

  return (
    <div className="field searchable-select" ref={containerRef}>
      {label && (
        <label className="field-label" htmlFor={fieldId}>
          {label}
          {required && <span className="field-required">*</span>}
        </label>
      )}

      <div className="searchable-select-control">
        <button
          ref={triggerRef}
          id={fieldId}
          type="button"
          role="combobox"
          aria-expanded={isOpen}
          aria-controls={listboxId}
          aria-haspopup="listbox"
          aria-invalid={Boolean(error) || undefined}
          disabled={disabled}
          className={[
            'searchable-select-trigger',
            isOpen ? 'is-open' : '',
            error ? 'is-error' : '',
            !resolvedSelected ? 'is-placeholder' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          onClick={() => {
            if (disabled) return;
            if (isOpen) {
              closeDropdown(false);
            } else {
              setIsOpen(true);
            }
          }}
        >
          <span className="searchable-select-value">
            {resolvedSelected ? (
              <>
                <span className="searchable-select-label">{resolvedSelected.label}</span>
                {resolvedSelected.description && (
                  <span className="searchable-select-desc">{resolvedSelected.description}</span>
                )}
              </>
            ) : (
              placeholder
            )}
          </span>
          <span className="searchable-select-icons">
            <ChevronDown size={15} className={`searchable-select-chevron ${isOpen ? 'is-open' : ''}`} />
          </span>
        </button>

        {resolvedSelected && !disabled && (
          <button
            type="button"
            className="searchable-select-clear"
            onClick={handleClear}
            aria-label="Limpiar selección"
            title="Limpiar selección"
          >
            <X size={14} />
          </button>
        )}

        {isOpen && (
          <div className="searchable-select-popover">
            <div className="searchable-select-search">
              <Search size={14} className="searchable-select-search-icon" />
              <input
                ref={searchInputRef}
                type="text"
                className="searchable-select-input"
                value={query}
                onChange={(e) => handleSearchInputChange(e.target.value)}
                onKeyDown={handleSearchKeyDown}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
              />
              {isLoading ? (
                <Loader2 size={14} className="btn-spinner searchable-select-search-icon" />
              ) : query ? (
                <button
                  type="button"
                  className="searchable-select-query-clear"
                  onClick={() => handleSearchInputChange('')}
                  aria-label="Borrar búsqueda"
                >
                  <X size={13} />
                </button>
              ) : null}
            </div>

            <div id={listboxId} role="listbox" className="searchable-select-list">
              {displayedOptions.length === 0 ? (
                <div className="searchable-select-empty">
                  {isLoading ? 'Buscando...' : emptyMessage}
                </div>
              ) : (
                displayedOptions.map((opt, idx) => {
                  const isSelected = opt.value === value;
                  const isActive = idx === activeIndex;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      className={[
                        'searchable-select-option',
                        isSelected ? 'is-selected' : '',
                        isActive ? 'is-active' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => handleSelect(opt)}
                    >
                      <span className="searchable-select-option-body">
                        <span className="searchable-select-option-label">{opt.label}</span>
                        {opt.description && (
                          <span className="searchable-select-option-desc">{opt.description}</span>
                        )}
                      </span>
                      <span className="searchable-select-option-right">
                        {opt.badge && (
                          <span className="searchable-select-option-badge">{opt.badge}</span>
                        )}
                        {isSelected && <Check size={14} className="searchable-select-check" />}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>

      {error ? (
        <span className="field-error">{error}</span>
      ) : hint ? (
        <span className="field-hint">{hint}</span>
      ) : null}
    </div>
  );
}
